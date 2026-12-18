import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_NODE_TOPIC_CHARS,
  MAX_NODES_PER_BOARD,
  MAX_TREE_DEPTH,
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
    doc.elements[0]!.isRoot = false;
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    const doc2 = createStarterBoardDocument();
    doc2.elements[0]!.children[0]!.isRoot = true;
    assert.equal(BoardDocumentSchema.safeParse(doc2).success, false);
  });

  it('rejects duplicate node IDs and cyclic trees', () => {
    const doc = createStarterBoardDocument();
    doc.elements[0]!.children[1]!.id = doc.elements[0]!.children[0]!.id;
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    const cyclicDoc = createStarterBoardDocument();
    const child = cyclicDoc.elements[0]!.children[0]!;
    child.children.push(child);
    assert.equal(BoardDocumentSchema.safeParse(cyclicDoc).success, false);
  });

  it('rejects unknown root/data properties (e.g. forbidden v1 image fields)', () => {
    const doc = createStarterBoardDocument() as unknown as Record<string, unknown>;
    doc.extraField = 'unexpected';
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    const withImage = createStarterBoardDocument();
    (withImage.elements[0]!.data as Record<string, unknown>).image = {
      url: 'https://evil.example/a.png',
      width: 100,
      height: 100,
    };
    assert.equal(BoardDocumentSchema.safeParse(withImage).success, false);
  });

  it('rejects boards exceeding node, depth, and character ceilings', () => {
    const manyDoc = createStarterBoardDocument();
    const root = manyDoc.elements[0]!;
    root.children = Array.from({ length: MAX_NODES_PER_BOARD }, (_, idx) => makeNode(`n-${idx}`));
    assert.equal(BoardDocumentSchema.safeParse(manyDoc).success, false);

    const deepDoc = createStarterBoardDocument();
    let cursor = deepDoc.elements[0]!;
    cursor.children = [];
    for (let d = 2; d <= MAX_TREE_DEPTH + 1; d += 1) {
      const next = makeNode(`depth-${d}`);
      cursor.children = [next];
      cursor = next;
    }
    assert.equal(BoardDocumentSchema.safeParse(deepDoc).success, false);

    const longTextDoc = createStarterBoardDocument();
    longTextDoc.elements[0]!.children[0]!.data.topic.children = [
      { text: 'x'.repeat(MAX_NODE_TOPIC_CHARS + 1) },
    ];
    assert.equal(BoardDocumentSchema.safeParse(longTextDoc).success, false);
  });

  it('rejects unsafe URLs inside Slate link nodes and validates BackupEnvelope', () => {
    const doc = createStarterBoardDocument();
    doc.elements[0]!.children[0]!.data.topic.children = [
      {
        type: 'link',
        url: 'javascript:alert(1)',
        children: [{ text: 'bad link' }],
      },
    ];
    assert.equal(BoardDocumentSchema.safeParse(doc).success, false);

    doc.elements[0]!.children[0]!.data.topic.children = [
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
});
