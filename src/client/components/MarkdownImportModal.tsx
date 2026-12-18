import { X } from 'lucide-react';
import { useState } from 'react';
import { MAX_MARKDOWN_INPUT_BYTES } from '../../shared/limits.ts';
import type { BoardDocument, MindElement } from '../../shared/schema.ts';
import {
  convertMarkdownToMindmap,
  MarkdownImportError,
  prepareSubtreeInsertion,
} from '../editor/markdownImport.ts';

interface MarkdownImportModalProps {
  open: boolean;
  existingDoc: BoardDocument | null;
  selectedNodeId: string | null;
  selectedNodeTitle: string | null;
  onClose: () => void;
  onCreateNewBoard: (title: string, doc: BoardDocument) => Promise<void>;
  onInsertSubtree: (nodes: MindElement[], targetNodeId: string | null) => void;
  onShowWarningToast: (message: string) => void;
}

export function MarkdownImportModal({
  open,
  existingDoc,
  selectedNodeId,
  selectedNodeTitle,
  onClose,
  onCreateNewBoard,
  onInsertSubtree,
  onShowWarningToast,
}: MarkdownImportModalProps) {
  const [markdownText, setMarkdownText] = useState('');
  const [mode, setMode] = useState<'new-board' | 'subtree'>(
    existingDoc !== null ? 'subtree' : 'new-board',
  );
  const [boardTitle, setBoardTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [importedSummary, setImportedSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return null;
  }

  const handleFileLoad = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    if (file.size > MAX_MARKDOWN_INPUT_BYTES) {
      setError(`File exceeds ${MAX_MARKDOWN_INPUT_BYTES} byte Markdown input limit.`);
      return;
    }
    const text = await file.text();
    setMarkdownText(text);
    setError(null);
    setWarnings([]);
    setImportedSummary(null);
  };

  const handleImport = async (): Promise<void> => {
    if (busy) return;
    setError(null);
    setWarnings([]);
    setImportedSummary(null);
    setBusy(true);

    try {
      const converted = convertMarkdownToMindmap(markdownText, {
        fallbackRootTitle: boardTitle.trim() || 'Imported Mindmap',
      });

      if (mode === 'subtree' && existingDoc !== null) {
        const prepared = prepareSubtreeInsertion(existingDoc, selectedNodeId, converted);
        onInsertSubtree(prepared.nodesToInsert, selectedNodeId);
        if (converted.warnings.length > 0) {
          setWarnings(converted.warnings);
          setImportedSummary(
            `Inserted ${converted.nodeCount} node(s) under "${selectedNodeTitle ?? 'Root'}" with sanitization warnings.`,
          );
          onShowWarningToast(converted.warnings.join(' '));
        } else {
          onClose();
        }
        return;
      }

      const rootTopicText =
        converted.rootElement.data.topic.children
          .map((c) => ('url' in c ? c.children.map((l) => l.text).join('') : c.text))
          .join('') || 'Imported Mindmap';
      const nextTitle = boardTitle.trim() || rootTopicText.slice(0, 120);
      await onCreateNewBoard(nextTitle, converted.document);

      if (converted.warnings.length > 0) {
        setWarnings(converted.warnings);
        setImportedSummary(
          `Created board "${nextTitle}" (${converted.nodeCount} nodes) with sanitization warnings.`,
        );
        onShowWarningToast(converted.warnings.join(' '));
      } else {
        onClose();
      }
    } catch (err) {
      if (err instanceof MarkdownImportError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Markdown import failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Import Markdown">
      <div className="modal-card">
        <div className="modal-header">
          <h3>Import Markdown to Mindmap</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`text-btn ${mode === 'new-board' ? 'primary' : ''}`}
              onClick={() => setMode('new-board')}
              data-testid="md-mode-new-board"
            >
              New Board
            </button>
            <button
              type="button"
              className={`text-btn ${mode === 'subtree' ? 'primary' : ''}`}
              disabled={existingDoc === null}
              onClick={() => setMode('subtree')}
              data-testid="md-mode-subtree"
            >
              Child Subtree ({selectedNodeTitle ?? 'Root'})
            </button>
          </div>

          {mode === 'new-board' && (
            <label className="field-label">
              Board Title (optional)
              <input
                className="text-input"
                placeholder="Defaults to single top heading or Imported Mindmap"
                value={boardTitle}
                onChange={(e) => setBoardTitle(e.target.value)}
              />
            </label>
          )}

          <label className="field-label">
            Load .md File
            <input
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              onChange={(e) => void handleFileLoad(e.target.files?.[0])}
            />
          </label>

          <label className="field-label">
            Markdown Source (headings and nested bullet lists, max 2 MiB)
            <textarea
              className="text-area"
              placeholder={'# Topic\n## Branch A\n- Item 1\n- Item 2'}
              value={markdownText}
              onChange={(e) => setMarkdownText(e.target.value)}
              data-testid="markdown-import-textarea"
            />
          </label>

          {error !== null && (
            <div className="error-box" data-testid="markdown-import-error">
              {error}
            </div>
          )}

          {importedSummary !== null && (
            <div className="warning-box" data-testid="markdown-import-warnings">
              <strong>{importedSummary}</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {warnings.map((w, idx) => (
                  <li key={`${idx}-${w}`}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="text-btn" onClick={onClose}>
            {importedSummary !== null ? 'Close' : 'Cancel'}
          </button>
          {importedSummary === null && (
            <button
              type="button"
              className="text-btn primary"
              disabled={busy || markdownText.trim().length === 0}
              onClick={() => void handleImport()}
              data-testid="markdown-import-submit"
            >
              {busy ? 'Importing...' : 'Import Mindmap'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
