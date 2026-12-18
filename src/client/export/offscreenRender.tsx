import { Board, Wrapper } from '@plait-board/react-board';
import { PlaitBoard, ThemeColorMode, type PlaitElement, type PlaitPlugin } from '@plait/core';
import { withDraw } from '@plait/draw';
import { withMind } from '@plait/mind';
import { createRoot } from 'react-dom/client';
import { extractLocalAssetId } from '../../shared/sanitize.ts';
import { collectDocumentAssetIds, type BoardDocument } from '../../shared/schema.ts';
import { withFreehand } from '../editor/freehandPlugin.ts';
import { createLocalMindmapGuardPlugin } from '../editor/mindmapGuardPlugin.ts';
import type { ResolvedTheme } from '../state/useThemePreference.ts';
import { buildBundledInterFontFaceCss } from './bundledFonts.ts';
import {
  domTextLineMeasurer,
  serializeMindmapToPureSvg,
  type PureSvgExportResult,
} from './pureSvgSerializer.ts';

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode binary image as data URI.'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed reading image blob.'));
    reader.readAsDataURL(blob);
  });
}

async function resolveBoardAssetDataUris(
  doc: BoardDocument,
  svg: SVGSVGElement | null,
): Promise<Map<string, string>> {
  const assetIds = new Set<string>(collectDocumentAssetIds(doc));
  if (svg !== null) {
    for (const imgEl of Array.from(svg.querySelectorAll('img'))) {
      const id = extractLocalAssetId(imgEl.getAttribute('src'));
      if (id !== null) {
        assetIds.add(id);
      }
    }
  }

  const map = new Map<string, string>();
  await Promise.all(
    Array.from(assetIds).map(async (assetId) => {
      const assetPath = `/api/assets/${assetId}`;
      try {
        const res = await fetch(assetPath, { credentials: 'same-origin' });
        if (!res.ok) return;
        const blob = await res.blob();
        const dataUri = await blobToDataUrl(blob);
        map.set(assetPath, dataUri);
        map.set(assetId, dataUri);
      } catch {
        // Handled cleanly as warning during pure SVG serialization if missing.
      }
    }),
  );
  return map;
}

async function waitForImagesInSvg(svg: SVGSVGElement): Promise<void> {
  const images = Array.from(svg.querySelectorAll('img'));
  await Promise.all(
    images.map(async (img) => {
      if (!img.complete) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            img.removeEventListener('load', done);
            img.removeEventListener('error', done);
            resolve();
          };
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          window.setTimeout(done, 1500);
        });
      }
      if (typeof img.decode === 'function') {
        try {
          await img.decode();
        } catch {
          // Ignore decode failure on incomplete/corrupt images.
        }
      }
    }),
  );
}

async function waitForPaintFrames(): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts && 'ready' in document.fonts) {
    await document.fonts.ready;
  }
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Generates an origin-clean pure SVG for export. Uses the live board SVG when themes match,
 * or mounts an ephemeral offscreen Plait `<Wrapper>` in `targetTheme` so Plait's own theme
 * colors and text styles compute accurately offline.
 */
export async function renderBoardToPureSvg(options: {
  liveHostSvg: SVGSVGElement | null;
  currentTheme: ResolvedTheme;
  targetTheme: ResolvedTheme;
  transparent: boolean;
  documentSnapshot: BoardDocument;
}): Promise<PureSvgExportResult> {
  const fontFaceCss = buildBundledInterFontFaceCss();

  const resolvedImageDataUris = await resolveBoardAssetDataUris(
    options.documentSnapshot,
    options.liveHostSvg,
  );

  if (options.liveHostSvg !== null && options.currentTheme === options.targetTheme) {
    if (typeof document !== 'undefined' && document.fonts && 'ready' in document.fonts) {
      await document.fonts.ready;
    }
    await waitForImagesInSvg(options.liveHostSvg);
    return serializeMindmapToPureSvg(options.liveHostSvg, {
      targetTheme: options.targetTheme,
      transparent: options.transparent,
      fontFaceCss,
      measurer: domTextLineMeasurer,
      resolvedImageDataUris,
    });
  }

  const hostDiv = document.createElement('div');
  hostDiv.dataset.theme = options.targetTheme;
  hostDiv.style.position = 'fixed';
  hostDiv.style.left = '-10000px';
  hostDiv.style.top = '-10000px';
  hostDiv.style.width = '1400px';
  hostDiv.style.height = '900px';
  hostDiv.style.opacity = '0';
  hostDiv.style.pointerEvents = 'none';
  hostDiv.style.zIndex = '-1';
  document.body.appendChild(hostDiv);

  const root = createRoot(hostDiv);
  try {
    let offscreenBoard: PlaitBoard | null = null;
    const plugins: PlaitPlugin[] = [
      withMind,
      withDraw,
      withFreehand,
      createLocalMindmapGuardPlugin(),
    ];
    const clonedElements = structuredClone(
      options.documentSnapshot.elements,
    ) as unknown as PlaitElement[];

    await new Promise<void>((resolve) => {
      root.render(
        <div style={{ width: '1400px', height: '900px' }} data-theme={options.targetTheme}>
          <Wrapper
            value={clonedElements}
            plugins={plugins}
            options={{ readonly: true }}
            theme={{
              themeColorMode:
                options.targetTheme === 'dark' ? ThemeColorMode.dark : ThemeColorMode.default,
            }}
          >
            <Board
              afterInit={(board) => {
                offscreenBoard = board;
                resolve();
              }}
            />
          </Wrapper>
        </div>,
      );
    });

    await waitForPaintFrames();

    const hostSvg =
      offscreenBoard !== null
        ? PlaitBoard.getHost(offscreenBoard)
        : (hostDiv.querySelector('svg.board-host-svg') as SVGSVGElement | null);
    if (hostSvg === null) {
      throw new Error('Failed to mount offscreen mindmap SVG for themed export.');
    }

    await waitForImagesInSvg(hostSvg);
    await waitForPaintFrames();

    return serializeMindmapToPureSvg(hostSvg, {
      targetTheme: options.targetTheme,
      transparent: options.transparent,
      fontFaceCss,
      measurer: domTextLineMeasurer,
      resolvedImageDataUris,
    });
  } finally {
    root.unmount();
    hostDiv.remove();
  }
}
