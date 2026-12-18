import { z } from 'zod';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  APP_SCHEMA_VERSION,
  MAX_ASSET_DIMENSION_PX,
  MAX_FREEHAND_POINTS,
  MAX_NODE_TOPIC_CHARS,
  MAX_NODES_PER_BOARD,
  MAX_THUMBNAIL_SVG_BYTES,
  MAX_TREE_DEPTH,
  MINDMAP_TEMPLATE_IDS,
  SHA256_HEX_RE,
  type MindmapTemplateId,
} from './limits.ts';
import {
  extractLocalAssetId,
  sanitizeThumbnailSvg,
  validateSafeCssColor,
  validateSafeHttpUrl,
  validateSafeImageUrl,
} from './sanitize.ts';
import { buildTemplateBoardDocument } from './templates.ts';

// Disable Zod v4 eval JIT compilation globally so strict CSP (`script-src 'self'`) emits zero violations.
z.config({ jitless: true });

export const SafeHttpUrlSchema = z
  .string()
  .min(1)
  .max(4096)
  .transform((value, ctx) => {
    const safe = validateSafeHttpUrl(value);
    if (safe === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'URL must use http:// or https:// protocol',
      });
      return z.NEVER;
    }
    return safe;
  });

export const SafeImageUrlSchema = z
  .string()
  .min(1)
  .max(256)
  .transform((value, ctx) => {
    const safe = validateSafeImageUrl(value, { allowRasterDataUri: false });
    if (safe === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Image URL must reference a local stored asset (/api/assets/<sha256>)',
      });
      return z.NEVER;
    }
    return safe;
  });

export const SafeCssColorSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => validateSafeCssColor(value) !== null, {
    message: 'Invalid or unsafe CSS color value',
  });

export const SlateTextNodeSchema = z.strictObject({
  text: z.string().max(MAX_NODE_TOPIC_CHARS),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underlined: z.boolean().optional(),
  strike: z.boolean().optional(),
  code: z.boolean().optional(),
  color: SafeCssColorSchema.optional(),
  'font-size': z.union([z.string().max(32), z.number().finite().positive().max(256)]).optional(),
});

export type SlateTextNode = z.infer<typeof SlateTextNodeSchema>;

export const SlateLinkNodeSchema = z.strictObject({
  type: z.literal('link'),
  url: SafeHttpUrlSchema,
  children: z.array(SlateTextNodeSchema).min(1).max(256),
});

export type SlateLinkNode = z.infer<typeof SlateLinkNodeSchema>;

export const SlateParagraphNodeSchema = z.strictObject({
  type: z.literal('paragraph').optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  direction: z.enum(['horizontal', 'vertical']).optional(),
  children: z.array(z.union([SlateTextNodeSchema, SlateLinkNodeSchema])).min(1).max(256),
});

export type SlateParagraphNode = z.infer<typeof SlateParagraphNodeSchema>;

export const CommonImageItemSchema = z.strictObject({
  url: SafeImageUrlSchema,
  width: z.number().finite().positive().max(MAX_ASSET_DIMENSION_PX),
  height: z.number().finite().positive().max(MAX_ASSET_DIMENSION_PX),
});

export type CommonImageItem = z.infer<typeof CommonImageItemSchema>;

export const MindEmojiItemSchema = z.strictObject({
  name: z.string().min(1).max(32),
});

export type MindEmojiItem = z.infer<typeof MindEmojiItemSchema>;

export const MindLayoutTypeSchema = z.enum([
  'right',
  'left',
  'standard',
  'upward',
  'downward',
  'right-bottom-indented',
  'right-top-indented',
  'left-top-indented',
  'left-bottom-indented',
]);

export type MindLayoutTypeValue = z.infer<typeof MindLayoutTypeSchema>;

const PointSchema = z.tuple([z.number().finite(), z.number().finite()]);

