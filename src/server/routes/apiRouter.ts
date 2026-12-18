import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ZodError } from 'zod';
import {
  APP_SCHEMA_VERSION,
  MAX_BOARD_SAVE_BYTES,
  MAX_SETTINGS_BYTES,
  MAX_WORKSPACE_BACKUP_BYTES,
} from '../../shared/limits.ts';
import {
  BackupEnvelopeSchema,
  CreateBoardRequestSchema,
  HealthResponseSchema,
  RenameBoardRequestSchema,
  UpdateBoardRequestSchema,
  UpdateThemeRequestSchema,
} from '../../shared/schema.ts';
import type { BoardRepository } from '../db/boardRepository.ts';
import type { SqliteDatabaseHandle } from '../db/sqlite.ts';
import { logStderr, type RedactedLogFields } from '../logger.ts';
import {
  InvalidJsonError,
  PayloadTooLargeError,
  readJsonBodyWithLimit,
  validateMutationRequest,
} from '../security.ts';

interface ApiContext {
  repo: BoardRepository;
  dbHandle: SqliteDatabaseHandle;
  boundPort: number;
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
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
    const mutationGuard = validateMutationRequest(req, ctx.boundPort);
    if (!mutationGuard.ok) {
      logMeta.errorCode = mutationGuard.errorCode;
      sendError(res, mutationGuard.statusCode, mutationGuard.errorCode, mutationGuard.message, requestId);
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      logMeta.op = 'health';
      const payload = HealthResponseSchema.parse({
        ok: true,
        nodeVersion: process.version,
        sqliteClass: ctx.dbHandle.sqliteClass,
        schemaVersion: APP_SCHEMA_VERSION,
        userVersion: ctx.dbHandle.getUserVersion(),
        pragmas: ctx.dbHandle.pragmas,
        ...ctx.dbHandle.getByteSizes(),
        listenAddress: `127.0.0.1:${ctx.boundPort}`,
      });
      sendJson(res, 200, payload);
      return;
    }

    if (method === 'GET' && pathname === '/api/boards') {
      logMeta.op = 'boards.list';
      sendJson(res, 200, { boards: ctx.repo.listBoards() });
      return;
    }

    if (method === 'POST' && pathname === '/api/boards') {
      logMeta.op = 'boards.create';
      const body = await readJsonBodyWithLimit(req, MAX_BOARD_SAVE_BYTES);
      const parsed = CreateBoardRequestSchema.parse(body);
      const { board, changes } = ctx.repo.createBoard(parsed.title, parsed.document);
      logMeta.boardId = board.id;
      logMeta.sqliteChanges = changes;
      sendJson(res, 201, { board });
      return;
    }

    const titleMatch = /^\/api\/boards\/([^/]+)\/title$/.exec(pathname);
    if (titleMatch !== null && method === 'PATCH') {
      const boardId = decodeURIComponent(titleMatch[1] ?? '');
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

    const boardMatch = /^\/api\/boards\/([^/]+)$/.exec(pathname);
    if (boardMatch !== null) {
      const boardId = decodeURIComponent(boardMatch[1] ?? '');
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
        const stat = await fs.promises.stat(tempPath);

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/vnd.sqlite3');
        res.setHeader('Content-Disposition', 'attachment; filename="mindmaps-snapshot.db"');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Cache-Control', 'no-store');

        await new Promise<void>((resolve, reject) => {
          const stream = fs.createReadStream(tempPath);
          let finished = false;
          const cleanupStream = (): void => {
            res.off('close', onResClose);
          };
          const onResClose = (): void => {
            if (!finished) {
              stream.destroy();
              finished = true;
              cleanupStream();
              resolve();
            }
          };
          res.on('close', onResClose);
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
              resolve();
            }
          });
          stream.pipe(res);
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
    if (error instanceof InvalidJsonError) {
      logMeta.errorCode = 'INVALID_JSON';
      sendError(res, 400, 'INVALID_JSON', error.message, requestId);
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
