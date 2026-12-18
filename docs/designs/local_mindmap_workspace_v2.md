# Local Mindmap Workspace — v2 Architecture & Implementation Design

> **Supersedes / Extends:** [local_mindmap_workspace.md](./local_mindmap_workspace.md) (v1 baseline) and closes all audit gaps logged in [../../2026-12-18_DRIFT_REPORT.md](../../2026-12-18_DRIFT_REPORT.md).

## 1. Goals & Strict Privacy Invariants

Version 2 expands the local-first single-user workspace from a strict single-tree mindmap editor (`schemaVersion: 1`) into a mixed **Mindmap + Whiteboard + Flowchart + Local Asset** workspace (`schemaVersion: 2`), while preserving all v1 local privacy, licensing, and offline guarantees:

1. **Zero Outbound Network Traffic:** All client bundles, `@fontsource/inter` fonts, icon SVGs (`lucide-react`), Mermaid parser logic, Pure-SVG export, and thumbnail generation execute offline on `http://127.0.0.1` only.
2. **Permissive OSI Dependencies Only:** `Apache-2.0` project license. `npm run check:licenses` enforces production dependencies against `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `0BSD`, and `OFL-1.1`.
   - `@plait-board/mermaid-to-drawnix` / `mermaid@10.9.3` were **explicitly rejected** because they transitively depend on `elkjs@0.9.0` (`EPL-2.0` copyleft) and `dompurify <3.1.7`. Replaced by a zero-dependency in-repo parser (`src/client/editor/mermaidImport.ts`).
3. **SVG XSS Prevention:** Binary image uploads and node/canvas image attachments strictly allow magic-byte validated `PNG`, `JPEG`, and `WebP` rasters; **SVG image uploads and `data:image/svg+xml` URIs are blocked** on both client and server.
4. **Loopback-Only Bind & Origin Hardening:** Fastify binds exclusively to `127.0.0.1`, validates `Host`, `Origin`, `Sec-Fetch-Site`, and mutating `X-Requested-With: local-mindmap-ui` headers, and serves strict CSP (`script-src 'self'; object-src 'none'; connect-src 'self'`).

---

## 2. Pre-v2 Drift Closures

All five minor/incomplete v1 drift findings from `2026-12-18_DRIFT_REPORT.md` were closed:

- **Deleted-Board (`404`) Save Recovery:** On `PUT /api/boards/:id` -> `404 BOARD_NOT_FOUND`, `useBoardSession` preserves the in-memory `draftDocRef`, surfaces `data-testid="deleted-board-banner"`, and exposes **"Save as New Board"** (`deleted-save-new-btn`) and **"Download Backup JSON"** (`deleted-download-json-btn`).
- **Hard Write-Rate Throttle (`<= 2 writes/sec/tab`):** `useBoardSession.ts` enforces a `>= 500ms` cooldown between live `PUT` autosave dispatches while coalescing pending drafts cleanly.
- **`PureSvgExporter` Font & Emoji Parity:** `domTextLineMeasurer` preserves computed emoji foreground colors instead of hardcoding `#181c24`, and aligns non-code SVG `<text>` font stacks (`-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Inter', sans-serif`) with live Plait rendering.
- **Transactional Rollback Verification:** `tests/integration/sqliteRepository.test.ts` explicitly verifies `importBackup` rolls back board rows when an embedded asset fails magic-byte validation.
- **System Theme E2E Coverage:** `tests/e2e/offlineIsolationAndExport.spec.ts` explicitly clicks `theme-btn-system` alongside `light` and `dark` checks on Chromium and WebKit.

---

## 3. v2 Capabilities Architecture

### 3.1 Milestone 2A — Templates, Whiteboard Drawing & Freehand Strokes

- **Built-In Mindmap Templates & Node Controls (`src/shared/templates.ts`, `NewBoardModal.tsx`, `NodeFormatPopover.tsx`):**
  - Creating a new board opens `NewBoardModal` with 8 offline SVG-previewed style templates: **Classic Mindmap** (current default), **Organic Flow** (box-free underline leaves + curved colorful branches), **Vivid Capsule**, **Navy Hub & Cards**, **Concept Pastel**, **Business Hybrid** (level-1 solid pills + level-2 colored underline leaves), **Logic Outline**, and **Hierarchy Chart**.
  - `mindmapGuardPlugin.ts` auto-inherits `underline` + `branchShape` + palette colors when adding branches to underline subtrees (`Tab` / `Enter`) and preserves template fills across Light/Dark theme toggles (`board.applyTheme`).
  - `NodeFormatPopover.tsx` adds per-node `Box` / `Underline` shape toggles, `Curve` / `Step` branch styles, and `downward` layout support, backed by unified contrast rules in `src/client/styles/plait.css`.
- **Coexisting Canvas Elements (`schemaVersion: 2`):**
  - `@plait/draw` (`0.92.3`, MIT) geometries (`rectangle`, `ellipse`, `diamond`), flowchart shapes, `arrow-line` connectors (`straight`, `curve`, `elbow`), `vector-line`, `table`/`swimlane`, and standalone `image` elements coexist alongside one optional `@plait/mind` tree (`isRoot` mindmap validation preserved via `validateMindTreeInvariants`).
  - `src/client/editor/freehandPlugin.ts` implements `withFreehand` (`type: 'freehand'`), recording pointer trails capped at `MAX_FREEHAND_POINTS`, converting polylines into smooth quadratic midpoint SVG paths (`buildSmoothFreehandPath`), and supporting hit detection, marquee selection, drag, delete, and Light/Dark stroke theming.
  - `MindmapCanvas.tsx` manages `BoardCreationMode.drawing` paired with `BoardTransforms.updatePointerType`, exposing drawing tools in `Toolbar.tsx` and contextual shape/arrow/stroke editing in `DrawFormatPopover.tsx`.

