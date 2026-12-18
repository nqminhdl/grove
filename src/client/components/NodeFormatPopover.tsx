import { ATTACHED_ELEMENT_CLASS_NAME } from '@plait/core';
import type { MindLayoutType } from '@plait/layouts';
import { ExternalLink, ImagePlus, Link2, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  MINDMAP_NODE_COLOR_PRESETS,
  type MindmapNodeColorPreset,
} from '../../shared/limits.ts';
import { validateSafeHttpUrl } from '../../shared/sanitize.ts';
import type { MindElement } from '../../shared/schema.ts';

interface NodeFormatPopoverProps {
  selectedNode: MindElement;
  onSetLayout: (layout: MindLayoutType) => void;
  onSetNodeShape: (shape: 'round-rectangle' | 'underline') => void;
  onSetBranchShape: (branchShape: 'bight' | 'polyline') => void;
  onToggleEmoji: (emojiName: string) => void;
  onSetNodeColor: (preset: MindmapNodeColorPreset) => void;
  onSetNodeLink: (url: string) => { ok: boolean; error?: string };
  onAttachNodeImage: (file: File) => void;
  onRemoveNodeImage: () => void;
}

const EMOJI_PRESETS = ['🚀', '✅', '⚠️', '💡', '📌', '❓'] as const;

const SWATCH_STYLES: Record<MindmapNodeColorPreset, string> = {
  default: 'linear-gradient(135deg, #f8fafc 50%, #475569 50%)',
  blue: '#3b82f6',
  green: '#22c55e',
  amber: '#f59e0b',
  purple: '#a855f7',
  rose: '#f43f5e',
};

export function NodeFormatPopover({
  selectedNode,
  onSetLayout,
  onSetNodeShape,
  onSetBranchShape,
  onToggleEmoji,
  onSetNodeColor,
  onSetNodeLink,
  onAttachNodeImage,
  onRemoveNodeImage,
}: NodeFormatPopoverProps) {
  const [editingLink, setEditingLink] = useState(false);
  const [linkInput, setLinkInput] = useState(selectedNode.data.link ?? '');
  const [linkError, setLinkError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setLinkInput(selectedNode.data.link ?? '');
    setLinkError(null);
    setEditingLink(false);
  }, [selectedNode.id, selectedNode.data.link]);

  const activeEmojiSet = new Set((selectedNode.data.emojis ?? []).map((e) => e.name));
  const safeNodeLink =
    selectedNode.data.link !== undefined ? validateSafeHttpUrl(selectedNode.data.link) : null;

  const handleSaveLink = (): void => {
    const res = onSetNodeLink(linkInput);
    if (!res.ok) {
      setLinkError(res.error ?? 'Invalid URL');
      return;
    }
    setLinkError(null);
    setEditingLink(false);
  };

  return (
    <div
      className={`node-popover ${ATTACHED_ELEMENT_CLASS_NAME}`}
      role="region"
      aria-label="Selected node formatting"
      data-testid="node-format-popover"
    >
      <div className="popover-section">
        <span className="popover-label">Emoji</span>
        {EMOJI_PRESETS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className={`emoji-btn ${activeEmojiSet.has(emoji) ? 'active' : ''}`}
            title={`Toggle ${emoji}`}
            onClick={() => onToggleEmoji(emoji)}
          >
            {emoji}
          </button>
        ))}
      </div>

      <div className="popover-section">
        <span className="popover-label">Color</span>
        {MINDMAP_NODE_COLOR_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className="color-swatch"
            title={`Apply ${preset} node color`}
            aria-label={`Color ${preset}`}
            style={{ background: SWATCH_STYLES[preset] }}
            onClick={() => onSetNodeColor(preset)}
          />
        ))}
      </div>

      <div className="popover-section">
        <span className="popover-label">Layout</span>
        {(['standard', 'right', 'left', 'downward'] as const).map((layout) => (
          <button
            key={layout}
            type="button"
            className={`icon-btn ${selectedNode.layout === layout ? 'active' : ''}`}
            onClick={() => onSetLayout(layout as MindLayoutType)}
          >
            {layout === 'downward' ? 'down' : layout}
          </button>
        ))}
      </div>

      <div className="popover-section">
        <span className="popover-label">Node</span>
        <button
          type="button"
          className={`icon-btn ${(selectedNode.shape ?? 'round-rectangle') === 'round-rectangle' ? 'active' : ''}`}
          onClick={() => onSetNodeShape('round-rectangle')}
          data-testid="node-shape-box"
        >
          Box
        </button>
        <button
          type="button"
          className={`icon-btn ${selectedNode.shape === 'underline' ? 'active' : ''}`}
          onClick={() => onSetNodeShape('underline')}
          data-testid="node-shape-underline"
        >
          Underline
        </button>
      </div>

      <div className="popover-section">
        <span className="popover-label">Branch</span>
        <button
          type="button"
          className={`icon-btn ${(selectedNode.branchShape ?? 'bight') === 'bight' ? 'active' : ''}`}
          onClick={() => onSetBranchShape('bight')}
          data-testid="branch-shape-bight"
        >
          Curve
        </button>
        <button
          type="button"
          className={`icon-btn ${selectedNode.branchShape === 'polyline' ? 'active' : ''}`}
          onClick={() => onSetBranchShape('polyline')}
          data-testid="branch-shape-polyline"
        >
          Step
        </button>
      </div>

      <div className="popover-section">
        <button
          type="button"
          className={`icon-btn ${editingLink || safeNodeLink !== null ? 'active' : ''}`}
          onClick={() => setEditingLink((prev) => !prev)}
          title="Edit node link"
        >
          <Link2 size={14} />
          Link
        </button>
        {safeNodeLink !== null && (
          <a
            href={safeNodeLink}
            target="_blank"
            rel="noopener noreferrer"
            className="icon-btn"
            title={safeNodeLink}
          >
            <ExternalLink size={14} />
            Open
          </a>
        )}
        <button
          type="button"
          className="icon-btn"
          title="Attach image to node (PNG/JPEG/WebP)"
          onClick={() => imageInputRef.current?.click()}
          data-testid="node-attach-image-btn"
        >
          <ImagePlus size={14} />
          Image
        </button>
        {selectedNode.data.image !== undefined && (
          <button
            type="button"
            className="icon-btn"
            title="Remove node image"
            aria-label="Remove node image"
            onClick={onRemoveNodeImage}
            data-testid="node-remove-image-btn"
          >
            <Trash2 size={13} />
          </button>
        )}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file !== undefined) {
              onAttachNodeImage(file);
            }
            e.target.value = '';
          }}
          data-testid="node-image-file-input"
        />
      </div>

      {editingLink && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            width: '100%',
            paddingTop: 4,
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <input
            type="url"
            className="text-input"
            placeholder="https://example.com"
            value={linkInput}
            onChange={(e) => setLinkInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                handleSaveLink();
              }
            }}
          />
          <button type="button" className="text-btn primary" onClick={handleSaveLink}>
            Apply
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              onSetNodeLink('');
              setLinkInput('');
              setEditingLink(false);
            }}
          >
            Clear
          </button>
          {linkError !== null && (
            <span style={{ color: 'var(--danger)', fontSize: 12 }}>{linkError}</span>
          )}
        </div>
      )}
    </div>
  );
}
