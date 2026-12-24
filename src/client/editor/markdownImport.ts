import { parseMarkdownToDrawnix } from '@plait-board/markdown-to-drawnix';
import type { MindLayoutType } from '@plait/layouts';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import {
  APP_SCHEMA_VERSION,
  MAX_MARKDOWN_INPUT_BYTES,
  MAX_NODE_TOPIC_CHARS,
  MAX_NODES_PER_BOARD,
  MAX_TREE_DEPTH,
} from '../../shared/limits.ts';
import {
  sanitizeBoardDocumentLinks,
  sanitizePlainTextOrHtml,
  validateSafeHttpUrl,
  type DOMPurifyWindow,
  type SanitizableBoardDoc,
} from '../../shared/sanitize.ts';
import {
  BoardDocumentSchema,
  extractMindTopicText,
  isMindCanvasElement,
  validateMindTreeInvariants,
  type BoardDocument,
  type MindElement,
  type PlaitCanvasElement,
  type SlateLinkNode,
  type SlateParagraphNode,
  type SlateTextNode,
} from '../../shared/schema.ts';

export class MarkdownImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MarkdownImportError';
  }
}

interface MdAstNode {
  type: string;
  depth?: number;
  value?: string;
  url?: string;
  alt?: string | null;
  identifier?: string;
  children?: MdAstNode[];
}

export interface MarkdownImportResult {
  rootElement: MindElement;
  document: BoardDocument;
  warnings: string[];
  nodeCount: number;
  maxDepth: number;
}

