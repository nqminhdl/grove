import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MindmapTemplateId } from '../../shared/limits.ts';
import type { FolderRecord } from '../../shared/schema.ts';
import { MINDMAP_TEMPLATES } from '../../shared/templates.ts';

interface NewBoardModalProps {
  open: boolean;
  defaultTitle: string;
  defaultFolderId: string | null;
  folders: FolderRecord[];
  onClose: () => void;
  onCreateBoard: (
    title: string,
    templateId: MindmapTemplateId,
    folderId: string | null,
  ) => Promise<void>;
}

function TemplatePreviewArtwork({ templateId }: { templateId: MindmapTemplateId }) {
  if (templateId === 'organic') {
    return (
      <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
        <path d="M 74 48 C 54 48, 48 22, 30 22 H 8" fill="none" stroke="#06b6d4" strokeWidth="2" />
        <path d="M 74 48 C 54 48, 48 48, 30 48 H 8" fill="none" stroke="#10b981" strokeWidth="2" />
        <path d="M 74 48 C 54 48, 48 74, 30 74 H 8" fill="none" stroke="#ec4899" strokeWidth="2" />
        <path d="M 106 48 C 126 48, 132 22, 150 22 H 172" fill="none" stroke="#f59e0b" strokeWidth="2" />
        <path d="M 106 48 C 126 48, 132 48, 150 48 H 172" fill="none" stroke="#3b82f6" strokeWidth="2" />
        <path d="M 106 48 C 126 48, 132 74, 150 74 H 172" fill="none" stroke="#8b5cf6" strokeWidth="2" />
        <rect x="66" y="38" width="48" height="20" rx="6" fill="var(--bg-surface)" stroke="#94a3b8" strokeWidth="1.5" />
        <line x1="74" y1="48" x2="106" y2="48" stroke="var(--text-primary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="10" y1="16" x2="28" y2="16" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="10" y1="42" x2="28" y2="42" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="10" y1="68" x2="28" y2="68" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="152" y1="16" x2="170" y2="16" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="152" y1="42" x2="170" y2="42" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="152" y1="68" x2="170" y2="68" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  if (templateId === 'capsule-mind') {
    return (
      <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
        <path d="M 72 48 C 56 48, 52 28, 40 28" fill="none" stroke="#facc15" strokeWidth="2.2" />
        <path d="M 72 48 C 56 48, 52 68, 40 68" fill="none" stroke="#f97316" strokeWidth="2.2" />
        <path d="M 108 48 C 124 48, 128 28, 140 28" fill="none" stroke="#4fd1c5" strokeWidth="2.2" />
        <path d="M 108 48 C 124 48, 128 68, 140 68" fill="none" stroke="#7c5dfa" strokeWidth="2.2" />
        <rect x="66" y="38" width="48" height="20" rx="10" fill="#1e293b" />
        <rect x="8" y="20" width="34" height="16" rx="8" fill="#facc15" />
        <rect x="8" y="60" width="34" height="16" rx="8" fill="#f97316" />
        <rect x="138" y="20" width="34" height="16" rx="8" fill="#4fd1c5" />
        <rect x="138" y="60" width="34" height="16" rx="8" fill="#7c5dfa" />
      </svg>
    );
  }

  if (templateId === 'vivid-grid') {
    return (
      <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
        <path d="M 90 48 C 72 28, 60 28, 42 28 M 90 48 C 72 68, 60 68, 42 68" fill="none" stroke="#94a3b8" strokeWidth="1.5" />
        <path d="M 90 48 C 108 28, 120 28, 138 28 M 90 48 C 108 68, 120 68, 138 68" fill="none" stroke="#94a3b8" strokeWidth="1.5" />
        <circle cx="90" cy="48" r="14" fill="#0f172a" />
        <rect x="10" y="20" width="34" height="15" rx="2" fill="#e15b64" />
        <rect x="10" y="60" width="34" height="15" rx="2" fill="#4b6ea8" />
        <rect x="136" y="20" width="34" height="15" rx="2" fill="#d9c148" />
        <rect x="136" y="60" width="34" height="15" rx="2" fill="#0fb981" />
      </svg>
    );
  }

  if (templateId === 'concept-pastel') {
    return (
      <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
        <path d="M 90 48 C 68 38, 62 28, 46 28 M 90 48 C 68 58, 62 68, 46 68" fill="none" stroke="#1e293b" strokeWidth="1.8" />
        <path d="M 90 48 C 112 38, 118 28, 134 28 M 90 48 C 112 58, 118 68, 134 68" fill="none" stroke="#1e293b" strokeWidth="1.8" />
        <circle cx="90" cy="48" r="16" fill="#bae6fd" stroke="#7dd3fc" strokeWidth="1.5" />
        <rect x="12" y="18" width="34" height="18" rx="6" fill="#c7d2fe" />
        <rect x="12" y="58" width="34" height="18" rx="6" fill="#818cf8" />
        <rect x="134" y="18" width="34" height="18" rx="6" fill="#a7f3d0" />
        <rect x="134" y="58" width="34" height="18" rx="6" fill="#fde68a" />
      </svg>
    );
  }

  if (templateId === 'business-hybrid') {
    return (
      <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
        <path d="M 74 48 C 58 48, 56 28, 48 28" fill="none" stroke="#0891b2" strokeWidth="2" />
        <path d="M 74 48 C 58 48, 56 68, 48 68" fill="none" stroke="#16a34a" strokeWidth="2" />
        <path d="M 106 48 C 122 48, 124 28, 132 28" fill="none" stroke="#e15b64" strokeWidth="2" />
        <path d="M 106 48 C 122 48, 124 68, 132 68" fill="none" stroke="#f97316" strokeWidth="2" />
        <path d="M 22 28 C 16 28, 14 18, 6 18 M 22 28 C 16 28, 14 38, 6 38" fill="none" stroke="#0891b2" strokeWidth="2.4" />
        <path d="M 158 28 C 164 28, 166 18, 174 18 M 158 28 C 164 28, 166 38, 174 38" fill="none" stroke="#e15b64" strokeWidth="2.4" />
        <rect x="70" y="38" width="40" height="20" rx="10" fill="#1f2937" />
        <rect x="20" y="21" width="28" height="14" rx="7" fill="#0891b2" />
        <rect x="20" y="61" width="28" height="14" rx="7" fill="#16a34a" />
        <rect x="132" y="21" width="28" height="14" rx="7" fill="#e15b64" />
        <rect x="132" y="61" width="28" height="14" rx="7" fill="#f97316" />
      </svg>
    );
  }

  if (templateId === 'logic-right') {
    return (
      <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
        <path d="M 52 48 C 78 48, 86 22, 114 22 H 164" fill="none" stroke="#3b82f6" strokeWidth="2" />
        <path d="M 52 48 C 78 48, 86 48, 114 48 H 164" fill="none" stroke="#06b6d4" strokeWidth="2" />
        <path d="M 52 48 C 78 48, 86 74, 114 74 H 164" fill="none" stroke="#10b981" strokeWidth="2" />
        <rect x="12" y="38" width="42" height="20" rx="5" fill="var(--bg-surface)" stroke="#3b82f6" strokeWidth="1.5" />
        <line x1="20" y1="48" x2="46" y2="48" stroke="var(--text-primary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="118" y1="16" x2="158" y2="16" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="118" y1="42" x2="158" y2="42" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
        <line x1="118" y1="68" x2="158" y2="68" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  if (templateId === 'hierarchy-down') {
    return (
      <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
        <path d="M 90 30 V 45 H 36 V 60 M 90 45 V 60 M 90 45 H 144 V 60" fill="none" stroke="#64748b" strokeWidth="1.8" />
        <rect x="64" y="10" width="52" height="20" rx="5" fill="var(--bg-surface)" stroke="#475569" strokeWidth="1.5" />
        <rect x="16" y="60" width="40" height="20" rx="5" fill="var(--bg-surface)" stroke="#3b82f6" strokeWidth="1.5" />
        <rect x="70" y="60" width="40" height="20" rx="5" fill="var(--bg-surface)" stroke="#8b5cf6" strokeWidth="1.5" />
        <rect x="124" y="60" width="40" height="20" rx="5" fill="var(--bg-surface)" stroke="#10b981" strokeWidth="1.5" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 180 96" width="100%" height="96" aria-hidden="true">
      <path d="M 70 48 C 56 48, 52 28, 38 28" fill="none" stroke="#6e80db" strokeWidth="2" />
      <path d="M 70 48 C 56 48, 52 68, 38 68" fill="none" stroke="#e0b75e" strokeWidth="2" />
      <path d="M 110 48 C 124 48, 128 28, 142 28" fill="none" stroke="#a287e0" strokeWidth="2" />
      <path d="M 110 48 C 124 48, 128 68, 142 68" fill="none" stroke="#6dc4c4" strokeWidth="2" />
      <rect x="68" y="38" width="44" height="20" rx="6" fill="var(--bg-surface)" stroke="#94a3b8" strokeWidth="1.5" />
      <rect x="10" y="19" width="32" height="18" rx="4" fill="var(--bg-surface)" stroke="#6e80db" strokeWidth="1.5" />
      <rect x="10" y="59" width="32" height="18" rx="4" fill="var(--bg-surface)" stroke="#e0b75e" strokeWidth="1.5" />
      <rect x="138" y="19" width="32" height="18" rx="4" fill="var(--bg-surface)" stroke="#a287e0" strokeWidth="1.5" />
      <rect x="138" y="59" width="32" height="18" rx="4" fill="var(--bg-surface)" stroke="#6dc4c4" strokeWidth="1.5" />
    </svg>
  );
}

export function NewBoardModal({
  open,
  defaultTitle,
  defaultFolderId,
  folders,
  onClose,
  onCreateBoard,
}: NewBoardModalProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [folderId, setFolderId] = useState<string>(defaultFolderId ?? '');
  const [selectedTemplate, setSelectedTemplate] = useState<MindmapTemplateId>('classic');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(defaultTitle);
      setFolderId(defaultFolderId ?? '');
      setSelectedTemplate('classic');
      setError(null);
      setBusy(false);
    }
  }, [defaultFolderId, defaultTitle, open]);

  if (!open) {
    return null;
  }

  const submitTemplate = async (templateToUse: MindmapTemplateId = selectedTemplate): Promise<void> => {
    if (busy) return;
    const trimmed = title.trim() || defaultTitle;
    setBusy(true);
    setError(null);
    try {
      await onCreateBoard(trimmed, templateToUse, folderId === '' ? null : folderId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create mindmap.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="New mindmap template"
      data-testid="new-board-modal"
    >
      <div className="modal-card modal-card-wide">
        <div className="modal-header">
          <h3>New Mindmap</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="new-board-meta-row">
            <label className="field-label" style={{ flex: 2 }}>
              Title
              <input
                type="text"
                className="text-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void submitTemplate();
                  }
                }}
                data-testid="new-board-title-input"
                autoFocus
              />
            </label>

            <label className="field-label" style={{ flex: 1 }}>
              Folder
              <select
                className="select-input"
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                data-testid="new-board-folder-select"
              >
                <option value="">No folder</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="field-label">
            Choose a Style Template
            <div className="template-grid" role="radiogroup" aria-label="Mindmap templates">
              {MINDMAP_TEMPLATES.map((tpl) => {
                const isSelected = selectedTemplate === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    className={`template-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedTemplate(tpl.id)}
                    onDoubleClick={() => void submitTemplate(tpl.id)}
                    data-testid={`template-card-${tpl.id}`}
                  >
                    <div className="template-preview-frame">
                      <TemplatePreviewArtwork templateId={tpl.id} />
                    </div>
                    <div className="template-card-head">
                      <span className="template-card-title">{tpl.name}</span>
                      <span className="template-card-badge">{tpl.badge}</span>
                    </div>
                    <div className="template-card-desc">{tpl.description}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {error !== null && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="text-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="text-btn primary"
            disabled={busy}
            onClick={() => void submitTemplate()}
            data-testid="new-board-create-submit"
          >
            {busy ? 'Creating...' : 'Create Mindmap'}
          </button>
        </div>
      </div>
    </div>
  );
}
