import { MAX_MERMAID_INPUT_BYTES, MAX_NODES_PER_BOARD, MAX_TREE_DEPTH } from '../../shared/limits.ts';
import { sanitizePlainTextOrHtml, type DOMPurifyWindow } from '../../shared/sanitize.ts';
import type {
  DrawArrowLineElement,
  DrawGeometryElement,
  MindElement,
  PlaitCanvasElement,
} from '../../shared/schema.ts';

export class MermaidImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MermaidImportError';
  }
}

export type MermaidDirection = 'TD' | 'TB' | 'LR' | 'RL' | 'BT';

interface ParsedFlowNode {
  key: string;
  label: string;
  shape: string;
  subgraphKey: string | null;
}

interface ParsedFlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  thick: boolean;
  hasArrow: boolean;
}

interface ParsedSubgraph {
  key: string;
  title: string;
}

export interface MermaidImportResult {
  kind: 'flowchart' | 'mindmap';
  elements: PlaitCanvasElement[];
  warnings: string[];
  elementCount: number;
}

function newId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function cleanLabelText(
  raw: string,
  warnings: string[],
  windowLike?: DOMPurifyWindow,
): string {
  const unquoted = raw.trim().replace(/^["'`]|["'`]$/g, '').replace(/<br\s*\/?>/gi, '\n');
  const sanitized = sanitizePlainTextOrHtml(unquoted, windowLike);
  if (sanitized.warnings.length > 0) {
    warnings.push(...sanitized.warnings);
  }
  return sanitized.text.trim() || 'Node';
}

function parseNodeToken(
  rawToken: string,
  currentSubgraph: string | null,
  nodes: Map<string, ParsedFlowNode>,
  warnings: string[],
  windowLike?: DOMPurifyWindow,
): ParsedFlowNode {
  const trimmed = rawToken.trim();
  const patterns: Array<{ re: RegExp; shape: string }> = [
    { re: /^([A-Za-z0-9_.-]+)\[\[(.+)\]\]$/, shape: 'rectangle' },
    { re: /^([A-Za-z0-9_.-]+)\[\((.+)\)\]$/, shape: 'database' },
    { re: /^([A-Za-z0-9_.-]+)\(\((.+)\)\)$/, shape: 'ellipse' },
    { re: /^([A-Za-z0-9_.-]+)\(\[(.+)\]\)$/, shape: 'terminal' },
    { re: /^([A-Za-z0-9_.-]+)\{\{(.+)\}\}$/, shape: 'hexagon' },
    { re: /^([A-Za-z0-9_.-]+)\{(.+)\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.-]+)\[\/(.+)\/\]$/, shape: 'parallelogram' },
    { re: /^([A-Za-z0-9_.-]+)\((.+)\)$/, shape: 'roundRectangle' },
    { re: /^([A-Za-z0-9_.-]+)\[(.+)\]$/, shape: 'rectangle' },
  ];

  for (const { re, shape } of patterns) {
    const match = re.exec(trimmed);
    if (match !== null) {
      const key = match[1]!;
      const label = cleanLabelText(match[2] ?? key, warnings, windowLike);
      const existing = nodes.get(key);
      if (existing !== undefined) {
        existing.label = label;
        existing.shape = shape;
        if (existing.subgraphKey === null && currentSubgraph !== null) {
          existing.subgraphKey = currentSubgraph;
        }
        return existing;
      }
      const created: ParsedFlowNode = {
        key,
        label,
        shape,
        subgraphKey: currentSubgraph,
      };
      nodes.set(key, created);
      return created;
    }
  }

  const keyMatch = /^([A-Za-z0-9_.-]+)/.exec(trimmed);
  const key = keyMatch?.[1] ?? trimmed;
  const existing = nodes.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const created: ParsedFlowNode = {
    key,
    label: cleanLabelText(key, warnings, windowLike),
    shape: 'rectangle',
    subgraphKey: currentSubgraph,
  };
  nodes.set(key, created);
  return created;
}

const EDGE_PATTERN =
  /^\s*(.+?)\s+(?:(-\.->|==>|<-->|-->|---)|--\s+(.+?)\s+(?:-->|-.->|==>|---))\s*(?:\|([^|]+)\|)?\s*(.+?)\s*$/;

function parseMermaidMindmap(
  lines: string[],
  warnings: string[],
  windowLike?: DOMPurifyWindow,
): MindElement {
  const stack: Array<{ indent: number; node: MindElement }> = [];
  let root: MindElement | null = null;
  let count = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const rawLine = lines[i]!;
    if (rawLine.trim().length === 0) continue;
    const indent = rawLine.search(/\S/);
    const token = rawLine.trim();
    const cleanedMatch =
      /^(?:[A-Za-z0-9_.-]+)?(?:\(\((.+)\)\)|\((.+)\)|\[(.+)\]|\{\{(.+)\}\}|\{(.+)\})$/.exec(token);
    const labelRaw =
      cleanedMatch?.[1] ??
      cleanedMatch?.[2] ??
      cleanedMatch?.[3] ??
      cleanedMatch?.[4] ??
      cleanedMatch?.[5] ??
      token;
    const label = cleanLabelText(labelRaw, warnings, windowLike);
    count += 1;
    if (count > MAX_NODES_PER_BOARD) {
      throw new MermaidImportError(`Mermaid mindmap exceeds ${MAX_NODES_PER_BOARD}-node limit.`);
    }

    if (root === null) {
      root = {
        id: newId('mm-root'),
        type: 'mindmap',
        isRoot: true,
        layout: 'standard',
        points: [[0, 0]],
        data: { topic: { type: 'paragraph', children: [{ text: label }] } },
        children: [],
      };
      stack.push({ indent, node: root });
      continue;
    }

    while (stack.length > 1 && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }
    const depth = stack.length + 1;
    if (depth > MAX_TREE_DEPTH) {
      throw new MermaidImportError(`Mermaid mindmap exceeds ${MAX_TREE_DEPTH}-level nesting limit.`);
    }
    const child: MindElement = {
      id: newId('mm-node'),
      type: 'mind_child',
      data: { topic: { type: 'paragraph', children: [{ text: label }] } },
      children: [],
    };
    stack[stack.length - 1]!.node.children.push(child);
    stack.push({ indent, node: child });
  }

  if (root === null) {
    throw new MermaidImportError('Mermaid mindmap contains no topic nodes.');
  }
  return root;
}