function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function newNodeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `md-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function flattenInlineText(node: MdAstNode): string {
  if (node.value !== undefined) {
    return node.value;
  }
  if (!node.children) {
    return '';
  }
  return node.children.map(flattenInlineText).join('');
}

function preSanitizeMarkdownAst(
  rawMarkdown: string,
  windowLike?: DOMPurifyWindow,
): {
  sanitizedMarkdown: string;
  hasSingleTopHeading: boolean;
  topHeadingText: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  const root = unified().use(remarkParse).parse(rawMarkdown) as unknown as MdAstNode;
  const definitions = new Map<string, string>();

  const collectDefinitions = (node: MdAstNode): void => {
    if (node.type === 'definition' && node.identifier && node.url) {
      definitions.set(node.identifier.toLowerCase(), node.url);
    }
    node.children?.forEach(collectDefinitions);
  };
  collectDefinitions(root);

  const sanitizeAstNode = (node: MdAstNode): MdAstNode[] => {
    if (node.type === 'html') {
      const cleaned = sanitizePlainTextOrHtml(node.value ?? '', windowLike);
      warnings.push(
        cleaned.warnings.length > 0
          ? cleaned.warnings.join(' ')
          : 'Stripped raw HTML block/tag from Markdown input.',
      );
      const trimmed = cleaned.text.trim();
      return trimmed.length > 0 ? [{ type: 'text', value: trimmed }] : [];
    }

    if (node.type === 'image') {
      const rawUrl = node.url ?? '';
      warnings.push(`Stripped Markdown image embed (${rawUrl || 'inline image'}).`);
      const alt = (node.alt ?? '').trim();
      return alt.length > 0 ? [{ type: 'text', value: alt }] : [];
    }

    if (node.type === 'imageReference') {
      const refUrl = definitions.get((node.identifier ?? '').toLowerCase()) ?? '';
      warnings.push(`Stripped Markdown image reference (${refUrl || node.identifier || 'image'}).`);
      const alt = (node.alt ?? '').trim();
      return alt.length > 0 ? [{ type: 'text', value: alt }] : [];
    }

    if (node.type === 'link') {
      const label = flattenInlineText(node).trim();
      const safeUrl = validateSafeHttpUrl(node.url ?? '');
      if (safeUrl === null) {
        warnings.push(`Stripped unsafe Markdown link URL "${node.url ?? ''}".`);
        return label.length > 0 ? [{ type: 'text', value: label }] : [];
      }
      return [
        {
          ...node,
          url: safeUrl,
          children: [{ type: 'text', value: label.length > 0 ? `${label} (${safeUrl})` : safeUrl }],
        },
      ];
    }

    if (node.type === 'linkReference') {
      const refUrl = definitions.get((node.identifier ?? '').toLowerCase()) ?? '';
      const label = flattenInlineText(node).trim();
      const safeUrl = validateSafeHttpUrl(refUrl);
      if (safeUrl === null) {
        warnings.push(`Stripped unsafe Markdown link reference "${refUrl || node.identifier || ''}".`);
        return label.length > 0 ? [{ type: 'text', value: label }] : [];
      }
      return [{ type: 'text', value: label.length > 0 ? `${label} (${safeUrl})` : safeUrl }];
    }

    if (node.type === 'definition') {
      return [];
    }

    if (!node.children) {
      if (node.value !== undefined) {
        const res = sanitizePlainTextOrHtml(node.value, windowLike);
        if (res.strippedHtmlCount > 0) {
          warnings.push(...res.warnings);
          return [{ ...node, value: res.text }];
        }
      }
      return [node];
    }

    const nextChildren: MdAstNode[] = [];
    for (const child of node.children) {
      nextChildren.push(...sanitizeAstNode(child));
    }
    return [{ ...node, children: nextChildren }];
  };

  const sanitizedRoot = sanitizeAstNode(root)[0] ?? { type: 'root', children: [] };

  const serializeBlocks = (blocks: MdAstNode[], listIndent = ''): string => {
    const out: string[] = [];
    for (const block of blocks) {
      if (block.type === 'heading') {
        const prefix = '#'.repeat(Math.max(1, Math.min(6, block.depth ?? 1)));
        const text = flattenInlineText(block).trim();
        if (text.length > 0) {
          out.push(`${prefix} ${text}`);
        }
      } else if (block.type === 'list') {
        for (const item of block.children ?? []) {
          if (item.type !== 'listItem') {
            continue;
          }
          const itemChildren = item.children ?? [];
          const first = itemChildren[0];
          const firstText = first && first.type !== 'list' ? flattenInlineText(first).trim() : '';
          if (firstText.length > 0) {
            out.push(`${listIndent}- ${firstText}`);
          }
          for (let i = first && first.type !== 'list' ? 1 : 0; i < itemChildren.length; i += 1) {
            const sub = itemChildren[i];
            if (sub?.type === 'list') {
              const nested = serializeBlocks([sub], `${listIndent}  `);
              if (nested.length > 0) {
                out.push(nested);
              }
            } else if (sub !== undefined) {
              const extraText = flattenInlineText(sub).trim();
              if (extraText.length > 0) {
                out.push(`${listIndent}  - ${extraText}`);
              }
            }
          }
        }
      } else if (block.type === 'code' || block.type === 'paragraph' || block.type === 'blockquote') {
        const text = flattenInlineText(block).trim();
        if (text.length > 0) {
          out.push(`${listIndent}- ${text}`);
        }
      }
    }
    return out.join('\n');
  };

  const topHeadings = (sanitizedRoot.children ?? []).filter((n) => n.type === 'heading');
  const firstHeading = topHeadings[0];
  const minDepth =
    topHeadings.length > 0
      ? Math.min(...topHeadings.map((h) => h.depth ?? 6))
      : undefined;
  const topAtFirstDepth =
    firstHeading !== undefined &&
    minDepth === firstHeading.depth &&
    topHeadings.filter((h) => h.depth === firstHeading.depth).length === 1;

  const firstHeadingText = firstHeading !== undefined ? flattenInlineText(firstHeading).trim() : '';
  const hasSingleTopHeading = topAtFirstDepth && firstHeadingText.length > 0;
  const sanitizedMarkdown = serializeBlocks(sanitizedRoot.children ?? []);

  return {
    sanitizedMarkdown,
    hasSingleTopHeading,
    topHeadingText: firstHeadingText,
    warnings: Array.from(new Set(warnings)),
  };
}

const HTTP_URL_INLINE_RE = /(https?:\/\/[^\s)]+)/g;

function buildTopicWithSafeLinks(
  rawText: string,
  windowLike?: DOMPurifyWindow,
): { topic: SlateParagraphNode; warnings: string[] } {
  const sanitized = sanitizePlainTextOrHtml(rawText, windowLike);
  const warnings = [...sanitized.warnings];
  const cleaned = sanitized.text.trim();
  const children: Array<SlateTextNode | SlateLinkNode> = [];

  if (cleaned.length === 0) {
    return {
      topic: { type: 'paragraph', children: [{ text: 'Untitled Node' }] },
      warnings,
    };
  }

  let cursor = 0;
  HTTP_URL_INLINE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTTP_URL_INLINE_RE.exec(cleaned)) !== null) {
    const start = match.index;
    const rawUrl = match[0];
    if (start > cursor) {
      children.push({ text: cleaned.slice(cursor, start) });
    }
    const safeUrl = validateSafeHttpUrl(rawUrl);
    if (safeUrl !== null) {
      children.push({
        type: 'link',
        url: safeUrl,
        children: [{ text: safeUrl }],
      });
    } else {
      children.push({ text: rawUrl });
    }
    cursor = start + rawUrl.length;
  }

  if (cursor < cleaned.length) {
    children.push({ text: cleaned.slice(cursor) });
  }

  if (children.length === 0) {
    children.push({ text: cleaned });
  }

  return {
    topic: {
      type: 'paragraph',
      children,
    },
    warnings,
  };
}

function normalizePlaitParsedMindTree(
  rawNode: unknown,
  isRootNode: boolean,
  warnings: string[],
  windowLike?: DOMPurifyWindow,
): MindElement {
  const node = rawNode as {
    layout?: MindLayoutType;
    data?: { topic?: { children?: Array<{ text?: string }> } };
    children?: unknown[];
  };
  const rawTopicChildren = node.data?.topic?.children ?? [];
  const joinedText = rawTopicChildren.map((c) => c.text ?? '').join('');
  const topicRes = buildTopicWithSafeLinks(joinedText, windowLike);
  if (topicRes.warnings.length > 0) {
    warnings.push(...topicRes.warnings);
  }

  const normalizedChildren = (node.children ?? []).map((child) =>
    normalizePlaitParsedMindTree(child, false, warnings, windowLike),
  );

  if (isRootNode) {
    return {
      id: newNodeId(),
      type: 'mindmap',
      isRoot: true,
      layout: 'standard',
      rightNodeCount: Math.ceil(normalizedChildren.length / 2),
      points: [[0, 0]],
      data: {
        topic: topicRes.topic,
      },
      children: normalizedChildren,
    };
  }

  return {
    id: newNodeId(),
    type: 'mind_child',
    data: {
      topic: topicRes.topic,
    },
    children: normalizedChildren,
  };
}

/**
 * Converts Markdown headings and nested lists into a sanitized, schema-validated single-root
 * `@plait/mind` tree while enforcing byte, node, depth, and character ceilings.
 */
export function convertMarkdownToMindmap(
  rawMarkdown: string,
  options: {
    fallbackRootTitle?: string;
    windowLike?: DOMPurifyWindow;
  } = {},
): MarkdownImportResult {
  if (typeof rawMarkdown !== 'string' || rawMarkdown.trim().length === 0) {
    throw new MarkdownImportError('Markdown input cannot be empty.');
  }

  const byteLength = getUtf8ByteLength(rawMarkdown);
  if (byteLength > MAX_MARKDOWN_INPUT_BYTES) {
    throw new MarkdownImportError(
      `Markdown input exceeds ${MAX_MARKDOWN_INPUT_BYTES} byte limit (received ${byteLength} bytes).`,
    );
  }

  const pre = preSanitizeMarkdownAst(rawMarkdown, options.windowLike);
  if (pre.sanitizedMarkdown.trim().length === 0) {
    throw new MarkdownImportError(
      'Markdown contained no importable headings or list items after sanitization.',
    );
  }

  const rootTopic = pre.hasSingleTopHeading
    ? pre.topHeadingText
    : (options.fallbackRootTitle?.trim() || 'Imported Mindmap');

  const markdownForPlait = pre.hasSingleTopHeading
    ? pre.sanitizedMarkdown
    : [
        `# ${rootTopic}`,
        pre.sanitizedMarkdown.replace(/^(#{1,5})\s+/gm, (_full, hashes: string) => `${hashes}# `),
      ].join('\n');

  const plaitMind = parseMarkdownToDrawnix(markdownForPlait);
  const combinedWarnings = [...pre.warnings];
  const normalizedRoot = normalizePlaitParsedMindTree(
    plaitMind,
    true,
    combinedWarnings,
    options.windowLike,
  );

  const rawDoc: BoardDocument = {
    schemaVersion: APP_SCHEMA_VERSION,
    elements: [normalizedRoot],
  };

  let linkSanitized: ReturnType<typeof sanitizeBoardDocumentLinks>;
  try {
    linkSanitized = sanitizeBoardDocumentLinks(
      rawDoc as unknown as SanitizableBoardDoc,
      options.windowLike,
    );
  } catch (err) {
    throw new MarkdownImportError(
      err instanceof Error ? err.message : 'Imported Markdown violates mindmap structural limits.',
    );
  }
  combinedWarnings.push(...linkSanitized.warnings);

  const parsedDoc = BoardDocumentSchema.safeParse(linkSanitized.document);
  if (!parsedDoc.success) {
    const firstIssue = parsedDoc.error.issues[0];
    throw new MarkdownImportError(
      firstIssue?.message ?? 'Imported Markdown violates mindmap structural limits.',
    );
  }

  const check = validateMindTreeInvariants(parsedDoc.data.elements);
  if (!check.ok) {
    throw new MarkdownImportError(check.message);
  }

  const rootCandidate = (parsedDoc.data.elements as readonly PlaitCanvasElement[]).find(
    isMindCanvasElement,
  );
  if (rootCandidate === undefined) {
    throw new MarkdownImportError('Imported Markdown did not produce a valid mindmap root.');
  }

  return {
    rootElement: rootCandidate,
    document: parsedDoc.data,
    warnings: Array.from(new Set(combinedWarnings)),
    nodeCount: check.metrics.nodeCount,
    maxDepth: check.metrics.maxDepth,
  };
}

