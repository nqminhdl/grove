import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { InvalidImageAssetError } from '../../src/server/db/assetValidation.ts';
import { BoardRepository } from '../../src/server/db/boardRepository.ts';
import { openMindmapDatabase, SchemaVersionError } from '../../src/server/db/sqlite.ts';
import {
  BackupEnvelopeSchema,
  createStarterBoardDocument,
} from '../../src/shared/schema.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Valid 1x1 PNG binary
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea73581840000000049454e44ae426082',
  'hex',
);

describe('SQLite repository and database initialization', () => {
  it('enforces WAL pragmas, user_version=2, migrates v1 DBs with pre-v2 snapshot, and rejects newer schema versions', async () => {
    const dir = makeTempDir('mindmap-sqlite-');
    const dbPath = path.join(dir, 'test.db');
    const v1Path = path.join(dir, 'legacy-v1.db');

    try {
      const handle = await openMindmapDatabase(dbPath);
      try {
        assert.equal(handle.pragmas.journalMode, 'wal');
        assert.equal(handle.pragmas.synchronous, 1);
        assert.equal(handle.pragmas.busyTimeout, 5000);
        assert.equal(handle.pragmas.foreignKeys, 1);
        assert.equal(handle.getUserVersion(), 3);

        const check = handle.runDbCheck();
        assert.equal(check.integrityCheck, 'ok');
        assert.equal(check.boardCount, 0);
        assert.equal(check.settingCount, 0);
        assert.equal(check.assetCount, 0);
        assert.equal(check.folderCount, 0);
        assert.equal(check.chatMessageCount, 0);

        // Simulate future v99 database to test downgrade protection.
        handle.db.exec('PRAGMA user_version = 99;');
      } finally {
        handle.checkpointAndClose();
      }

      await assert.rejects(
        () => openMindmapDatabase(dbPath),
        (err: unknown) => err instanceof SchemaVersionError && err.detectedVersion === 99,
      );

      // Seed a legacy v1 SQLite DB and verify migration to v2 + pre-v2 snapshot + FTS5 backfill
      const v1Db = new DatabaseSync(v1Path);
      v1Db.exec(`
        CREATE TABLE boards (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          schema_version INTEGER NOT NULL DEFAULT 1,
          version INTEGER NOT NULL DEFAULT 1,
          data_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        PRAGMA user_version = 1;
      `);
      v1Db
        .prepare(
          'INSERT INTO boards (id, title, schema_version, version, data_json, created_at, updated_at) VALUES (?, ?, 1, 1, ?, 1000, 1000);',
        )
        .run('legacy-1', 'Legacy Roadmap', JSON.stringify(createStarterBoardDocument('Migrated Central', 1)));
      v1Db.close();

      const migratedHandle = await openMindmapDatabase(v1Path);
      try {
        assert.equal(migratedHandle.getUserVersion(), 3);
        const backups = fs.readdirSync(path.join(dir, 'backups'));
        assert.ok(backups.some((f) => f.startsWith('pre-v2-') && f.endsWith('.db')));
        assert.ok(backups.some((f) => f.startsWith('pre-v3-') && f.endsWith('.db')));

        const repo = new BoardRepository(migratedHandle);
        const found = repo.searchBoards({ q: 'Migrated' });
        assert.equal(found.length, 1);
        assert.equal(found[0]?.boardId, 'legacy-1');
      } finally {
        migratedHandle.checkpointAndClose();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles CRUD, optimistic conflicts, assets/GC, folders/tags/FTS5 search, rollback, and snapshots', async () => {
    const dir = makeTempDir('mindmap-repo-');
    const dbPath = path.join(dir, 'repo.db');
    const snapshotPath = path.join(dir, 'snapshot.db');

    try {
      const handle = await openMindmapDatabase(dbPath);
      try {
        const repo = new BoardRepository(handle);

        // Folders + tags + search
        const engFolder = repo.createFolder('Engineering');
        const created = repo.createBoard('Project Alpha', undefined, {
          folderId: engFolder.id,
          tags: ['architecture', 'q4'],
        });
        assert.equal(created.board.version, 1);
        assert.equal(created.board.folderId, engFolder.id);
        assert.deepEqual(created.board.tags, ['architecture', 'q4']);

        // Store binary PNG asset + reject disguised SVG upload
        const storedAsset = repo.storeImageAsset(VALID_PNG_BYTES);
        assert.equal(storedAsset.mimeType, 'image/png');
        assert.equal(storedAsset.width, 1);
        assert.equal(storedAsset.height, 1);
        assert.throws(
          () => repo.storeImageAsset(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script /></svg>')),
          InvalidImageAssetError,
        );

        const doc2 = createStarterBoardDocument('Updated Alpha');
        doc2.elements.push({
          id: 'img-node-1',
          type: 'image',
          points: [
            [120, 120],
            [220, 220],
          ],
          url: storedAsset.url,
        });
        const updated = repo.updateBoard(
          created.board.id,
          1,
          doc2,
          undefined,
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><rect width="20" height="20" /></svg>',
        );
        assert.equal(updated.status, 'updated');
        if (updated.status === 'updated') {
          assert.equal(updated.board.version, 2);
          assert.ok(updated.board.thumbnailSvg?.startsWith('<svg'));
        }

        // FTS5 prefix search (including punctuation escaping)
        const hits = repo.searchBoards({ q: 'Updated/Alpha!', folderId: engFolder.id, tag: 'architecture' });
        assert.equal(hits.length, 1);
        assert.equal(hits[0]?.boardId, created.board.id);

        // Undo-safe orphan sweep: removing image starts grace period; immediate sweep keeps, expired sweep deletes
        const doc3 = createStarterBoardDocument('No Image Alpha');
        repo.updateBoard(created.board.id, 2, doc3);
        const sweptTooSoon = repo.sweepOrphanAssets(Date.now(), 60_000);
        assert.equal(sweptTooSoon, 0);
        assert.notEqual(repo.getImageAsset(storedAsset.id), null);
        const sweptExpired = repo.sweepOrphanAssets(Date.now() + 3_600_000, 60_000);
        assert.equal(sweptExpired, 1);
        assert.equal(repo.getImageAsset(storedAsset.id), null);

        // Conflict & missing update checks
        const conflict = repo.updateBoard(created.board.id, 1, doc2);
        assert.equal(conflict.status, 'version_conflict');
        if (conflict.status === 'version_conflict') {
          assert.equal(conflict.currentVersion, 3);
        }

        const missing = repo.updateBoard('missing-board-id', 1, doc2);
        assert.equal(missing.status, 'not_found');

        // Rename & list
        const renamed = repo.renameBoard(created.board.id, 3, 'Alpha Renamed');
        assert.equal(renamed.status, 'updated');
        assert.equal(repo.listBoards().length, 1);
        assert.equal(repo.listBoards()[0]?.title, 'Alpha Renamed');

        // Backup JSON import rollback check on corrupt asset payload
        assert.throws(() =>
          repo.importBackup({
            format: 'local-mindmap-backup',
            schemaVersion: 2,
            scope: 'single',
            boards: [
              {
                id: 'should-rollback',
                title: 'Should Rollback',
                document: createStarterBoardDocument('Rollback'),
              },
            ],
            assets: [
              {
                id: 'a'.repeat(64),
                mimeType: 'image/png',
                dataBase64: Buffer.from('<svg>bad</svg>').toString('base64'),
              },
            ],
          }),
        );
        assert.equal(repo.getBoard('should-rollback'), null);

        // Re-seed asset + backup export/import roundtrip with assets + collision cloning
        const reStored = repo.storeImageAsset(VALID_PNG_BYTES);
        const docWithAsset = createStarterBoardDocument('With Asset');
        docWithAsset.elements.push({
          id: 'img-backup-1',
          type: 'image',
          points: [
            [10, 10],
            [50, 50],
          ],
          url: reStored.url,
        });
        repo.updateBoard(created.board.id, 4, docWithAsset);

        const exportedEnvelope = repo.exportBackup();
        assert.equal(exportedEnvelope.assets?.length, 1);

        const envelope = BackupEnvelopeSchema.parse({
          format: 'local-mindmap-backup',
          schemaVersion: 2,
          scope: 'workspace',
          assets: exportedEnvelope.assets,
          boards: [
            {
              id: created.board.id,
              title: 'Alpha Clone',
              folderName: 'Imported Folder',
              tags: ['restored'],
              document: docWithAsset,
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
