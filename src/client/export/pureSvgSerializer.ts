import type { ResolvedTheme } from '../state/useThemePreference.ts';

export interface MeasuredTextRun {
  x: number;
  y: number;
  text: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  fontFamily: string;
  fill: string;
  isCode?: boolean;
  isLink?: boolean;
  textDecoration?: string;
}

export interface TextLineMeasurer {
  measureForeignObject: (foreignObject: Element) => MeasuredTextRun[];
}

export interface PureSvgExportOptions {
  targetTheme: ResolvedTheme;
  transparent?: boolean;
  fontFaceCss?: string;
  measurer?: TextLineMeasurer;
  padding?: number;
  resolvedImageDataUris?: ReadonlyMap<string, string>;
}

export interface PureSvgExportResult {
  svgString: string;
  width: number;
  height: number;
  backgroundHex: string;
  warnings: string[];
}

export const THEME_HEX_PALETTES: Record<
  ResolvedTheme,
  {
    background: string;
    surface: string;
    textPrimary: string;
    nodeFill: string;
    nodeStroke: string;
    linkColor: string;
  }
> = {
  light: {
    background: '#ffffff',
    surface: '#f8fafc',
    textPrimary: '#181c24',
    nodeFill: '#f5f5f5',
    nodeStroke: '#cbd5e1',
    linkColor: '#2563eb',
  },
  dark: {
    background: '#141414',
    surface: '#171a21',
    textPrimary: '#eef1f7',
    nodeFill: '#242934',
    nodeStroke: '#475569',
    linkColor: '#60a5fa',
  },
};

const CSS_VAR_FALLBACKS: Record<ResolvedTheme, Record<string, string>> = {
  light: {
    '--bg-canvas': '#ffffff',
    '--bg-surface': '#ffffff',
    '--text-primary': '#181c24',
    '--text-secondary': '#5a6475',
    '--border-subtle': '#e1e5ec',
    '--border-strong': '#c5ccd8',
    '--accent': '#2563eb',
    '--node-default-fill': '#f8fafc',
    '--node-default-stroke': '#cbd5e1',
    '--node-default-text': '#181c24',
  },
  dark: {
    '--bg-canvas': '#141414',
    '--bg-surface': '#171a21',
    '--text-primary': '#eef1f7',
    '--text-secondary': '#a1abbe',
    '--border-subtle': '#2a303d',
    '--border-strong': '#3e4659',
    '--accent': '#60a5fa',
    '--node-default-fill': '#242934',
    '--node-default-stroke': '#475569',
    '--node-default-text': '#eef1f7',
  },
};

const CSS_VAR_RE = /var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)/g;

export function resolveCssColorForTheme(
  rawValue: string | null | undefined,
  theme: ResolvedTheme,
  computedStyle?: CSSStyleDeclaration | null,
): string | null {
  if (rawValue === null || rawValue === undefined) {
    return null;
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return trimmed;
  }
  if (!trimmed.includes('var(')) {
    return trimmed;
  }

  return trimmed.replace(CSS_VAR_RE, (_full, varName: string, fallback?: string) => {
    const themeVal = CSS_VAR_FALLBACKS[theme][varName];
    if (themeVal !== undefined) {
      return themeVal;
    }
    const liveVal = computedStyle?.getPropertyValue(varName).trim();
    if (liveVal !== undefined && liveVal.length > 0) {
      return liveVal;
    }
    if (fallback !== undefined && fallback.trim().length > 0) {
      return fallback.trim();
    }
    return THEME_HEX_PALETTES[theme].textPrimary;
  });
}

/**
 * Browser TextLineMeasurer using native DOM `Range.getClientRects()` to preserve wrapped
 * visual lines, bold/italic/code styling, hyperlinks, and emojis without duplicating layout math.
 */
