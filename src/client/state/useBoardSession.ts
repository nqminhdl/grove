import { useCallback, useEffect, useRef, useState } from 'react';
import {
  APP_SCHEMA_VERSION,
  AUTOSAVE_DEBOUNCE_MS,
  MIN_WRITE_INTERVAL_MS,
  type MindmapTemplateId,
} from '../../shared/limits.ts';
import type {
  BackupEnvelope,
  BoardDocument,
  BoardMetadata,
  BoardRecord,
  FolderRecord,
  SearchResultItem,
} from '../../shared/schema.ts';
import { apiClient, ApiClientError } from '../api/client.ts';
import { buildLightweightThumbnailSvg } from '../editor/thumbnailGenerator.ts';
import type { TabSyncClient } from './tabCoordination.ts';

export type SaveStatus =
  | 'idle'
  | 'saving'
  | 'saved'
  | 'failed'
  | 'disconnected'
  | 'conflict';

export interface ConflictState {
  boardId: string;
  currentVersion: number;
  updatedAt?: number;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readBoardIdFromUrl(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('board');
}

function syncBoardIdToUrl(boardId: string | null): void {
  if (typeof window === 'undefined') {
    return;
  }
  const url = new URL(window.location.href);
  if (boardId === null) {
    url.searchParams.delete('board');
  } else {
    url.searchParams.set('board', boardId);
  }
  window.history.replaceState(null, '', url.toString());
}

export function useBoardSession(tabSync: TabSyncClient) {
  const [boards, setBoards] = useState<BoardMetadata[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [activeBoard, setActiveBoard] = useState<BoardRecord | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [deletedBoardRecovery, setDeletedBoardRecovery] = useState(false);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const activeBoardRef = useRef<BoardRecord | null>(null);
  const draftDocRef = useRef<BoardDocument | null>(null);
  const dirtyRef = useRef(false);
  const conflictRef = useRef<ConflictState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChainByBoardRef = useRef<Map<string, Promise<void>>>(new Map());
  const latestSavedVersionRef = useRef<Map<string, number>>(new Map());
  const lastWriteCompletedAtRef = useRef(0);
  const loadEpochRef = useRef(0);

  useEffect(() => {
    activeBoardRef.current = activeBoard;
  }, [activeBoard]);

  useEffect(() => {
    conflictRef.current = conflict;
  }, [conflict]);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent): void => {
      if (
        dirtyRef.current ||
        saveStatus === 'saving' ||
        saveStatus === 'conflict' ||
        saveStatus === 'failed'
      ) {
        event.preventDefault();
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [saveStatus]);

  const refreshBoardList = useCallback(async (): Promise<BoardMetadata[]> => {
    const list = await apiClient.listBoards();
    setBoards(list);
    return list;
  }, []);

  const refreshFolderList = useCallback(async (): Promise<FolderRecord[]> => {
    const nextFolders = await apiClient.listFolders();
    setFolders(nextFolders);
    return nextFolders;
  }, []);

  const persistSnapshot = useCallback(
    async (
      boardId: string,
      expectedVersion: number,
      doc: BoardDocument,
      title?: string,
    ): Promise<void> => {
      // Enforce <= 2 writes/sec/tab floor cleanly even across rapid flushes.
      const elapsed = Date.now() - lastWriteCompletedAtRef.current;
      if (elapsed < MIN_WRITE_INTERVAL_MS) {
        await new Promise<void>((resolve) =>
          setTimeout(resolve, MIN_WRITE_INTERVAL_MS - elapsed),
        );
      }

      setSaveStatus('saving');
      setSaveError(null);
      try {
        const thumbnailSvg = buildLightweightThumbnailSvg(doc);
        const updated = await apiClient.updateBoard(
          boardId,
          expectedVersion,
          doc,
          title,
          thumbnailSvg,
        );
        lastWriteCompletedAtRef.current = Date.now();
        latestSavedVersionRef.current.set(
          updated.id,
          Math.max(latestSavedVersionRef.current.get(updated.id) ?? 0, updated.version),
        );
        setBoards((prev) =>
          prev
            .map((b) =>
              b.id === updated.id
                ? {
                    id: updated.id,
                    title: updated.title,
                    schemaVersion: updated.schemaVersion,
                    version: updated.version,
                    folderId: updated.folderId,
                    tags: updated.tags,
                    thumbnailSvg: updated.thumbnailSvg,
                    createdAt: updated.createdAt,
                    updatedAt: updated.updatedAt,
                  }
                : b,
            )
            .sort((a, b) => b.updatedAt - a.updatedAt),
        );

        if (activeBoardRef.current?.id === updated.id) {
          setActiveBoard((prev) =>
            prev !== null && prev.id === updated.id
              ? {
                  ...prev,
                  version: updated.version,
                  updatedAt: updated.updatedAt,
                  title: updated.title,
                  thumbnailSvg: updated.thumbnailSvg,
                  schemaVersion: updated.schemaVersion,
                }
              : prev,
          );
          if (draftDocRef.current === doc) {
            dirtyRef.current = false;
            setDirty(false);
          }
        }

        setConflict((prev) => {
          const nextVal = prev?.boardId === updated.id ? null : prev;
          conflictRef.current = nextVal;
          return nextVal;
        });
        setDeletedBoardRecovery(false);
        setStaleNotice(null);
        if (activeBoardRef.current?.id !== updated.id || draftDocRef.current === doc) {
          setSaveStatus('saved');
        }
        tabSync.broadcast({ type: 'board_saved', boardId: updated.id, version: updated.version });
      } catch (err) {
        lastWriteCompletedAtRef.current = Date.now();
        if (err instanceof ApiClientError) {
          if (err.code === 'VERSION_CONFLICT' && err.currentVersion !== undefined) {
            const nextConflict: ConflictState = {
              boardId,
              currentVersion: err.currentVersion,
              updatedAt: err.updatedAt,
            };
            conflictRef.current = nextConflict;
            setDeletedBoardRecovery(false);
            setSaveStatus('conflict');
            setConflict(nextConflict);
            setSaveError(err.message);
            return;
          }
          if (err.statusCode === 404 || err.code === 'BOARD_NOT_FOUND') {
            setDeletedBoardRecovery(true);
            setSaveStatus('failed');
            setSaveError(err.message);
            return;
          }
          setDeletedBoardRecovery(false);
          setSaveStatus('failed');
          setSaveError(err.message);
          return;
        }
        setDeletedBoardRecovery(false);
        setSaveStatus('disconnected');
        setSaveError('Cannot reach local server on 127.0.0.1.');
      }
    },
    [tabSync],
  );

  const enqueueBoardSave = useCallback(
    (boardId: string, expectedVersion: number, doc: BoardDocument, title?: string): Promise<void> => {
      const prior = saveChainByBoardRef.current.get(boardId) ?? Promise.resolve();
      const next = prior.then(() => {
        const latestVersion = Math.max(
          expectedVersion,
          activeBoardRef.current?.id === boardId ? activeBoardRef.current.version : 0,
          latestSavedVersionRef.current.get(boardId) ?? 0,
        );
        return persistSnapshot(boardId, latestVersion, doc, title);
      });
      saveChainByBoardRef.current.set(boardId, next);
      return next;
    },
    [persistSnapshot],
  );

  const flushActiveSave = useCallback(async (): Promise<void> => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const current = activeBoardRef.current;
    const draft = draftDocRef.current;
    if (
      current !== null &&
      draft !== null &&
      dirtyRef.current &&
      conflictRef.current === null &&
      !deletedBoardRecovery
    ) {
      await enqueueBoardSave(current.id, current.version, draft);
    } else if (current !== null) {
      await (saveChainByBoardRef.current.get(current.id) ?? Promise.resolve());
    }
  }, [deletedBoardRecovery, enqueueBoardSave]);

  const loadBoardById = useCallback(
    async (boardId: string): Promise<void> => {
      const epoch = loadEpochRef.current + 1;
      loadEpochRef.current = epoch;

      await flushActiveSave();

      const fetched = await apiClient.getBoard(boardId);
      if (loadEpochRef.current !== epoch) {
        return;
      }
      draftDocRef.current = fetched.document;
      dirtyRef.current = false;
      setDirty(false);
      conflictRef.current = null;
      setConflict(null);
      setDeletedBoardRecovery(false);
      setStaleNotice(null);
      setSaveError(null);
      setSaveStatus('saved');
      setActiveBoard(fetched);
      syncBoardIdToUrl(fetched.id);
    },
    [flushActiveSave],
  );

  const bootstrapSession = useCallback(async () => {
    setLoading(true);
    try {
      const [list, folderRows] = await Promise.all([
        apiClient.listBoards(),
        apiClient.listFolders(),
      ]);
      setFolders(folderRows);

      if (list.length === 0) {
        const starter = await apiClient.createBoard('My First Mindmap');
        setBoards([
          {
            id: starter.id,
            title: starter.title,
            schemaVersion: starter.schemaVersion,
            version: starter.version,
            folderId: starter.folderId,
            tags: starter.tags,
            thumbnailSvg: starter.thumbnailSvg,
            createdAt: starter.createdAt,
            updatedAt: starter.updatedAt,
          },
        ]);
        draftDocRef.current = starter.document;
        dirtyRef.current = false;
        setDirty(false);
        setDeletedBoardRecovery(false);
        setActiveBoard(starter);
        setSaveStatus('saved');
        syncBoardIdToUrl(starter.id);
        return;
      }

      setBoards(list);
      const requestedId = readBoardIdFromUrl();
      const targetId =
        requestedId !== null && list.some((b) => b.id === requestedId)
          ? requestedId
          : list[0]!.id;
      await loadBoardById(targetId);
    } catch (err) {
      setSaveStatus('disconnected');
      setSaveError(err instanceof Error ? err.message : 'Failed to connect to local server.');
    } finally {
      setLoading(false);
    }
  }, [loadBoardById]);

  const didBootstrapRef = useRef(false);
  useEffect(() => {
    if (didBootstrapRef.current) {
      return;
    }
    didBootstrapRef.current = true;
    void bootstrapSession();
  }, [bootstrapSession]);

  const markDocumentEdited = useCallback(
    (nextDoc: BoardDocument) => {
      const current = activeBoardRef.current;
      if (current === null) {
        return;
      }
      draftDocRef.current = nextDoc;
      dirtyRef.current = true;
      setDirty(true);
      if (conflictRef.current !== null || deletedBoardRecovery) {
        return;
      }
      setSaveStatus('saving');

      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      const capturedBoardId = current.id;
      const capturedVersion = current.version;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void enqueueBoardSave(capturedBoardId, capturedVersion, nextDoc);
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [deletedBoardRecovery, enqueueBoardSave],
  );

  const replaceActiveBoardDocument = useCallback(
    async (nextDoc: BoardDocument): Promise<boolean> => {
      const current = activeBoardRef.current;
      if (current === null || conflictRef.current !== null || deletedBoardRecovery) {
        return false;
      }
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      await (saveChainByBoardRef.current.get(current.id) ?? Promise.resolve());

      const latest = activeBoardRef.current;
      if (latest === null || latest.id !== current.id || conflictRef.current !== null) {
        return false;
      }

      const expectedVersion = Math.max(
        latest.version,
        latestSavedVersionRef.current.get(current.id) ?? latest.version,
      );
      draftDocRef.current = nextDoc;
      dirtyRef.current = true;
      setDirty(true);

      await enqueueBoardSave(current.id, expectedVersion, nextDoc);

      if (conflictRef.current !== null) {
        return false;
      }

      setActiveBoard((prev) => {
        if (prev === null || prev.id !== current.id) {
          return prev;
        }
        const savedVersion = latestSavedVersionRef.current.get(current.id) ?? prev.version;
        return {
          ...prev,
          document: nextDoc,
          version: savedVersion,
        };
      });
      return true;
    },
    [deletedBoardRecovery, enqueueBoardSave],
  );

  const createBoard = useCallback(
    async (
      title: string,
      doc?: BoardDocument,
      options: { folderId?: string | null; tags?: string[]; templateId?: MindmapTemplateId } = {},
    ): Promise<BoardRecord> => {
      await flushActiveSave();
      const created = await apiClient.createBoard(title, doc, options);
      await refreshBoardList();
      draftDocRef.current = created.document;
      dirtyRef.current = false;
      setDirty(false);
      conflictRef.current = null;
      setConflict(null);
      setDeletedBoardRecovery(false);
      setStaleNotice(null);
      setSaveStatus('saved');
      setActiveBoard(created);
      syncBoardIdToUrl(created.id);
      tabSync.broadcast({ type: 'board_list_changed', boardId: created.id });
      return created;
    },
    [flushActiveSave, refreshBoardList, tabSync],
  );

  const saveDraftAsNewBoard = useCallback(async (): Promise<BoardRecord | null> => {
    const current = activeBoardRef.current;
    const draft = draftDocRef.current ?? current?.document;
    if (draft === undefined || draft === null) {
      return null;
    }
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyRef.current = false;
    setDirty(false);
    setDeletedBoardRecovery(false);
    conflictRef.current = null;
    setConflict(null);

    const created = await apiClient.createBoard(
      `${current?.title ?? 'Recovered Board'} (Recovered)`,
      draft,
      { folderId: current?.folderId ?? null, tags: current?.tags ?? [] },
    );
    await refreshBoardList();
    draftDocRef.current = created.document;
    setActiveBoard(created);
    setSaveStatus('saved');
    syncBoardIdToUrl(created.id);
    tabSync.broadcast({ type: 'board_list_changed', boardId: created.id });
    return created;
  }, [refreshBoardList, tabSync]);

  const renameBoard = useCallback(
    async (id: string, title: string): Promise<void> => {
      const targetMeta = boards.find((b) => b.id === id);
      const expectedVersion =
        activeBoardRef.current?.id === id
          ? activeBoardRef.current.version
          : targetMeta?.version ?? 1;

      try {
        const updated = await apiClient.renameBoard(id, expectedVersion, title);
        setBoards((prev) => prev.map((b) => (b.id === id ? updated : b)));
        if (activeBoardRef.current?.id === id) {
          setActiveBoard((prev) =>
            prev !== null
              ? { ...prev, title: updated.title, version: updated.version, updatedAt: updated.updatedAt }
              : null,
          );
        }
        tabSync.broadcast({ type: 'board_list_changed', boardId: id });
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'VERSION_CONFLICT' && err.currentVersion !== undefined) {
          const nextConflict: ConflictState = {
            boardId: id,
            currentVersion: err.currentVersion,
            updatedAt: err.updatedAt,
          };
          conflictRef.current = nextConflict;
          setSaveStatus('conflict');
          setConflict(nextConflict);
          setSaveError(err.message);
        } else if (err instanceof ApiClientError && (err.statusCode === 404 || err.code === 'BOARD_NOT_FOUND')) {
          setDeletedBoardRecovery(true);
          setSaveStatus('failed');
          setSaveError(err.message);
        } else {
          throw err;
        }
      }
    },
    [boards, tabSync],
  );

  const updateBoardMeta = useCallback(
    async (
      id: string,
      meta: { folderId?: string | null; tags?: string[] },
    ): Promise<void> => {
      const targetMeta = boards.find((b) => b.id === id);
      const expectedVersion =
        activeBoardRef.current?.id === id
          ? activeBoardRef.current.version
          : targetMeta?.version ?? 1;

      try {
        const updated = await apiClient.updateBoardMeta(id, expectedVersion, meta);
        setBoards((prev) => prev.map((b) => (b.id === id ? updated : b)));
        if (activeBoardRef.current?.id === id) {
          setActiveBoard((prev) =>
            prev !== null
              ? {
                  ...prev,
                  folderId: updated.folderId,
                  tags: updated.tags,
                  version: updated.version,
                  updatedAt: updated.updatedAt,
                }
              : null,
          );
        }
        tabSync.broadcast({ type: 'board_list_changed', boardId: id });
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'VERSION_CONFLICT' && err.currentVersion !== undefined) {
          const nextConflict: ConflictState = {
            boardId: id,
            currentVersion: err.currentVersion,
            updatedAt: err.updatedAt,
          };
          conflictRef.current = nextConflict;
          setSaveStatus('conflict');
          setConflict(nextConflict);
          setSaveError(err.message);
        } else {
          throw err;
        }
      }
    },
    [boards, tabSync],
  );

