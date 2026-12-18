export type LogLevel = 'info' | 'warn' | 'error';

export interface RedactedLogFields {
  op: string;
  requestId?: string;
  method?: string;
  path?: string;
  boardId?: string;
  expectedVersion?: number;
  currentVersion?: number;
  sqliteChanges?: number | bigint;
  durationMs?: number;
  statusCode?: number;
  errorCode?: string;
  port?: number;
  dbPath?: string;
  message?: string;
}

/**
 * Formats a single-line JSON log record strictly from whitelisted operational metadata,
 * guaranteeing `data_json` and node topic text are never emitted to logs.
 */
export function formatRedactedLogLine(level: LogLevel, fields: RedactedLogFields): string {
  const payload: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    op: fields.op,
  };

  if (fields.requestId !== undefined) payload.requestId = fields.requestId;
  if (fields.method !== undefined) payload.method = fields.method;
  if (fields.path !== undefined) payload.path = fields.path;
  if (fields.boardId !== undefined) payload.boardId = fields.boardId;
  if (fields.expectedVersion !== undefined) payload.expectedVersion = fields.expectedVersion;
  if (fields.currentVersion !== undefined) payload.currentVersion = fields.currentVersion;
  if (fields.sqliteChanges !== undefined) {
    payload.sqliteChanges =
      typeof fields.sqliteChanges === 'bigint' ? Number(fields.sqliteChanges) : fields.sqliteChanges;
  }
  if (fields.durationMs !== undefined) payload.durationMs = Math.round(fields.durationMs * 100) / 100;
  if (fields.statusCode !== undefined) payload.statusCode = fields.statusCode;
  if (fields.errorCode !== undefined) payload.errorCode = fields.errorCode;
  if (fields.port !== undefined) payload.port = fields.port;
  if (fields.dbPath !== undefined) payload.dbPath = fields.dbPath;
  if (fields.message !== undefined) payload.message = fields.message;

  return `${JSON.stringify(payload)}\n`;
}

export function logStderr(level: LogLevel, fields: RedactedLogFields): void {
  process.stderr.write(formatRedactedLogLine(level, fields));
}
