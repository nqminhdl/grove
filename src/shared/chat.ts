import { z } from 'zod';
import {
  MAX_CHAT_CONTEXT_CHARS,
  MAX_CHAT_CONTEXT_DEPTH,
  MAX_CHAT_MESSAGE_BYTES,
} from './limits.ts';
import {
  extractMindTopicText,
  isMindCanvasElement,
  type BoardDocument,
  type MindElement,
} from './schema.ts';

z.config({ jitless: true });

export const ChatRoleSchema = z.enum(['user', 'assistant']);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

export const ChatShipFormatSchema = z.enum(['markdown', 'mermaid']);
export type ChatShipFormat = z.infer<typeof ChatShipFormatSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  role: ChatRoleSchema,
  content: z.string(),
  createdAt: z.number().int().nonnegative(),
  seq: z.number().int().positive(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatHealthResponseSchema = z.object({
  reachable: z.boolean(),
  baseUrl: z.string(),
  models: z.array(z.string()),
  error: z.string().optional(),
});
export type ChatHealthResponse = z.infer<typeof ChatHealthResponseSchema>;

export const ChatListResponseSchema = z.object({
  boardId: z.string().min(1),
  messages: z.array(ChatMessageSchema),
});
export type ChatListResponse = z.infer<typeof ChatListResponseSchema>;

export const ChatClearResponseSchema = z.object({
  deleted: z.number().int().nonnegative(),
});
export type ChatClearResponse = z.infer<typeof ChatClearResponseSchema>;

function byteLengthUtf8(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export const ChatStreamRequestSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty.')
    .refine(
      (value) => byteLengthUtf8(value) <= MAX_CHAT_MESSAGE_BYTES,
      `Message exceeds maximum size of ${MAX_CHAT_MESSAGE_BYTES} bytes.`,
    ),
  model: z.string().trim().min(1).max(256).optional(),
  includeBoardOutline: z.boolean().optional(),
  boardOutline: z.string().max(MAX_CHAT_CONTEXT_CHARS).optional(),
});
export type ChatStreamRequest = z.infer<typeof ChatStreamRequestSchema>;

export const ChatShipRequestSchema = z.object({
  format: ChatShipFormatSchema,
  model: z.string().trim().min(1).max(256).optional(),
  includeBoardOutline: z.boolean().optional(),
  boardOutline: z.string().max(MAX_CHAT_CONTEXT_CHARS).optional(),
  retryHint: z.string().max(1000).optional(),
});
export type ChatShipRequest = z.infer<typeof ChatShipRequestSchema>;

export const ChatShipResponseSchema = z.object({
  format: ChatShipFormatSchema,
  rawOutput: z.string(),
  extractedContent: z.string(),
});
export type ChatShipResponse = z.infer<typeof ChatShipResponseSchema>;

export const ChatSettingsResponseSchema = z.object({
  baseUrl: z.string(),
  username: z.string(),
  hasPassword: z.boolean(),
});
export type ChatSettingsResponse = z.infer<typeof ChatSettingsResponseSchema>;

export const UpdateChatSettingsRequestSchema = z.object({
  baseUrl: z.string().trim().min(1, 'Endpoint URL cannot be empty.').max(512),
  username: z.string().max(256).optional(),
  password: z.string().max(512).optional(),
  clearPassword: z.boolean().optional(),
});
export type UpdateChatSettingsRequest = z.infer<typeof UpdateChatSettingsRequestSchema>;

export interface LmStudioUrlValidationResult {
  ok: true;
  normalizedBaseUrl: string;
}

export interface LmStudioUrlValidationError {
  ok: false;
  message: string;
}

/**
 * Validates that a user-configured LM Studio / OpenAI-compatible endpoint URL uses `http:` or
 * `https:`, has a hostname, and has no query parameters or fragments.
 * Basic Auth credentials are supplied via dedicated username/password settings fields.
 */
export function validateLmStudioUrl(
  rawUrl: string,
): LmStudioUrlValidationResult | LmStudioUrlValidationError {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: 'Endpoint URL cannot be empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message: `Invalid endpoint URL: "${rawUrl}".` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      message: `Unsupported URL scheme "${parsed.protocol}". Only http: and https: are allowed.`,
    };
  }
  if (parsed.hostname.length === 0) {
    return { ok: false, message: 'Endpoint URL must include a hostname.' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return {
      ok: false,
      message: 'Use the Username and Password fields instead of embedding credentials in the URL.',
    };
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, message: 'Endpoint URL must not contain query parameters or fragments.' };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    normalizedBaseUrl: `${parsed.origin}${normalizedPath}`,
  };
}

/**
 * Extracts importer input from an LLM reply:
 * 1. Last fenced block matching the requested language tag (`markdown` or `mermaid`).
 * 2. Last untagged fenced block (` ``` `).
 * 3. Trimmed raw text.
 */
export function extractFencedBlock(raw: string, format: ChatShipFormat): string {
  const fenceRe = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  const matchingTagged: string[] = [];
  const untagged: string[] = [];

  for (const match of raw.matchAll(fenceRe)) {
    const lang = (match[1] ?? '').trim().toLowerCase();
    const body = (match[2] ?? '').trim();
    if (lang === format) {
      matchingTagged.push(body);
    } else if (lang === '') {
      untagged.push(body);
    }
  }

  if (matchingTagged.length > 0) {
    return matchingTagged[matchingTagged.length - 1] ?? '';
  }
  if (untagged.length > 0) {
    return untagged[untagged.length - 1] ?? '';
  }
  return raw.trim();
}

/**
 * Serializes mindmap topic text from a BoardDocument into an indented Markdown outline
 * without coordinates, styles, or Slate wrapper metadata. Truncates on whole-line boundaries.
 */
export function serializeBoardOutline(
  doc: BoardDocument,
  maxChars: number = MAX_CHAT_CONTEXT_CHARS,
  maxDepth: number = MAX_CHAT_CONTEXT_DEPTH,
): string {
  if (maxChars <= 0 || maxDepth <= 0) {
    return '';
  }

  const lines: string[] = [];

  const pushNode = (node: MindElement, depth: number): void => {
    if (depth > maxDepth) {
      return;
    }
    const text = extractMindTopicText(node.data.topic).replace(/\s+/g, ' ').trim();
    if (text.length > 0) {
      const indent = '  '.repeat(depth - 1);
      lines.push(`${indent}- ${text}`);
    }
    for (const child of node.children) {
      pushNode(child, depth + 1);
    }
  };

  for (const el of doc.elements) {
    if (isMindCanvasElement(el)) {
      pushNode(el, 1);
    }
  }

  const out: string[] = [];
  let totalChars = 0;
  for (const line of lines) {
    const added = out.length === 0 ? line.length : line.length + 1;
    if (totalChars + added > maxChars) {
      break;
    }
    out.push(line);
    totalChars += added;
  }

  return out.join('\n');
}
