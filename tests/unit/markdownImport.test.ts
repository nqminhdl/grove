import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  convertMarkdownToMindmap,
  MarkdownImportError,
  prepareSubtreeInsertion,
} from '../../src/client/editor/markdownImport.ts';
import {
  MAX_MARKDOWN_INPUT_BYTES,
  MAX_NODE_TOPIC_CHARS,
  MAX_NODES_PER_BOARD,
  MAX_TREE_DEPTH,
} from '../../src/shared/limits.ts';
import type { DOMPurifyWindow } from '../../src/shared/sanitize.ts';
import { createStarterBoardDocument, extractMindTopicText } from '../../src/shared/schema.ts';

const testWindow = new JSDOM('').window as unknown as DOMPurifyWindow;

describe('Markdown importer', () => {
  it('converts a single top heading Markdown into a mindmap using the heading title', () => {
    const md = [
      '# Product Launch',
      '## Engineering',
      '- API Server',
      '- SQLite Storage',
      '## Docs',
      '- Read [Spec](https://example.com/spec)',
    ].join('\n');

    const result = convertMarkdownToMindmap(md, { windowLike: testWindow });
    assert.equal(result.rootElement.isRoot, true);
    assert.equal(extractMindTopicText(result.rootElement.data.topic), 'Product Launch');
    assert.ok(result.nodeCount >= 5);
    assert.equal(result.warnings.length, 0);

    // Check preserved safe link inside nested Docs node
    const docsNode = result.rootElement.children.find(
      (c) => extractMindTopicText(c.data.topic) === 'Docs',
    );
    assert.ok(docsNode !== undefined);
    const linkChild = docsNode.children[0];
    assert.ok(linkChild !== undefined);
    const hasLinkNode = linkChild.data.topic.children.some(
      (n) => 'type' in n && n.type === 'link' && n.url === 'https://example.com/spec',
    );
    assert.equal(hasLinkNode, true);
  });

  it('wraps multiple top-level headings and headingless Markdown under "Imported Mindmap"', () => {
    const multi = ['# Heading One', '- Child A', '# Heading Two', '- Child B'].join('\n');
    const multiRes = convertMarkdownToMindmap(multi, { windowLike: testWindow });
    assert.equal(extractMindTopicText(multiRes.rootElement.data.topic), 'Imported Mindmap');
    assert.equal(multiRes.rootElement.children.length, 2);

    const headingless = ['- Alpha', '- Beta'].join('\n');
    const headlessRes = convertMarkdownToMindmap(headingless, { windowLike: testWindow });
    assert.equal(extractMindTopicText(headlessRes.rootElement.data.topic), 'Imported Mindmap');
    assert.equal(headlessRes.rootElement.children.length, 2);
  });

  it('strips HTML tags, remote images, and unsafe URLs while reporting warnings', () => {
    const dirtyMd = [
      '# Roadmap',
      '- Safe item ![Alt Chart](https://evil.example/chart.png)',
      '- Script <script>alert(1)</script> item',
      '- Bad [click me](javascript:alert(2)) link',
    ].join('\n');

    const res = convertMarkdownToMindmap(dirtyMd, { windowLike: testWindow });
    assert.ok(res.warnings.length >= 3);
    const allTopics = JSON.stringify(res.document);
    assert.equal(allTopics.includes('evil.example/chart.png'), false);
    assert.equal(allTopics.includes('<script>'), false);
    assert.equal(allTopics.includes('javascript:'), false);
    assert.equal(allTopics.includes('Alt Chart'), true);
    assert.equal(allTopics.includes('click me'), true);
  });

  it('rejects inputs over 2 MiB, >5000 nodes, >64 depth, and >10000 topic chars', () => {
    const oversize = `# Title\n- ${'a'.repeat(MAX_MARKDOWN_INPUT_BYTES + 16)}`;
    assert.throws(
      () => convertMarkdownToMindmap(oversize, { windowLike: testWindow }),
      MarkdownImportError,
    );

    const manyBullets = ['# Many', ...Array.from({ length: MAX_NODES_PER_BOARD }, (_, i) => `- N${i}`)].join(
      '\n',
    );
    assert.throws(
      () => convertMarkdownToMindmap(manyBullets, { windowLike: testWindow }),
      MarkdownImportError,
    );

    const deepBullets = [
      '# Deep',
      ...Array.from({ length: MAX_TREE_DEPTH + 2 }, (_, i) => `${'  '.repeat(i)}- Level ${i}`),
    ].join('\n');
    assert.throws(
      () => convertMarkdownToMindmap(deepBullets, { windowLike: testWindow }),
      MarkdownImportError,
    );

    const longNode = `# Title\n- ${'x'.repeat(MAX_NODE_TOPIC_CHARS + 50)}`;
    assert.throws(
      () => convertMarkdownToMindmap(longNode, { windowLike: testWindow }),
      MarkdownImportError,
    );
  });

  it('validates combined board depth and node count when preparing child subtree insertion', () => {
    const base = createStarterBoardDocument('Existing');
    // Build a deep existing chain of depth 62
    let cursor = base.elements[0] as import('../../src/shared/schema.ts').MindElement;
    cursor.children = [];
    for (let d = 2; d <= 62; d += 1) {
      const next = {
        id: `d-${d}`,
        type: 'mind_child' as const,
        data: { topic: { type: 'paragraph' as const, children: [{ text: `L${d}` }] } },
        children: [],
      };
      cursor.children = [next];
      cursor = next;
    }

    const deepSubtree = convertMarkdownToMindmap('# Sub\n- Child\n  - Grandchild', {
      windowLike: testWindow,
    });
    assert.throws(
      () => prepareSubtreeInsertion(base, 'd-62', deepSubtree),
      MarkdownImportError,
    );

    const shallow = convertMarkdownToMindmap('# Note\n- Leaf', { windowLike: testWindow });
    const okSubtree = prepareSubtreeInsertion(base, null, shallow);
    assert.equal(okSubtree.nodesToInsert.length, 1);
    assert.equal(okSubtree.nodesToInsert[0]?.type, 'mind_child');
    assert.equal(okSubtree.nodesToInsert[0]?.isRoot, undefined);
  });
});