export interface MindElement {
  id: string;
  type: 'mindmap' | 'mind' | 'mind_child';
  isRoot?: boolean;
  isCollapsed?: boolean;
  layout?: MindLayoutTypeValue;
  rightNodeCount?: number;
  manualWidth?: number;
  fill?: string;
  strokeColor?: string;
  strokeWidth?: number;
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  shape?: 'round-rectangle' | 'underline';
  branchColor?: string;
  branchWidth?: number;
  branchShape?: 'bight' | 'polyline';
  start?: number;
  end?: number;
  points?: Array<[number, number]>;
  groupId?: string;
  data: {
    topic: SlateParagraphNode;
    emojis?: MindEmojiItem[];
    link?: string;
    image?: CommonImageItem;
  };
  children: MindElement[];
}

function buildMindElementSchema(allowImage: boolean): z.ZodType<MindElement> {
  const dataSchema: z.ZodType<MindElement['data']> = (allowImage
    ? z.strictObject({
        topic: SlateParagraphNodeSchema,
        emojis: z.array(MindEmojiItemSchema).max(32).optional(),
        link: SafeHttpUrlSchema.optional(),
        image: CommonImageItemSchema.optional(),
      })
    : z.strictObject({
        topic: SlateParagraphNodeSchema,
        emojis: z.array(MindEmojiItemSchema).max(32).optional(),
        link: SafeHttpUrlSchema.optional(),
      })) as unknown as z.ZodType<MindElement['data']>;

  const schema: z.ZodType<MindElement> = z.lazy(() =>
    z.strictObject({
      id: z.string().min(1).max(128),
      type: z.enum(['mindmap', 'mind', 'mind_child']),
      isRoot: z.boolean().optional(),
      isCollapsed: z.boolean().optional(),
      layout: MindLayoutTypeSchema.optional(),
      rightNodeCount: z.number().int().min(0).optional(),
      manualWidth: z.number().finite().positive().optional(),
      fill: SafeCssColorSchema.optional(),
      strokeColor: SafeCssColorSchema.optional(),
      strokeWidth: z.number().finite().nonnegative().optional(),
      strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
      shape: z.enum(['round-rectangle', 'underline']).optional(),
      branchColor: SafeCssColorSchema.optional(),
      branchWidth: z.number().finite().positive().optional(),
      branchShape: z.enum(['bight', 'polyline']).optional(),
      start: z.number().finite().optional(),
      end: z.number().finite().optional(),
      points: z.array(PointSchema).max(4).optional(),
      groupId: z.string().min(1).max(128).optional(),
      data: dataSchema,
      children: z.array(schema),
    }),
  );
  return schema;
}

export const MindElementV1Schema: z.ZodType<MindElement> = buildMindElementSchema(false);
export const MindElementSchema: z.ZodType<MindElement> = buildMindElementSchema(true);

const DrawGeometryTextEntrySchema = z.object({
  id: z.string().min(1).max(128).optional(),
  text: SlateParagraphNodeSchema,
  position: z.number().finite().optional(),
  textHeight: z.number().finite().nonnegative().optional(),
});

export interface DrawGeometryElement {
  id: string;
  type: 'geometry';
  shape: string;
  points: Array<[number, number]>;
  angle?: number;
  opacity?: number;
  fill?: string;
  fillStyle?: string;
  strokeColor?: string;
  strokeWidth?: number;
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  autoSize?: boolean;
  textHeight?: number;
  groupId?: string;
  text?: SlateParagraphNode;
  texts?: Array<{
    id?: string;
    text: SlateParagraphNode;
    position?: number;
    textHeight?: number;
  }>;
}

export const DrawGeometryElementSchema: z.ZodType<DrawGeometryElement> = z.object({
  id: z.string().min(1).max(128),
  type: z.literal('geometry'),
  shape: z.string().min(1).max(64),
  points: z.array(PointSchema).min(2).max(16),
  angle: z.number().finite().optional(),
  opacity: z.number().finite().min(0).max(1).optional(),
  fill: SafeCssColorSchema.optional(),
  fillStyle: z.string().min(1).max(32).optional(),
  strokeColor: SafeCssColorSchema.optional(),
  strokeWidth: z.number().finite().nonnegative().max(64).optional(),
  strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
  autoSize: z.boolean().optional(),
  textHeight: z.number().finite().nonnegative().optional(),
  groupId: z.string().min(1).max(128).optional(),
  text: SlateParagraphNodeSchema.optional(),
  texts: z.array(DrawGeometryTextEntrySchema).max(32).optional(),
});

