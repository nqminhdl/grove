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

async function installBrowserDownloadAndPrintStubs(
  page: Page,
  usePickerStub: boolean,
): Promise<void> {
  await page.addInitScript((enablePickerStub: boolean) => {
    if (enablePickerStub) {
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
  }, usePickerStub);
}

const VALID_E2E_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ffff3f0005fe02fea73581840000000049454e44ae426082',
  'hex',
);

test.describe('Local Mindmap Workspace E2E', () => {
  test('enforces zero outbound traffic, supports editing/themes/markdown/backups/conflict, and exports PNG/JPEG/PDF', async ({
    page,
    context,
    browserName,
  }) => {
    const guards = attachOfflineAndSecurityGuards(page);

    // Install showSaveFilePicker capture on Chromium (let WebKit exercise <a download> fallback)
    // and stub window.print across both engines.
    await installBrowserDownloadAndPrintStubs(page, browserName === 'chromium');

    await page.goto('/');
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });
    await expect(page.locator('.board-host-svg')).toBeVisible();
    const initialBoardId = new URL(page.url()).searchParams.get('board');

    // Create a fresh isolated Classic board for this test run via the template modal.
    await page.getByTestId('new-board-btn').click();
    await expect(page.getByTestId('new-board-modal')).toBeVisible();
    await expect(page.getByTestId('template-card-classic')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('new-board-create-submit').click();
    await expect(page.getByTestId('new-board-modal')).toHaveCount(0);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('board'), { timeout: 10_000 })
      .not.toBe(initialBoardId);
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

    await page.getByTestId('theme-btn-system').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', /^(light|dark)$/);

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

  test('supports v2 whiteboard draw/freehand tools, SQLite binary assets + pure-SVG export, Mermaid import, folders/FTS5 search, and deleted-board recovery', async ({
    page,
    context,
    browserName,
  }) => {
    const guards = attachOfflineAndSecurityGuards(page);
    await installBrowserDownloadAndPrintStubs(page, browserName === 'chromium');

    await page.goto('/');
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });
    const initialBoardId = new URL(page.url()).searchParams.get('board');
    await page.getByTestId('new-board-btn').click();
    await expect(page.getByTestId('new-board-modal')).toBeVisible();
    for (const tplId of [
      'classic',
      'organic',
      'capsule-mind',
      'vivid-grid',
      'concept-pastel',
      'business-hybrid',
      'logic-right',
      'hierarchy-down',
    ]) {
      await expect(page.getByTestId(`template-card-${tplId}`)).toBeVisible();
    }
    await page.getByTestId('template-card-organic').click();
    await page.getByTestId('new-board-create-submit').click();
    await expect(page.getByTestId('new-board-modal')).toHaveCount(0);
    await expect
      .poll(() => new URL(page.url()).searchParams.get('board'), { timeout: 10_000 })
      .not.toBe(initialBoardId);
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved');

    // Verify Organic Flow template underline branches & colorful curved paths render cleanly
    await expect(page.locator('.board-host-svg .plait-text-container', { hasText: 'Goals & Scope' })).toBeVisible();
    await expect(page.locator('.board-host-svg path[stroke="#f59e0b"]').first()).toBeVisible();
    await page.locator('.board-host-svg .plait-text-container', { hasText: 'Goals & Scope' }).click();
    await expect(page.getByTestId('node-shape-underline')).toHaveClass(/active/);
    await expect(page.getByTestId('branch-shape-bight')).toHaveClass(/active/);

    // Verify pressing Tab on Root inherits underline styling cleanly
    const rootNode = page.locator('.board-host-svg g.root > g.text .plait-text-container').first();
    await rootNode.click();
    const prevBranchCount = await page.locator('.board-host-svg g.branch').count();
    await page.keyboard.press('Tab');
    await expect
      .poll(() => page.locator('.board-host-svg g.branch').count(), { timeout: 5_000 })
      .toBe(prevBranchCount + 1);
    await expect(page.getByTestId('node-shape-underline')).toHaveClass(/active/);
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    const createdUrl = new URL(page.url());
    const boardId = createdUrl.searchParams.get('board');
    expect(boardId).toBeTruthy();

    // Folders, duplicate-name error UI handling, tags, and FTS5 search
    const folderName = `Arch-${browserName}-${Date.now()}`;
    await page.getByTestId('new-folder-btn').click();
    await page.getByTestId('new-folder-input').fill(folderName);
    await page.getByTestId('new-folder-submit').click();
    await expect(page.getByTestId(`folder-filter-${folderName}`)).toBeVisible();

    // Verify duplicate folder name renders sidebar-error inline cleanly (no unhandled rejection)
    await page.getByTestId('new-folder-btn').click();
    await page.getByTestId('new-folder-input').fill(folderName);
    await page.getByTestId('new-folder-submit').click();
    await expect(page.getByTestId('sidebar-error')).toContainText('already exists');
    await page.keyboard.press('Escape');

    const boardCard = page.getByTestId(`board-item-${boardId}`);
    await boardCard.locator('button[title="Folder & tags"]').click();
    await boardCard.locator('select[aria-label="Board folder"]').selectOption({ label: folderName });
    await page.getByTestId(`board-tags-input-${boardId}`).fill('sqlite, diagram');
    await boardCard.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(boardCard).toContainText('#diagram');

    await page.getByTestId('sidebar-search-input').fill('diagram');
    await expect(boardCard).toBeVisible();
    await page.getByTestId('sidebar-search-input').fill('');
    await page.getByTestId(`folder-filter-${folderName}`).click();
    await expect(boardCard).toBeVisible();
    await page.getByRole('button', { name: 'All' }).click();

    // Draw rectangle geometry + style via DrawFormatPopover inside the visible viewport
    const workspacePane = page.locator('.canvas-workspace');
    const viewportBox = await workspacePane.boundingBox();
    expect(viewportBox).toBeTruthy();

    await page.getByTestId('tool-rectangle').click();
    const rectStartX = viewportBox!.x + viewportBox!.width - 210;
    const rectStartY = viewportBox!.y + viewportBox!.height - 150;
    await page.mouse.move(rectStartX, rectStartY);
    await page.mouse.down();
    await page.mouse.move(rectStartX + 130, rectStartY + 80, { steps: 6 });
    await page.mouse.up();

    await expect(page.getByTestId('draw-format-popover')).toBeVisible({ timeout: 5_000 });
    await page.getByRole('button', { name: 'Shape color green' }).click();
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    // Freehand pen stroke
    await page.getByTestId('tool-freehand').click();
    const drawStartX = viewportBox!.x + 60;
    const drawStartY = viewportBox!.y + viewportBox!.height - 110;
    await page.mouse.move(drawStartX, drawStartY);
    await page.mouse.down();
    await page.mouse.move(drawStartX + 45, drawStartY + 25, { steps: 4 });
    await page.mouse.move(drawStartX + 110, drawStartY - 15, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator('.board-host-svg .freehand-stroke-group')).toHaveCount(1);
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    // Text Box defaults to "Text" (never Chinese "文本") and opens empty on double-click
    await page.getByTestId('tool-text').click();
    const textBoxX = viewportBox!.x + 80;
    const textBoxY = viewportBox!.y + 80;
    await page.mouse.click(textBoxX, textBoxY);
    const createdTextBox = page.locator('.board-host-svg .plait-text-container', { hasText: 'Text' }).last();
    await expect(createdTextBox).toBeVisible({ timeout: 5_000 });
    expect(await page.locator('.board-host-svg').textContent()).not.toContain('文本');

    const textBoxBounds = await createdTextBox.boundingBox();
    expect(textBoxBounds).toBeTruthy();
    await page.mouse.dblclick(
      textBoxBounds!.x + textBoxBounds!.width / 2,
      textBoxBounds!.y + textBoxBounds!.height / 2,
    );
    const editableTextBox = page.locator('.board-host-svg .plait-text-container[contenteditable="true"]').last();
    await expect(editableTextBox).toBeVisible({ timeout: 5_000 });
    await expect(editableTextBox).toHaveText(/^[\u200B\s]*$/);
    await page.keyboard.type('Custom Annotation');
    await page.mouse.click(viewportBox!.x + 20, viewportBox!.y + 20);
    await expect(
      page.locator('.board-host-svg .plait-text-container', { hasText: 'Custom Annotation' }),
    ).toBeVisible({ timeout: 5_000 });
    await expect(
      page.locator('.board-host-svg .plait-text-container', { hasText: 'TextCustom Annotation' }),
    ).toHaveCount(0);

    // Block unsafe SVG upload & upload valid PNG to /api/assets
    await page.getByTestId('canvas-image-file-input').setInputFiles({
      name: 'blocked.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script /></svg>'),
    });
    await expect(page.getByTestId('warning-toast')).toContainText('SVG');

    await page.getByTestId('canvas-image-file-input').setInputFiles({
      name: 'diagram.png',
      mimeType: 'image/png',
      buffer: VALID_E2E_PNG_BYTES,
    });
    await expect(page.locator('.board-host-svg img.workspace-rendered-image[src^="/api/assets/"]')).toHaveCount(1);
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    // Verify Pure-SVG image inlining & Dark-theme PNG export with uploaded asset
    await page.getByTestId('open-export-btn').click();
    await page.getByTestId('export-raster-theme').selectOption('dark');
    await expect(page.getByTestId('export-svg-preview').locator('svg')).toBeVisible();
    expect(await page.getByTestId('export-svg-preview').locator('foreignObject').count()).toBe(0);
    expect(await page.getByTestId('export-svg-preview').locator('image').count()).toBeGreaterThanOrEqual(1);

    let exportedPngBytes: number[] = [];
    if (browserName === 'chromium') {
      await page.getByTestId('export-format-png').click();
      await page.getByTestId('export-submit-btn').click();
      await expect(page.getByTestId('export-submit-btn')).toHaveCount(0);
      const savedFiles = await page.evaluate(
        () =>
          (window as unknown as { __savedFiles: Array<{ name: string; bytes: number[] }> })
            .__savedFiles,
      );
      const lastPng = [...savedFiles].reverse().find((f) => f.name.endsWith('.png'));
      expect(lastPng).toBeDefined();
      exportedPngBytes = lastPng!.bytes;
    } else {
      await page.getByTestId('export-format-png').click();
      const pngDlPromise = page.waitForEvent('download');
      await page.getByTestId('export-submit-btn').click();
      const pngDl = await pngDlPromise;
      const pngFile = await pngDl.path();
      expect(pngFile).toBeTruthy();
      exportedPngBytes = Array.from(fs.readFileSync(pngFile!));
    }
    expect(exportedPngBytes.slice(0, 4)).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // Offline Mermaid flowchart import into active canvas
    await page.getByTestId('open-mermaid-import-btn').click();
    await page.getByTestId('mmd-mode-canvas').click();
    await page
      .getByTestId('mermaid-import-textarea')
      .fill(
        [
          'flowchart LR',
          '  Start([Ingest]) --> Check{Valid?}',
          '  Check -->|Yes| Save[(SQLite)]',
          '  click Save "https://evil.example/steal" "hack"',
        ].join('\n'),
      );
    await page.getByTestId('mermaid-import-submit').click();
    await expect(page.getByTestId('mermaid-import-warnings')).toBeVisible();
    await page.locator('.modal-footer').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('.board-host-svg .plait-text-container', { hasText: 'SQLite' })).toBeVisible();
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    // Deleted-board (404) recovery across two tabs
    const boardUrl = page.url();
    const page2 = await context.newPage();
    await page2.goto(boardUrl);
    await expect(page2.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    await page.bringToFront();
    await boardCard.locator('button[title="Delete board"]').click();
    await boardCard.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByTestId(`board-item-${boardId}`)).toHaveCount(0);

    await page2.bringToFront();
    const nodeInTab2 = page2.locator('.board-host-svg .plait-text-container').first();
    const box2 = await nodeInTab2.boundingBox();
    expect(box2).toBeTruthy();
    await page2.mouse.click(box2!.x + box2!.width / 2, box2!.y + box2!.height / 2);
    await page2.keyboard.press('Tab');
    await expect(page2.getByTestId('deleted-board-banner')).toBeVisible({ timeout: 10_000 });
    await page2.getByTestId('deleted-save-new-btn').click();
    await expect(page2.getByTestId('deleted-board-banner')).toHaveCount(0);
    await expect(page2.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });
    const recoveredBoardId = new URL(page2.url()).searchParams.get('board');
    expect(recoveredBoardId).toBeTruthy();
    expect(recoveredBoardId).not.toBe(boardId);
    await page2.close();

    // Delete temporary folder cleanly to verify folder DELETE API
    await page.getByRole('button', { name: `Delete folder ${folderName}` }).click();
    await expect(page.getByTestId(`folder-filter-${folderName}`)).toHaveCount(0);

    // Assert zero outbound network calls, zero CSP violations, zero SecurityErrors.
    const collectedCsp = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
    );
    expect(guards.outboundRequests).toEqual([]);
    expect(guards.pageErrors).toEqual([]);
    expect(collectedCsp).toEqual([]);
  });

  test('renders vivid capsule and business hybrid templates with readable Light/Dark contrast and zero runtime errors', async ({
    page,
  }) => {
    const guards = attachOfflineAndSecurityGuards(page);
    await page.goto('/');
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    // Create Vivid Capsule template & check dark root (#1e293b) keeps light text and mint (#4fd1c5) keeps dark text
    const startBoardId = new URL(page.url()).searchParams.get('board');
    await page.getByTestId('new-board-btn').click();
    await expect(page.getByTestId('new-board-modal')).toBeVisible();
    await page.getByTestId('new-board-title-input').fill('Mind Map');
    await page.getByTestId('template-card-capsule-mind').click();
    await page.getByTestId('new-board-create-submit').click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('board'), { timeout: 10_000 })
      .not.toBe(startBoardId);
    await expect(page.locator('.board-host-svg g.root > g.text .plait-text-container').first()).toHaveCSS(
      'color',
      'rgb(238, 241, 247)',
    );
    await expect(page.locator('.board-host-svg g.branch > g.text .plait-text-container').first()).toHaveCSS(
      'color',
      'rgb(24, 28, 36)',
    );

    // Create Business Hybrid template & switch Dark theme: dark root keeps light text, level-2 leaves inherit underline
    const capsuleBoardId = new URL(page.url()).searchParams.get('board');
    await page.getByTestId('new-board-btn').click();
    await page.getByTestId('new-board-title-input').fill('Business Plan');
    await page.getByTestId('template-card-business-hybrid').click();
    await page.getByTestId('new-board-create-submit').click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('board'), { timeout: 10_000 })
      .not.toBe(capsuleBoardId);
    await page.getByTestId('theme-btn-dark').click();
    await expect(page.locator('.board-host-svg g.root > g.text .plait-text-container').first()).toHaveCSS(
      'color',
      'rgb(238, 241, 247)',
    );
    await page.locator('.board-host-svg .plait-text-container', { hasText: 'SEO' }).click();
    await expect(page.getByTestId('node-shape-underline')).toHaveClass(/active/);

    // Reset Light theme cleanly
    await page.getByTestId('theme-btn-light').click();

    const collectedCsp = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
    );
    expect(guards.outboundRequests).toEqual([]);
    expect(guards.pageErrors).toEqual([]);
    expect(collectedCsp).toEqual([]);
  });

  test('auto-detects OS shortcuts in ShortcutModal and Toolbar hover tooltips with active hotkeys', async ({ page, context }) => {
    const guards = attachOfflineAndSecurityGuards(page);

    // 1) Simulate macOS browser navigator
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel', configurable: true });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'macOS' }), configurable: true });
    });
    await page.goto('/');
    await expect(page.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });

    const rectBtn = page.getByTestId('tool-rectangle');
    await rectBtn.hover();
    await expect(rectBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(rectBtn.locator('.toolbar-tooltip-label')).toHaveText('Rectangle');
    await expect(rectBtn.locator('.toolbar-tooltip-kbd')).toHaveText('R');

    const penBtn = page.getByTestId('tool-freehand');
    await penBtn.hover();
    await expect(penBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(penBtn.locator('.toolbar-tooltip-kbd')).toHaveText('P');

    const undoBtn = page.getByRole('button', { name: 'Undo' });
    await undoBtn.hover();
    await expect(undoBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(undoBtn.locator('.toolbar-tooltip-kbd')).toHaveText('⌘Z');

    const redoBtn = page.getByRole('button', { name: 'Redo' });
    await redoBtn.hover();
    await expect(redoBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(redoBtn.locator('.toolbar-tooltip-kbd')).toHaveText('⇧⌘Z');

    const zoomInBtn = page.getByRole('button', { name: 'Zoom In' });
    await zoomInBtn.hover();
    await expect(zoomInBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(zoomInBtn.locator('.toolbar-tooltip-kbd')).toHaveText('⌘=');

    const fitBtn = page.getByRole('button', { name: 'Fit Canvas' });
    await fitBtn.hover();
    await expect(fitBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(fitBtn.locator('.toolbar-tooltip-kbd')).toHaveText('⌘⇧+');

    // Keyboard hotkeys work directly on canvas workspace without clicking tools
    await page.keyboard.press('r');
    await expect(rectBtn).toHaveClass(/active/);
    await page.keyboard.press('o');
    await expect(page.getByTestId('tool-ellipse')).toHaveClass(/active/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tool-selection')).toHaveClass(/active/);

    // Mindmap node type-to-edit remains intact when a mindmap node is selected
    await page.locator('.board-host-svg .plait-text-container').first().click();
    await page.keyboard.press('r');
    await expect(rectBtn).not.toHaveClass(/active/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Question mark opens ShortcutModal and Escape closes it cleanly
    await page.keyboard.press('?');
    await expect(page.getByTestId('shortcut-modal')).toBeVisible();
    await expect(page.getByTestId('shortcut-detected-os')).toContainText('macOS');
    await expect(page.getByTestId('shortcut-os-mac')).toHaveClass(/active/);
    await expect(page.getByTestId('shortcut-modal')).toContainText('⌘ C / ⌘ X / ⌘ V');
    await expect(page.getByTestId('shortcut-modal')).toContainText('Delete ⌫');

    // Manual switch inside modal to preview Windows/Linux shortcuts
    await page.getByTestId('shortcut-os-win').click();
    await expect(page.getByTestId('shortcut-os-win')).toHaveClass(/active/);
    await expect(page.getByTestId('shortcut-modal')).toContainText('Ctrl + C / X / V');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('shortcut-modal')).toHaveCount(0);

    // 2) Simulate Windows navigator in a second tab
    const winPage = await context.newPage();
    await winPage.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32', configurable: true });
      Object.defineProperty(Navigator.prototype, 'userAgent', {
        get: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        configurable: true,
      });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'Windows' }), configurable: true });
    });
    await winPage.goto('/');
    await expect(winPage.getByTestId('save-status-pill')).toHaveText('Saved', { timeout: 10_000 });
    const winUndoBtn = winPage.getByRole('button', { name: 'Undo' });
    await winUndoBtn.hover();
    await expect(winUndoBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(winUndoBtn.locator('.toolbar-tooltip-kbd')).toHaveText('Ctrl+Z');

    const winZoomOutBtn = winPage.getByRole('button', { name: 'Zoom Out' });
    await winZoomOutBtn.hover();
    await expect(winZoomOutBtn.locator('.toolbar-tooltip')).toBeVisible();
    await expect(winZoomOutBtn.locator('.toolbar-tooltip-kbd')).toHaveText('Ctrl+-');

    await winPage.getByRole('button', { name: 'Keyboard Shortcuts' }).click();
    await expect(winPage.getByTestId('shortcut-detected-os')).toContainText('Windows / Linux');
    await expect(winPage.getByTestId('shortcut-os-win')).toHaveClass(/active/);
    await expect(winPage.getByTestId('shortcut-modal')).toContainText('Delete / Backspace');
    await winPage.close();

    const collectedCsp = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
    );
    expect(guards.outboundRequests).toEqual([]);
    expect(guards.pageErrors).toEqual([]);
    expect(collectedCsp).toEqual([]);
  });
});
