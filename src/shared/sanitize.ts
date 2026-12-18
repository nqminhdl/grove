import createDOMPurify from 'dompurify';
import {
  MAX_NODES_PER_BOARD,
  MAX_THUMBNAIL_SVG_BYTES,
  MAX_TREE_DEPTH,
} from './limits.ts';

export interface SanitizeResult {
  text: string;
  strippedHtmlCount: number;
  warnings: string[];
}

export type DOMPurifyWindow = Parameters<typeof createDOMPurify>[0];

const DANGEROUS_URL_TOKEN_RE = /(?:javascript|vbscript):[^\s)'"<>]*|data:text\/html[^\s)'"<>]*/gi;
const CSS_IMPORT_RE = /@import\s+(?:url\([^)]*\)|["'][^"']*["'])\s*;?/gi;
const CSS_URL_FN_RE = /\burl\(\s*(?:["'][^"']*["']|[^)]+)\s*\)/gi;
const HTML_TAG_FALLBACK_RE = /<\/?[a-zA-Z][^>]*>|<!--[\s\S]*?-->/g;
const STYLE_OR_SCRIPT_BLOCK_RE = /<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi;
const LOCAL_ASSET_URL_RE = /^\/api\/assets\/([0-9a-f]{64})$/i;
const RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i;

function hasControlCharsOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
}

/**
 * Validates and normalizes an explicit external hyperlink, allowing solely `http:` and `https:` URLs.
 */
export function validateSafeHttpUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.startsWith('//') || hasControlCharsOrBackslash(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Validates local stored image asset URLs (`/api/assets/<sha256>`), strictly rejecting remote `http:`/`https:` URLs
 * and SVG `data:` URIs to guarantee zero outbound requests and zero stored SVG XSS.
 */
export function validateSafeImageUrl(
  rawUrl: string,
  options: { allowRasterDataUri?: boolean } = {},
): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || hasControlCharsOrBackslash(trimmed)) {
    return null;
  }
  const assetMatch = LOCAL_ASSET_URL_RE.exec(trimmed);
  if (assetMatch !== null && assetMatch[1] !== undefined) {
    return `/api/assets/${assetMatch[1].toLowerCase()}`;
  }
  if (options.allowRasterDataUri === true && RASTER_DATA_URI_RE.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/** Extracts the SHA-256 asset ID if `rawUrl` points to `/api/assets/<sha256>`. */
export function extractLocalAssetId(rawUrl: string | undefined | null): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const match = LOCAL_ASSET_URL_RE.exec(rawUrl.trim());
  return match?.[1] !== undefined ? match[1].toLowerCase() : null;
}

/**
 * Validates CSS color strings stored on nodes/shapes, blocking CSS `url()` or expression injections.
 */
export function validateSafeCssColor(rawColor: string): string | null {
  if (typeof rawColor !== 'string') {
    return null;
  }
  const trimmed = rawColor.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    return null;
  }
  if (/url\s*\(|expression\s*\(|@import|[;{}<>]/i.test(trimmed)) {
    return null;
  }
  if (
    /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ||
    /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s+-]+\)$/.test(trimmed) ||
    /^[a-zA-Z]{2,24}$/.test(trimmed) ||
    /^var\(--[a-zA-Z0-9_-]+\)$/.test(trimmed)
  ) {
    return trimmed;
  }
  return null;
}

