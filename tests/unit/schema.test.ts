import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_NODE_TOPIC_CHARS,
  MAX_NODES_PER_BOARD,
  MAX_TREE_DEPTH,
  MINDMAP_TEMPLATE_IDS,
} from '../../src/shared/limits.ts';
import {
  BackupEnvelopeSchema,
  BoardDocumentSchema,
  createStarterBoardDocument,
  type MindElement,
} from '../../src/shared/schema.ts';

function makeNode(id: string, text = 'Node'): MindElement {
  return {
    id,
    type: 'mind_child',
    data: {
      topic: {
        type: 'paragraph',
        children: [{ text }],
      },
    },
    children: [],
  };
}

describe('schema validation', () => {
  it('accepts valid starter board document', () => {
    const doc = createStarterBoardDocument('Local Architecture');
    const result = BoardDocumentSchema.safeParse(doc);
    assert.equal(result.success, true);
  });

  it('rejects empty elements or multiple root elements', () => {
    const starter = createStarterBoardDocument();
    const empty = BoardDocumentSchema.safeParse({ schemaVersion: 1, elements: [] });
    assert.equal(empty.success, false);

    const clonedSecond = structuredClone(starter.elements[0]!);
    clonedSecond.id = 'root-node-2';
    const twoRoots = BoardDocumentSchema.safeParse({
      schemaVersion: 1,
      elements: [starter.elements[0], clonedSecond],
    });
    assert.equal(twoRoots.success, false);
  });

  it('rejects missing isRoot on root and rejects isRoot on descendant', () => {
    const doc = createStarterBoardDocument();
    (doc.elements[0] as import('../../src/shared/schema.ts').MindElement).isRoot = false;
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    const doc2 = createStarterBoardDocument();
    (doc2.elements[0] as import('../../src/shared/schema.ts').MindElement).children[0]!.isRoot = true;
    assert.equal(BoardDocumentSchema.safeParse(doc2).success, false);
  });

  it('rejects duplicate node IDs and cyclic trees', () => {
    const doc = createStarterBoardDocument();
    const docRoot = doc.elements[0] as import('../../src/shared/schema.ts').MindElement;
    docRoot.children[1]!.id = docRoot.children[0]!.id;
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    const cyclicDoc = createStarterBoardDocument();
    const cyclicRoot = cyclicDoc.elements[0] as import('../../src/shared/schema.ts').MindElement;
    const child = cyclicRoot.children[0]!;
    child.children.push(child);
    assert.equal(BoardDocumentSchema.safeParse(cyclicDoc).success, false);
  });

  it('rejects unknown root/data properties (e.g. forbidden v1 image fields)', () => {
    const doc = createStarterBoardDocument('Starter', 1) as unknown as Record<string, unknown>;
    doc.extraField = 'unexpected';
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    const withImage = createStarterBoardDocument('Starter', 1);
    (withImage.elements[0]!.data as Record<string, unknown>).image = {
      url: 'https://evil.example/a.png',
      width: 100,
      height: 100,
    };
    assert.equal(BoardDocumentSchema.safeParse(withImage).success, false);
  });

  it('rejects boards exceeding node, depth, and character ceilings', () => {
    const manyDoc = createStarterBoardDocument();
    const root = manyDoc.elements[0] as import('../../src/shared/schema.ts').MindElement;
    root.children = Array.from({ length: MAX_NODES_PER_BOARD }, (_, idx) => makeNode(`n-${idx}`));
    assert.equal(BoardDocumentSchema.safeParse(manyDoc).success, false);

    const deepDoc = createStarterBoardDocument();
    let cursor = deepDoc.elements[0] as import('../../src/shared/schema.ts').MindElement;
    cursor.children = [];
    for (let d = 2; d <= MAX_TREE_DEPTH + 1; d += 1) {
      const next = makeNode(`depth-${d}`);
      cursor.children = [next];
      cursor = next;
    }
    assert.equal(BoardDocumentSchema.safeParse(deepDoc).success, false);

    const longTextDoc = createStarterBoardDocument();
    (longTextDoc.elements[0] as import('../../src/shared/schema.ts').MindElement).children[0]!.data.topic.children = [
      { text: 'x'.repeat(MAX_NODE_TOPIC_CHARS + 1) },
    ];
    assert.equal(BoardDocumentSchema.safeParse(longTextDoc).success, false);
  });

  it('rejects unsafe URLs inside Slate link nodes and validates BackupEnvelope', () => {
    const doc = createStarterBoardDocument();
    const docRoot = doc.elements[0] as import('../../src/shared/schema.ts').MindElement;
    docRoot.children[0]!.data.topic.children = [
      {
        type: 'link',
        url: 'javascript:alert(1)',
        children: [{ text: 'bad link' }],
      },
    ];
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    docRoot.children[0]!.data.topic.children = [
      {
        type: 'link',
        url: 'https://example.com/docs',
        children: [{ text: 'good link' }],
      },
    ];
    const validEnvelope = BackupEnvelopeSchema.safeParse({
      format: 'local-mindmap-backup',
      schemaVersion: 1,
      scope: 'single',
      boards: [
        {
          id: 'board-1',
          title: 'Docs Map',
          document: doc,
        },
      ],
    });
    assert.equal(validEnvelope.success, true);
  });

  it('validates v2 mixed whiteboard elements, freehand strokes, local assets, and rejects remote/svg images', () => {
    const sampleHash = 'a'.repeat(64);
    const v2Doc = {
      schemaVersion: 2 as const,
      elements: [
        createStarterBoardDocument('V2 Root', 2).elements[0]!,
        {
          id: 'rect-1',
          type: 'geometry' as const,
          shape: 'rectangle',
          points: [
            [200, 100],
            [360, 180],
          ] as Array<[number, number]>,
          text: { type: 'paragraph' as const, children: [{ text: 'System Box' }] },
        },
        {
          id: 'free-1',
          type: 'freehand' as const,
          points: [
            [10, 10],
            [30, 40],
            [60, 35],
          ] as Array<[number, number]>,
          strokeColor: '#2563eb',
          strokeWidth: 3,
        },
        {
          id: 'img-1',
          type: 'image' as const,
          points: [
            [400, 100],
            [600, 220],
          ] as [[number, number], [number, number]],
          url: `/api/assets/${sampleHash}`,
        },
      ],
    };
    assert.equal(BoardDocumentSchema.safeParse(v2Doc).success, true);

    const badImg = structuredClone(v2Doc);
    (badImg.elements[3] as { url: string }).url = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
    assert.equal(BoardDocumentSchema.safeParse(badImg).success, false);
  });

  it('builds schema-valid starter documents for all mindmap templates including organic underline', () => {
    for (const templateId of MINDMAP_TEMPLATE_IDS) {
      const doc = createStarterBoardDocument(`Template ${templateId}`, 2, templateId);
      assert.equal(BoardDocumentSchema.safeParse(doc).success, true);
      const root = doc.elements[0] as MindElement;
      assert.equal(root.isRoot, true);
      assert.ok(root.children.length >= 2);
      if (templateId === 'organic') {
        assert.equal(root.shape, 'round-rectangle');
        assert.equal(root.branchShape, 'bight');
        assert.equal(root.children[0]!.shape, 'underline');
        assert.ok(root.children[0]!.branchColor);
      }
    }
  });
});
