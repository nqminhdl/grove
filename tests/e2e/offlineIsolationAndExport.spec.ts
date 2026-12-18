import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const LOOPBACK_ORIGIN = 'http://127.0.0.1:47999';

function attachOfflineAndSecurityGuards(page: Page): {
  outboundRequests: string[];
  cspViolations: string[];
  pageErrors: string[];
} {
  const outboundRequests: string[] = [];
  const cspViolations: string[] = [];
  const pageErrors: string[] = [];

  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith(LOOPBACK_ORIGIN) &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:') &&
      url !== 'about:blank'
    ) {
      outboundRequests.push(url);
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  void page.addInitScript(() => {
    (window as unknown as { __cspViolations?: string[] }).__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (ev) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${ev.violatedDirective}:${ev.blockedURI}`,
      );
    });
  });

  page.on('close', () => undefined);
  return { outboundRequests, cspViolations, pageErrors };
}

test.describe('Local Mindmap Workspace E2E', () => {
  test('enforces zero outbound traffic, supports editing/themes/markdown/backups/conflict, and exports PNG/JPEG/PDF', async ({
    page,
    context,
    browserName,
  }) => {
    const guards = attachOfflineAndSecurityGuards(page);

    // Install showSaveFilePicker capture on Chromium (let WebKit exercise <a download> fallback)
    // and stub window.print across both engines.
    await page.addInitScript((usePickerStub: boolean) => {
      if (usePickerStub) {
        (window as unknown as { __savedFiles?: Array<{ name: string; bytes: number[] }> }).__savedFiles =
          [];
        (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = async (opts: {
          suggestedName?: string;
        }) => {
          const chunks: Uint8Array[] = [];
          return {
            createWritable: async () => ({
              write: async (blob: Blob) => {
                const buf = new Uint8Array(await blob.arrayBuffer());
                chunks.push(buf);
              },
              close: async () => {
                const merged = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0));
                let offset = 0;
                for (const c of chunks) {
                  merged.set(c, offset);
                  offset += c.byteLength;
                }
                (
                  window as unknown as { __savedFiles: Array<{ name: string; bytes: number[] }> }
                ).__savedFiles.push({
                  name: opts?.suggestedName ?? 'export',
                  bytes: Array.from(merged),
                });
              },
            }),
          };
        };
      }

      (window as unknown as { __printCount?: number }).__printCount = 0;
      window.print = () => {
        (window as unknown as { __printCount: number }).__printCount += 1;
      };
    }, browserName === 'chromium');

    await page.goto('/');
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });
    await expect(page.locator('.board-host-svg')).toBeVisible();

    // Create a fresh isolated board for this test run.
    await page.getByTestId('new-board-btn').click();
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved');
    const createdUrl = new URL(page.url());
    const boardId = createdUrl.searchParams.get('board');
    expect(boardId).toBeTruthy();

    const assertReadableUnclippedNodes = async (
      expectedRootColor: string,
      expectedBranchColor: string,
    ): Promise<void> => {
      await expect(
        page.locator('.board-host-svg g.root > g.text .plait-text-container').first(),
      ).toHaveCSS('color', expectedRootColor);
      await expect(
        page.locator('.board-host-svg g.branch > g.text .plait-text-container').first(),
      ).toHaveCSS('color', expectedBranchColor);

      const overflowNodes = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('.board-host-svg .plait-text-container'))
          .map((el) => ({
            text: el.textContent,
            scrollH: el.scrollHeight,
            clientH: el.clientHeight,
            scrollW: el.scrollWidth,
            clientW: el.clientWidth,
          }))
          .filter((item) => item.scrollH > item.clientH || item.scrollW > item.clientW);
      });
      expect(overflowNodes).toEqual([]);
    };

    // Theme switching persistence & dark-mode node text contrast/wrapping regression coverage.
    await page.getByTestId('theme-btn-dark').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.plait-board-container.theme-dark')).toBeVisible();
    await assertReadableUnclippedNodes('rgb(24, 28, 36)', 'rgb(238, 241, 247)');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.plait-board-container.theme-dark')).toBeVisible();
    await assertReadableUnclippedNodes('rgb(24, 28, 36)', 'rgb(238, 241, 247)');

    // Custom dark preset fill keeps light text readable and popover selection stays attached.
    await page.locator('.board-host-svg g.root > g.text .plait-text-container').first().click();
    await expect(page.getByTestId('node-format-popover')).toBeVisible();
    await page.getByRole('button', { name: 'Color blue' }).click();
    await expect(page.getByTestId('node-format-popover')).toBeVisible();
    await assertReadableUnclippedNodes('rgb(238, 241, 247)', 'rgb(238, 241, 247)');
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    await page.getByTestId('theme-btn-light').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await assertReadableUnclippedNodes('rgb(24, 28, 36)', 'rgb(24, 28, 36)');

    // Markdown import with HTML/image stripping warning summary.
    await page.getByTestId('open-markdown-import-btn').click();
    await page.getByTestId('md-mode-new-board').click();
    await page
      .getByTestId('markdown-import-textarea')
      .fill(
        [
          '# E2E Imported Map',
          '- Safe [Spec](https://example.com/spec)',
          '- Stripped ![Alt Graph](https://evil.example/track.png)',
          '- Inline <script>alert(1)</script> Clean',
        ].join('\n'),
      );
    await page.getByTestId('markdown-import-submit').click();
    await expect(page.getByTestId('markdown-import-warnings')).toBeVisible();
    await page.locator('.modal-footer').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved');

    // Backup roundtrip: export single JSON, verify non-overwriting import cloning, export SQLite .db.
    await page.getByTestId('open-backup-btn').click();
    const jsonDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('backup-export-single-json').click();
    const jsonDownload = await jsonDownloadPromise;
    const jsonPath = await jsonDownload.path();
    expect(jsonPath).toBeTruthy();
    const exportedJsonText = fs.readFileSync(jsonPath!, 'utf8');
    expect(exportedJsonText).toContain('local-mindmap-backup');

    await page.getByTestId('backup-import-json-input').setInputFiles(jsonPath!);
    await expect(page.getByTestId('backup-import-result')).toContainText('cloned on ID collision');

    const dbDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('backup-export-sqlite').click();
    const dbDownload = await dbDownloadPromise;
    const dbSnapPath = await dbDownload.path();
    expect(dbSnapPath).toBeTruthy();
    expect(fs.statSync(dbSnapPath!).size).toBeGreaterThan(4096);
    await page.getByRole('button', { name: 'Done', exact: true }).click();

    // Verify Pure-SVG PNG export (Chromium uses showSaveFilePicker stub; WebKit uses <a download>).
    await page.getByTestId('open-export-btn').click();
    await expect(page.getByTestId('export-svg-preview').locator('svg')).toBeVisible();
    expect(await page.getByTestId('export-svg-preview').locator('foreignObject').count()).toBe(0);

    let pngBytes: number[] = [];
    let jpegBytes: number[] = [];

    if (browserName === 'chromium') {
      await page.getByTestId('export-format-png').click();
      await page.getByTestId('export-submit-btn').click();
      await expect(page.getByTestId('export-submit-btn')).toHaveCount(0);

      await page.getByTestId('open-export-btn').click();
      await page.getByTestId('export-format-jpeg').click();
      await page.getByTestId('export-submit-btn').click();
      await expect(page.getByTestId('export-submit-btn')).toHaveCount(0);

      const savedFiles = await page.evaluate(
        () =>
          (window as unknown as { __savedFiles: Array<{ name: string; bytes: number[] }> })
            .__savedFiles,
      );
      expect(savedFiles.length).toBeGreaterThanOrEqual(2);
      const pngEntry = savedFiles.find((f) => f.name.endsWith('.png'));
      const jpgEntry = savedFiles.find((f) => f.name.endsWith('.jpg'));
      expect(pngEntry).toBeDefined();
      expect(jpgEntry).toBeDefined();
      pngBytes = pngEntry!.bytes;
      jpegBytes = jpgEntry!.bytes;
    } else {
      await page.getByTestId('export-format-png').click();
      const pngDlPromise = page.waitForEvent('download');
      await page.getByTestId('export-submit-btn').click();
      const pngDl = await pngDlPromise;
      const pngFile = await pngDl.path();
      expect(pngFile).toBeTruthy();
      pngBytes = Array.from(fs.readFileSync(pngFile!));

      await page.getByTestId('open-export-btn').click();
      await page.getByTestId('export-format-jpeg').click();
      const jpgDlPromise = page.waitForEvent('download');
      await page.getByTestId('export-submit-btn').click();
      const jpgDl = await jpgDlPromise;
      const jpgFile = await jpgDl.path();
      expect(jpgFile).toBeTruthy();
      jpegBytes = Array.from(fs.readFileSync(jpgFile!));
    }

    // PNG magic bytes: 89 50 4E 47
    expect(pngBytes.slice(0, 4)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    // JPEG magic bytes: FF D8 FF
    expect(jpegBytes.slice(0, 3)).toEqual([0xff, 0xd8, 0xff]);

    // Verify JPEG top-left background pixel via in-page canvas decode (never solid #000000 black).
    const cornerPixel = await page.evaluate(async (bytes) => {
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = url;
        });
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(1, 1, 1, 1).data;
        return [px[0], px[1], px[2], px[3]];
      } finally {
        URL.revokeObjectURL(url);
      }
    }, jpegBytes);
    expect(cornerPixel[0]!).toBeGreaterThan(200);
    expect(cornerPixel[1]!).toBeGreaterThan(200);
    expect(cornerPixel[2]!).toBeGreaterThan(200);

    // PDF print export verification (@media print + afterprint cleanup).
    await page.getByTestId('open-export-btn').click();
    await page.getByTestId('export-format-pdf').click();
    await page.getByTestId('export-submit-btn').click();
    await page.emulateMedia({ media: 'print' });

    await expect(page.locator('.print-export-sheet svg')).toBeVisible();
    expect(await page.locator('.print-export-sheet foreignObject').count()).toBe(0);
    const printsInvoked = await page.evaluate(
      () => (window as unknown as { __printCount: number }).__printCount,
    );
    expect(printsInvoked).toBeGreaterThanOrEqual(1);

    await page.evaluate(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    await expect(page.locator('.print-export-sheet')).toHaveCount(0);
    await page.emulateMedia({ media: 'screen' });
    await page.locator('.modal-footer').getByRole('button', { name: 'Cancel', exact: true }).click();

    // Multi-tab 409 Conflict test in shared BrowserContext.
    const currentUrl = page.url();
    const page2 = await context.newPage();
    await page2.goto(currentUrl);
    await expect(page2.getByTestId('save-status-pill')).toHaveText('Saved');

    // Mutate board in Tab 1 (server bumps version).
    await page.bringToFront();
    const targetNode1 = page.locator('.plait-text-container', { hasText: 'Stripped Alt Graph' });
    const box1 = await targetNode1.boundingBox();
    expect(box1).toBeTruthy();
    await page.mouse.click(box1!.x + box1!.width / 2, box1!.y + box1!.height / 2);
    await expect(page.getByRole('region', { name: 'Selected node formatting' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saving...', { timeout: 5_000 });
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    // Trigger stale mutation in Tab 2 without reloading Tab 2 -> server returns 409 Conflict.
    await expect(page2.getByTestId('stale-tab-banner')).toBeVisible({ timeout: 5_000 });
    await page2.bringToFront();
    const targetNode2 = page2.locator('.plait-text-container', { hasText: 'Stripped Alt Graph' });
    const box2 = await targetNode2.boundingBox();
    expect(box2).toBeTruthy();
    await page2.mouse.click(box2!.x + box2!.width / 2, box2!.y + box2!.height / 2);
    await expect(page2.getByRole('region', { name: 'Selected node formatting' })).toBeVisible();
    await page2.keyboard.press('Tab');
    await expect(page2.getByTestId('conflict-banner')).toBeVisible({ timeout: 10_000 });
    await page2.getByTestId('conflict-copy-btn').click();
    await expect(page2.getByTestId('conflict-banner')).toHaveCount(0);
    await page2.close();

    // Assert zero outbound network calls, zero CSP violations, zero SecurityErrors.
    const collectedCsp = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
    );
    expect(guards.outboundRequests).toEqual([]);
    expect(guards.pageErrors).toEqual([]);
    expect(collectedCsp).toEqual([]);
  });
});
