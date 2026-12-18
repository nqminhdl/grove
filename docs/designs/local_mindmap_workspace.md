# Local Mindmap Workspace (Mindmap-First)

* **Author:** nqminhdlvn
* **Status:** Proposed
* **Date:** 2026-12-18

--------------------------------------------------------------------------------

## Overview

Local Mindmap Workspace is a single-user TypeScript web application (repository licensed under `Apache-2.0` with permissive open-source dependencies) that runs entirely on the user's machine after cloning the repository and installing dependencies. A user starts one Node.js process bound to `http://127.0.0.1:<port>` backed by built-in `node:sqlite`, with no user login, no HTTPS/TLS setup on loopback, and zero outbound network requests at runtime.

This project draws its visual mindmap baseline from **Drawnix** (`plait-board/drawnix`, an open-source whiteboard and mindmap web application whose hosted `apps/web` shell transmits page-view analytics to `cloud.umami.is` and persists boards in browser IndexedDB via `localforage`), **Plait** (`worktile/plait`, the MIT-licensed `@plait/*` drawing framework), and **Slate** (the rich-text AST editor used for mindmap node content). In v1, the application focuses on mindmap creation, navigation, and offline export: interactive tree editing, one-way Markdown-to-mindmap import, multi-board storage in a local `.db` file, versioned JSON backup/import, `Light` / `Dark` / `System` (`prefers-color-scheme`) themes, and client-side exports to PNG, JPEG, and PDF. Broader whiteboard features (standalone diagram shapes, freeform arrows, freehand drawing, Mermaid-to-flowchart, and pasted binary node images) are deferred to v2.

## The Problem

Users working with confidential or proprietary notes cannot upload mindmaps to external web tools such as hosted `drawnix.com` or allow third-party browser applications to transmit telemetry or fetch remote assets. At the same time, browser-only local storage mechanisms create data-loss and isolation limits:

1. **Browser storage loss and limits:** `localStorage` imposes ~5–10 MiB per-origin limits, and both `localStorage` and `IndexedDB` isolate boards inside a single browser profile and origin port—so clearing browser data, switching browsers, or starting a dev server on a different port loses or hides work.
2. **Unintended outbound requests and localhost exposure:** Off-the-shelf web diagramming shells often embed analytics scripts, load remote font/icon CDNs, or permit pasted external `https://...` image links that fire outbound requests on render, while an unauthenticated local server without `Host`/`Origin` validation leaves local boards exposed to cross-site requests from unrelated open browser tabs.
3. **Offline export distortion:** Converting rich-text/HTML-in-SVG mindmaps to PNG, JPEG, and PDF frequently drops external styles or fonts offline, fails with canvas security errors in Safari when `<foreignObject>` is present, turns transparent JPEG regions solid `#000000` black, or produces unreadable contrast when switching between Dark and Light themes.

## Goals

* **Local setup and single-process launch:** Allow users to clone the repository, install dependencies, and launch one local Node.js process serving both UI and API over plain `http://127.0.0.1:<port>` with built-in `node:sqlite` (zero native C++ `node-gyp` addons), storing all boards in a default git-ignored local `.db` file (`./data/mindmaps.db`, overridable via `DB_PATH` or `--db`).
* **Zero-outbound-network isolation:** Bundle all runtime scripts, styles, fonts, and toolbar icons locally; bind to loopback (`127.0.0.1`); enforce `Host`, `Origin`, `Sec-Fetch-Site`, custom-header, and CSP checks; and strip remote embedded resource references (`<img>`, `<script>`, `<style>`, CSS `url(...)`, SVG `<use>`, `javascript:`, `data:text/html`) and raw HTML during paste and imports while preserving valid `http://` and `https://` anchors as explicit-click links.
* **Mindmap-first interactive editing:** Support creating, loading, updating, reordering, collapsing/expanding, and styling single-root mindmap trees with node emojis (native OS Unicode glyphs), layout orientation switching, pan/zoom canvas navigation, documented keyboard shortcuts, and session-scoped document undo/redo.
* **One-way Markdown import and portable backups:** Import Markdown headings and nested lists into mindmap trees within node/depth/character bounds and report a non-fatal warning summary for stripped HTML or blocked external resource embeds; support creating, loading, updating, and deleting multiple boards plus consistent `.db` snapshots and non-overwriting versioned `.json` export/import backups.
* **Consistent themes and offline visual exports:** Support global `Light`, `Dark`, and `System` (`prefers-color-scheme`) themes; offline exports to PNG and JPEG (bounded offscreen canvas scaling and opaque solid fill for JPEG) working across Safari, Chromium, and Firefox; PDF output via browser `@media print` scaled to printable page bounds; and selectable theme/background presets across exports.
* **Local operational safety:** Display persistent save status (`Saving... | Saved | Save failed | Server disconnected`), offer emergency local `.json` download if persistence fails, prevent silent multi-tab overwrites via revision conflict detection (`409 Conflict`), and emit redacted single-line `stderr` logs plus `GET /api/health` and `--db-check`.

## Non-Goals

* **Deferred whiteboard tools (v2):** Standalone diagram shapes, freeform whiteboard connectors/arrows, freehand brush drawing, and Mermaid-to-flowchart conversion.
* **Deferred binary node media (v2):** Pasted or uploaded binary images inside nodes and SQLite `assets` BLOB tables.
* **External connectivity and collaboration:** Multi-user real-time editing, user accounts/authentication, HTTPS/TLS setup, LAN or public network hosting, cloud sync, external telemetry, or runtime AI/LLM integrations and external API calls.
* **Bidirectional Markdown sync and extra formats:** Live two-way editing between Markdown text and canvas trees, or image/document formats beyond PNG, JPEG, and PDF (aside from `.json` and `.db` backups).

## Open Questions

None — all architectural questions from [concepts_brief.md](../../concepts_brief.md) were resolved prior to drafting this specification.

## Critical User Journeys (CUJs)

### CUJ 1: Clone, Local Launch, and Multi-Board Mindmap Editing

* **Given**: The user has cloned the repository onto a machine running Node.js `>=22.18.0`, installed dependencies, built client assets (`npm run build`), and requires zero outbound network traffic.
* **When**: The user runs `npm start`, opens `http://127.0.0.1:<port>` in a browser, creates a new board, adds child/sibling mindmap nodes via keyboard shortcuts, collapses a branch, edits node text/emojis, and refreshes or opens a different browser on the same machine.
* **Then**: The local server binds to `127.0.0.1`, initializes `./data/mindmaps.db`, displays `Saved` after debounced autosaves, makes zero outbound network requests, and reloads the mindmap tree from SQLite without requiring login.

### CUJ 2: One-Way Markdown Import with Offline Sanitization

* **Given**: The user has an open mindmap board and Markdown text containing nested headings/lists plus an external `https://...` image embed or raw HTML tag.
* **When**: The user triggers Markdown-to-mindmap import as a child subtree (or as a new board).
* **Then**: The importer converts headings/lists into a valid single-root tree (within node, depth, and character ceilings; child-subtree insertion is one undoable command), strips blocked remote resource embeds and raw HTML before storage or rendering, preserves explicit `http://`/`https://` text links, and displays a summary warning showing what was stripped.

### CUJ 3: Theme Switching (`Light` / `Dark` / `System`) and Offline Export (`PNG`, `JPEG`, `PDF`)

* **Given**: The user has created a mindmap while the app theme is set to `System` (currently resolving to Dark mode) and wants to share or print the diagram locally in Safari, Chromium, or Firefox.
* **When**: The user exports the board as PNG, JPEG, or PDF and selects between matching the active theme or a Light background.
* **Then**: PNG and JPEG files render offline using locally bundled `.woff2` fonts without canvas security errors or clipped text, JPEG output composites onto an opaque solid background fill so transparent areas never render as solid `#000000` black, PDF triggers the browser print dialog using `@media print` CSS scaled onto printable page bounds with selectable vector text, and text/branch contrast remains legible under the chosen export theme.

### CUJ 4: Multi-Tab and Cross-Browser Conflict Protection

* **Given**: The user opens the same board in two browser tabs on `http://127.0.0.1:<port>` or across two separate browsers on the same machine.
* **When**: Tab 1 saves changes incrementing the board `version`, and Tab 2 subsequently saves edits against the older revision.
* **Then**: Tab 2 receives a `409 Conflict` prompt offering explicit recovery actions (`Reload Latest`, `Save as Copy`, `Overwrite with Server Version`, or `Download .json`) instead of silently overwriting Tab 1's edits.

### CUJ 5: Backup Export and Re-Import Recovery

