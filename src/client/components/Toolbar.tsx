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
import { useMemo, useRef, type RefObject } from 'react';
import type { ThemePreference } from '../../shared/schema.ts';
import type { WorkspaceToolPointer } from '../editor/MindmapCanvas.tsx';
import {
  detectShortcutPlatform,
  getToolbarActionShortcuts,
} from '../state/platformShortcuts.ts';

interface ToolbarProps {
  themePreference: ThemePreference;
  activeTool: WorkspaceToolPointer;
  hasActiveBoard: boolean;
  imageInputRef?: RefObject<HTMLInputElement | null>;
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
  Icon: typeof MousePointer;
}> = [
  { pointer: 'selection', Icon: MousePointer },
  { pointer: 'hand', Icon: Hand },
  { pointer: 'rectangle', Icon: Square },
  { pointer: 'ellipse', Icon: Circle },
  { pointer: 'diamond', Icon: Diamond },
  { pointer: 'straight', Icon: MoveUpRight },
  { pointer: 'text', Icon: Type },
  { pointer: 'freehand', Icon: Pencil },
];

function ToolbarTooltip({
  label,
  shortcut,
  alignRight = false,
}: {
  label: string;
  shortcut?: string;
  alignRight?: boolean;
}) {
  return (
    <span
      className={`toolbar-tooltip${alignRight ? ' toolbar-tooltip-right' : ''}`}
      aria-hidden="true"
    >
      <span className="toolbar-tooltip-label">{label}</span>
      {shortcut !== undefined && <kbd className="toolbar-tooltip-kbd">{shortcut}</kbd>}
    </span>
  );
}

export function Toolbar({
  themePreference,
  activeTool,
  hasActiveBoard,
  imageInputRef,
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
  const internalImageInputRef = useRef<HTMLInputElement | null>(null);
  const resolvedImageInputRef = imageInputRef ?? internalImageInputRef;
  const shortcutPlatform = useMemo(() => detectShortcutPlatform(), []);
  const hints = useMemo(() => getToolbarActionShortcuts(shortcutPlatform), [shortcutPlatform]);

  return (
    <div className="app-header-center" role="toolbar" aria-label="Workspace actions">
      <div className="toolbar-group" role="group" aria-label="Canvas drawing tools">
        {TOOL_BUTTONS.map(({ pointer, Icon }) => {
          const hint = hints.tools[pointer];
          return (
            <button
              key={pointer}
              type="button"
              className={`icon-btn ${activeTool === pointer ? 'active' : ''}`}
              aria-label={hint.label}
              aria-keyshortcuts={hint.ariaKeyShortcuts}
              data-shortcut={hint.shortcut}
              disabled={!hasActiveBoard}
              onClick={() => onSelectTool(pointer)}
              data-testid={`tool-${pointer}`}
            >
              <Icon size={14} />
              <ToolbarTooltip label={hint.label} shortcut={hint.shortcut} />
            </button>
          );
        })}
        <button
          type="button"
          className="icon-btn"
          aria-label={hints.insertImage.label}
          aria-keyshortcuts={hints.insertImage.ariaKeyShortcuts}
          data-shortcut={hints.insertImage.shortcut}
          disabled={!hasActiveBoard}
          onClick={() => resolvedImageInputRef.current?.click()}
          data-testid="tool-insert-image"
        >
          <ImagePlus size={14} />
          <ToolbarTooltip
            label={`${hints.insertImage.label} (PNG/JPEG/WebP)`}
            shortcut={hints.insertImage.shortcut}
          />
        </button>
        <input
          ref={resolvedImageInputRef}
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
          aria-label={hints.undo.label}
          aria-keyshortcuts={hints.undo.ariaKeyShortcuts}
          data-shortcut={hints.undo.shortcut}
          disabled={!hasActiveBoard}
          onClick={onUndo}
        >
          <Undo2 size={15} />
          <ToolbarTooltip label={hints.undo.label} shortcut={hints.undo.shortcut} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={hints.redo.label}
          aria-keyshortcuts={hints.redo.ariaKeyShortcuts}
          data-shortcut={hints.redo.shortcut}
          disabled={!hasActiveBoard}
          onClick={onRedo}
        >
          <Redo2 size={15} />
          <ToolbarTooltip label={hints.redo.label} shortcut={hints.redo.shortcut} />
        </button>
      </div>

      <div className="toolbar-group">
        <button
          type="button"
          className="icon-btn"
          aria-label={hints.zoomOut.label}
          aria-keyshortcuts={hints.zoomOut.ariaKeyShortcuts}
          data-shortcut={hints.zoomOut.shortcut}
          disabled={!hasActiveBoard}
          onClick={onZoomOut}
        >
          <ZoomOut size={15} />
          <ToolbarTooltip label={hints.zoomOut.label} shortcut={hints.zoomOut.shortcut} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={hints.fitView.label}
          aria-keyshortcuts={hints.fitView.ariaKeyShortcuts}
          data-shortcut={hints.fitView.shortcut}
          disabled={!hasActiveBoard}
          onClick={onFitView}
        >
          <Maximize2 size={15} />
          <ToolbarTooltip label={hints.fitView.label} shortcut={hints.fitView.shortcut} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={hints.zoomIn.label}
          aria-keyshortcuts={hints.zoomIn.ariaKeyShortcuts}
          data-shortcut={hints.zoomIn.shortcut}
          disabled={!hasActiveBoard}
          onClick={onZoomIn}
        >
          <ZoomIn size={15} />
          <ToolbarTooltip label={hints.zoomIn.label} shortcut={hints.zoomIn.shortcut} />
        </button>
      </div>

      <div className="toolbar-group" role="group" aria-label="Theme mode">
        <button
          type="button"
          className={`icon-btn ${themePreference === 'light' ? 'active' : ''}`}
          aria-label="Light theme"
          data-testid="theme-btn-light"
          onClick={() => onSelectTheme('light')}
        >
          <Sun size={14} />
          Light
          <ToolbarTooltip label="Light theme" />
        </button>
        <button
          type="button"
          className={`icon-btn ${themePreference === 'dark' ? 'active' : ''}`}
          aria-label="Dark theme"
          data-testid="theme-btn-dark"
          onClick={() => onSelectTheme('dark')}
        >
          <Moon size={14} />
          Dark
          <ToolbarTooltip label="Dark theme" />
        </button>
        <button
          type="button"
          className={`icon-btn ${themePreference === 'system' ? 'active' : ''}`}
          aria-label="System theme"
          data-testid="theme-btn-system"
          onClick={() => onSelectTheme('system')}
        >
          <Monitor size={14} />
          System
          <ToolbarTooltip label="System theme" />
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
          aria-label={hints.shortcuts.label}
          aria-keyshortcuts={hints.shortcuts.ariaKeyShortcuts}
          data-shortcut={hints.shortcuts.shortcut}
          onClick={onOpenShortcuts}
        >
          <Keyboard size={15} />
          <ToolbarTooltip
            label={hints.shortcuts.label}
            shortcut={hints.shortcuts.shortcut}
            alignRight
          />
        </button>
      </div>
    </div>
  );
}