### 3.2 Milestone 2B — Content-Addressed SQLite Binary Assets

- **SQLite Storage (`src/server/db/sqlite.ts`, `boardRepository.ts`):**
  - `assets (id TEXT PRIMARY KEY, mime_type TEXT, byte_size INTEGER, width INTEGER, height INTEGER, data BLOB, created_at INTEGER, orphan_since INTEGER)` keyed by SHA-256 hex digest for deduplication across boards and imports.
  - `board_assets (board_id TEXT, asset_id TEXT)` foreign-keyed junction table updated on board create/update (`collectDocumentAssetIds`).
  - **Undo-Safe Orphan GC:** When an image is removed from all boards, `orphan_since` is stamped and assets remain resolvable for a 30-minute grace window (`sweepOrphanAssets`), so Ctrl/Cmd+Z undo restores `/api/assets/<sha256>` seamlessly before cleanup.
- **Validation & API Routes (`src/server/db/assetValidation.ts`, `apiRouter.ts`, `security.ts`):**
  - `validateAndParseRasterImage` verifies magic bytes (`PNG` IHDR, `JPEG` SOFn, `WebP` VP8/VP8L/VP8X), rejects `<svg` / `<?xml` / `<!doctype` / `<html` payloads, parses dimensions natively without `node-gyp` native addons, and enforces size/dimension ceilings (`MAX_IMAGE_ASSET_BYTES`, `MAX_IMAGE_DIMENSION_PX`).
  - Routes: `POST /api/assets` (accepts raw binary PNG/JPEG/WebP up to byte ceiling) and `GET /api/assets/:id` (immutable private cache headers + `nosniff` + `Content-Security-Policy: sandbox`).
  - v2 JSON backups bundle referenced `assets` as base64 entries for full offline workspace portability.
- **Canvas Rendering & Taint-Free Pure-SVG Export (`mindmapGuardPlugin.ts`, `offscreenRender.tsx`, `pureSvgSerializer.ts`):**
  - `createLocalMindmapGuardPlugin` attaches `board.renderImage` (handling both initial `imageItem` and `{ isFocus }` selection updates cleanly) and intercepts clipboard image file pastes.
  - `renderBoardToPureSvg` resolves all same-origin `/api/assets/<sha256>` images referenced in the board to inline `data:image/...;base64,...` URIs before serialization.
  - `serializeMindmapToPureSvg` replaces every `<foreignObject>` image with pure SVG `<image x y width height href="data:..." preserveAspectRatio="xMidYMid meet" />`, ensuring Chromium and Safari/WebKit rasterize canvas-with-assets cleanly without CORS or `foreignObject` tainting.

### 3.3 Milestone 2C — Folders, Tags, Vector SVG Thumbnails & `FTS5` Search

- **Metadata & Taxonomy:**
  - `folders (id, name, created_at)` table + CRUD routes (`GET/POST /api/folders`, `PATCH/DELETE /api/folders/:id`) with `409 FOLDER_NAME_CONFLICT` mapped cleanly to inline UI error state (`Sidebar.tsx`).
  - `boards` stores nullable `folder_id` (`ON DELETE SET NULL`), JSON `tags` array, and sanitized lightweight `thumbnail_svg` (`sanitizeThumbnailSvg` allows `<svg>`/`<g>`/`<path>`/`<rect>`/`<circle>`/`<ellipse>`/`<line>`/`<polyline>`/`<polygon>` with `xmlns` and safe hex colors while blocking `<script>`, `<foreignObject>`, `<image>`, `on*=`, `url(`, and remote links).
  - `src/client/editor/thumbnailGenerator.ts` derives crisp static SVG previews deterministically from board geometry/topics.
- **Full-Text Search (`boards_fts`):**
  - SQLite `FTS5` virtual table (`boards_fts`) indexes `board_id UNINDEXED`, `title`, `tags`, and `content` (`extractDocumentSearchText`). `GET /api/search?q=...&folderId=...&tag=...` returns ranked snippets with safe FTS query token escaping.

### 3.4 Milestone 2D — Offline Mermaid-to-Flowchart & Mindmap

- `src/client/editor/mermaidImport.ts` parses:
  - Mermaid `flowchart` / `graph` (`TD`, `TB`, `LR`, `RL`, `BT`), `subgraph` containers, node shapes (`[...]`, `([...])`, `{...}`, `[(...)]`, `((...))`, `[[...]]`), solid/dashed/thick labeled edges (`-->`, `-.->`, `==>`, `--label-->`, `-->|label|`), stripping `click` / `href` directives and raw HTML tags with warnings.
  - Mermaid `mindmap` indented hierarchies into `@plait/mind` trees (`root(...)`, `[...]`, `((...))`, `(...)`).
- `MermaidImportModal.tsx` inserts elements onto the active canvas (`mmd-mode-canvas`) or creates a new board (`mmd-mode-new-board`).

---

## 4. Database Migration Strategy (`user_version: 1 -> 2`)

When opening an existing v1 SQLite database (`PRAGMA user_version = 1`):

1. `openMindmapDatabase` skips only the seed step and creates an atomic backup at `<dbDir>/pre-v2-<timestamp>.db` via `sqlite.backup()` before mutating schema.
2. Executes transactional v2 DDL: creates `folders`, `assets`, `board_assets`, `boards_fts`, adds `folder_id`, `tags`, and `thumbnail_svg` columns to `boards`, and backfills `boards_fts` rows from all existing boards.
3. Advances `PRAGMA user_version = 2`. Opening a newer schema version (`> 2`) fails fast with `SchemaVersionError`.