  const createFolder = useCallback(
    async (name: string): Promise<FolderRecord> => {
      const created = await apiClient.createFolder(name);
      await refreshFolderList();
      tabSync.broadcast({ type: 'folder_list_changed' });
      return created;
    },
    [refreshFolderList, tabSync],
  );

  const deleteFolder = useCallback(
    async (folderId: string): Promise<void> => {
      await apiClient.deleteFolder(folderId);
      await Promise.all([refreshFolderList(), refreshBoardList()]);
      if (activeBoardRef.current?.folderId === folderId) {
        setActiveBoard((prev) => (prev !== null ? { ...prev, folderId: null } : null));
      }
      tabSync.broadcast({ type: 'folder_list_changed' });
    },
    [refreshBoardList, refreshFolderList, tabSync],
  );

  const searchBoards = useCallback(
    async (query: { q?: string; folderId?: string | null; tag?: string }): Promise<SearchResultItem[]> => {
      return apiClient.searchBoards(query);
    },
    [],
  );

  const deleteBoard = useCallback(
    async (id: string): Promise<void> => {
      if (timerRef.current !== null && activeBoardRef.current?.id === id) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      await apiClient.deleteBoard(id);
      let nextList = await apiClient.listBoards();
      if (nextList.length === 0) {
        const starter = await apiClient.createBoard('My First Mindmap');
        nextList = await apiClient.listBoards();
        setBoards(nextList);
        draftDocRef.current = starter.document;
        dirtyRef.current = false;
        setDirty(false);
        setDeletedBoardRecovery(false);
        setActiveBoard(starter);
        syncBoardIdToUrl(starter.id);
      } else {
        setBoards(nextList);
        if (activeBoardRef.current?.id === id) {
          await loadBoardById(nextList[0]!.id);
        }
      }
      tabSync.broadcast({ type: 'board_list_changed', boardId: id });
    },
    [loadBoardById, tabSync],
  );