const ArrowLineHandleSchema = z.object({
  boundId: z.string().min(1).max(128).optional(),
  connection: PointSchema.optional(),
  marker: z.string().min(1).max(32),
});

export interface DrawArrowLineElement {
  id: string;
  type: 'arrow-line';
  shape: 'straight' | 'curve' | 'elbow';
  points: Array<[number, number]>;
  source: {
    boundId?: string;
    connection?: [number, number];
    marker: string;
  };
  target: {
    boundId?: string;
    connection?: [number, number];
    marker: string;
  };
  texts?: Array<{
    id?: string;
    text: SlateParagraphNode;
    position?: number;
  }>;
  strokeColor?: string;
  strokeWidth?: number;
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  opacity?: number;
  groupId?: string;
}

export const DrawArrowLineElementSchema: z.ZodType<DrawArrowLineElement> = z.object({
  id: z.string().min(1).max(128),
  type: z.literal('arrow-line'),
  shape: z.enum(['straight', 'curve', 'elbow']),
  points: z.array(PointSchema).min(2).max(256),
  source: ArrowLineHandleSchema,
  target: ArrowLineHandleSchema,
  texts: z.array(DrawGeometryTextEntrySchema).max(16).optional(),
  strokeColor: SafeCssColorSchema.optional(),
  strokeWidth: z.number().finite().nonnegative().max(64).optional(),
  strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
  opacity: z.number().finite().min(0).max(1).optional(),
  groupId: z.string().min(1).max(128).optional(),
});

export interface DrawVectorLineElement {
  id: string;
  type: 'vector-line';
  shape: 'straight' | 'curve';
  points: Array<[number, number]>;
  strokeColor?: string;
  strokeWidth?: number;
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  fill?: string;
  opacity?: number;
  groupId?: string;
}

export const DrawVectorLineElementSchema: z.ZodType<DrawVectorLineElement> = z.object({
  id: z.string().min(1).max(128),
  type: z.literal('vector-line'),
  shape: z.enum(['straight', 'curve']),
  points: z.array(PointSchema).min(2).max(2048),
  strokeColor: SafeCssColorSchema.optional(),
  strokeWidth: z.number().finite().nonnegative().max(64).optional(),
  strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
  fill: SafeCssColorSchema.optional(),
  opacity: z.number().finite().min(0).max(1).optional(),
  groupId: z.string().min(1).max(128).optional(),
});

export interface DrawImageElement {
  id: string;
  type: 'image';
  points: [[number, number], [number, number]];
  url: string;
  angle?: number;
  groupId?: string;
}

export const DrawImageElementSchema: z.ZodType<DrawImageElement> = z.object({
  id: z.string().min(1).max(128),
  type: z.literal('image'),
  points: z.tuple([PointSchema, PointSchema]),
  url: SafeImageUrlSchema,
  angle: z.number().finite().optional(),
  groupId: z.string().min(1).max(128).optional(),
});

export interface DrawTableElement {
  id: string;
  type: 'table' | 'swimlane';
  points: Array<[number, number]>;
  rows: Array<{ id: string; height?: number }>;
  columns: Array<{ id: string; width?: number }>;
  cells: Array<{
    id: string;
    rowId: string;
    columnId: string;
    colspan?: number;
    rowspan?: number;
    text?: SlateParagraphNode;
    fill?: string;
  }>;
  shape?: string;
  header?: boolean;
  groupId?: string;
}