function estimateNodeBoxSize(label: string, shape: string): { width: number; height: number } {
  const lines = label.split('\n');
  const longest = Math.max(4, ...lines.map((l) => l.length));
  const width = Math.min(280, Math.max(120, longest * 8.5 + 36));
  const baseHeight = Math.max(48, lines.length * 22 + 24);
  if (shape === 'diamond') {
    return { width: Math.max(width, 148), height: Math.max(baseHeight + 22, 74) };
  }
  return { width, height: baseHeight };
}

function getHandleConnection(
  direction: MermaidDirection,
  role: 'source' | 'target',
): [number, number] {
  if (direction === 'LR') return role === 'source' ? [1, 0.5] : [0, 0.5];
  if (direction === 'RL') return role === 'source' ? [0, 0.5] : [1, 0.5];
  if (direction === 'BT') return role === 'source' ? [0.5, 0] : [0.5, 1];
  return role === 'source' ? [0.5, 1] : [0.5, 0];
}

/**
 * Offline, zero-dependency Mermaid importer supporting `flowchart`/`graph` (`TD/TB/LR/RL/BT`,
 * subgraphs, basic/decision/database/round shapes, labeled/dashed/thick arrows) and `mindmap`
 * trees while sanitizing all text via DOMPurify and zero `<foreignObject>` HTML labels.
 */
