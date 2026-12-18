import crypto from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import { APP_SCHEMA_VERSION } from '../../shared/limits.ts';
import { sanitizeBoardDocumentLinks, type SanitizableBoardDoc } from '../../shared/sanitize.ts';
import {
  BoardDocumentSchema,
  createStarterBoardDocument,
  ThemePreferenceSchema,
  type BackupEnvelope,
  type BoardDocument,
  type BoardMetadata,
  type BoardRecord,
  type ImportBackupResponse,
  type ThemePreference,
} from '../../shared/schema.ts';
import type { SqliteDatabaseHandle } from './sqlite.ts';

interface BoardMetadataRow {
  id: string;
  title: string;
  schema_version: number;
  version: number;
  created_at: number;
  updated_at: number;
}

interface BoardFullRow extends BoardMetadataRow {
  data_json: string;
}

export type UpdateBoardResult =
  | { status: 'updated'; board: BoardRecord; changes: number }
  | { status: 'not_found' }
  | { status: 'version_conflict'; currentVersion: number; updatedAt: number };

export type RenameBoardResult =
  | { status: 'updated'; board: BoardMetadata; changes: number }
  | { status: 'not_found' }
  | { status: 'version_conflict'; currentVersion: number; updatedAt: number };

function toMetadata(row: BoardMetadataRow): BoardMetadata {
  return {
    id: row.id,
    title: row.title,
    schemaVersion: APP_SCHEMA_VERSION,
    version: Number(row.version),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function runInImmediateTransaction<T>(handle: SqliteDatabaseHandle, fn: () => T): T {
  handle.db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    handle.db.exec('COMMIT;');
    return result;
  } catch (error) {
    try {
      handle.db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if transaction already closed.
    }
    throw error;
  }
}

function parseStoredDocument(dataJson: string): BoardDocument {
  const parsedJson: unknown = JSON.parse(dataJson);
  return BoardDocumentSchema.parse(parsedJson);
}

export class BoardRepository {
  private readonly handle: SqliteDatabaseHandle;

  constructor(handle: SqliteDatabaseHandle) {
    this.handle = handle;
  }

  listBoards(): BoardMetadata[] {
    const rows = this.handle.db
      .prepare(
        `SELECT id, title, schema_version, version, created_at, updated_at
         FROM boards
         ORDER BY updated_at DESC, id ASC;`,
      )
      .all() as unknown as BoardMetadataRow[];

    return rows.map(toMetadata);
  }

  getBoard(id: string): BoardRecord | null {
    const row = this.handle.db
      .prepare(
        `SELECT id, title, schema_version, version, data_json, created_at, updated_at
         FROM boards
         WHERE id = ?;`,
      )
      .get(id) as unknown as BoardFullRow | undefined;

    if (row === undefined) {
      return null;
    }

    return {
      ...toMetadata(row),
      document: parseStoredDocument(row.data_json),
    };
  }

  createBoard(title: string, inputDocument?: BoardDocument): { board: BoardRecord; changes: number } {
    const trimmedTitle = title.trim() || 'Untitled Mindmap';
    const rawDoc = inputDocument ?? createStarterBoardDocument(trimmedTitle);
    const { document } = sanitizeBoardDocumentLinks(
      rawDoc as unknown as SanitizableBoardDoc,
    );
    const validatedDoc = BoardDocumentSchema.parse(document);
    const id = crypto.randomUUID();
    const now = Date.now();
    const dataJson = JSON.stringify(validatedDoc);

    const res = this.handle.db
      .prepare(
        `INSERT INTO boards (id, title, schema_version, version, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
      )
      .run(id, trimmedTitle, APP_SCHEMA_VERSION, 1, dataJson, now, now);

    return {
      changes: Number(res.changes),
      board: {
        id,
        title: trimmedTitle,
        schemaVersion: APP_SCHEMA_VERSION,
        version: 1,
        createdAt: now,
        updatedAt: now,
        document: validatedDoc,
      },
    };
  }

  updateBoard(
    id: string,
    expectedVersion: number,
    inputDocument: BoardDocument,
    title?: string,
  ): UpdateBoardResult {
    const { document } = sanitizeBoardDocumentLinks(
      inputDocument as unknown as SanitizableBoardDoc,
    );
    const validatedDoc = BoardDocumentSchema.parse(document);
    const dataJson = JSON.stringify(validatedDoc);
    const now = Date.now();

    return runInImmediateTransaction(this.handle, (): UpdateBoardResult => {
      const existing = this.handle.db
        .prepare(
          `SELECT id, title, schema_version, version, created_at, updated_at
           FROM boards
           WHERE id = ?;`,
        )
        .get(id) as unknown as BoardMetadataRow | undefined;

      if (existing === undefined) {
        return { status: 'not_found' };
      }

      if (Number(existing.version) !== expectedVersion) {
        return {
          status: 'version_conflict',
          currentVersion: Number(existing.version),
          updatedAt: Number(existing.updated_at),
        };
      }

      const nextTitle = title !== undefined && title.trim().length > 0 ? title.trim() : existing.title;
      const nextVersion = Number(existing.version) + 1;
      const result = this.handle.db
        .prepare(
          `UPDATE boards
           SET title = ?, schema_version = ?, version = ?, data_json = ?, updated_at = ?
           WHERE id = ? AND version = ?;`,
        )
        .run(
          nextTitle,
          APP_SCHEMA_VERSION,
          nextVersion,
          dataJson,
          now,
          id,
          expectedVersion,
        );

      return {
        status: 'updated',
        changes: Number(result.changes),
        board: {
          id: existing.id,
          title: nextTitle,
          schemaVersion: APP_SCHEMA_VERSION,
          version: nextVersion,
          createdAt: Number(existing.created_at),
          updatedAt: now,
          document: validatedDoc,
        },
      };
    });
  }

  renameBoard(id: string, expectedVersion: number, title: string): RenameBoardResult {
    const trimmedTitle = title.trim();
    const now = Date.now();

    return runInImmediateTransaction(this.handle, (): RenameBoardResult => {
      const existing = this.handle.db
        .prepare(
          `SELECT id, title, schema_version, version, created_at, updated_at
           FROM boards
           WHERE id = ?;`,
        )
        .get(id) as unknown as BoardMetadataRow | undefined;

      if (existing === undefined) {
        return { status: 'not_found' };
      }

      if (Number(existing.version) !== expectedVersion) {
        return {
          status: 'version_conflict',
          currentVersion: Number(existing.version),
          updatedAt: Number(existing.updated_at),
        };
      }

      const nextVersion = Number(existing.version) + 1;
      const result = this.handle.db
        .prepare(
          `UPDATE boards
           SET title = ?, version = ?, updated_at = ?
           WHERE id = ? AND version = ?;`,
        )
        .run(trimmedTitle, nextVersion, now, id, expectedVersion);

      return {
        status: 'updated',
        changes: Number(result.changes),
        board: {
          id: existing.id,
          title: trimmedTitle,
          schemaVersion: APP_SCHEMA_VERSION,
          version: nextVersion,
          createdAt: Number(existing.created_at),
          updatedAt: now,
        },
      };
    });
  }

  deleteBoard(id: string): { deleted: boolean; changes: number } {
    const res = this.handle.db.prepare('DELETE FROM boards WHERE id = ?;').run(id);
    const changes = Number(res.changes);
    return { deleted: changes > 0, changes };
  }

  exportBackup(boardId?: string): BackupEnvelope {
    if (boardId !== undefined) {
      const board = this.getBoard(boardId);
      if (board === null) {
        throw new Error(`BOARD_NOT_FOUND:${boardId}`);
      }
      return {
        format: 'local-mindmap-backup',
        schemaVersion: APP_SCHEMA_VERSION,
        scope: 'single',
        exportedAt: Date.now(),
        boards: [
          {
            id: board.id,
            title: board.title,
            document: board.document,
          },
        ],
      };
    }

    const rows = this.handle.db
      .prepare(
        `SELECT id, title, data_json
         FROM boards
         ORDER BY updated_at DESC, id ASC;`,
      )
      .all() as unknown as Array<{ id: string; title: string; data_json: string }>;

    return {
      format: 'local-mindmap-backup',
      schemaVersion: APP_SCHEMA_VERSION,
      scope: 'workspace',
      exportedAt: Date.now(),
      boards: rows.map((row) => ({
        id: row.id,
        title: row.title,
        document: parseStoredDocument(row.data_json),
      })),
    };
  }

  importBackup(envelope: BackupEnvelope): ImportBackupResponse {
    const warnings: string[] = [];
    const imported: ImportBackupResponse['imported'] = [];
    const now = Date.now();

    runInImmediateTransaction(this.handle, () => {
      const existingRows = this.handle.db
        .prepare('SELECT id FROM boards;')
        .all() as Array<{ id: string }>;
      const occupiedIds = new Set(existingRows.map((row) => row.id));

      const insertStmt = this.handle.db.prepare(
        `INSERT INTO boards (id, title, schema_version, version, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
      );

      for (const entry of envelope.boards) {
        const sanitized = sanitizeBoardDocumentLinks(
          entry.document as unknown as SanitizableBoardDoc,
        );
        if (sanitized.warnings.length > 0) {
          warnings.push(
            ...sanitized.warnings.map((w) => `[${entry.title}] ${w}`),
          );
        }
        const validatedDoc = BoardDocumentSchema.parse(sanitized.document);

        let assignedId = entry.id;
        let clonedFromCollision = false;
        if (occupiedIds.has(assignedId)) {
          assignedId = crypto.randomUUID();
          clonedFromCollision = true;
          warnings.push(
            `Board "${entry.title}" (${entry.id}) matched an existing ID and was imported as a non-destructive copy (${assignedId}).`,
          );
        }
        occupiedIds.add(assignedId);

        const nextTitle = clonedFromCollision ? `${entry.title} (Imported)` : entry.title;
        insertStmt.run(
          assignedId,
          nextTitle,
          APP_SCHEMA_VERSION,
          1,
          JSON.stringify(validatedDoc),
          now,
          now,
        );

        imported.push({
          sourceId: entry.id,
          assignedId,
          title: nextTitle,
          clonedFromCollision,
        });
      }
    });

    return { imported, warnings };
  }

  getThemeSetting(): ThemePreference {
    const row = this.handle.db
      .prepare(`SELECT value FROM settings WHERE key = 'theme';`)
      .get() as { value?: SQLInputValue } | undefined;

    if (row === undefined || typeof row.value !== 'string') {
      return 'system';
    }
    const parsed = ThemePreferenceSchema.safeParse(row.value);
    return parsed.success ? parsed.data : 'system';
  }

  setThemeSetting(theme: ThemePreference): { theme: ThemePreference; changes: number } {
    const validated = ThemePreferenceSchema.parse(theme);
    const res = this.handle.db
      .prepare(
        `INSERT INTO settings (key, value)
         VALUES ('theme', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
      )
      .run(validated);
    return {
      theme: validated,
      changes: Number(res.changes),
    };
  }

  async createSnapshotBackup(destPath: string): Promise<number> {
    return this.handle.sqlite.backup(this.handle.db, destPath);
  }
}
