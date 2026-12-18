import { X } from 'lucide-react';
import { useState } from 'react';
import { MAX_MERMAID_INPUT_BYTES } from '../../shared/limits.ts';
import type { BoardDocument, PlaitCanvasElement } from '../../shared/schema.ts';
import { convertMermaidToPlaitElements, MermaidImportError } from '../editor/mermaidImport.ts';

interface MermaidImportModalProps {
  open: boolean;
  hasActiveBoard: boolean;
  onClose: () => void;
  onCreateNewBoard: (title: string, doc: BoardDocument) => Promise<void>;
  onInsertDiagram: (elements: PlaitCanvasElement[]) => void;
  onShowWarningToast: (message: string) => void;
}

const SAMPLE_MERMAID = [
  'flowchart LR',
  '  A([Start]) --> B{Validated?}',
  '  B -->|Yes| C[(SQLite DB)]',
  '  B -.->|Retry| A',
].join('\n');

export function MermaidImportModal({
  open,
  hasActiveBoard,
  onClose,
  onCreateNewBoard,
  onInsertDiagram,
  onShowWarningToast,
}: MermaidImportModalProps) {
  const [mermaidText, setMermaidText] = useState(SAMPLE_MERMAID);
  const [mode, setMode] = useState<'canvas' | 'new-board'>(hasActiveBoard ? 'canvas' : 'new-board');
  const [boardTitle, setBoardTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [importedSummary, setImportedSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return null;
  }

  const handleImport = async (): Promise<void> => {
    if (busy) return;
    setError(null);
    setWarnings([]);
    setImportedSummary(null);
    setBusy(true);

    try {
      const converted = convertMermaidToPlaitElements(mermaidText);

      if (mode === 'canvas' && hasActiveBoard) {
        onInsertDiagram(converted.elements);
        if (converted.warnings.length > 0) {
          setWarnings(converted.warnings);
          setImportedSummary(
            `Inserted ${converted.elementCount} diagram element(s) with security warnings.`,
          );
          onShowWarningToast(converted.warnings.join(' '));
        } else {
          onClose();
        }
        return;
      }

      const nextTitle = boardTitle.trim() || `Mermaid ${converted.kind === 'mindmap' ? 'Mindmap' : 'Flowchart'}`;
      await onCreateNewBoard(nextTitle, {
        schemaVersion: 2,
        elements: converted.elements,
      });
      if (converted.warnings.length > 0) {
        setWarnings(converted.warnings);
        setImportedSummary(
          `Created "${nextTitle}" (${converted.elementCount} elements) with security warnings.`,
        );
        onShowWarningToast(converted.warnings.join(' '));
      } else {
        onClose();
      }
    } catch (err) {
      if (err instanceof MermaidImportError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Mermaid import failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFileLoad = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    if (file.size > MAX_MERMAID_INPUT_BYTES) {
      setError(`File exceeds ${MAX_MERMAID_INPUT_BYTES} byte Mermaid limit.`);
      return;
    }
    setMermaidText(await file.text());
    setError(null);
    setWarnings([]);
    setImportedSummary(null);
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Import Mermaid">
      <div className="modal-card">
        <div className="modal-header">
          <h3>Import Mermaid Diagram (Offline)</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`text-btn ${mode === 'canvas' ? 'primary' : ''}`}
              disabled={!hasActiveBoard}
              onClick={() => setMode('canvas')}
              data-testid="mmd-mode-canvas"
            >
              Insert into Canvas
            </button>
            <button
              type="button"
              className={`text-btn ${mode === 'new-board' ? 'primary' : ''}`}
              onClick={() => setMode('new-board')}
              data-testid="mmd-mode-new-board"
            >
              New Board
            </button>
          </div>

          {mode === 'new-board' && (
            <label className="field-label">
              Board Title (optional)
              <input
                className="text-input"
                placeholder="Mermaid Flowchart"
                value={boardTitle}
                onChange={(e) => setBoardTitle(e.target.value)}
              />
            </label>
          )}

          <label className="field-label">
            Load .mmd / .mermaid File
            <input
              type="file"
              accept=".mmd,.mermaid,.txt,text/plain"
              onChange={(e) => void handleFileLoad(e.target.files?.[0])}
            />
          </label>

          <label className="field-label">
            Mermaid Syntax (flowchart / graph TD|LR / mindmap, max 512 KiB)
            <textarea
              className="text-area"
              value={mermaidText}
              onChange={(e) => setMermaidText(e.target.value)}
              data-testid="mermaid-import-textarea"
            />
          </label>

          {error !== null && (
            <div className="error-box" data-testid="mermaid-import-error">
              {error}
            </div>
          )}

          {importedSummary !== null && (
            <div className="warning-box" data-testid="mermaid-import-warnings">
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
              disabled={busy || mermaidText.trim().length === 0}
              onClick={() => void handleImport()}
              data-testid="mermaid-import-submit"
            >
              {busy ? 'Converting...' : 'Convert to Diagram'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
