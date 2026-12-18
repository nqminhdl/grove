/**
 * Mounts pure SVG inside a dedicated `.print-export-sheet` container with `@page` sizing,
 * warns when ultra-wide trees require heavy print scaling, invokes `window.print()`, and
 * cleans up on `afterprint`.
 */
export function exportPureSvgToPrintPdf(options: {
  svgString: string;
  svgWidth: number;
  svgHeight: number;
  backgroundHex: string;
}): { warnings: string[] } {
  const warnings: string[] = [];
  const orientation = options.svgWidth >= options.svgHeight ? 'landscape' : 'portrait';
  const targetPrintableWidth = orientation === 'landscape' ? 980 : 680;
  const targetPrintableHeight = orientation === 'landscape' ? 680 : 980;

  const estimatedScale = Math.min(
    1,
    targetPrintableWidth / Math.max(1, options.svgWidth),
    targetPrintableHeight / Math.max(1, options.svgHeight),
  );

  if (estimatedScale < 0.45) {
    warnings.push(
      `Large diagram will print at ~${Math.round(estimatedScale * 100)}% scale on a single ${orientation} page. Collapse branches if text appears small.`,
    );
  }

  for (const stale of Array.from(document.querySelectorAll('.print-export-sheet'))) {
    stale.remove();
  }
  for (const staleStyle of Array.from(document.querySelectorAll('style[data-mindmap-print-page]'))) {
    staleStyle.remove();
  }

  const pageStyle = document.createElement('style');
  pageStyle.dataset.mindmapPrintPage = 'true';
  pageStyle.textContent = `@media print { @page { size: ${orientation}; margin: 12mm; } }`;
  document.head.appendChild(pageStyle);

  const sheet = document.createElement('div');
  sheet.className = 'print-export-sheet';
  sheet.style.backgroundColor = options.backgroundHex;

  const parser = new DOMParser();
  const parsed = parser.parseFromString(options.svgString, 'image/svg+xml');
  const svgEl = parsed.documentElement;
  if (svgEl === null || svgEl.tagName.toLowerCase() !== 'svg') {
    pageStyle.remove();
    throw new Error('Failed to parse pure SVG for PDF print.');
  }
  sheet.appendChild(document.importNode(svgEl, true));
  document.body.appendChild(sheet);

  const cleanup = (): void => {
    sheet.remove();
    pageStyle.remove();
  };

  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();

  return { warnings };
}
