import crypto from 'node:crypto';
import {
  MAX_ASSET_DIMENSION_PX,
  MAX_ASSET_UPLOAD_BYTES,
  MAX_RASTER_TOTAL_PIXELS,
  type AllowedImageMimeType,
} from '../../shared/limits.ts';

export class InvalidImageAssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidImageAssetError';
  }
}

export interface ValidatedBinaryAsset {
  id: string;
  mimeType: AllowedImageMimeType;
  byteSize: number;
  width: number;
  height: number;
  bytes: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  if (start + len > bytes.byteLength) return '';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[start + i]!);
  }
  return out;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8)) >>> 0;
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16)) >>> 0;
}

function isValidImageDimensions(width: number, height: number): boolean {
  return (
    width > 0 &&
    height > 0 &&
    width <= MAX_ASSET_DIMENSION_PX &&
    height <= MAX_ASSET_DIMENSION_PX &&
    width * height <= MAX_RASTER_TOTAL_PIXELS
  );
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 24 || readAscii(bytes, 12, 4) !== 'IHDR') {
    throw new InvalidImageAssetError('Corrupt PNG header: missing IHDR chunk.');
  }
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  if (!isValidImageDimensions(width, height)) {
    throw new InvalidImageAssetError('Invalid or oversized PNG image dimensions.');
  }
  return { width, height };
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset]!;
    offset += 1;

    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      continue;
    }
    if (offset + 2 > bytes.byteLength) break;
    const segmentLength = readUint16BE(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segmentLength >= 8 && offset + 7 <= bytes.byteLength) {
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      if (isValidImageDimensions(width, height)) {
        return { width, height };
      }
      throw new InvalidImageAssetError('Invalid or oversized JPEG image dimensions.');
    }
    offset += segmentLength;
  }
  throw new InvalidImageAssetError('Corrupt JPEG file: missing frame dimensions.');
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 25 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
    throw new InvalidImageAssetError('Corrupt WebP header.');
  }
  const chunkHeader = readAscii(bytes, 12, 4);
  if (chunkHeader === 'VP8 ' && bytes.byteLength >= 30) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      throw new InvalidImageAssetError('Corrupt VP8 WebP keyframe.');
    }
    const width = readUint16LE(bytes, 26) & 0x3fff;
    const height = readUint16LE(bytes, 28) & 0x3fff;
    if (isValidImageDimensions(width, height)) {
      return { width, height };
    }
  } else if (chunkHeader === 'VP8L' && bytes.byteLength >= 25) {
    if (bytes[20] !== 0x2f) {
      throw new InvalidImageAssetError('Corrupt VP8L lossless WebP header.');
    }
    const b0 = bytes[21]!;
    const b1 = bytes[22]!;
    const b2 = bytes[23]!;
    const b3 = bytes[24]!;
    const bits = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    if (isValidImageDimensions(width, height)) {
      return { width, height };
    }
  } else if (chunkHeader === 'VP8X' && bytes.byteLength >= 30) {
    const width = readUint24LE(bytes, 24) + 1;
    const height = readUint24LE(bytes, 27) + 1;
    if (isValidImageDimensions(width, height)) {
      return { width, height };
    }
  }
  throw new InvalidImageAssetError('Unsupported, corrupt, or oversized WebP chunk layout.');
}

/**
 * Validates binary image uploads via magic-byte headers (never trusting file extensions or headers),
 * explicitly rejecting SVG/XML/HTML payloads and extracting bounded pixel dimensions.
 */
export function validateBinaryImageAsset(bytes: Uint8Array): ValidatedBinaryAsset {
  if (bytes.byteLength === 0) {
    throw new InvalidImageAssetError('Image payload cannot be empty.');
  }
  if (bytes.byteLength > MAX_ASSET_UPLOAD_BYTES) {
    throw new InvalidImageAssetError(`Image exceeds ${MAX_ASSET_UPLOAD_BYTES} byte upload limit.`);
  }

  const headText = Buffer.from(bytes.subarray(0, Math.min(256, bytes.byteLength)))
    .toString('utf8')
    .trimStart()
    .toLowerCase();
  if (
    headText.startsWith('<svg') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html')
  ) {
    throw new InvalidImageAssetError('SVG and HTML/XML uploads are blocked for security; upload PNG, JPEG, or WebP.');
  }

  let mimeType: AllowedImageMimeType;
  let dims: { width: number; height: number };

  if (hasPrefix(bytes, PNG_SIGNATURE)) {
    mimeType = 'image/png';
    dims = parsePngDimensions(bytes);
  } else if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    mimeType = 'image/jpeg';
    dims = parseJpegDimensions(bytes);
  } else if (
    bytes.byteLength >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 4) === 'WEBP'
  ) {
    mimeType = 'image/webp';
    dims = parseWebpDimensions(bytes);
  } else {
    throw new InvalidImageAssetError('Unsupported image format. Only valid PNG, JPEG, and WebP files are accepted.');
  }

  const id = crypto.createHash('sha256').update(bytes).digest('hex');
  return {
    id,
    mimeType,
    byteSize: bytes.byteLength,
    width: dims.width,
    height: dims.height,
    bytes,
  };
}