* **Given**: The user wants an archival backup outside the running `.db` file or needs to restore boards from JSON.
* **When**: The user exports a single-board or full-workspace `.json` backup, exports a consistent `.db` snapshot, and re-imports a `.json` archive whose board ID matches an existing board.
* **Then**: The `.db` snapshot captures consistent WAL state via `sqlite.backup()`, and the `.json` importer validates schema version and structural bounds, creates non-destructive copies with new UUIDs on ID collision inside one transaction, and reports any sanitization warnings.

## Technical Plan (Architecture)

### System Topology & Build/Runtime Lifecycle

The application runs as a single-user localhost client-server TypeScript system served over plain `http://127.0.0.1:<port>` with zero outbound network dependencies at runtime.

```text
+-------------------------------------------------------------------+
| Local Browser Tab(s) on http://127.0.0.1:<port>                   |
|                                                                   |
|  React Shell + ErrorBoundary                                      |
|   +-- Sidebar / Board Switcher (?board=<id>) + Theme (light/dark/system)
|   +-- @plait/mind + @plait-board/react-board + Slate Editor       |
|   +-- Markdown Importer + DOMPurify / URL Sanitizer               |
|   +-- PureSvgExporter (Plait SVG shapes + DOM Range <text>/<tspan>)
|   |      +--> Offscreen Canvas Rasterizer (PNG / JPEG)            |
|   |      +--> @media print Layout (window.print() -> PDF)         |
|   +-- Cross-Tab Refresh Notices (BroadcastChannel)                |
+---------------------------------+---------------------------------+
                                  | Same-origin JSON over HTTP
                                  | Host + Origin + Sec-Fetch-Site + X-Requested-With
                                  v
+-------------------------------------------------------------------+
| Local Node.js Server (src/server/index.ts, Node >= 22.18.0)       |
|                                                                   |
|  node:http Listener (127.0.0.1:<port>)                            |
|   +-- Loopback Host/Origin Guard & CSP Response Middleware        |
|   +-- Bundled Static Frontend & Local WOFF2 Font/Icon Assets      |
|   +-- REST API (/api/boards, /api/settings/theme, /api/backup/*, /api/health)
|   +-- Zod Validation + Board/Settings Repository (node:sqlite)    |
|          +-- ./data/mindmaps.db (WAL mode, busy_timeout=5000)     |
+-------------------------------------------------------------------+
```

* **Runtime Pin & Direct TypeScript Execution:** Require Node.js `>=22.18.0` via `package.json` `engines` and `.nvmrc` (`22.18.0`). Because Node `>=22.18.0` runs `node:sqlite` without `--experimental-sqlite` and executes erasable TypeScript directly, server source files run natively via `node src/server/index.ts` (eliminating a separate `tsconfig.server.json` compile target) while `tsc --noEmit` performs static type-checking across client, server, scripts, and tests. Prohibit all `node-gyp` C++ addons; instantiate `node:sqlite` through a typed compatibility shim (`Database` or `DatabaseSync`) spanning Node 22.18+ through Node 26.
* **Build vs. Start Separation:** During `npm run build`, Vite bundles React, Plait, Slate, the Markdown importer, `DOMPurify`, CSS, `@fontsource/inter` `.woff2` fonts, and `lucide-react` SVG toolbar icons into `./dist/client/`. Running `npm start` launches one `node:http` process serving `./dist/client/` and `/api/*` on `127.0.0.1` (default port `47831`, overridden by `--port` or `PORT`), failing fast with `"Run npm run build first"` if `./dist/client/index.html` is absent. During development (`npm run dev`), the same Node entrypoint mounts Vite in `middlewareMode: true` so API and UI share one loopback origin.
* **Startup Preflight & Exit Lifecycle:** On startup, parse `--port`/`PORT`, `--db`/`DB_PATH` (default `./data/mindmaps.db`; `./data/` git-ignored including `-wal` and `-shm`), and `--db-check`, verify numeric Node semver (`>=22.18.0`) before dynamically importing `node:sqlite`, create parent directories recursively if absent, open and initialize SQLite, print the clickable `http://127.0.0.1:<port>` URL and resolved `.db` path (exiting with port conflict guidance on `EADDRINUSE`), and handle `--db-check` by running `PRAGMA integrity_check` and printing table counts before exiting without binding HTTP. On `SIGINT` or `SIGTERM`, drain active HTTP connections (`server.close()`), run `PRAGMA wal_checkpoint(TRUNCATE)`, and close the database handle.

### Security & Zero-Outbound-Network Boundary

* **Loopback Isolation & Cross-Origin Defense:** Bind HTTP exclusively to `127.0.0.1` (never `0.0.0.0`). On **every** incoming request, reject any `Host` header that does not match exact `127.0.0.1:<bound_port>` with `403 Forbidden` and plain-text loopback guidance (noting `localhost` resolves to IPv6 `::1` on some systems and is rejected), and emit no CORS headers. On mutating routes (`POST`, `PUT`, `PATCH`, `DELETE`), require `Origin === http://127.0.0.1:<bound_port>`, `Sec-Fetch-Site === 'same-origin'` when present, a static custom header `X-Requested-With: mindmap-client` (forcing CORS preflight across all methods including bodyless `DELETE` without breaking open tabs across server restarts), and `application/json` media-type prefix on body-carrying requests (`POST`, `PUT`, `PATCH`). Enforce per-route streaming request size caps (`4 MiB` for board saves, `64 MiB` for workspace JSON imports, `16 KiB` for settings).
* **Content-Security-Policy (CSP) & Offline Assets:** Serve `Cache-Control: no-store` on HTML and attach `X-Content-Type-Options: nosniff` plus production CSP headers:
  `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; form-action 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`.
  In `npm run dev` (`middlewareMode: true`), relax `script-src` and `connect-src` strictly to allow Vite's local React Refresh inline script (`'unsafe-inline'` or per-request nonce) and loopback HMR WebSocket (`ws://127.0.0.1:<port>`). Bundle `@fontsource/inter` `.woff2` fonts (`400`, `600` weights; `latin`, `latin-ext`, `vietnamese`) and `lucide-react` icons into `./dist/client/`, and use native OS Unicode glyphs for node emojis. The built bundle must contain zero analytics, telemetry, or external font/CDN URLs.
* **Input Sanitization & Clickable Link Policy:**
  * Use `DOMPurify` (`ALLOWED_TAGS: []`) and Markdown AST filtering at clipboard paste and Markdown import boundaries to strip raw HTML tags, `javascript:`/`data:text/html`/`vbscript:` URIs, remote `<img>`/`<svg>`/`<script>`/`<style>`/`@import url(...)` resource embeds, and Markdown `![alt](url)` image embeds (retaining alt text), returning a non-fatal warning summary of stripped items.
  * Enforce a shared Zod structural validator plus parsed `new URL()` protocol allowlist (`http:` and `https:` only) on all board write and JSON import endpoints (`POST /api/boards`, `PUT /api/boards/:id`, `POST /api/backup/json`).
  * Preserve valid `http://` and `https://` links in node text or `MindElement.link` solely as explicit-click anchors (`target="_blank" rel="noopener noreferrer"`), with zero automatic link previews or background fetching.

### Data Model & SQLite Persistence Schema

* **Versioned Persistence Payload:** Persist board documents directly as `{ schemaVersion: 1, elements }` where `elements` holds a single-root `PlaitMindElement[]` tree (`isCollapsed`, `layout`, `data.emojis`, validated Slate `data.topic` paragraphs/links, and semantic palette tokens), keeping persistence decoupled from per-browser `viewport` state (`{ zoom, offsetX, offsetY }`, stored in client `localStorage` keyed by `boardId` so pan/zoom movements do not bump server `version`). Structuring the payload around `schemaVersion` preserves an upgrade path for v2 shapes and `assets` tables without migrating v1 mindmap trees.
* **SQLite Schema (`PRAGMA user_version = 1`):** Consolidate DB initialization and `PRAGMA` enforcement (`journal_mode = WAL`, `synchronous = NORMAL` returning `1`, `busy_timeout = 5000`, `foreign_keys = ON` returning `1`) inside `sqlite.ts`, using `BEGIN IMMEDIATE` for write transactions. Maintain two `STRICT` tables:
  * `boards`: `id TEXT PRIMARY KEY`, `title TEXT NOT NULL`, `schema_version INTEGER NOT NULL DEFAULT 1`, `version INTEGER NOT NULL DEFAULT 1`, `data_json TEXT NOT NULL`, `created_at INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`.
  * `settings`: `key TEXT PRIMARY KEY`, `value TEXT NOT NULL` (persisting global `theme` preference `'light' | 'dark' | 'system'` across browsers on the machine).