export const DrawTableElementSchema: z.ZodType<DrawTableElement> = z.object({
  id: z.string().min(1).max(128),
  type: z.enum(['table', 'swimlane']),
  points: z.array(PointSchema).min(2).max(8),
  rows: z.array(z.object({ id: z.string().min(1).max(128), height: z.number().finite().positive().optional() })).max(200),
  columns: z.array(z.object({ id: z.string().min(1).max(128), width: z.number().finite().positive().optional() })).max(200),
  cells: z.array(
    z.object({
      id: z.string().min(1).max(128),
      rowId: z.string().min(1).max(128),
      columnId: z.string().min(1).max(128),
      colspan: z.number().int().positive().optional(),
      rowspan: z.number().int().positive().optional(),
      text: SlateParagraphNodeSchema.optional(),
      fill: SafeCssColorSchema.optional(),
    }),
  ).max(4000),
  shape: z.string().min(1).max(64).optional(),
  header: z.boolean().optional(),
  groupId: z.string().min(1).max(128).optional(),
});

export interface FreehandElement {
  id: string;
  type: 'freehand';
  points: Array<[number, number]>;
  strokeColor?: string;
  strokeWidth?: number;
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  opacity?: number;
  groupId?: string;
}

export const FreehandElementSchema: z.ZodType<FreehandElement> = z.strictObject({
  id: z.string().min(1).max(128),
  type: z.literal('freehand'),
  points: z.array(PointSchema).min(2).max(MAX_FREEHAND_POINTS),
  strokeColor: SafeCssColorSchema.optional(),
  strokeWidth: z.number().finite().positive().max(48).optional(),
  strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
  opacity: z.number().finite().min(0.05).max(1).optional(),
  groupId: z.string().min(1).max(128).optional(),
});

export interface GroupElement {
  id: string;
  type: 'group';
  groupId?: string;
}

export const GroupElementSchema: z.ZodType<GroupElement> = z.object({
  id: z.string().min(1).max(128),
  type: z.literal('group'),
  groupId: z.string().min(1).max(128).optional(),
});

export type PlaitCanvasElement =
  | MindElement
  | DrawGeometryElement
  | DrawArrowLineElement
  | DrawVectorLineElement
  | DrawImageElement
  | DrawTableElement
  | FreehandElement
  | GroupElement;

export const PlaitCanvasElementSchema: z.ZodType<PlaitCanvasElement> = z.union([
  MindElementSchema,
  DrawGeometryElementSchema,
  DrawArrowLineElementSchema,
  DrawVectorLineElementSchema,
  DrawImageElementSchema,
  DrawTableElementSchema,
  FreehandElementSchema,
  GroupElementSchema,
]);

export function isMindCanvasElement(el: PlaitCanvasElement): el is MindElement {
  return el.type === 'mindmap' || el.type === 'mind' || el.type === 'mind_child';
}

export function extractMindTopicText(topic: SlateParagraphNode): string {
  let out = '';
  for (const child of topic.children) {
    if ('url' in child) {
      for (const leaf of child.children) {
        out += leaf.text;
      }
    } else {
      out += child.text;
    }
  }
  return out;
}

export interface TreeMetrics {
  nodeCount: number;
  maxDepth: number;
  maxTopicChars: number;
}

export class DocumentBoundsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentBoundsError';
  }
}

/**
 * Iterative structural pre-check guarding recursive schemas (`z.lazy`) against call-stack
 * exhaustion (`RangeError`) on pathologically nested `children` trees.
 */
