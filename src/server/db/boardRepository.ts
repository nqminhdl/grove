import crypto from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  APP_SCHEMA_VERSION,
  ASSET_ORPHAN_GRACE_MS,
  SHA256_HEX_RE,
  type AllowedImageMimeType,
} from '../../shared/limits.ts';
import {
  extractLocalAssetId,
  sanitizeBoardDocumentLinks,
  sanitizeThumbnailSvg,
  type SanitizableBoardDoc,
} from '../../shared/sanitize.ts';
import {
  assertRawDocumentWithinBounds,
  BoardDocumentSchema,
  BoardTagsArraySchema,
  collectDocumentAssetIds,
  createStarterBoardDocument,
  extractDocumentSearchText,
  isMindCanvasElement,
  ThemePreferenceSchema,
  type AssetUploadResponse,
  type BackupAssetEntry,
  type BackupEnvelope,
  type BoardDocument,
  type BoardMetadata,
  type BoardRecord,
  type FolderRecord,
  type ImportBackupResponse,
  type MindElement,
  type SearchResultItem,
  type ThemePreference,
} from '../../shared/schema.ts';
import { validateBinaryImageAsset } from './assetValidation.ts';
import type { SqliteDatabaseHandle } from './sqlite.ts';

interface BoardMetadataRow {
  id: string;
  title: string;
  schema_version: number;
  version: number;
  folder_id: string | null;
  tags_json: string;
  thumbnail_svg: string | null;
  created_at: number;
  updated_at: number;
}

interface BoardFullRow extends BoardMetadataRow {
  data_json: string;
}

interface FolderRow {
  id: string;
  name: string;
  created_at: number;
  updated_at: number;
}

interface AssetRow {
  id: string;
  mime_type: string;
  byte_size: number;
  data: Uint8Array;
  created_at: number;
}

export type UpdateBoardResult =
  | { status: 'updated'; board: BoardRecord; changes: number }
  | { status: 'not_found' }
  | { status: 'version_conflict'; currentVersion: number; updatedAt: number };

export type RenameBoardResult =
  | { status: 'updated'; board: BoardMetadata; changes: number }
  | { status: 'not_found' }
  | { status: 'version_conflict'; currentVersion: number; updatedAt: number };

function parseTagsJson(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    const validated = BoardTagsArraySchema.safeParse(parsed);
    return validated.success ? validated.data : [];
  } catch {
    return [];
  }
}

