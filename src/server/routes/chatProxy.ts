import type http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import {
  CHAT_HEALTH_TIMEOUT_MS,
  CHAT_SHIP_TIMEOUT_MS,
  CHAT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_CHAT_LIST_LIMIT,
  MAX_CHAT_CONTEXT_CHARS,
  MAX_CHAT_HISTORY_TURNS,
  MAX_CHAT_LIST_LIMIT,
  MAX_CHAT_REQUEST_BYTES,
  MAX_CHAT_WINDOW_CHARS,
} from '../../shared/limits.ts';
import {
  ChatShipRequestSchema,
  ChatStreamRequestSchema,
  UpdateChatSettingsRequestSchema,
  extractFencedBlock,
  validateLmStudioUrl,
  type ChatHealthResponse,
  type ChatSettingsResponse,
  type ChatShipFormat,
} from '../../shared/chat.ts';
import {
  appendChatMessage,
  clearBoardChat,
  getLlmConnectionSettings,
  getRecentChatWindow,
  listChatMessages,
  saveLlmConnectionSettings,
  type LlmConnectionSettings,
} from '../db/chatRepository.ts';
import { logStderr } from '../logger.ts';
import { readJsonBodyWithLimit } from '../security.ts';

export { validateLmStudioUrl };

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

const activeStreams = new Map<string, AbortController>();

function sendSseEvent(
  res: http.ServerResponse,
  event: 'delta' | 'done' | 'error',
  data: Record<string, unknown>,
): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function buildChatSystemPrompt(boardOutline?: string): string {
  const base =
    'You are a concise brainstorming assistant inside Grove, a local mindmap editor. Help the user explore and structure ideas clearly. Do not claim to edit the board directly; remind the user briefly when helpful that they can click Confirm to Ship when ready.';
  if (boardOutline !== undefined && boardOutline.trim().length > 0) {
    return `${base}\n\nCurrent board outline (for reference only):\n${boardOutline.trim().slice(0, MAX_CHAT_CONTEXT_CHARS)}`;
  }
  return base;
}

function buildShipSystemPrompt(
  format: ChatShipFormat,
  boardOutline?: string,
  retryHint?: string,
): string {
  const instructions =
    format === 'mermaid'
      ? 'Convert the finalized brainstorming ideas into a single Mermaid diagram using only flowchart TD/LR, graph TD/LR, or mindmap syntax. Output ONLY a single fenced ```mermaid code block with no prose before or after.'
      : 'Convert the finalized brainstorming ideas into a single hierarchical Markdown mindmap outline using # / ## headings and nested - bullet items. Output ONLY a single fenced ```markdown code block with no prose before or after.';

  const parts = [instructions];
  if (boardOutline !== undefined && boardOutline.trim().length > 0) {
    parts.push(`Current board outline (for reference):\n${boardOutline.trim().slice(0, MAX_CHAT_CONTEXT_CHARS)}`);
  }
  if (retryHint !== undefined && retryHint.trim().length > 0) {
    parts.push(
      `Previous output failed validation with error: ${retryHint.trim()}. Fix the syntax and output only the fenced block.`,
    );
  }
  return parts.join('\n\n');
}

function buildShipUserPrompt(format: ChatShipFormat, retryHint?: string): string {
  const base =
    format === 'mermaid'
      ? 'Finalize the conversation above and output ONLY a single fenced ```mermaid code block using flowchart TD/LR, graph TD/LR, or mindmap syntax. Do not include any prose before or after the block.'
      : 'Finalize the conversation above and output ONLY a single fenced ```markdown code block containing a hierarchical # / ## heading and nested - bullet mindmap outline. Do not include any prose before or after the block.';
  if (retryHint !== undefined && retryHint.trim().length > 0) {
    return `${base}\n\nPrevious output failed validation with error: ${retryHint.trim()}. Fix the syntax and output only the fenced block.`;
  }
  return base;
}

function parseListLimit(url: URL): number {
  const raw = url.searchParams.get('limit');
  if (raw === null || raw.trim() === '') {
    return DEFAULT_CHAT_LIST_LIMIT;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_CHAT_LIST_LIMIT;
  }
  return Math.min(MAX_CHAT_LIST_LIMIT, Math.trunc(parsed));
}

