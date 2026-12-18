import {
  Archive,
  Download,
  FileText,
  Keyboard,
  Maximize2,
  Monitor,
  Moon,
  Redo2,
  Sun,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ThemePreference } from '../../shared/schema.ts';

interface ToolbarProps {
  themePreference: ThemePreference;
  hasActiveBoard: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onSelectTheme: (next: ThemePreference) => void;
  onOpenMarkdownImport: () => void;
  onOpenBackup: () => void;
  onOpenExport: () => void;
  onOpenShortcuts: () => void;
}

export function Toolbar({
  themePreference,
  hasActiveBoard,
  onUndo,
  onRedo,
  onZoomIn,
  onZoomOut,
  onFitView,
  onSelectTheme,
  onOpenMarkdownImport,
  onOpenBackup,
  onOpenExport,
  onOpenShortcuts,
}: ToolbarProps) {
  return (
    <div className="app-header-center" role="toolbar" aria-label="Mindmap actions">
      <div className="toolbar-group">
        <button
          type="button"
          className="icon-btn"
          title="Undo (Cmd/Ctrl+Z)"
          aria-label="Undo"
          disabled={!hasActiveBoard}
          onClick={onUndo}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Redo (Cmd/Ctrl+Shift+Z)"
          aria-label="Redo"
          disabled={!hasActiveBoard}
          onClick={onRedo}
        >
          <Redo2 size={15} />
        </button>
      </div>

      <div className="toolbar-group">
        <button
          type="button"
          className="icon-btn"
          title="Zoom Out"
          aria-label="Zoom Out"
          disabled={!hasActiveBoard}
          onClick={onZoomOut}
        >
          <ZoomOut size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Fit Canvas"
          aria-label="Fit Canvas"
          disabled={!hasActiveBoard}
          onClick={onFitView}
        >
          <Maximize2 size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Zoom In"
          aria-label="Zoom In"
          disabled={!hasActiveBoard}
          onClick={onZoomIn}
        >
          <ZoomIn size={15} />
        </button>
      </div>

      <div className="toolbar-group" role="group" aria-label="Theme mode">
        <button
          type="button"
          className={`icon-btn ${themePreference === 'light' ? 'active' : ''}`}
          title="Light theme"
          aria-label="Light theme"
          data-testid="theme-btn-light"
          onClick={() => onSelectTheme('light')}
        >
          <Sun size={14} />
          Light
        </button>
        <button
          type="button"
          className={`icon-btn ${themePreference === 'dark' ? 'active' : ''}`}
          title="Dark theme"
          aria-label="Dark theme"
          data-testid="theme-btn-dark"
          onClick={() => onSelectTheme('dark')}
        >
          <Moon size={14} />
          Dark
        </button>
        <button
          type="button"
          className={`icon-btn ${themePreference === 'system' ? 'active' : ''}`}
          title="System theme"
          aria-label="System theme"
          data-testid="theme-btn-system"
          onClick={() => onSelectTheme('system')}
        >
          <Monitor size={14} />
          System
        </button>
      </div>

      <div className="toolbar-group">
        <button
          type="button"
          className="icon-btn"
          onClick={onOpenMarkdownImport}
          data-testid="open-markdown-import-btn"
        >
          <FileText size={14} />
          Import MD
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onOpenBackup}
          data-testid="open-backup-btn"
        >
          <Archive size={14} />
          Backup
        </button>
        <button
          type="button"
          className="icon-btn"
          disabled={!hasActiveBoard}
          onClick={onOpenExport}
          data-testid="open-export-btn"
        >
          <Download size={14} />
          Export
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Keyboard Shortcuts"
          aria-label="Keyboard Shortcuts"
          onClick={onOpenShortcuts}
        >
          <Keyboard size={15} />
        </button>
      </div>
    </div>
  );
}
