import { X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  detectShortcutPlatform,
  getPlatformLabel,
  getShortcutsForPlatform,
  type ShortcutItem,
  type ShortcutPlatform,
} from '../state/platformShortcuts.ts';

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

const CATEGORIES: ReadonlyArray<ShortcutItem['category']> = [
  'Mindmap & Canvas',
  'Edit & Clipboard',
  'View & Zoom',
];

export function ShortcutModal({ open, onClose }: ShortcutModalProps) {
  const detectedPlatform = useMemo(() => detectShortcutPlatform(), []);
  const [platform, setPlatform] = useState<ShortcutPlatform>(detectedPlatform);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    setPlatform(detectShortcutPlatform());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, open]);

  if (!open) {
    return null;
  }

  const shortcuts = getShortcutsForPlatform(platform);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      data-testid="shortcut-modal"
    >
      <div className="modal-card modal-card-wide">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h3>Keyboard Shortcuts</h3>
            <span className="shortcut-detected-pill" data-testid="shortcut-detected-os">
              Auto-detected: {getPlatformLabel(detectedPlatform)}
            </span>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="shortcut-os-tabs" role="group" aria-label="Operating system shortcuts">
          <button
            type="button"
            className={`folder-pill ${platform === 'mac' ? 'active' : ''}`}
            onClick={() => setPlatform('mac')}
            data-testid="shortcut-os-mac"
          >
            macOS (⌘)
          </button>
          <button
            type="button"
            className={`folder-pill ${platform === 'win' ? 'active' : ''}`}
            onClick={() => setPlatform('win')}
            data-testid="shortcut-os-win"
          >
            Windows / Linux (Ctrl)
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {CATEGORIES.map((category) => {
            const items = shortcuts.filter((item) => item.category === category);
            return (
              <div key={category} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="shortcut-section-title">{category}</div>
                <div className="shortcut-grid">
                  {items.map((item) => (
                    <div key={`${category}:${item.keys}`} style={{ display: 'contents' }}>
                      <span className="kbd-chip">{item.keys}</span>
                      <span>{item.description}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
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
