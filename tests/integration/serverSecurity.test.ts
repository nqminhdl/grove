import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { startAppServer } from '../../src/server/index.ts';
import {
  CUSTOM_REQUEST_HEADER,
  CUSTOM_REQUEST_HEADER_VALUE,
} from '../../src/shared/limits.ts';
import { createStarterBoardDocument, HealthResponseSchema } from '../../src/shared/schema.ts';

interface HttpResponseResult {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function rawLoopbackRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}): Promise<HttpResponseResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

describe('Loopback HTTP security and API router', () => {
  it('enforces Host/Origin/Sec-Fetch-Site/X-Requested-With, CSP, size caps, 409 conflict, and sqlite snapshot cleanup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindmap-sec-'));
    const distDir = path.join(dir, 'dist');
    const dbPath = path.join(dir, 'mindmaps.db');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html></html>', 'utf8');

    const running = await startAppServer({
      port: 0,
      dbPath,
      dev: false,
      clientDistDir: distDir,
    });

    try {
      const port = running.boundPort;
      const validHost = `127.0.0.1:${port}`;
      const validOrigin = `http://127.0.0.1:${port}`;

      // 1. Reject spoofed Host headers (including localhost and evil.com)
      const localhostRes = await rawLoopbackRequest({
        port,
        method: 'GET',
        path: '/api/health',
        headers: { host: `localhost:${port}` },
      });
      assert.equal(localhostRes.statusCode, 403);

      const evilHostRes = await rawLoopbackRequest({
        port,
        method: 'GET',
        path: '/',
        headers: { host: 'evil.com' },
      });
      assert.equal(evilHostRes.statusCode, 403);

      // 2. Verify HTML CSP, no-store, no CORS headers
      const htmlRes = await rawLoopbackRequest({
        port,
        method: 'GET',
        path: '/',
        headers: { host: validHost },
      });
      assert.equal(htmlRes.statusCode, 200);
      assert.equal(htmlRes.headers['cache-control'], 'no-store');
      assert.equal(htmlRes.headers['x-content-type-options'], 'nosniff');
      assert.equal(htmlRes.headers['access-control-allow-origin'], undefined);
      assert.ok(String(htmlRes.headers['content-security-policy']).includes("script-src 'self'"));

      // 3. Health endpoint schema
      const healthRes = await rawLoopbackRequest({
        port,
        method: 'GET',
        path: '/api/health',
        headers: { host: validHost },
      });
      assert.equal(healthRes.statusCode, 200);
      const parsedHealth = HealthResponseSchema.safeParse(JSON.parse(healthRes.body.toString('utf8')));
      assert.equal(parsedHealth.success, true);

      // 4. Reject mutations missing Origin, bad Sec-Fetch-Site, missing X-Requested-With, or wrong Content-Type
      const createBody = JSON.stringify({ title: 'Test Board' });

      const missingOrigin = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/boards',
        headers: {
          host: validHost,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: createBody,
      });
      assert.equal(missingOrigin.statusCode, 403);

      const crossSite = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/boards',
        headers: {
          host: validHost,
          origin: validOrigin,
          'sec-fetch-site': 'cross-site',
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: createBody,
      });
      assert.equal(crossSite.statusCode, 403);

      const missingCustomHeader = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/boards',
        headers: {
          host: validHost,
          origin: validOrigin,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: createBody,
      });
      assert.equal(missingCustomHeader.statusCode, 403);

      const wrongContentType = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/boards',
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'text/plain',
        },
        body: createBody,
      });
      assert.equal(wrongContentType.statusCode, 415);

      // 5. Payload cap (settings 16 KiB limit)
      const hugeSettings = JSON.stringify({ theme: 'dark', pad: 'a'.repeat(20 * 1024) });
      const tooLarge = await rawLoopbackRequest({
        port,
        method: 'PUT',
        path: '/api/settings/theme',
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: hugeSettings,
      });
      assert.equal(tooLarge.statusCode, 413);

      // 6. Create, update, 409 conflict, snapshot backup, and bodyless DELETE
      const createdRes = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/boards',
        headers: {
          host: validHost,
          origin: validOrigin,
          'sec-fetch-site': 'same-origin',
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: createBody,
      });
      assert.equal(createdRes.statusCode, 201);
      const createdPayload = JSON.parse(createdRes.body.toString('utf8')) as {
        board: { id: string; version: number };
      };
      const boardId = createdPayload.board.id;

      const updateRes = await rawLoopbackRequest({
        port,
        method: 'PUT',
        path: `/api/boards/${boardId}`,
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          expectedVersion: 1,
          document: createStarterBoardDocument('Updated Root'),
        }),
      });
      assert.equal(updateRes.statusCode, 200);

      const staleUpdate = await rawLoopbackRequest({
        port,
        method: 'PUT',
        path: `/api/boards/${boardId}`,
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          expectedVersion: 1,
          document: createStarterBoardDocument('Stale'),
        }),
      });
      assert.equal(staleUpdate.statusCode, 409);

      // SQLite snapshot download + verify temp file cleaned up
      const snapshotRes = await rawLoopbackRequest({
        port,
        method: 'GET',
        path: '/api/backup/sqlite',
        headers: { host: validHost },
      });
      assert.equal(snapshotRes.statusCode, 200);
      assert.ok(snapshotRes.body.byteLength > 0);
      const downloadedSnapshotPath = path.join(dir, 'downloaded.db');
      fs.writeFileSync(downloadedSnapshotPath, snapshotRes.body);
      const snapDb = new DatabaseSync(downloadedSnapshotPath);
      const snapCount = snapDb.prepare('SELECT COUNT(*) AS count FROM boards;').get() as {
        count: number;
      };
      snapDb.close();
      assert.equal(snapCount.count, 1);

      const leftoverTmp = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith('snapshot-') && f.endsWith('.tmp.db'));
      assert.equal(leftoverTmp.length, 0);

      // 7. V2 binary image upload & SVG XSS block + folders/meta/FTS search
      const validPng = Buffer.from(
        '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea73581840000000049454e44ae426082',
        'hex',
      );
      const assetUpload = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/assets',
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'image/png',
        },
        body: validPng,
      });
      assert.equal(assetUpload.statusCode, 201);
      const assetPayload = JSON.parse(assetUpload.body.toString('utf8')) as {
        asset: { id: string; url: string };
      };
      assert.equal(assetPayload.asset.url, `/api/assets/${assetPayload.asset.id}`);

      const assetFetch = await rawLoopbackRequest({
        port,
        method: 'GET',
        path: assetPayload.asset.url,
        headers: { host: validHost },
      });
      assert.equal(assetFetch.statusCode, 200);
      assert.equal(assetFetch.headers['x-content-type-options'], 'nosniff');
      assert.ok(String(assetFetch.headers['content-security-policy']).includes('sandbox'));

      const svgDisguised = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/assets',
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'image/png',
        },
        body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      });
      assert.equal(svgDisguised.statusCode, 400);

      const svgContentType = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/assets',
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'image/svg+xml',
        },
        body: validPng,
      });
      assert.equal(svgContentType.statusCode, 415);

      const folderCreate = await rawLoopbackRequest({
        port,
        method: 'POST',
        path: '/api/folders',
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Design Docs' }),
      });
      assert.equal(folderCreate.statusCode, 201);
      const folderId = (JSON.parse(folderCreate.body.toString('utf8')) as { folder: { id: string } }).folder.id;

      const metaRes = await rawLoopbackRequest({
        port,
        method: 'PATCH',
        path: `/api/boards/${boardId}/meta`,
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ expectedVersion: 2, folderId, tags: ['v2-tag'] }),
      });
      assert.equal(metaRes.statusCode, 200);

      const searchRes = await rawLoopbackRequest({
        port,
        method: 'GET',
        path: `/api/search?q=Updated&folderId=${encodeURIComponent(folderId)}`,
        headers: { host: validHost },
      });
      assert.equal(searchRes.statusCode, 200);
      const searchPayload = JSON.parse(searchRes.body.toString('utf8')) as {
        results: Array<{ boardId: string }>;
      };
      assert.equal(searchPayload.results.length, 1);
      assert.equal(searchPayload.results[0]?.boardId, boardId);

      // Bodyless DELETE without Content-Type succeeds with Origin + X-Requested-With
      const deleteRes = await rawLoopbackRequest({
        port,
        method: 'DELETE',
        path: `/api/boards/${boardId}`,
        headers: {
          host: validHost,
          origin: validOrigin,
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
        },
      });
      assert.equal(deleteRes.statusCode, 204);
    } finally {
      await running.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
