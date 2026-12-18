import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_SCHEMA_VERSION, AUTOSAVE_DEBOUNCE_MS } from '../../shared/limits.ts';
import type {
  BackupEnvelope,
  BoardDocument,
  BoardMetadata,
  BoardRecord,
} from '../../shared/schema.ts';
import { apiClient, ApiClientError } from '../api/client.ts';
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
  const [activeBoard, setActiveBoard] = useState<BoardRecord | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const activeBoardRef = useRef<BoardRecord | null>(null);
  const draftDocRef = useRef<BoardDocument | null>(null);
  const dirtyRef = useRef(false);
  const conflictRef = useRef<ConflictState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChainByBoardRef = useRef<Map<string, Promise<void>>>(new Map());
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

  const persistSnapshot = useCallback(
    async (
      boardId: string,
      expectedVersion: number,
      doc: BoardDocument,
      title?: string,
    ): Promise<void> => {
      setSaveStatus('saving');
      setSaveError(null);
      try {
        const updated = await apiClient.updateBoard(boardId, expectedVersion, doc, title);
        setBoards((prev) =>
          prev
            .map((b) =>
              b.id === updated.id
                ? {
                    id: updated.id,
                    title: updated.title,
                    schemaVersion: updated.schemaVersion,
                    version: updated.version,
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
              ? { ...prev, version: updated.version, updatedAt: updated.updatedAt, title: updated.title }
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
        setStaleNotice(null);
        setSaveStatus('saved');
        tabSync.broadcast({ type: 'board_saved', boardId: updated.id, version: updated.version });
      } catch (err) {
        if (err instanceof ApiClientError) {
          if (err.code === 'VERSION_CONFLICT' && err.currentVersion !== undefined) {
            const nextConflict: ConflictState = {
              boardId,
              currentVersion: err.currentVersion,
              updatedAt: err.updatedAt,
            };
            conflictRef.current = nextConflict;
            setSaveStatus('conflict');
            setConflict(nextConflict);
            setSaveError(err.message);
            return;
          }
          setSaveStatus('failed');
          setSaveError(err.message);
          return;
        }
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
        const latestVersion =
          activeBoardRef.current?.id === boardId
            ? Math.max(expectedVersion, activeBoardRef.current.version)
            : expectedVersion;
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
    if (current !== null && draft !== null && dirtyRef.current && conflictRef.current === null) {
      await enqueueBoardSave(current.id, current.version, draft);
    } else if (current !== null) {
      await (saveChainByBoardRef.current.get(current.id) ?? Promise.resolve());
    }
  }, [enqueueBoardSave]);

  const loadBoardById = useCallback(async (boardId: string): Promise<void> => {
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
    setStaleNotice(null);
    setSaveError(null);
    setSaveStatus('saved');
    setActiveBoard(fetched);
    syncBoardIdToUrl(fetched.id);
  }, [flushActiveSave]);

  const bootstrapSession = useCallback(async () => {
    setLoading(true);
    try {
      let list = await apiClient.listBoards();
      if (list.length === 0) {
        const starter = await apiClient.createBoard('My First Mindmap');
        list = [
          {
            id: starter.id,
            title: starter.title,
            schemaVersion: starter.schemaVersion,
            version: starter.version,
            createdAt: starter.createdAt,
            updatedAt: starter.updatedAt,
          },
        ];
        setBoards(list);
        draftDocRef.current = starter.document;
        dirtyRef.current = false;
        setDirty(false);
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
      if (conflictRef.current !== null) {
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
    [enqueueBoardSave],
  );

  const createBoard = useCallback(
    async (title: string, doc?: BoardDocument): Promise<BoardRecord> => {
      await flushActiveSave();
      const created = await apiClient.createBoard(title, doc);
      await refreshBoardList();
      draftDocRef.current = created.document;
      dirtyRef.current = false;
      setDirty(false);
      conflictRef.current = null;
      setConflict(null);
      setStaleNotice(null);
      setSaveStatus('saved');
      setActiveBoard(created);
      syncBoardIdToUrl(created.id);
      tabSync.broadcast({ type: 'board_list_changed', boardId: created.id });
      return created;
    },
    [flushActiveSave, refreshBoardList, tabSync],
  );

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
            prev !== null ? { ...prev, title: updated.title, version: updated.version, updatedAt: updated.updatedAt } : null,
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
    await createBoard(`${current.title} (Copy)`, draft);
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
          document: doc,
        },
      ],
    };
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, `emergency-${current?.id ?? 'mindmap'}.json`);
  }, []);

  return {
    boards,
    activeBoard,
    draftDocRef,
    dirty,
    saveStatus,
    saveError,
    conflict,
    staleNotice,
    loading,
    setStaleNotice,
    refreshBoardList,
    selectBoard: loadBoardById,
    markDocumentEdited,
    createBoard,
    renameBoard,
    deleteBoard,
    reloadLatest,
    saveDraftAsCopy,
    overwriteWithLocalDraft,
    downloadEmergencyJson,
  };
}
