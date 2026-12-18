/** Canonical application database & backup schema version (v2 whiteboard + assets + FTS5). */
export const APP_SCHEMA_VERSION = 2 as const;

/** All board/backup schema versions accepted for load and import. */
export const SUPPORTED_SCHEMA_VERSIONS = [1, 2] as const;

/** Default loopback HTTP listening port. */
export const DEFAULT_PORT = 47831;

/** Default SQLite database path relative to working directory. */
export const DEFAULT_DB_PATH = './data/mindmaps.db';

/** Maximum HTTP body size for board save/create requests (4 MiB). */
export const MAX_BOARD_SAVE_BYTES = 4 * 1024 * 1024;

/** Maximum HTTP body size for workspace JSON backup import (64 MiB). */
export const MAX_WORKSPACE_BACKUP_BYTES = 64 * 1024 * 1024;

/** Maximum HTTP body size for settings/metadata updates (16 KiB). */
export const MAX_SETTINGS_BYTES = 16 * 1024;

/** Maximum binary upload size per pasted/uploaded raster asset (10 MiB). */
export const MAX_ASSET_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Maximum raw Markdown import size (2 MiB). */
export const MAX_MARKDOWN_INPUT_BYTES = 2 * 1024 * 1024;

/** Maximum raw Mermaid flowchart/diagram input size (512 KiB). */
export const MAX_MERMAID_INPUT_BYTES = 512 * 1024;

/** Maximum number of canvas elements / mindmap nodes allowed per board. */
export const MAX_NODES_PER_BOARD = 5000;

/** Maximum allowed mindmap tree nesting depth (root is depth 1). */
export const MAX_TREE_DEPTH = 64;

/** Maximum character length of a single mindmap node or shape topic text. */
export const MAX_NODE_TOPIC_CHARS = 10000;

/** Maximum polyline points permitted in a single freehand stroke. */
export const MAX_FREEHAND_POINTS = 10000;

/** Maximum in-memory operational undo stack depth per board session. */
export const MAX_UNDO_STEPS = 100;

/** Maximum width or height (px) permitted for uploaded binary image assets. */
export const MAX_ASSET_DIMENSION_PX = 16384;

/** Maximum byte size for sanitized lightweight thumbnail SVGs. */
export const MAX_THUMBNAIL_SVG_BYTES = 128 * 1024;

/** Canonical lowercase 64-char SHA-256 hex digest format. */
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

/** Grace period (ms) before GC sweeps unreferenced binary assets so undo/redo stays safe. */
export const ASSET_ORPHAN_GRACE_MS = 30 * 60 * 1000;

/** Debounce interval before persisting local edits to SQLite. */
export const AUTOSAVE_DEBOUNCE_MS = 750;

/** Minimum interval between consecutive write calls per tab (<= 2 writes/sec/tab). */
export const MIN_WRITE_INTERVAL_MS = 500;

/** Maximum width or height in pixels for PNG/JPEG raster export. */
export const MAX_RASTER_EDGE_PX = 8192;

/** Maximum total pixel count (width * height) for PNG/JPEG raster export. */
export const MAX_RASTER_TOTAL_PIXELS = 33_554_432;

/** Custom request header required on mutating loopback API requests. */
export const CUSTOM_REQUEST_HEADER = 'x-requested-with';

/** Static header value sent by the mindmap web client on mutating calls. */
export const CUSTOM_REQUEST_HEADER_VALUE = 'mindmap-client';

/** Strictly permitted binary upload MIME types (SVG is forbidden to block stored XSS). */
export const ALLOWED_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

/** Preset theme accent colors available for nodes, shapes, and connectors. */
export const MINDMAP_NODE_COLOR_PRESETS = [
  'default',
  'blue',
  'green',
  'amber',
  'purple',
  'rose',
] as const;

export type MindmapNodeColorPreset = (typeof MINDMAP_NODE_COLOR_PRESETS)[number];

/** Built-in mindmap starter templates available when creating a new board. */
export const MINDMAP_TEMPLATE_IDS = [
  'classic',
  'organic',
  'capsule-mind',
  'vivid-grid',
  'concept-pastel',
  'business-hybrid',
  'logic-right',
  'hierarchy-down',
] as const;

export type MindmapTemplateId = (typeof MINDMAP_TEMPLATE_IDS)[number];

/** Multi-branch palette inspired by organic flow mindmaps (orange, blue, violet, cyan, green, pink). */
export const ORGANIC_BRANCH_PALETTE = [
  '#f59e0b',
  '#3b82f6',
  '#8b5cf6',
  '#06b6d4',
  '#10b981',
  '#ec4899',
] as const;