* **Schema Compatibility & Downgrade Guard:** Track schema version via `PRAGMA user_version`. On startup, initialize tables at `user_version = 1` if `user_version === 0`; if `db.user_version > APP_SCHEMA_VERSION`, abort startup with a message reporting the database version, expected application version (`1`), and an instruction to upgrade the application or inspect `./data/backups/` if prior backups exist. Pre-upgrade `.bak` snapshots via `sqlite.backup()` are deferred until a v2 migration exists.
* **HTTP API Surface:**
  * `GET /api/boards` — list board metadata (`id`, `title`, `version`, `createdAt`, `updatedAt`, ordered by `updatedAt DESC`) without reading `data_json`.
  * `POST /api/boards` — create an empty starter board or Markdown-imported board (`201 Created`, `<= 4 MiB`, Zod + URL allowlist validated).
  * `GET /api/boards/:id` — fetch single board metadata + parsed `document` (`{ schemaVersion, elements }`), or `404`.
  * `PUT /api/boards/:id` — optimistic concurrency save (`<= 4 MiB`, Zod + URL allowlist validated); repository returns domain status (`updated` -> `200`, `not_found` -> `404`, `version_conflict` -> `409 Conflict` with current server `version` and `updatedAt`).
  * `PATCH /api/boards/:id/title` — rename board title with optimistic `expectedVersion` (`200` / `404` / `409`).
  * `DELETE /api/boards/:id` — delete board (`204 No Content` / `404`).
  * `GET /api/settings/theme` / `PUT /api/settings/theme` — fetch and update `{ theme: "light" | "dark" | "system" }`.
  * `GET /api/backup/json` (optional `?boardId=<id>`) / `POST /api/backup/json` — export/import versioned JSON archives (`{ format: "local-mindmap-backup", schemaVersion: 1, scope: "single" | "workspace", boards: [{ id, title, document }] }`), validating workspace cap (`<= 64 MiB`) and per-board cap (`<= 4 MiB`, `<= 5,000` nodes, `depth <= 64`, `<= 10,000` chars/node, single-root acyclic, URL allowlist), cloning colliding board IDs (including intra-archive duplicates) with new UUIDs inside one `BEGIN IMMEDIATE` transaction, and returning `{ imported, warnings }`.
  * `GET /api/backup/sqlite` — asynchronously generate a consistent `.db` snapshot via `await sqlite.backup(db, tempPath)` inside `./data/` using a unique filename, stream with `Content-Disposition: attachment`, and unlink in `finally` / stream close handlers.
  * `GET /api/health` — return Node version, active SQLite class (`Database` vs `DatabaseSync`), active `PRAGMA` states, `user_version`, DB/WAL byte sizes, and bound `127.0.0.1:<port>`.

### Mindmap Editor, Cross-Tab Coordination & State Ownership

* **Engine Composition (`@plait/mind` + React + Slate):** Mount `@plait-board/react-board` (`<Wrapper><Board ... /></Wrapper>`) with `@plait/mind`, `@plait/text-plugins`, `@plait-board/react-text`, and a custom v1 guard plugin restricting `board.apply` / `insertFragment` to a single root `PlaitMind` tree and sanitizing pasted content. Omit v2 shape, connector, freehand, and Mermaid tools completely from v1 UI. Expose a selection bar / toolbar popover for node emoji presets, link editing, layout orientation (`standard`, `right`, `left`), and preset theme node colors, alongside a keyboard shortcut reference modal (`Tab` child, `Enter` sibling, `Shift+Enter` newline, `Space` pan, `Cmd/Ctrl+Z` undo). Sync active board URL via `?board=<id>` query parameter, and auto-create an initial starter board if SQLite has zero boards on launch.
* **State & Save Lifecycle:**
  * **Persisted vs. Viewport State:** Mindmap nodes, text, links, emojis, `isCollapsed`, layout orientation, and node color tokens persist in `boards.data_json`; per-board `viewport` persists in `localStorage` keyed by `boardId` and is excluded from server `version` and undo history.
  * **Session Undo/Redo History:** `slate-history` / `PlaitHistoryBoard` maintains up to `100` in-memory operation deltas per board session, wrapped with `PlaitHistoryBoard.withoutSaving` for viewport and theme changes, resetting on board switch.
  * **Autosave & Multi-Tab Coordination:** Debounce saves at `750 ms` (`AUTOSAVE_DEBOUNCE_MS`), capturing originating `(boardId, version)` and serializing per-`boardId` flush-before-load on rapid board switches so stale loads/writes cannot race. Attach a `beforeunload` confirmation prompt whenever unacknowledged dirty edits exist. Broadcast board create/rename/delete/save events over `BroadcastChannel` to refresh sibling tabs passively, relying on server `409 Conflict` as the sole write concurrency guard across all tabs and browsers.
* **One-Way Markdown-to-Mindmap Importer:** Accept raw Markdown up to `2 MiB`, strip raw HTML and image embeds via `DOMPurify`/AST scan before calling `await parseMarkdownToDrawnix()`, wrap headingless Markdown or multiple top-level `#` headings under a single root (`"Imported Mindmap"`), and allow inserting as a **new board** or **child subtree** (attached to the selected node or root when unselected, applied as one undoable command). Hard-reject imports exceeding combined board limits (`5,000` nodes, `depth 64`, `10,000` chars/node) and display a summary modal listing any stripped HTML or image embeds.

### Theme Architecture & Pure-SVG Offline Export Pipeline (`PNG`, `JPEG`, `PDF`)

* **Theme System (`Light`, `Dark`, `System`):** Persist `theme` globally via `/api/settings/theme` (default `system`). Subscribe to `window.matchMedia('(prefers-color-scheme: dark)')` without clearing undo history or resetting viewport coordinates. Map Plait node/branch classes and UI tokens through Light and Dark CSS variables.
* **Pure-SVG Export Serializer (`PureSvgExporter`, Safari/Chromium/Firefox Compatible):** Instead of rebuilding Plait's branch curves or duplicating browser text-wrapping math, `PureSvgExporter` reuses Plait's rendered SVG structure and replaces only `<foreignObject>` subtrees:
  1. Clone the board SVG from an offscreen themed mount (awaiting `document.fonts.ready`) and resolve CSS custom properties (`getComputedStyle`) into explicit Light or Dark hex attributes so all Plait `<path>`, `<rect>`, and icon primitives stay identical to live rendering.
  2. Walk mounted Slate text runs via `document.createRange().getClientRects()` behind an injectable `TextLineMeasurer` interface (allowing Node unit tests to inject a deterministic measurer) to emit pure SVG `<text>` and `<tspan>` lines preserving bold, italic, code, explicit links, and Unicode emojis, then remove every `<foreignObject>` node and embed locally bundled `@fontsource/inter` `.woff2` base64 `@font-face` data URIs in `<defs><style>`.
* **PNG & JPEG Raster Export:**
  * Convert the pure SVG into a temporary `blob:` URL (`URL.createObjectURL(new Blob(...))`, revoked after image decode), draw onto an offscreen `<canvas>` capped at `<= 8,192 px` per axis and `<= 33,554,432 px (32 Mi px)` total (warning the user if `devicePixelRatio` scale is clamped), composite an opaque background `<rect>` for JPEG (and non-transparent PNG), and save via feature-detected `window.showSaveFilePicker()` (distinguishing `AbortError` cancellation) with `<a download>` fallback.
  * Export options in `ExportModal`: `Match current | Light | Dark` (plus PNG `Transparent` toggle) for PNG/JPEG, and `Light paper | Match current` for PDF. Omit `Selection` export scope in v1 (users collapse branches to scope exports).
* **PDF Export (`@media print` / `window.print()`):**
  * Construct the `PureSvgExporter` SVG inside a print container via XML DOM APIs (`DOMParser` / `createElementNS`), select portrait or landscape `@page` orientation matching diagram aspect ratio, fit onto a single printable page with `print-color-adjust: exact` and a legibility scale warning for ultra-wide maps, default Dark-mode prints to Light paper unless `"Match current"` is selected, trigger `window.print()`, and remove the print container on `afterprint`.

### Save Visibility, Failure Recovery & Licensing

