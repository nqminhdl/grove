import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertSupportedNodeVersion,
  CliConfigError,
  formatCliHelp,
  parseCliArgs,
} from './cli.ts';
import { BoardRepository } from './db/boardRepository.ts';
import {
  openMindmapDatabase,
  SchemaVersionError,
  type SqliteDatabaseHandle,
} from './db/sqlite.ts';
import { logStderr } from './logger.ts';
import { handleApiRequest } from './routes/apiRouter.ts';
import {
  buildAllowedHosts,
  emitSecurityHeaders,
  validateRequestHost,
} from './security.ts';

export interface AppServerOptions {
  port: number;
  host?: string;
  dbPath: string;
  lmStudioUrl?: string;
  dev?: boolean;
  clientDistDir?: string;
}

export interface RunningAppServer {
  server: http.Server;
  boundPort: number;
  listenUrl: string;
  dbHandle: SqliteDatabaseHandle;
  close: () => Promise<void>;
}

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveSafeStaticFile(distDir: string, urlPathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(distDir);
  const candidate = path.resolve(resolvedRoot, relative);

  if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    return null;
  }
  return candidate;
}

function serveStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  distDir: string,
  urlPathname: string,
  boundPort: number,
): void {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Method Not Allowed\n');
    return;
  }

  let filePath = resolveSafeStaticFile(distDir, urlPathname);
  if (filePath === null) {
    res.statusCode = 403;
    res.end('Forbidden\n');
    return;
  }

  let isHtmlFallback = false;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    const ext = path.extname(urlPathname);
    if (ext !== '') {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found\n');
      return;
    }
    filePath = path.join(path.resolve(distDir), 'index.html');
    isHtmlFallback = true;
  }

  const ext = path.extname(filePath).toLowerCase();
  const isHtml = isHtmlFallback || ext === '.html';
  const contentType = STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';

  emitSecurityHeaders(res, { isHtml, isDev: false, boundPort });
  if (ext === '.svg') {
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  }
  res.setHeader('Content-Type', contentType);
  if (!isHtml && urlPathname.startsWith('/assets/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }

  const content = fs.readFileSync(filePath);
  res.statusCode = 200;
  res.setHeader('Content-Length', String(content.byteLength));
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(content);
}

/**
 * Starts the single-process loopback HTTP server with SQLite persistence.
 */
export async function startAppServer(options: AppServerOptions): Promise<RunningAppServer> {
  const isDev = options.dev === true;
  const projectRoot = path.resolve(import.meta.dirname, '..', '..');
  const distDir = options.clientDistDir ?? path.join(projectRoot, 'dist', 'client');
  const indexHtmlPath = path.join(distDir, 'index.html');

  if (!isDev && !fs.existsSync(indexHtmlPath)) {
    throw new Error(
      `Client production bundle not found at ${indexHtmlPath}. Run npm run build first (or use npm run dev).`,
    );
  }

  const dbHandle = await openMindmapDatabase(options.dbPath);
  const repo = new BoardRepository(dbHandle);

  // Clean up stale snapshot temp files left behind by prior crashes & run initial orphan asset sweep.
  if (options.dbPath !== ':memory:') {
    const dbDir = path.dirname(options.dbPath);
    try {
      for (const entry of fs.readdirSync(dbDir)) {
        if (entry.startsWith('snapshot-') && entry.endsWith('.tmp.db')) {
          fs.rmSync(path.join(dbDir, entry), { force: true });
        }
      }
    } catch {
      // Best-effort startup cleanup.
    }
  }
  try {
    repo.sweepOrphanAssets();
  } catch {
    // Non-fatal startup sweep.
  }

  let viteClose: (() => Promise<void>) | null = null;
  let viteMiddleware: ((req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void) | null = null;
  let boundPort = options.port;

  const gcTimer = setInterval(() => {
    try {
      repo.sweepOrphanAssets();
    } catch {
      // Ignore transient lock contention on periodic sweep.
    }
  }, 5 * 60 * 1000);
  gcTimer.unref();

  const server = http.createServer((req, res) => {
    if (!validateRequestHost(req, res, boundPort)) {
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    } catch {
      res.statusCode = 400;
      res.end('Bad Request\n');
      return;
    }

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      void handleApiRequest(req, res, url, {
        repo,
        dbHandle,
        boundPort,
        lmStudioUrl: options.lmStudioUrl,
      }).catch((err) => {
        logStderr('error', {
          op: 'api.unhandled',
          errorCode: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : String(err),
        });
        if (!res.headersSent && !res.writableEnded) {
          res.statusCode = 500;
          res.end('Internal Server Error\n');
        } else if (!res.destroyed) {
          res.destroy();
        }
      });
      return;
    }

    if (isDev && viteMiddleware !== null) {
      const ext = path.extname(url.pathname);
      const isHtmlRoute = ext === '' || ext === '.html';
      emitSecurityHeaders(res, { isHtml: isHtmlRoute, isDev: true, boundPort });
      viteMiddleware(req, res, () => {
        res.statusCode = 404;
        res.end('Not Found\n');
      });
      return;
    }

    try {
      serveStaticFile(req, res, distDir, url.pathname, boundPort);
    } catch {
      res.statusCode = 500;
      res.end('Internal Server Error\n');
    }
  });

  if (isDev) {
    server.on('upgrade', (req, socket) => {
      const allowedHosts = buildAllowedHosts(boundPort);
      const allowedOrigin = boundPort === 80 ? 'http://127.0.0.1' : `http://127.0.0.1:${boundPort}`;
      const originHeader = req.headers.origin;
      if (
        req.headers.host === undefined ||
        !allowedHosts.includes(req.headers.host) ||
        (originHeader !== undefined && originHeader !== allowedOrigin)
      ) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
    });
    const vite = await import('vite');
    const viteServer = await vite.createServer({
      root: projectRoot,
      appType: 'spa',
      server: {
        middlewareMode: true,
        cors: false,
        hmr: { server },
      },
    });
    viteMiddleware = viteServer.middlewares;
    viteClose = async () => {
      await viteServer.close();
    };
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException): void => {
        reject(err);
      };
      server.once('error', onError);
      server.listen(options.port, options.host ?? '127.0.0.1', () => {
        server.off('error', onError);
        const addr = server.address();
        if (addr !== null && typeof addr === 'object') {
          boundPort = addr.port;
        }
        resolve();
      });
    });
  } catch (error) {
    clearInterval(gcTimer);
    if (viteClose !== null) {
      await viteClose();
    }
    dbHandle.checkpointAndClose();
    throw error;
  }

  let closingPromise: Promise<void> | null = null;
  const close = async (): Promise<void> => {
    if (closingPromise !== null) {
      return closingPromise;
    }
    closingPromise = (async () => {
      clearInterval(gcTimer);
      if (viteClose !== null) {
        await viteClose();
      }
      await new Promise<void>((resolve) => {
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
        server.close(() => {
          resolve();
        });
      });
      dbHandle.checkpointAndClose();
    })();
    return closingPromise;
  };

  return {
    server,
    boundPort,
    listenUrl: `http://127.0.0.1:${boundPort}`,
    dbHandle,
    close,
  };
}