function toMetadata(row: BoardMetadataRow): BoardMetadata {
  const schemaVersion = Number(row.schema_version) === 1 ? 1 : 2;
  return {
    id: row.id,
    title: row.title,
    schemaVersion,
    version: Number(row.version),
    folderId: row.folder_id ?? null,
    tags: parseTagsJson(row.tags_json),
    thumbnailSvg: sanitizeThumbnailSvg(row.thumbnail_svg),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toFolder(row: FolderRow): FolderRecord {
  return {
    id: row.id,
    name: row.name,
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

export class StoredBoardCorruptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoredBoardCorruptError';
  }
}

function parseStoredDocument(dataJson: string): BoardDocument {
  const parsedJson: unknown = JSON.parse(dataJson);
  assertRawDocumentWithinBounds(parsedJson);
  const parsed = BoardDocumentSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new StoredBoardCorruptError(parsed.error.issues[0]?.message ?? 'Stored board document is corrupt.');
  }
  return parsed.data;
}

/** Escapes user search tokens into safe SQLite FTS5 prefix expressions (`"token"*`). */
export function buildSafeFtsPrefixQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/[^\p{L}\p{N}_-]+/u)
    .map((t) => t.replace(/"/g, '').trim())
    .filter((t) => t.length > 0)
    .slice(0, 10);

  if (tokens.length === 0) {
    return null;
  }
  return tokens.map((t) => `"${t}"*`).join(' ');
}

function rewriteAssetUrlsInDocument(
  doc: BoardDocument,
  assetIdMap: ReadonlyMap<string, string>,
): BoardDocument {
  if (assetIdMap.size === 0) return doc;
  const remapUrl = (url: string): string => {
    const id = extractLocalAssetId(url);
    if (id === null) return url;
    const mapped = assetIdMap.get(id);
    return mapped !== undefined ? `/api/assets/${mapped}` : url;
  };
  const walkMind = (node: MindElement): MindElement => ({
    ...node,
    data: {
      ...node.data,
      ...(node.data.image !== undefined
        ? { image: { ...node.data.image, url: remapUrl(node.data.image.url) } }
        : {}),
    },
    children: node.children.map(walkMind),
  });
  return {
    ...doc,
    elements: doc.elements.map((el) => {
      if (isMindCanvasElement(el)) return walkMind(el);
      if (el.type === 'image') return { ...el, url: remapUrl(el.url) };
      return el;
    }),
  } as BoardDocument;
}

export class BoardRepository {
  private readonly handle: SqliteDatabaseHandle;

  constructor(handle: SqliteDatabaseHandle) {
    this.handle = handle;
  }

  private syncBoardIndexAndAssets(
    boardId: string,
    title: string,
    tags: readonly string[],
    doc: BoardDocument,
    now: number,
  ): void {
    const contentText = extractDocumentSearchText(doc);
    const tagsText = tags.join(' ');
    this.handle.db.prepare('DELETE FROM boards_fts WHERE board_id = ?;').run(boardId);
    this.handle.db
      .prepare('INSERT INTO boards_fts (board_id, title, tags_text, content_text) VALUES (?, ?, ?, ?);')
      .run(boardId, title, tagsText, contentText);

    const referencedIds = collectDocumentAssetIds(doc);
    const validIds: string[] = [];
    for (const assetId of referencedIds) {
      const exists = this.handle.db
        .prepare('SELECT 1 FROM assets WHERE id = ?;')
        .get(assetId);
      if (exists !== undefined) {
        validIds.push(assetId);
      }
    }

    const upsertRef = this.handle.db.prepare(
      `INSERT INTO board_assets (board_id, asset_id, unreferenced_since)
       VALUES (?, ?, NULL)
       ON CONFLICT(board_id, asset_id) DO UPDATE SET unreferenced_since = NULL;`,
    );
    const clearAssetOrphan = this.handle.db.prepare(
      'UPDATE assets SET orphan_since = NULL WHERE id = ?;',
    );
    for (const assetId of validIds) {
      upsertRef.run(boardId, assetId);
      clearAssetOrphan.run(assetId);
    }

    if (validIds.length === 0) {
      this.handle.db
        .prepare(
          `UPDATE board_assets
           SET unreferenced_since = ?
           WHERE board_id = ? AND unreferenced_since IS NULL;`,
        )
        .run(now, boardId);
    } else {
      const placeholders = validIds.map(() => '?').join(', ');
      this.handle.db
        .prepare(
          `UPDATE board_assets
           SET unreferenced_since = ?
           WHERE board_id = ? AND unreferenced_since IS NULL AND asset_id NOT IN (${placeholders});`,
        )
        .run(now, boardId, ...validIds);
    }

    this.handle.db
      .prepare(
        `UPDATE assets
         SET orphan_since = COALESCE(orphan_since, ?)
         WHERE NOT EXISTS (
           SELECT 1 FROM board_assets
           WHERE board_assets.asset_id = assets.id
             AND board_assets.unreferenced_since IS NULL
         );`,
      )
      .run(now);
  }

  listBoards(options: { folderId?: string | null; tag?: string } = {}): BoardMetadata[] {
    let sql = `SELECT id, title, schema_version, version, folder_id, tags_json, thumbnail_svg, created_at, updated_at
               FROM boards`;
    const conditions: string[] = [];
    const params: SQLInputValue[] = [];

    if (options.folderId !== undefined) {
      if (options.folderId === null || options.folderId === '__unfiled__') {
        conditions.push('folder_id IS NULL');
      } else {
        conditions.push('folder_id = ?');
        params.push(options.folderId);
      }
    }

    if (conditions.length > 0) {
      sql += ` WHERE ${conditions.join(' AND ')}`;
    }
    sql += ' ORDER BY updated_at DESC, id ASC;';

    const rows = this.handle.db
      .prepare(sql)
      .all(...params) as unknown as BoardMetadataRow[];

    const mapped = rows.map(toMetadata);
    if (options.tag !== undefined && options.tag.trim().length > 0) {
      const needle = options.tag.trim().toLowerCase();
      return mapped.filter((b) => b.tags.some((t) => t.toLowerCase() === needle));
    }
    return mapped;
  }

  getBoard(id: string): BoardRecord | null {
    const row = this.handle.db
      .prepare(
        `SELECT id, title, schema_version, version, folder_id, tags_json, thumbnail_svg, data_json, created_at, updated_at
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

  createBoard(
    title: string,
    inputDocument?: BoardDocument,
    options: { folderId?: string | null; tags?: string[] } = {},
  ): { board: BoardRecord; changes: number } {
    const trimmedTitle = title.trim() || 'Untitled Board';
    const rawDoc = inputDocument ?? createStarterBoardDocument(trimmedTitle, APP_SCHEMA_VERSION);
    assertRawDocumentWithinBounds(rawDoc);
    const { document } = sanitizeBoardDocumentLinks(
      rawDoc as unknown as SanitizableBoardDoc,
    );
    const validatedDoc = BoardDocumentSchema.parse(document);
    const id = crypto.randomUUID();
    const now = Date.now();
    const dataJson = JSON.stringify(validatedDoc);
    const tags = BoardTagsArraySchema.parse(options.tags ?? []);
    const tagsJson = JSON.stringify(tags);
    const folderId = options.folderId ?? null;

    return runInImmediateTransaction(this.handle, () => {
      if (folderId !== null) {
        const folderExists = this.handle.db
          .prepare('SELECT 1 FROM folders WHERE id = ?;')
          .get(folderId);
        if (folderExists === undefined) {
          throw new Error(`FOLDER_NOT_FOUND:${folderId}`);
        }
      }

      const res = this.handle.db
        .prepare(
          `INSERT INTO boards (id, title, schema_version, version, folder_id, tags_json, thumbnail_svg, data_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?);`,
        )
        .run(
          id,
          trimmedTitle,
          validatedDoc.schemaVersion,
          1,
          folderId,
          tagsJson,
          dataJson,
          now,
          now,
        );

      this.syncBoardIndexAndAssets(id, trimmedTitle, tags, validatedDoc, now);

      return {
        changes: Number(res.changes),
        board: {
          id,
          title: trimmedTitle,
          schemaVersion: validatedDoc.schemaVersion,
          version: 1,
          folderId,
          tags,
          thumbnailSvg: null,
          createdAt: now,
          updatedAt: now,
          document: validatedDoc,
        },
      };
    });
  }

  updateBoard(
    id: string,
    expectedVersion: number,
    inputDocument: BoardDocument,
    title?: string,
    thumbnailSvg?: string | null,
  ): UpdateBoardResult {
    assertRawDocumentWithinBounds(inputDocument);
    const { document } = sanitizeBoardDocumentLinks(
      inputDocument as unknown as SanitizableBoardDoc,
    );
    const validatedDoc = BoardDocumentSchema.parse(document);
    const dataJson = JSON.stringify(validatedDoc);
    const now = Date.now();

    return runInImmediateTransaction(this.handle, (): UpdateBoardResult => {
      const existing = this.handle.db
        .prepare(
          `SELECT id, title, schema_version, version, folder_id, tags_json, thumbnail_svg, created_at, updated_at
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
      const nextThumbnail =
        thumbnailSvg !== undefined
          ? sanitizeThumbnailSvg(thumbnailSvg)
          : sanitizeThumbnailSvg(existing.thumbnail_svg);
      const nextVersion = Number(existing.version) + 1;
      const tags = parseTagsJson(existing.tags_json);

      const result = this.handle.db
        .prepare(
          `UPDATE boards
           SET title = ?, schema_version = ?, version = ?, thumbnail_svg = ?, data_json = ?, updated_at = ?
           WHERE id = ? AND version = ?;`,
        )
        .run(
          nextTitle,
          validatedDoc.schemaVersion,
          nextVersion,
          nextThumbnail,
          dataJson,
          now,
          id,
          expectedVersion,
        );

      this.syncBoardIndexAndAssets(id, nextTitle, tags, validatedDoc, now);

      return {
        status: 'updated',
        changes: Number(result.changes),
        board: {
          id: existing.id,
          title: nextTitle,
          schemaVersion: validatedDoc.schemaVersion,
          version: nextVersion,
          folderId: existing.folder_id ?? null,
          tags,
          thumbnailSvg: nextThumbnail,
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
          `SELECT id, title, schema_version, version, folder_id, tags_json, thumbnail_svg, created_at, updated_at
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

      this.handle.db
        .prepare('UPDATE boards_fts SET title = ? WHERE board_id = ?;')
        .run(trimmedTitle, id);

      return {
        status: 'updated',
        changes: Number(result.changes),
        board: toMetadata({
          ...existing,
          title: trimmedTitle,
          version: nextVersion,
          updated_at: now,
        }),
      };
    });
  }

  updateBoardMeta(
    id: string,
    expectedVersion: number,
    meta: { folderId?: string | null; tags?: string[] },
  ): RenameBoardResult {
    const now = Date.now();

    return runInImmediateTransaction(this.handle, (): RenameBoardResult => {
      const existing = this.handle.db
        .prepare(
          `SELECT id, title, schema_version, version, folder_id, tags_json, thumbnail_svg, created_at, updated_at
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

      const nextFolderId = meta.folderId !== undefined ? meta.folderId : (existing.folder_id ?? null);
      if (nextFolderId !== null) {
        const folderExists = this.handle.db
          .prepare('SELECT 1 FROM folders WHERE id = ?;')
          .get(nextFolderId);
        if (folderExists === undefined) {
          throw new Error(`FOLDER_NOT_FOUND:${nextFolderId}`);
        }
      }

      const nextTags =
        meta.tags !== undefined
          ? Array.from(new Set(BoardTagsArraySchema.parse(meta.tags)))
          : parseTagsJson(existing.tags_json);
      const nextTagsJson = JSON.stringify(nextTags);
      const nextVersion = Number(existing.version) + 1;

      const result = this.handle.db
        .prepare(
          `UPDATE boards
           SET folder_id = ?, tags_json = ?, version = ?, updated_at = ?
           WHERE id = ? AND version = ?;`,
        )
        .run(nextFolderId, nextTagsJson, nextVersion, now, id, expectedVersion);

      this.handle.db
        .prepare('UPDATE boards_fts SET tags_text = ? WHERE board_id = ?;')
        .run(nextTags.join(' '), id);

      return {
        status: 'updated',
        changes: Number(result.changes),
        board: toMetadata({
          ...existing,
          folder_id: nextFolderId,
          tags_json: nextTagsJson,
          version: nextVersion,
          updated_at: now,
        }),
      };
    });
  }

  deleteBoard(id: string): { deleted: boolean; changes: number } {
    const now = Date.now();
    return runInImmediateTransaction(this.handle, () => {
      // Preserve the 30-minute orphan grace window for assets detached by board deletion
      // before ON DELETE CASCADE removes board_assets rows.
      this.handle.db
        .prepare(
          `UPDATE assets
           SET orphan_since = COALESCE(orphan_since, ?)
           WHERE id IN (SELECT asset_id FROM board_assets WHERE board_id = ?)
             AND NOT EXISTS (
               SELECT 1 FROM board_assets other
               WHERE other.asset_id = assets.id
                 AND other.board_id != ?
                 AND other.unreferenced_since IS NULL
             );`,
        )
        .run(now, id, id);
      this.handle.db.prepare('DELETE FROM boards_fts WHERE board_id = ?;').run(id);
      const res = this.handle.db.prepare('DELETE FROM boards WHERE id = ?;').run(id);
      const changes = Number(res.changes);
      return { deleted: changes > 0, changes };
    });
  }

  listFolders(): FolderRecord[] {
    const rows = this.handle.db
      .prepare('SELECT id, name, created_at, updated_at FROM folders ORDER BY name COLLATE NOCASE ASC;')
      .all() as unknown as FolderRow[];
    return rows.map(toFolder);
  }

  createFolder(name: string): FolderRecord {
    const trimmed = name.trim();
    const now = Date.now();
    const id = crypto.randomUUID();
    this.handle.db
      .prepare('INSERT INTO folders (id, name, created_at, updated_at) VALUES (?, ?, ?, ?);')
      .run(id, trimmed, now, now);
    return { id, name: trimmed, createdAt: now, updatedAt: now };
  }

  renameFolder(id: string, name: string): FolderRecord | null {
    const trimmed = name.trim();
    const now = Date.now();
    const res = this.handle.db
      .prepare('UPDATE folders SET name = ?, updated_at = ? WHERE id = ?;')
      .run(trimmed, now, id);
    if (Number(res.changes) === 0) {
      return null;
    }
    const row = this.handle.db
      .prepare('SELECT id, name, created_at, updated_at FROM folders WHERE id = ?;')
      .get(id) as unknown as FolderRow;
    return toFolder(row);
  }

  deleteFolder(id: string): boolean {
    const res = this.handle.db.prepare('DELETE FROM folders WHERE id = ?;').run(id);
    return Number(res.changes) > 0;
  }

  searchBoards(options: {
    q?: string;
    folderId?: string | null;
    tag?: string;
    limit?: number;
  }): SearchResultItem[] {
    const ftsQuery = options.q ? buildSafeFtsPrefixQuery(options.q) : null;
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));

    if (ftsQuery === null) {
      return this.listBoards({ folderId: options.folderId, tag: options.tag })
        .slice(0, limit)
        .map((b) => ({
          boardId: b.id,
          title: b.title,
          folderId: b.folderId,
          tags: b.tags,
          snippet: '',
          updatedAt: b.updatedAt,
        }));
    }

    const conditions = ['boards_fts MATCH ?'];
    const params: SQLInputValue[] = [ftsQuery];

    if (options.folderId !== undefined) {
      if (options.folderId === null || options.folderId === '__unfiled__') {
        conditions.push('b.folder_id IS NULL');
      } else {
        conditions.push('b.folder_id = ?');
        params.push(options.folderId);
      }
    }

    if (options.tag !== undefined && options.tag.trim().length > 0) {
      conditions.push(
        'EXISTS (SELECT 1 FROM json_each(b.tags_json) WHERE lower(value) = lower(?))',
      );
      params.push(options.tag.trim());
    }

    const rows = this.handle.db
      .prepare(
        `SELECT b.id AS board_id,
                b.title AS title,
                b.folder_id AS folder_id,
                b.tags_json AS tags_json,
                b.updated_at AS updated_at,
                snippet(boards_fts, 3, '', '', '...', 16) AS snippet
         FROM boards_fts
         JOIN boards b ON b.id = boards_fts.board_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY bm25(boards_fts), b.updated_at DESC
         LIMIT ?;`,
      )
      .all(...params, limit) as Array<{
      board_id: string;
      title: string;
      folder_id: string | null;
      tags_json: string;
      updated_at: number;
      snippet: string | null;
    }>;

    return rows.map((r) => ({
      boardId: r.board_id,
      title: r.title,
      folderId: r.folder_id ?? null,
      tags: parseTagsJson(r.tags_json),
      snippet: r.snippet ?? '',
      updatedAt: Number(r.updated_at),
    }));
  }

  storeImageAsset(rawBytes: Uint8Array): AssetUploadResponse {
    const validated = validateBinaryImageAsset(rawBytes);
    const now = Date.now();
    this.handle.db
      .prepare(
        `INSERT INTO assets (id, mime_type, byte_size, data, created_at, orphan_since)
         VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET created_at = excluded.created_at, orphan_since = NULL;`,
      )
      .run(validated.id, validated.mimeType, validated.byteSize, validated.bytes, now);

    return {
      id: validated.id,
      mimeType: validated.mimeType,
      byteSize: validated.byteSize,
      width: validated.width,
      height: validated.height,
      url: `/api/assets/${validated.id}`,
    };
  }

  getImageAsset(id: string): {
    id: string;
    mimeType: AllowedImageMimeType;
    byteSize: number;
    data: Buffer;
  } | null {
    const normalized = id.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(normalized)) {
      return null;
    }
    const row = this.handle.db
      .prepare('SELECT id, mime_type, byte_size, data, created_at FROM assets WHERE id = ?;')
      .get(normalized) as unknown as AssetRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      id: row.id,
      mimeType: row.mime_type as AllowedImageMimeType,
      byteSize: Number(row.byte_size),
      data: Buffer.from(row.data),
    };
  }

  sweepOrphanAssets(now = Date.now(), graceMs = ASSET_ORPHAN_GRACE_MS): number {
    const cutoff = now - graceMs;
    return runInImmediateTransaction(this.handle, () => {
      this.handle.db
        .prepare('DELETE FROM board_assets WHERE unreferenced_since IS NOT NULL AND unreferenced_since <= ?;')
        .run(cutoff);
      const res = this.handle.db
        .prepare(
          `DELETE FROM assets
           WHERE COALESCE(orphan_since, created_at) <= ?
             AND id NOT IN (SELECT DISTINCT asset_id FROM board_assets);`,
        )
        .run(cutoff);
      return Number(res.changes);
    });
  }

  exportBackup(boardId?: string): BackupEnvelope {
    const folders = this.listFolders();
    const folderNamesById = new Map(folders.map((f) => [f.id, f.name]));
    const collectAssets = (docs: BoardDocument[]): BackupAssetEntry[] => {
      const ids = new Set<string>();
      for (const doc of docs) {
        for (const id of collectDocumentAssetIds(doc)) {
          ids.add(id);
        }
      }
      const entries: BackupAssetEntry[] = [];
      for (const assetId of ids) {
        const asset = this.getImageAsset(assetId);
        if (asset !== null) {
          entries.push({
            id: asset.id,
            mimeType: asset.mimeType,
            dataBase64: asset.data.toString('base64'),
          });
        }
      }
      return entries;
    };

    if (boardId !== undefined) {
      const board = this.getBoard(boardId);
      if (board === null) {
        throw new Error(`BOARD_NOT_FOUND:${boardId}`);
      }
      const assets = collectAssets([board.document]);
      return {
        format: 'local-mindmap-backup',
        schemaVersion: APP_SCHEMA_VERSION,
        scope: 'single',
        exportedAt: Date.now(),
        boards: [
          {
            id: board.id,
            title: board.title,
            folderId: board.folderId,
            ...(board.folderId && folderNamesById.has(board.folderId)
              ? { folderName: folderNamesById.get(board.folderId)! }
              : {}),
            tags: board.tags,
            thumbnailSvg: board.thumbnailSvg,
            document: board.document,
          },
        ],
        ...(assets.length > 0 ? { assets } : {}),
      };
    }

    const rows = this.handle.db
      .prepare(
        `SELECT id, title, folder_id, tags_json, thumbnail_svg, data_json
         FROM boards
         ORDER BY updated_at DESC, id ASC;`,
      )
      .all() as unknown as Array<{
      id: string;
      title: string;
      folder_id: string | null;
      tags_json: string;
      thumbnail_svg: string | null;
      data_json: string;
    }>;

    const parsedBoards = rows.map((row) => ({
      id: row.id,
      title: row.title,
      folderId: row.folder_id ?? null,
      ...(row.folder_id && folderNamesById.has(row.folder_id)
        ? { folderName: folderNamesById.get(row.folder_id)! }
        : {}),
      tags: parseTagsJson(row.tags_json),
      thumbnailSvg: sanitizeThumbnailSvg(row.thumbnail_svg),
      document: parseStoredDocument(row.data_json),
    }));
    const assets = collectAssets(parsedBoards.map((b) => b.document));

    return {
      format: 'local-mindmap-backup',
      schemaVersion: APP_SCHEMA_VERSION,
      scope: 'workspace',
      exportedAt: Date.now(),
      boards: parsedBoards,
      ...(assets.length > 0 ? { assets } : {}),
    };
  }

  importBackup(envelope: BackupEnvelope): ImportBackupResponse {
    const warnings: string[] = [];
    const imported: ImportBackupResponse['imported'] = [];
    const now = Date.now();

    runInImmediateTransaction(this.handle, () => {
      const assetIdMap = new Map<string, string>();
      for (const assetEntry of envelope.assets ?? []) {
        const bytes = Buffer.from(assetEntry.dataBase64, 'base64');
        const validated = validateBinaryImageAsset(bytes);
        this.handle.db
          .prepare(
            `INSERT INTO assets (id, mime_type, byte_size, data, created_at, orphan_since)
             VALUES (?, ?, ?, ?, ?, NULL)
             ON CONFLICT(id) DO UPDATE SET created_at = excluded.created_at, orphan_since = NULL;`,
          )
          .run(validated.id, validated.mimeType, validated.byteSize, validated.bytes, now);
        assetIdMap.set(assetEntry.id.toLowerCase(), validated.id);
      }

      const existingFolders = this.listFolders();
      const folderById = new Map(existingFolders.map((f) => [f.id, f]));
      const folderByName = new Map(existingFolders.map((f) => [f.name.toLowerCase(), f]));

      const existingRows = this.handle.db
        .prepare('SELECT id FROM boards;')
        .all() as Array<{ id: string }>;
      const occupiedIds = new Set(existingRows.map((row) => row.id));

      const insertStmt = this.handle.db.prepare(
        `INSERT INTO boards (id, title, schema_version, version, folder_id, tags_json, thumbnail_svg, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      );

      for (const entry of envelope.boards) {
        const remappedDoc = rewriteAssetUrlsInDocument(entry.document, assetIdMap);
        assertRawDocumentWithinBounds(remappedDoc);
        const sanitized = sanitizeBoardDocumentLinks(
          remappedDoc as unknown as SanitizableBoardDoc,
        );
        if (sanitized.warnings.length > 0) {
          warnings.push(
            ...sanitized.warnings.map((w) => `[${entry.title}] ${w}`),
          );
        }
        const validatedDoc = BoardDocumentSchema.parse(sanitized.document);

        let resolvedFolderId: string | null = null;
        if (entry.folderId && folderById.has(entry.folderId)) {
          resolvedFolderId = entry.folderId;
        } else if (entry.folderName) {
          const existingFolder = folderByName.get(entry.folderName.trim().toLowerCase());
          if (existingFolder !== undefined) {
            resolvedFolderId = existingFolder.id;
          } else {
            const newFolder = this.createFolder(entry.folderName);
            folderById.set(newFolder.id, newFolder);
            folderByName.set(newFolder.name.toLowerCase(), newFolder);
            resolvedFolderId = newFolder.id;
          }
        }

        const tags = Array.from(new Set(entry.tags ?? []));
        const thumbnail = sanitizeThumbnailSvg(entry.thumbnailSvg);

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
          validatedDoc.schemaVersion,
          1,
          resolvedFolderId,
          JSON.stringify(tags),
          thumbnail,
          JSON.stringify(validatedDoc),
          now,
          now,
        );

        this.syncBoardIndexAndAssets(assignedId, nextTitle, tags, validatedDoc, now);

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