function sendJsonHelper(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  if (res.headersSent || res.writableEnded) {
    if (!res.destroyed) {
      res.destroy();
    }
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(JSON.stringify(payload));
}

function sendApiError(
  res: http.ServerResponse,
  statusCode: number,
  code: string,
  error: string,
  requestId: string,
): void {
  sendJsonHelper(res, statusCode, { error, code, requestId });
}

function buildUpstreamHeaders(
  settings: LlmConnectionSettings,
  extra: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (settings.username.length > 0 || settings.password.length > 0) {
    const token = Buffer.from(`${settings.username}:${settings.password}`, 'utf8').toString('base64');
    headers.Authorization = `Basic ${token}`;
  }
  return headers;
}

export function handleGetChatSettings(
  res: http.ServerResponse,
  db: DatabaseSync,
  defaultLmStudioUrl: string,
): void {
  const settings = getLlmConnectionSettings(db, defaultLmStudioUrl);
  const payload: ChatSettingsResponse = {
    baseUrl: settings.baseUrl,
    username: settings.username,
    hasPassword: settings.password.length > 0,
  };
  sendJsonHelper(res, 200, payload);
}

export async function handleUpdateChatSettings(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  db: DatabaseSync,
  defaultLmStudioUrl: string,
  requestId: string,
): Promise<void> {
  const rawBody = await readJsonBodyWithLimit(req, MAX_CHAT_REQUEST_BYTES);
  const parsed = UpdateChatSettingsRequestSchema.parse(rawBody);
  const validated = validateLmStudioUrl(parsed.baseUrl);
  if (!validated.ok) {
    sendApiError(res, 400, 'VALIDATION_ERROR', validated.message, requestId);
    return;
  }

  const saved = saveLlmConnectionSettings(db, defaultLmStudioUrl, {
    baseUrl: validated.normalizedBaseUrl,
    username: parsed.username,
    password: parsed.password,
    clearPassword: parsed.clearPassword,
  });

  const payload: ChatSettingsResponse = {
    baseUrl: saved.baseUrl,
    username: saved.username,
    hasPassword: saved.password.length > 0,
  };
  sendJsonHelper(res, 200, payload);
}

export async function handleChatHealth(
  res: http.ServerResponse,
  db: DatabaseSync,
  defaultLmStudioUrl: string,
): Promise<void> {
  const settings = getLlmConnectionSettings(db, defaultLmStudioUrl);
  const validated = validateLmStudioUrl(settings.baseUrl);
  if (!validated.ok) {
    const payload: ChatHealthResponse = {
      reachable: false,
      baseUrl: settings.baseUrl,
      models: [],
      error: validated.message,
    };
    sendJsonHelper(res, 200, payload);
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, CHAT_HEALTH_TIMEOUT_MS);

  try {
    const upstream = await fetch(`${validated.normalizedBaseUrl}/models`, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: buildUpstreamHeaders(settings, { Accept: 'application/json' }),
    });
    if (!upstream.ok) {
      sendJsonHelper(res, 200, {
        reachable: false,
        baseUrl: validated.normalizedBaseUrl,
        models: [],
        error: `LM Studio returned HTTP ${upstream.status}.`,
      } satisfies ChatHealthResponse);
      return;
    }

    const body = (await upstream.json()) as { data?: Array<{ id?: unknown }> };
    const models = Array.isArray(body.data)
      ? body.data
          .map((item) => (typeof item?.id === 'string' ? item.id.trim() : ''))
          .filter((id) => id.length > 0)
      : [];

    sendJsonHelper(res, 200, {
      reachable: true,
      baseUrl: validated.normalizedBaseUrl,
      models,
    } satisfies ChatHealthResponse);
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    sendJsonHelper(res, 200, {
      reachable: false,
      baseUrl: validated.normalizedBaseUrl,
      models: [],
      error: isAbort ? 'LM Studio health check timed out.' : 'LM Studio is unreachable.',
    } satisfies ChatHealthResponse);
  } finally {
    clearTimeout(timeout);
  }
}

export function handleGetBoardChat(
  res: http.ServerResponse,
  url: URL,
  db: DatabaseSync,
  boardId: string,
  requestId: string,
): void {
  const limit = parseListLimit(url);
  const messages = listChatMessages(db, boardId, limit);
  if (messages === null) {
    sendApiError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
    return;
  }
  sendJsonHelper(res, 200, { boardId, messages });
}