  const reloadLatest = useCallback(async (): Promise<void> => {
    const id = activeBoardRef.current?.id ?? conflictRef.current?.boardId;
    if (id === undefined) {
      return;
    }
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyRef.current = false;
    setDirty(false);
    conflictRef.current = null;
    setConflict(null);
    setDeletedBoardRecovery(false);
    setStaleNotice(null);
    await loadBoardById(id);
    await refreshBoardList();
  }, [loadBoardById, refreshBoardList]);

  const saveDraftAsCopy = useCallback(async (): Promise<void> => {
    const current = activeBoardRef.current;
    const draft = draftDocRef.current ?? current?.document;
    if (current === null || draft === undefined) {
      return;
    }
    conflictRef.current = null;
    setConflict(null);
    setDeletedBoardRecovery(false);
    await createBoard(`${current.title} (Copy)`, draft, {
      folderId: current.folderId,
      tags: current.tags,
    });
  }, [createBoard]);

  const overwriteWithLocalDraft = useCallback(async (): Promise<void> => {
    const current = activeBoardRef.current;
    const draft = draftDocRef.current;
    const activeConflict = conflictRef.current;
    if (current === null || draft === null || activeConflict === null) {
      return;
    }
    await persistSnapshot(current.id, activeConflict.currentVersion, draft);
  }, [persistSnapshot]);

