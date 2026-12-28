import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractFencedBlock,
  serializeBoardOutline,
  validateLmStudioUrl,
} from '../../src/shared/chat.ts';
import type { BoardDocument } from '../../src/shared/schema.ts';

describe('validateLmStudioUrl', () => {
  it('accepts http and https endpoints (loopback, Docker, or custom host) and trims trailing slashes', () => {
    const ipv4 = validateLmStudioUrl('http://127.0.0.1:1234/v1/');
    assert.equal(ipv4.ok, true);
    if (ipv4.ok) {
      assert.equal(ipv4.normalizedBaseUrl, 'http://127.0.0.1:1234/v1');
    }

    const ipv6 = validateLmStudioUrl('http://[::1]:1234/v1');
    assert.equal(ipv6.ok, true);
    if (ipv6.ok) {
      assert.equal(ipv6.normalizedBaseUrl, 'http://[::1]:1234/v1');
    }

    const dockerHost = validateLmStudioUrl('http://host.docker.internal:1234/v1');
    assert.equal(dockerHost.ok, true);
    if (dockerHost.ok) {
      assert.equal(dockerHost.normalizedBaseUrl, 'http://host.docker.internal:1234/v1');
    }

    const httpsHost = validateLmStudioUrl('https://llm.example.com/v1/');
    assert.equal(httpsHost.ok, true);
    if (httpsHost.ok) {
      assert.equal(httpsHost.normalizedBaseUrl, 'https://llm.example.com/v1');
    }
  });

  it('rejects non-HTTP schemes, embedded credentials, queries, fragments, and empty values', () => {
    assert.equal(validateLmStudioUrl('file:///etc/passwd').ok, false);
    assert.equal(validateLmStudioUrl('ftp://127.0.0.1:1234/v1').ok, false);
    assert.equal(validateLmStudioUrl('http://user:pass@127.0.0.1:1234/v1').ok, false);
    assert.equal(validateLmStudioUrl('http://127.0.0.1:1234/v1?foo=bar').ok, false);
    assert.equal(validateLmStudioUrl('http://127.0.0.1:1234/v1#frag').ok, false);
    assert.equal(validateLmStudioUrl('').ok, false);
  });
});

describe('extractFencedBlock', () => {
  it('prefers the last block matching the requested language tag', () => {
    const raw = [
      'Example first:',
      '```markdown',
      '# Draft',
      '```',
      'Final:',
      '```markdown',
      '# Final Topic',
      '- Branch A',
      '```',
    ].join('\n');
    assert.equal(extractFencedBlock(raw, 'markdown'), '# Final Topic\n- Branch A');
  });

  it('falls back to the last untagged fence when no matching language fence exists', () => {
    const raw = [
      '```',
      'first',
      '```',
      '```',
      'flowchart TD',
      '  A --> B',
      '```',
    ].join('\n');
    assert.equal(extractFencedBlock(raw, 'mermaid'), 'flowchart TD\n  A --> B');
  });

  it('ignores fences tagged with a different language and falls back to trimmed raw text', () => {
    const raw = 'Plain text reply';
    assert.equal(extractFencedBlock(raw, 'markdown'), 'Plain text reply');
  });

  it('returns the last mermaid block when requested', () => {
    const raw = 'Here it is:\n```mermaid\nmindmap\n  root((Home))\n    Child\n```\nDone.';
    assert.equal(extractFencedBlock(raw, 'mermaid'), 'mindmap\n  root((Home))\n    Child');
  });
});

describe('serializeBoardOutline', () => {
  const sampleDoc: BoardDocument = {
    schemaVersion: 2,
    elements: [
      {
        id: 'root-1',
        type: 'mindmap',
        isRoot: true,
        points: [[100, 100]],
        data: {
          topic: {
            children: [{ text: 'Main Topic' }],
          },
        },
        children: [
          {
            id: 'child-1',
            type: 'mind_child',
            data: {
              topic: { children: [{ text: 'Branch One' }] },
            },
            children: [
              {
                id: 'grand-1',
                type: 'mind_child',
                data: {
                  topic: { children: [{ text: 'Deep Leaf' }] },
                },
                children: [],
              },
            ],
          },
          {
            id: 'child-2',
            type: 'mind_child',
            data: {
              topic: { children: [{ text: 'Branch Two' }] },
            },
            children: [],
          },
        ],
      },
    ],
  };

  it('serializes indented topic text without coordinates or styles', () => {
    const outline = serializeBoardOutline(sampleDoc, 4000, 6);
    assert.equal(
      outline,
      ['- Main Topic', '  - Branch One', '    - Deep Leaf', '  - Branch Two'].join('\n'),
    );
  });

  it('enforces 1-based maxDepth', () => {
    const outline = serializeBoardOutline(sampleDoc, 4000, 2);
    assert.equal(outline, ['- Main Topic', '  - Branch One', '  - Branch Two'].join('\n'));
  });

  it('truncates cleanly on whole-line boundaries within maxChars', () => {
    const outline = serializeBoardOutline(sampleDoc, 28, 6);
    assert.equal(outline, ['- Main Topic', '  - Branch One'].join('\n'));
    assert.ok(outline.length <= 28);
  });
});