export const domTextLineMeasurer: TextLineMeasurer = {
  measureForeignObject(foreignObject: Element): MeasuredTextRun[] {
    const doc = foreignObject.ownerDocument;
    if (doc === null || typeof doc.createRange !== 'function') {
      return [];
    }

    const foX = Number(foreignObject.getAttribute('x') ?? '0') || 0;
    const foY = Number(foreignObject.getAttribute('y') ?? '0') || 0;
    const foWidth = Number(foreignObject.getAttribute('width') ?? '0') || 0;
    const foClientRect = foreignObject.getBoundingClientRect();
    const scaleX = foClientRect.width > 0 && foWidth > 0 ? foWidth / foClientRect.width : 1;

    const emojiEls = foreignObject.querySelectorAll('.mindmap-node-emoji');
    if (emojiEls.length > 0) {
      const runs: MeasuredTextRun[] = [];
      emojiEls.forEach((emojiEl) => {
        const text = emojiEl.textContent ?? '';
        if (text.length === 0) return;
        const rect = emojiEl.getBoundingClientRect();
        const style = doc.defaultView?.getComputedStyle(emojiEl);
        const fontSize = parseFloat(style?.fontSize ?? '14') || 14;
        const dx = (rect.left - foClientRect.left) * scaleX;
        const dy = (rect.top - foClientRect.top) * scaleX;
        const rawColor = style?.color ?? '#181c24';
        runs.push({
          x: foX + dx,
          y: foY + dy + fontSize * 0.85,
          text,
          fontSize,
          fontWeight: '400',
          fontStyle: 'normal',
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Inter', sans-serif",
          fill: rawColor,
        });
      });
      return runs;
    }

    const runs: MeasuredTextRun[] = [];
    const walker = doc.createTreeWalker(foreignObject, 4 /* NodeFilter.SHOW_TEXT */);
    let current = walker.nextNode();

    while (current !== null) {
      const textNode = current as Text;
      const value = textNode.nodeValue ?? '';
      if (value.length > 0 && textNode.parentElement !== null) {
        const parentEl = textNode.parentElement;
        const style = doc.defaultView?.getComputedStyle(parentEl);
        const parsedFontSize = parseFloat(style?.fontSize ?? '14');
        if (parsedFontSize === 0) {
          current = walker.nextNode();
          continue;
        }
        const fontSize = Number.isFinite(parsedFontSize) && parsedFontSize > 0 ? parsedFontSize : 14;
        const fontWeight = style?.fontWeight ?? '400';
        const fontStyle = style?.fontStyle ?? 'normal';
        const isCode = parentEl.closest('code') !== null || parentEl.dataset.slateCode === 'true';
        const isLink = parentEl.closest('.plait-board-link, a') !== null;
        const rawColor = style?.color ?? '#181c24';
        const fontFamily = isCode
          ? "ui-monospace, SFMono-Regular, Menlo, monospace"
          : "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Inter', sans-serif";

        // Split by visual line boxes using Range.getClientRects across characters.
        let lineStart = 0;
        let lastTop: number | null = null;
        let lastLeft = 0;
        let lastBottom = 0;

        const flushSlice = (start: number, end: number, left: number, bottom: number): void => {
          const slice = value.slice(start, end);
          if (slice.length === 0) return;
          const dx = (left - foClientRect.left) * scaleX;
          const dy = (bottom - foClientRect.top) * scaleX;
          runs.push({
            x: foX + dx,
            y: foY + dy - fontSize * 0.2,
            text: slice,
            fontSize,
            fontWeight,
            fontStyle,
            fontFamily,
            fill: isLink ? '#2563eb' : rawColor,
            isCode,
            isLink,
            textDecoration: isLink ? 'underline' : style?.textDecorationLine,
          });
        };

        for (let idx = 0; idx < value.length; ) {
          const step = (value.codePointAt(idx) ?? 0) > 0xffff ? 2 : 1;
          const charIdx = idx;
          idx += step;
          const range = doc.createRange();
          range.setStart(textNode, charIdx);
          range.setEnd(textNode, Math.min(value.length, charIdx + step));
          const rects = range.getClientRects();
          const rect = rects[0];
          if (rect === undefined) {
            continue;
          }
          if (lastTop === null) {
            lastTop = rect.top;
            lastLeft = rect.left;
            lastBottom = rect.bottom;
          } else if (Math.abs(rect.top - lastTop) > fontSize * 0.5) {
            flushSlice(lineStart, charIdx, lastLeft, lastBottom);
            lineStart = charIdx;
            lastTop = rect.top;
            lastLeft = rect.left;
            lastBottom = rect.bottom;
          }
        }

        if (lastTop !== null && lineStart < value.length) {
          flushSlice(lineStart, value.length, lastLeft, lastBottom);
        }
      }
      current = walker.nextNode();
    }

    return runs;
  },
};

