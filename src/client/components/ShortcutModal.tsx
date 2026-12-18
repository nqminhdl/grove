import { X } from 'lucide-react';

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: ReadonlyArray<{ keys: string; description: string }> = [
  { keys: 'Tab', description: 'Insert child node under selected node' },
  { keys: 'Enter', description: 'Insert sibling node (or confirm text edit)' },
  { keys: 'Shift + Enter', description: 'Insert line break while editing node text' },
  { keys: 'Double-Click / Space', description: 'Edit text (Double-Click) or Hold Space + Drag to pan' },
  { keys: 'Cmd / Ctrl + Wheel', description: 'Zoom in / out smoothly' },
  { keys: 'Cmd / Ctrl + Z', description: 'Undo last edit (up to 100 steps per session)' },
  { keys: 'Cmd / Ctrl + Shift + Z', description: 'Redo' },
  { keys: 'Delete / Backspace', description: 'Remove selected non-root node(s)' },
];

export function ShortcutModal({ open, onClose }: ShortcutModalProps) {
  if (!open) {
    return null;
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
      <div className="modal-card">
        <div className="modal-header">
          <h3>Keyboard Shortcuts</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="shortcut-grid">
            {SHORTCUTS.map((item) => (
              <div key={item.keys} style={{ display: 'contents' }}>
                <span className="kbd-chip">{item.keys}</span>
                <span>{item.description}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="text-btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
