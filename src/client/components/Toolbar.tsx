import {
  Archive,
  Circle,
  Diamond,
  Download,
  FileText,
  GitBranch,
  Hand,
  ImagePlus,
  Keyboard,
  Maximize2,
  Monitor,
  Moon,
  MousePointer,
  MoveUpRight,
  Pencil,
  Redo2,
  Square,
  Sun,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useMemo, useRef } from 'react';
import type { ThemePreference } from '../../shared/schema.ts';
import type { WorkspaceToolPointer } from '../editor/MindmapCanvas.tsx';
import { detectShortcutPlatform } from '../state/platformShortcuts.ts';

interface ToolbarProps {
  themePreference: ThemePreference;
  activeTool: WorkspaceToolPointer;
  hasActiveBoard: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onSelectTool: (pointer: WorkspaceToolPointer) => void;
  onUploadCanvasImage: (file: File) => void;
  onSelectTheme: (next: ThemePreference) => void;
  onOpenMarkdownImport: () => void;
  onOpenMermaidImport: () => void;
  onOpenBackup: () => void;
  onOpenExport: () => void;
  onOpenShortcuts: () => void;
}

const TOOL_BUTTONS: ReadonlyArray<{
  pointer: WorkspaceToolPointer;
  label: string;
  Icon: typeof MousePointer;
}> = [
  { pointer: 'selection', label: 'Select (Esc)', Icon: MousePointer },
  { pointer: 'hand', label: 'Pan (Space+Drag)', Icon: Hand },
  { pointer: 'rectangle', label: 'Rectangle', Icon: Square },
  { pointer: 'ellipse', label: 'Ellipse', Icon: Circle },
  { pointer: 'diamond', label: 'Diamond', Icon: Diamond },
  { pointer: 'straight', label: 'Arrow Connector', Icon: MoveUpRight },
  { pointer: 'text', label: 'Text Box', Icon: Type },
  { pointer: 'freehand', label: 'Freehand Pen', Icon: Pencil },
];

export function Toolbar({
  themePreference,
  activeTool,
  hasActiveBoard,
  onUndo,
  onRedo,
  onZoomIn,
  onZoomOut,
  onFitView,
  onSelectTool,
  onUploadCanvasImage,
  onSelectTheme,
  onOpenMarkdownImport,
  onOpenMermaidImport,
  onOpenBackup,
  onOpenExport,
  onOpenShortcuts,
}: ToolbarProps) {
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const shortcutPlatform = useMemo(() => detectShortcutPlatform(), []);
  const undoTooltip = shortcutPlatform === 'mac' ? 'Undo (⌘Z)' : 'Undo (Ctrl+Z)';
  const redoTooltip = shortcutPlatform === 'mac' ? 'Redo (⇧⌘Z)' : 'Redo (Ctrl+Shift+Z)';

  return (
    <div className="app-header-center" role="toolbar" aria-label="Workspace actions">
      <div className="toolbar-group" role="group" aria-label="Canvas drawing tools">
        {TOOL_BUTTONS.map(({ pointer, label, Icon }) => (
          <button
            key={pointer}
            type="button"
            className={`icon-btn ${activeTool === pointer ? 'active' : ''}`}
            title={label}
            aria-label={label}
            disabled={!hasActiveBoard}
            onClick={() => onSelectTool(pointer)}
            data-testid={`tool-${pointer}`}
          >
            <Icon size={14} />
          </button>
        ))}
        <button
          type="button"
          className="icon-btn"
          title="Insert local image (PNG/JPEG/WebP)"
          aria-label="Insert Image"
          disabled={!hasActiveBoard}
          onClick={() => imageInputRef.current?.click()}
          data-testid="tool-insert-image"
        >
          <ImagePlus size={14} />
        </button>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file !== undefined) {
              onUploadCanvasImage(file);
            }
            e.target.value = '';
          }}
          data-testid="canvas-image-file-input"
        />
      </div>

      <div className="toolbar-group">
        <button
          type="button"
          className="icon-btn"
          title={undoTooltip}
          aria-label="Undo"
          disabled={!hasActiveBoard}
          onClick={onUndo}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title={redoTooltip}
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
          onClick={onOpenMermaidImport}
          data-testid="open-mermaid-import-btn"
        >
          <GitBranch size={14} />
          Mermaid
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
