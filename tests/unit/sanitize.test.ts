import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  extractLocalAssetId,
  sanitizeBoardDocumentLinks,
  sanitizePlainTextOrHtml,
  sanitizeThumbnailSvg,
  validateSafeCssColor,
  validateSafeHttpUrl,
  validateSafeImageUrl,
  type DOMPurifyWindow,
} from '../../src/shared/sanitize.ts';
import { createStarterBoardDocument } from '../../src/shared/schema.ts';

const testWindow = new JSDOM('').window as unknown as DOMPurifyWindow;

describe('URL and HTML sanitization', () => {
  it('allows http and https URLs while rejecting dangerous protocols', () => {
    assert.equal(validateSafeHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
    assert.equal(validateSafeHttpUrl('http://127.0.0.1:8080/local'), 'http://127.0.0.1:8080/local');
    assert.equal(validateSafeHttpUrl('javascript:alert(1)'), null);
    assert.equal(validateSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(validateSafeHttpUrl('vbscript:msgbox(1)'), null);
    assert.equal(validateSafeHttpUrl('file:///etc/passwd'), null);
    assert.equal(validateSafeHttpUrl('//evil.example/payload.js'), null);
    assert.equal(validateSafeHttpUrl(''), null);
  });

  it('strips scripts, remote img/svg embeds, CSS url() imports, and keeps plain text intact via DOMPurify', () => {
    const scriptCase = sanitizePlainTextOrHtml('Hello <script>alert(1)</script>World', testWindow);
    assert.equal(scriptCase.text, 'Hello World');
    assert.ok(scriptCase.strippedHtmlCount >= 1);

    const imgCase = sanitizePlainTextOrHtml(
      'Before <img src="https://tracker.example/pixel.png" onerror="alert(1)"> After',
      testWindow,
    );
    assert.equal(imgCase.text, 'Before  After');
    assert.ok(imgCase.strippedHtmlCount >= 1);

    const cssCase = sanitizePlainTextOrHtml(
      "@import url('https://evil.example/a.css'); Safe Note background: url(https://evil.example/b.png)",
      testWindow,
    );
    assert.equal(cssCase.text.includes('https://evil.example'), false);
    assert.equal(cssCase.text.includes('Safe Note'), true);
    assert.ok(cssCase.strippedHtmlCount >= 2);

    const safeQuote = sanitizePlainTextOrHtml('Safe > quote & Unicode 🚀', testWindow);
    assert.equal(safeQuote.text, 'Safe > quote & Unicode 🚀');
    assert.equal(safeQuote.strippedHtmlCount, 0);
  });

  it('validates safe CSS colors and rejects url() injection', () => {
    assert.equal(validateSafeCssColor('#6698FF'), '#6698FF');
    assert.equal(validateSafeCssColor('var(--mindmap-accent)'), 'var(--mindmap-accent)');
    assert.equal(validateSafeCssColor('url(https://evil.example/x.png)'), null);
  });

  it('sanitizes unsafe links on board documents while preserving text', () => {
    const doc = createStarterBoardDocument();
    const root = doc.elements[0] as import('../../src/shared/schema.ts').MindElement;
    root.children[0]!.data.link = 'javascript:alert(1)';
    root.children[0]!.data.topic.children = [
      {
        type: 'link',
        url: 'data:text/html,<script>1</script>',
        children: [{ text: 'Untrusted Link Label' }],
      },
      {
        type: 'link',
        url: 'https://example.org/safe',
        children: [{ text: 'Safe Reference' }],
      },
    ];

    const { document: cleaned, warnings } = sanitizeBoardDocumentLinks(
      doc as unknown as Parameters<typeof sanitizeBoardDocumentLinks>[0],
      testWindow,
    );
    assert.ok(warnings.length >= 2);
    const cleanedRoot = cleaned.elements[0] as unknown as import('../../src/shared/schema.ts').MindElement;
    assert.equal(cleanedRoot.children[0]!.data.link, undefined);

    const children = cleanedRoot.children[0]!.data.topic.children;
    assert.deepEqual(children[0], { text: 'Untrusted Link Label' });
    assert.deepEqual(children[1], {
      type: 'link',
      url: 'https://example.org/safe',
      children: [{ text: 'Safe Reference' }],
    });
  });

  it('validates safe local asset image URLs and strips unsafe SVG/event-handler thumbnails', () => {
    const hash = '0123456789abcdef'.repeat(4);
    assert.equal(validateSafeImageUrl(`/api/assets/${hash}`), `/api/assets/${hash}`);
    assert.equal(extractLocalAssetId(`/api/assets/${hash.toUpperCase()}`), hash);
    assert.equal(validateSafeImageUrl('https://evil.example/x.png'), null);
    assert.equal(validateSafeImageUrl('data:image/svg+xml;base64,PHN2Zz4='), null);
    assert.equal(
      validateSafeImageUrl('data:image/png;base64,iVBORw0KGgo=', { allowRasterDataUri: true }),
      'data:image/png;base64,iVBORw0KGgo=',
    );

    const dirtySvg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect /></svg>';
    assert.equal(sanitizeThumbnailSvg(dirtySvg), null);
    const foreignSvg = '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject /></svg>';
    assert.equal(sanitizeThumbnailSvg(foreignSvg), null);
    const cleanSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><rect width="10" height="10" fill="#2563eb" /></svg>';
    assert.equal(sanitizeThumbnailSvg(cleanSvg), cleanSvg);
  });
});
