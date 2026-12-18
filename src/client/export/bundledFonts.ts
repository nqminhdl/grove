import interLatin400Url from '@fontsource/inter/files/inter-latin-400-normal.woff2?inline';
import interLatin600Url from '@fontsource/inter/files/inter-latin-600-normal.woff2?inline';
import interLatinExt400Url from '@fontsource/inter/files/inter-latin-ext-400-normal.woff2?inline';
import interLatinExt600Url from '@fontsource/inter/files/inter-latin-ext-600-normal.woff2?inline';
import interVietnamese400Url from '@fontsource/inter/files/inter-vietnamese-400-normal.woff2?inline';
import interVietnamese600Url from '@fontsource/inter/files/inter-vietnamese-600-normal.woff2?inline';

function normalizeWoff2DataUri(rawUrl: string): string {
  if (rawUrl.startsWith('data:application/octet-stream;base64,')) {
    return `data:font/woff2;base64,${rawUrl.slice('data:application/octet-stream;base64,'.length)}`;
  }
  return rawUrl;
}

export function buildBundledInterFontFaceCss(): string {
  const faces: Array<{ weight: 400 | 600; src: string }> = [
    { weight: 400, src: normalizeWoff2DataUri(interLatin400Url) },
    { weight: 400, src: normalizeWoff2DataUri(interLatinExt400Url) },
    { weight: 400, src: normalizeWoff2DataUri(interVietnamese400Url) },
    { weight: 600, src: normalizeWoff2DataUri(interLatin600Url) },
    { weight: 600, src: normalizeWoff2DataUri(interLatinExt600Url) },
    { weight: 600, src: normalizeWoff2DataUri(interVietnamese600Url) },
  ];

  return faces
    .map(
      (face) =>
        `@font-face { font-family: 'Inter'; font-style: normal; font-weight: ${face.weight}; src: url('${face.src}') format('woff2'); }`,
    )
    .join('\n');
}