export function findNodeDepth(root: MindElement, targetId: string, depth = 1): number | null {
  if (root.id === targetId) {
    return depth;
  }
  for (const child of root.children) {
    const found = findNodeDepth(child, targetId, depth + 1);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Converts a parsed Markdown root into child subtree element(s) and verifies combined board limits
 * before attaching into an existing board under `targetNodeId` (or the root node if unselected).
 */
export function prepareSubtreeInsertion(
  existingDoc: BoardDocument,
  targetNodeId: string | null,
  imported: MarkdownImportResult,
): { nodesToInsert: MindElement[]; targetDepth: number } {
  const existingMetrics = validateMindTreeInvariants(existingDoc.elements, {
    requireSingleMindRoot: existingDoc.schemaVersion === 1,
  });
  if (!existingMetrics.ok) {
    throw new MarkdownImportError(existingMetrics.message);
  }

  const existingMindRoot =
    (existingDoc.elements as readonly PlaitCanvasElement[]).find(isMindCanvasElement) ?? null;
  if (existingMindRoot === null) {
    const combinedNodes = existingMetrics.metrics.nodeCount + imported.nodeCount;
    if (combinedNodes > MAX_NODES_PER_BOARD) {
      throw new MarkdownImportError(
        `Combined board would have ${combinedNodes} elements, exceeding the ${MAX_NODES_PER_BOARD}-element limit.`,
      );
    }
    return {
      nodesToInsert: [imported.rootElement],
      targetDepth: 0,
    };
  }

  const resolvedTargetId = targetNodeId ?? existingMindRoot.id;
  const targetDepth = findNodeDepth(existingMindRoot, resolvedTargetId) ?? 1;

  const stripRootAttributes = (node: MindElement): MindElement => {
    const topicLen = extractMindTopicText(node.data.topic).length;
    if (topicLen > MAX_NODE_TOPIC_CHARS) {
      throw new MarkdownImportError(
        `Imported node topic exceeds ${MAX_NODE_TOPIC_CHARS} characters.`,
      );
    }
    return {
      id: node.id,
      type: 'mind_child',
      data: node.data,
      children: node.children.map(stripRootAttributes),
    };
  };

  const subtreeNode = stripRootAttributes(imported.rootElement);
  const combinedNodes = existingMetrics.metrics.nodeCount + imported.nodeCount;
  if (combinedNodes > MAX_NODES_PER_BOARD) {
    throw new MarkdownImportError(
      `Combined board would have ${combinedNodes} nodes, exceeding the ${MAX_NODES_PER_BOARD}-node limit.`,
    );
  }

  const combinedDepth = targetDepth + imported.maxDepth;
  if (combinedDepth > MAX_TREE_DEPTH) {
    throw new MarkdownImportError(
      `Combined tree nesting depth (${combinedDepth}) exceeds the ${MAX_TREE_DEPTH}-level limit.`,
    );
  }

  return {
    nodesToInsert: [subtreeNode],
    targetDepth,
  };
}
