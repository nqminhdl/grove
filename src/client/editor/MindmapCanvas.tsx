import { Board, Wrapper, type BoardChangeData, useBoard } from '@plait-board/react-board';
import {
  BoardTransforms,
  PlaitBoard,
  PlaitHistoryBoard,
  ThemeColorMode,
  Transforms,
  type PlaitElement,
  type PlaitPlugin,
  type Viewport,
} from '@plait/core';
import type { MindLayoutType } from '@plait/layouts';
import {
  getSelectedMindElements,
  MindElement as MindElementHelper,
  MindTransforms,
  withMind,
} from '@plait/mind';
import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type { MindmapNodeColorPreset } from '../../shared/limits.ts';
import { validateSafeHttpUrl } from '../../shared/sanitize.ts';
import {
  BoardDocumentSchema,
  type BoardDocument,
  type BoardRecord,
  type MindElement,
} from '../../shared/schema.ts';
import type { ResolvedTheme } from '../state/useThemePreference.ts';
import { createLocalMindmapGuardPlugin } from './mindmapGuardPlugin.ts';

export interface MindmapEditorController {
  zoomIn: () => void;
  zoomOut: () => void;
  fitView: () => void;
  undo: () => void;
  redo: () => void;
  setLayout: (layout: MindLayoutType) => void;
  toggleEmoji: (emojiName: string) => void;
  setNodeColor: (preset: MindmapNodeColorPreset) => void;
  setNodeLink: (rawUrl: string) => { ok: boolean; error?: string };
  insertChildSubtree: (nodes: MindElement[], targetNodeId: string | null) => void;
  getBoardHostSvg: () => SVGSVGElement | null;
  getCurrentDocument: () => BoardDocument;
  getResolvedTheme: () => ResolvedTheme;
}

interface MindmapCanvasProps {
  boardRecord: BoardRecord;
  resolvedTheme: ResolvedTheme;
  onDocumentChange: (doc: BoardDocument) => void;
  onSelectionChange: (selectedNode: MindElement | null) => void;
  onWarning: (message: string) => void;
  onControllerReady: (controller: MindmapEditorController | null) => void;
}

const VIEWPORT_STORAGE_PREFIX = 'local-mindmap-viewport:';

