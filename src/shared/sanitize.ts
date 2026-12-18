import createDOMPurify from 'dompurify';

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

/**
 * Validates lightweight cached thumbnail `<svg>` strings so they cannot embed scripts,
 * event handlers, `<foreignObject>`, `<image href="https://...">`, or external `url(...)`.
 */
export function sanitizeThumbnailSvg(rawSvg: string | null | undefined): string | null {
  if (typeof rawSvg !== 'string') {
    return null;
  }
  const trimmed = rawSvg.trim();
  if (trimmed.length === 0 || trimmed.length > 128 * 1024) {
    return null;
  }
  if (!trimmed.startsWith('<svg') || !trimmed.endsWith('</svg>')) {
    return null;
  }
  const withoutSafeXmlns = trimmed.replace(/\s+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '');
  if (
    /<(script|foreignObject|iframe|object|embed|style|image|use|a)\b/i.test(trimmed) ||
    /\bon[a-z]+\s*=/i.test(trimmed) ||
    /(?:javascript|vbscript|data):/i.test(trimmed) ||
    /\burl\s*\(/i.test(trimmed) ||
    /https?:\/\//i.test(withoutSafeXmlns)
  ) {
    return null;
  }
  return trimmed;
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

function sanitizeTopicParagraph(
  topic: SanitizableTopic,
  contextId: string,
  warnings: string[],
  windowLike?: DOMPurifyWindow,
): SanitizableTopic {
  const nextTopicChildren: Array<SanitizableTextLeaf | SanitizableLinkNode> = [];

  for (const child of topic.children) {
    if (isLinkTopicChild(child)) {
      const safeUrl = validateSafeHttpUrl(child.url);
      const sanitizedLeaves = child.children.map((leaf) => {
        const res = sanitizePlainTextOrHtml(leaf.text, windowLike);
        if (res.warnings.length > 0) {
          warnings.push(...res.warnings);
        }
        return { ...leaf, text: res.text };
      });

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
      const res = sanitizePlainTextOrHtml(child.text, windowLike);
      if (res.warnings.length > 0) {
        warnings.push(...res.warnings);
      }
      nextTopicChildren.push({ ...child, text: res.text });
    }
  }

  return {
    ...topic,
    children: nextTopicChildren,
  };
}

/**
 * Walks a mindmap or mixed v2 whiteboard document, strips unsafe links and external/SVG image URLs,
 * and returns the cleaned document + warnings.
 */
export function sanitizeBoardDocumentLinks<T extends SanitizableBoardDoc>(
  doc: T,
  windowLike?: DOMPurifyWindow,
): { document: T; warnings: string[] } {
  const warnings: string[] = [];

  const sanitizeMindNode = (node: SanitizableMindNode): SanitizableMindNode => {
    const nextData: SanitizableMindNode['data'] = {
      ...node.data,
      topic: sanitizeTopicParagraph(node.data.topic, node.id, warnings, windowLike),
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
      children: node.children.map(sanitizeMindNode),
    };
  };

  const nextElements: Array<SanitizableMindNode | SanitizableCanvasElement> = [];
  for (const el of doc.elements) {
    if (
      'data' in el &&
      el.data !== undefined &&
      el.data.topic !== undefined &&
      Array.isArray(el.children)
    ) {
      nextElements.push(sanitizeMindNode(el as SanitizableMindNode));
      continue;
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
      canvasEl.text = sanitizeTopicParagraph(canvasEl.text, canvasEl.id, warnings, windowLike);
    }

    if (Array.isArray(canvasEl.texts)) {
      canvasEl.texts = canvasEl.texts.map((entry) =>
        entry.text?.children !== undefined
          ? {
              ...entry,
              text: sanitizeTopicParagraph(entry.text, canvasEl.id, warnings, windowLike),
            }
          : entry,
      );
    }

    if (Array.isArray(canvasEl.cells)) {
      canvasEl.cells = canvasEl.cells.map((cell) =>
        cell.text?.children !== undefined
          ? {
              ...cell,
              text: sanitizeTopicParagraph(cell.text, canvasEl.id, warnings, windowLike),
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
