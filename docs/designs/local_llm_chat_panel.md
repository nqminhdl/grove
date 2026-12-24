# Persistent In-App LM Studio Chat Panel for Grove

* **Author:** nqminhdlvn
* **Date:** 2026-12-24

> **Review Note:** Synthesized from all 7 EGM brainstorm lenses (`egm-design`, `egm-codebase-details`, `egm-zoom-out`, `egm-comprehension`, `egm-implementation-readiness`, `egm-structural`, `egm-inventive-catalyst`) inspected against `/Users/bugcorn/Documents/mindmaps`. Because the synthesizer subagent runtime does not support nested subagent spawning or file writing, all 7 lenses ran inside a single synthesizer pass. The existing repo-root `concepts_brief.md` (dated `2026-12-19`, covering an earlier auto-apply direct-edit design) was left untouched.

## Overview

Add a collapsible, persistent chat panel inside Grove that connects to a user-managed LM Studio server running a local model (such as Gemma) on a Mac mini M4. The user brainstorms across multiple turns with chat history saved in Grove's local SQLite database. When ready, the user clicks a **Confirm to Ship** button (nudged by a subtle idle animation after a pause in chatting). Grove then asks the model for a structured Markdown outline or Mermaid diagram, validates it through Grove's existing offline importers, and replaces the active board's mindmap graph.

## Analysis

### Codebase Reality & Constraints
* **Proxy Boundary:** Grove's Node server (`src/server/index.ts`) binds strictly to `127.0.0.1` and enforces `connect-src 'self'` plus `Origin`, `Sec-Fetch-Site: same-origin`, `x-requested-with: mindmap-client`, and `Content-Type: application/json` (`src/server/security.ts`). Proxying LM Studio through Grove's Node server keeps the browser locked down and avoids CORS setup in LM Studio.
* **Importer Difference:** Markdown import uses `@plait-board/markdown-to-drawnix` plus `remark-parse` (`src/client/editor/markdownImport.ts`). Mermaid import uses a **custom offline parser** (`src/client/editor/mermaidImport.ts`) that only accepts `flowchart`/`graph` (`TD`/`TB`/`LR`/`RL`/`BT`) and `mindmap`. Neither modal currently replaces an entire board.
* **Database Versioning:** `src/server/db/sqlite.ts` runs `node:sqlite` with `STRICT` tables, WAL mode, `foreign_keys = ON`, and `ensureRequiredTablesExist` pinned to `APP_SCHEMA_VERSION = 2`. Adding `chat_messages` should bump `APP_SCHEMA_VERSION` to `3` with a `migrateV2ToV3` path that runs `sqlite.backup()` first.
* **Streaming Gap:** `src/server/routes/apiRouter.ts` and `src/client/api/client.ts` only handle buffered JSON responses. Local Gemma generation takes several seconds, so chat needs an SSE streaming helper on the server and a `ReadableStream` consumer on the client, with `req.on('close')` wired to `AbortController.abort()` so closing the tab or pressing Stop actually stops generation in LM Studio.
* **Board Replacement Wiring:** `MindmapCanvas` in `src/client/App.tsx` remounts cleanly when `reloadEpoch` increments. Replacing a board should go through `useBoardSession` (`markDocumentEdited` or a dedicated `replaceActiveBoardDocument` helper) plus `reloadEpoch++` to avoid `409 VERSION_CONFLICT` errors.
* **Docker vs. Native on Mac mini M4:** Grove includes `docker-compose.yaml` (`HOST: "0.0.0.0"`, `PORT: "47831"`, `DB_PATH: "/data/mindmaps.db"`). Running natively on macOS Node `>=22.18.0` lets Grove reach LM Studio directly at `http://127.0.0.1:1234/v1` with zero container networking setup and avoids SQLite WAL locking risks over macOS bind mounts.

