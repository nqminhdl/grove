import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ZodError } from 'zod';
import {
  APP_SCHEMA_VERSION,
  DEFAULT_LM_STUDIO_URL,
  MAX_ASSET_UPLOAD_BYTES,
  MAX_BOARD_SAVE_BYTES,
  MAX_SETTINGS_BYTES,
  MAX_WORKSPACE_BACKUP_BYTES,
} from '../../shared/limits.ts';
import {
  BackupEnvelopeSchema,
  CreateBoardRequestSchema,
  createStarterBoardDocument,
  CreateFolderRequestSchema,
  DocumentBoundsError,
  HealthResponseSchema,
  RenameBoardRequestSchema,
  RenameFolderRequestSchema,
  UpdateBoardMetaRequestSchema,
  UpdateBoardRequestSchema,
  UpdateThemeRequestSchema,
} from '../../shared/schema.ts';
import { InvalidImageAssetError } from '../db/assetValidation.ts';
import { StoredBoardCorruptError, type BoardRepository } from '../db/boardRepository.ts';
import type { SqliteDatabaseHandle } from '../db/sqlite.ts';
import { logStderr, type RedactedLogFields } from '../logger.ts';
import {
  InvalidJsonError,
  PayloadTooLargeError,
  readBinaryBodyWithLimit,
  readJsonBodyWithLimit,
  validateMutationRequest,
} from '../security.ts';

import {
  handleChatHealth,
  handleClearBoardChat,
  handleGetBoardChat,
  handleGetChatSettings,
  handleShipBoardChat,
  handleStreamBoardChat,
  handleUpdateChatSettings,
} from './chatProxy.ts';

interface ApiContext {
  repo: BoardRepository;
  dbHandle: SqliteDatabaseHandle;
  boundPort: number;
  lmStudioUrl?: string;
}

class BadUrlEncodingError extends Error {
  constructor() {
    super('Malformed percent-encoded URL parameter.');
    this.name = 'BadUrlEncodingError';
  }
}

function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new BadUrlEncodingError();
  }
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): void {
  if (res.headersSent || res.writableEnded) {
    if (!res.destroyed) {
      res.destroy();
    }
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (statusCode === 413) {
    res.setHeader('Connection', 'close');
  }
  if (extraHeaders !== undefined) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(payload));
}

function sendError(
  res: http.ServerResponse,
  statusCode: number,
  code: string,
  error: string,
  requestId: string,
  extra?: { currentVersion?: number; updatedAt?: number },
): void {
  sendJson(res, statusCode, {
    error,
    code,
    requestId,
    ...(extra?.currentVersion !== undefined ? { currentVersion: extra.currentVersion } : {}),
    ...(extra?.updatedAt !== undefined ? { updatedAt: extra.updatedAt } : {}),
  });
}

async function unlinkSilent(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch {
    // Best-effort cleanup if already deleted.
  }
}

