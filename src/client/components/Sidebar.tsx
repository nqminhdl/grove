import { Check, Folder, FolderPlus, Pencil, Plus, Search, Tag, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { sanitizeThumbnailSvg } from '../../shared/sanitize.ts';
import type { BoardMetadata, FolderRecord, SearchResultItem } from '../../shared/schema.ts';

interface SidebarProps {
  boards: BoardMetadata[];
  folders: FolderRecord[];
  activeBoardId: string | null;
  onSelectBoard: (boardId: string) => void;
  onCreateBoard: (title: string, folderId?: string | null) => Promise<void>;
  onRenameBoard: (boardId: string, title: string) => Promise<void>;
  onUpdateBoardMeta: (
    boardId: string,
    meta: { folderId?: string | null; tags?: string[] },
  ) => Promise<void>;
  onDeleteBoard: (boardId: string) => Promise<void>;
  onCreateFolder: (name: string) => Promise<FolderRecord>;
  onDeleteFolder: (folderId: string) => Promise<void>;
  onSearchBoards: (query: {
    q?: string;
    folderId?: string | null;
    tag?: string;
  }) => Promise<SearchResultItem[]>;
}

function SafeVectorThumbnail({ svgMarkup }: { svgMarkup: string | null }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    host.replaceChildren();
    const clean = sanitizeThumbnailSvg(svgMarkup);
    if (clean === null) return;
    const parsed = new DOMParser().parseFromString(clean, 'image/svg+xml');
    const svgEl = parsed.documentElement;
    if (svgEl !== null && svgEl.tagName.toLowerCase() === 'svg') {
      host.appendChild(document.importNode(svgEl, true));
    }
  }, [svgMarkup]);

  if (svgMarkup === null) {
    return null;
  }

  return <div ref={hostRef} className="board-thumb-preview" aria-hidden="true" />;
}