### Contradictions, Patterns & Trade-Offs
1. **Strict offline posture vs. calling a local HTTP server.**
   * *Pattern (Local Proxy Facade):* Keep `connect-src 'self'` in the browser. Only Grove's Node server contacts the configured LM Studio base URL, restricted to loopback (`127.0.0.1`) by default with explicit opt-in required for non-loopback hosts (preventing SSRF). Update `README.md` to state that outbound traffic happens only to the configured local LM Studio endpoint when the user sends a chat message.
2. **Freeform brainstorming vs. strict syntax on ship.**
   * *Pattern (Two-Phase Generation):* Chat normally at higher temperature (e.g., `0.7`). On **Confirm to Ship**, send a separate low-temperature (`0.1–0.2`) distillation request asking for **only** a fenced Markdown outline (primary) or constrained Mermaid diagram (secondary). Small local models produce valid nested Markdown lists far more reliably than valid custom-parser Mermaid.
3. **Board awareness vs. small local model context windows.**
   * *Pattern (Lossy Semantic Compression):* Never send raw Plait JSON (coordinates, styles, Slate wrappers) to Gemma. Offer an opt-in **Include current board outline** toggle that sends a compact indented Markdown outline capped in size and depth (e.g., 4,000 chars / depth 6).
4. **Destructive board replacement vs. losing a good map to a bad parse.**
   * *Pattern (Parse-Before-Swap):* Strip prose fences, parse, sanitize (`DOMPurify`, safe `http(s)` URLs), and enforce existing board limits (`MAX_MARKDOWN_INPUT_BYTES`, `MAX_MERMAID_INPUT_BYTES`, `MAX_NODES_PER_BOARD`, `MAX_TREE_DEPTH`) **in memory before** modifying the board. On failure, leave the live board untouched and show an error with a one-click formatting retry. Keep a lightweight pre-ship snapshot or a "Ship as New Board" option so development convenience does not turn into accidental loss once real notes are used.
5. **Idle nudge vs. distracting UI.**
   * *Pattern (State-Gated Subtle Cue):* Start a short idle timer (e.g., 4–6 seconds) only after an assistant turn finishes when the thread has usable content. Pulse **Confirm to Ship** gently, stop immediately on hover/focus/typing, respect `@media (prefers-reduced-motion: reduce)`, and never auto-ship without an explicit click.

### Secondary Risks & Failure Modes
* **LM Studio offline or slow cold start:** Grove must load and edit boards normally when LM Studio is stopped. Expose `GET /api/chat/health` (short timeout against `/v1/models`) and show a quiet offline indicator with retry.
* **Prompt growth over long threads:** Store full history in SQLite, but cap the window sent to LM Studio (last N turns or token budget) so small M4 models stay responsive.
* **Stalled sockets:** Set an idle-token timeout (e.g., 60s between chunks) and clean up upstream requests on client disconnect.
* **XSS in chat UI:** Render assistant messages as plain text or safely sanitized Markdown—never raw HTML via `dangerouslySetInnerHTML`.
* **Backup parity:** `GET /api/backup/sqlite` will automatically include `chat_messages`. Decide explicitly whether `GET /api/backup/json` includes or omits chat history.

### Ideal Final Result
Grove remains fully usable offline with zero cloud calls. When LM Studio is running on the Mac mini M4, the user chats inside a docked right-hand panel with history persisted per board, sees a quiet nudge when ready to ship, clicks **Confirm to Ship**, and gets a validated mindmap on the canvas without risking silent corruption on parse failures.

## Goals vs. Non-Goals

* **In-Scope Goals:**
  * Docked, collapsible right-hand chat panel inside `.app-body` alongside `.canvas-workspace`.
  * Backend proxy in Grove's Node server to a user-managed LM Studio OpenAI-compatible HTTP endpoint (default `http://127.0.0.1:1234/v1`).
  * Multi-turn chat history persisted in SQLite (`chat_messages`, `STRICT`, `board_id REFERENCES boards(id) ON DELETE CASCADE`), with `APP_SCHEMA_VERSION` bumped from `2` to `3` and pre-migration backup.
  * SSE streaming chat responses with cancellation (`AbortController`) and LM Studio health check (`GET /api/chat/health`).
  * **Confirm to Ship** button with a state-gated idle pulse animation (honoring `prefers-reduced-motion`).
  * Two-phase ship flow: low-temperature distillation prompt → fence extraction → existing Markdown/Mermaid importer validation → board replacement via `useBoardSession` + `reloadEpoch++`.
