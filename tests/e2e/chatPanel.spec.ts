import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startAppServer } from '../../src/server/index.ts';

async function startMockLmStudio(): Promise<{
  url: string;
  setShipOutput: (text: string) => void;
  close: () => Promise<void>;
}> {
  let shipOutput = '```markdown\n# E2E Shipped Map\n- Alpha\n- Beta\n```';

  const server = http.createServer(async (req, res) => {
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
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { stream?: boolean };
      if (parsed.stream) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream');
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Great! ' } }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Here is a plan for Alpha and Beta.' } }] })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: shipOutput } }] }));
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr !== 'object') {
    throw new Error('Failed to bind mock LM Studio server.');
  }

  return {
    url: `http://127.0.0.1:${addr.port}/v1`,
    setShipOutput: (text: string) => {
      shipOutput = text;
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('streams chat, pulses Confirm to Ship, updates current board with Markdown & Mermaid, and persists history', async ({
  page,
}) => {
  const mockLlm = await startMockLmStudio();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-chat-e2e-'));
  const dbPath = path.join(tmpDir, 'mindmaps.db');
  const app = await startAppServer({
    port: 0,
    dbPath,
    lmStudioUrl: mockLlm.url,
  });

  try {
    await page.goto(app.listenUrl, { waitUntil: 'networkidle' });

    // Open chat panel
    await page.getByTestId('toggle-chat-panel-btn').click();
    const panel = page.getByTestId('chat-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('LM Studio online');

    // Send message and wait for streamed reply
    await panel.locator('textarea.chat-input').fill('Plan a weekend app');
    await page.getByTestId('chat-send-btn').click();
    await expect(panel).toContainText('Here is a plan for Alpha and Beta.');

    // Wait for 5s idle pulse on Confirm to Ship
    const shipBtn = page.getByTestId('confirm-to-ship-btn');
    await expect(shipBtn).toHaveClass(/chat-ship-pulse/, { timeout: 7500 });

    // Remember original board count and title
    const boardCountBefore = await page.locator('.board-item').count();
    const originalTitle = await page.locator('.board-title-badge').textContent();

    // Ship as Markdown -> updates the CURRENT board in place (no new board created)
    await shipBtn.click();
    await expect(page.locator('.board-item')).toHaveCount(boardCountBefore);
    await expect(page.locator('.board-title-badge')).toHaveText(originalTitle ?? '');
    await expect(page.locator('.canvas-workspace')).toContainText('E2E Shipped Map');

    // Reload -> both updated graph and chat history persist on the same board
    await page.reload({ waitUntil: 'networkidle' });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Here is a plan for Alpha and Beta.');
    await expect(page.locator('.canvas-workspace')).toContainText('E2E Shipped Map');

    // Malformed Mermaid output shows error banner without mutating board count
    await panel.locator('select.chat-format-select').selectOption('mermaid');
    mockLlm.setShipOutput('```mermaid\nnot valid mermaid syntax\n```');
    await shipBtn.click();
    await expect(page.getByTestId('chat-ship-error')).toBeVisible();
    expect(await page.locator('.board-item').count()).toBe(boardCountBefore);

    // Valid Mermaid output updates the current board in place (still no new board created)
    mockLlm.setShipOutput('```mermaid\nflowchart TD\n  A[Start] --> B[End]\n```');
    await page.getByTestId('chat-ship-error').getByRole('button', { name: 'Retry formatting' }).click();
    await expect(page.getByTestId('chat-ship-error')).toBeHidden();
    await expect(page.locator('.board-item')).toHaveCount(boardCountBefore);
  } finally {
    await app.close();
    await mockLlm.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
