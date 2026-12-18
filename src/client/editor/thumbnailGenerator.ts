import { isMindCanvasElement, type BoardDocument, type MindElement } from '../../shared/schema.ts';

interface BoxPrimitive {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  stroke: string;
}

interface LinePrimitive {
  kind: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
}

interface PathPrimitive {
  kind: 'path';
  d: string;
  stroke: string;
}

type ThumbnailPrimitive = BoxPrimitive | LinePrimitive | PathPrimitive;

/**
 * Generates an ultra-lightweight vector-only SVG minimap thumbnail (free of `<foreignObject>`,
 * `<script>`, `<style>`, or external URLs) from a `BoardDocument` for sidebar board cards.
 */
export function buildLightweightThumbnailSvg(doc: BoardDocument): string {
  const primitives: ThumbnailPrimitive[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includeRect = (x: number, y: number, w: number, h: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };

  const layoutMindPreview = (
    node: MindElement,
    cx: number,
    cy: number,
    depth: number,
  ): void => {
    const w = depth === 0 ? 48 : 34;
    const h = depth === 0 ? 16 : 11;
    const x = cx - w / 2;
    const y = cy - h / 2;
    includeRect(x, y, w, h);
    primitives.push({
      kind: 'rect',
      x,
      y,
      w,
      h,
      fill: depth === 0 ? '#3b82f6' : '#64748b',
      stroke: 'none',
    });

    const visibleChildren = node.children.slice(0, 6);
    if (visibleChildren.length === 0 || depth >= 2) return;
    const spanY = (visibleChildren.length - 1) * (depth === 0 ? 22 : 13);
    for (let i = 0; i < visibleChildren.length; i += 1) {
      const child = visibleChildren[i]!;
      const nx = cx + (depth === 0 ? 74 : 52);
      const ny = cy - spanY / 2 + i * (depth === 0 ? 22 : 13);
      primitives.push({
        kind: 'line',
        x1: cx + w / 2,
        y1: cy,
        x2: nx - 17,
        y2: ny,
        stroke: '#94a3b8',
      });
      layoutMindPreview(child, nx, ny, depth + 1);
    }
  };

  for (const el of doc.elements.slice(0, 80)) {
    if (isMindCanvasElement(el)) {
      const anchor = el.points?.[0] ?? [0, 0];
      layoutMindPreview(el, anchor[0], anchor[1], 0);
    } else if (el.type === 'geometry' || el.type === 'image' || el.type === 'table' || el.type === 'swimlane') {
      const p0 = el.points[0] ?? [0, 0];
      const p1 = el.points[1] ?? [p0[0] + 60, p0[1] + 30];
      const x = Math.min(p0[0], p1[0]);
      const y = Math.min(p0[1], p1[1]);
      const w = Math.max(8, Math.abs(p1[0] - p0[0]));
      const h = Math.max(8, Math.abs(p1[1] - p0[1]));
      includeRect(x, y, w, h);
      primitives.push({
        kind: 'rect',
        x,
        y,
        w,
        h,
        fill: el.type === 'image' ? '#94a3b8' : 'none',
        stroke: '#3b82f6',
      });
    } else if ((el.type === 'arrow-line' || el.type === 'vector-line' || el.type === 'freehand') && el.points.length >= 2) {
      const pts = el.points.slice(0, 24);
      let d = '';
      for (let i = 0; i < pts.length; i += 1) {
        const pt = pts[i]!;
        includeRect(pt[0], pt[1], 1, 1);
        d += i === 0 ? `M ${Math.round(pt[0])} ${Math.round(pt[1])}` : ` L ${Math.round(pt[0])} ${Math.round(pt[1])}`;
      }
      primitives.push({
        kind: 'path',
        d,
        stroke: '#60a5fa',
      });
    }
  }

  if (!Number.isFinite(minX) || primitives.length === 0) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 68"><rect x="34" y="24" width="52" height="20" rx="4" fill="#3b82f6" /></svg>';
  }

  const pad = 12;
  const vx = Math.floor(minX - pad);
  const vy = Math.floor(minY - pad);
  const vw = Math.max(40, Math.ceil(maxX - minX + pad * 2));
  const vh = Math.max(24, Math.ceil(maxY - minY + pad * 2));

  const body = primitives
    .slice(0, 96)
    .map((p) => {
      if (p.kind === 'rect') {
        return `<rect x="${Math.round(p.x)}" y="${Math.round(p.y)}" width="${Math.round(p.w)}" height="${Math.round(p.h)}" rx="3" fill="${p.fill}" stroke="${p.stroke}" stroke-width="2" />`;
      }
      if (p.kind === 'line') {
        return `<line x1="${Math.round(p.x1)}" y1="${Math.round(p.y1)}" x2="${Math.round(p.x2)}" y2="${Math.round(p.y2)}" stroke="${p.stroke}" stroke-width="1.5" />`;
      }
      return `<path d="${p.d}" fill="none" stroke="${p.stroke}" stroke-width="2" stroke-linecap="round" />`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}">${body}</svg>`;
}