export function handleClearBoardChat(
  res: http.ServerResponse,
  db: DatabaseSync,
  boardId: string,
  requestId: string,
): void {
  const active = activeStreams.get(boardId);
  if (active !== undefined) {
    active.abort();
    activeStreams.delete(boardId);
  }
  const result = clearBoardChat(db, boardId);
  if (result === null) {
    sendApiError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
    return;
  }
  sendJsonHelper(res, 200, result);
}

export async function handleStreamBoardChat(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  db: DatabaseSync,
  defaultLmStudioUrl: string,
  boardId: string,
  requestId: string,
): Promise<void> {
  const settings = getLlmConnectionSettings(db, defaultLmStudioUrl);
  const validatedUrl = validateLmStudioUrl(settings.baseUrl);
  if (!validatedUrl.ok) {
    sendApiError(res, 502, 'LM_STUDIO_UNREACHABLE', validatedUrl.message, requestId);
    return;
  }

  let bodyAborted = false;
  const onBodyAborted = (): void => {
    bodyAborted = true;
  };
  req.once('aborted', onBodyAborted);

  const rawBody = await readJsonBodyWithLimit(req, MAX_CHAT_REQUEST_BYTES);
  req.off('aborted', onBodyAborted);
  if (bodyAborted) {
    return;
  }

  const parsed = ChatStreamRequestSchema.parse(rawBody);
  if (activeStreams.has(boardId)) {
    sendApiError(
      res,
      409,
      'CHAT_STREAM_IN_FLIGHT',
      'A chat response is already streaming for this board.',
      requestId,
    );
    return;
  }

  const userMessage = appendChatMessage(db, boardId, 'user', parsed.message);
  if (userMessage === null) {
    sendApiError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
    return;
  }

  const outline = parsed.includeBoardOutline ? parsed.boardOutline : undefined;
  const recent = getRecentChatWindow(db, boardId, MAX_CHAT_HISTORY_TURNS, MAX_CHAT_WINDOW_CHARS);
  const messages: OpenAiMessage[] = [
    { role: 'system', content: buildChatSystemPrompt(outline) },
    ...recent.map((m) => ({ role: m.role, content: m.content })),
  ];

  const controller = new AbortController();
  activeStreams.set(boardId, controller);

  let idleTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const resetIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
    }
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      controller.abort();
    }, CHAT_STREAM_IDLE_TIMEOUT_MS);
  };

  let clientClosed = false;
  const onResClose = (): void => {
    if (!res.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  };
  res.once('close', onResClose);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.flushHeaders();

  const upstreamBody: Record<string, unknown> = {
    messages,
    stream: true,
    temperature: 0.7,
  };
  if (parsed.model !== undefined && parsed.model.length > 0) {
    upstreamBody.model = parsed.model;
  }

  let assistantText = '';
  try {
    resetIdleTimer();
    const upstream = await fetch(`${validatedUrl.normalizedBaseUrl}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: buildUpstreamHeaders(settings, {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      }),
      body: JSON.stringify(upstreamBody),
    });

    if (!upstream.ok || upstream.body === null) {
      sendSseEvent(res, 'error', {
        code: 'UPSTREAM_ERROR',
        error: `LM Studio returned HTTP ${upstream.status}.`,
      });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;

    while (!finished && !clientClosed) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      resetIdleTimer();
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data:')) {
          continue;
        }
        const payload = line.slice('data:'.length).trim();
        if (payload === '') {
          continue;
        }
        if (payload === '[DONE]') {
          finished = true;
          break;
        }
        let chunk: { choices?: Array<{ delta?: { content?: unknown } }> };
        try {
          chunk = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: unknown } }> };
        } catch {
          continue;
        }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          assistantText += delta;
          sendSseEvent(res, 'delta', { text: delta });
        }
      }
    }

    if (clientClosed || controller.signal.aborted) {
      return;
    }

    const saved = appendChatMessage(db, boardId, 'assistant', assistantText);
    if (saved !== null) {
      sendSseEvent(res, 'done', {
        messageId: saved.id,
        seq: saved.seq,
        content: saved.content,
      });
    }
    res.end();
  } catch (err) {
    if (clientClosed) {
      return;
    }
    const isAbort = err instanceof Error && err.name === 'AbortError';
    if (idleTimedOut) {
      sendSseEvent(res, 'error', {
        code: 'STREAM_TIMEOUT',
        error: 'LM Studio stopped responding before completing the reply.',
      });
    } else if (!isAbort) {
      logStderr('error', {
        op: 'chat.stream',
        boardId,
        errorCode: 'LM_STUDIO_UNREACHABLE',
        message: err instanceof Error ? err.message : String(err),
      });
      sendSseEvent(res, 'error', {
        code: 'LM_STUDIO_UNREACHABLE',
        error: 'Could not reach LM Studio while streaming.',
      });
    }
    if (!res.writableEnded) {
      res.end();
    }
  } finally {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
    }
    res.off('close', onResClose);
    if (activeStreams.get(boardId) === controller) {
      activeStreams.delete(boardId);
    }
  }
}

export async function handleShipBoardChat(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  db: DatabaseSync,
  defaultLmStudioUrl: string,
  boardId: string,
  requestId: string,
): Promise<void> {
  const settings = getLlmConnectionSettings(db, defaultLmStudioUrl);
  const validatedUrl = validateLmStudioUrl(settings.baseUrl);
  if (!validatedUrl.ok) {
    sendApiError(res, 502, 'LM_STUDIO_UNREACHABLE', validatedUrl.message, requestId);
    return;
  }

  let bodyAborted = false;
  const onBodyAborted = (): void => {
    bodyAborted = true;
  };
  req.once('aborted', onBodyAborted);

  const rawBody = await readJsonBodyWithLimit(req, MAX_CHAT_REQUEST_BYTES);
  req.off('aborted', onBodyAborted);
  if (bodyAborted) {
    return;
  }

  const parsed = ChatShipRequestSchema.parse(rawBody);
  const existing = listChatMessages(db, boardId, 1);
  if (existing === null) {
    sendApiError(res, 404, 'BOARD_NOT_FOUND', `Board "${boardId}" was not found.`, requestId);
    return;
  }

  const outline = parsed.includeBoardOutline ? parsed.boardOutline : undefined;
  const recent = getRecentChatWindow(db, boardId, MAX_CHAT_HISTORY_TURNS, MAX_CHAT_WINDOW_CHARS);
  const messages: OpenAiMessage[] = [
    { role: 'system', content: buildShipSystemPrompt(parsed.format, outline, parsed.retryHint) },
    ...recent.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: buildShipUserPrompt(parsed.format, parsed.retryHint) },
  ];

  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CHAT_SHIP_TIMEOUT_MS);

  let clientClosed = false;
  const onResClose = (): void => {
    if (!res.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  };
  res.once('close', onResClose);

  const upstreamBody: Record<string, unknown> = {
    messages,
    stream: false,
    temperature: 0.15,
  };
  if (parsed.model !== undefined && parsed.model.length > 0) {
    upstreamBody.model = parsed.model;
  }

  try {
    const upstream = await fetch(`${validatedUrl.normalizedBaseUrl}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: buildUpstreamHeaders(settings, {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }),
      body: JSON.stringify(upstreamBody),
    });

    if (clientClosed) {
      return;
    }

    if (!upstream.ok) {
      sendApiError(
        res,
        502,
        'UPSTREAM_ERROR',
        `LM Studio returned HTTP ${upstream.status}.`,
        requestId,
      );
      return;
    }

    const body = (await upstream.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const rawOutput =
      typeof body.choices?.[0]?.message?.content === 'string'
        ? body.choices[0].message.content
        : '';
    const extractedContent = extractFencedBlock(rawOutput, parsed.format);

    sendJsonHelper(res, 200, {
      format: parsed.format,
      rawOutput,
      extractedContent,
    });
  } catch (err) {
    if (clientClosed) {
      return;
    }
    if (timedOut) {
      sendApiError(
        res,
        504,
        'STREAM_TIMEOUT',
        'LM Studio timed out while generating the graph output.',
        requestId,
      );
      return;
    }
    logStderr('error', {
      op: 'chat.ship',
      boardId,
      errorCode: 'LM_STUDIO_UNREACHABLE',
      message: err instanceof Error ? err.message : String(err),
    });
    sendApiError(
      res,
      502,
      'LM_STUDIO_UNREACHABLE',
      'Could not reach LM Studio to generate the graph output.',
      requestId,
    );
  } finally {
    clearTimeout(timeout);
    res.off('close', onResClose);
  }
}
