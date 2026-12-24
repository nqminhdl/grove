import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { DB_USER_VERSION } from '../../shared/limits.ts';
import {
  assertRawDocumentWithinBounds,
  BoardDocumentSchema,
  extractDocumentSearchText,
} from '../../shared/schema.ts';

type SqliteModule = typeof import('node:sqlite');

interface DatabaseCtorOptions {
  timeout?: number;
}

type DatabaseCtor = new (location: string, options?: DatabaseCtorOptions) => DatabaseSync;

export interface SqlitePragmaState {
  journalMode: string;
  synchronous: number;
  busyTimeout: number;
  foreignKeys: number;
}

export interface DbCheckReport {
  integrityCheck: string;
  userVersion: number;
  boardCount: number;
  settingCount: number;
  assetCount: number;
  folderCount: number;
  chatMessageCount: number;
  pragmas: SqlitePragmaState;
}

export class SchemaVersionError extends Error {
  readonly detectedVersion: number;
  readonly expectedVersion: number;

  constructor(detectedVersion: number, expectedVersion: number) {
    super(
      `Unsupported database schema version ${detectedVersion} (application expects schemaVersion ${expectedVersion}). Upgrade the application or inspect ./data/backups/ before continuing.`,
    );
    this.name = 'SchemaVersionError';
    this.detectedVersion = detectedVersion;
    this.expectedVersion = expectedVersion;
  }
}

export interface SqliteDatabaseHandle {
  readonly db: DatabaseSync;
  readonly sqlite: SqliteModule;
  readonly sqliteClass: 'Database' | 'DatabaseSync';
  readonly dbPath: string;
  readonly pragmas: SqlitePragmaState;
  getUserVersion: () => number;
  runDbCheck: (options?: { verifyIntegrity?: boolean }) => DbCheckReport;
  getByteSizes: () => { dbBytes: number; walBytes: number };
  checkpointAndClose: () => void;
}

function readSinglePragmaValue(db: DatabaseSync, pragmaName: string): string | number {
  const row = db.prepare(`PRAGMA ${pragmaName};`).get() as Record<string, unknown> | undefined;
  if (row === undefined) {
    throw new Error(`PRAGMA ${pragmaName} returned no rows.`);
  }
  const firstKey = Object.keys(row)[0];
  if (firstKey === undefined) {
    throw new Error(`PRAGMA ${pragmaName} returned an empty object.`);
  }
  const val = row[firstKey];
  if (typeof val === 'string' || typeof val === 'number') {
    return val;
  }
  if (typeof val === 'bigint') {
    return Number(val);
  }
  throw new Error(`PRAGMA ${pragmaName} returned unexpected type ${typeof val}.`);
}

function runImmediate(db: DatabaseSync, fn: () => void): void {
  db.exec('BEGIN IMMEDIATE;');
  try {
    fn();
    db.exec('COMMIT;');
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if connection already aborted.
    }
    throw error;
  }
}