export async function handleApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: ApiContext,
): Promise<void> {
  const startedAt = performance.now();
  const requestId = crypto.randomUUID();
  res.setHeader('X-Request-Id', requestId);

  const method = (req.method ?? 'GET').toUpperCase();
  const pathname = url.pathname;
  const logMeta: RedactedLogFields = {
    op: `${method} ${pathname}`,
    requestId,
    method,
    path: pathname,
  };

  try {
    const isBinaryAssetUpload = method === 'POST' && pathname === '/api/assets';
    const mutationGuard = validateMutationRequest(req, ctx.boundPort, {
      allowBinaryImage: isBinaryAssetUpload,
    });
    if (!mutationGuard.ok) {
      logMeta.errorCode = mutationGuard.errorCode;
      sendError(res, mutationGuard.statusCode, mutationGuard.errorCode, mutationGuard.message, requestId);
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      logMeta.op = 'health';
      const checkReport = ctx.dbHandle.runDbCheck({ verifyIntegrity: false });
      const payload = HealthResponseSchema.parse({
        ok: true,
        nodeVersion: process.version,
        sqliteClass: ctx.dbHandle.sqliteClass,
        schemaVersion: APP_SCHEMA_VERSION,
        userVersion: checkReport.userVersion,
        pragmas: checkReport.pragmas,
        ...ctx.dbHandle.getByteSizes(),
        assetCount: checkReport.assetCount,
        folderCount: checkReport.folderCount,
        listenAddress: `127.0.0.1:${ctx.boundPort}`,
      });
      sendJson(res, 200, payload);
      return;
    }

    if (method === 'POST' && pathname === '/api/assets') {
      logMeta.op = 'assets.upload';
      const binary = await readBinaryBodyWithLimit(req, MAX_ASSET_UPLOAD_BYTES);
      const stored = ctx.repo.storeImageAsset(binary);
      sendJson(res, 201, { asset: stored });
      return;
    }

    const assetMatch = /^\/api\/assets\/([^/]+)$/.exec(pathname);
    if (assetMatch !== null && (method === 'GET' || method === 'HEAD')) {
      logMeta.op = 'assets.get';
      const assetId = safeDecodeParam(assetMatch[1] ?? '');
      const asset = ctx.repo.getImageAsset(assetId);
      if (asset === null) {
        logMeta.errorCode = 'ASSET_NOT_FOUND';
        sendError(res, 404, 'ASSET_NOT_FOUND', `Asset "${assetId}" not found.`, requestId);
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', asset.mimeType);
      res.setHeader('Content-Length', String(asset.byteSize));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      if (method === 'HEAD') {
        res.end();
        return;
      }
      res.end(asset.data);
      return;
    }

    if (pathname === '/api/folders') {
      if (method === 'GET') {
        logMeta.op = 'folders.list';
        sendJson(res, 200, { folders: ctx.repo.listFolders() });
        return;
      }
      if (method === 'POST') {
        logMeta.op = 'folders.create';
        const body = await readJsonBodyWithLimit(req, MAX_SETTINGS_BYTES);
        const parsed = CreateFolderRequestSchema.parse(body);
        const folder = ctx.repo.createFolder(parsed.name);
        sendJson(res, 201, { folder });
        return;
      }
    }

    const folderMatch = /^\/api\/folders\/([^/]+)$/.exec(pathname);
    if (folderMatch !== null) {
      const folderId = safeDecodeParam(folderMatch[1] ?? '');
      if (method === 'PATCH') {
        logMeta.op = 'folders.rename';
        const body = await readJsonBodyWithLimit(req, MAX_SETTINGS_BYTES);
        const parsed = RenameFolderRequestSchema.parse(body);
        const folder = ctx.repo.renameFolder(folderId, parsed.name);
        if (folder === null) {
          logMeta.errorCode = 'FOLDER_NOT_FOUND';
          sendError(res, 404, 'FOLDER_NOT_FOUND', `Folder "${folderId}" not found.`, requestId);
          return;
        }
        sendJson(res, 200, { folder });
        return;
      }
      if (method === 'DELETE') {
        logMeta.op = 'folders.delete';
        const deleted = ctx.repo.deleteFolder(folderId);
        if (!deleted) {
          logMeta.errorCode = 'FOLDER_NOT_FOUND';
          sendError(res, 404, 'FOLDER_NOT_FOUND', `Folder "${folderId}" not found.`, requestId);
          return;
        }
        res.statusCode = 204;
        res.end();
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/search') {
      logMeta.op = 'boards.search';
      const q = url.searchParams.get('q') ?? undefined;
      const folderIdParam = url.searchParams.get('folderId');
      const tagParam = url.searchParams.get('tag') ?? undefined;
      const results = ctx.repo.searchBoards({
        q,
        ...(folderIdParam !== null ? { folderId: folderIdParam } : {}),
        tag: tagParam,
      });
      sendJson(res, 200, { results });
      return;
    }

    if (method === 'GET' && pathname === '/api/boards') {
      logMeta.op = 'boards.list';
      const folderIdParam = url.searchParams.get('folderId');
      const tagParam = url.searchParams.get('tag') ?? undefined;
      sendJson(res, 200, {
        boards: ctx.repo.listBoards({
          ...(folderIdParam !== null ? { folderId: folderIdParam } : {}),
          tag: tagParam,
        }),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/boards') {
      logMeta.op = 'boards.create';
      const body = await readJsonBodyWithLimit(req, MAX_BOARD_SAVE_BYTES);
      const parsed = CreateBoardRequestSchema.parse(body);
      const initialDoc =
        parsed.document ??
        (parsed.templateId !== undefined
          ? createStarterBoardDocument(parsed.title, APP_SCHEMA_VERSION, parsed.templateId)
          : undefined);
      const { board, changes } = ctx.repo.createBoard(parsed.title, initialDoc, {
        folderId: parsed.folderId,
        tags: parsed.tags,
      });
      logMeta.boardId = board.id;
      logMeta.sqliteChanges = changes;
      sendJson(res, 201, { board });
      return;
    }

    const titleMatch = /^\/api\/boards\/([^/]+)\/title$/.exec(pathname);
    if (titleMatch !== null && method === 'PATCH') {
      const boardId = safeDecodeParam(titleMatch[1] ?? '');
      logMeta.op = 'boards.rename';
      logMeta.boardId = boardId;
      const body = await readJsonBodyWithLimit(req, MAX_SETTINGS_BYTES);
      const parsed = RenameBoardRequestSchema.parse(body);
      logMeta.expectedVersion = parsed.expectedVersion;

      const result = ctx.repo.renameBoard(boardId, parsed.expectedVersion, parsed.title);
      if (result.status === 'not_found') {
        logMeta.errorCode = 'BOARD_NOT_FOUND';
        sendError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
        return;
      }
      if (result.status === 'version_conflict') {
        logMeta.errorCode = 'VERSION_CONFLICT';
        logMeta.currentVersion = result.currentVersion;
        sendError(
          res,
          409,
          'VERSION_CONFLICT',
          `Board "${boardId}" has newer version ${result.currentVersion}.`,
          requestId,
          { currentVersion: result.currentVersion, updatedAt: result.updatedAt },
        );
        return;
      }
      logMeta.sqliteChanges = result.changes;
      sendJson(res, 200, { board: result.board });
      return;
    }

    if (pathname === '/api/chat/health' && method === 'GET') {
      logMeta.op = 'chat.health';
      await handleChatHealth(res, ctx.dbHandle.db, ctx.lmStudioUrl ?? DEFAULT_LM_STUDIO_URL);
      return;
    }

    if (pathname === '/api/chat/settings') {
      if (method === 'GET') {
        logMeta.op = 'chat.settings.get';
        handleGetChatSettings(res, ctx.dbHandle.db, ctx.lmStudioUrl ?? DEFAULT_LM_STUDIO_URL);
        return;
      }
      if (method === 'PUT') {
        logMeta.op = 'chat.settings.put';
        await handleUpdateChatSettings(
          req,
          res,
          ctx.dbHandle.db,
          ctx.lmStudioUrl ?? DEFAULT_LM_STUDIO_URL,
          requestId,
        );
        return;
      }
    }

    const chatStreamMatch = /^\/api\/boards\/([^/]+)\/chat\/stream$/.exec(pathname);
    if (chatStreamMatch !== null && method === 'POST') {
      const boardId = safeDecodeParam(chatStreamMatch[1] ?? '');
      logMeta.op = 'chat.stream';
      logMeta.boardId = boardId;
      await handleStreamBoardChat(
        req,
        res,
        ctx.dbHandle.db,
        ctx.lmStudioUrl ?? DEFAULT_LM_STUDIO_URL,
        boardId,
        requestId,
      );
      return;
    }

    const chatShipMatch = /^\/api\/boards\/([^/]+)\/chat\/ship$/.exec(pathname);
    if (chatShipMatch !== null && method === 'POST') {
      const boardId = safeDecodeParam(chatShipMatch[1] ?? '');
      logMeta.op = 'chat.ship';
      logMeta.boardId = boardId;
      await handleShipBoardChat(
        req,
        res,
        ctx.dbHandle.db,
        ctx.lmStudioUrl ?? DEFAULT_LM_STUDIO_URL,
        boardId,
        requestId,
      );
      return;
    }

    const chatBoardMatch = /^\/api\/boards\/([^/]+)\/chat$/.exec(pathname);
    if (chatBoardMatch !== null) {
      const boardId = safeDecodeParam(chatBoardMatch[1] ?? '');
      logMeta.boardId = boardId;
      if (method === 'GET') {
        logMeta.op = 'chat.list';
        handleGetBoardChat(res, url, ctx.dbHandle.db, boardId, requestId);
        return;
      }
      if (method === 'DELETE') {
        logMeta.op = 'chat.clear';
        handleClearBoardChat(res, ctx.dbHandle.db, boardId, requestId);
        return;
      }
    }

    const metaMatch = /^\/api\/boards\/([^/]+)\/meta$/.exec(pathname);
    if (metaMatch !== null && method === 'PATCH') {
      const boardId = safeDecodeParam(metaMatch[1] ?? '');
      logMeta.op = 'boards.meta';
      logMeta.boardId = boardId;
      const body = await readJsonBodyWithLimit(req, MAX_SETTINGS_BYTES);
      const parsed = UpdateBoardMetaRequestSchema.parse(body);
      logMeta.expectedVersion = parsed.expectedVersion;

      const result = ctx.repo.updateBoardMeta(boardId, parsed.expectedVersion, {
        folderId: parsed.folderId,
        tags: parsed.tags,
      });
      if (result.status === 'not_found') {
        logMeta.errorCode = 'BOARD_NOT_FOUND';
        sendError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
        return;
      }
      if (result.status === 'version_conflict') {
        logMeta.errorCode = 'VERSION_CONFLICT';
        logMeta.currentVersion = result.currentVersion;
        sendError(
          res,
          409,
          'VERSION_CONFLICT',
          `Board "${boardId}" has newer version ${result.currentVersion}.`,
          requestId,
          { currentVersion: result.currentVersion, updatedAt: result.updatedAt },
        );
        return;
      }
      logMeta.sqliteChanges = result.changes;
      sendJson(res, 200, { board: result.board });
      return;
    }

    const boardMatch = /^\/api\/boards\/([^/]+)$/.exec(pathname);
    if (boardMatch !== null) {
      const boardId = safeDecodeParam(boardMatch[1] ?? '');
      logMeta.boardId = boardId;

      if (method === 'GET') {
        logMeta.op = 'boards.get';
        const board = ctx.repo.getBoard(boardId);
        if (board === null) {
          logMeta.errorCode = 'BOARD_NOT_FOUND';
          sendError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
          return;
        }
        sendJson(res, 200, { board });
        return;
      }

      if (method === 'PUT') {
        logMeta.op = 'boards.update';
        const body = await readJsonBodyWithLimit(req, MAX_BOARD_SAVE_BYTES);
        const parsed = UpdateBoardRequestSchema.parse(body);
        logMeta.expectedVersion = parsed.expectedVersion;

        const result = ctx.repo.updateBoard(
          boardId,
          parsed.expectedVersion,
          parsed.document,
          parsed.title,
          parsed.thumbnailSvg,
        );
        if (result.status === 'not_found') {
          logMeta.errorCode = 'BOARD_NOT_FOUND';
          sendError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
          return;
        }
        if (result.status === 'version_conflict') {
          logMeta.errorCode = 'VERSION_CONFLICT';
          logMeta.currentVersion = result.currentVersion;
          sendError(
            res,
            409,
            'VERSION_CONFLICT',
            `Board "${boardId}" was updated elsewhere to version ${result.currentVersion}.`,
            requestId,
            { currentVersion: result.currentVersion, updatedAt: result.updatedAt },
          );
          return;
        }
        logMeta.sqliteChanges = result.changes;
        sendJson(res, 200, { board: result.board });
        return;
      }

      if (method === 'DELETE') {
        logMeta.op = 'boards.delete';
        const result = ctx.repo.deleteBoard(boardId);
        logMeta.sqliteChanges = result.changes;
        if (!result.deleted) {
          logMeta.errorCode = 'BOARD_NOT_FOUND';
          sendError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
          return;
        }
        res.statusCode = 204;
        res.end();
        return;
      }
    }

    if (pathname === '/api/settings/theme') {
      if (method === 'GET') {
        logMeta.op = 'settings.theme.get';
        sendJson(res, 200, { theme: ctx.repo.getThemeSetting() });
        return;
      }
      if (method === 'PUT') {
        logMeta.op = 'settings.theme.put';
        const body = await readJsonBodyWithLimit(req, MAX_SETTINGS_BYTES);
        const parsed = UpdateThemeRequestSchema.parse(body);
        const { theme, changes } = ctx.repo.setThemeSetting(parsed.theme);
        logMeta.sqliteChanges = changes;
        sendJson(res, 200, { theme });
        return;
      }
    }

    if (pathname === '/api/backup/json') {
      if (method === 'GET') {
        logMeta.op = 'backup.json.export';
        const boardIdParam = url.searchParams.get('boardId') ?? undefined;
        if (boardIdParam !== undefined) {
          logMeta.boardId = boardIdParam;
        }
        const envelope = ctx.repo.exportBackup(boardIdParam);
        const filename =
          boardIdParam !== undefined
            ? `mindmap-${boardIdParam.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`
            : 'mindmap-workspace-backup.json';
        sendJson(res, 200, envelope, {
          'Content-Disposition': `attachment; filename="${filename}"`,
        });
        return;
      }

      if (method === 'POST') {
        logMeta.op = 'backup.json.import';
        const body = await readJsonBodyWithLimit(req, MAX_WORKSPACE_BACKUP_BYTES);
        const envelope = BackupEnvelopeSchema.parse(body);
        for (const boardEntry of envelope.boards) {
          const perBoardBytes = Buffer.byteLength(JSON.stringify(boardEntry.document), 'utf8');
          if (perBoardBytes > MAX_BOARD_SAVE_BYTES) {
            logMeta.errorCode = 'BOARD_PAYLOAD_TOO_LARGE';
            sendError(
              res,
              413,
              'BOARD_PAYLOAD_TOO_LARGE',
              `Board "${boardEntry.title}" exceeds ${MAX_BOARD_SAVE_BYTES} byte per-board limit.`,
              requestId,
            );
            return;
          }
        }
        const result = ctx.repo.importBackup(envelope);
        logMeta.sqliteChanges = result.imported.length;
        sendJson(res, 200, result);
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/backup/sqlite') {
      logMeta.op = 'backup.sqlite.export';
      const baseDir =
        ctx.dbHandle.dbPath === ':memory:'
          ? os.tmpdir()
          : path.dirname(ctx.dbHandle.dbPath);
      const tempPath = path.join(baseDir, `snapshot-${crypto.randomUUID()}.tmp.db`);

      try {
        await ctx.repo.createSnapshotBackup(tempPath);
        try {
          await fs.promises.chmod(tempPath, 0o600);
        } catch {
          // Best-effort permission hardening.
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/vnd.sqlite3');
        res.setHeader('Content-Disposition', 'attachment; filename="mindmaps-snapshot.db"');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');

        await new Promise<void>((resolve, reject) => {
          const stream = fs.createReadStream(tempPath);
          let finished = false;
          const cleanupStream = (): void => {
            res.off('close', onResClose);
            res.off('error', onResError);
          };
          const onResClose = (): void => {
            if (!finished) {
              stream.destroy();
              finished = true;
              cleanupStream();
              resolve();
            }
          };
          const onResError = (err: Error): void => {
            if (!finished) {
              stream.destroy();
              finished = true;
              cleanupStream();
              reject(err);
            }
          };
          res.on('close', onResClose);
          res.on('error', onResError);
          stream.on('error', (err) => {
            if (!finished) {
              finished = true;
              cleanupStream();
              reject(err);
            }
          });
          stream.on('end', () => {
            if (!finished) {
              finished = true;
              cleanupStream();
              void unlinkSilent(tempPath).finally(() => {
                if (!res.writableEnded) {
                  res.end();
                }
                resolve();
              });
            }
          });
          stream.pipe(res, { end: false });
        });
      } finally {
        await unlinkSilent(tempPath);
      }
      return;
    }

    logMeta.errorCode = 'NOT_FOUND';
    sendError(res, 404, 'NOT_FOUND', `API endpoint ${method} ${pathname} not found.`, requestId);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      logMeta.errorCode = 'PAYLOAD_TOO_LARGE';
      sendError(res, 413, 'PAYLOAD_TOO_LARGE', error.message, requestId);
      return;
    }
    if (error instanceof InvalidJsonError || error instanceof InvalidImageAssetError || error instanceof BadUrlEncodingError) {
      logMeta.errorCode =
        error instanceof InvalidImageAssetError
          ? 'INVALID_IMAGE_ASSET'
          : error instanceof BadUrlEncodingError
            ? 'BAD_REQUEST'
            : 'INVALID_JSON';
      sendError(res, 400, logMeta.errorCode, error.message, requestId);
      return;
    }
    if (error instanceof DocumentBoundsError) {
      logMeta.errorCode = 'VALIDATION_ERROR';
      sendError(res, 400, 'VALIDATION_ERROR', error.message, requestId);
      return;
    }
    if (error instanceof StoredBoardCorruptError) {
      logMeta.errorCode = 'INTERNAL_ERROR';
      sendError(res, 500, 'INTERNAL_ERROR', 'Stored board record could not be validated.', requestId);
      return;
    }
    if (error instanceof ZodError) {
      logMeta.errorCode = 'VALIDATION_ERROR';
      const detail = error.issues
        .slice(0, 3)
        .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
        .join('; ');
      sendError(res, 400, 'VALIDATION_ERROR', detail || 'Invalid request payload.', requestId);
      return;
    }
    if (error instanceof Error && error.message.startsWith('BOARD_NOT_FOUND:')) {
      logMeta.errorCode = 'BOARD_NOT_FOUND';
      sendError(res, 404, 'BOARD_NOT_FOUND', 'Requested board was not found.', requestId);
      return;
    }
    if (error instanceof Error && error.message.startsWith('FOLDER_NOT_FOUND:')) {
      logMeta.errorCode = 'FOLDER_NOT_FOUND';
      sendError(res, 404, 'FOLDER_NOT_FOUND', 'Requested folder was not found.', requestId);
      return;
    }
    if (error instanceof Error && /UNIQUE constraint failed: folders\.name/i.test(error.message)) {
      logMeta.errorCode = 'FOLDER_NAME_CONFLICT';
      sendError(res, 409, 'FOLDER_NAME_CONFLICT', 'A folder with that name already exists.', requestId);
      return;
    }

    logMeta.errorCode = 'INTERNAL_ERROR';
    sendError(
      res,
      500,
      'INTERNAL_ERROR',
      'Internal server error while processing local request.',
      requestId,
    );
  } finally {
    logMeta.statusCode = res.statusCode;
    logMeta.durationMs = performance.now() - startedAt;
    logStderr(res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info', logMeta);
  }
}
