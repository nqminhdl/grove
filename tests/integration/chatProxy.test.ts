import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { startAppServer } from '../../src/server/index.ts';
import { openMindmapDatabase } from '../../src/server/db/sqlite.ts';
import { CUSTOM_REQUEST_HEADER, CUSTOM_REQUEST_HEADER_VALUE } from '../../src/shared/limits.ts';

interface MockLlmState {
  lastBody: Record<string, unknown> | null;
  lastPath: string | null;
  redirectNext: boolean;
  delayMs: number;
  abortedCount: number;
  shipResponse: string;
}

async function createMockLmStudioServer(): Promise<{
  url: string;
  state: MockLlmState;
  close: () => Promise<void>;
}> {
  const state: MockLlmState = {
    lastBody: null,
    lastPath: null,
    redirectNext: false,
    delayMs: 0,
    abortedCount: 0,
    shipResponse: '```markdown\n# Shipped Topic\n- Idea A\n- Idea B\n```',
  };

  const server = http.createServer(async (req, res) => {
    state.lastPath = req.url ?? '';
    if (state.redirectNext) {
      state.redirectNext = false;
      res.statusCode = 302;
      res.setHeader('Location', 'http://example.com/blocked');
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/v1/models') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'gemma-3-4b-it' }] }));
      return;
    }

    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk));
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      state.lastBody = parsed;

      if (parsed.stream === true) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders();

        let closed = false;
        res.once('close', () => {
          if (!res.writableEnded) {
            closed = true;
            state.abortedCount += 1;
          }
        });

        const parts = ['Hello ', 'from ', 'Gemma!'];
        for (const part of parts) {
          if (state.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, state.delayMs));
          }
          if (closed) {
            return;
          }
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: state.shipResponse } }],
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end('not found');
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    url: `http://127.0.0.1:${addr.port}/v1`,
    state,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'grove-chat-test-'));
}