* **Out-of-Scope Non-Goals:**
  * Bundling model weights, downloading models, or managing native MLX/Metal/llama.cpp processes inside Grove.
  * Cloud LLM APIs, API key management, or multi-user authentication.
  * Direct browser-to-LM-Studio requests (preserves `connect-src 'self'`).
  * Surgical incremental node-by-node graph patching/merging during v1 (whole-board replacement is the initial target).
  * Automatic shipping without an explicit user click.

## Alternatives Weighed

* **Direct browser requests to LM Studio (`http://127.0.0.1:1234`):** Rejected because it violates Grove's strict Content-Security-Policy (`connect-src 'self'`) and pushes CORS configuration onto the user.
* **Bundling a local model runtime (e.g., `node-llama-cpp` or MLX) inside Grove:** Rejected because the user already downloads and runs models via LM Studio on the Mac mini M4; bundling duplicates model management and adds heavy native dependencies.
* **External chat in LM Studio + manual copy-paste into Grove's Markdown importer:** Still works as a zero-code baseline, but rejected as the sole workflow because the user wants persisted in-app chat history and one-click shipping directly into the board.
* **Single-phase shipping (using the raw chat reply as the mindmap):** Rejected because small local models mix prose with outlines; a dedicated low-temperature distillation call produces cleaner importer input.
* **Mermaid as the primary ship format:** Rejected as primary default because Grove's Mermaid parser is a custom offline subset parser (`flowchart`/`graph`/`mindmap`); Markdown outlines match `@plait-board/markdown-to-drawnix` directly and fail less often on small models.
* **Running Grove in Docker by default on Mac mini M4:** Rejected as default because `host.docker.internal` breaks loopback-only allowlists and macOS bind mounts add SQLite WAL locking risk. Native Node execution reaches `127.0.0.1:1234` directly.

## Key Decisions & Staging for Next Steps

* **Primary ship format (resolved):** Markdown outline by default. Convert to Mermaid (`flowchart`/`graph`/`mindmap`) when the user asks for it, and show a brief UI hint noting that Mermaid is available on request. Validate parsed output in memory before swapping the board; if parsing fails, leave the live board untouched and offer a retry.
* **Board context injection (resolved):** Opt-in **Include current board outline** toggle, **default off**. When enabled, serialize the board as a compact indented Markdown outline (capped in characters and depth) instead of raw Plait JSON. Never mutate the board during chat; only ship when the user explicitly clicks **Confirm to Ship**.
* **Replace safety net:** Decide before `/egm-draft` whether to include a lightweight pre-ship undo/backup buffer or a "Ship as New Board" toggle alongside board replacement.
* **JSON backup behavior:** Decide whether `GET /api/backup/json` includes `chat_messages` or omits them (SQLite snapshots already include them).
* **Multi-tab sync:** Decide whether `tabCoordination.ts` (`BroadcastChannel`) needs a `chat_updated` event or if reloading on board switch is sufficient.
* **Proposed API surface:** `GET /api/chat/health`, `GET /api/boards/:id/chat`, `POST /api/boards/:id/chat/stream`, `DELETE /api/boards/:id/chat`, `POST /api/boards/:id/chat/ship`.
* **Verification plan for `/egm-draft`:** Unit tests (fence extractor, board-to-outline serializer, URL allowlist), integration tests (mock OpenAI-compatible server on `127.0.0.1:0`, SSE streaming, abort, schema `v2 -> v3` migration with backup, cascade delete), and Playwright E2E (mock stream, idle pulse, confirm to ship, reload persistence).
