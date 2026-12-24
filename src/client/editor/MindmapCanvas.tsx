import { Board, Wrapper, type BoardChangeData, useBoard } from '@plait-board/react-board';
import { BoardCreationMode, setCreationMode, type CommonImageItem } from '@plait/common';
import {
  BoardTransforms,
  getSelectedElements,
  PlaitBoard,
  PlaitHistoryBoard,
  PlaitPointerType,
  ThemeColorMode,
  Transforms,
  type PlaitElement,
  type PlaitPlugin,
  type Viewport,
} from '@plait/core';
import { ArrowLineShape, BasicShapes, DrawTransforms, PlaitDrawElement, withDraw } from '@plait/draw';
import type { MindLayoutType } from '@plait/layouts';
import {
  getSelectedMindElements,
  MindElement as MindElementHelper,
  MindTransforms,
  PlaitMind,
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
  type PlaitCanvasElement,
} from '../../shared/schema.ts';
import { apiClient } from '../api/client.ts';
import type { ResolvedTheme } from '../state/useThemePreference.ts';
import { FREEHAND_POINTER, isFreehandElement, withFreehand } from './freehandPlugin.ts';
import { createLocalMindmapGuardPlugin } from './mindmapGuardPlugin.ts';

export type WorkspaceToolPointer =
  | 'selection'
  | 'hand'
  | 'rectangle'
  | 'ellipse'
  | 'diamond'
  | 'text'
  | 'straight'
  | 'freehand';

export interface WorkspaceSelectionState {
  mindNode: MindElement | null;
  drawElement: PlaitCanvasElement | null;
}

export interface MindmapEditorController {
  zoomIn: () => void;
  zoomOut: () => void;
  fitView: () => void;
  undo: () => void;
  redo: () => void;
  setToolPointer: (pointer: WorkspaceToolPointer) => void;
  setLayout: (layout: MindLayoutType) => void;
  setNodeShape: (shape: 'round-rectangle' | 'underline') => void;
  setBranchShape: (branchShape: 'bight' | 'polyline') => void;
  toggleEmoji: (emojiName: string) => void;
  setNodeColor: (preset: MindmapNodeColorPreset) => void;
  setNodeLink: (rawUrl: string) => { ok: boolean; error?: string };
  setNodeImage: (file: File) => Promise<void>;
  removeNodeImage: () => void;
  insertCanvasImage: (file: File) => Promise<void>;
  setDrawStyle: (options: {
    colorPreset?: MindmapNodeColorPreset;
    strokeWidth?: number;
    strokeStyle?: 'solid' | 'dashed' | 'dotted';
    arrowShape?: 'straight' | 'curve' | 'elbow';
  }) => void;
  insertChildSubtree: (nodes: MindElement[], targetNodeId: string | null) => void;
  insertDiagramElements: (elements: PlaitCanvasElement[]) => void;
  getBoardHostSvg: () => SVGSVGElement | null;
  getCurrentDocument: () => BoardDocument;
  getResolvedTheme: () => ResolvedTheme;
}

interface MindmapCanvasProps {
  boardRecord: BoardRecord;
  resolvedTheme: ResolvedTheme;
  onDocumentChange: (doc: BoardDocument) => void;
  onSelectionChange: (selection: WorkspaceSelectionState) => void;
  onPointerChange: (pointer: WorkspaceToolPointer) => void;
  onWarning: (message: string) => void;
  onTriggerInsertImage?: () => void;
  onOpenShortcuts?: () => void;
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

function stripNullProperties(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripNullProperties);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== null && v !== undefined) {
        if (k === 'rightNodeCount' && typeof v === 'number' && Number.isFinite(v)) {
          out[k] = Math.max(0, Math.ceil(v));
        } else {
          out[k] = stripNullProperties(v);
        }
      }
    }
    return out;
  }
  return value;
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

function toNormalizedPointer(rawPointer: string): WorkspaceToolPointer {
  switch (rawPointer) {
    case PlaitPointerType.hand:
      return 'hand';
    case BasicShapes.rectangle:
      return 'rectangle';
    case BasicShapes.ellipse:
      return 'ellipse';
    case BasicShapes.diamond:
      return 'diamond';
    case BasicShapes.text:
      return 'text';
    case ArrowLineShape.straight:
      return 'straight';
    case FREEHAND_POINTER:
      return 'freehand';
    default:
      return 'selection';
  }
}

async function uploadImageFileForPlait(file: File, maxWidth: number): Promise<CommonImageItem> {
  const uploaded = await apiClient.uploadAsset(file);
  const scale = uploaded.width > maxWidth ? maxWidth / uploaded.width : 1;
  return {
    url: uploaded.url,
    width: Math.max(24, Math.round(uploaded.width * scale)),
    height: Math.max(24, Math.round(uploaded.height * scale)),
  };
}