  const downloadEmergencyJson = useCallback((): void => {
    const current = activeBoardRef.current;
    const doc = draftDocRef.current ?? current?.document;
    if (doc === undefined) {
      return;
    }
    const envelope: BackupEnvelope = {
      format: 'local-mindmap-backup',
      schemaVersion: APP_SCHEMA_VERSION,
      scope: 'single',
      exportedAt: Date.now(),
      boards: [
        {
          id: current?.id ?? 'emergency-recovery',
          title: current?.title ?? 'Emergency Recovery Mindmap',
          folderId: current?.folderId ?? null,
          tags: current?.tags ?? [],
          thumbnailSvg: current?.thumbnailSvg ?? null,
          document: doc,
        },
      ],
    };
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, `emergency-${current?.id ?? 'mindmap'}.json`);
  }, []);

  return {
    boards,
    folders,
    activeBoard,
    draftDocRef,
    dirty,
    saveStatus,
    saveError,
    conflict,
    deletedBoardRecovery,
    staleNotice,
    loading,
    setStaleNotice,
    refreshBoardList,
    refreshFolderList,
    selectBoard: loadBoardById,
    markDocumentEdited,
    replaceActiveBoardDocument,
    createBoard,
    renameBoard,
    updateBoardMeta,
    deleteBoard,
    createFolder,
    deleteFolder,
    searchBoards,
    reloadLatest,
    saveDraftAsCopy,
    saveDraftAsNewBoard,
    overwriteWithLocalDraft,
    downloadEmergencyJson,
  };
}
