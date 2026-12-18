import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { BoardRepository } from '../../src/server/db/boardRepository.ts';
import { openMindmapDatabase, SchemaVersionError } from '../../src/server/db/sqlite.ts';
import {
  BackupEnvelopeSchema,
  createStarterBoardDocument,
} from '../../src/shared/schema.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('SQLite repository and database initialization', () => {
  it('enforces WAL pragmas, user_version=1, and rejects newer schema versions', async () => {
    const dir = makeTempDir('mindmap-sqlite-');
    const dbPath = path.join(dir, 'test.db');

    try {
      const handle = await openMindmapDatabase(dbPath);
      try {
        assert.equal(handle.pragmas.journalMode, 'wal');
        assert.equal(handle.pragmas.synchronous, 1);
        assert.equal(handle.pragmas.busyTimeout, 5000);
        assert.equal(handle.pragmas.foreignKeys, 1);
        assert.equal(handle.getUserVersion(), 1);

        const check = handle.runDbCheck();
        assert.equal(check.integrityCheck, 'ok');
        assert.equal(check.boardCount, 0);
        assert.equal(check.settingCount, 0);

        // Simulate future v99 database to test downgrade protection.
        handle.db.exec('PRAGMA user_version = 99;');
      } finally {
        handle.checkpointAndClose();
      }

      await assert.rejects(
        () => openMindmapDatabase(dbPath),
        (err: unknown) => err instanceof SchemaVersionError && err.detectedVersion === 99,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles CRUD, optimistic version conflicts, non-destructive backup cloning, and snapshots', async () => {
    const dir = makeTempDir('mindmap-repo-');
    const dbPath = path.join(dir, 'repo.db');
    const snapshotPath = path.join(dir, 'snapshot.db');

    try {
      const handle = await openMindmapDatabase(dbPath);
      try {
        const repo = new BoardRepository(handle);
        const created = repo.createBoard('Project Alpha');
        assert.equal(created.board.version, 1);

        const doc2 = createStarterBoardDocument('Updated Alpha');
        const updated = repo.updateBoard(created.board.id, 1, doc2);
        assert.equal(updated.status, 'updated');
        if (updated.status === 'updated') {
          assert.equal(updated.board.version, 2);
        }

        const conflict = repo.updateBoard(created.board.id, 1, doc2);
        assert.equal(conflict.status, 'version_conflict');
        if (conflict.status === 'version_conflict') {
          assert.equal(conflict.currentVersion, 2);
        }

        const missing = repo.updateBoard('missing-board-id', 1, doc2);
        assert.equal(missing.status, 'not_found');

        // Rename and list
        const renamed = repo.renameBoard(created.board.id, 2, 'Alpha Renamed');
        assert.equal(renamed.status, 'updated');
        assert.equal(repo.listBoards().length, 1);
        assert.equal(repo.listBoards()[0]?.title, 'Alpha Renamed');

        // Backup JSON import with existing ID collision + intra-archive duplicate ID collision
        const envelope = BackupEnvelopeSchema.parse({
          format: 'local-mindmap-backup',
          schemaVersion: 1,
          scope: 'workspace',
          boards: [
            {
              id: created.board.id,
              title: 'Alpha Clone',
              document: createStarterBoardDocument('Alpha Clone'),
            },
            {
              id: created.board.id,
              title: 'Alpha Duplicate Inside Archive',
              document: createStarterBoardDocument('Dup Inside Archive'),
            },
          ],
        });

        const importResult = repo.importBackup(envelope);
        assert.equal(importResult.imported.length, 2);
        assert.equal(importResult.imported[0]?.clonedFromCollision, true);
        assert.equal(importResult.imported[1]?.clonedFromCollision, true);
        assert.notEqual(importResult.imported[0]?.assignedId, created.board.id);
        assert.notEqual(
          importResult.imported[1]?.assignedId,
          importResult.imported[0]?.assignedId,
        );
        assert.equal(repo.listBoards().length, 3);

        // Theme setting roundtrip
        assert.equal(repo.getThemeSetting(), 'system');
        repo.setThemeSetting('dark');
        assert.equal(repo.getThemeSetting(), 'dark');

        // Snapshot backup integrity check
        const pages = await repo.createSnapshotBackup(snapshotPath);
        assert.ok(pages >= 1);
        const verifyDb = new DatabaseSync(snapshotPath);
        try {
          const checkRow = verifyDb.prepare('PRAGMA integrity_check;').get() as {
            integrity_check: string;
          };
          assert.equal(checkRow.integrity_check, 'ok');
          const countRow = verifyDb.prepare('SELECT COUNT(*) AS count FROM boards;').get() as {
            count: number;
          };
          assert.equal(countRow.count, 3);
        } finally {
          verifyDb.close();
        }
      } finally {
        handle.checkpointAndClose();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