function readSelectionState(board: PlaitBoard): WorkspaceSelectionState {
  const selectedMind = getSelectedMindElements(board)[0] ?? null;
  if (selectedMind !== null) {
    return {
      mindNode: selectedMind as unknown as MindElement,
      drawElement: null,
    };
  }
  const allSelected = getSelectedElements(board);
  const selectedDraw = allSelected.find(
    (el) => PlaitDrawElement.isDrawElement(el) || isFreehandElement(el),
  );
  return {
    mindNode: null,
    drawElement: selectedDraw !== undefined ? (selectedDraw as unknown as PlaitCanvasElement) : null,
  };
}

function BoardControllerBridge({
  boardRecord,
  resolvedTheme,
  boardRef,
  onPointerChange,
  onControllerReady,
  onWarning,
}: {
  boardRecord: BoardRecord;
  resolvedTheme: ResolvedTheme;
  boardRef: MutableRefObject<PlaitBoard | null>;
  onPointerChange: (pointer: WorkspaceToolPointer) => void;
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
      setToolPointer: (pointer) => {
        const isDrawingTool = pointer !== 'selection' && pointer !== 'hand';
        if (isDrawingTool) {
          setCreationMode(board, BoardCreationMode.drawing);
        } else {
          setCreationMode(board, undefined as unknown as BoardCreationMode);
        }
        BoardTransforms.updatePointerType(board, pointer);
        onPointerChange(pointer);
      },
      setLayout: (layout) => {
        const selected = getSelectedMindElements(board)[0];
        const target =
          selected ??
          (board.children.find((el) => PlaitMind.isMind(el)) as MindElement | undefined);
        if (!target) {
          return;
        }
        const path = PlaitBoard.findPath(board, target);
        const patch: Record<string, unknown> = { layout };
        if (layout === 'standard' && Array.isArray(target.children)) {
          patch.rightNodeCount = Math.ceil(target.children.length / 2);
        }
        Transforms.setNode(board, patch as Partial<PlaitElement>, path);
      },
      setNodeShape: (shape) => {
        const selected = getSelectedMindElements(board)[0];
        if (!selected) {
          onWarning('Select a mindmap node first to change shape.');
          return;
        }
        const path = PlaitBoard.findPath(board, selected);
        Transforms.setNode(board, { shape } as Partial<PlaitElement>, path);
      },
      setBranchShape: (branchShape) => {
        const selected = getSelectedMindElements(board)[0];
        const target =
          selected ??
          (board.children.find((el) => PlaitMind.isMind(el)) as MindElement | undefined);
        if (!target) {
          return;
        }
        const path = PlaitBoard.findPath(board, target);
        Transforms.setNode(board, { branchShape } as Partial<PlaitElement>, path);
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
            branchColor: colors.strokeColor,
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
      setNodeImage: async (file) => {
        const selected = getSelectedMindElements(board)[0];
        if (!selected) {
          onWarning('Select a mindmap node first to attach an image.');
          return;
        }
        try {
          const imageItem = await uploadImageFileForPlait(file, 220);
          MindTransforms.setImage(board, selected, imageItem);
        } catch (err) {
          onWarning(err instanceof Error ? err.message : 'Failed to upload node image.');
        }
      },
      removeNodeImage: () => {
        const selected = getSelectedMindElements(board)[0];
        if (!selected || !selected.data.image) {
          return;
        }
        const path = PlaitBoard.findPath(board, selected);
        const nextData = { ...selected.data } as Record<string, unknown>;
        delete nextData.image;
        Transforms.setNode(board, { data: nextData } as unknown as Partial<PlaitElement>, path);
      },
      insertCanvasImage: async (file) => {
        try {
          const imageItem = await uploadImageFileForPlait(file, 420);
          DrawTransforms.insertImage(board, imageItem);
          setCreationMode(board, undefined as unknown as BoardCreationMode);
          BoardTransforms.updatePointerType(board, PlaitPointerType.selection);
          onPointerChange('selection');
        } catch (err) {
          onWarning(err instanceof Error ? err.message : 'Failed to upload canvas image.');
        }
      },
      setDrawStyle: (options) => {
        const targets = getSelectedElements(board).filter(
          (el) => PlaitDrawElement.isDrawElement(el) || isFreehandElement(el),
        );
        if (targets.length === 0) {
          return;
        }
        const palette =
          resolvedThemeRef.current === 'dark' ? DARK_NODE_COLOR_MAP : NODE_COLOR_MAP;

        for (const el of targets) {
          const path = PlaitBoard.findPath(board, el);
          const patch: Record<string, unknown> = {};
          if (options.colorPreset !== undefined) {
            const colors = palette[options.colorPreset];
            if (isFreehandElement(el) || PlaitDrawElement.isLine(el)) {
              patch.strokeColor = colors.strokeColor;
            } else {
              patch.fill = colors.fill;
              patch.strokeColor = colors.strokeColor;
            }
          }
          if (options.strokeWidth !== undefined) {
            patch.strokeWidth = options.strokeWidth;
          }
          if (options.strokeStyle !== undefined) {
            patch.strokeStyle = options.strokeStyle;
          }
          if (options.arrowShape !== undefined && PlaitDrawElement.isArrowLine(el)) {
            patch.shape = options.arrowShape;
          }
          Transforms.setNode(board, patch as Partial<PlaitElement>, path);
        }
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
          (board.children.find((el) => PlaitMind.isMind(el)) as unknown as MindElement | undefined) ??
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
      insertDiagramElements: (elements) => {
        if (elements.length === 0) {
          return;
        }
        for (const el of elements) {
          Transforms.insertNode(
            board,
            el as unknown as PlaitElement,
            [board.children.length],
          );
        }
        requestAnimationFrame(() => {
          PlaitHistoryBoard.withoutSaving(board, () => {
            BoardTransforms.fitViewport(board);
          });
        });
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
          schemaVersion: 2,
          elements: stripNullProperties(
            structuredClone(board.children),
          ) as unknown as PlaitCanvasElement[],
        };
      },
      getResolvedTheme: () => resolvedThemeRef.current,
    };

    onControllerReady(controller);
    return () => {
      onControllerReady(null);
    };
  }, [board, boardRecord.id, onControllerReady, onPointerChange, onWarning]);

  return null;
}

