import { ATTACHED_ELEMENT_CLASS_NAME } from '@plait/core';
import {
  MINDMAP_NODE_COLOR_PRESETS,
  type MindmapNodeColorPreset,
} from '../../shared/limits.ts';
import type { PlaitCanvasElement } from '../../shared/schema.ts';

interface DrawFormatPopoverProps {
  selectedElement: PlaitCanvasElement;
  onUpdateStyle: (options: {
    colorPreset?: MindmapNodeColorPreset;
    strokeWidth?: number;
    strokeStyle?: 'solid' | 'dashed' | 'dotted';
    arrowShape?: 'straight' | 'curve' | 'elbow';
  }) => void;
}

const SWATCH_STYLES: Record<MindmapNodeColorPreset, string> = {
  default: 'linear-gradient(135deg, #f8fafc 50%, #475569 50%)',
  blue: '#3b82f6',
  green: '#22c55e',
  amber: '#f59e0b',
  purple: '#a855f7',
  rose: '#f43f5e',
};

export function DrawFormatPopover({ selectedElement, onUpdateStyle }: DrawFormatPopoverProps) {
  const isImage = selectedElement.type === 'image';
  const isArrow = selectedElement.type === 'arrow-line';
  if (isImage) {
    return null;
  }

  const currentWidth = 'strokeWidth' in selectedElement ? selectedElement.strokeWidth ?? 2 : 2;
  const currentStyle = 'strokeStyle' in selectedElement ? selectedElement.strokeStyle ?? 'solid' : 'solid';
  const currentArrowShape = isArrow ? selectedElement.shape : undefined;

  return (
    <div
      className={`node-popover ${ATTACHED_ELEMENT_CLASS_NAME}`}
      role="region"
      aria-label="Selected shape formatting"
      data-testid="draw-format-popover"
    >
      <div className="popover-section">
        <span className="popover-label">Color</span>
        {MINDMAP_NODE_COLOR_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className="color-swatch"
            title={`Apply ${preset} style`}
            aria-label={`Shape color ${preset}`}
            style={{ background: SWATCH_STYLES[preset] }}
            onClick={() => onUpdateStyle({ colorPreset: preset })}
          />
        ))}
      </div>

      <div className="popover-section">
        <span className="popover-label">Stroke</span>
        {([2, 3, 5] as const).map((w) => (
          <button
            key={w}
            type="button"
            className={`icon-btn ${currentWidth === w ? 'active' : ''}`}
            onClick={() => onUpdateStyle({ strokeWidth: w })}
          >
            {w}px
          </button>
        ))}
      </div>

      <div className="popover-section">
        <span className="popover-label">Line</span>
        {(['solid', 'dashed', 'dotted'] as const).map((style) => (
          <button
            key={style}
            type="button"
            className={`icon-btn ${currentStyle === style ? 'active' : ''}`}
            onClick={() => onUpdateStyle({ strokeStyle: style })}
          >
            {style}
          </button>
        ))}
      </div>

      {isArrow && (
        <div className="popover-section">
          <span className="popover-label">Route</span>
          {(['straight', 'curve', 'elbow'] as const).map((shape) => (
            <button
              key={shape}
              type="button"
              className={`icon-btn ${currentArrowShape === shape ? 'active' : ''}`}
              onClick={() => onUpdateStyle({ arrowShape: shape })}
            >
              {shape}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
