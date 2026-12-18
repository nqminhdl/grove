import {
  ALLOWED_IMAGE_MIME_TYPES,
  CUSTOM_REQUEST_HEADER,
  CUSTOM_REQUEST_HEADER_VALUE,
  MAX_ASSET_UPLOAD_BYTES,
  type MindmapTemplateId,
} from '../../shared/limits.ts';
import type {
  AssetUploadResponse,
  BackupEnvelope,
  BoardDocument,
  BoardMetadata,
  BoardRecord,
  ErrorResponse,
  FolderRecord,
  HealthResponse,
  ImportBackupResponse,
  SearchResultItem,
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
  listBoards: async (filter: { folderId?: string | null; tag?: string } = {}): Promise<BoardMetadata[]> => {
    const params = new URLSearchParams();
    if (filter.folderId !== undefined) {
      params.set('folderId', filter.folderId === null ? '__unfiled__' : filter.folderId);
    }
    if (filter.tag !== undefined && filter.tag.trim().length > 0) {
      params.set('tag', filter.tag.trim());
    }
    const qs = params.toString();
    const res = await requestJson<{ boards: BoardMetadata[] }>(`/api/boards${qs ? `?${qs}` : ''}`);
    return res.boards;
  },

  getBoard: async (id: string): Promise<BoardRecord> => {
    const res = await requestJson<{ board: BoardRecord }>(`/api/boards/${encodeURIComponent(id)}`);
    return res.board;
  },

  createBoard: async (
    title: string,
    document?: BoardDocument,
    options: { folderId?: string | null; tags?: string[]; templateId?: MindmapTemplateId } = {},
  ): Promise<BoardRecord> => {
    const res = await requestJson<{ board: BoardRecord }>('/api/boards', {
      method: 'POST',
      body: {
        title,
        ...(document !== undefined ? { document } : {}),
        ...(options.folderId !== undefined ? { folderId: options.folderId } : {}),
        ...(options.tags !== undefined ? { tags: options.tags } : {}),
        ...(options.templateId !== undefined ? { templateId: options.templateId } : {}),
      },
    });
    return res.board;
  },

  updateBoard: async (
    id: string,
    expectedVersion: number,
    document: BoardDocument,
    title?: string,
    thumbnailSvg?: string | null,
  ): Promise<BoardRecord> => {
    const res = await requestJson<{ board: BoardRecord }>(`/api/boards/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: {
        expectedVersion,
        document,
        ...(title !== undefined ? { title } : {}),
        ...(thumbnailSvg !== undefined ? { thumbnailSvg } : {}),
      },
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

  updateBoardMeta: async (
    id: string,
    expectedVersion: number,
    meta: { folderId?: string | null; tags?: string[] },
  ): Promise<BoardMetadata> => {
    const res = await requestJson<{ board: BoardMetadata }>(
      `/api/boards/${encodeURIComponent(id)}/meta`,
      {
        method: 'PATCH',
        body: { expectedVersion, ...meta },
      },
    );
    return res.board;
  },

  deleteBoard: async (id: string): Promise<void> => {
    await requestJson<void>(`/api/boards/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listFolders: async (): Promise<FolderRecord[]> => {
    const res = await requestJson<{ folders: FolderRecord[] }>('/api/folders');
    return res.folders;
  },

  createFolder: async (name: string): Promise<FolderRecord> => {
    const res = await requestJson<{ folder: FolderRecord }>('/api/folders', {
      method: 'POST',
      body: { name },
    });
    return res.folder;
  },

  renameFolder: async (id: string, name: string): Promise<FolderRecord> => {
    const res = await requestJson<{ folder: FolderRecord }>(`/api/folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { name },
    });
    return res.folder;
  },

  deleteFolder: async (id: string): Promise<void> => {
    await requestJson<void>(`/api/folders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  searchBoards: async (query: {
    q?: string;
    folderId?: string | null;
    tag?: string;
  }): Promise<SearchResultItem[]> => {
    const params = new URLSearchParams();
    if (query.q !== undefined && query.q.trim().length > 0) {
      params.set('q', query.q.trim());
    }
    if (query.folderId !== undefined) {
      params.set('folderId', query.folderId === null ? '__unfiled__' : query.folderId);
    }
    if (query.tag !== undefined && query.tag.trim().length > 0) {
      params.set('tag', query.tag.trim());
    }
    const qs = params.toString();
    const res = await requestJson<{ results: SearchResultItem[] }>(`/api/search${qs ? `?${qs}` : ''}`);
    return res.results;
  },

  uploadAsset: async (file: File | Blob): Promise<AssetUploadResponse> => {
    if (file.size === 0 || file.size > MAX_ASSET_UPLOAD_BYTES) {
      throw new ApiClientError(
        413,
        'ASSET_TOO_LARGE',
        `Image size must be between 1 byte and ${MAX_ASSET_UPLOAD_BYTES} bytes.`,
      );
    }
    const mimeType = file.type || 'image/png';
    if (!ALLOWED_IMAGE_MIME_TYPES.some((allowed) => allowed === mimeType)) {
      throw new ApiClientError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Only PNG, JPEG, and WebP images are supported (SVG uploads are blocked for security).',
      );
    }

    const response = await fetch('/api/assets', {
      method: 'POST',
      headers: {
        [CUSTOM_REQUEST_HEADER]: CUSTOM_REQUEST_HEADER_VALUE,
        'Content-Type': mimeType,
      },
      body: file,
      credentials: 'same-origin',
    });

    const text = await response.text();
    const parsed = text.length > 0 ? (JSON.parse(text) as { asset?: AssetUploadResponse; error?: string; code?: string }) : {};
    if (!response.ok || parsed.asset === undefined) {
      throw new ApiClientError(
        response.status,
        parsed.code ?? `HTTP_${response.status}`,
        parsed.error ?? `Failed to upload image (${response.status}).`,
      );
    }
    return parsed.asset;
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