function initializeSchemaV2(db: DatabaseSync): void {
  runImmediate(db, () => {
    const currentVersion = Number(readSinglePragmaValue(db, 'user_version'));
    if (currentVersion !== 0) {
      return;
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS boards (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        schema_version INTEGER NOT NULL DEFAULT 2,
        version INTEGER NOT NULL DEFAULT 1,
        folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        thumbnail_svg TEXT,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_boards_updated_at
        ON boards (updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_boards_folder_id
        ON boards (folder_id);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        data BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        orphan_since INTEGER
      ) STRICT;

      CREATE TABLE IF NOT EXISTS board_assets (
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        unreferenced_since INTEGER,
        PRIMARY KEY (board_id, asset_id)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_board_assets_asset_id
        ON board_assets (asset_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS boards_fts USING fts5(
        board_id UNINDEXED,
        title,
        tags_text,
        content_text
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        seq INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_chat_messages_board_seq
        ON chat_messages (board_id, seq);

      PRAGMA user_version = ${DB_USER_VERSION};
    `);
  });
}

function extractFallbackPlainText(raw: unknown): string {
  const parts: string[] = [];
  const stack: unknown[] = [raw];
  let visited = 0;
  while (stack.length > 0 && visited < 10000) {
    const val = stack.pop();
    visited += 1;
    if (val === null || val === undefined || typeof val !== 'object') {
      continue;
    }
    const obj = val as Record<string, unknown>;
    if (typeof obj.text === 'string' && obj.text.trim().length > 0) {
      parts.push(obj.text.trim());
    }
    if (Array.isArray(obj.elements)) {
      for (let i = obj.elements.length - 1; i >= 0; i -= 1) stack.push(obj.elements[i]);
    }
    if (Array.isArray(obj.children)) {
      for (let i = obj.children.length - 1; i >= 0; i -= 1) stack.push(obj.children[i]);
    }
    if (obj.data && typeof obj.data === 'object') {
      stack.push(obj.data);
    }
    if (obj.topic && typeof obj.topic === 'object') {
      stack.push(obj.topic);
    }
  }
  return parts.join(' ');
}

async function migrateV1ToV2(
  db: DatabaseSync,
  sqlite: SqliteModule,
  dbPath: string,
): Promise<void> {
  if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
    const backupsDir = path.join(path.dirname(dbPath), 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const backupFile = path.join(backupsDir, `pre-v2-${Date.now()}.db`);
    const tmpBackupFile = `${backupFile}.tmp`;
    try {
      await sqlite.backup(db, tmpBackupFile);
      fs.renameSync(tmpBackupFile, backupFile);
    } catch (error) {
      fs.rmSync(tmpBackupFile, { force: true });
      throw error;
    }
  }

  runImmediate(db, () => {
    const currentVersion = Number(readSinglePragmaValue(db, 'user_version'));
    if (currentVersion >= 2) {
      return;
    }
    if (currentVersion !== 1) {
      throw new SchemaVersionError(currentVersion, DB_USER_VERSION);
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        data BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        orphan_since INTEGER
      ) STRICT;

      CREATE TABLE IF NOT EXISTS board_assets (
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        unreferenced_since INTEGER,
        PRIMARY KEY (board_id, asset_id)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_board_assets_asset_id
        ON board_assets (asset_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS boards_fts USING fts5(
        board_id UNINDEXED,
        title,
        tags_text,
        content_text
      );
    `);

    const assetCols = db.prepare('PRAGMA table_info(assets);').all() as Array<{ name: string }>;
    if (!assetCols.some((c) => c.name === 'orphan_since')) {
      db.exec('ALTER TABLE assets ADD COLUMN orphan_since INTEGER;');
    }

    const cols = db.prepare('PRAGMA table_info(boards);').all() as Array<{ name: string }>;
    const existingCols = new Set(cols.map((c) => c.name));
    if (!existingCols.has('folder_id')) {
      db.exec('ALTER TABLE boards ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;');
    }
    if (!existingCols.has('tags_json')) {
      db.exec("ALTER TABLE boards ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!existingCols.has('thumbnail_svg')) {
      db.exec('ALTER TABLE boards ADD COLUMN thumbnail_svg TEXT;');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_boards_folder_id ON boards (folder_id);');

    const rows = db
      .prepare('SELECT id, title, tags_json, data_json FROM boards;')
      .all() as Array<{ id: string; title: string; tags_json: string; data_json: string }>;
    db.exec('DELETE FROM boards_fts;');
    const insertFts = db.prepare(
      'INSERT INTO boards_fts (board_id, title, tags_text, content_text) VALUES (?, ?, ?, ?);',
    );
    for (const row of rows) {
      let contentText = '';
      try {
        const rawJson: unknown = JSON.parse(row.data_json);
        assertRawDocumentWithinBounds(rawJson);
        const parsed = BoardDocumentSchema.safeParse(rawJson);
        contentText = parsed.success
          ? extractDocumentSearchText(parsed.data)
          : extractFallbackPlainText(rawJson);
      } catch {
        contentText = '';
      }
      let tagsText = '';
      try {
        const tagsArr = JSON.parse(row.tags_json) as unknown;
        if (Array.isArray(tagsArr)) {
          tagsText = tagsArr.filter((t): t is string => typeof t === 'string').join(' ');
        }
      } catch {
        tagsText = '';
      }
      insertFts.run(row.id, row.title, tagsText, contentText);
    }

    db.exec(`PRAGMA user_version = 2;`);
  });
}

async function migrateV2ToV3(
  db: DatabaseSync,
  sqlite: SqliteModule,
  dbPath: string,
): Promise<void> {
  if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
    const backupsDir = path.join(path.dirname(dbPath), 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const backupFile = path.join(backupsDir, `pre-v3-${Date.now()}.db`);
    const tmpBackupFile = `${backupFile}.tmp`;
    try {
      await sqlite.backup(db, tmpBackupFile);
      fs.renameSync(tmpBackupFile, backupFile);
    } catch (error) {
      fs.rmSync(tmpBackupFile, { force: true });
      throw error;
    }
  }

  runImmediate(db, () => {
    const currentVersion = Number(readSinglePragmaValue(db, 'user_version'));
    if (currentVersion >= DB_USER_VERSION) {
      return;
    }
    if (currentVersion !== 2) {
      throw new SchemaVersionError(currentVersion, DB_USER_VERSION);
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        seq INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_chat_messages_board_seq
        ON chat_messages (board_id, seq);

      PRAGMA user_version = ${DB_USER_VERSION};
    `);
  });
}

function ensureRequiredTablesExist(db: DatabaseSync): void {
  const required = ['boards', 'settings', 'folders', 'assets', 'board_assets', 'boards_fts', 'chat_messages'];
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${required.map(() => '?').join(', ')});`,
    )
    .all(...required) as Array<{ name: string }>;
  const names = new Set(rows.map((r) => r.name));
  const missing = required.filter((name) => !names.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Database has user_version = ${DB_USER_VERSION} but required tables (${missing.join(', ')}) are missing.`,
    );
  }
  const assetCols = db.prepare('PRAGMA table_info(assets);').all() as Array<{ name: string }>;
  if (!assetCols.some((c) => c.name === 'orphan_since')) {
    db.exec('ALTER TABLE assets ADD COLUMN orphan_since INTEGER;');
  }
}

/**
 * Dynamically imports `node:sqlite`, enforces WAL/concurrency pragmas, validates `PRAGMA user_version`,
 * migrates v1 schemas safely (with pre-upgrade backup snapshots), and exposes repository helpers.
 */
export async function openMindmapDatabase(dbPath: string): Promise<SqliteDatabaseHandle> {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const sqlite = await import('node:sqlite');
  const maybeModern = sqlite as unknown as { Database?: DatabaseCtor };
  const usingDatabaseAlias = typeof maybeModern.Database === 'function';
  const DatabaseConstructor: DatabaseCtor = usingDatabaseAlias
    ? maybeModern.Database!
    : (sqlite.DatabaseSync as unknown as DatabaseCtor);
  const sqliteClass: 'Database' | 'DatabaseSync' = usingDatabaseAlias
    ? 'Database'
    : 'DatabaseSync';

  const db = new DatabaseConstructor(dbPath, { timeout: 5000 });
  let closed = false;

  const safeClose = (): void => {
    if (!closed) {
      closed = true;
      db.close();
    }
  };

  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');

    const journalModeRaw = String(readSinglePragmaValue(db, 'journal_mode')).toLowerCase();
    const expectedModes = dbPath === ':memory:' ? ['memory', 'wal'] : ['wal'];
    if (!expectedModes.includes(journalModeRaw)) {
      throw new Error(`Expected SQLite journal_mode ${expectedModes.join('/')} but got "${journalModeRaw}".`);
    }

    const synchronous = Number(readSinglePragmaValue(db, 'synchronous'));
    if (synchronous !== 1) {
      throw new Error(`Expected SQLite synchronous=1 (NORMAL) but got ${synchronous}.`);
    }

    const busyTimeout = Number(readSinglePragmaValue(db, 'busy_timeout'));
    if (busyTimeout !== 5000) {
      throw new Error(`Expected SQLite busy_timeout=5000 but got ${busyTimeout}.`);
    }

    const foreignKeys = Number(readSinglePragmaValue(db, 'foreign_keys'));
    if (foreignKeys !== 1) {
      throw new Error(`Expected SQLite foreign_keys=1 (ON) but got ${foreignKeys}.`);
    }

    const pragmas: SqlitePragmaState = {
      journalMode: journalModeRaw,
      synchronous,
      busyTimeout,
      foreignKeys,
    };

    const userVersion = Number(readSinglePragmaValue(db, 'user_version'));
    if (!Number.isInteger(userVersion) || userVersion < 0 || userVersion > DB_USER_VERSION) {
      throw new SchemaVersionError(userVersion, DB_USER_VERSION);
    }

    if (userVersion === 0) {
      initializeSchemaV2(db);
    } else {
      if (userVersion === 1) {
        await migrateV1ToV2(db, sqlite, dbPath);
      }
      if (Number(readSinglePragmaValue(db, 'user_version')) === 2) {
        await migrateV2ToV3(db, sqlite, dbPath);
      }
      ensureRequiredTablesExist(db);
    }

    const getUserVersion = (): number => Number(readSinglePragmaValue(db, 'user_version'));

    const runDbCheck = (options: { verifyIntegrity?: boolean } = {}): DbCheckReport => {
      let integrityCheck = 'skipped';
      if (options.verifyIntegrity !== false) {
        const integrityRow = db.prepare('PRAGMA integrity_check;').get() as
          | { integrity_check?: string }
          | undefined;
        integrityCheck = integrityRow?.integrity_check ?? 'unknown';
      }
      const boardsCountRow = db.prepare('SELECT COUNT(*) AS count FROM boards;').get() as
        | { count: number | bigint }
        | undefined;
      const settingsCountRow = db.prepare('SELECT COUNT(*) AS count FROM settings;').get() as
        | { count: number | bigint }
        | undefined;
      const assetsCountRow = db.prepare('SELECT COUNT(*) AS count FROM assets;').get() as
        | { count: number | bigint }
        | undefined;
      const foldersCountRow = db.prepare('SELECT COUNT(*) AS count FROM folders;').get() as
        | { count: number | bigint }
        | undefined;
      const chatMessagesCountRow = db.prepare('SELECT COUNT(*) AS count FROM chat_messages;').get() as
        | { count: number | bigint }
        | undefined;

      return {
        integrityCheck,
        userVersion: getUserVersion(),
        boardCount: Number(boardsCountRow?.count ?? 0),
        settingCount: Number(settingsCountRow?.count ?? 0),
        assetCount: Number(assetsCountRow?.count ?? 0),
        folderCount: Number(foldersCountRow?.count ?? 0),
        chatMessageCount: Number(chatMessagesCountRow?.count ?? 0),
        pragmas,
      };
    };

    const getByteSizes = (): { dbBytes: number; walBytes: number } => {
      if (dbPath === ':memory:') {
        return { dbBytes: 0, walBytes: 0 };
      }
      const statSize = (filePath: string): number => {
        try {
          return fs.statSync(filePath).size;
        } catch {
          return 0;
        }
      };
      return {
        dbBytes: statSize(dbPath),
        walBytes: statSize(`${dbPath}-wal`),
      };
    };

    const checkpointAndClose = (): void => {
      if (closed) {
        return;
      }
      try {
        if (dbPath !== ':memory:') {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        }
      } finally {
        safeClose();
      }
    };

    return {
      db,
      sqlite,
      sqliteClass,
      dbPath,
      pragmas,
      getUserVersion,
      runDbCheck,
      getByteSizes,
      checkpointAndClose,
    };
  } catch (error) {
    safeClose();
    throw error;
  }
}
