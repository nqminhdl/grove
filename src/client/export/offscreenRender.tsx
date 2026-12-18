import { Board, Wrapper } from '@plait-board/react-board';
import { PlaitBoard, ThemeColorMode, type PlaitElement, type PlaitPlugin } from '@plait/core';
import { withMind } from '@plait/mind';
import { createRoot } from 'react-dom/client';
import type { BoardDocument } from '../../shared/schema.ts';
import { createLocalMindmapGuardPlugin } from '../editor/mindmapGuardPlugin.ts';
import type { ResolvedTheme } from '../state/useThemePreference.ts';
import { buildBundledInterFontFaceCss } from './bundledFonts.ts';
import {
  domTextLineMeasurer,
  serializeMindmapToPureSvg,
  type PureSvgExportResult,
} from './pureSvgSerializer.ts';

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

  if (options.liveHostSvg !== null && options.currentTheme === options.targetTheme) {
    if (typeof document !== 'undefined' && document.fonts && 'ready' in document.fonts) {
      await document.fonts.ready;
    }
    return serializeMindmapToPureSvg(options.liveHostSvg, {
      targetTheme: options.targetTheme,
      transparent: options.transparent,
      fontFaceCss,
      measurer: domTextLineMeasurer,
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
    const plugins: PlaitPlugin[] = [withMind, createLocalMindmapGuardPlugin()];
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

    return serializeMindmapToPureSvg(hostSvg, {
      targetTheme: options.targetTheme,
      transparent: options.transparent,
      fontFaceCss,
      measurer: domTextLineMeasurer,
    });
  } finally {
    root.unmount();
    hostDiv.remove();
  }
}
