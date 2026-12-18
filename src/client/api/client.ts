import { CUSTOM_REQUEST_HEADER, CUSTOM_REQUEST_HEADER_VALUE } from '../../shared/limits.ts';
import type {
  BackupEnvelope,
  BoardDocument,
  BoardMetadata,
  BoardRecord,
  ErrorResponse,
  HealthResponse,
  ImportBackupResponse,
  ThemePreference,
} from '../../shared/schema.ts';

export class ApiClientError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly currentVersion?: number;
  readonly updatedAt?: number;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    extra?: { currentVersion?: number; updatedAt?: number },
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.statusCode = statusCode;
    this.code = code;
    this.currentVersion = extra?.currentVersion;
    this.updatedAt = extra?.updatedAt;
  }
}

async function requestJson<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};

  if (method !== 'GET') {
    headers[CUSTOM_REQUEST_HEADER] = CUSTOM_REQUEST_HEADER_VALUE;
  }

  let bodyStr: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(options.body);
  }

  const response = await fetch(url, {
    method,
    headers,
    body: bodyStr,
    credentials: 'same-origin',
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errPayload = parsed as Partial<ErrorResponse> | null;
    throw new ApiClientError(
      response.status,
      errPayload?.code ?? `HTTP_${response.status}`,
      errPayload?.error ?? `Request failed with status ${response.status}.`,
      {
        currentVersion: errPayload?.currentVersion,
        updatedAt: errPayload?.updatedAt,
      },
    );
  }

  return parsed as T;
}

export const apiClient = {
  listBoards: async (): Promise<BoardMetadata[]> => {
    const res = await requestJson<{ boards: BoardMetadata[] }>('/api/boards');
    return res.boards;
  },

  getBoard: async (id: string): Promise<BoardRecord> => {
    const res = await requestJson<{ board: BoardRecord }>(`/api/boards/${encodeURIComponent(id)}`);
    return res.board;
  },

  createBoard: async (title: string, document?: BoardDocument): Promise<BoardRecord> => {
    const res = await requestJson<{ board: BoardRecord }>('/api/boards', {
      method: 'POST',
      body: document !== undefined ? { title, document } : { title },
    });
    return res.board;
  },

  updateBoard: async (
    id: string,
    expectedVersion: number,
    document: BoardDocument,
    title?: string,
  ): Promise<BoardRecord> => {
    const res = await requestJson<{ board: BoardRecord }>(`/api/boards/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: { expectedVersion, document, ...(title !== undefined ? { title } : {}) },
    });
    return res.board;
  },

  renameBoard: async (
    id: string,
    expectedVersion: number,
    title: string,
  ): Promise<BoardMetadata> => {
    const res = await requestJson<{ board: BoardMetadata }>(
      `/api/boards/${encodeURIComponent(id)}/title`,
      {
        method: 'PATCH',
        body: { expectedVersion, title },
      },
    );
    return res.board;
  },

  deleteBoard: async (id: string): Promise<void> => {
    await requestJson<void>(`/api/boards/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getThemeSetting: async (): Promise<ThemePreference> => {
    const res = await requestJson<{ theme: ThemePreference }>('/api/settings/theme');
    return res.theme;
  },

  setThemeSetting: async (theme: ThemePreference): Promise<ThemePreference> => {
    const res = await requestJson<{ theme: ThemePreference }>('/api/settings/theme', {
      method: 'PUT',
      body: { theme },
    });
    return res.theme;
  },

  exportJsonBackup: async (boardId?: string): Promise<BackupEnvelope> => {
    const url =
      boardId !== undefined
        ? `/api/backup/json?boardId=${encodeURIComponent(boardId)}`
        : '/api/backup/json';
    return requestJson<BackupEnvelope>(url);
  },

  importJsonBackup: async (envelope: BackupEnvelope): Promise<ImportBackupResponse> => {
    return requestJson<ImportBackupResponse>('/api/backup/json', {
      method: 'POST',
      body: envelope,
    });
  },

  downloadSqliteSnapshot: async (): Promise<Blob> => {
    const response = await fetch('/api/backup/sqlite', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!response.ok) {
      throw new ApiClientError(
        response.status,
        'SQLITE_BACKUP_FAILED',
        `Failed to download SQLite snapshot (${response.status}).`,
      );
    }
    return response.blob();
  },

  getHealth: async (): Promise<HealthResponse> => {
    return requestJson<HealthResponse>('/api/health');
  },
};
