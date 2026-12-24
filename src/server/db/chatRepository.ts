import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_CHAT_LIST_LIMIT,
  MAX_CHAT_HISTORY_TURNS,
  MAX_CHAT_LIST_LIMIT,
  MAX_CHAT_WINDOW_CHARS,
} from '../../shared/limits.ts';
import type { ChatMessage, ChatRole } from '../../shared/chat.ts';

interface ChatMessageRow {
  id: string;
  board_id: string;
  role: ChatRole;
  content: string;
  created_at: number | bigint;
  seq: number | bigint;
}

function toChatMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    boardId: row.board_id,
    role: row.role,
    content: row.content,
    createdAt: Number(row.created_at),
    seq: Number(row.seq),
  };
}

function boardExists(db: DatabaseSync, boardId: string): boolean {
  const row = db.prepare('SELECT 1 AS found FROM boards WHERE id = ? LIMIT 1;').get(boardId) as
    | { found: number }
    | undefined;
  return row !== undefined;
}

/**
 * Lists the newest `limit` chat messages for a board in ascending `seq` order.
 * Returns `null` when the board does not exist.
 */
export function listChatMessages(
  db: DatabaseSync,
  boardId: string,
  limit: number = DEFAULT_CHAT_LIST_LIMIT,
): ChatMessage[] | null {
  if (!boardExists(db, boardId)) {
    return null;
  }
  const safeLimit = Math.max(1, Math.min(MAX_CHAT_LIST_LIMIT, Math.trunc(limit)));
  const rows = db
    .prepare(
      `SELECT id, board_id, role, content, created_at, seq
       FROM (
         SELECT id, board_id, role, content, created_at, seq
         FROM chat_messages
         WHERE board_id = ?
         ORDER BY seq DESC
         LIMIT ?
       )
       ORDER BY seq ASC;`,
    )
    .all(boardId, safeLimit) as unknown as ChatMessageRow[];

  return rows.map(toChatMessage);
}

/**
 * Appends a single chat message with monotonic `seq = COALESCE(MAX(seq), 0) + 1` inside a transaction.
 * Returns `null` when the board does not exist.
 */
export function appendChatMessage(
  db: DatabaseSync,
  boardId: string,
  role: ChatRole,
  content: string,
): ChatMessage | null {
  db.exec('BEGIN IMMEDIATE;');
  try {
    if (!boardExists(db, boardId)) {
      db.exec('ROLLBACK;');
      return null;
    }

    const seqRow = db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM chat_messages WHERE board_id = ?;')
      .get(boardId) as { next_seq: number | bigint } | undefined;
    const seq = Number(seqRow?.next_seq ?? 1);
    const id = crypto.randomUUID();
    const createdAt = Date.now();

    db.prepare(
      'INSERT INTO chat_messages (id, board_id, role, content, created_at, seq) VALUES (?, ?, ?, ?, ?, ?);',
    ).run(id, boardId, role, content, createdAt, seq);

    db.exec('COMMIT;');
    return { id, boardId, role, content, createdAt, seq };
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if connection already aborted.
    }
    throw error;
  }
}

/**
 * Deletes all chat messages for a board. Returns `null` when the board does not exist.
 */
export function clearBoardChat(db: DatabaseSync, boardId: string): { deleted: number } | null {
  if (!boardExists(db, boardId)) {
    return null;
  }
  const result = db.prepare('DELETE FROM chat_messages WHERE board_id = ?;').run(boardId);
  return { deleted: Number(result.changes) };
}

/**
 * Fetches the newest `maxTurns` messages for a board and drops oldest rows until the total
 * character count is within `maxChars`. Returns messages ordered by `seq ASC`.
 */
export function getRecentChatWindow(
  db: DatabaseSync,
  boardId: string,
  maxTurns: number = MAX_CHAT_HISTORY_TURNS,
  maxChars: number = MAX_CHAT_WINDOW_CHARS,
): ChatMessage[] {
  const safeTurns = Math.max(1, Math.trunc(maxTurns));
  const rows = db
    .prepare(
      `SELECT id, board_id, role, content, created_at, seq
       FROM chat_messages
       WHERE board_id = ?
       ORDER BY seq DESC
       LIMIT ?;`,
    )
    .all(boardId, safeTurns) as unknown as ChatMessageRow[];

  const kept: ChatMessage[] = [];
  let totalChars = 0;
  for (const row of rows) {
    const nextLength = row.content.length;
    if (kept.length > 0 && totalChars + nextLength > maxChars) {
      break;
    }
    kept.push(toChatMessage(row));
    totalChars += nextLength;
  }

  return kept.reverse();
}