async function runCli(): Promise<void> {
  try {
    assertSupportedNodeVersion(process.versions.node);
    const cli = parseCliArgs(process.argv.slice(2), process.env, process.cwd());

    if (cli.help) {
      process.stdout.write(`${formatCliHelp()}\n`);
      return;
    }

    if (cli.dbCheck) {
      const dbHandle = await openMindmapDatabase(cli.dbPath);
      try {
        const report = dbHandle.runDbCheck();
        process.stdout.write(
          [
            `DB Check OK: ${cli.dbPath}`,
            `integrity_check: ${report.integrityCheck}`,
            `user_version: ${report.userVersion}`,
            `boards: ${report.boardCount}`,
            `settings: ${report.settingCount}`,
            `assets: ${report.assetCount}`,
            `folders: ${report.folderCount}`,
            `chat_messages: ${report.chatMessageCount}`,
            `pragmas: journal_mode=${report.pragmas.journalMode} synchronous=${report.pragmas.synchronous} busy_timeout=${report.pragmas.busyTimeout} foreign_keys=${report.pragmas.foreignKeys}`,
          ].join('\n') + '\n',
        );
      } finally {
        dbHandle.checkpointAndClose();
      }
      return;
    }

    const running = await startAppServer({
      port: cli.port,
      host: cli.host,
      dbPath: cli.dbPath,
      lmStudioUrl: cli.lmStudioUrl,
      dev: cli.dev,
    });

    logStderr('info', {
      op: 'server.start',
      port: running.boundPort,
      dbPath: cli.dbPath,
      message: `Listening on ${running.listenUrl}`,
    });
    process.stdout.write(
      `Grove running at ${running.listenUrl}\nDatabase: ${cli.dbPath}\nNode.js: ${process.version}\n`,
    );

    const handleSignal = (signal: string): void => {
      logStderr('info', { op: 'server.shutdown', message: `Received ${signal}` });
      void running
        .close()
        .then(() => {
          process.exit(0);
        })
        .catch(() => {
          process.exit(1);
        });
    };

    process.once('SIGINT', () => handleSignal('SIGINT'));
    process.once('SIGTERM', () => handleSignal('SIGTERM'));
  } catch (error) {
    if (error instanceof CliConfigError || error instanceof SchemaVersionError) {
      process.stderr.write(`Error: ${error.message}\n`);
      process.exitCode = 1;
      return;
    }
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === 'EADDRINUSE') {
      process.stderr.write(
        `Error: Port is already in use on 127.0.0.1. Retry with --port <other-port> or stop the conflicting process.\n`,
      );
      process.exitCode = 1;
      return;
    }
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  void runCli();
}
