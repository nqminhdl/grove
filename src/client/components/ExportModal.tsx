import { Download, Printer, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ResolvedTheme } from '../state/useThemePreference.ts';

export type ExportFormat = 'png' | 'jpeg' | 'pdf';
export type RasterThemeOption = 'match' | 'light' | 'dark';
export type PdfThemeOption = 'light-paper' | 'match';

export interface ExportPreviewResult {
  svgString: string;
  backgroundHex: string;
  warnings: string[];
}

interface ExportModalProps {
  open: boolean;
  boardTitle: string;
  resolvedTheme: ResolvedTheme;
  onClose: () => void;
  onBuildPreviewSvg: (options: {
    targetTheme: ResolvedTheme;
    transparent: boolean;
  }) => Promise<ExportPreviewResult>;
  onExportRaster: (options: {
    format: 'png' | 'jpeg';
    targetTheme: ResolvedTheme;
    transparent: boolean;
    filename: string;
  }) => Promise<{ warnings: string[]; cancelled?: boolean }>;
  onExportPdf: (options: {
    targetTheme: ResolvedTheme;
    filename: string;
  }) => Promise<{ warnings: string[] }>;
}

export function ExportModal({
  open,
  boardTitle,
  resolvedTheme,
  onClose,
  onBuildPreviewSvg,
  onExportRaster,
  onExportPdf,
}: ExportModalProps) {
  const [format, setFormat] = useState<ExportFormat>('png');
  const [rasterThemeOption, setRasterThemeOption] = useState<RasterThemeOption>('match');
  const [pdfThemeOption, setPdfThemeOption] = useState<PdfThemeOption>('light-paper');
  const [transparentPng, setTransparentPng] = useState(false);
  const [previewBg, setPreviewBg] = useState('#ffffff');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);

  const effectiveTargetTheme: ResolvedTheme =
    format === 'pdf'
      ? pdfThemeOption === 'light-paper'
        ? 'light'
        : resolvedTheme
      : rasterThemeOption === 'match'
        ? resolvedTheme
        : rasterThemeOption;

  const effectiveTransparent = format === 'png' && transparentPng;

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setError(null);

    void onBuildPreviewSvg({
      targetTheme: effectiveTargetTheme,
      transparent: effectiveTransparent,
    })
      .then((res) => {
        if (cancelled) return;
        setPreviewBg(res.backgroundHex);
        setWarnings(res.warnings);

        const host = previewContainerRef.current;
        if (host !== null) {
          host.replaceChildren();
          const parser = new DOMParser();
          const parsedDoc = parser.parseFromString(res.svgString, 'image/svg+xml');
          const svgEl = parsedDoc.documentElement;
          if (svgEl !== null && svgEl.tagName.toLowerCase() === 'svg') {
            host.appendChild(document.importNode(svgEl, true));
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to build export preview.');
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveTargetTheme, effectiveTransparent, onBuildPreviewSvg, open]);

  if (!open) {
    return null;
  }

  const safeSlug =
    boardTitle
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'mindmap';

  const handleTriggerExport = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (format === 'pdf') {
        const res = await onExportPdf({
          targetTheme: effectiveTargetTheme,
          filename: `${safeSlug}.pdf`,
        });
        setWarnings(res.warnings);
      } else {
        const res = await onExportRaster({
          format,
          targetTheme: effectiveTargetTheme,
          transparent: effectiveTransparent,
          filename: `${safeSlug}.${format === 'jpeg' ? 'jpg' : 'png'}`,
        });
        setWarnings(res.warnings);
        if (!res.cancelled) {
          onClose();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Export mindmap">
      <div className="modal-card">
        <div className="modal-header">
          <h3>Export Mindmap</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', gap: 8 }}>
            {(['png', 'jpeg', 'pdf'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                className={`text-btn ${format === fmt ? 'primary' : ''}`}
                onClick={() => setFormat(fmt)}
                data-testid={`export-format-${fmt}`}
              >
                {fmt.toUpperCase()}
              </button>
            ))}
          </div>

          {format !== 'pdf' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label className="field-label">
                Export Theme
                <select
                  className="select-input"
                  value={rasterThemeOption}
                  onChange={(e) => setRasterThemeOption(e.target.value as RasterThemeOption)}
                  data-testid="export-raster-theme"
                >
                  <option value="match">Match current ({resolvedTheme})</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select>
              </label>

              {format === 'png' && (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={transparentPng}
                    onChange={(e) => setTransparentPng(e.target.checked)}
                    data-testid="export-png-transparent"
                  />
                  Transparent background (PNG only)
                </label>
              )}
            </div>
          ) : (
            <label className="field-label">
              Print / PDF Theme
              <select
                className="select-input"
                value={pdfThemeOption}
                onChange={(e) => setPdfThemeOption(e.target.value as PdfThemeOption)}
                data-testid="export-pdf-theme"
              >
                <option value="light-paper">Light paper (recommended for printing)</option>
                <option value="match">Match current ({resolvedTheme})</option>
              </select>
            </label>
          )}

          <div
            ref={previewContainerRef}
            className="preview-box"
            style={{
              backgroundColor: effectiveTransparent ? 'transparent' : previewBg,
              backgroundImage: effectiveTransparent
                ? 'repeating-conic-gradient(#cbd5e1 0% 25%, #ffffff 0% 50%)'
                : undefined,
              backgroundSize: effectiveTransparent ? '16px 16px' : undefined,
            }}
            data-testid="export-svg-preview"
          />

          {warnings.length > 0 && (
            <div className="warning-box" data-testid="export-warnings">
              {warnings.map((w, idx) => (
                <div key={`${idx}-${w}`}>{w}</div>
              ))}
            </div>
          )}

          {error !== null && (
            <div className="error-box" data-testid="export-error">
              {error}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="text-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="text-btn primary"
            disabled={busy}
            onClick={() => void handleTriggerExport()}
            data-testid="export-submit-btn"
          >
            {format === 'pdf' ? <Printer size={14} /> : <Download size={14} />}
            {busy ? 'Exporting...' : format === 'pdf' ? 'Print / Save PDF' : `Export ${format.toUpperCase()}`}
          </button>
        </div>
      </div>
    </div>
  );
}