const THUMBNAIL_ALLOWED_GLOBAL_ATTRS = new Set(['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'opacity']);
const THUMBNAIL_ALLOWED_TAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  svg: new Set(['xmlns', 'viewBox', 'width', 'height']),
  g: THUMBNAIL_ALLOWED_GLOBAL_ATTRS,
  rect: new Set(['x', 'y', 'width', 'height', 'rx', 'ry', ...THUMBNAIL_ALLOWED_GLOBAL_ATTRS]),
  line: new Set(['x1', 'y1', 'x2', 'y2', ...THUMBNAIL_ALLOWED_GLOBAL_ATTRS]),
  path: new Set(['d', ...THUMBNAIL_ALLOWED_GLOBAL_ATTRS]),
  circle: new Set(['cx', 'cy', 'r', ...THUMBNAIL_ALLOWED_GLOBAL_ATTRS]),
  ellipse: new Set(['cx', 'cy', 'rx', 'ry', ...THUMBNAIL_ALLOWED_GLOBAL_ATTRS]),
  polyline: new Set(['points', ...THUMBNAIL_ALLOWED_GLOBAL_ATTRS]),
  polygon: new Set(['points', ...THUMBNAIL_ALLOWED_GLOBAL_ATTRS]),
};
const THUMBNAIL_NUMERIC_ATTRS = new Set([
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'width',
  'height',
  'stroke-width',
  'opacity',
]);

function isValidThumbnailColorAttr(value: string): boolean {
  return value === 'none' || value === 'transparent' || /^#[0-9a-fA-F]{3,8}$/.test(value);
}

function isValidThumbnailAttr(tag: string, name: string, value: string): boolean {
  if (tag === 'svg' && name === 'xmlns') {
    return value === 'http://www.w3.org/2000/svg';
  }
  if (name === 'viewBox') {
    return /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/.test(value);
  }
  if (THUMBNAIL_NUMERIC_ATTRS.has(name)) {
    return /^-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value));
  }
  if (name === 'fill' || name === 'stroke') {
    return isValidThumbnailColorAttr(value);
  }
  if (name === 'stroke-linecap') {
    return value === 'butt' || value === 'round' || value === 'square';
  }
  if (name === 'd') {
    return value.length <= 16384 && /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/.test(value);
  }
  if (name === 'points') {
    return value.length <= 16384 && /^[0-9.,\s+-]+$/.test(value);
  }
  return false;
}

/**
 * Strictly validates lightweight geometric thumbnail `<svg>` strings using an explicit tag and
 * attribute allowlist (no XML entities, no prefixes, no CSS `<style>` / `style=`, no scripts/links).
 */
