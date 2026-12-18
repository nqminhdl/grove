import { z } from 'zod';
import {
  APP_SCHEMA_VERSION,
  MAX_NODE_TOPIC_CHARS,
  MAX_NODES_PER_BOARD,
  MAX_TREE_DEPTH,
} from './limits.ts';
import { validateSafeCssColor, validateSafeHttpUrl } from './sanitize.ts';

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
  'font-size': z.string().max(32).optional(),
});

export type SlateTextNode = z.infer<typeof SlateTextNodeSchema>;

export const SlateLinkNodeSchema = z.strictObject({
  type: z.literal('link'),
  url: SafeHttpUrlSchema,
  children: z.array(SlateTextNodeSchema).min(1),
});

export type SlateLinkNode = z.infer<typeof SlateLinkNodeSchema>;

export const SlateParagraphNodeSchema = z.strictObject({
  type: z.literal('paragraph').optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  children: z.array(z.union([SlateTextNodeSchema, SlateLinkNodeSchema])).min(1),
});

export type SlateParagraphNode = z.infer<typeof SlateParagraphNodeSchema>;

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
  data: {
    topic: SlateParagraphNode;
    emojis?: MindEmojiItem[];
    link?: string;
  };
  children: MindElement[];
}

export const MindElementSchema: z.ZodType<MindElement> = z.lazy(() =>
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
    data: z.strictObject({
      topic: SlateParagraphNodeSchema,
      emojis: z.array(MindEmojiItemSchema).max(32).optional(),
      link: SafeHttpUrlSchema.optional(),
    }),
    children: z.array(MindElementSchema),
  }),
);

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

/**
 * Validates acyclic single-root tree invariants, node count, nesting depth, unique IDs,
 * and topic length bounds without blowing the JS call stack on deeply nested inputs.
 */
export function validateMindTreeInvariants(
  elements: readonly MindElement[],
): { ok: true; metrics: TreeMetrics } | { ok: false; message: string } {
  if (elements.length !== 1) {
    return { ok: false, message: 'Board must contain exactly one root mindmap element.' };
  }

  const root = elements[0];
  if (root === undefined) {
    return { ok: false, message: 'Board must contain one root mindmap element.' };
  }
  if (root.isRoot !== true || (root.type !== 'mindmap' && root.type !== 'mind')) {
    return {
      ok: false,
      message: 'Root mindmap element must have isRoot: true and type "mindmap" or "mind".',
    };
  }

  const seenIds = new Set<string>();
  const seenObjects = new Set<MindElement>();
  const stack: Array<{ node: MindElement; depth: number }> = [{ node: root, depth: 1 }];
  let nodeCount = 0;
  let maxDepth = 0;
  let maxTopicChars = 0;

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) {
      continue;
    }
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
      return { ok: false, message: `Non-root child node "${node.id}" cannot set isRoot: true.` };
    }

    nodeCount += 1;
    if (nodeCount > MAX_NODES_PER_BOARD) {
      return {
        ok: false,
        message: `Board exceeds maximum limit of ${MAX_NODES_PER_BOARD} nodes.`,
      };
    }

    if (depth > maxDepth) {
      maxDepth = depth;
    }
    if (depth > MAX_TREE_DEPTH) {
      return {
        ok: false,
        message: `Board exceeds maximum nesting depth of ${MAX_TREE_DEPTH}.`,
      };
    }

    const topicTextLength = extractMindTopicText(node.data.topic).length;
    if (topicTextLength > maxTopicChars) {
      maxTopicChars = topicTextLength;
    }
    if (topicTextLength > MAX_NODE_TOPIC_CHARS) {
      return {
        ok: false,
        message: `Node "${node.id}" topic exceeds ${MAX_NODE_TOPIC_CHARS} characters.`,
      };
    }

    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i];
      if (child !== undefined) {
        stack.push({ node: child, depth: depth + 1 });
      }
    }
  }

  return {
    ok: true,
    metrics: { nodeCount, maxDepth, maxTopicChars },
  };
}

export const BoardDocumentSchema = z
  .strictObject({
    schemaVersion: z.literal(APP_SCHEMA_VERSION),
    elements: z.array(MindElementSchema).length(1),
  })
  .superRefine((doc, ctx) => {
    const check = validateMindTreeInvariants(doc.elements);
    if (!check.ok) {
      ctx.addIssue({
        code: 'custom',
        message: check.message,
        path: ['elements'],
      });
    }
  });

export type BoardDocument = z.infer<typeof BoardDocumentSchema>;

export const BoardMetadataSchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(200),
  schemaVersion: z.literal(APP_SCHEMA_VERSION),
  version: z.number().int().min(1),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type BoardMetadata = z.infer<typeof BoardMetadataSchema>;

export const BoardRecordSchema = BoardMetadataSchema.extend({
  document: BoardDocumentSchema,
});

export type BoardRecord = z.infer<typeof BoardRecordSchema>;

export const ThemePreferenceSchema = z.enum(['light', 'dark', 'system']);

export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

export const BackupBoardEntrySchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(200),
  document: BoardDocumentSchema,
});

export type BackupBoardEntry = z.infer<typeof BackupBoardEntrySchema>;

export const BackupEnvelopeSchema = z.strictObject({
  format: z.literal('local-mindmap-backup'),
  schemaVersion: z.literal(APP_SCHEMA_VERSION),
  scope: z.enum(['single', 'workspace']),
  exportedAt: z.number().int().nonnegative().optional(),
  boards: z.array(BackupBoardEntrySchema).min(1).max(1000),
});

export type BackupEnvelope = z.infer<typeof BackupEnvelopeSchema>;

export const CreateBoardRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  document: BoardDocumentSchema.optional(),
});

export type CreateBoardRequest = z.infer<typeof CreateBoardRequestSchema>;

export const UpdateBoardRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  document: BoardDocumentSchema,
});

export type UpdateBoardRequest = z.infer<typeof UpdateBoardRequestSchema>;

export const RenameBoardRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200),
});

export type RenameBoardRequest = z.infer<typeof RenameBoardRequestSchema>;

export const UpdateThemeRequestSchema = z.strictObject({
  theme: ThemePreferenceSchema,
});

export type UpdateThemeRequest = z.infer<typeof UpdateThemeRequestSchema>;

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
export function createStarterBoardDocument(rootTitle = 'Central Topic'): BoardDocument {
  const safeTitle = rootTitle.trim() || 'Central Topic';
  return {
    schemaVersion: APP_SCHEMA_VERSION,
    elements: [
      {
        id: 'root-node-1',
        type: 'mindmap',
        isRoot: true,
        layout: 'standard',
        rightNodeCount: 2,
        points: [[0, 0]],
        data: {
          topic: {
            type: 'paragraph',
            children: [{ text: safeTitle }],
          },
        },
        children: [
          {
            id: 'branch-node-1',
            type: 'mind_child',
            data: {
              topic: {
                type: 'paragraph',
                children: [{ text: 'Main Idea 1' }],
              },
            },
            children: [],
          },
          {
            id: 'branch-node-2',
            type: 'mind_child',
            data: {
              topic: {
                type: 'paragraph',
                children: [{ text: 'Main Idea 2' }],
              },
            },
            children: [],
          },
        ],
      },
    ],
  };
}
