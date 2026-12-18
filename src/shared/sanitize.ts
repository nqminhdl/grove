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
 * Validates CSS color strings stored on nodes/branches, blocking CSS `url()` or expression injections.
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

export interface SanitizableMindNode {
  id: string;
  data: {
    topic: SanitizableTopic;
    link?: string;
    emojis?: Array<{ name: string }>;
  };
  children: SanitizableMindNode[];
  [key: string]: unknown;
}

export interface SanitizableBoardDoc {
  schemaVersion: number;
  elements: SanitizableMindNode[];
}

/**
 * Walks a mindmap document tree, strips unsafe `data.link` and inline Slate `link` URLs
 * (replacing unsafe inline links with plain text leaves), and returns accumulated warnings.
 */
export function sanitizeBoardDocumentLinks<T extends SanitizableBoardDoc>(
  doc: T,
  windowLike?: DOMPurifyWindow,
): { document: T; warnings: string[] } {
  const warnings: string[] = [];

  const sanitizeNode = (node: SanitizableMindNode): SanitizableMindNode => {
    const nextTopicChildren: Array<SanitizableTextLeaf | SanitizableLinkNode> = [];

    for (const child of node.data.topic.children) {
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
          warnings.push(`Removed unsafe link URL on node "${node.id}".`);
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

    const nextData: SanitizableMindNode['data'] = {
      ...node.data,
      topic: {
        ...node.data.topic,
        children: nextTopicChildren,
      },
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

    return {
      ...node,
      data: nextData,
      children: node.children.map(sanitizeNode),
    };
  };

  const sanitizedDoc: T = {
    ...doc,
    elements: doc.elements.map(sanitizeNode),
  };

  return {
    document: sanitizedDoc,
    warnings,
  };
}
