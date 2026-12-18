import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { APP_SCHEMA_VERSION } from '../../shared/limits.ts';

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
  runDbCheck: () => DbCheckReport;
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

function initializeSchemaV1(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS boards (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        schema_version INTEGER NOT NULL DEFAULT 1,
        version INTEGER NOT NULL DEFAULT 1,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_boards_updated_at
        ON boards (updated_at DESC);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;

      PRAGMA user_version = ${APP_SCHEMA_VERSION};
    `);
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

function ensureRequiredTablesExist(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('boards', 'settings');`,
    )
    .all() as Array<{ name: string }>;
  const names = new Set(rows.map((r) => r.name));
  if (!names.has('boards') || !names.has('settings')) {
    throw new Error(
      'Database has user_version = 1 but required tables ("boards", "settings") are missing.',
    );
  }
}

/**
 * Dynamically imports `node:sqlite`, enforces WAL/concurrency pragmas, validates `PRAGMA user_version`,
 * and initializes the two STRICT tables (`boards`, `settings`) when `user_version === 0`.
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
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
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
    if (userVersion > APP_SCHEMA_VERSION) {
      throw new SchemaVersionError(userVersion, APP_SCHEMA_VERSION);
    }

    if (userVersion === 0) {
      initializeSchemaV1(db);
    } else {
      ensureRequiredTablesExist(db);
    }

    const getUserVersion = (): number => Number(readSinglePragmaValue(db, 'user_version'));

    const runDbCheck = (): DbCheckReport => {
      const integrityRow = db.prepare('PRAGMA integrity_check;').get() as
        | { integrity_check?: string }
        | undefined;
      const integrityCheck = integrityRow?.integrity_check ?? 'unknown';
      const boardsCountRow = db.prepare('SELECT COUNT(*) AS count FROM boards;').get() as
        | { count: number | bigint }
        | undefined;
      const settingsCountRow = db.prepare('SELECT COUNT(*) AS count FROM settings;').get() as
        | { count: number | bigint }
        | undefined;

      return {
        integrityCheck,
        userVersion: getUserVersion(),
        boardCount: Number(boardsCountRow?.count ?? 0),
        settingCount: Number(settingsCountRow?.count ?? 0),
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