export function convertMermaidToPlaitElements(
  rawInput: string,
  options: { originPoint?: [number, number]; windowLike?: DOMPurifyWindow } = {},
): MermaidImportResult {
  if (typeof rawInput !== 'string' || rawInput.trim().length === 0) {
    throw new MermaidImportError('Mermaid input cannot be empty.');
  }
  const bytes = new TextEncoder().encode(rawInput).byteLength;
  if (bytes > MAX_MERMAID_INPUT_BYTES) {
    throw new MermaidImportError(
      `Mermaid input exceeds ${MAX_MERMAID_INPUT_BYTES} byte limit (received ${bytes} bytes).`,
    );
  }

  const warnings: string[] = [];
  const strippedFence = rawInput
    .trim()
    .replace(/^```(?:mermaid)?\s*\r?\n/i, '')
    .replace(/\r?\n```\s*$/i, '');

  const rawLines = strippedFence
    .split(/\r?\n/)
    .map((line) => line.replace(/%%.*$/, ''))
    .filter((line) => line.trim().length > 0);

  if (rawLines.length === 0) {
    throw new MermaidImportError('Mermaid diagram contains no recognizable statements.');
  }

  const header = rawLines[0]!.trim();
  if (/^mindmap\b/i.test(header)) {
    const mindRoot = parseMermaidMindmap(rawLines, warnings, options.windowLike);
    return {
      kind: 'mindmap',
      elements: [mindRoot],
      warnings: Array.from(new Set(warnings)),
      elementCount: 1,
    };
  }

  const headerMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(header);
  if (headerMatch === null && !/^(?:flowchart|graph)\b/i.test(header)) {
    throw new MermaidImportError(
      'Only Mermaid "flowchart", "graph" (TD/TB/LR/RL/BT), and "mindmap" diagrams are supported offline.',
    );
  }
  const direction = ((headerMatch?.[1] ?? 'TD').toUpperCase() as MermaidDirection);

  const nodes = new Map<string, ParsedFlowNode>();
  const edges: ParsedFlowEdge[] = [];
  const subgraphs = new Map<string, ParsedSubgraph>();
  const subgraphStack: string[] = [];

  for (let i = 1; i < rawLines.length; i += 1) {
    const line = rawLines[i]!.trim();
    if (
      line.length === 0 ||
      /^(?:classDef|class|style|linkStyle|click|direction)\b/i.test(line)
    ) {
      if (/^click\b/i.test(line)) {
        warnings.push('Ignored Mermaid "click" directive for offline security.');
      }
      continue;
    }

    const subMatch = /^subgraph\s+([A-Za-z0-9_.-]+)(?:\s*\[(.+)\]|\s+(.+))?$/i.exec(line);
    if (subMatch !== null) {
      const subKey = subMatch[1]!;
      const subTitle = cleanLabelText(subMatch[2] ?? subMatch[3] ?? subKey, warnings, options.windowLike);
      subgraphs.set(subKey, { key: subKey, title: subTitle });
      subgraphStack.push(subKey);
      continue;
    }

    if (/^end\b/i.test(line)) {
      subgraphStack.pop();
      continue;
    }

    const activeSubgraph = subgraphStack[subgraphStack.length - 1] ?? null;
    const edgeMatch = EDGE_PATTERN.exec(line);
    if (edgeMatch !== null) {
      const leftRaw = edgeMatch[1]!;
      const op1 = edgeMatch[2];
      const inlineLabel = edgeMatch[3];
      const pipeLabel = edgeMatch[4];
      const rightRaw = edgeMatch[5]!;

      const leftNode = parseNodeToken(leftRaw, activeSubgraph, nodes, warnings, options.windowLike);
      const rightNode = parseNodeToken(rightRaw, activeSubgraph, nodes, warnings, options.windowLike);
      const rawLabel = pipeLabel ?? inlineLabel;

      edges.push({
        from: leftNode.key,
        to: rightNode.key,
        ...(rawLabel ? { label: cleanLabelText(rawLabel, warnings, options.windowLike) } : {}),
        dashed: op1 === '-.->' || line.includes('-.->'),
        thick: op1 === '==>' || line.includes('==>'),
        hasArrow: op1 !== '---',
      });
      continue;
    }

    // Standalone node declaration line (splitting semicolon-separated entries cleanly)
    for (const part of line.split(';')) {
      if (part.trim().length > 0) {
        parseNodeToken(part.trim(), activeSubgraph, nodes, warnings, options.windowLike);
      }
    }
  }

  if (nodes.size === 0) {
    throw new MermaidImportError('Mermaid flowchart parsed zero valid nodes.');
  }

  if (nodes.size + edges.length + subgraphs.size > MAX_NODES_PER_BOARD) {
    throw new MermaidImportError(`Mermaid diagram exceeds ${MAX_NODES_PER_BOARD}-element limit.`);
  }

  // Assign topological ranks with cycle-safe BFS/Kahn relaxation.
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const key of nodes.keys()) {
    inDegree.set(key, 0);
    adj.set(key, []);
  }
  for (const edge of edges) {
    adj.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const rankByKey = new Map<string, number>();
  const queue: string[] = [];
  for (const [key, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(key);
      rankByKey.set(key, 0);
    }
  }
  if (queue.length === 0) {
    const firstKey = nodes.keys().next().value as string;
    queue.push(firstKey);
    rankByKey.set(firstKey, 0);
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const currRank = rankByKey.get(curr) ?? 0;
    for (const next of adj.get(curr) ?? []) {
      const nextRank = Math.max(rankByKey.get(next) ?? 0, currRank + 1);
      rankByKey.set(next, nextRank);
      if (!visited.has(next)) {
        queue.push(next);
      }
    }
  }
  for (const key of nodes.keys()) {
    if (!rankByKey.has(key)) {
      rankByKey.set(key, 0);
    }
  }

  const maxRank = Math.max(0, ...rankByKey.values());
  const layers = new Map<number, ParsedFlowNode[]>();
  for (const node of nodes.values()) {
    const rawRank = rankByKey.get(node.key) ?? 0;
    const orientedRank = direction === 'BT' || direction === 'RL' ? maxRank - rawRank : rawRank;
    const bucket = layers.get(orientedRank) ?? [];
    bucket.push(node);
    layers.set(orientedRank, bucket);
  }

  const isHorizontal = direction === 'LR' || direction === 'RL';
  const originX = options.originPoint?.[0] ?? 120;
  const originY = options.originPoint?.[1] ?? 120;
  const colGap = 90;
  const rowGap = 72;

  const geometryByKey = new Map<string, DrawGeometryElement>();
  const rankKeys = Array.from(layers.keys()).sort((a, b) => a - b);

  let majorCursor = isHorizontal ? originX : originY;
  for (const rank of rankKeys) {
    const layerNodes = layers.get(rank)!;
    const sizes = layerNodes.map((n) => ({ node: n, ...estimateNodeBoxSize(n.label, n.shape) }));
    const layerDepth = isHorizontal
      ? Math.max(...sizes.map((s) => s.width))
      : Math.max(...sizes.map((s) => s.height));
    let minorCursor = isHorizontal ? originY : originX;

    for (const item of sizes) {
      const x = isHorizontal ? majorCursor + (layerDepth - item.width) / 2 : minorCursor;
      const y = isHorizontal ? minorCursor : majorCursor + (layerDepth - item.height) / 2;

      const geo: DrawGeometryElement = {
        id: newId('mmd-node'),
        type: 'geometry',
        shape: item.node.shape,
        angle: 0,
        opacity: 1,
        points: [
          [Math.round(x), Math.round(y)],
          [Math.round(x + item.width), Math.round(y + item.height)],
        ],
        strokeWidth: 2,
        text: {
          type: 'paragraph',
          align: 'center',
          children: [{ text: item.node.label }],
        },
      };
      geometryByKey.set(item.node.key, geo);
      minorCursor += (isHorizontal ? item.height : item.width) + rowGap;
    }

    majorCursor += layerDepth + colGap;
  }

  // Optional subgraph containers placed first so they render behind contained nodes.
  const containerElements: DrawGeometryElement[] = [];
  for (const [subKey, sub] of subgraphs.entries()) {
    const memberGeos = Array.from(nodes.values())
      .filter((n) => n.subgraphKey === subKey)
      .map((n) => geometryByKey.get(n.key))
      .filter((g): g is DrawGeometryElement => g !== undefined);
    if (memberGeos.length === 0) continue;

    const minX = Math.min(...memberGeos.map((g) => g.points[0]![0])) - 24;
    const minY = Math.min(...memberGeos.map((g) => g.points[0]![1])) - 42;
    const maxX = Math.max(...memberGeos.map((g) => g.points[1]![0])) + 24;
    const maxY = Math.max(...memberGeos.map((g) => g.points[1]![1])) + 24;

    containerElements.push({
      id: newId('mmd-group'),
      type: 'geometry',
      shape: 'roundRectangle',
      angle: 0,
      opacity: 0.45,
      strokeStyle: 'dashed',
      strokeWidth: 2,
      points: [
        [minX, minY],
        [maxX, maxY],
      ],
      text: {
        type: 'paragraph',
        align: 'left',
        children: [{ text: sub.title }],
      },
    });
  }

  const arrowElements: DrawArrowLineElement[] = [];
  const srcConn = getHandleConnection(direction, 'source');
  const dstConn = getHandleConnection(direction, 'target');

  for (const edge of edges) {
    const fromGeo = geometryByKey.get(edge.from);
    const toGeo = geometryByKey.get(edge.to);
    if (fromGeo === undefined || toGeo === undefined) continue;

    const fromPt: [number, number] = [
      fromGeo.points[0]![0] + (fromGeo.points[1]![0] - fromGeo.points[0]![0]) * srcConn[0],
      fromGeo.points[0]![1] + (fromGeo.points[1]![1] - fromGeo.points[0]![1]) * srcConn[1],
    ];
    const toPt: [number, number] = [
      toGeo.points[0]![0] + (toGeo.points[1]![0] - toGeo.points[0]![0]) * dstConn[0],
      toGeo.points[0]![1] + (toGeo.points[1]![1] - toGeo.points[0]![1]) * dstConn[1],
    ];

    arrowElements.push({
      id: newId('mmd-edge'),
      type: 'arrow-line',
      shape: 'curve',
      points: [fromPt, toPt],
      source: {
        boundId: fromGeo.id,
        connection: srcConn,
        marker: 'none',
      },
      target: {
        boundId: toGeo.id,
        connection: dstConn,
        marker: edge.hasArrow ? 'arrow' : 'none',
      },
      strokeWidth: edge.thick ? 3 : 2,
      ...(edge.dashed ? { strokeStyle: 'dashed' } : {}),
      opacity: 1,
      texts: edge.label
        ? [
            {
              text: { type: 'paragraph', children: [{ text: edge.label }] },
              position: 0.5,
            },
          ]
        : [],
    });
  }

  const elements: PlaitCanvasElement[] = [
    ...containerElements,
    ...Array.from(geometryByKey.values()),
    ...arrowElements,
  ];

  return {
    kind: 'flowchart',
    elements,
    warnings: Array.from(new Set(warnings)),
    elementCount: elements.length,
  };
}
