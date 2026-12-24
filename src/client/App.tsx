import { AlertTriangle, MessageSquare, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { serializeBoardOutline } from '../shared/chat.ts';
import type { MindmapTemplateId } from '../shared/limits.ts';
import type { MindElement } from '../shared/schema.ts';
import { BackupModal } from './components/BackupModal.tsx';
import { ChatPanel } from './components/ChatPanel.tsx';
import { DrawFormatPopover } from './components/DrawFormatPopover.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ExportModal, type ExportPreviewResult } from './components/ExportModal.tsx';
import { MarkdownImportModal } from './components/MarkdownImportModal.tsx';
import { MermaidImportModal } from './components/MermaidImportModal.tsx';
import { NewBoardModal } from './components/NewBoardModal.tsx';
import { NodeFormatPopover } from './components/NodeFormatPopover.tsx';
import { ShortcutModal } from './components/ShortcutModal.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { Toolbar } from './components/Toolbar.tsx';
import {
  MindmapCanvas,
  type MindmapEditorController,
  type WorkspaceSelectionState,
  type WorkspaceToolPointer,
} from './editor/MindmapCanvas.tsx';
import { renderBoardToPureSvg } from './export/offscreenRender.tsx';
import { exportPureSvgToPrintPdf } from './export/printPdfExport.ts';
import { exportPureSvgToRaster } from './export/rasterExport.ts';
import { createTabCoordinator } from './state/tabCoordination.ts';
import { useBoardSession, type SaveStatus } from './state/useBoardSession.ts';
import { useThemePreference, type ResolvedTheme } from './state/useThemePreference.ts';

function formatSaveLabel(status: SaveStatus): string {
  switch (status) {
    case 'saving':
      return 'Saving...';
    case 'saved':
      return 'Saved';
    case 'failed':
      return 'Save failed';
    case 'disconnected':
      return 'Server disconnected';
    case 'conflict':
      return 'Conflict detected';
    default:
      return 'Ready';
  }
}

function getNodeLabel(node: MindElement | null): string | null {
  if (node === null) return null;
  const text = node.data.topic.children
    .map((c) => ('url' in c ? c.children.map((l) => l.text).join('') : c.text))
    .join('')
    .trim();
  return text || 'Selected Node';
}

const EMPTY_SELECTION: WorkspaceSelectionState = { mindNode: null, drawElement: null };

export function App() {
  const tabSync = useMemo(() => createTabCoordinator(), []);
  const { preference: themePreference, resolvedTheme, updateThemePreference, refreshThemeFromServer } =
    useThemePreference(tabSync);
  const session = useBoardSession(tabSync);

  const [selection, setSelection] = useState<WorkspaceSelectionState>(EMPTY_SELECTION);
  const [activeTool, setActiveTool] = useState<WorkspaceToolPointer>('selection');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [reloadEpoch, setReloadEpoch] = useState(0);
  const [showMarkdownModal, setShowMarkdownModal] = useState(false);
  const [showMermaidModal, setShowMermaidModal] = useState(false);
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showShortcutModal, setShowShortcutModal] = useState(false);
  const [showChatPanel, setShowChatPanel] = useState(() => {
    try {
      return window.localStorage.getItem('grove.chatPanel.open') === 'true';
    } catch {
      return false;
    }
  });
  const toggleChatPanel = useCallback((next?: boolean): void => {
    setShowChatPanel((prev) => {
      const value = next ?? !prev;
      try {
        window.localStorage.setItem('grove.chatPanel.open', value ? 'true' : 'false');
      } catch {
        // Ignore storage quota/privacy failures.
      }
      return value;
    });
  }, []);
  const [newBoardModalDefaults, setNewBoardModalDefaults] = useState<{
    open: boolean;
    title: string;
    folderId: string | null;
  }>({ open: false, title: 'Board 1', folderId: null });

  const controllerRef = useRef<MindmapEditorController | null>(null);
  const toolbarImageInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showWarningToast = useCallback((message: string): void => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 6000);
  }, []);

  useEffect(() => {
    return tabSync.subscribe((event) => {
      if (event.type === 'board_list_changed') {
        void session.refreshBoardList();
        return;
      }
      if (event.type === 'folder_list_changed') {
        void session.refreshFolderList();
        void session.refreshBoardList();
        return;
      }
      if (event.type === 'theme_changed') {
        void refreshThemeFromServer();
        return;
      }
      if (event.type === 'board_saved') {
        void session.refreshBoardList();
        if (
          session.activeBoard !== null &&
          event.boardId === session.activeBoard.id &&
          event.version > session.activeBoard.version
        ) {
          session.setStaleNotice(
            `Board updated to v${event.version} in another tab. Reload to inspect latest changes before saving.`,
          );
        }
      }
    });
  }, [refreshThemeFromServer, session, tabSync]);

  const handleSelectBoard = useCallback(
    (boardId: string): void => {
      setSelection(EMPTY_SELECTION);
      setActiveTool('selection');
      void session.selectBoard(boardId);
    },
    [session],
  );

  const handleReloadLatest = useCallback(async (): Promise<void> => {
    await session.reloadLatest();
    setSelection(EMPTY_SELECTION);
    setActiveTool('selection');
    setReloadEpoch((prev) => prev + 1);
  }, [session]);

  const buildExportArtifact = useCallback(
    async (targetTheme: ResolvedTheme, transparent: boolean) => {
      const snapshot =
        controllerRef.current?.getCurrentDocument() ??
        session.draftDocRef.current ??
        session.activeBoard?.document;
      if (snapshot === undefined) {
        throw new Error('No active board to export.');
      }
      return renderBoardToPureSvg({
        liveHostSvg: controllerRef.current?.getBoardHostSvg() ?? null,
        currentTheme: resolvedTheme,
        targetTheme,
        transparent,
        documentSnapshot: snapshot,
      });
    },
    [resolvedTheme, session.activeBoard?.document, session.draftDocRef],
  );

  const handleBuildPreviewSvg = useCallback(
    async ({
      targetTheme,
      transparent,
    }: {
      targetTheme: ResolvedTheme;
      transparent: boolean;
    }): Promise<ExportPreviewResult> => {
      const artifact = await buildExportArtifact(targetTheme, transparent);
      return {
        svgString: artifact.svgString,
        backgroundHex: artifact.backgroundHex,
        warnings: artifact.warnings,
      };
    },
    [buildExportArtifact],
  );

  const handleExportRaster = useCallback(
    async (options: {
      format: 'png' | 'jpeg';
      targetTheme: ResolvedTheme;
      transparent: boolean;
      filename: string;
    }) => {
      const artifact = await buildExportArtifact(options.targetTheme, options.transparent);
      const rasterRes = await exportPureSvgToRaster({
        svgString: artifact.svgString,
        svgWidth: artifact.width,
        svgHeight: artifact.height,
        format: options.format,
        transparent: options.transparent,
        backgroundHex: artifact.backgroundHex,
        filename: options.filename,
      });
      return {
        warnings: [...artifact.warnings, ...rasterRes.warnings],
        cancelled: rasterRes.cancelled,
      };
    },
    [buildExportArtifact],
  );

  const handleExportPdf = useCallback(
    async (options: { targetTheme: ResolvedTheme; filename: string }) => {
      const artifact = await buildExportArtifact(options.targetTheme, false);
      const pdfRes = exportPureSvgToPrintPdf({
        svgString: artifact.svgString,
        svgWidth: artifact.width,
        svgHeight: artifact.height,
        backgroundHex: artifact.backgroundHex,
      });
      return {
        warnings: [...artifact.warnings, ...pdfRes.warnings],
      };
    },
    [buildExportArtifact],
  );

  const currentDocSnapshot =
    controllerRef.current?.getCurrentDocument() ??
    session.draftDocRef.current ??
    session.activeBoard?.document ??
    null;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-left">
          <div className="app-brand">Grove</div>
          {session.activeBoard !== null && (
            <span className="board-title-badge" title={session.activeBoard.title}>
              {session.activeBoard.title}
            </span>
          )}
          <span
            className="save-status-pill"
            data-status={session.saveStatus}
            data-testid="save-status-pill"
          >
            {formatSaveLabel(session.saveStatus)}
          </span>
        </div>

        <Toolbar
          themePreference={themePreference}
          activeTool={activeTool}
          hasActiveBoard={session.activeBoard !== null}
          imageInputRef={toolbarImageInputRef}
          onUndo={() => controllerRef.current?.undo()}
          onRedo={() => controllerRef.current?.redo()}
          onZoomIn={() => controllerRef.current?.zoomIn()}
          onZoomOut={() => controllerRef.current?.zoomOut()}
          onFitView={() => controllerRef.current?.fitView()}
          onSelectTool={(ptr) => controllerRef.current?.setToolPointer(ptr)}
          onUploadCanvasImage={(file) => void controllerRef.current?.insertCanvasImage(file)}
          onSelectTheme={(next) => void updateThemePreference(next)}
          onOpenMarkdownImport={() => setShowMarkdownModal(true)}
          onOpenMermaidImport={() => setShowMermaidModal(true)}
          onOpenBackup={() => setShowBackupModal(true)}
          onOpenExport={() => setShowExportModal(true)}
          onOpenShortcuts={() => setShowShortcutModal(true)}
        />

        <div className="app-header-right">
          <button
            type="button"
            className={`text-btn${showChatPanel ? ' primary' : ''}`}
            onClick={() => toggleChatPanel()}
            data-testid="toggle-chat-panel-btn"
          >
            <MessageSquare size={14} />
            Chat
          </button>
          {(session.saveStatus === 'failed' || session.saveStatus === 'disconnected') && (
            <button
              type="button"
              className="text-btn danger"
              onClick={() => session.downloadEmergencyJson()}
              data-testid="emergency-json-btn"
            >
              Download .json
            </button>
          )}
        </div>
      </header>

      {session.conflict !== null && (
        <div className="alert-banner error" role="alert" data-testid="conflict-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} />
            Revision conflict: server holds v{session.conflict.currentVersion}. Choose how to
            resolve your unsaved local edits:
          </span>
          <div className="alert-banner-actions">
            <button
              type="button"
              className="text-btn"
              onClick={() => void handleReloadLatest()}
              data-testid="conflict-reload-btn"
            >
              Reload Latest
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => void session.saveDraftAsCopy()}
              data-testid="conflict-copy-btn"
            >
              Save as Copy
            </button>
            <button
              type="button"
              className="text-btn primary"
              onClick={() => void session.overwriteWithLocalDraft()}
              data-testid="conflict-overwrite-btn"
            >
              Overwrite with Local
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => session.downloadEmergencyJson()}
            >
              Download .json
            </button>
          </div>
        </div>
      )}

      {session.deletedBoardRecovery && session.conflict === null && (
        <div className="alert-banner error" role="alert" data-testid="deleted-board-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} />
            This board was deleted on the server (`404`). Recover your unsaved edits:
          </span>
          <div className="alert-banner-actions">
            <button
              type="button"
              className="text-btn primary"
              onClick={() => void session.saveDraftAsNewBoard()}
              data-testid="deleted-save-new-btn"
            >
              Save as New Board
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => session.downloadEmergencyJson()}
              data-testid="deleted-download-json-btn"
            >
              Download .json
            </button>
          </div>
        </div>
      )}

      {session.staleNotice !== null && session.conflict === null && !session.deletedBoardRecovery && (
        <div className="alert-banner" role="status" data-testid="stale-tab-banner">
          <span>{session.staleNotice}</span>
          <div className="alert-banner-actions">
            <button
              type="button"
              className="text-btn"
              onClick={() => void handleReloadLatest()}
            >
              <RefreshCw size={13} />
              Reload Latest
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Dismiss"
              onClick={() => session.setStaleNotice(null)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <div className="app-body">
        <Sidebar
          boards={session.boards}
          folders={session.folders}
          activeBoardId={session.activeBoard?.id ?? null}
          onSelectBoard={handleSelectBoard}
          onOpenNewBoardModal={(defaultTitle, defaultFolderId) => {
            setNewBoardModalDefaults({
              open: true,
              title: defaultTitle,
              folderId: defaultFolderId,
            });
          }}
          onRenameBoard={session.renameBoard}
          onUpdateBoardMeta={session.updateBoardMeta}
          onDeleteBoard={async (id) => {
            await session.deleteBoard(id);
            setSelection(EMPTY_SELECTION);
            setActiveTool('selection');
          }}
          onCreateFolder={session.createFolder}
          onDeleteFolder={session.deleteFolder}
          onSearchBoards={session.searchBoards}
        />

        <main className="canvas-workspace">
          {session.loading && (
            <div style={{ padding: 24, color: 'var(--text-secondary)' }}>Loading workspace...</div>
          )}

          {!session.loading && session.activeBoard !== null && (
            <ErrorBoundary
              boardId={session.activeBoard.id}
              boardTitle={session.activeBoard.title}
              getLastValidDocument={() =>
                session.draftDocRef.current ?? session.activeBoard?.document ?? null
              }
              onReset={() => setReloadEpoch((prev) => prev + 1)}
            >
              <MindmapCanvas
                key={`${session.activeBoard.id}:${reloadEpoch}`}
                boardRecord={session.activeBoard}
                resolvedTheme={resolvedTheme}
                onDocumentChange={session.markDocumentEdited}
                onSelectionChange={setSelection}
                onPointerChange={setActiveTool}
                onWarning={showWarningToast}
                onTriggerInsertImage={() => toolbarImageInputRef.current?.click()}
                onOpenShortcuts={() => setShowShortcutModal(true)}
                onControllerReady={(ctrl) => {
                  controllerRef.current = ctrl;
                }}
              />
            </ErrorBoundary>
          )}

          {selection.mindNode !== null && (
            <NodeFormatPopover
              selectedNode={selection.mindNode}
              onSetLayout={(layout) => controllerRef.current?.setLayout(layout)}
              onSetNodeShape={(shape) => controllerRef.current?.setNodeShape(shape)}
              onSetBranchShape={(branchShape) => controllerRef.current?.setBranchShape(branchShape)}
              onToggleEmoji={(emoji) => controllerRef.current?.toggleEmoji(emoji)}
              onSetNodeColor={(preset) => controllerRef.current?.setNodeColor(preset)}
              onSetNodeLink={(url) =>
                controllerRef.current?.setNodeLink(url) ?? {
                  ok: false,
                  error: 'Canvas not ready.',
                }
              }
              onAttachNodeImage={(file) => void controllerRef.current?.setNodeImage(file)}
              onRemoveNodeImage={() => controllerRef.current?.removeNodeImage()}
            />
          )}

          {selection.mindNode === null && selection.drawElement !== null && (
            <DrawFormatPopover
              selectedElement={selection.drawElement}
              onUpdateStyle={(opts) => controllerRef.current?.setDrawStyle(opts)}
            />
          )}

          {toastMessage !== null && (
            <div className="toast-banner" role="status" data-testid="warning-toast">
              <span>{toastMessage}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close notification"
                onClick={() => setToastMessage(null)}
              >
                <X size={14} />
              </button>
            </div>
          )}
        </main>

        <ChatPanel
          open={showChatPanel}
          activeBoardId={session.activeBoard?.id ?? null}
          onClose={() => toggleChatPanel(false)}
          getBoardOutline={() => {
            const doc = session.draftDocRef.current ?? session.activeBoard?.document ?? null;
            return doc !== null ? serializeBoardOutline(doc) : '';
          }}
          onReplaceBoardDocument={async (doc) => {
            const replaced = await session.replaceActiveBoardDocument(doc);
            if (replaced) {
              setSelection(EMPTY_SELECTION);
              setActiveTool('selection');
              setReloadEpoch((prev) => prev + 1);
            }
            return replaced;
          }}
        />
      </div>

      <MarkdownImportModal
        open={showMarkdownModal}
        existingDoc={currentDocSnapshot}
        selectedNodeId={selection.mindNode?.id ?? null}
        selectedNodeTitle={getNodeLabel(selection.mindNode)}
        onClose={() => setShowMarkdownModal(false)}
        onCreateNewBoard={async (title, doc) => {
          await session.createBoard(title, doc);
          setSelection(EMPTY_SELECTION);
        }}
        onInsertSubtree={(nodes, targetId) => {
          controllerRef.current?.insertChildSubtree(nodes, targetId);
        }}
        onShowWarningToast={showWarningToast}
      />

      <MermaidImportModal
        open={showMermaidModal}
        hasActiveBoard={session.activeBoard !== null}
        onClose={() => setShowMermaidModal(false)}
        onCreateNewBoard={async (title, doc) => {
          await session.createBoard(title, doc);
          setSelection(EMPTY_SELECTION);
        }}
        onInsertDiagram={(elements) => {
          controllerRef.current?.insertDiagramElements(elements);
        }}
        onShowWarningToast={showWarningToast}
      />

      <BackupModal
        open={showBackupModal}
        activeBoardId={session.activeBoard?.id ?? null}
        activeBoardTitle={session.activeBoard?.title ?? null}
        onClose={() => setShowBackupModal(false)}
        onBackupImported={async (firstImportedId) => {
          await Promise.all([session.refreshFolderList(), session.refreshBoardList()]);
          if (firstImportedId !== undefined) {
            await session.selectBoard(firstImportedId);
            setSelection(EMPTY_SELECTION);
          }
        }}
      />

      <ExportModal
        open={showExportModal}
        boardTitle={session.activeBoard?.title ?? 'Mindmap'}
        resolvedTheme={resolvedTheme}
        onClose={() => setShowExportModal(false)}
        onBuildPreviewSvg={handleBuildPreviewSvg}
        onExportRaster={handleExportRaster}
        onExportPdf={handleExportPdf}
      />

      <ShortcutModal open={showShortcutModal} onClose={() => setShowShortcutModal(false)} />

      <NewBoardModal
        open={newBoardModalDefaults.open}
        defaultTitle={newBoardModalDefaults.title}
        defaultFolderId={newBoardModalDefaults.folderId}
        folders={session.folders}
        onClose={() => setNewBoardModalDefaults((prev) => ({ ...prev, open: false }))}
        onCreateBoard={async (title, templateId: MindmapTemplateId, folderId) => {
          await session.createBoard(title, undefined, { templateId, folderId });
          setSelection(EMPTY_SELECTION);
          setActiveTool('selection');
        }}
      />
    </div>
  );
}