export function assertRawDocumentWithinBounds(raw: unknown): void {
  if (raw === null || typeof raw !== 'object') {
    return;
  }
  const elements = (raw as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) {
    return;
  }
  let visited = 0;
  const seen = new Set<object>();
  const stack: Array<{ node: unknown; depth: number }> = [];
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    stack.push({ node: elements[i], depth: 1 });
  }
  while (stack.length > 0) {
    const current = stack.pop()!;
    const val = current.node;
    if (val === null || typeof val !== 'object') {
      continue;
    }
    if (seen.has(val)) {
      throw new DocumentBoundsError('Cycle detected in board element tree.');
    }
    seen.add(val);
    visited += 1;
    if (visited > MAX_NODES_PER_BOARD * 2) {
      throw new DocumentBoundsError(`Board element count exceeds ${MAX_NODES_PER_BOARD} limit.`);
    }
    if (current.depth > MAX_TREE_DEPTH) {
      throw new DocumentBoundsError(`Tree nesting depth exceeds ${MAX_TREE_DEPTH} levels.`);
    }
    const children = (val as { children?: unknown }).children;
    if (Array.isArray(children)) {
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ node: children[i], depth: current.depth + 1 });
      }
    }
  }
}

/**
 * Validates acyclic tree/board invariants, unique IDs across all canvas elements,
 * total node/element count, nesting depth, and topic length bounds without stack blowups.
 */
export function validateMindTreeInvariants(
  elements: readonly PlaitCanvasElement[],
  options: { requireSingleMindRoot?: boolean } = {},
): { ok: true; metrics: TreeMetrics } | { ok: false; message: string } {
  if (options.requireSingleMindRoot === true) {
    if (elements.length !== 1) {
      return { ok: false, message: 'Board must contain exactly one root mindmap element.' };
    }
    const only = elements[0];
    if (only === undefined || !isMindCanvasElement(only) || only.isRoot !== true || only.type === 'mind_child') {
      return {
        ok: false,
        message: 'Root mindmap element must have isRoot: true and type "mindmap" or "mind".',
      };
    }
  }

  const seenIds = new Set<string>();
  const seenObjects = new Set<object>();
  let nodeCount = 0;
  let maxDepth = 0;
  let maxTopicChars = 0;

  const inspectTopic = (nodeId: string, topic: SlateParagraphNode | undefined): string | null => {
    if (topic === undefined) {
      return null;
    }
    const len = extractMindTopicText(topic).length;
    if (len > maxTopicChars) {
      maxTopicChars = len;
    }
    if (len > MAX_NODE_TOPIC_CHARS) {
      return `Node "${nodeId}" topic exceeds ${MAX_NODE_TOPIC_CHARS} characters.`;
    }
    return null;
  };

  let mindRootCount = 0;

  for (const top of elements) {
    if (isMindCanvasElement(top)) {
      mindRootCount += 1;
      if (mindRootCount > 1) {
        return {
          ok: false,
          message: 'Board can contain at most one root mindmap tree.',
        };
      }
      if (top.isRoot !== true || (top.type !== 'mindmap' && top.type !== 'mind')) {
        return {
          ok: false,
          message: 'Root mindmap element must have isRoot: true and type "mindmap" or "mind".',
        };
      }

      const stack: Array<{ node: MindElement; depth: number }> = [{ node: top, depth: 1 }];
      while (stack.length > 0) {
        const frame = stack.pop();
        if (frame === undefined) continue;
        const { node, depth } = frame;

        if (seenObjects.has(node)) {
          return { ok: false, message: `Cycle detected at node "${node.id}".` };
        }
        seenObjects.add(node);

        if (seenIds.has(node.id)) {
          return { ok: false, message: `Duplicate node ID "${node.id}" detected.` };
        }
        seenIds.add(node.id);

        if (depth > 1 && node.isRoot === true) {
          return {
            ok: false,
            message: `Non-root child node "${node.id}" cannot set isRoot: true.`,
          };
        }

        nodeCount += 1;
        if (nodeCount > MAX_NODES_PER_BOARD) {
          return {
            ok: false,
            message: `Board exceeds maximum limit of ${MAX_NODES_PER_BOARD} elements.`,
          };
        }

        if (depth > maxDepth) maxDepth = depth;
        if (depth > MAX_TREE_DEPTH) {
          return {
            ok: false,
            message: `Board exceeds maximum nesting depth of ${MAX_TREE_DEPTH}.`,
          };
        }

        const err = inspectTopic(node.id, node.data.topic);
        if (err !== null) {
          return { ok: false, message: err };
        }

        for (let i = node.children.length - 1; i >= 0; i -= 1) {
          const child = node.children[i];
          if (child !== undefined) {
            stack.push({ node: child, depth: depth + 1 });
          }
        }
      }
    } else {
      if (seenObjects.has(top)) {
        return { ok: false, message: `Duplicate element reference "${top.id}".` };
      }
      seenObjects.add(top);

      if (seenIds.has(top.id)) {
        return { ok: false, message: `Duplicate element ID "${top.id}" detected.` };
      }
      seenIds.add(top.id);

      nodeCount += 1;
      if (nodeCount > MAX_NODES_PER_BOARD) {
        return {
          ok: false,
          message: `Board exceeds maximum limit of ${MAX_NODES_PER_BOARD} elements.`,
        };
      }
      if (maxDepth < 1) {
        maxDepth = 1;
      }

      if (top.type === 'geometry') {
        const err = inspectTopic(top.id, top.text);
        if (err !== null) return { ok: false, message: err };
        for (const t of top.texts ?? []) {
          const tErr = inspectTopic(top.id, t.text);
          if (tErr !== null) return { ok: false, message: tErr };
        }
      } else if (top.type === 'arrow-line') {
        for (const t of top.texts ?? []) {
          const tErr = inspectTopic(top.id, t.text);
          if (tErr !== null) return { ok: false, message: tErr };
        }
      } else if (top.type === 'table' || top.type === 'swimlane') {
        for (const cell of top.cells) {
          const cErr = inspectTopic(top.id, cell.text);
          if (cErr !== null) return { ok: false, message: cErr };
        }
      }
    }
  }

  return {
    ok: true,
    metrics: { nodeCount, maxDepth, maxTopicChars },
  };
}