export function sanitizeThumbnailSvg(rawSvg: string | null | undefined): string | null {
  if (typeof rawSvg !== 'string') {
    return null;
  }
  const trimmed = rawSvg.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_THUMBNAIL_SVG_BYTES) {
    return null;
  }
  // Reject entity references, processing instructions, comments, and DOCTYPE declarations.
  if (trimmed.includes('&') || trimmed.includes('<?') || trimmed.includes('<!')) {
    return null;
  }
  if (!trimmed.startsWith('<svg') || !trimmed.endsWith('</svg>')) {
    return null;
  }

  const stack: string[] = [];
  let cursor = 0;
  let elementCount = 0;

  while (cursor < trimmed.length) {
    const lt = trimmed.indexOf('<', cursor);
    if (lt === -1) {
      return null;
    }
    // Disallow arbitrary non-whitespace text content inside vector thumbnails.
    if (trimmed.slice(cursor, lt).trim().length > 0) {
      return null;
    }
    const gt = trimmed.indexOf('>', lt + 1);
    if (gt === -1) {
      return null;
    }

    const inner = trimmed.slice(lt + 1, gt).trim();
    cursor = gt + 1;
    if (inner.length === 0 || inner.includes('<')) {
      return null;
    }

    if (inner.startsWith('/')) {
      const closingTag = inner.slice(1).trim();
      if (!/^[a-zA-Z]+$/.test(closingTag) || stack.pop() !== closingTag) {
        return null;
      }
      if (stack.length === 0 && cursor < trimmed.length) {
        return null;
      }
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1).trimEnd() : inner;
    const tagMatch = /^([a-zA-Z]+)(?:\s+([\s\S]*))?$/.exec(body);
    if (tagMatch === null) {
      return null;
    }
    const tagName = tagMatch[1]!;
    const allowedAttrs = THUMBNAIL_ALLOWED_TAGS[tagName];
    if (allowedAttrs === undefined) {
      return null;
    }
    if (elementCount === 0 && (tagName !== 'svg' || selfClosing)) {
      return null;
    }
    if (elementCount > 0 && tagName === 'svg') {
      return null;
    }

    elementCount += 1;
    if (elementCount > 512) {
      return null;
    }

    const attrSource = tagMatch[2] ?? '';
    if (attrSource.length > 0) {
      let attrPos = 0;
      const seenAttrs = new Set<string>();
      const attrRe = /\s*([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
      while (attrPos < attrSource.length) {
        if (/^\s*$/.test(attrSource.slice(attrPos))) {
          break;
        }
        attrRe.lastIndex = attrPos;
        const m = attrRe.exec(attrSource);
        if (m === null) {
          return null;
        }
        const attrName = m[1]!;
        const attrVal = m[2] ?? m[3] ?? '';
        if (seenAttrs.has(attrName) || !allowedAttrs.has(attrName) || !isValidThumbnailAttr(tagName, attrName, attrVal)) {
          return null;
        }
        seenAttrs.add(attrName);
        attrPos = attrRe.lastIndex;
      }
    }

    if (!selfClosing) {
      stack.push(tagName);
      if (stack.length > 16) {
        return null;
      }
    }
  }

  return stack.length === 0 && elementCount >= 1 ? trimmed : null;
}

function getDOMPurifyInstance(
  windowLike?: DOMPurifyWindow,
): ReturnType<typeof createDOMPurify> | null {
  if (windowLike !== undefined) {
    const instance = createDOMPurify(windowLike);
    return instance.isSupported ? instance : null;
  }
  if (typeof globalThis.window !== 'undefined') {
    const defaultPurify = createDOMPurify as unknown as {
      isSupported?: boolean;
      sanitize?: ReturnType<typeof createDOMPurify>['sanitize'];
      removed?: unknown[];
    };
    if (defaultPurify.isSupported && typeof defaultPurify.sanitize === 'function') {
      return defaultPurify as unknown as ReturnType<typeof createDOMPurify>;
    }
    const instance = createDOMPurify(globalThis.window as unknown as DOMPurifyWindow);
    return instance.isSupported ? instance : null;
  }
  return null;
}

function stripWithDomPurify(
  purify: ReturnType<typeof createDOMPurify>,
  input: string,
): { cleaned: string; htmlStrippedCount: number } {
  const fragment = purify.sanitize(input, {
    ALLOWED_TAGS: [],
    ALLOWED_ATTR: [],
    FORBID_TAGS: ['script', 'style', 'svg', 'iframe', 'object', 'embed', 'link', 'meta', 'img'],
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as { textContent: string | null };

  const removedWithoutWrapper = purify.removed.filter((entry) => {
    const el = (entry as { element?: { tagName?: string } }).element;
    return el?.tagName?.toUpperCase() !== 'BODY';
  });

  const cleaned = fragment.textContent ?? '';
  let htmlStrippedCount = removedWithoutWrapper.length;
  if (htmlStrippedCount === 0 && cleaned !== input && /<\/?[a-zA-Z]|<!--/.test(input)) {
    htmlStrippedCount = 1;
  }
  return { cleaned, htmlStrippedCount };
}

function stripHtmlFallback(input: string): { cleaned: string; htmlStrippedCount: number } {
  let count = 0;
  let cleaned = input.replace(STYLE_OR_SCRIPT_BLOCK_RE, () => {
    count += 1;
    return '';
  });
  cleaned = cleaned.replace(HTML_TAG_FALLBACK_RE, () => {
    count += 1;
    return '';
  });
  return { cleaned, htmlStrippedCount: count };
}

/**
 * Strips raw HTML tags, scripts, styles, remote CSS resource directives, and unsafe URI schemes.
 * Uses `dompurify` (`ALLOWED_TAGS: []`) whenever a DOM `Window` is present (browser or JSDOM test).
 */
export function sanitizePlainTextOrHtml(
  input: string,
  windowLike?: DOMPurifyWindow,
): SanitizeResult {
  const purify = getDOMPurifyInstance(windowLike);
  const { cleaned: afterHtml, htmlStrippedCount } = purify
    ? stripWithDomPurify(purify, input)
    : stripHtmlFallback(input);

  let extraStripped = 0;
  const warnings: string[] = [];
  if (htmlStrippedCount > 0) {
    warnings.push(`Stripped ${htmlStrippedCount} raw HTML/embedded resource tag(s).`);
  }

  let text = afterHtml.replace(CSS_IMPORT_RE, () => {
    extraStripped += 1;
    return '';
  });
  text = text.replace(CSS_URL_FN_RE, () => {
    extraStripped += 1;
    return '';
  });
  text = text.replace(DANGEROUS_URL_TOKEN_RE, () => {
    extraStripped += 1;
    return '';
  });

  if (extraStripped > 0) {
    warnings.push(`Stripped ${extraStripped} unsafe URL or CSS resource directive(s).`);
  }

  return {
    text,
    strippedHtmlCount: htmlStrippedCount + extraStripped,
    warnings,
  };
}

export interface SanitizableTextLeaf {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underlined?: boolean;
  strike?: boolean;
  code?: boolean;
  color?: string;
  'font-size'?: string;
}

export interface SanitizableLinkNode {
  type: 'link';
  url: string;
  children: SanitizableTextLeaf[];
}

function isLinkTopicChild(
  node: SanitizableTextLeaf | SanitizableLinkNode,
): node is SanitizableLinkNode {
  return 'type' in node && node.type === 'link';
}

export interface SanitizableTopic {
  type?: string;
  align?: string;
  children: Array<SanitizableTextLeaf | SanitizableLinkNode>;
}

export interface SanitizableImageItem {
  url: string;
  width: number;
  height: number;
}

export interface SanitizableMindNode {
  id: string;
  data: {
    topic: SanitizableTopic;
    link?: string;
    emojis?: Array<{ name: string }>;
    image?: SanitizableImageItem;
  };
  children: SanitizableMindNode[];
  [key: string]: unknown;
}

export interface SanitizableCanvasElement {
  id: string;
  type?: string;
  url?: string;
  text?: SanitizableTopic;
  texts?: Array<{ id?: string; text?: SanitizableTopic; position?: number; [key: string]: unknown }>;
  cells?: Array<{ text?: SanitizableTopic; [key: string]: unknown }>;
  data?: {
    topic?: SanitizableTopic;
    link?: string;
    emojis?: Array<{ name: string }>;
    image?: SanitizableImageItem;
  };
  children?: SanitizableMindNode[];
  [key: string]: unknown;
}

export interface SanitizableBoardDoc {
  schemaVersion: number;
  elements: Array<SanitizableMindNode | SanitizableCanvasElement>;
}

function stripControlCharsOnly(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      if (code !== 0x7f) {
        out += input[i]!;
      }
    }
  }
  return out;
}

function sanitizeTopicParagraphUrls(
  topic: SanitizableTopic,
  contextId: string,
  warnings: string[],
): SanitizableTopic {
  const nextTopicChildren: Array<SanitizableTextLeaf | SanitizableLinkNode> = [];

  for (const child of topic.children) {
    if (isLinkTopicChild(child)) {
      const safeUrl = validateSafeHttpUrl(child.url);
      const sanitizedLeaves = child.children.map((leaf) => ({
        ...leaf,
        text: stripControlCharsOnly(leaf.text),
      }));

      if (safeUrl === null) {
        warnings.push(`Removed unsafe link URL on node "${contextId}".`);
        nextTopicChildren.push(...sanitizedLeaves);
      } else {
        nextTopicChildren.push({
          ...child,
          url: safeUrl,
          children: sanitizedLeaves,
        });
      }
    } else {
      nextTopicChildren.push({ ...child, text: stripControlCharsOnly(child.text) });
    }
  }

  return {
    ...topic,
    children: nextTopicChildren,
  };
}

/**
 * Walks a mindmap or mixed v2 whiteboard document iteratively (bounded to `MAX_TREE_DEPTH` and
 * `MAX_NODES_PER_BOARD`), strips unsafe links and external/SVG image URLs while preserving
 * arbitrary literal plain-text characters (e.g. `Array<string>`), and returns cleaned doc + warnings.
 */
export function sanitizeBoardDocumentLinks<T extends SanitizableBoardDoc>(
  doc: T,
  _windowLike?: DOMPurifyWindow,
): { document: T; warnings: string[] } {
  const warnings: string[] = [];
  let visitedCount = 0;

  const sanitizeMindRootIterative = (root: SanitizableMindNode): SanitizableMindNode => {
    const cloneSingleNode = (node: SanitizableMindNode): SanitizableMindNode => {
      const nextData: SanitizableMindNode['data'] = {
        ...node.data,
        topic: sanitizeTopicParagraphUrls(node.data.topic, node.id, warnings),
      };

      if (node.data.link !== undefined) {
        const safeNodeLink = validateSafeHttpUrl(node.data.link);
        if (safeNodeLink === null) {
          warnings.push(`Removed unsafe node.data.link on node "${node.id}".`);
          delete nextData.link;
        } else {
          nextData.link = safeNodeLink;
        }
      }

      if (node.data.image !== undefined) {
        const safeImgUrl = validateSafeImageUrl(node.data.image.url);
        if (safeImgUrl === null) {
          warnings.push(`Removed unsafe or remote node.data.image on node "${node.id}".`);
          delete nextData.image;
        } else {
          nextData.image = { ...node.data.image, url: safeImgUrl };
        }
      }

      return {
        ...node,
        data: nextData,
        children: [],
      };
    };

    const clonedRoot = cloneSingleNode(root);
    visitedCount += 1;
    const seen = new Set<object>([root]);
    const stack: Array<{ src: SanitizableMindNode; dst: SanitizableMindNode; depth: number }> = [
      { src: root, dst: clonedRoot, depth: 1 },
    ];

    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current.depth >= MAX_TREE_DEPTH) {
        if (current.src.children.length > 0) {
          throw new Error(`Tree nesting depth exceeds ${MAX_TREE_DEPTH} levels.`);
        }
        continue;
      }

      for (const child of current.src.children) {
        if (seen.has(child)) {
          throw new Error(`Cycle detected in mindmap tree at node "${child.id}".`);
        }
        seen.add(child);
        visitedCount += 1;
        if (visitedCount > MAX_NODES_PER_BOARD * 2) {
          throw new Error(`Board element count exceeds ${MAX_NODES_PER_BOARD} limit.`);
        }
        const clonedChild = cloneSingleNode(child);
        current.dst.children.push(clonedChild);
        if (Array.isArray(child.children) && child.children.length > 0) {
          stack.push({ src: child, dst: clonedChild, depth: current.depth + 1 });
        }
      }
    }

    return clonedRoot;
  };

  const nextElements: Array<SanitizableMindNode | SanitizableCanvasElement> = [];
  for (const el of doc.elements) {
    if (
      'data' in el &&
      el.data !== undefined &&
      el.data.topic !== undefined &&
      Array.isArray(el.children)
    ) {
      nextElements.push(sanitizeMindRootIterative(el as SanitizableMindNode));
      continue;
    }

    visitedCount += 1;
    if (visitedCount > MAX_NODES_PER_BOARD * 2) {
      throw new Error(`Board element count exceeds ${MAX_NODES_PER_BOARD} limit.`);
    }

    const canvasEl = { ...el } as SanitizableCanvasElement;
    if (canvasEl.type === 'image' && typeof canvasEl.url === 'string') {
      const safeImgUrl = validateSafeImageUrl(canvasEl.url);
      if (safeImgUrl === null) {
        warnings.push(`Removed unsafe or remote canvas image element "${canvasEl.id}".`);
        continue;
      }
      canvasEl.url = safeImgUrl;
    }

    if (canvasEl.text?.children !== undefined) {
      canvasEl.text = sanitizeTopicParagraphUrls(canvasEl.text, canvasEl.id, warnings);
    }

    if (Array.isArray(canvasEl.texts)) {
      canvasEl.texts = canvasEl.texts.map((entry) =>
        entry.text?.children !== undefined
          ? {
              ...entry,
              text: sanitizeTopicParagraphUrls(entry.text, canvasEl.id, warnings),
            }
          : entry,
      );
    }

    if (Array.isArray(canvasEl.cells)) {
      canvasEl.cells = canvasEl.cells.map((cell) =>
        cell.text?.children !== undefined
          ? {
              ...cell,
              text: sanitizeTopicParagraphUrls(cell.text, canvasEl.id, warnings),
            }
          : cell,
      );
    }

    nextElements.push(canvasEl);
  }

  const sanitizedDoc: T = {
    ...doc,
    elements: nextElements,
  };

  return {
    document: sanitizedDoc,
    warnings,
  };
}
