import { X } from 'lucide-react';

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: ReadonlyArray<{ keys: string; description: string }> = [
  { keys: 'Tab', description: 'Insert child mindmap node under selected node' },
  { keys: 'Enter', description: 'Insert sibling mindmap node (or confirm text edit)' },
  { keys: 'Shift + Enter', description: 'Insert line break inside node/shape text' },
  { keys: 'Double-Click / Space', description: 'Edit node/shape text or Hold Space + Drag to pan' },
  { keys: 'Esc', description: 'Return active drawing tool to Select pointer' },
  { keys: 'Cmd / Ctrl + V', description: 'Paste sanitized text, elements, or local PNG/JPEG/WebP image' },
  { keys: 'Cmd / Ctrl + Wheel', description: 'Zoom in / out smoothly' },
  { keys: 'Cmd / Ctrl + Z / Shift+Z', description: 'Undo / Redo (up to 100 steps per session)' },
  { keys: 'Delete / Backspace', description: 'Delete selected nodes, shapes, arrows, images, or strokes' },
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