describe('chatProxy integration', () => {
  it('checks health, streams SSE, persists chat, ships low-temp prompt, and cascades delete', async () => {
    const mockLlm = await createMockLmStudioServer();
    const tmpDir = makeTempDir();
    const clientDistDir = path.join(tmpDir, 'dist');
    fs.mkdirSync(clientDistDir, { recursive: true });
    fs.writeFileSync(path.join(clientDistDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    const dbPath = path.join(tmpDir, 'mindmaps.db');

    const app = await startAppServer({
      port: 0,
      dbPath,
      lmStudioUrl: mockLlm.url,
      clientDistDir,
    });

    const baseHeaders = {
      Origin: app.listenUrl,
      'Sec-Fetch-Site': 'same-origin',
      [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
      'Content-Type': 'application/json',
    };

    try {
      // 1. Health endpoint
      const healthRes = await fetch(`${app.listenUrl}/api/chat/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { reachable: boolean; models: string[] };
      assert.equal(health.reachable, true);
      assert.deepEqual(health.models, ['gemma-3-4b-it']);

      // 2. Create a board
      const createRes = await fetch(`${app.listenUrl}/api/boards`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ title: 'Chat Test Board' }),
      });
      assert.equal(createRes.status, 201);
      const { board } = (await createRes.json()) as { board: { id: string } };

      // 3. Reject mutating chat call without custom header
      const badRes = await fetch(`${app.listenUrl}/api/boards/${board.id}/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'hi' }),
      });
      assert.equal(badRes.status, 403);

      // 4. Stream SSE chat
      const streamRes = await fetch(`${app.listenUrl}/api/boards/${board.id}/chat/stream`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          message: 'Brainstorm app ideas',
          includeBoardOutline: true,
          boardOutline: '- Root',
        }),
      });
      assert.equal(streamRes.status, 200);
      const sseText = await streamRes.text();
      assert.ok(sseText.includes('event: delta'));
      assert.ok(sseText.includes('Hello '));
      assert.ok(sseText.includes('event: done'));
      assert.ok(sseText.includes('Hello from Gemma!'));

      // 5. Verify history persisted without inline boardOutline inside user message
      const listRes = await fetch(`${app.listenUrl}/api/boards/${board.id}/chat`);
      assert.equal(listRes.status, 200);
      const list = (await listRes.json()) as { messages: Array<{ role: string; content: string; seq: number }> };
      assert.equal(list.messages.length, 2);
      assert.equal(list.messages[0]?.role, 'user');
      assert.equal(list.messages[0]?.content, 'Brainstorm app ideas');
      assert.equal(list.messages[0]?.seq, 1);
      assert.equal(list.messages[1]?.role, 'assistant');
      assert.equal(list.messages[1]?.content, 'Hello from Gemma!');
      assert.equal(list.messages[1]?.seq, 2);

      // 6. Ship request uses temperature 0.15 and includes boardOutline + retryHint
      const shipRes = await fetch(`${app.listenUrl}/api/boards/${board.id}/chat/ship`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          format: 'markdown',
          includeBoardOutline: true,
          boardOutline: '- Root',
          retryHint: 'Missing bullet',
        }),
      });
      assert.equal(shipRes.status, 200);
      const ship = (await shipRes.json()) as { format: string; extractedContent: string };
      assert.equal(ship.format, 'markdown');
      assert.equal(ship.extractedContent, '# Shipped Topic\n- Idea A\n- Idea B');
      assert.equal(mockLlm.state.lastBody?.temperature, 0.15);
      const sentMsgs = mockLlm.state.lastBody?.messages as Array<{ role: string; content: string }>;
      const systemMsg = sentMsgs[0];
      assert.ok(systemMsg?.content.includes('- Root'));
      assert.ok(systemMsg?.content.includes('Missing bullet'));
      const lastMsg = sentMsgs[sentMsgs.length - 1];
      assert.equal(lastMsg?.role, 'user');
      assert.ok(lastMsg?.content.includes('Missing bullet'));

      // 7. Redirect SSRF guard blocks 302
      mockLlm.state.redirectNext = true;
      const redirRes = await fetch(`${app.listenUrl}/api/chat/health`);
      const redirBody = (await redirRes.json()) as { reachable: boolean };
      assert.equal(redirBody.reachable, false);

      // 8. Clear chat aborts active stream and deletes rows
      mockLlm.state.delayMs = 200;
      const slowAbort = new AbortController();
      const slowPromise = fetch(`${app.listenUrl}/api/boards/${board.id}/chat/stream`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ message: 'Slow prompt' }),
        signal: slowAbort.signal,
      }).catch(() => null);

      await new Promise((resolve) => setTimeout(resolve, 60));

      const clearRes = await fetch(`${app.listenUrl}/api/boards/${board.id}/chat`, {
        method: 'DELETE',
        headers: {
          Origin: app.listenUrl,
          'Sec-Fetch-Site': 'same-origin',
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
        },
      });
      assert.equal(clearRes.status, 200);
      slowAbort.abort();
      await slowPromise;

      const afterClearRes = await fetch(`${app.listenUrl}/api/boards/${board.id}/chat`);
      const afterClear = (await afterClearRes.json()) as { messages: unknown[] };
      assert.equal(afterClear.messages.length, 0);

      // 9. Board delete cascades chat_messages
      mockLlm.state.delayMs = 0;
      await fetch(`${app.listenUrl}/api/boards/${board.id}/chat/stream`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ message: 'Will cascade' }),
      });
      const delBoardRes = await fetch(`${app.listenUrl}/api/boards/${board.id}`, {
        method: 'DELETE',
        headers: {
          Origin: app.listenUrl,
          'Sec-Fetch-Site': 'same-origin',
          [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
        },
      });
      assert.equal(delBoardRes.status, 204);
      const countRow = app.dbHandle.db
        .prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE board_id = ?;')
        .get(board.id) as { count: number | bigint };
      assert.equal(Number(countRow.count), 0);
    } finally {
      await app.close();
      await mockLlm.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('migrates v1 database cleanly through v1 -> v2 -> v3 with backup files', async () => {
    const tmpDir = makeTempDir();
    const dbPath = path.join(tmpDir, 'legacy.db');
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE boards (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          schema_version INTEGER NOT NULL DEFAULT 1,
          version INTEGER NOT NULL DEFAULT 1,
          data_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        ) STRICT;
        PRAGMA user_version = 1;
      `);
      legacy.close();

      const handle = await openMindmapDatabase(dbPath);
      try {
        const report = handle.runDbCheck();
        assert.equal(report.userVersion, 3);
        assert.equal(report.integrityCheck, 'ok');
        assert.equal(report.chatMessageCount, 0);
        const backupsDir = path.join(tmpDir, 'backups');
        const backups = fs.readdirSync(backupsDir);
        assert.ok(backups.some((name) => name.startsWith('pre-v2-')));
        assert.ok(backups.some((name) => name.startsWith('pre-v3-')));
      } finally {
        handle.checkpointAndClose();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