export function MindmapCanvas({
  boardRecord,
  resolvedTheme,
  onDocumentChange,
  onSelectionChange,
  onPointerChange,
  onWarning,
  onTriggerInsertImage,
  onOpenShortcuts,
  onControllerReady,
}: MindmapCanvasProps) {
  const boardRef = useRef<PlaitBoard | null>(null);
  const shortcutHandlersRef = useRef({ onTriggerInsertImage, onOpenShortcuts });
  shortcutHandlersRef.current = { onTriggerInsertImage, onOpenShortcuts };
  const initialElements = useMemo(
    () => structuredClone(boardRecord.document.elements) as unknown as PlaitElement[],
    // Keyed cleanly on boardRecord.id; App remounts via reloadEpoch when explicitly reloading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boardRecord.id],
  );
  const initialViewport = useMemo(() => readStoredViewport(boardRecord.id), [boardRecord.id]);
  const initialTheme = useMemo(
    () => ({
      themeColorMode: resolvedTheme === 'dark' ? ThemeColorMode.dark : ThemeColorMode.default,
    }),
    // Capture initial mount theme; live updates flow via BoardTransforms.updateThemeColor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boardRecord.id],
  );

  const plugins = useMemo<PlaitPlugin[]>(() => {
    return [
      withMind,
      withDraw,
      withFreehand,
      createLocalMindmapGuardPlugin({
        onWarning,
        onUploadAsset: async (file) => {
          try {
            return await uploadImageFileForPlait(file, 320);
          } catch (err) {
            onWarning(err instanceof Error ? err.message : 'Failed to store image locally.');
            return null;
          }
        },
        onPointerSynced: (rawPtr) => {
          onPointerChange(toNormalizedPointer(rawPtr));
        },
        onTriggerInsertImage: () => {
          shortcutHandlersRef.current.onTriggerInsertImage?.();
        },
        onOpenShortcuts: () => {
          shortcutHandlersRef.current.onOpenShortcuts?.();
        },
      }),
    ];
  }, [onPointerChange, onWarning]);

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
            onSelectionChange(readSelectionState(boardRef.current));
          } else {
            onSelectionChange({ mindNode: null, drawElement: null });
          }
        }}
        onChange={(data: BoardChangeData) => {
          if (boardRef.current !== null) {
            onSelectionChange(readSelectionState(boardRef.current));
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
            schemaVersion: 2,
            elements: stripNullProperties(
              structuredClone(data.children),
            ) as unknown as PlaitCanvasElement[],
          };
          const parsed = BoardDocumentSchema.safeParse(candidate);
          if (parsed.success) {
            onDocumentChange(parsed.data);
          } else {
            onWarning('Latest edit could not be saved because it is invalid.');
          }
        }}
      >
        <BoardControllerBridge
          boardRecord={boardRecord}
          resolvedTheme={resolvedTheme}
          boardRef={boardRef}
          onPointerChange={onPointerChange}
          onControllerReady={onControllerReady}
          onWarning={onWarning}
        />
        <Board />
      </Wrapper>
    </div>
  );
}