function readStoredViewport(boardId: string): Viewport | undefined {
  try {
    const raw = window.localStorage.getItem(`${VIEWPORT_STORAGE_PREFIX}${boardId}`);
    if (raw === null) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as Partial<Viewport>;
    if (
      typeof parsed.zoom === 'number' &&
      Number.isFinite(parsed.zoom) &&
      typeof parsed.offsetX === 'number' &&
      Number.isFinite(parsed.offsetX) &&
      typeof parsed.offsetY === 'number' &&
      Number.isFinite(parsed.offsetY)
    ) {
      return {
        zoom: parsed.zoom,
        offsetX: parsed.offsetX,
        offsetY: parsed.offsetY,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function writeStoredViewport(boardId: string, viewport: Viewport): void {
  try {
    const next: Viewport = {
      zoom: viewport.zoom,
      offsetX: viewport.offsetX ?? 0,
      offsetY: viewport.offsetY ?? 0,
    };
    window.localStorage.setItem(`${VIEWPORT_STORAGE_PREFIX}${boardId}`, JSON.stringify(next));
  } catch {
    // Ignore localStorage quota failures cleanly.
  }
}

const NODE_COLOR_MAP: Record<
  MindmapNodeColorPreset,
  { fill: string | null; strokeColor: string | null }
> = {
  default: { fill: null, strokeColor: null },
  blue: { fill: '#dbeafe', strokeColor: '#2563eb' },
  green: { fill: '#dcfce7', strokeColor: '#16a34a' },
  amber: { fill: '#fef3c7', strokeColor: '#d97706' },
  purple: { fill: '#f3e8ff', strokeColor: '#9333ea' },
  rose: { fill: '#ffe4e6', strokeColor: '#e11d48' },
};

const DARK_NODE_COLOR_MAP: Record<
  MindmapNodeColorPreset,
  { fill: string | null; strokeColor: string | null }
> = {
  default: { fill: null, strokeColor: null },
  blue: { fill: '#1e3a5f', strokeColor: '#60a5fa' },
  green: { fill: '#14532d', strokeColor: '#4ade80' },
  amber: { fill: '#451a03', strokeColor: '#fbbf24' },
  purple: { fill: '#3b0764', strokeColor: '#c084fc' },
  rose: { fill: '#4c0519', strokeColor: '#fb7185' },
};

function BoardControllerBridge({
  boardRecord,
  resolvedTheme,
  boardRef,
  onControllerReady,
  onWarning,
}: {
  boardRecord: BoardRecord;
  resolvedTheme: ResolvedTheme;
  boardRef: MutableRefObject<PlaitBoard | null>;
  onControllerReady: (controller: MindmapEditorController | null) => void;
  onWarning: (message: string) => void;
}) {
  const board = useBoard();
  const resolvedThemeRef = useRef<ResolvedTheme>(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;

  useEffect(() => {
    boardRef.current = board;
    return () => {
      if (boardRef.current === board) {
        boardRef.current = null;
      }
    };
  }, [board, boardRef]);

  useEffect(() => {
    if (readStoredViewport(boardRecord.id) === undefined) {
      const raf = requestAnimationFrame(() => {
        PlaitHistoryBoard.withoutSaving(board, () => {
          BoardTransforms.fitViewport(board);
        });
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [board, boardRecord.id]);

  useEffect(() => {
    const targetMode =
      resolvedTheme === 'dark' ? ThemeColorMode.dark : ThemeColorMode.default;
    if (board.theme.themeColorMode !== targetMode) {
      PlaitHistoryBoard.withoutSaving(board, () => {
        BoardTransforms.updateThemeColor(board, targetMode);
      });
    }
  }, [board, resolvedTheme]);

  useEffect(() => {
    const controller: MindmapEditorController = {
      zoomIn: () => {
        BoardTransforms.updateZoom(board, Math.min(4, board.viewport.zoom + 0.15));
      },
      zoomOut: () => {
        BoardTransforms.updateZoom(board, Math.max(0.2, board.viewport.zoom - 0.15));
      },
      fitView: () => {
        BoardTransforms.fitViewport(board);
      },
      undo: () => {
        board.undo();
      },
      redo: () => {
        board.redo();
      },
      setLayout: (layout) => {
        const selected = getSelectedMindElements(board)[0];
        const target = selected ?? (board.children[0] as MindElement | undefined);
        if (!target) {
          return;
        }
        const path = PlaitBoard.findPath(board, target);
        Transforms.setNode(board, { layout } as Partial<PlaitElement>, path);
      },
      toggleEmoji: (emojiName) => {
        const selected = getSelectedMindElements(board)[0];
        if (!selected) {
          onWarning('Select a mindmap node first to toggle an emoji.');
          return;
        }
        const currentEmojis = selected.data.emojis ?? [];
        const existing = currentEmojis.find((e) => e.name === emojiName);
        if (existing) {
          MindTransforms.removeEmoji(
            board,
            selected as Parameters<typeof MindTransforms.removeEmoji>[1],
            existing,
          );
        } else {
          MindTransforms.addEmoji(board, selected, { name: emojiName });
        }
      },
      setNodeColor: (preset) => {
        const selected = getSelectedMindElements(board)[0];
        if (!selected) {
          onWarning('Select a mindmap node first to apply a color.');
          return;
        }
        const palette =
          resolvedThemeRef.current === 'dark' ? DARK_NODE_COLOR_MAP : NODE_COLOR_MAP;
        const colors = palette[preset];
        const path = PlaitBoard.findPath(board, selected);
        Transforms.setNode(
          board,
          {
            fill: colors.fill,
            strokeColor: colors.strokeColor,
          } as unknown as Partial<PlaitElement>,
          path,
        );
      },
      setNodeLink: (rawUrl) => {
        const selected = getSelectedMindElements(board)[0];
        if (!selected) {
          return { ok: false, error: 'Select a mindmap node first.' };
        }
        const trimmed = rawUrl.trim();
        const path = PlaitBoard.findPath(board, selected);
        if (trimmed === '') {
          const nextData = { ...selected.data } as Record<string, unknown>;
          delete nextData.link;
          Transforms.setNode(board, { data: nextData } as unknown as Partial<PlaitElement>, path);
          return { ok: true };
        }
        const safeUrl = validateSafeHttpUrl(trimmed);
        if (safeUrl === null) {
          return { ok: false, error: 'Only http:// and https:// links are allowed.' };
        }
        const nextData = {
          ...selected.data,
          link: safeUrl,
        };
        Transforms.setNode(board, { data: nextData } as unknown as Partial<PlaitElement>, path);
        return { ok: true };
      },
      insertChildSubtree: (nodes, targetNodeId) => {
        if (nodes.length === 0) {
          return;
        }
        const findMindTarget = (elements: readonly PlaitElement[]): MindElement | null => {
          for (const el of elements) {
            if (el.id === targetNodeId && MindElementHelper.isMindElement(board, el)) {
              return el as unknown as MindElement;
            }
            if (Array.isArray(el.children)) {
              const nested = findMindTarget(el.children);
              if (nested !== null) {
                return nested;
              }
            }
          }
          return null;
        };

        const targetEl =
          (targetNodeId !== null ? findMindTarget(board.children) : null) ??
          (board.children[0] as unknown as MindElement | undefined) ??
          null;
        if (targetEl === null) {
          return;
        }
        const targetPath = PlaitBoard.findPath(board, targetEl);
        const insertIndex = targetEl.children.length;
        MindTransforms.insertNodes(
          board,
          nodes as unknown as Parameters<typeof MindTransforms.insertNodes>[1],
          [...targetPath, insertIndex],
        );
      },
      getBoardHostSvg: () => {
        try {
          return PlaitBoard.getHost(board);
        } catch {
          return null;
        }
      },
      getCurrentDocument: () => {
        return {
          schemaVersion: 1,
          elements: structuredClone(board.children) as unknown as MindElement[],
        };
      },
      getResolvedTheme: () => resolvedThemeRef.current,
    };

    onControllerReady(controller);
    return () => {
      onControllerReady(null);
    };
  }, [board, boardRecord.id, onControllerReady, onWarning]);

  return null;
}

export function MindmapCanvas({
  boardRecord,
  resolvedTheme,
  onDocumentChange,
  onSelectionChange,
  onWarning,
  onControllerReady,
}: MindmapCanvasProps) {
  const boardRef = useRef<PlaitBoard | null>(null);
  const initialElements = useMemo(
    () => structuredClone(boardRecord.document.elements) as unknown as PlaitElement[],
    // Keyed strictly on boardRecord.id; App remounts on explicit reload or board switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boardRecord.id],
  );
  const initialViewport = useMemo(() => readStoredViewport(boardRecord.id), [boardRecord.id]);
  const initialTheme = useMemo(
    () => ({
      themeColorMode: resolvedTheme === 'dark' ? ThemeColorMode.dark : ThemeColorMode.default,
    }),
    // Only capture mount theme for Wrapper; live updates flow through BoardTransforms.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boardRecord.id],
  );

  const plugins = useMemo<PlaitPlugin[]>(() => {
    return [withMind, createLocalMindmapGuardPlugin(onWarning)];
  }, [onWarning]);

  const handleCanvasClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest('.plait-board-link') as HTMLElement | null;
    if (anchor === null) {
      return;
    }
    const rawUrl = anchor.dataset.url ?? anchor.getAttribute('href') ?? '';
    const safeUrl = validateSafeHttpUrl(rawUrl);
    if (safeUrl !== null) {
      event.preventDefault();
      event.stopPropagation();
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      className="canvas-host"
      onClick={handleCanvasClick}
      data-testid="mindmap-canvas-workspace"
    >
      <Wrapper
        value={initialElements}
        plugins={plugins}
        options={{ readonly: false, hideScrollbar: false }}
        viewport={initialViewport}
        theme={initialTheme}
        onViewportChange={(viewport) => {
          writeStoredViewport(boardRecord.id, viewport);
        }}
        onSelectionChange={() => {
          if (boardRef.current !== null) {
            const selected = getSelectedMindElements(boardRef.current)[0] ?? null;
            onSelectionChange(selected as unknown as MindElement | null);
          } else {
            onSelectionChange(null);
          }
        }}
        onChange={(data: BoardChangeData) => {
          if (boardRef.current !== null) {
            const selected = getSelectedMindElements(boardRef.current)[0] ?? null;
            onSelectionChange(selected as unknown as MindElement | null);
          }

          const ops = data.operations ?? [];
          const hasDocumentMutation =
            ops.length > 0 &&
            !ops.every(
              (op) =>
                op.type === 'set_selection' ||
                op.type === 'set_viewport' ||
                op.type === 'set_theme',
            );

          if (!hasDocumentMutation) {
            return;
          }

          const candidate: BoardDocument = {
            schemaVersion: 1,
            elements: structuredClone(data.children) as unknown as MindElement[],
          };
          const parsed = BoardDocumentSchema.safeParse(candidate);
          if (parsed.success) {
            onDocumentChange(parsed.data);
          }
        }}
      >
        <BoardControllerBridge
          boardRecord={boardRecord}
          resolvedTheme={resolvedTheme}
          boardRef={boardRef}
          onControllerReady={onControllerReady}
          onWarning={onWarning}
        />
        <Board />
      </Wrapper>
    </div>
  );
}