* **Save Visibility & Recovery UI:** Display status (`Saving... | Saved | Save failed | Server disconnected`) in the header; on `409 Conflict`, offer `Reload Latest`, `Save as Copy`, `Overwrite with Server Version`, or `Download .json`; on `404` deleted-board saves or failed writes, offer `Save as New Board` or one-click emergency `BackupEnvelope` `.json` download. Wrap the editor in a React ErrorBoundary holding the last valid board document for emergency JSON recovery.
* **Server Diagnostics:** Emit redacted single-line `stderr` request/error logs (`requestId`, `op`, `boardId`, `expectedVersion`, `sqliteChanges`, `durationMs`, `statusCode`, `errCode`—never logging `data_json` or node text), expose `GET /api/health`, and support `--db-check`.
* **Dependency Licensing:** License this repository under `Apache-2.0`. Verify runtime dependencies via `@lizenz/checker` (`--check` in `npm run check:licenses`, `--write` script for regenerating `THIRD_PARTY_NOTICES`) allowing OSI-permissive code licenses (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `0BSD`, covering `dompurify`'s `Apache-2.0` option and Plait's `rxjs` `Apache-2.0` license) plus `OFL-1.1` for locally bundled `.woff2` font files, rejecting copyleft (`GPL`/`AGPL`/`LGPL`) packages.

## Alternatives Considered

### Alternative A: Direct Use of Hosted `drawnix.com` or Upstream `apps/web` Shell

* **Pros:** Zero implementation work for whiteboard/mindmap editing, themes, or exports.
* **Cons:** Hosted `drawnix.com` is an external third-party website unsuitable for sensitive local data, and upstream `apps/web` includes `cloud.umami.is` page-view tracking, external links, and single-board `localforage` IndexedDB storage rather than multi-board SQLite persistence.
* **Reason for Rejection:** Sensitive workspace data cannot leave the local machine or pass through unapproved external applications.

### Alternative B: Full Drawnix Whiteboard Parity in v1 (`@drawnix/drawnix` Full Toolbar)

* **Pros:** Includes standalone diagram shapes, freeform arrows, freehand brush drawing, and Mermaid-to-flowchart immediately.
* **Cons:** Expands v1 UI complexity, Mermaid DOM/CSP verification surface, and export primitive testing across features outside core mindmapping.
* **Reason for Rejection:** v1 scope stays focused on mindmap-first workflows while preserving `@plait/core` extensibility for v2.

### Alternative C: Browser-Only `localStorage` or `IndexedDB` Persistence

* **Pros:** Eliminates the local Node.js backend process and SQLite lifecycle.
* **Cons:** `localStorage` hits ~5–10 MiB per-origin limits, and both `localStorage` and `IndexedDB` tie user boards to a single browser profile and port so clearing site data or switching browsers hides or deletes work.
* **Reason for Rejection:** Data durability across browsers and browser cache resets requires a portable `.db` file managed by a local SQLite backend.

### Alternative D: `mind-elixir` + Vanilla TypeScript DOM Shell

* **Pros:** MIT-licensed zero-dependency core (~33 kB gzipped), omitting React and Slate with an estimated ~600–800 LOC wrapper.
* **Cons:** Single-tree architecture does not support freeform shapes or connectors if v2 restores whiteboard tools on the same board, and schema validation must strip raw HTML in node topics (`CVE-2026-53578`) and unused `arrows`/`summaries` fields. Accepted trade-offs of the chosen `@plait/mind` design: larger React + Slate + Plait dependency tree (`@plait/draw` pulled transitively) and a React wrapper layer.
* **Reason for Rejection:** `@plait/mind` + React + Slate preserves Drawnix's visual style and retains a direct v2 upgrade path to whiteboard shapes on the shared scene graph without migrating board engines.

### Alternative E: Custom Pure-SVG Editor Kernel + Transient HTML Edit Overlay

* **Pros:** Eliminates `<foreignObject>` across both editing and exports with minimal third-party dependencies.
* **Cons:** Requires implementing custom mindmap tree layout, SVG multi-line editing overlays, drag reparenting, and undo/redo stacks from scratch. Accepted trade-offs of the chosen `@plait/mind` design: maintaining `PureSvgExporter`'s DOM-`Range` `<foreignObject>`-to-`<tspan>` conversion during offline export.
* **Reason for Rejection:** Reusing `@plait/mind` avoids rebuilding interactive tree layout and undo/redo mechanics while isolating `<foreignObject>` text conversion to the export serializer.

### Alternative F: `markmap` (`markmap-lib` + `markmap-view`)

* **Pros:** Lightweight Markdown-to-SVG rendering.
* **Cons:** Read-only visualization engine lacking native interactive node creation, drag reordering, and canvas undo/redo, with built-in plugins (`katex`, `prism`/`hljs`) defaulting to `cdn.jsdelivr.net` URLs.
* **Reason for Rejection:** Read-only viewer model fails interactive mindmap editing and offline isolation requirements.

### Alternative G: Native C++ SQLite Addons (`better-sqlite3` / `sqlite3`)

* **Pros:** Mature third-party SQLite wrappers supporting older Node.js versions.
* **Cons:** Depend on `node-gyp` C++ compilation or prebuilt native binaries that fail `npm install` on machines without C++ build tools or matching prebuilt binaries. Accepted trade-offs of the chosen `node:sqlite` design: requires Node.js `>=22.18.0` and a `Database ?? DatabaseSync` compatibility shim across Node 22–26.
* **Reason for Rejection:** Node.js (`>=22.18.0`) built-in `node:sqlite` requires zero native C++ build tools.

### Alternative H: Pasted Binary Node Images in v1 (Base64-in-JSON or Normalized `assets` Table)

* **Pros:** Lets users embed screenshots directly inside v1 mindmap nodes.
* **Cons:** Base64 strings inside `boards.data_json` bloat synchronous `DatabaseSync` saves and undo memory, while an `assets` table adds MIME/SVG-XSS validation, undo-safe orphan garbage collection, and SVG `data:` URI re-inlining across exports and backups.
* **Reason for Rejection:** Deferred to v2 so v1 stays focused on text, emojis, and clickable links with minimal SQLite tables (`boards`, `settings`) while keeping `PRAGMA user_version` and UUID node IDs ready for future `assets`.

### Alternative I: Plait Default `<foreignObject>` Export Without Pure-SVG Serializer

* **Pros:** Reuses Plait's default SVG serialization with no `<foreignObject>` text conversion code.
* **Cons:** Safari/WebKit taints `<canvas>` whenever drawing an SVG containing `<foreignObject>` and throws `SecurityError` on PNG/JPEG export.
* **Reason for Rejection:** PNG and JPEG exports must work in Safari as well as Chromium and Firefox.

### Alternative J: Programmatic PDF (`pdf-lib` / `jsPDF` / `svg2pdf.js`) & Headless Chromium

* **Pros:** One-click `.pdf` file downloads without opening an OS print dialog (or browser-identical server rendering via Playwright/Chromium).
* **Cons:** Headless Chromium adds hundreds of megabytes of browser binary downloads to `git clone` setup; raster-in-PDF (`pdf-lib`/`jsPDF`) produces non-selectable text and adds library weight; `svg2pdf.js` omits OS emojis and requires embedding multi-MiB `.ttf` font tables.
* **Reason for Rejection:** `@media print` via `window.print()` produces selectable vector PDFs across Safari, Chromium, and Firefox with zero PDF npm dependency and native save-location selection.

### Alternative K: Supporting Arbitrary Image Formats Beyond PNG, JPEG, and PDF

* **Pros:** Covers niche raster formats (BMP, TIFF, ICO).
* **Cons:** Adds encoder maintenance and UI complexity without practical benefit over PNG, JPEG, and PDF.
* **Reason for Rejection:** Export formats are scoped strictly to PNG, JPEG, and PDF (plus `.json` and `.db` backups).

### Alternative L: Stripping or Disabling Plain `http(s)://` Hyperlinks

* **Pros:** Eliminates clickable outbound links inside node content.
* **Cons:** Removes reference URLs when importing Markdown documentation or mapping local/internal bookmarks.
* **Reason for Rejection:** Explicit-click `http://` and `https://` links (`rel="noopener noreferrer"`) remain usable with zero background prefetching while external embedded resources stay blocked.

## Risks & Limits

* **Unencrypted local files and same-OS-user scope:** SQLite `.db` files and exported `.json` backups are stored unencrypted on disk, and loopback `Host`/`Origin` checks protect against cross-site browser requests rather than arbitrary local processes running under the same OS user account.
* **Offline CJK and OS emoji rendering variance:** Bundled `@fontsource/inter` covers `latin`, `latin-ext`, and `vietnamese`; CJK characters and node emojis rely on OS system fonts, which can vary slightly across macOS, Linux, and Windows during raster export.
* **`@media print` scale limits on huge boards:** Fitting an ultra-wide tree (up to `5,000` nodes) onto a single printable page shrinks text proportionally; users receive a legibility scale warning and can collapse branches before printing.
* **Browser `beforeunload` dirty window:** Debounced saves (`750 ms`) leave a sub-second window between edit and disk flush; `beforeunload` warns before tab close, though force-killing the browser or Node process can drop edits from the active `750 ms` window.
* **Plait/Slate React peer coupling:** Bundling `@plait-board/react-board`, `@plait-board/react-text`, and `slate-react` requires pinned versions and npm `overrides` verified against React 19 during setup.