export const BoardDocumentV1Schema = z
  .strictObject({
    schemaVersion: z.literal(1),
    elements: z.array(MindElementV1Schema).length(1),
  })
  .superRefine((doc, ctx) => {
    const check = validateMindTreeInvariants(doc.elements, { requireSingleMindRoot: true });
    if (!check.ok) {
      ctx.addIssue({
        code: 'custom',
        message: check.message,
        path: ['elements'],
      });
    }
  });

export const BoardDocumentV2Schema = z
  .strictObject({
    schemaVersion: z.literal(2),
    elements: z.array(PlaitCanvasElementSchema).max(MAX_NODES_PER_BOARD),
  })
  .superRefine((doc, ctx) => {
    const check = validateMindTreeInvariants(doc.elements, { requireSingleMindRoot: false });
    if (!check.ok) {
      ctx.addIssue({
        code: 'custom',
        message: check.message,
        path: ['elements'],
      });
    }
  });

export const BoardDocumentSchema = z.discriminatedUnion('schemaVersion', [
  BoardDocumentV1Schema,
  BoardDocumentV2Schema,
]);

export type BoardDocumentV1 = z.infer<typeof BoardDocumentV1Schema>;
export type BoardDocumentV2 = z.infer<typeof BoardDocumentV2Schema>;
export type BoardDocument = z.infer<typeof BoardDocumentSchema>;

/** Extracts all locally referenced asset SHA-256 IDs from a board document cleanly. */
export function collectDocumentAssetIds(doc: BoardDocument): string[] {
  const found = new Set<string>();

  const walkMind = (node: MindElement): void => {
    const id = extractLocalAssetId(node.data.image?.url);
    if (id !== null) {
      found.add(id);
    }
    for (const child of node.children) {
      walkMind(child);
    }
  };

  for (const el of doc.elements) {
    if (isMindCanvasElement(el)) {
      walkMind(el);
    } else if (el.type === 'image') {
      const id = extractLocalAssetId(el.url);
      if (id !== null) {
        found.add(id);
      }
    }
  }

  return Array.from(found).sort();
}

