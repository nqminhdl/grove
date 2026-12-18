import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  serializeMindmapToPureSvg,
  type TextLineMeasurer,
} from '../../src/client/export/pureSvgSerializer.ts';

describe('PureSvgExporter', () => {
  it('replaces all <foreignObject> elements with pure SVG <text>/<tspan>, resolves CSS vars, and embeds base64 font CSS', () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <svg class="board-host-svg" width="600" height="400" viewBox="0 0 600 400">
          <g class="element-host">
            <path d="M 10 20 C 40 20, 60 80, 120 80" stroke="var(--accent)" fill="none" />
            <rect x="120" y="55" width="160" height="44" fill="var(--node-default-fill)" stroke="var(--node-default-stroke)" />
            <foreignObject x="130" y="64" width="140" height="24">
              <div xmlns="http://www.w3.org/1999/xhtml" class="slate-editable-container plait-text-container">
                <span>Hello</span><span> 🚀</span>
              </div>
            </foreignObject>
          </g>
        </svg>
      </body></html>`,
    );

    const liveSvg = dom.window.document.querySelector('svg') as unknown as SVGSVGElement;

    const stubMeasurer: TextLineMeasurer = {
      measureForeignObject: () => [
        {
          x: 130,
          y: 80,
          text: 'Hello ',
          fontSize: 14,
          fontWeight: '600',
          fontStyle: 'normal',
          fontFamily: "'Inter', sans-serif",
          fill: 'var(--node-default-text)',
        },
        {
          x: 170,
          y: 80,
          text: 'Docs',
          fontSize: 14,
          fontWeight: '400',
          fontStyle: 'italic',
          fontFamily: "'Inter', sans-serif",
          fill: 'var(--accent)',
          isLink: true,
          textDecoration: 'underline',
        },
      ],
    };

    const sampleFontCss =
      "@font-face { font-family: 'Inter'; font-weight: 400; src: url('data:font/woff2;base64,d09GMg==') format('woff2'); }";

    const lightResult = serializeMindmapToPureSvg(liveSvg, {
      targetTheme: 'light',
      transparent: false,
      fontFaceCss: sampleFontCss,
      measurer: stubMeasurer,
    });

    assert.equal(lightResult.svgString.includes('<foreignObject'), false);
    assert.equal(lightResult.svgString.includes('var(--'), false);
    assert.equal(lightResult.svgString.includes('data:font/woff2;base64,d09GMg=='), true);
    assert.equal(lightResult.svgString.includes('<text '), true);
    assert.equal(lightResult.svgString.includes('<tspan '), true);
    assert.equal(lightResult.svgString.includes('Hello '), true);
    assert.equal(lightResult.svgString.includes('Docs'), true);
    assert.equal(lightResult.svgString.includes('fill="#ffffff"'), true);
    assert.equal(lightResult.svgString.includes('fill="#f8fafc"'), true);

    const darkTransparentResult = serializeMindmapToPureSvg(liveSvg, {
      targetTheme: 'dark',
      transparent: true,
      fontFaceCss: sampleFontCss,
      measurer: stubMeasurer,
    });

    assert.equal(darkTransparentResult.svgString.includes('<foreignObject'), false);
    assert.equal(darkTransparentResult.svgString.includes('fill="#141414"'), false);
    assert.equal(darkTransparentResult.svgString.includes('fill="#242934"'), true);
  });

  it('converts foreignObject local /api/assets raster images to inlined data-URI SVG <image> elements and blocks SVG URIs', () => {
    const assetHash = 'a'.repeat(64);
    const assetUrl = `/api/assets/${assetHash}`;
    const pngDataUri = 'data:image/png;base64,iVBORw0KGgo=';
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <svg class="board-host-svg" width="600" height="400" viewBox="0 0 600 400">
          <g class="element-host">
            <foreignObject class="foreign-object-image" x="40" y="50" width="240" height="160">
              <div xmlns="http://www.w3.org/1999/xhtml" class="workspace-image-container">
                <img class="workspace-rendered-image" src="${assetUrl}" />
              </div>
            </foreignObject>
            <foreignObject class="foreign-object-image" x="300" y="50" width="120" height="120">
              <div xmlns="http://www.w3.org/1999/xhtml" class="workspace-image-container">
                <img class="workspace-rendered-image" src="data:image/svg+xml;base64,PHN2Zy8+" />
              </div>
            </foreignObject>
          </g>
        </svg>
      </body></html>`,
    );

    const liveSvg = dom.window.document.querySelector('svg') as unknown as SVGSVGElement;
    const result = serializeMindmapToPureSvg(liveSvg, {
      targetTheme: 'light',
      measurer: { measureForeignObject: () => [] },
      resolvedImageDataUris: new Map([[assetUrl, pngDataUri]]),
    });

    assert.equal(result.svgString.includes('<foreignObject'), false);
    assert.equal(result.svgString.includes('<image '), true);
    assert.equal(result.svgString.includes(`href="${pngDataUri}"`), true);
    assert.equal(result.svgString.includes('preserveAspectRatio="xMidYMid meet"'), true);
    assert.equal(result.svgString.includes('data:image/svg+xml'), false);
    assert.equal(result.warnings.length, 1);
  });
});
