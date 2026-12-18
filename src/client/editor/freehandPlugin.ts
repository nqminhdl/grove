import {
  CommonElementFlavour,
  createActiveGenerator,
  getStrokeLineDash,
  isDrawingMode,
  type StrokeStyle,
} from '@plait/common';
import {
  BoardTransforms,
  createG,
  createPath,
  distanceBetweenPointAndSegments,
  getSelectedElements,
  HIT_DISTANCE_BUFFER,
  idCreator,
  isMainPointer,
  PlaitBoard,
  PlaitPointerType,
  RectangleClient,
  ThemeColorMode,
  toHostPoint,
  toViewBoxPoint,
  Transforms,
  type PlaitElement,
  type PlaitPlugin,
  type PlaitPluginElementContext,
  type Point,
} from '@plait/core';
import { MAX_FREEHAND_POINTS } from '../../shared/limits.ts';
import type { FreehandElement } from '../../shared/schema.ts';

export const FREEHAND_POINTER = 'freehand' as const;

export function isFreehandElement(value: unknown): value is FreehandElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'freehand' &&
    Array.isArray((value as { points?: unknown }).points)
  );
}

/** Builds a smooth quadratic midpoint SVG path string from polyline control points. */
export function buildSmoothFreehandPath(points: readonly Point[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0]!;
    return `M ${p[0]} ${p[1]} L ${p[0] + 0.1} ${p[1] + 0.1}`;
  }
  const first = points[0]!;
  if (points.length === 2) {
    const second = points[1]!;
    return `M ${first[0]} ${first[1]} L ${second[0]} ${second[1]}`;
  }

  let d = `M ${first[0]} ${first[1]}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const curr = points[i]!;
    const next = points[i + 1]!;
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    d += ` Q ${curr[0]} ${curr[1]} ${midX} ${midY}`;
  }
  const last = points[points.length - 1]!;
  d += ` L ${last[0]} ${last[1]}`;
  return d;
}

/** Decimates overly dense pointer streams while preserving stroke endpoints and shape. */
export function downsampleStrokePoints(points: readonly Point[], maxPoints = MAX_FREEHAND_POINTS): Point[] {
  if (points.length <= 2) {
    return points.map((p) => [p[0], p[1]]);
  }
  const filtered: Point[] = [points[0]!];
  const minDistSq = 2.5 * 2.5;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = filtered[filtered.length - 1]!;
    const curr = points[i]!;
    const dx = curr[0] - prev[0];
    const dy = curr[1] - prev[1];
    if (dx * dx + dy * dy >= minDistSq) {
      filtered.push([curr[0], curr[1]]);
    }
  }
  const last = points[points.length - 1]!;
  filtered.push([last[0], last[1]]);

  if (filtered.length <= maxPoints) {
    return filtered;
  }

  const stride = (filtered.length - 1) / (maxPoints - 1);
  const capped: Point[] = [];
  for (let i = 0; i < maxPoints - 1; i += 1) {
    capped.push(filtered[Math.round(i * stride)]!);
  }
  capped.push(last);
  return capped;
}

function getDefaultFreehandStroke(board: PlaitBoard): string {
  return board.theme?.themeColorMode === ThemeColorMode.dark ? '#eef1f7' : '#181c24';
}

function renderFreehandSvgPath(board: PlaitBoard, element: FreehandElement): SVGGElement {
  const g = createG();
  g.classList.add('freehand-stroke-group');
  const d = buildSmoothFreehandPath(element.points);
  const strokeWidth = element.strokeWidth ?? 3;
  const strokeColor = element.strokeColor ?? getDefaultFreehandStroke(board);
  const strokeDash = element.strokeStyle
    ? getStrokeLineDash(element.strokeStyle as StrokeStyle, strokeWidth)
    : undefined;
  const pathEl = createPath();
  pathEl.setAttribute('d', d);
  pathEl.setAttribute('fill', 'none');
  pathEl.setAttribute('stroke', strokeColor);
  pathEl.setAttribute('stroke-width', String(strokeWidth));
  pathEl.setAttribute('stroke-linecap', 'round');
  pathEl.setAttribute('stroke-linejoin', 'round');
  if (strokeDash) {
    pathEl.setAttribute('stroke-dasharray', strokeDash.join(' '));
  }
  if (element.opacity !== undefined) {
    pathEl.setAttribute('opacity', String(element.opacity));
  }
  g.appendChild(pathEl);
  return g;
}

class FreehandComponent extends CommonElementFlavour<FreehandElement, PlaitBoard> {
  private shapeG: SVGGElement | null = null;
  private activeGenerator = this.buildActiveGenerator();

  private buildActiveGenerator() {
    return createActiveGenerator<FreehandElement>(this.board, {
      getRectangle: (el) => RectangleClient.getRectangleByPoints(el.points),
      getStrokeWidth: () => 2,
      getStrokeOpacity: () => 0.85,
      hasResizeHandle: () => false,
    });
  }

  override initialize(): void {
    this.activeGenerator = this.buildActiveGenerator();
    this.redrawShape();
    this.activeGenerator.processDrawing(this.element, PlaitBoard.getActiveHost(this.board), {
      selected: this.selected,
    });
    this.getRef().updateActiveSection = () => {
      this.activeGenerator.processDrawing(this.element, PlaitBoard.getActiveHost(this.board), {
        selected: this.selected,
      });
    };
    super.initialize();
  }

  private redrawShape(): void {
    this.shapeG?.remove();
    this.shapeG = renderFreehandSvgPath(this.board, this.element);
    this.getElementG().appendChild(this.shapeG);
  }

  onContextChanged(
    value: PlaitPluginElementContext<FreehandElement, PlaitBoard>,
    previous: PlaitPluginElementContext<FreehandElement, PlaitBoard>,
  ): void {
    if (value.element !== previous.element || value.hasThemeChanged) {
      this.redrawShape();
      this.activeGenerator.processDrawing(this.element, PlaitBoard.getActiveHost(this.board), {
        selected: this.selected,
      });
    } else if (value.selected !== previous.selected) {
      this.activeGenerator.processDrawing(this.element, PlaitBoard.getActiveHost(this.board), {
        selected: this.selected,
      });
    }
  }

  override destroy(): void {
    super.destroy();
    this.shapeG?.remove();
    this.shapeG = null;
    this.activeGenerator.destroy();
  }
}

/**
 * Plait plugin adding smooth freehand pen strokes (`type: "freehand"`) with selection,
 * bounding-box hit detection, move/delete support, and Light/Dark default stroke colors.
 */
export const withFreehand: PlaitPlugin = (board: PlaitBoard): PlaitBoard => {
  const {
    drawElement,
    getRectangle,
    isHit,
    isRectangleHit,
    isMovable,
    isAlign,
    getDeletedFragment,
    pointerDown,
    pointerMove,
    globalPointerUp,
  } = board;

  let activePoints: Point[] = [];
  let previewG: SVGGElement | null = null;
  let isDrawingStroke = false;

  board.drawElement = (context) => {
    if (isFreehandElement(context.element)) {
      return FreehandComponent;
    }
    return drawElement(context);
  };

  board.getRectangle = (element: PlaitElement) => {
    if (isFreehandElement(element)) {
      return RectangleClient.getRectangleByPoints(element.points);
    }
    return getRectangle(element);
  };

  board.isHit = (element: PlaitElement, point: Point, isStrict?: boolean) => {
    if (isFreehandElement(element)) {
      const tolerance = HIT_DISTANCE_BUFFER + (element.strokeWidth ?? 3) / 2;
      return distanceBetweenPointAndSegments(point, element.points) <= tolerance;
    }
    return isHit(element, point, isStrict);
  };

  board.isRectangleHit = (element: PlaitElement, selection) => {
    if (isFreehandElement(element)) {
      const rect = RectangleClient.getRectangleByPoints(element.points);
      const selectionRect = RectangleClient.getRectangleByPoints([selection.anchor, selection.focus]);
      return RectangleClient.isHit(selectionRect, rect);
    }
    return isRectangleHit(element, selection);
  };

  board.isMovable = (element: PlaitElement) => {
    if (isFreehandElement(element)) {
      return true;
    }
    return isMovable(element);
  };

  board.isAlign = (element: PlaitElement) => {
    if (isFreehandElement(element)) {
      return true;
    }
    return isAlign(element);
  };

  board.getDeletedFragment = (data: PlaitElement[]) => {
    const selectedFreehand = getSelectedElements(board).filter(isFreehandElement);
    if (selectedFreehand.length > 0) {
      data.push(...selectedFreehand);
    }
    return getDeletedFragment(data);
  };

  board.pointerDown = (event: PointerEvent) => {
    if (
      !PlaitBoard.isReadonly(board) &&
      PlaitBoard.isPointer(board, FREEHAND_POINTER) &&
      isDrawingMode(board) &&
      isMainPointer(event)
    ) {
      const pt = toViewBoxPoint(board, toHostPoint(board, event.x, event.y));
      isDrawingStroke = true;
      activePoints = [pt];
      previewG?.remove();
      previewG = renderFreehandSvgPath(board, {
        id: 'preview-freehand',
        type: 'freehand',
        points: [pt, [pt[0] + 0.2, pt[1] + 0.2]],
        strokeWidth: 3,
      });
      PlaitBoard.getElementTopHost(board).appendChild(previewG);
      return;
    }
    pointerDown(event);
  };

  board.pointerMove = (event: PointerEvent) => {
    if (isDrawingStroke) {
      const pt = toViewBoxPoint(board, toHostPoint(board, event.x, event.y));
      activePoints.push(pt);
      previewG?.remove();
      previewG = renderFreehandSvgPath(board, {
        id: 'preview-freehand',
        type: 'freehand',
        points: activePoints,
        strokeWidth: 3,
      });
      PlaitBoard.getElementTopHost(board).appendChild(previewG);
      return;
    }
    pointerMove(event);
  };

  board.globalPointerUp = (event: PointerEvent) => {
    if (isDrawingStroke) {
      isDrawingStroke = false;
      previewG?.remove();
      previewG = null;
      const simplified = downsampleStrokePoints(activePoints);
      activePoints = [];
      if (simplified.length >= 2) {
        const freehandEl: FreehandElement = {
          id: idCreator(),
          type: 'freehand',
          points: simplified,
          strokeWidth: 3,
          strokeStyle: 'solid',
        };
        Transforms.insertNode(board, freehandEl, [board.children.length]);
      } else {
        BoardTransforms.updatePointerType(board, PlaitPointerType.selection);
      }
      return;
    }
    globalPointerUp(event);
  };

  return board;
};
