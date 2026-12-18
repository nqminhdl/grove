import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  buildSmoothFreehandPath,
  downsampleStrokePoints,
  isFreehandElement,
} from '../../src/client/editor/freehandPlugin.ts';
import {
  convertMermaidToPlaitElements,
  MermaidImportError,
} from '../../src/client/editor/mermaidImport.ts';
import type { DOMPurifyWindow } from '../../src/shared/sanitize.ts';
import { BoardDocumentSchema } from '../../src/shared/schema.ts';

const testWindow = new JSDOM('').window as unknown as DOMPurifyWindow;

describe('Freehand path helpers', () => {
  it('builds quadratic midpoint paths and downsamples dense points within cap', () => {
    const dense = Array.from({ length: 500 }, (_, i): [number, number] => [i * 2, Math.sin(i * 0.2) * 30]);
    const sampled = downsampleStrokePoints(dense, 60);
    assert.ok(sampled.length <= 60);
    assert.deepEqual(sampled[0], dense[0]);
    assert.deepEqual(sampled[sampled.length - 1], dense[dense.length - 1]);

    const pathD = buildSmoothFreehandPath([
      [0, 0],
      [10, 20],
      [30, 25],
    ]);
    assert.ok(pathD.startsWith('M 0 0 Q 10 20'));
    assert.ok(pathD.endsWith('L 30 25'));

    assert.equal(isFreehandElement({ id: 'f1', type: 'freehand', points: [[0, 0], [1, 1]] }), true);
    assert.equal(isFreehandElement({ id: 'g1', type: 'geometry', points: [] }), false);
  });
});

describe('Offline Mermaid-to-Flowchart and Mindmap importer', () => {
  it('converts flowchart LR with decision, database, dashed edges, subgraph, and cycles into schema-valid Plait draw elements', () => {
    const mermaidSrc = [
      'flowchart LR',
      '  subgraph Backend',
      '    A([Start]) --> B{Auth?}',
      '    B -->|Yes| C[(SQLite DB)]',
      '  end',
      '  B -.->|Retry| A',
      '  click C "https://evil.example/steal" "hack"',
    ].join('\n');

    const result = convertMermaidToPlaitElements(mermaidSrc, { windowLike: testWindow });
    assert.equal(result.kind, 'flowchart');
    assert.ok(result.elements.some((el) => el.type === 'geometry' && el.shape === 'diamond'));
    assert.ok(result.elements.some((el) => el.type === 'geometry' && el.shape === 'database'));
    assert.ok(
      result.elements.some(
        (el) =>
          el.type === 'arrow-line' &&
          el.strokeStyle === 'dashed' &&
          (el.texts?.[0]?.text.children[0] as { text?: string } | undefined)?.text === 'Retry',
      ),
    );
    assert.ok(result.warnings.some((w) => w.includes('click')));

    const parsed = BoardDocumentSchema.safeParse({
      schemaVersion: 2,
      elements: result.elements,
    });
    assert.equal(parsed.success, true);
  });

  it('converts Mermaid mindmap syntax and strips raw HTML tags cleanly', () => {
    const mm = [
      'mindmap',
      '  root((Project <script>alert(1)</script> V2))',
      '    Backend',
      '      SQLite FTS5',
      '    Frontend',
    ].join('\n');

    const res = convertMermaidToPlaitElements(mm, { windowLike: testWindow });
    assert.equal(res.kind, 'mindmap');
    assert.equal(res.elements.length, 1);
    assert.ok(res.warnings.length >= 1);
    const json = JSON.stringify(res.elements);
    assert.equal(json.includes('<script>'), false);

    const parsed = BoardDocumentSchema.safeParse({
      schemaVersion: 2,
      elements: res.elements,
    });
    assert.equal(parsed.success, true);
  });

  it('keeps full multi-word plain mindmap labels and supports id-prefixed shapes', () => {
    const mm = ['mindmap', '  root((Central))', '    Project Roadmap', '    id1[Backend API]'].join('\n');
    const res = convertMermaidToPlaitElements(mm, { windowLike: testWindow });
    const json = JSON.stringify(res.elements);
    assert.ok(json.includes('Project Roadmap'));
    assert.ok(json.includes('Backend API'));
    assert.equal(json.includes('"text":"Roadmap"'), false);
  });

  it('rejects empty or unsupported Mermaid diagram types', () => {
    assert.throws(() => convertMermaidToPlaitElements('   '), MermaidImportError);
    assert.throws(
      () => convertMermaidToPlaitElements('sequenceDiagram\n  Alice->>Bob: Hi'),
      MermaidImportError,
    );
  });
});
