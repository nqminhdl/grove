import { MAX_RASTER_EDGE_PX, MAX_RASTER_TOTAL_PIXELS } from '../../shared/limits.ts';
import { triggerBlobDownload } from '../state/useBoardSession.ts';

export interface RasterScaleCalculation {
  width: number;
  height: number;
  scale: number;
  clamped: boolean;
  warning: string | null;
}

export function computeClampedRasterDimensions(
  svgWidth: number,
  svgHeight: number,
  requestedScale = 2,
): RasterScaleCalculation {
  const safeW = Math.max(1, svgWidth);
  const safeH = Math.max(1, svgHeight);
  let scale = Math.max(0.1, requestedScale);
  let clamped = false;

  if (safeW * scale > MAX_RASTER_EDGE_PX) {
    scale = MAX_RASTER_EDGE_PX / safeW;
    clamped = true;
  }
  if (safeH * scale > MAX_RASTER_EDGE_PX) {
    scale = Math.min(scale, MAX_RASTER_EDGE_PX / safeH);
    clamped = true;
  }
  if (safeW * scale * (safeH * scale) > MAX_RASTER_TOTAL_PIXELS) {
    scale = Math.min(scale, Math.sqrt(MAX_RASTER_TOTAL_PIXELS / (safeW * safeH)));
    clamped = true;
  }

  const width = Math.max(1, Math.floor(safeW * scale));
  const height = Math.max(1, Math.floor(safeH * scale));

  return {
    width,
    height,
    scale,
    clamped,
    warning: clamped
      ? `Export scale clamped to ${width}×${height} px to stay within browser canvas limits.`
      : null,
  };
}

interface FilePickerWritable {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
}

interface FilePickerHandle {
  createWritable: () => Promise<FilePickerWritable>;
}

type ShowSaveFilePickerFn = (options: {
  suggestedName?: string;
  types?: Array<{ description?: string; accept: Record<string, string[]> }>;
}) => Promise<FilePickerHandle>;

async function saveBlobWithPickerOrDownload(
  blob: Blob,
  filename: string,
  mimeType: 'image/png' | 'image/jpeg',
): Promise<{ cancelled: boolean }> {
  const picker = (window as unknown as { showSaveFilePicker?: ShowSaveFilePickerFn })
    .showSaveFilePicker;

  if (typeof picker === 'function') {
    try {
      const ext = mimeType === 'image/png' ? '.png' : '.jpg';
      const handle = await picker({
        suggestedName: filename,
        types: [
          {
            description: mimeType === 'image/png' ? 'PNG Image' : 'JPEG Image',
            accept: { [mimeType]: [ext] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return { cancelled: false };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return { cancelled: true };
      }
      if (
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error as { name: string }).name === 'AbortError'
      ) {
        return { cancelled: true };
      }
      const errName =
        typeof error === 'object' && error !== null && 'name' in error
          ? String((error as { name: unknown }).name)
          : '';
      if (errName === 'SecurityError' || errName === 'NotAllowedError') {
        // Picker needs a fresh user gesture; fall back to a regular download.
        triggerBlobDownload(blob, filename);
        return { cancelled: false };
      }
      throw error;
    }
  }

  triggerBlobDownload(blob, filename);
  return { cancelled: false };
}

/**
 * Decodes an origin-clean pure SVG via `blob:` URL onto an offscreen canvas,
 * fills opaque background for JPEG (and non-transparent PNG), and saves via File System Access API
 * or `<a download>` fallback without taints across Safari, Chromium, and Firefox.
 */
export async function exportPureSvgToRaster(options: {
  svgString: string;
  svgWidth: number;
  svgHeight: number;
  format: 'png' | 'jpeg';
  transparent: boolean;
  backgroundHex: string;
  filename: string;
}): Promise<{ warnings: string[]; cancelled: boolean }> {
  const warnings: string[] = [];
  const requestedScale =
    typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
      ? Math.min(2, Math.max(1, window.devicePixelRatio))
      : 2;

  const dims = computeClampedRasterDimensions(options.svgWidth, options.svgHeight, requestedScale);
  if (dims.warning !== null) {
    warnings.push(dims.warning);
  }

  const svgBlob = new Blob([options.svgString], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to decode pure SVG into raster image.'));
      image.src = svgUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;

    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      throw new Error('Could not obtain 2D canvas context for export.');
    }

    // Always fill an opaque solid background for JPEG (and opaque PNG) so transparent areas never turn black.
    if (options.format === 'jpeg' || !options.transparent) {
      ctx.fillStyle = options.backgroundHex;
      ctx.fillRect(0, 0, dims.width, dims.height);
    }

    ctx.drawImage(img, 0, 0, dims.width, dims.height);

    const mimeType: 'image/png' | 'image/jpeg' =
      options.format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const encodedBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob === null) {
            reject(new Error(`Canvas encoding returned empty ${options.format.toUpperCase()} blob.`));
            return;
          }
          resolve(blob);
        },
        mimeType,
        options.format === 'jpeg' ? 0.92 : undefined,
      );
    });

    const saveOutcome = await saveBlobWithPickerOrDownload(
      encodedBlob,
      options.filename,
      mimeType,
    );
    return { warnings, cancelled: saveOutcome.cancelled };
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