## Non-Functional Requirements

* **Security & Privacy:** Loopback-only HTTP bind (`127.0.0.1`), exact `Host === 127.0.0.1:<bound_port>` check on every incoming request, no CORS headers, `Origin` + `Sec-Fetch-Site` + `X-Requested-With` + `application/json` checks on mutations, strict production CSP (`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; form-action 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`) with documented dev-mode HMR CSP allowance, zero outbound runtime network calls (to be verified by E2E request interception), and redacted server `stderr` logs omitting `data_json` and node text.
* **Write Throttling & Quotas:** Debounced autosaves (`750 ms`, `<= 2 writes/sec/tab`), HTTP limits (`4 MiB` board JSON save, `64 MiB` workspace JSON backup import returning `413`), Markdown raw input limit (`2 MiB`), tree bounds (`<= 5,000` nodes/board, `depth <= 64`, `10,000` chars/node, `100` in-memory operational undo steps), raster export cap (`<= 8,192 px` side, `<= 33,554,432 px (32 Mi px)` total), and zero runtime AI/LLM integrations or external API calls.
* **Compatibility & Rollback Safety:** Pinned `engines.node` (`>=22.18.0`), typed `Database ?? DatabaseSync` shim, WAL mode (`busy_timeout = 5000`, `BEGIN IMMEDIATE`, connection drain + `wal_checkpoint(TRUNCATE)` on shutdown), `PRAGMA user_version = 1` validation, and fail-fast downgrade guard if `db.user_version > APP_SCHEMA_VERSION`.

--------------------------------------------------------------------------------

## Additional Resources