export function Sidebar({
  boards,
  folders,
  activeBoardId,
  onSelectBoard,
  onCreateBoard,
  onRenameBoard,
  onUpdateBoardMeta,
  onDeleteBoard,
  onCreateFolder,
  onDeleteFolder,
  onSearchBoards,
}: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingTagsId, setEditingTagsId] = useState<string | null>(null);
  const [draftTags, setDraftTags] = useState('');
  const [selectedFolderFilter, setSelectedFolderFilter] = useState<string>('all');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [sidebarError, setSidebarError] = useState<string | null>(null);

  const resolvedFolderFilterParam: string | null | undefined =
    selectedFolderFilter === 'all'
      ? undefined
      : selectedFolderFilter === '__unfiled__'
        ? null
        : selectedFolderFilter;

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length === 0) {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void onSearchBoards({
        q: trimmed,
        folderId: resolvedFolderFilterParam,
      })
        .then((res) => {
          if (!cancelled) {
            setSearchResults(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSearchResults(null);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [onSearchBoards, resolvedFolderFilterParam, searchQuery]);

  const handleCreate = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setSidebarError(null);
    try {
      const targetFolder =
        selectedFolderFilter !== 'all' && selectedFolderFilter !== '__unfiled__'
          ? selectedFolderFilter
          : null;
      await onCreateBoard(`Board ${boards.length + 1}`, targetFolder);
    } catch (err) {
      setSidebarError(err instanceof Error ? err.message : 'Failed to create board.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateFolder = async (): Promise<void> => {
    const trimmed = newFolderName.trim();
    if (trimmed.length === 0 || busy) return;
    setBusy(true);
    setSidebarError(null);
    try {
      await onCreateFolder(trimmed);
      setNewFolderName('');
      setCreatingFolder(false);
    } catch (err) {
      setSidebarError(err instanceof Error ? err.message : 'Failed to create folder.');
    } finally {
      setBusy(false);
    }
  };

  const startRename = (board: BoardMetadata): void => {
    setEditingId(board.id);
    setDraftTitle(board.title);
    setConfirmDeleteId(null);
    setEditingTagsId(null);
    setSidebarError(null);
  };

  const submitRename = async (boardId: string): Promise<void> => {
    const trimmed = draftTitle.trim();
    if (trimmed.length === 0 || busy) {
      return;
    }
    setBusy(true);
    setSidebarError(null);
    try {
      await onRenameBoard(boardId, trimmed);
      setEditingId(null);
    } catch (err) {
      setSidebarError(err instanceof Error ? err.message : 'Failed to rename board.');
    } finally {
      setBusy(false);
    }
  };

  const submitTags = async (boardId: string): Promise<void> => {
    if (busy) return;
    const parsedTags = draftTags
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    setBusy(true);
    setSidebarError(null);
    try {
      await onUpdateBoardMeta(boardId, { tags: parsedTags });
      setEditingTagsId(null);
    } catch (err) {
      setSidebarError(err instanceof Error ? err.message : 'Failed to update tags.');
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async (boardId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setSidebarError(null);
    try {
      await onDeleteBoard(boardId);
      setConfirmDeleteId(null);
    } catch (err) {
      setSidebarError(err instanceof Error ? err.message : 'Failed to delete board.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteFolder = async (folderId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setSidebarError(null);
    try {
      if (selectedFolderFilter === folderId) {
        setSelectedFolderFilter('all');
      }
      await onDeleteFolder(folderId);
    } catch (err) {
      setSidebarError(err instanceof Error ? err.message : 'Failed to delete folder.');
    } finally {
      setBusy(false);
    }
  };

  const visibleBoards: BoardMetadata[] =
    searchResults !== null
      ? searchResults
          .map((hit) => boards.find((b) => b.id === hit.boardId))
          .filter((b): b is BoardMetadata => b !== undefined)
      : boards.filter((b) => {
          if (selectedFolderFilter === 'all') return true;
          if (selectedFolderFilter === '__unfiled__') return b.folderId === null;
          return b.folderId === selectedFolderFilter;
        });

  const snippetByBoardId = new Map(
    (searchResults ?? []).map((r) => [r.boardId, r.snippet]),
  );

  return (
    <aside className="app-sidebar" aria-label="Boards">
      <div className="sidebar-header">
        <h2>Boards ({boards.length})</h2>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="icon-btn"
            title="New folder"
            aria-label="New folder"
            onClick={() => setCreatingFolder((prev) => !prev)}
            data-testid="new-folder-btn"
          >
            <FolderPlus size={14} />
          </button>
          <button
            type="button"
            className="text-btn primary"
            onClick={() => void handleCreate()}
            disabled={busy}
            data-testid="new-board-btn"
          >
            <Plus size={14} />
            New
          </button>
        </div>
      </div>

      <div className="sidebar-controls">
        <div className="sidebar-search-wrap">
          <Search size={13} className="sidebar-search-icon" />
          <input
            type="search"
            className="text-input sidebar-search-input"
            placeholder="Search titles, tags & topics..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search boards and topics"
            data-testid="sidebar-search-input"
          />
        </div>

        <div className="folder-pills" role="group" aria-label="Filter by folder">
          <button
            type="button"
            className={`folder-pill ${selectedFolderFilter === 'all' ? 'active' : ''}`}
            onClick={() => setSelectedFolderFilter('all')}
          >
            All
          </button>
          <button
            type="button"
            className={`folder-pill ${selectedFolderFilter === '__unfiled__' ? 'active' : ''}`}
            onClick={() => setSelectedFolderFilter('__unfiled__')}
          >
            Unfiled
          </button>
          {folders.map((folder) => (
            <span key={folder.id} className="folder-pill-group">
              <button
                type="button"
                className={`folder-pill ${selectedFolderFilter === folder.id ? 'active' : ''}`}
                onClick={() => setSelectedFolderFilter(folder.id)}
                data-testid={`folder-filter-${folder.name}`}
              >
                <Folder size={11} />
                {folder.name}
              </button>
              <button
                type="button"
                className="folder-delete-x"
                title={`Delete folder ${folder.name}`}
                aria-label={`Delete folder ${folder.name}`}
                onClick={() => void handleDeleteFolder(folder.id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>

        {creatingFolder && (
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              className="text-input"
              placeholder="Folder name"
              value={newFolderName}
              onChange={(e) => {
                setNewFolderName(e.target.value);
                if (sidebarError !== null) {
                  setSidebarError(null);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void handleCreateFolder();
                } else if (e.key === 'Escape') {
                  setCreatingFolder(false);
                  setSidebarError(null);
                }
              }}
              data-testid="new-folder-input"
              autoFocus
            />
            <button
              type="button"
              className="text-btn primary"
              onClick={() => void handleCreateFolder()}
              data-testid="new-folder-submit"
            >
              Add
            </button>
          </div>
        )}

        {sidebarError !== null && (
          <div className="error-box" role="alert" data-testid="sidebar-error">
            {sidebarError}
          </div>
        )}
      </div>

      <div className="sidebar-list">
        {visibleBoards.map((board) => {
          const isActive = board.id === activeBoardId;
          const isEditing = editingId === board.id;
          const isConfirmingDelete = confirmDeleteId === board.id;
          const isEditingTags = editingTagsId === board.id;
          const snippet = snippetByBoardId.get(board.id);

          return (
            <div
              key={board.id}
              className={`board-item ${isActive ? 'active' : ''}`}
              style={{ flexDirection: 'column', alignItems: 'stretch' }}
              data-testid={`board-item-${board.id}`}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                {isEditing ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1 }}>
                    <input
                      className="text-input"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          void submitRename(board.id);
                        } else if (e.key === 'Escape') {
                          setEditingId(null);
                        }
                      }}
                      aria-label="Rename board title"
                      autoFocus
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      title="Save title"
                      aria-label="Save title"
                      onClick={() => void submitRename(board.id)}
                    >
                      <Check size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Cancel rename"
                      aria-label="Cancel rename"
                      onClick={() => setEditingId(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="board-item-main"
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                      }}
                      onClick={() => onSelectBoard(board.id)}
                    >
                      <SafeVectorThumbnail svgMarkup={board.thumbnailSvg} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="board-item-title">{board.title}</div>
                        <div className="board-item-meta">
                          v{board.version} · {new Date(board.updatedAt).toLocaleTimeString()}
                        </div>
                      </div>
                    </button>
                    <div className="board-item-actions">
                      {isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="text-btn danger"
                            style={{ height: 26, padding: '0 8px' }}
                            onClick={() => void confirmDelete(board.id)}
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Cancel delete"
                            aria-label="Cancel delete"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            <X size={14} />
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Folder & tags"
                            aria-label={`Organize ${board.title}`}
                            onClick={() => {
                              setEditingTagsId(isEditingTags ? null : board.id);
                              setDraftTags(board.tags.join(', '));
                              setEditingId(null);
                              setConfirmDeleteId(null);
                            }}
                          >
                            <Tag size={12} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Rename board"
                            aria-label={`Rename ${board.title}`}
                            onClick={() => startRename(board)}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            title="Delete board"
                            aria-label={`Delete ${board.title}`}
                            onClick={() => setConfirmDeleteId(board.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>

              {snippet !== undefined && snippet.length > 0 && (
                <div className="search-snippet">{snippet}</div>
              )}

              {board.tags.length > 0 && !isEditingTags && (
                <div className="board-tag-row">
                  {board.tags.map((tag) => (
                    <span key={tag} className="board-tag-chip">
                      #{tag}
                    </span>
                  ))}
                </div>
              )}

              {isEditingTags && (
                <div className="board-meta-editor">
                  <select
                    className="select-input"
                    value={board.folderId ?? ''}
                    onChange={(e) => {
                      const nextFolder = e.target.value === '' ? null : e.target.value;
                      void onUpdateBoardMeta(board.id, { folderId: nextFolder });
                    }}
                    aria-label="Board folder"
                  >
                    <option value="">No folder</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input
                      className="text-input"
                      placeholder="tags (comma separated)"
                      value={draftTags}
                      onChange={(e) => setDraftTags(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          void submitTags(board.id);
                        }
                      }}
                      data-testid={`board-tags-input-${board.id}`}
                    />
                    <button
                      type="button"
                      className="text-btn primary"
                      onClick={() => void submitTags(board.id)}
                    >
                      Save
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {visibleBoards.length === 0 && (
          <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>
            No matching boards found.
          </div>
        )}
      </div>
    </aside>
  );
}
