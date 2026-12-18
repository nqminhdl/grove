import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { BoardMetadata } from '../../shared/schema.ts';

interface SidebarProps {
  boards: BoardMetadata[];
  activeBoardId: string | null;
  onSelectBoard: (boardId: string) => void;
  onCreateBoard: (title: string) => Promise<void>;
  onRenameBoard: (boardId: string, title: string) => Promise<void>;
  onDeleteBoard: (boardId: string) => Promise<void>;
}

export function Sidebar({
  boards,
  activeBoardId,
  onSelectBoard,
  onCreateBoard,
  onRenameBoard,
  onDeleteBoard,
}: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleCreate = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onCreateBoard(`Mindmap ${boards.length + 1}`);
    } finally {
      setBusy(false);
    }
  };

  const startRename = (board: BoardMetadata): void => {
    setEditingId(board.id);
    setDraftTitle(board.title);
    setConfirmDeleteId(null);
  };

  const submitRename = async (boardId: string): Promise<void> => {
    const trimmed = draftTitle.trim();
    if (trimmed.length === 0 || busy) {
      return;
    }
    setBusy(true);
    try {
      await onRenameBoard(boardId, trimmed);
      setEditingId(null);
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async (boardId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDeleteBoard(boardId);
      setConfirmDeleteId(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="app-sidebar" aria-label="Boards">
      <div className="sidebar-header">
        <h2>Boards ({boards.length})</h2>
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
      <div className="sidebar-list">
        {boards.map((board) => {
          const isActive = board.id === activeBoardId;
          const isEditing = editingId === board.id;
          const isConfirmingDelete = confirmDeleteId === board.id;

          return (
            <div
              key={board.id}
              className={`board-item ${isActive ? 'active' : ''}`}
              data-testid={`board-item-${board.id}`}
            >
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
                    }}
                    onClick={() => onSelectBoard(board.id)}
                  >
                    <div className="board-item-title">{board.title}</div>
                    <div className="board-item-meta">
                      v{board.version} · {new Date(board.updatedAt).toLocaleTimeString()}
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
          );
        })}
      </div>
    </aside>
  );
}