* [concepts_brief.md](../../concepts_brief.md) — Brainstorming analysis, prior architecture review findings, and scope boundaries.
* [plait-board/drawnix](https://github.com/plait-board/drawnix) — Reference React/Plait whiteboard and mindmap application (`@plait-board/react-board`, `@plait-board/react-text`, `@plait-board/markdown-to-drawnix`).
* [worktile/plait](https://github.com/worktile/plait) — Upstream Plait drawing framework (`@plait/core`, `@plait/mind`, `@plait/layouts`, `@plait/common`, `@plait/text-plugins`).
* [Node.js SQLite API](https://nodejs.org/api/sqlite.html) — Built-in `node:sqlite` module (`DatabaseSync`, `Database`, `backup()`).

## Future Improvements

* **v2 Whiteboard Tools:** Re-enable `@plait/draw` diagram shapes, freeform connectors, freehand drawing, and `@plait-board/mermaid-to-drawnix` using the shared `PlaitElement[]` canvas envelope.
* **v2 Binary Node Images:** Add `assets` and `board_assets` SQLite tables (SHA-256 content-addressed BLOBs, magic-byte validation rejecting SVG uploads, undo-safe GC, and JSON/SVG `data:` URI re-inlining).
* **v2 Board Organization:** Optional folders/tags, search indexing across node topics, and board thumbnail previews.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Incremental Delivery Phases

The implementation is partitioned into five incremental phases, each leaving the repository buildable and verifiable before moving forward:

* **Phase 1 — Bootstrap, Tooling & Shared Contracts:** Create repository configs, shared limits, Zod schemas, `DOMPurify` + URL sanitization, and unit tests (`npx tsc --noEmit`, `npm run lint`, and Phase 1 unit tests pass).
* **Phase 2 — Loopback Node Server & SQLite Persistence:** Implement CLI preflight, redacted logger, `node:sqlite` connection/repository, security middleware, REST router, and server entrypoint (`npx tsc --noEmit`, `npm run lint`, integration tests, and `--db-check` pass).
* **Phase 3 — React Shell, Theme & `@plait/mind` Editor:** Build Vite client shell, CSS tokens/print styles, API client, board session/tab sync, UI components, `@plait/mind` + Slate integration, and Markdown importer (`npm run build`, `npx tsc --noEmit`, `npm run lint`, and Markdown unit tests pass).
* **Phase 4 — Pure-SVG Export, `@media print` & JSON/SQLite Backup:** Implement `PureSvgExporter`, PNG/JPEG rasterizer, `@media print` PDF export, and `ExportModal` / `BackupModal` wiring (`npm run build`, `PureSvgExporter` unit tests, and backup integration tests pass).
* **Phase 5 — License Audit & End-to-End Browser Verification:** Configure `@lizenz/checker` verification/notice scripts and run Playwright offline isolation, export, multi-tab conflict, theme, and print E2E tests across Chromium and WebKit (`npm run check:licenses` and `npm run test:e2e` pass).

### Phase 1: Bootstrap, Tooling & Shared Contracts

#### 1. `./package.json` (Create)

* **Type / Scope:** Project Manifest, Pinned Dependencies & Scripts
* **Proposed Changes:**
  * Pin `"engines": { "node": ">=22.18.0" }`, `"license": "Apache-2.0"`, `"type": "module"`.
  * Pin runtime dependencies: `react` (`^19.1.0`), `react-dom` (`^19.1.0`), `@plait/core` (`^0.94.1`), `@plait/common` (`^0.94.1`), `@plait/layouts` (`^0.94.1`), `@plait/mind` (`^0.94.1`), `@plait/text-plugins` (`^0.94.1`), `@plait-board/react-board` (`^0.1.0`), `@plait-board/react-text` (`0.4.0-0`), `@plait-board/markdown-to-drawnix` (`^0.0.8`), `slate` (`^0.148.0`), `slate-react` (`^0.147.11`), `slate-dom` (`^0.147.3`), `slate-history` (`^0.144.0`), `zod` (`^4.6.7`), `lucide-react` (`^1.90.0`), `@fontsource/inter` (`^5.3.2`), `dompurify` (`^3.5.1`).
  * Set `"overrides": { "react": "$react", "react-dom": "$react-dom" }` to enforce single React 19 resolution across Plait/Slate peer trees without `--legacy-peer-deps`. (Note: `@plait-board/markdown-to-drawnix` does not pull in Mermaid.)
  * Pin dev dependencies: `typescript` (`^5.8.0`), `@types/node` (`^22.18.0`), `@types/react` (`^19.1.0`), `@types/react-dom` (`^19.1.0`), `@types/dompurify` (`^3.2.0`), `vite` (`^6.2.0`), `@vitejs/plugin-react` (`^4.4.0`), `eslint` (`^9.25.0`), `@eslint/js` (`^9.25.0`), `typescript-eslint` (`^8.30.0`), `eslint-plugin-react-hooks` (`^5.2.0`), `@playwright/test` (`^1.52.0`), `@lizenz/checker` (`^4.0.0`).
  * Define scripts:
    * `"dev"`: `"node --disable-warning=ExperimentalWarning ./src/server/index.ts --dev"`
    * `"build"`: `"vite build"`
    * `"start"`: `"node --disable-warning=ExperimentalWarning ./src/server/index.ts"`
    * `"lint"`: `"eslint ."`
    * `"test"`: `"node --disable-warning=ExperimentalWarning --test ./tests/unit ./tests/integration"`
    * `"test:e2e"`: `"playwright test"`
    * `"check:licenses"`: `"node ./scripts/checkLicenses.ts --check"`
    * `"db:check"`: `"node --disable-warning=ExperimentalWarning ./src/server/index.ts --db-check"`
* **Rationale:** Establishes reproducible installation, native Node TypeScript execution without `node-gyp` addons, and all verification commands.

#### 2. `./.nvmrc`, `./.gitignore`, `./LICENSE`, `./README.md`, `./THIRD_PARTY_NOTICES` (Create)

* **Type / Scope:** Repository Configuration & Legal/User Documentation
* **Proposed Changes:**
  * `./.nvmrc`: Pin `22.18.0`.
  * `./.gitignore`: Ignore `node_modules/`, `dist/`, `data/`, `*.db`, `*.db-wal`, `*.db-shm`, `test-results/`, `playwright-report/`, `.DS_Store` (excludes default database, build, and test-output paths from untracked Git commits).
  * `./LICENSE`: Apache-2.0 license text.
  * `./README.md`: Document Node `>=22.18.0` prerequisite, `git clone`, `npm install`, `npm run build`, `npm start`, `npm run dev`, `--port`/`--db`/`--db-check`, keyboard shortcuts, and backup steps.
  * `./THIRD_PARTY_NOTICES`: Generated via `node ./scripts/checkLicenses.ts --write`.
* **Rationale:** Prevents accidental commits of local database files, pins minimum Node tooling, and documents setup and legal notices.

#### 3. `./tsconfig.json` and `./eslint.config.mjs` (Create)

* **Type / Scope:** TypeScript & ESLint Flat Configuration
* **Proposed Changes:**
  * `./tsconfig.json`: Configure `"target": "ES2023"`, `"module": "nodenext"`, `"moduleResolution": "nodenext"`, `"jsx": "react-jsx"`, `"strict": true`, `"noUncheckedIndexedAccess": true`, `"noEmit": true`, `"allowImportingTsExtensions": true`, `"verbatimModuleSyntax": true`, `"erasableSyntaxOnly": true`, `"types": ["node", "vite/client"]`, covering `src/`, `scripts/`, `tests/`, `vite.config.ts`, and `playwright.config.ts`. Standardize all relative imports in server/shared/test files on `.ts` extensions so Node type-stripping and `tsc --noEmit` resolve identically.
  * `./eslint.config.mjs`: Configure ESLint flat config combining `@eslint/js`, `typescript-eslint` recommended rules, and `eslint-plugin-react-hooks` across `src/`, `scripts/`, and `tests/`.
* **Rationale:** Enforces erasable TypeScript syntax and unified `.ts` imports without maintaining a duplicate `tsconfig.server.json` build target.

#### 4. `./vite.config.ts` (Create)

* **Type / Scope:** Frontend Bundler Configuration
* **Proposed Changes:** Configure `@vitejs/plugin-react`, set `root: import.meta.dirname` (matching repository-root `./index.html`), set `build.outDir: path.resolve(import.meta.dirname, 'dist/client')`, and configure local bundling for `@fontsource/inter` `.woff2` files and `?inline` font asset loading, resolving local bundled assets only with no remote font or CDN plugins.
* **Rationale:** Ensures Vite resolves `./index.html` and emits self-contained static bundles into `./dist/client/`.

#### 5. `./src/shared/limits.ts` (Create)

* **Type / Scope:** Shared Constants & Quotas
* **Proposed Changes:** Export shared constants: `APP_SCHEMA_VERSION` (`1`), `DEFAULT_PORT` (`47831`), `DEFAULT_DB_PATH` (`"./data/mindmaps.db"`), `MAX_BOARD_SAVE_BYTES` (`4 * 1024 * 1024`), `MAX_WORKSPACE_BACKUP_BYTES` (`64 * 1024 * 1024`), `MAX_SETTINGS_BYTES` (`16 * 1024`), `MAX_MARKDOWN_INPUT_BYTES` (`2 * 1024 * 1024`), `MAX_NODES_PER_BOARD` (`5000`), `MAX_TREE_DEPTH` (`64`), `MAX_NODE_TOPIC_CHARS` (`10000`), `MAX_UNDO_STEPS` (`100`), `AUTOSAVE_DEBOUNCE_MS` (`750`), `MAX_RASTER_EDGE_PX` (`8192`), and `MAX_RASTER_TOTAL_PIXELS` (`33554432`).
* **Rationale:** Centralizes shared validation limits, timing constants, and schema version across client and server.

#### 6. `./src/shared/schema.ts` (Create)

* **Type / Scope:** Canonical Zod Schemas & TypeScript Contracts
* **Proposed Changes:**
  * Define Slate text AST schemas: `SlateTextNode` (`text: string`, optional `bold`, `italic`, `underlined`, `code`), `SlateLinkNode` (`type: "link"`, `url: string`, `children: SlateTextNode[]`), and `SlateParagraphNode` (`type: "paragraph"`, `children`).
  * Define `MindElementSchema` matching `@plait/mind` tree nodes: `id: string`, `type: "mindmap"`, `isRoot?: boolean`, `isCollapsed?: boolean`, `layout?: "standard" | "right" | "left"`, `fill?: string`, `strokeColor?: string`, `data: { topic: SlateParagraphNode[], emojis?: string[], link?: string }`, `points?: [[number, number]]`, and recursive `children: MindElement[]`. Validate structural invariants (`single root`, unique non-empty node IDs, acyclic tree, `<= 5000` nodes, `depth <= 64`, `<= 10000` topic chars/node, and valid `http:`/`https:` links).
  * Define `BoardDocumentSchema` (`{ schemaVersion: 1, elements: [MindElement] }`), `BoardMetadataSchema` (`{ id, title, schemaVersion, version, createdAt, updatedAt }`), `BackupEnvelopeSchema` (`{ format: "local-mindmap-backup", schemaVersion: 1, scope: "single" | "workspace", boards: [{ id, title, document }] }`), `ThemePreferenceSchema` (`"light" | "dark" | "system"`), and all REST request/response payload schemas (`CreateBoardRequest`, `UpdateBoardRequest`, `RenameBoardRequest`, `ImportBackupResponse` with `{ imported, warnings }`, `HealthResponse`, `ErrorResponse`).
* **Rationale:** Provides one shared strict validator for board CRUD, backups, and client state.

#### 7. `./src/shared/sanitize.ts` (Create)

* **Type / Scope:** Sanitization & URL Allowlist Module
* **Proposed Changes:**
  * Export `validateSafeHttpUrl(rawUrl: string): string | null` parsing via `new URL()` and returning normalized string only when `protocol === 'http:' || protocol === 'https:'` (rejecting `javascript:`, `vbscript:`, `file:`, `data:`, `blob:`, protocol-relative `//`, and malformed strings).
  * Export `sanitizePlainTextOrHtml(input: string): SanitizeResult` using `dompurify` (`ALLOWED_TAGS: []`, `ALLOWED_ATTR: []`) to strip raw HTML tags, scripts, styles, and remote embeds, returning `{ text, strippedHtmlCount, warnings }`.
  * Export `sanitizeBoardDocumentLinks(doc: BoardDocument): { document: BoardDocument; warnings: string[] }` walking every node's Slate `link` nodes and `data.link` through `validateSafeHttpUrl`, stripping unsafe URLs while leaving node text intact.
* **Rationale:** Isolates XSS and outbound resource stripping using `DOMPurify` and `new URL()` allowlisting.

#### 8. `./tests/unit/schema.test.ts` and `./tests/unit/sanitize.test.ts` (Create)

* **Type / Scope:** Phase 1 Unit Tests
* **Proposed Changes:** Verify `schema.ts` rejects missing/duplicate root nodes, cycles, `> 5000` nodes, `depth > 64`, `> 10000` chars/node, and unknown root keys; verify `sanitize.ts` strips `<script>`, `<img src="https://...">`, CSS `@import url(...)`, `javascript:`, `data:text/html`, and `//` URLs while preserving `http://` and `https://` links.
* **Phase 1 Gate:** Run `npx tsc --noEmit`, `npm run lint`, and `node --test ./tests/unit/schema.test.ts ./tests/unit/sanitize.test.ts`.

### Phase 2: Loopback Node Server & SQLite Persistence

#### 9. `./src/server/cli.ts` and `./src/server/logger.ts` (Create)

* **Type / Scope:** CLI Argument Parser, Node Semver Preflight & Redacted Logger
* **Proposed Changes:**
  * `cli.ts`: Parse `--port` (overriding `PORT`, default `47831`), `--db` (overriding `DB_PATH`, default `./data/mindmaps.db`), `--dev`, and `--db-check`. Parse `process.versions.node` as numeric semver (`>= 22.18.0`) before dynamically importing `node:sqlite`, printing actionable upgrade instructions and exiting non-zero if unsupported.
  * `logger.ts`: Write redacted single-line structured logs to `stderr` (`requestId`, `op`, `boardId`, `expectedVersion`, `sqliteChanges`, `durationMs`, `statusCode`, `errorCode`) strictly omitting `data_json` and node topic text.
* **Rationale:** Enforces runtime compatibility before loading `node:sqlite` and preserves privacy in local terminal logs.

#### 10. `./src/server/db/sqlite.ts` and `./src/server/db/boardRepository.ts` (Create)

* **Type / Scope:** Consolidated SQLite Connection, Schema Init & Repositories
* **Proposed Changes:**
  * `sqlite.ts`: Define typed `DatabaseCtor` shim for `sqlite.Database ?? sqlite.DatabaseSync`; create parent directory via `fs.mkdirSync(path.dirname(dbPath), { recursive: true })` (unless `:memory:`); open DB with `{ timeout: 5000 }`; set and assert `PRAGMA journal_mode = WAL` (`'wal'`, allowing `'memory'` for `:memory:` tests), `PRAGMA synchronous = NORMAL` (`1`), `PRAGMA busy_timeout = 5000` (`5000`), `PRAGMA foreign_keys = ON` (`1`). Initialize `boards` and `settings` `STRICT` tables at `PRAGMA user_version = 1` when `user_version === 0`, and abort startup if `user_version > APP_SCHEMA_VERSION` with version details. Implement `runDbCheck()` (`PRAGMA integrity_check`, returning board and setting counts) and `checkpointAndClose()` (`PRAGMA wal_checkpoint(TRUNCATE)` + `db.close()`).
  * `boardRepository.ts`: Implement `listBoards()`, `getBoard(id)`, `createBoard(title, doc)`, `updateBoard(id, expectedVersion, doc)` (inside `BEGIN IMMEDIATE`, returning domain result `{ status: "updated", board } | { status: "not_found" } | { status: "version_conflict", currentVersion, updatedAt }`), `renameBoard(id, expectedVersion, title)`, `deleteBoard(id)`, atomic `importBackup(envelope)` (cloning colliding IDs and intra-archive duplicates with new UUIDs inside `BEGIN IMMEDIATE`), `getThemeSetting()` / `setThemeSetting(theme)`, and `async createSnapshotBackup(destPath)` calling `await sqlite.backup(db, destPath)`.
* **Rationale:** Consolidates the 2-table v1 schema while separating database domain results from HTTP status codes.

#### 11. `./src/server/security.ts` and `./src/server/routes/apiRouter.ts` (Create)

* **Type / Scope:** Loopback Security Middleware & REST API Router
* **Proposed Changes:**
  * `security.ts`: On every request, assert exact `Host === 127.0.0.1:<bound_port>` (`403` otherwise with loopback guidance) and omit all CORS headers. Attach `Cache-Control: no-store` on HTML, `X-Content-Type-Options: nosniff`, and CSP (`script-src 'self'` in production; dev-only inline/nonce script and `ws://127.0.0.1:<port>` HMR allowance when `--dev` is active). On mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`), require `Origin === http://127.0.0.1:<bound_port>`, `Sec-Fetch-Site === 'same-origin'` when header is present, and `X-Requested-With === 'mindmap-client'`; require `application/json` `Content-Type` prefix on `POST`, `PUT`, `PATCH` (exempting bodyless `DELETE`). Enforce per-route streaming request byte limits (`4 MiB` board CRUD, `64 MiB` workspace backup, `16 KiB` settings) returning `413`.
  * `apiRouter.ts`: Implement routes `GET /api/boards`, `POST /api/boards` (`201`), `GET /api/boards/:id`, `PUT /api/boards/:id`, `PATCH /api/boards/:id/title`, `DELETE /api/boards/:id` (`204`), `GET /api/settings/theme`, `PUT /api/settings/theme`, `GET /api/backup/json` (`?boardId=...`), `POST /api/backup/json`, `GET /api/backup/sqlite` (async `createSnapshotBackup` into unique `./data/<uuid>.tmp.db` streamed and unlinked in `finally` / `res.on('close')`), and `GET /api/health`. Run `schema.ts` + `sanitizeBoardDocumentLinks` on all board/backup writes. Assign `X-Request-Id` on every request.
* **Rationale:** Protects local SQLite state from cross-site browser requests and DNS rebinding across server restarts.

#### 12. `./src/server/index.ts` (Create)

* **Type / Scope:** Node HTTP Entrypoint
* **Proposed Changes:** Run `cli.ts` preflight; open SQLite via `sqlite.ts`; if `--db-check`, run `runDbCheck()` and exit immediately without binding HTTP; in `--dev` mode mount Vite `middlewareMode: true`, otherwise verify `./dist/client/index.html` exists (exiting with `"Run npm run build first"` if missing) and serve `./dist/client/` statically; bind `node:http` strictly to `127.0.0.1:<port>` (exiting with guidance on `EADDRINUSE`); print clickable `http://127.0.0.1:<port>` URL, Node version, and resolved DB path; and handle `SIGINT`/`SIGTERM` by draining connections (`server.close()`) before calling `checkpointAndClose()`.

#### 13. `./tests/integration/sqliteRepository.test.ts` and `./tests/integration/serverSecurity.test.ts` (Create)

* **Type / Scope:** Phase 2 Integration Tests
* **Proposed Changes:** `sqliteRepository.test.ts` verifies WAL pragmas (`'wal'`, `1`, `5000`, `1`), `user_version = 1` init and downgrade refusal when `user_version > 1`, `updateBoard` `version_conflict` vs `not_found`, `importBackup` collision cloning and rollback, and async `createSnapshotBackup` integrity; `serverSecurity.test.ts` verifies `403` on spoofed `Host` (`localhost:<port>`, `evil.com`), missing/cross-origin `Origin`, `Sec-Fetch-Site: cross-site`, missing `X-Requested-With`, `413` payload limits, `409 Conflict`, CSP headers, and `GET /api/backup/sqlite` snapshot cleanup.
* **Phase 2 Gate:** Run `npx tsc --noEmit`, `npm run lint`, `npm test`, and `npm run db:check`.

### Phase 3: React Shell, Theme & `@plait/mind` Editor

#### 14. `./index.html`, `./src/client/main.tsx`, `./src/client/App.tsx`, `./src/client/styles/tokens.css`, `./src/client/styles/app.css`, and `./src/client/styles/print.css` (Create)

* **Type / Scope:** Frontend Shell, Theme Tokens & Print Styles
* **Proposed Changes:**
  * `./index.html`: Minimal HTML shell loading `/src/client/main.tsx` with zero external script or font links.
  * `./src/client/main.tsx`: Import `@fontsource/inter/400.css`, `@fontsource/inter/600.css` (bundled `.woff2` subsets), `tokens.css`, `app.css`, and `print.css`, and mount `<App />`.
  * `./src/client/App.tsx`: Manage top-level layout (sidebar + toolbar + `<MindmapCanvas key={activeBoardId} />`), header save-status pill (`Saving... | Saved | Save failed | Server disconnected`), emergency `.json` download banner, `409` / `404` recovery modals, `?board=<id>` query syncing, and auto-creation of an initial board when `GET /api/boards` is empty.
  * `./src/client/styles/tokens.css`, `app.css`, `print.css`: Define Light and Dark CSS color tokens (surface, canvas background, text, border, accent, node preset palette colors), shell styling, and `@media print` / `@page` rules with `print-color-adjust: exact` resetting interactive transforms and hiding UI chrome during print.

#### 15. `./src/client/api/client.ts`, `./src/client/state/useBoardSession.ts`, `./src/client/state/useThemePreference.ts`, and `./src/client/state/tabCoordination.ts` (Create)

* **Type / Scope:** Client API Wrapper, Autosave Lifecycle & Passive Tab Sync
* **Proposed Changes:**
  * `client.ts`: Typed `fetch` wrapper sending `X-Requested-With: mindmap-client` and `Content-Type: application/json` (omitting `Content-Type` on bodyless `DELETE`).
  * `useBoardSession.ts`: Manage board load, `750 ms` (`AUTOSAVE_DEBOUNCE_MS`) debounced `PUT` saves capturing `(boardId, version)`, serialized per-`boardId` flush-before-load on rapid switches, `beforeunload` confirmation while `dirty`, and structured `409 Conflict` / `404` recovery actions (`Reload Latest`, `Save as Copy`, `Overwrite`, `Download .json`).
  * `useThemePreference.ts`: Fetch/update `light | dark | system` via `/api/settings/theme` and listen live to `matchMedia('(prefers-color-scheme: dark)')` without clearing undo history or resetting viewport.
  * `tabCoordination.ts`: Use `BroadcastChannel` solely for passive board-list and board-save refresh notices across same-origin tabs.

#### 16. `./src/client/editor/MindmapCanvas.tsx` and `./src/client/editor/markdownImport.ts` (Create)

* **Type / Scope:** `@plait/mind` Editor Integration & Markdown Importer
* **Proposed Changes:**
  * `MindmapCanvas.tsx`: Mount `<Wrapper>` + `<Board value={elements} plugins={...} theme={...} onChange={(data: BoardChangeData) => ...} afterInit={...} />` using `@plait/mind`, `@plait/text-plugins`, `@plait-board/react-text`, and a custom v1 plugin enforcing single-root tree invariants, sanitizing pasted HTML/URLs via `DOMPurify` + `validateSafeHttpUrl` (surfacing a warning toast on stripped embeds), capping `board.history.undos` at `100`, wrapping viewport/theme updates in `PlaitHistoryBoard.withoutSaving`, persisting per-board `viewport` in `localStorage`, and handling explicit-click `target="_blank" rel="noopener noreferrer"` links.
  * `markdownImport.ts`: Reject raw Markdown inputs over `2 MiB`; run pre-parse HTML and `![alt](url)` image extraction via `sanitize.ts` / Markdown AST pass; call `await parseMarkdownToDrawnix(sanitizedMd)`; wrap headingless or multi-`#`-heading outputs under `"Imported Mindmap"`; check combined limits (`<= 5000` nodes, `depth <= 64`, `10000` chars/node) and hard-reject with a descriptive error if exceeded; attach as a new board or child subtree under the selected node (or root if unselected) as one undoable operation; and return stripped-item warnings.

#### 17. `./src/client/components/ErrorBoundary.tsx`, `./src/client/components/Sidebar.tsx`, `./src/client/components/Toolbar.tsx`, `./src/client/components/NodeFormatPopover.tsx`, `./src/client/components/ShortcutModal.tsx`, `./src/client/components/MarkdownImportModal.tsx`, `./src/client/components/BackupModal.tsx`, and `./src/client/components/ExportModal.tsx` (Create)

* **Type / Scope:** React UI Components (Explicit Paths)
* **Proposed Changes:**
  * `ErrorBoundary.tsx`: Retain last valid board document in memory for one-click emergency `.json` recovery on render errors.
  * `Sidebar.tsx`: Multi-board list, create, rename (`PATCH /api/boards/:id/title`), delete (with confirmation dialog and fallback board selection), and `?board=<id>` URL synchronization.
  * `Toolbar.tsx`: Mindmap-only controls using `lucide-react` icons (undo/redo, zoom in/out/fit, Light/Dark/System theme toggle, Markdown import, backup/restore, export, keyboard shortcut help—zero disabled v2 placeholders).
  * `NodeFormatPopover.tsx`: Selection-contextual controls for node emoji presets, explicit-click link create/edit, layout orientation (`standard`, `right`, `left`), and preset semantic node color swatches.
  * `ShortcutModal.tsx`: Keyboard shortcut reference modal (`Tab`, `Enter`, `Shift+Enter`, `Space`, `Cmd/Ctrl+Z`).
  * `MarkdownImportModal.tsx`: Paste/file Markdown input, `New Board` vs `Child Subtree` target selector, error display on cap overflow, and stripped-content warning summary.
  * `BackupModal.tsx`: Single-board `.json` export, workspace `.json` export/import (showing `warnings[]` and cloned-ID summary), and `.db` snapshot download (`GET /api/backup/sqlite`).
  * `ExportModal.tsx`: Export format selector (`PNG`, `JPEG`, `PDF`), theme options (`Match current | Light | Dark` + PNG-only `Transparent` toggle for PNG/JPEG; `Light paper | Match current` for PDF), scale-cap / print-legibility warnings, and live SVG thumbnail preview.

#### 18. `./tests/unit/markdownImport.test.ts` (Create)

* **Type / Scope:** Phase 3 Unit Tests
* **Proposed Changes:** Verify multi-heading root wrapping, headingless Markdown rooting, `<= 2 MiB` / `<= 5000` nodes / `depth <= 64` / `10000` chars hard rejections, HTML and `![alt](https://...)` stripping warning counts, and preserved explicit `http://`/`https://` links.
* **Phase 3 Gate:** Run `npx tsc --noEmit`, `npm run lint`, `npm run build`, and `npm test`.

### Phase 4: Pure-SVG Export, `@media print` & Raster Packaging

#### 19. `./src/client/export/pureSvgSerializer.ts`, `./src/client/export/rasterExport.ts`, and `./src/client/export/printPdfExport.ts` (Create)

* **Type / Scope:** Safari-Compatible Pure-SVG Export & Print PDF Pipeline
* **Proposed Changes:**
  * `pureSvgSerializer.ts`: Accept a cloned Plait board SVG subtree (preserving `<path>`, `<rect>`, and icon SVG primitives with CSS variables resolved to explicit Light/Dark hex colors), an injected `TextLineMeasurer` interface (for Node testability, backed by live DOM `Range.getClientRects()` in browser exports), and embedded `@fontsource/inter` `.woff2` base64 data URIs (`?inline`). Replace every `<foreignObject>` with pure SVG `<text>` and `<tspan>` elements preserving bold, italic, code, explicit links, and Unicode emojis, outputting an origin-clean SVG string.
  * `rasterExport.ts`: Convert the pure SVG string via `URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))` (revoking URL after `HTMLImageElement` decode), compute clamped dimensions (`<= 8192 px` per axis, `<= 33554432 px` total, returning warning metadata if clamped), paint an explicit opaque background `<rect>` for JPEG (and non-transparent PNG), encode via `canvas.toBlob`, and save via feature-detected `window.showSaveFilePicker()` (propagating user `AbortError` directly without fallback download) with `<a download>` fallback.
  * `printPdfExport.ts`: Parse pure SVG safely via `DOMParser` (`image/svg+xml`) into a print-only DOM container, calculate single-page portrait/landscape `@page` orientation and scale (reporting legibility warning if scale falls below readable threshold), invoke `window.print()`, and remove the print container on `afterprint`.

#### 20. `./tests/unit/pureSvgSerializer.test.ts` (Create)

* **Type / Scope:** Phase 4 Unit Tests
* **Proposed Changes:** Test `pureSvgSerializer.ts` in Node using an injected stub `TextLineMeasurer`, verifying zero `<foreignObject>` output, explicit Light/Dark hex attribute resolution, embedded `@font-face` base64 CSS rules, and Slate span `<tspan>` wrapping.
* **Phase 4 Gate:** Run `npx tsc --noEmit`, `npm run lint`, `npm run build`, and `npm test`.

### Phase 5: License Gate & Playwright E2E Verification

#### 21. `./scripts/checkLicenses.ts`, `./playwright.config.ts`, and `./tests/e2e/offlineIsolationAndExport.spec.ts` (Create)

* **Type / Scope:** Automated License Compliance & End-to-End Browser Tests
* **Proposed Changes:**
  * `./scripts/checkLicenses.ts`: Wrap `@lizenz/checker` JSON output over production runtime dependencies, verify compound SPDX expressions (`OR`/`AND`) strictly against `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `0BSD`, and `OFL-1.1` (for font packages), fail in `--check` mode if disallowed licenses appear or `THIRD_PARTY_NOTICES` is out of date, and regenerate `THIRD_PARTY_NOTICES` in `--write` mode.
  * `./playwright.config.ts`: Configure Playwright with `chromium` and `webkit` projects and an isolated `webServer` launching `node --disable-warning=ExperimentalWarning ./src/server/index.ts --port 47999 --db <tempDir>/e2e.db` after build.
  * `./tests/e2e/offlineIsolationAndExport.spec.ts`: Intercept every browser network request and assert zero non-`127.0.0.1:47999` outbound requests and zero `securitypolicyviolation` events across startup, editing, Light/Dark/System switching, Markdown import (verifying stripped warning summary), JSON/SQLite backup roundtrip, and exports; verify multi-tab `409 Conflict` recovery in shared `BrowserContext`; stub `window.showSaveFilePicker` (Chromium) and verify non-empty PNG and opaque-background JPEG pixels across both Chromium and WebKit (Safari engine) with zero `SecurityError`; stub `window.print` + `page.emulateMedia({ media: 'print' })` to verify single-page print SVG mount and `afterprint` cleanup.
* **Phase 5 Gate:** Run `npm run check:licenses` and `npm run test:e2e`.

### Verification Plan

* **Compilation & Static Checks:**
  * `npx tsc --noEmit`
  * `npm run lint`
  * `npm run build` (builds Vite client bundle into `./dist/client/`)
  * `npm run check:licenses`
* **Unit & Integration Tests:**
  * `npm test` (`./tests/unit/schema.test.ts`, `./tests/unit/sanitize.test.ts`, `./tests/unit/markdownImport.test.ts`, `./tests/unit/pureSvgSerializer.test.ts`, `./tests/integration/sqliteRepository.test.ts`, `./tests/integration/serverSecurity.test.ts`)
* **End-to-End Browser Verification (Chromium + WebKit Safari Engine):**
  * `npm run test:e2e`
* **Database CLI Check:**
  * `npm run db:check` (verifying `PRAGMA integrity_check` returns `ok` and prints `boards` and `settings` row counts plus `user_version`)

--------------------------------------------------------------------------------

*Drafted with EGM*