const SVG_NS = 'http://www.w3.org/2000/svg';

function computeSvgBounds(
  liveSvg: SVGSVGElement,
  clonedSvg: SVGSVGElement,
  padding: number,
): { minX: number; minY: number; width: number; height: number } {
  const hostG = liveSvg.querySelector('.element-host') as SVGGElement | null;
  if (hostG !== null && typeof hostG.getBBox === 'function') {
    try {
      const box = hostG.getBBox();
      if (box.width > 0 && box.height > 0) {
        return {
          minX: Math.floor(box.x - padding),
          minY: Math.floor(box.y - padding),
          width: Math.ceil(box.width + padding * 2),
          height: Math.ceil(box.height + padding * 2),
        };
      }
    } catch {
      // Fallback below when element isn't rendered in layout engine (e.g., unit test JSDOM).
    }
  }

  const vb = (clonedSvg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every((n) => Number.isFinite(n)) && vb[2]! > 0 && vb[3]! > 0) {
    return {
      minX: vb[0]!,
      minY: vb[1]!,
      width: vb[2]!,
      height: vb[3]!,
    };
  }

  const wAttr = parseFloat(clonedSvg.getAttribute('width') ?? '');
  const hAttr = parseFloat(clonedSvg.getAttribute('height') ?? '');
  return {
    minX: 0,
    minY: 0,
    width: Number.isFinite(wAttr) && wAttr > 0 ? Math.ceil(wAttr) : 800,
    height: Number.isFinite(hAttr) && hAttr > 0 ? Math.ceil(hAttr) : 600,
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const SAFE_RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

function resolveInlineSvgImageDataUri(
  rawSrc: string,
  resolvedMap: ReadonlyMap<string, string>,
): string | null {
  const trimmed = rawSrc.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (SAFE_RASTER_DATA_URI_RE.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.toLowerCase().startsWith('data:image/svg')) {
    return null;
  }
  const directMatch = resolvedMap.get(trimmed);
  if (directMatch !== undefined && SAFE_RASTER_DATA_URI_RE.test(directMatch)) {
    return directMatch;
  }
  try {
    const parsed = new URL(trimmed, 'http://127.0.0.1');
    if (
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      parsed.pathname.startsWith('/api/assets/')
    ) {
      const pathMatch = resolvedMap.get(parsed.pathname);
      if (pathMatch !== undefined && SAFE_RASTER_DATA_URI_RE.test(pathMatch)) {
        return pathMatch;
      }
      const assetId = parsed.pathname.slice('/api/assets/'.length);
      const idMatch = resolvedMap.get(assetId);
      if (idMatch !== undefined && SAFE_RASTER_DATA_URI_RE.test(idMatch)) {
        return idMatch;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Serializes a rendered Plait board `<svg>` into an origin-clean, `<foreignObject>`-free pure SVG
 * with resolved Light/Dark hex colors, embedded `@font-face` CSS, and `<text>`/`<tspan>` runs.
 */
export function serializeMindmapToPureSvg(
  liveSvg: SVGSVGElement,
  options: PureSvgExportOptions,
): PureSvgExportResult {
  const {
    targetTheme,
    transparent = false,
    fontFaceCss = '',
    measurer = domTextLineMeasurer,
    padding = 28,
    resolvedImageDataUris = new Map<string, string>(),
  } = options;

  const doc = liveSvg.ownerDocument;
  const palette = THEME_HEX_PALETTES[targetTheme];
  const warnings: string[] = [];

  const clonedSvg = liveSvg.cloneNode(true) as SVGSVGElement;
  const bounds = computeSvgBounds(liveSvg, clonedSvg, padding);

  // Measure live <foreignObject> elements BEFORE removing clones.
  const liveForeignObjects = Array.from(liveSvg.querySelectorAll('foreignObject'));
  const clonedForeignObjects = Array.from(clonedSvg.querySelectorAll('foreignObject'));

  // Never export interactive selection chrome (handles, selection borders).
  for (const active of Array.from(clonedSvg.querySelectorAll('.element-active-host'))) {
    active.remove();
  }

  const computedRootStyle = doc.defaultView?.getComputedStyle(liveSvg) ?? null;

  // Resolve CSS variable references on all cloned SVG primitives cleanly.
  const colorAttrs = ['fill', 'stroke', 'color', 'stop-color', 'background-color'] as const;
  const allElements = [clonedSvg, ...Array.from(clonedSvg.querySelectorAll('*'))];
  for (const el of allElements) {
    for (const attr of colorAttrs) {
      const raw = el.getAttribute(attr);
      if (raw !== null && raw.includes('var(')) {
        const resolved = resolveCssColorForTheme(raw, targetTheme, computedRootStyle);
        if (resolved !== null) {
          el.setAttribute(attr, resolved);
        }
      }
    }
    const inlineStyle = el.getAttribute('style');
    if (inlineStyle !== null && inlineStyle.includes('var(')) {
      const resolvedStyle = resolveCssColorForTheme(inlineStyle, targetTheme, computedRootStyle);
      if (resolvedStyle !== null) {
        el.setAttribute('style', resolvedStyle);
      }
    }
  }

  // Remap Plait's default unstyled theme stroke/text hex attributes when exporting across themes
  // if needed (only non-custom default theme ink/surface hexes).
  if (targetTheme === 'light') {
    for (const el of allElements) {
      if (el.getAttribute('fill') === '#141414') {
        el.setAttribute('fill', palette.background);
      }
      if (el.getAttribute('stroke') === '#ffffff' || el.getAttribute('stroke') === '#FFFFFF') {
        el.setAttribute('stroke', palette.textPrimary);
      }
    }
  }

  // Replace every <foreignObject> with pure SVG <image> and/or <g><text><tspan> elements.
  for (let i = 0; i < clonedForeignObjects.length; i += 1) {
    const clonedFo = clonedForeignObjects[i];
    const liveFo = liveForeignObjects[i];
    if (clonedFo === undefined || liveFo === undefined) {
      continue;
    }

    const imgEls = Array.from(liveFo.querySelectorAll('img'));
    const runs = measurer.measureForeignObject(liveFo);
    const replacementGroup = doc.createElementNS(SVG_NS, 'g');
    const foX = Number(liveFo.getAttribute('x') ?? clonedFo.getAttribute('x') ?? '0') || 0;
    const foY = Number(liveFo.getAttribute('y') ?? clonedFo.getAttribute('y') ?? '0') || 0;
    const foWidth = Number(liveFo.getAttribute('width') ?? clonedFo.getAttribute('width') ?? '0') || 0;
    const foHeight =
      Number(liveFo.getAttribute('height') ?? clonedFo.getAttribute('height') ?? '0') || 0;

    let appendedImages = 0;
    for (const imgEl of imgEls) {
      const rawSrc = imgEl.getAttribute('src') ?? '';
      const resolvedDataUri = resolveInlineSvgImageDataUri(rawSrc, resolvedImageDataUris);
      if (resolvedDataUri === null) {
        warnings.push('Skipped unbundled or unsafe image while exporting pure SVG.');
        continue;
      }
      if (foWidth > 0 && foHeight > 0) {
        const svgImage = doc.createElementNS(SVG_NS, 'image');
        svgImage.setAttribute('x', String(Math.round(foX * 100) / 100));
        svgImage.setAttribute('y', String(Math.round(foY * 100) / 100));
        svgImage.setAttribute('width', String(Math.round(foWidth * 100) / 100));
        svgImage.setAttribute('height', String(Math.round(foHeight * 100) / 100));
        svgImage.setAttribute('href', resolvedDataUri);
        svgImage.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        replacementGroup.appendChild(svgImage);
        appendedImages += 1;
      }
    }

    replacementGroup.setAttribute(
      'class',
      appendedImages > 0 && runs.length === 0 ? 'pure-svg-image-group' : 'pure-svg-text-group',
    );

    // Group contiguous runs by baseline `y` into <text> lines with <tspan> styling segments.
    const lines = new Map<number, MeasuredTextRun[]>();
    for (const run of runs) {
      const bucketKey = Math.round(run.y * 2) / 2;
      const bucket = lines.get(bucketKey) ?? [];
      bucket.push(run);
      lines.set(bucketKey, bucket);
    }

    for (const [lineY, lineRuns] of lines.entries()) {
      const firstRun = lineRuns[0];
      if (firstRun === undefined) continue;

      const textEl = doc.createElementNS(SVG_NS, 'text');
      textEl.setAttribute('x', String(Math.round(firstRun.x * 100) / 100));
      textEl.setAttribute('y', String(Math.round(lineY * 100) / 100));
      textEl.setAttribute('font-family', firstRun.fontFamily);
      textEl.setAttribute('font-size', `${firstRun.fontSize}px`);

      for (const seg of lineRuns) {
        const tspan = doc.createElementNS(SVG_NS, 'tspan');
        const resolvedFill =
          resolveCssColorForTheme(seg.fill, targetTheme, computedRootStyle) ?? palette.textPrimary;
        tspan.setAttribute('fill', seg.isLink ? palette.linkColor : resolvedFill);
        tspan.setAttribute('font-weight', seg.fontWeight);
        tspan.setAttribute('font-style', seg.fontStyle);
        tspan.setAttribute('font-family', seg.fontFamily);
        tspan.setAttribute('font-size', `${seg.fontSize}px`);
        if (seg.textDecoration && seg.textDecoration !== 'none') {
          tspan.setAttribute('text-decoration', seg.textDecoration);
        }
        tspan.textContent = seg.text;
        textEl.appendChild(tspan);
      }

      replacementGroup.appendChild(textEl);
    }

    clonedFo.parentNode?.replaceChild(replacementGroup, clonedFo);
  }

  // Remove any remaining nested foreignObjects defensively.
  for (const leftover of Array.from(clonedSvg.querySelectorAll('foreignObject'))) {
    leftover.remove();
  }

  // Clean Plait viewport styling attributes that stretch percentage sizing.
  clonedSvg.setAttribute('xmlns', SVG_NS);
  clonedSvg.setAttribute('width', String(bounds.width));
  clonedSvg.setAttribute('height', String(bounds.height));
  clonedSvg.setAttribute(
    'viewBox',
    `${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}`,
  );
  clonedSvg.removeAttribute('style');

  const innerChildrenMarkup = Array.from(clonedSvg.childNodes)
    .map((child) => serializeXmlNode(child))
    .join('');

  const defsBlock =
    fontFaceCss.trim().length > 0
      ? `<defs><style type="text/css"><![CDATA[\n${fontFaceCss}\n]]></style></defs>`
      : '<defs></defs>';

  const backgroundRect = transparent
    ? ''
    : `<rect x="${bounds.minX}" y="${bounds.minY}" width="${bounds.width}" height="${bounds.height}" fill="${escapeXmlAttr(palette.background)}" />`;

  const svgString = [
    `<svg xmlns="${SVG_NS}" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}">`,
    defsBlock,
    backgroundRect,
    innerChildrenMarkup,
    '</svg>',
  ].join('');

  return {
    svgString,
    width: bounds.width,
    height: bounds.height,
    backgroundHex: palette.background,
    warnings,
  };
}

function serializeXmlNode(node: Node): string {
  if (node.nodeType === 3 /* Node.TEXT_NODE */) {
    return escapeXmlText(node.nodeValue ?? '');
  }
  if (node.nodeType !== 1 /* Node.ELEMENT_NODE */) {
    return '';
  }
  const el = node as Element;
  const tagName = el.tagName;
  const attrs = Array.from(el.attributes)
    .map((a) => ` ${a.name}="${escapeXmlAttr(a.value)}"`)
    .join('');
  if (el.childNodes.length === 0) {
    return `<${tagName}${attrs} />`;
  }
  const childrenMarkup = Array.from(el.childNodes)
    .map((child) => serializeXmlNode(child))
    .join('');
  return `<${tagName}${attrs}>${childrenMarkup}</${tagName}>`;
}