/** Extracts clean plain-text content from all mindmap nodes, shapes, connectors, and tables for SQLite FTS5 indexing. */
export function extractDocumentSearchText(doc: BoardDocument): string {
  const chunks: string[] = [];

  const pushTopic = (topic: SlateParagraphNode | undefined): void => {
    if (topic === undefined) return;
    const text = extractMindTopicText(topic).trim();
    if (text.length > 0) {
      chunks.push(text);
    }
  };

  const walkMind = (node: MindElement): void => {
    pushTopic(node.data.topic);
    if (node.data.link) {
      chunks.push(node.data.link);
    }
    for (const child of node.children) {
      walkMind(child);
    }
  };

  for (const el of doc.elements) {
    if (isMindCanvasElement(el)) {
      walkMind(el);
    } else if (el.type === 'geometry') {
      pushTopic(el.text);
      for (const entry of el.texts ?? []) {
        pushTopic(entry.text);
      }
    } else if (el.type === 'arrow-line') {
      for (const entry of el.texts ?? []) {
        pushTopic(entry.text);
      }
    } else if (el.type === 'table' || el.type === 'swimlane') {
      for (const cell of el.cells) {
        pushTopic(cell.text);
      }
    }
  }

  return chunks.join('\n');
}

export const FolderSchema = z.strictObject({
  id: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(80),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type FolderRecord = z.infer<typeof FolderSchema>;

export const BoardTagSchema = z.string().trim().min(1).max(40);
export const BoardTagsArraySchema = z.array(BoardTagSchema).max(20);

export const SafeThumbnailSvgSchema = z
  .string()
  .max(MAX_THUMBNAIL_SVG_BYTES)
  .transform((value, ctx) => {
    const clean = sanitizeThumbnailSvg(value);
    if (clean === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid or unsafe thumbnail SVG payload.',
      });
      return z.NEVER;
    }
    return clean;
  });

export const BoardMetadataSchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(200),
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  version: z.number().int().min(1),
  folderId: z.string().min(1).max(128).nullable().default(null),
  tags: BoardTagsArraySchema.default([]),
  thumbnailSvg: SafeThumbnailSvgSchema.nullable().default(null),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type BoardMetadata = z.infer<typeof BoardMetadataSchema>;

export const BoardRecordSchema = BoardMetadataSchema.extend({
  document: BoardDocumentSchema,
});

export type BoardRecord = z.infer<typeof BoardRecordSchema>;

export const SearchResultItemSchema = z.strictObject({
  boardId: z.string().min(1).max(128),
  title: z.string().min(1).max(200),
  folderId: z.string().min(1).max(128).nullable(),
  tags: BoardTagsArraySchema,
  snippet: z.string(),
  updatedAt: z.number().int().nonnegative(),
});

export type SearchResultItem = z.infer<typeof SearchResultItemSchema>;

export const ThemePreferenceSchema = z.enum(['light', 'dark', 'system']);

export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

export const BackupBoardEntrySchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(200),
  folderId: z.string().min(1).max(128).nullable().optional(),
  folderName: z.string().trim().min(1).max(80).optional(),
  tags: BoardTagsArraySchema.optional(),
  thumbnailSvg: SafeThumbnailSvgSchema.nullable().optional(),
  document: BoardDocumentSchema,
});

export type BackupBoardEntry = z.infer<typeof BackupBoardEntrySchema>;

export const BackupAssetEntrySchema = z.strictObject({
  id: z.string().regex(SHA256_HEX_RE),
  mimeType: z.enum(ALLOWED_IMAGE_MIME_TYPES),
  dataBase64: z
    .string()
    .trim()
    .min(1)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})$/, {
      message: 'Asset payload must be valid base64.',
    }),
});

export type BackupAssetEntry = z.infer<typeof BackupAssetEntrySchema>;

export const BackupEnvelopeSchema = z.strictObject({
  format: z.literal('local-mindmap-backup'),
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  scope: z.enum(['single', 'workspace']),
  exportedAt: z.number().int().nonnegative().optional(),
  boards: z.array(BackupBoardEntrySchema).min(1).max(1000),
  assets: z.array(BackupAssetEntrySchema).max(2000).optional(),
});

export type BackupEnvelope = z.infer<typeof BackupEnvelopeSchema>;

export const MindmapTemplateIdSchema = z.enum(MINDMAP_TEMPLATE_IDS);

export const CreateBoardRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  folderId: z.string().min(1).max(128).nullable().optional(),
  tags: BoardTagsArraySchema.optional(),
  templateId: MindmapTemplateIdSchema.optional(),
  document: BoardDocumentSchema.optional(),
});

export type CreateBoardRequest = z.infer<typeof CreateBoardRequestSchema>;

export const UpdateBoardRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  thumbnailSvg: SafeThumbnailSvgSchema.nullable().optional(),
  document: BoardDocumentSchema,
});

export type UpdateBoardRequest = z.infer<typeof UpdateBoardRequestSchema>;

export const RenameBoardRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200),
});

export type RenameBoardRequest = z.infer<typeof RenameBoardRequestSchema>;

export const UpdateBoardMetaRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  folderId: z.string().min(1).max(128).nullable().optional(),
  tags: BoardTagsArraySchema.optional(),
});

export type UpdateBoardMetaRequest = z.infer<typeof UpdateBoardMetaRequestSchema>;

export const CreateFolderRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
});

export const RenameFolderRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
});

export const UpdateThemeRequestSchema = z.strictObject({
  theme: ThemePreferenceSchema,
});

export type UpdateThemeRequest = z.infer<typeof UpdateThemeRequestSchema>;

export const AssetUploadResponseSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{64}$/),
  mimeType: z.enum(ALLOWED_IMAGE_MIME_TYPES),
  byteSize: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  url: SafeImageUrlSchema,
});

export type AssetUploadResponse = z.infer<typeof AssetUploadResponseSchema>;

export const ImportedBoardSummarySchema = z.strictObject({
  sourceId: z.string().min(1),
  assignedId: z.string().min(1),
  title: z.string().min(1),
  clonedFromCollision: z.boolean(),
});

export const ImportBackupResponseSchema = z.strictObject({
  imported: z.array(ImportedBoardSummarySchema),
  warnings: z.array(z.string()),
});

export type ImportBackupResponse = z.infer<typeof ImportBackupResponseSchema>;

export const HealthResponseSchema = z.strictObject({
  ok: z.literal(true),
  nodeVersion: z.string(),
  sqliteClass: z.enum(['Database', 'DatabaseSync']),
  schemaVersion: z.number().int(),
  userVersion: z.number().int(),
  pragmas: z.strictObject({
    journalMode: z.string(),
    synchronous: z.number().int(),
    busyTimeout: z.number().int(),
    foreignKeys: z.number().int(),
  }),
  dbBytes: z.number().int().nonnegative(),
  walBytes: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative().optional(),
  folderCount: z.number().int().nonnegative().optional(),
  listenAddress: z.string(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ErrorResponseSchema = z.strictObject({
  error: z.string(),
  code: z.string(),
  requestId: z.string().optional(),
  currentVersion: z.number().int().optional(),
  updatedAt: z.number().int().optional(),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/** Builds a clean single-root starter mindmap document conforming to `@plait/mind`. */
export function createStarterBoardDocument(rootTitle?: string): BoardDocumentV2;
export function createStarterBoardDocument(
  rootTitle: string | undefined,
  schemaVersion: 1,
  templateId?: MindmapTemplateId,
): BoardDocumentV1;
export function createStarterBoardDocument(
  rootTitle: string | undefined,
  schemaVersion: 2,
  templateId?: MindmapTemplateId,
): BoardDocumentV2;
export function createStarterBoardDocument(
  rootTitle = 'Central Topic',
  schemaVersion: 1 | 2 = APP_SCHEMA_VERSION,
  templateId: MindmapTemplateId = 'classic',
): BoardDocument {
  return buildTemplateBoardDocument(templateId, rootTitle, schemaVersion);
}
