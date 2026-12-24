# Persistent In-App LM Studio Chat Panel for Grove

*   **Author:** nqminhdlvn
*   **Status:** Reviewed
*   **Date:** 2026-12-24

--------------------------------------------------------------------------------

## Overview

Grove is a single-user, local-first mindmapping and whiteboard web application built with React, Plait (the drawing/mindmap canvas framework), and Node.js with built-in `node:sqlite`. This design adds a collapsible right-hand chat panel to Grove that connects to a user-managed LM Studio server running a local model (such as Gemma) on a Mac mini M4.

The user brainstorms across multiple turns with chat history saved per board in Grove's local SQLite database. When ready, the user clicks **Confirm to Ship** (prompted by a pulse animation after 5 seconds of idle time, disabled under `prefers-reduced-motion`). Grove sends a separate low-temperature distillation request for a Markdown outline (default) or a Mermaid diagram (when the user selects Mermaid), extracts and validates the output in memory using Grove's existing offline importers, and creates a new board with the resulting graph via `session.createBoard(title, doc)`.

All browser requests stay within Grove's loopback origin (`connect-src 'self'`). Grove's Node.js server proxies health checks, streamed chat requests, and ship requests to the configured local LM Studio endpoint (`http://127.0.0.1:1234/v1` by default).

## The Problem

Grove already imports Markdown outlines and a subset of Mermaid diagrams, and the user already downloads and runs local models in LM Studio on a Mac mini M4. Today, turning a multi-turn brainstorming session into a mindmap requires leaving Grove to chat in LM Studio, tracking that conversation outside the board it belongs to, manually asking the model for valid syntax, copying the output, and pasting it into Grove's import modal.

Connecting directly from the browser to LM Studio would violate Grove's `connect-src 'self'` Content-Security-Policy and require CORS setup in LM Studio. Bundling a model runtime inside Grove would duplicate LM Studio's model management and add large native dependencies. Asking a small local model to emit valid importer syntax during freeform conversation mixes prose with broken syntax.

This design keeps LM Studio external, proxies requests through Grove's Node.js server, stores chat history per board in SQLite, separates freeform brainstorming (`temperature: 0.7`) from low-temperature distillation (`temperature: 0.15`), and validates parsed output in memory before creating the shipped board.

## Goals

*   Provide a multi-turn chat panel docked on the right side of Grove's canvas that talks to a user-managed LM Studio server.
*   Persist chat history per board in SQLite (`STRICT` table with cascading delete when a board is deleted) across page reloads and server restarts.
*   Keep board loading, editing, saving, export, and viewing existing chat history working when LM Studio is stopped, showing a non-blocking offline status indicator with manual retry.
*   Keep Grove's browser Content-Security-Policy (`connect-src 'self'`) unchanged by proxying all LM Studio requests through Grove's Node.js server with loopback IP-literal URL validation and `redirect: 'error'`.
*   Stream chat responses over SSE with cancellation (`AbortController`) so pressing Stop or closing the tab closes the SSE stream and aborts the upstream `fetch` to LM Studio.
*   Keep board context opt-in via an **Include current board outline** toggle (default **off**) that sends an indented Markdown outline capped at 4,000 characters and depth 6 instead of raw Plait JSON.
*   Never mutate any board during chat; create a new board only when the user clicks **Confirm to Ship** (prompted by a pulse animation after 5 seconds of idle time, disabled under `prefers-reduced-motion`).
*   Default **Confirm to Ship** output to a Markdown outline, support Mermaid (`flowchart`/`graph`/`mindmap`) when the user switches the format toggle to Mermaid (with an always-visible UI hint), and validate parsed output in memory before creating the board.

## Non-Goals

*   Bundling model weights, downloading models, or managing native MLX, Metal, or `llama.cpp` processes inside Grove.
*   Supporting cloud LLM APIs, remote non-loopback LLM hosts, API key storage, or multi-user authentication.
*   Sending requests directly from the browser to LM Studio.
*   In-place overwriting or incremental node-by-node graph patching in v1 (v1 ships to a new board using `session.createBoard(title, doc)`).
*   Auto-detecting Mermaid intent from freeform chat prose (the explicit `Markdown` / `Mermaid` toggle is the single source of truth).
*   Auto-shipping chat output without an explicit user click.
*   Requiring Docker as the default runtime on Mac mini M4 (native Node `>=22.18.0` is the primary target).

## Critical User Journeys (CUJs)

### CUJ 1: Brainstorm and Ship a Markdown Mindmap

*   **Given:** Grove runs natively on a Mac mini M4, LM Studio serves a local model (such as Gemma) on `http://127.0.0.1:1234/v1`, and the user opens a board with the chat panel expanded.
*   **When:** The user exchanges multiple messages with the model, pauses for 5 seconds after an assistant reply until **Confirm to Ship** pulses, and clicks **Confirm to Ship**.
*   **Then:** Grove sends a low-temperature (`0.15`) distillation request for a Markdown outline, validates the extracted outline in memory via `src/client/editor/markdownImport.ts`, creates a new board with the resulting mindmap, and keeps the chat thread persisted on the source board across reload.

### CUJ 2: Ship Mermaid Output Using the Format Toggle

*   **Given:** The user has completed a brainstorming thread in the chat panel and sees the inline hint noting Mermaid is available via the format toggle.
*   **When:** The user switches the ship format toggle to **Mermaid** and clicks **Confirm to Ship**.
*   **Then:** Grove sends a distillation request for a Mermaid diagram limited to `flowchart`, `graph`, or `mindmap` syntax, validates it via `src/client/editor/mermaidImport.ts`, wraps `elements` into a `BoardDocument` (`schemaVersion: 2`), and creates a new board if valid. If parsing fails, no board is created and the panel displays the parse error with a **Retry formatting** button.

### CUJ 3: Use Grove When LM Studio Is Offline

*   **Given:** LM Studio is stopped or unreachable at `http://127.0.0.1:1234/v1`.
*   **When:** The user opens Grove, switches boards, edits mindmap nodes, and opens the chat panel.
*   **Then:** Board editing, saving, export, and viewing existing chat history remain available. The chat panel shows a non-blocking offline status with a retry button and disables sending until LM Studio responds.

### CUJ 4: Cancel a Slow Generation Mid-Stream

*   **Given:** The user sent a message and the local model is streaming tokens slowly.
*   **When:** The user clicks **Stop**, switches boards, or closes the browser tab.
*   **Then:** The SSE stream closes, Grove's Node.js server aborts the upstream `fetch` to LM Studio via `AbortController`, and the incomplete assistant reply is discarded rather than written to SQLite.

### CUJ 5: Parse or Limit Failure on Confirm to Ship

*   **Given:** The user clicks **Confirm to Ship**.
*   **When:** The model returns prose without a valid Markdown outline or Mermaid diagram, malformed Mermaid syntax, or output exceeding Grove's byte/node/depth limits.
*   **Then:** In-memory validation rejects the output, no board is created, and the panel displays the parse or limit error with a **Retry formatting** button.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### System Overview

All browser requests stay within Grove's loopback origin (`127.0.0.1:<port>`, `connect-src 'self'`). Grove's Node.js server proxies requests to a user-managed LM Studio OpenAI-compatible HTTP server (`http://127.0.0.1:1234/v1` by default). Chat messages are stored per board in Grove's local SQLite database.

```text
+-----------------------------------------------------------------------+
| Browser (http://127.0.0.1:<port>, CSP: connect-src 'self')            |
|                                                                       |
|  +---------------+  +--------------------+  +----------------------+  |
|  | Sidebar       |  | MindmapCanvas      |  | ChatPanel (docked)   |  |
|  |               |  | key={id:epoch}     |  | - LM Studio status   |  |
|  |               |  |                    |  | - Board ctx toggle   |  |
|  |               |  |                    |  |   (default: off)     |  |
|  |               |  |                    |  | - Markdown/Mermaid   |  |
|  |               |  |                    |  |   toggle + hint      |  |
|  |               |  |                    |  | - Confirm to Ship    |  |
|  +---------------+  +--------------------+  +----------+-----------+  |
|                              ^                         |              |
|                              | session.createBoard()   | fetch / SSE  |
|                              |                         | (custom hdr) |
|                    +---------+-------------------------v-----------+  |
|                    | Client Ship Pipeline (in-memory validation)   |  |
|                    | extractFencedBlock -> markdownImport /        |  |
|                    | mermaidImport (+ BoardDocument wrapper) ->    |  |
|                    | BoardDocumentSchema & limit checks            |  |
|                    +-----------------------------------------------+  |
+------------------------------------+----------------------------------+
                                     |
                                     v
+-----------------------------------------------------------------------+
| Grove Node.js Server (src/server/index.ts, binds 127.0.0.1)           |
|                                                                       |
|  validateRequestHost + validateMutationRequest                        |
|          |                                                            |
|          +---> Chat Proxy Routes (src/server/routes/chatProxy.ts)     |
|          |       - GET    /api/chat/health                            |
|          |       - GET    /api/boards/:id/chat?limit=200              |
|          |       - POST   /api/boards/:id/chat/stream (SSE)           |
|          |       - DELETE /api/boards/:id/chat                        |
|          |       - POST   /api/boards/:id/chat/ship (JSON, timeout)   |
|          |       - Map<boardId, AbortController> for cancel/DELETE    |
|          |                                                            |
|          +---> SQLite Repository (src/server/db/chatRepository.ts)    |
|                  - STRICT table chat_messages (DB_USER_VERSION = 3)   |
|                  - ON DELETE CASCADE on board_id                      |
+------------------------------------+----------------------------------+
                                     | HTTP (127.0.0.1 / [::1] only,
                                     | redirect: 'error')
                                     v
+-----------------------------------------------------------------------+
| LM Studio Local Server (Mac mini M4, default http://127.0.0.1:1234)   |
|   GET  /v1/models                                                     |
|   POST /v1/chat/completions (stream: true for chat, false for ship)   |
+-----------------------------------------------------------------------+
```

### Configuration & Security Boundary

*   **Upstream URL Configuration:** Add `--lm-studio-url` CLI flag and `LM_STUDIO_URL` environment variable in `src/server/cli.ts`, defaulting to `http://127.0.0.1:1234/v1`.
*   **Loopback IP-Literal SSRF Guard:** Validate the parsed URL scheme (`http:` only) and hostname on startup and before proxy calls. Allow only loopback IP literals (`127.0.0.1` and `[::1]`). Reject `localhost` (matching Grove's documented IPv4/IPv6 ambiguity policy in `README.md`), non-loopback hosts, and non-HTTP schemes. Pass `redirect: 'error'` to every outbound `fetch()` call to block `3xx` redirect SSRF.
*   **Browser Isolation:** Leave `buildContentSecurityPolicy` in `src/server/security.ts` unchanged (`connect-src 'self'`, plus `ws://127.0.0.1:<port>` in `--dev`). All `POST` and `DELETE` chat routes pass `validateMutationRequest` (`Origin`, `Sec-Fetch-Site: same-origin`, `x-requested-with: mindmap-client`, `Content-Type: application/json`). `GET /api/chat/health` and `GET /api/boards/:id/chat` bypass `validateMutationRequest`.
*   **Chat Rendering Safety:** Render user and assistant messages as plain text in React (no HTML parsing, no Markdown renderer dependency, no `dangerouslySetInnerHTML`). Shipped graph content always passes through `src/client/editor/markdownImport.ts` or `src/client/editor/mermaidImport.ts` (which use `DOMPurify` and safe `http(s)` URL checks via `src/shared/sanitize.ts`).
*   **Native Deployment Target:** Run Grove natively on macOS Node `>=22.18.0` on the Mac mini M4 so Grove connects directly to `http://127.0.0.1:1234/v1` without Docker `host.docker.internal` routing or macOS bind-mount SQLite WAL locking caveats.

### Database Schema (Decoupled `DB_USER_VERSION = 3`)

*   Keep `APP_SCHEMA_VERSION = 2` and `SUPPORTED_SCHEMA_VERSIONS = [1, 2]` untouched in `src/shared/limits.ts` so `BoardDocumentSchema`, `BoardMetadataSchema`, `BackupEnvelopeSchema`, `createStarterBoardDocument`, `downloadEmergencyJson`, and `boardRepository.ts` remain unchanged.
*   Add `DB_USER_VERSION = 3` in `src/shared/limits.ts` solely for SQLite's `PRAGMA user_version`.
*   In `src/server/db/sqlite.ts`:
    *   Update fresh DB initialization to create `chat_messages` and set `PRAGMA user_version = 3` (leaving `boards.schema_version DEFAULT 2`).
    *   Fix `migrateV1ToV2` to explicitly write `PRAGMA user_version = 2;` instead of `${APP_SCHEMA_VERSION}`.
    *   Add `migrateV2ToV3(db, sqlite, dbPath)` chained sequentially after `migrateV1ToV2` so `v1 -> v2 -> v3` and `v2 -> v3` both run when `userVersion <= 2`. Mirror `migrateV1ToV2`'s exact backup pattern: `path.join(path.dirname(dbPath), 'backups', \`pre-v3-${Date.now()}.db\`)` using a `.tmp` file + `fs.renameSync`, skipped when `dbPath === ':memory:'`.
    *   Update `ensureRequiredTablesExist(db)` to verify `chat_messages` exists at `user_version = 3`.
    *   Add `chatMessageCount` to `DbCheckReport` and print `chat_messages: <count>` in `src/server/index.ts`.

```sql
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_chat_messages_board_seq
  ON chat_messages (board_id, seq);
```

*   `ON DELETE CASCADE` deletes chat history automatically when its board is deleted (`PRAGMA foreign_keys = ON` is already enforced in `src/server/db/sqlite.ts`).
*   `seq` is allocated transactionally (`COALESCE(MAX(seq), 0) + 1`) for deterministic ordering within a board thread.

### Server API Endpoints & Wire Contracts

All endpoints live in `src/server/routes/chatProxy.ts` and are dispatched from `src/server/routes/apiRouter.ts`.

| Method & Path | Body Cap / Request | Response / Error Codes |
| --- | --- | --- |
| `GET /api/chat/health` | No body. Probes `<lmStudioUrl>/models` with a 3,000ms timeout (`redirect: 'error'`). Stateless; called only on panel open and manual retry. | `200 JSON`: `{ reachable: boolean, baseUrl: string, models: string[], error?: string }` (coarse-grained error message on failure). |
| `GET /api/boards/:id/chat` | Optional query `?limit=200` (default `200`, max `500`). Returns newest `limit` messages ordered by `seq ASC`. | `200 JSON`: `{ boardId: string, messages: ChatMessage[] }`; `404 BOARD_NOT_FOUND`. |
| `POST /api/boards/:id/chat/stream` | Cap `MAX_CHAT_REQUEST_BYTES` (`64 * 1024`). Body: `ChatStreamRequest`. Rejects with `409 CHAT_STREAM_IN_FLIGHT` if an active stream already exists for `boardId`. Persists user message, calls `<lmStudioUrl>/chat/completions` (`stream: true`, `temperature: 0.7`), relays SSE events. | `200 text/event-stream` (`Cache-Control: no-cache`, `Connection: keep-alive`, `X-Content-Type-Options: nosniff`); pre-stream errors: `400 VALIDATION_ERROR`, `404 BOARD_NOT_FOUND`, `409 CHAT_STREAM_IN_FLIGHT`. |
| `DELETE /api/boards/:id/chat` | Bodyless `DELETE`. Aborts any in-flight `AbortController` for `boardId` before deleting all `chat_messages` for `boardId`. | `200 JSON`: `{ deleted: number }`; `404 BOARD_NOT_FOUND`. |
| `POST /api/boards/:id/chat/ship` | Cap `MAX_CHAT_REQUEST_BYTES` (`64 * 1024`). Body: `ChatShipRequest`. Cancels via `res.on('close')` gated on `!res.writableEnded`, 60,000ms timeout. Calls `<lmStudioUrl>/chat/completions` (`stream: false`, `temperature: 0.15`). Does not mutate any board. | `200 JSON`: `ChatShipResponse`; errors: `400 VALIDATION_ERROR`, `404 BOARD_NOT_FOUND`, `502 LM_STUDIO_UNREACHABLE` / `UPSTREAM_ERROR`, `504 STREAM_TIMEOUT`. |

*   **SSE wire format (`POST /api/boards/:id/chat/stream`):**
    *   `event: delta\ndata: {"text":"..."}\n\n` — emitted for each non-empty `choices[0].delta.content`.
    *   `event: done\ndata: {"messageId":"...","seq":N,"content":"..."}\n\n` — emitted after the full assistant message is persisted to SQLite (when OpenAI sends `data: [DONE]`).
    *   `event: error\ndata: {"code":"LM_STUDIO_UNREACHABLE|UPSTREAM_ERROR|STREAM_TIMEOUT","error":"..."}\n\n` — emitted if the upstream request fails or hits the 60,000ms idle-chunk timeout after SSE headers are sent.
*   **Disconnect detection:** Register `res.on('close')` gated on `!res.writableEnded` (never `req.on('close')`, which fires as soon as the request body finishes reading in Node.js). Use `req.on('aborted')` only while reading the JSON body. On disconnect/abort, call `controller.abort()`, remove the entry from the per-board `Map<string, AbortController>`, and discard the incomplete assistant reply.
*   **Model fallback:** `model` is optional on both `/stream` and `/ship`. When omitted, omit the `model` field from the upstream LM Studio JSON payload so LM Studio uses its currently loaded model. In `ChatPanel`, default the dropdown to `models[0]` when `/api/chat/health` returns models (no persistence required in v1).
*   **Context window & `boardOutline` contract:**
    *   Both `/stream` and `/ship` pull recent rows from `chat_messages` capped by `MAX_CHAT_HISTORY_TURNS` (20 individual message rows) and `MAX_CHAT_WINDOW_CHARS` (4,000 total content characters, dropping oldest rows first).
    *   When `includeBoardOutline` is `true` and `boardOutline` is provided (enforced server-side to `<= MAX_CHAT_CONTEXT_CHARS`, 4,000 chars), inject it into the ephemeral `system` message only—never append it to the persisted user row in `chat_messages`. Both `/stream` and `/ship` accept the optional `boardOutline` so distillation stays consistent with brainstorming context.

### Ship Distillation Prompts & In-Memory Validation

*   **Markdown system prompt (`format: 'markdown'`):** Instructs the model to output only a single fenced ` ```markdown ` code block containing a hierarchical `#`/`##`/bullet outline representing the finalized mindmap, with no preamble or explanation. If `retryHint` is provided, append `"Previous output failed validation with error: <retryHint>. Fix the syntax and output only the fenced block."`
*   **Mermaid system prompt (`format: 'mermaid'`):** Instructs the model to output only a single fenced ` ```mermaid ` code block using `flowchart TD`/`LR`, `graph TD`/`LR`, or `mindmap` syntax supported by Grove's offline parser, with no preamble or explanation. Append `retryHint` when present.
*   **Fence extraction (`extractFencedBlock(raw, format)`):**
    1. Return the **last** fenced block matching the requested language tag (`markdown` or `mermaid`), if present.
    2. Otherwise return the **last** untagged fenced block (` ``` `), if present.
    3. Otherwise return `raw.trim()`.
*   **Validation before creating the board:**
    *   Enforce byte size (`<= MAX_MARKDOWN_INPUT_BYTES` or `<= MAX_MERMAID_INPUT_BYTES`).
    *   For `'markdown'`: call `convertMarkdownToMindmap` (`src/client/editor/markdownImport.ts`). If the result has zero valid topic nodes or throws `MarkdownImportError`, reject.
    *   For `'mermaid'`: call `convertMermaidToPlaitElements` (`src/client/editor/mermaidImport.ts`), which returns `{ kind, elements, warnings, elementCount }`. Wrap `elements` into `{ schemaVersion: 2, elements }` and validate against `BoardDocumentSchema` (including `MAX_NODES_PER_BOARD` and `MAX_TREE_DEPTH`).
    *   **On failure:** Do not call `createBoard`. Display the parse or limit error inline in `ChatPanel` with a **Retry formatting** button that re-runs `/ship` with that error message as `retryHint`.
    *   **On success:** Call `session.createBoard(title, validatedDocument)` (matching Grove's existing `MarkdownImportModal` and `MermaidImportModal` pattern), using the root topic text or `"<Active Title> (Shipped)"` as the new board title.

### Client UI & Idle Nudge Behavior

*   **Docked Panel:** Render `ChatPanel.tsx` as a collapsible right-hand drawer inside `.app-body` alongside `.canvas-workspace`. Persist open/collapsed state in `localStorage` under key `grove.chatPanel.open` (default `false`, collapsed).
*   **Controls:**
    *   Non-blocking LM Studio status indicator (online with model selector dropdown, or offline with retry button).
    *   Opt-in **Include current board outline** toggle (default **off**).
    *   Explicit `Markdown` / `Mermaid` ship format toggle with inline hint: *"Ships as Markdown outline by default. Switch to Mermaid for a flowchart or diagram."*
    *   **Clear chat** button (with confirmation) and **Stop** button during streaming.
    *   **Confirm to Ship** primary button (disabled while streaming, shipping, or when the thread has no assistant reply).
*   **Board Switch / Unmount:** Abort any active SSE stream when the user switches boards or collapses/unmounts `ChatPanel`.
*   **Idle Nudge Animation:** Start a 5-second timer (`CHAT_IDLE_NUDGE_MS`) when an assistant message finishes streaming, the panel is open, and the thread has at least one assistant reply. Apply a CSS pulse class (`opacity` / `box-shadow` transition, 1.8s cycle) to **Confirm to Ship**. Clear the class on typing, hover, focus, click, or board switch. Disable animation under `@media (prefers-reduced-motion: reduce)`. Never auto-ship.

### Resolved Design Decisions (Previously Open Questions)

*   **Ship target:** Always **Ship as New Board** (`session.createBoard(title, doc)`), eliminating destructive overwrite and `useBoardSession` remount race risks.
*   **JSON backup parity:** Omit `chat_messages` from `GET /api/backup/json` in v1; `GET /api/backup/sqlite` includes `chat_messages` automatically.
*   **Multi-tab sync:** Reload chat messages when switching boards; do not add `BroadcastChannel` `chat_updated` events in v1.

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Direct Browser Requests to LM Studio (`http://127.0.0.1:1234`)

*   **Pros:** Fewer server routes; avoids proxying SSE streams through Grove's Node.js server.
*   **Cons:** Requires relaxing Grove's Content-Security-Policy (`connect-src 'self'`) to allow external ports and requires users to enable CORS inside LM Studio.
*   **Reason for Rejection:** Violates Grove's existing strict CSP boundary (`src/server/security.ts`) and adds manual browser/LM Studio configuration.

### Alternative B: Bundle a Local Model Runtime Inside Grove

*   **Pros:** Grove could run models without requiring the user to start LM Studio separately.
*   **Cons:** Adds large native dependencies (`node-llama-cpp` or MLX/Metal bindings), duplicates model download and quantization management, increases macOS build failures, and adds license risk under `npm run check:licenses`.
*   **Reason for Rejection:** Models are already downloaded and served via LM Studio on the Mac mini M4; bundling a runtime duplicates existing tooling.

### Alternative C: External Chat in LM Studio + Manual Copy-Paste

*   **Pros:** Requires no new code in Grove and makes no outbound requests at runtime.
*   **Cons:** Conversations are not stored alongside Grove boards, and users must manually prompt for valid syntax, copy output, and paste it into the import modal.
*   **Reason for Rejection:** Fails the target workflow of persisted per-board chat history with a one-click **Confirm to Ship** action.

### Alternative D: Single-Phase Shipping (Reuse Raw Chat Reply)

*   **Pros:** Saves one LLM inference call when clicking **Confirm to Ship**.
*   **Cons:** Freeform brainstorming replies mix conversational prose, commentary, and formatting fences.
*   **Reason for Rejection:** Two-phase generation separates freeform chat (`temperature: 0.7`) from a low-temperature (`0.15`) distillation prompt on ship to reduce prose mixed into importer input.

### Alternative E: Mermaid as the Primary Ship Format

*   **Pros:** Supports `flowchart`/`graph` diagrams in addition to mindmap trees.
*   **Cons:** Grove's Mermaid importer (`src/client/editor/mermaidImport.ts`) accepts only a custom subset syntax (`flowchart`/`graph`/`mindmap`).
*   **Reason for Rejection:** Nested Markdown outlines use standard Markdown syntax and map directly to `src/client/editor/markdownImport.ts`; Mermaid remains available via the explicit toggle and inline hint.

### Alternative F: Docker as the Default Runtime on Mac mini M4

*   **Pros:** Matches the optional `docker-compose.yaml` container setup.
*   **Cons:** Inside Docker, `127.0.0.1` refers to the container rather than the Mac host, requiring `host.docker.internal` opt-ins that break loopback IP-literal restrictions. macOS bind mounts also introduce SQLite WAL locking risk.
*   **Reason for Rejection:** Native Node.js (`>=22.18.0`) reaches LM Studio directly at `http://127.0.0.1:1234/v1`, avoiding `host.docker.internal` routing and macOS bind-mount SQLite WAL locking.

### Alternative G: In-Place Board Overwrite on Ship

*   **Pros:** Updates the active board directly without creating a new sidebar entry.
*   **Cons:** Risks wiping manual edits, requires a new `replaceActiveBoardDocument` contract in `useBoardSession.ts`, risks stale `activeBoard.document` remounts on `reloadEpoch++`, and needs pre-ship undo/backup UX.
*   **Reason for Rejection:** **Ship as New Board** reuses Grove's existing `session.createBoard(title, doc)` flow from `MarkdownImportModal` and `MermaidImportModal` with zero destructive overwrite risk.

--------------------------------------------------------------------------------

## Risks & Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Node.js `req.on('close')` fires after body read | Aborts every SSE chat stream immediately | Use `res.on('close')` gated on `!res.writableEnded` (`req.on('aborted')` only during body read). |
| SSRF via custom `--lm-studio-url` or `3xx` redirects | Proxy could call unintended hosts | Allow only loopback IP literals (`127.0.0.1`, `[::1]`) over `http:` and set `redirect: 'error'` on all outbound `fetch()` calls. |
| Concurrent `/stream` or `DELETE` during active stream | `seq` races or resurrected deleted messages | Track an in-memory `Map<string, AbortController>` per `boardId`; reject concurrent `/stream` with `409 CHAT_STREAM_IN_FLIGHT`, and abort active stream before `DELETE` runs. |
| `v1` database opened after adding `chat_messages` | Skipping `chat_messages` creation breaks queries | Decouple `DB_USER_VERSION = 3` from `APP_SCHEMA_VERSION = 2`; fix `migrateV1ToV2` to write `user_version = 2` and chain `migrateV2ToV3` when `userVersion <= 2`. |
| Unbounded prompt growth on small M4 models | Context overflow and high inference latency | Cap upstream history to `MAX_CHAT_HISTORY_TURNS` (20 rows) and `MAX_CHAT_WINDOW_CHARS` (4,000 chars); cap `boardOutline` server-side at `MAX_CHAT_CONTEXT_CHARS` (4,000 chars). |
| Model emits malformed syntax or prose on ship | Failed import or broken board | Validate in memory before calling `session.createBoard`; on failure create no board and show error + **Retry formatting**. |
| LM Studio stopped or slow cold start | App unusable if startup depends on LLM | Probe `/api/chat/health` only on panel open and manual retry (3,000ms timeout); keep all non-chat Grove features working offline. |
| XSS from model output in chat panel | Script execution under browser UI | Render all chat messages as plain text in React; sanitize shipped graphs via existing importers (`DOMPurify` + safe URL checks). |

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy:** Update `README.md` to state that outbound HTTP traffic occurs only to the configured local LM Studio endpoint (`http://127.0.0.1:1234/v1` by default) during explicit user chat, ship, or health actions. Keep `connect-src 'self'` unchanged. Enforce loopback IP-literal validation and `redirect: 'error'` server-side.
*   **Performance & Latency:** Stream chat responses over SSE with `AbortController` cancellation on Stop, board switch, or tab close. Cap the conversation window sent to LM Studio to `MAX_CHAT_HISTORY_TURNS` (20 rows) and `MAX_CHAT_WINDOW_CHARS` (4,000 chars) so prompt size stays bounded as SQLite threads grow. Apply a 3,000ms timeout on `GET /api/chat/health` and a 60,000ms timeout on `/ship` and SSE idle chunks.
*   **Compatibility & Rollback:** Keep `APP_SCHEMA_VERSION = 2` for board and backup schemas. SQLite migration `v2 -> v3` (and chained `v1 -> v2 -> v3`) creates a backup snapshot at `path.join(path.dirname(dbPath), 'backups', 'pre-v3-<timestamp>.db')` via `.tmp` rename (skipped for `:memory:`) before adding `chat_messages`. If a DB at `user_version = 3` is opened by an older binary, `SchemaVersionError` throws and refuses to open the database without modifying it.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Phase 1: Shared Constants, Types, Pure Helpers & Unit Tests
*Checkpoint:* `npm run typecheck && npm test`

#### 1. `src/shared/limits.ts` (Modify)
*   **Type / Scope:** Shared constants.
*   **Proposed Changes:** Keep `APP_SCHEMA_VERSION = 2` and `SUPPORTED_SCHEMA_VERSIONS = [1, 2]` unchanged. Add:
    *   `DB_USER_VERSION = 3 as const`
    *   `DEFAULT_LM_STUDIO_URL = 'http://127.0.0.1:1234/v1'`
    *   `MAX_CHAT_REQUEST_BYTES = 64 * 1024`
    *   `MAX_CHAT_MESSAGE_BYTES = 32 * 1024`
    *   `MAX_CHAT_CONTEXT_CHARS = 4000`
    *   `MAX_CHAT_CONTEXT_DEPTH = 6` (1-based, matching `MAX_TREE_DEPTH`)
    *   `MAX_CHAT_HISTORY_TURNS = 20` (individual message rows)
    *   `MAX_CHAT_WINDOW_CHARS = 4000`
    *   `DEFAULT_CHAT_LIST_LIMIT = 200`
    *   `MAX_CHAT_LIST_LIMIT = 500`
    *   `CHAT_HEALTH_TIMEOUT_MS = 3000`
    *   `CHAT_STREAM_IDLE_TIMEOUT_MS = 60_000`
    *   `CHAT_SHIP_TIMEOUT_MS = 60_000`
    *   `CHAT_IDLE_NUDGE_MS = 5000`

#### 2. `src/shared/chat.ts` (Create)
*   **Type / Scope:** Shared TypeScript types, Zod schemas, and pure helpers.
*   **Proposed Changes:** Configure `z.config({ jitless: true })` (matching `src/shared/schema.ts` line 25 for `script-src 'self'`). Define exact schemas:
    *   `ChatRoleSchema`: `z.enum(['user', 'assistant'])`
    *   `ChatShipFormatSchema`: `z.enum(['markdown', 'mermaid'])`
    *   `ChatMessageSchema`: `{ id: string, boardId: string, role: ChatRole, content: string, createdAt: number, seq: number }`
    *   `ChatHealthResponseSchema`: `{ reachable: boolean, baseUrl: string, models: string[], error?: string }`
    *   `ChatStreamRequestSchema`: `{ message: string (non-empty, <= MAX_CHAT_MESSAGE_BYTES), model?: string, includeBoardOutline?: boolean, boardOutline?: string (<= MAX_CHAT_CONTEXT_CHARS) }`
    *   `ChatShipRequestSchema`: `{ format: ChatShipFormat, model?: string, includeBoardOutline?: boolean, boardOutline?: string (<= MAX_CHAT_CONTEXT_CHARS), retryHint?: string (<= 1000 chars) }`
    *   `ChatShipResponseSchema`: `{ format: ChatShipFormat, rawOutput: string, extractedContent: string }`
    *   `extractFencedBlock(raw, format)`: returns last matching language fence, else last untagged fence, else `raw.trim()`.
    *   `serializeBoardOutline(doc, maxChars, maxDepth)`: reuses `extractMindTopicText` from `src/shared/schema.ts`, renders indented Markdown list (`- <topic>`, 2 spaces per level, 1-based depth capped at `maxDepth`), truncates on whole-line boundaries within `maxChars`.

#### 3. `tests/unit/chat.test.ts` (Create)
*   **Type / Scope:** Unit tests.
*   **Proposed Changes:** Cover `extractFencedBlock` (multiple fences, language precedence, untagged fallback, prose-only fallback), `serializeBoardOutline` (depth cap, whole-line char cap, excludes coordinates/styles), and `validateLmStudioUrl` (accepts `http://127.0.0.1:1234/v1` and `http://[::1]:1234/v1`, rejects `localhost`, non-loopback hosts, and `https:`/`file:` schemes).

---

### Phase 2: SQLite Migration (`DB_USER_VERSION = 3`) & Repository
*Checkpoint:* `npm run typecheck && npm run db:check && npm test`

#### 4. `src/server/db/sqlite.ts` (Modify)
*   **Type / Scope:** SQLite schema and migration layer.
*   **Proposed Changes:** Import `DB_USER_VERSION` from `../../shared/limits.ts`. Create `chat_messages` (`id`, `board_id`, `role CHECK(role IN ('user','assistant'))`, `content`, `created_at`, `seq`) with `idx_chat_messages_board_seq` on fresh DB initialization and set `PRAGMA user_version = 3` (keep `boards.schema_version DEFAULT 2`). Fix `migrateV1ToV2` to write `PRAGMA user_version = 2;` explicitly. Add `migrateV2ToV3(db, sqlite, dbPath)` chained after `migrateV1ToV2` when `userVersion <= 2`, creating backup at `path.join(path.dirname(dbPath), 'backups', \`pre-v3-${Date.now()}.db\`)` via `.tmp` rename (skipped for `:memory:`). Update `ensureRequiredTablesExist` to require `chat_messages` and add `chatMessageCount` to `DbCheckReport`.

#### 5. `src/server/db/chatRepository.ts` (Create)
*   **Type / Scope:** SQLite repository module.
*   **Proposed Changes:** Implement prepared-statement functions mapping `snake_case` columns to `ChatMessage` camelCase fields:
    *   `listChatMessages(db, boardId, limit = DEFAULT_CHAT_LIST_LIMIT)`: returns `null` if board does not exist; else returns newest `min(limit, MAX_CHAT_LIST_LIMIT)` rows ordered by `seq ASC`.
    *   `appendChatMessage(db, boardId, role, content)`: verifies board exists (returns `null` if not), inserts with transactional `COALESCE(MAX(seq), 0) + 1`, returns `ChatMessage`.
    *   `clearBoardChat(db, boardId)`: verifies board exists (returns `null` if not), deletes all rows for `boardId`, returns `{ deleted: number }`.
    *   `getRecentChatWindow(db, boardId, maxTurns = MAX_CHAT_HISTORY_TURNS, maxChars = MAX_CHAT_WINDOW_CHARS)`: fetches newest `maxTurns` rows, drops oldest until total content length `<= maxChars`, returns in `seq ASC` order.

---

### Phase 3: CLI, Proxy Routes, Router Wiring & Integration Tests
*Checkpoint:* `npm run typecheck && npm test`

#### 6. `src/server/cli.ts` (Modify)
*   **Type / Scope:** Server CLI and environment parsing.
*   **Proposed Changes:** Extend `CliOptions` with `lmStudioUrl: string`. Parse `--lm-studio-url` / `LM_STUDIO_URL` (default `DEFAULT_LM_STUDIO_URL`). Update `formatCliHelp`.

#### 7. `src/server/routes/chatProxy.ts` (Create)
*   **Type / Scope:** Local LM Studio HTTP proxy and SSE handlers.
*   **Proposed Changes:**
    *   Export `validateLmStudioUrl(url)` allowing only `http:` with hostname `127.0.0.1` or `[::1]`.
    *   Maintain module-level `activeStreams: Map<string, AbortController>` keyed by `boardId`.
    *   All outbound `fetch()` calls pass `redirect: 'error'`.
    *   `handleChatHealth`: `GET <lmStudioUrl>/models` with `CHAT_HEALTH_TIMEOUT_MS` timeout; returns coarse-grained error strings on failure.
    *   `handleGetBoardChat`: returns `200` with `{ boardId, messages }` or `404 BOARD_NOT_FOUND`.
    *   `handleClearBoardChat`: aborts any active controller for `boardId`, calls `clearBoardChat`, returns `200` or `404`.
    *   `handleStreamBoardChat`: reads body with `MAX_CHAT_REQUEST_BYTES`, checks `activeStreams.has(boardId)` (`409 CHAT_STREAM_IN_FLIGHT`), verifies board exists (`404`), persists user message, builds prompt window (`getRecentChatWindow`) plus ephemeral system message (including validated `boardOutline` when toggled on), calls `POST <lmStudioUrl>/chat/completions` (`stream: true`, `temperature: 0.7`, omitting `model` when unset). Relays `choices[0].delta.content` as `event: delta`, handles `data: [DONE]` by persisting assistant message and emitting `event: done`, and emits `event: error` on failure/timeout. Uses `res.on('close')` gated on `!res.writableEnded` (`req.on('aborted')` during body read only) to abort upstream `fetch` and discard incomplete assistant output.
    *   `handleShipBoardChat`: reads body with `MAX_CHAT_REQUEST_BYTES`, verifies board exists (`404`), uses `res.on('close')` gated on `!res.writableEnded` and `CHAT_SHIP_TIMEOUT_MS` (60,000ms), sends `POST <lmStudioUrl>/chat/completions` (`stream: false`, `temperature: 0.15`) with the Markdown or Mermaid distillation system prompt (plus optional `boardOutline` and `retryHint`), extracts `choices[0].message.content`, runs `extractFencedBlock`, and returns `ChatShipResponse`. Maps errors to `502` (`LM_STUDIO_UNREACHABLE` / `UPSTREAM_ERROR`) or `504` (`STREAM_TIMEOUT`).

#### 8. `src/server/routes/apiRouter.ts` (Modify)
*   **Type / Scope:** HTTP API dispatcher.
*   **Proposed Changes:** Extend `ApiContext` with `lmStudioUrl: string`. Route:
    *   `GET /api/chat/health` (no mutation guard)
    *   `GET /api/boards/:id/chat` (no mutation guard)
    *   `POST /api/boards/:id/chat/stream` (`validateMutationRequest`)
    *   `DELETE /api/boards/:id/chat` (`validateMutationRequest`)
    *   `POST /api/boards/:id/chat/ship` (`validateMutationRequest`)
    Add an SSE response helper setting `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, and `X-Content-Type-Options: nosniff`. Log redacted upstream errors via `logStderr` (`src/server/logger.ts`).

#### 9. `src/server/index.ts` (Modify)
*   **Type / Scope:** Server entrypoint.
*   **Proposed Changes:** Pass `lmStudioUrl` from `parseCliArgs` into `ApiContext`. Print `chat_messages: <chatMessageCount>` in `--db-check` output.

#### 10. `tests/integration/chatProxy.test.ts` (Create)
*   **Type / Scope:** Integration tests.
*   **Proposed Changes:** Spin up a mock OpenAI-compatible HTTP server on `127.0.0.1:0` to verify: `GET /api/chat/health` (online/offline), SSE streaming relay (`delta`/`done`/`error`), client disconnect abort discarding incomplete assistant text, `409 CHAT_STREAM_IN_FLIGHT` on concurrent `/stream`, `DELETE` aborting active stream before deleting (no resurrected rows), `/ship` payload contract (`temperature: 0.15`, `boardOutline`, `retryHint`), `redirect: 'error'` rejection on `302`, `validateMutationRequest` rejection without `x-requested-with`, `ON DELETE CASCADE`, and `v1 -> v2 -> v3` + `v2 -> v3` migrations creating `.tmp`-renamed backups.

---

### Phase 4: Client API, Chat Panel UI, Styles, Docs & E2E
*Checkpoint:* `npm run typecheck && npm run build && npm run lint && npm run check:licenses && npm run test:e2e`

#### 11. `src/client/api/client.ts` (Modify)
*   **Type / Scope:** Client HTTP helper.
*   **Proposed Changes:** Add `fetchChatHealth()`, `fetchBoardChat(boardId, limit?)`, `clearBoardChat(boardId)`, `shipBoardChat(boardId, payload, signal?)`, and `streamBoardChat(boardId, payload, callbacks, signal)` using `ReadableStream` to parse `event:`/`data:` frames with `x-requested-with: mindmap-client` and `Content-Type: application/json`.

#### 12. `src/client/components/ChatPanel.tsx` (Create)
*   **Type / Scope:** React UI component.
*   **Proposed Changes:** Render collapsible right-hand drawer inside `.app-body`:
    *   Header with online/offline status indicator, model dropdown (defaults to `models[0]`, no persistence), manual retry button, and collapse toggle (`localStorage` key `grove.chatPanel.open`, default `false`).
    *   Message list rendering all messages as plain text (no HTML parsing, no Markdown dependency).
    *   Composer with send button, **Stop** button while streaming, and **Clear chat** button with confirmation.
    *   Opt-in **Include current board outline** toggle (default **off**).
    *   Ship bar with `Markdown` / `Mermaid` toggle, hint text (*"Ships as Markdown outline by default. Switch to Mermaid for a flowchart or diagram."*), **Confirm to Ship** button with 5-second idle pulse state (reset on typing, hover, focus, click, or board switch), and inline parse-error banner with **Retry formatting** button.
    *   On board switch or unmount, abort any active stream and call `fetchBoardChat(boardId)`.
    *   On ship, validate via `extractFencedBlock` and `src/client/editor/markdownImport.ts` (`convertMarkdownToMindmap`) or `src/client/editor/mermaidImport.ts` (`convertMermaidToPlaitElements` wrapped into `{ schemaVersion: 2, elements }`) + `BoardDocumentSchema`, then call `onCreateShippedBoard(title, doc)`.

#### 13. `src/client/App.tsx` (Modify)
*   **Type / Scope:** Top-level client shell.
*   **Proposed Changes:** Add toolbar toggle button for `ChatPanel`. Mount `ChatPanel` inside `.app-body` next to `.canvas-workspace`. Pass lazy `getBoardOutline` using `serializeBoardOutline`, and wire `onCreateShippedBoard` to `session.createBoard(title, doc)`.

#### 14. `src/client/styles/app.css` (Modify)
*   **Type / Scope:** Stylesheet.
*   **Proposed Changes:** Add layout styles for the docked collapsible right-hand chat drawer, plain-text message bubbles, status indicator, and a CSS keyframe pulse (`opacity` and `box-shadow` transition, 1.8s cycle) on **Confirm to Ship**, disabled inside `@media (prefers-reduced-motion: reduce)`.

#### 15. `README.md` (Modify)
*   **Type / Scope:** Project documentation.
*   **Proposed Changes:** Update privacy/network notes to state outbound HTTP traffic occurs only to the configured local LM Studio endpoint (`http://127.0.0.1:1234/v1` by default) during explicit chat, ship, or health actions. Document `--lm-studio-url` / `LM_STUDIO_URL` and native Mac mini M4 usage vs. Docker.

#### 16. `tests/e2e/chatPanel.spec.ts` (Create)
*   **Type / Scope:** Playwright E2E test.
*   **Proposed Changes:** Start a local mock LM Studio HTTP server on `127.0.0.1:0` wired to Grove via `--lm-studio-url`. Verify opening the chat panel, streaming a message, observing the idle pulse class on **Confirm to Ship**, clicking ship to create a new Markdown mindmap board, verifying chat history persistence on the source board across reload, switching to Mermaid and shipping a valid diagram, and confirming a malformed ship response creates no board and displays the error banner.

### Verification Plan

*   **Compilation/Build:** `npm run typecheck && npm run build`
*   **Static Analysis & Linting:** `npm run lint && npm run check:licenses`
*   **Unit & Integration Tests:** `npm test` (passes existing tests plus `tests/unit/chat.test.ts` and `tests/integration/chatProxy.test.ts`)
*   **DB Integrity Check:** `npm run db:check` (verifies `user_version = 3`, `integrity_check = ok`, and `chat_messages: <count>`)
*   **E2E:** `npm run test:e2e` (passes `tests/e2e/chatPanel.spec.ts` and existing `tests/e2e/offlineIsolationAndExport.spec.ts` confirming CSP stays intact)
*   **Manual Mac mini M4 Smoke Test:** Start LM Studio serving Gemma on `http://127.0.0.1:1234/v1`, run Grove natively (`npm run dev`), chat across 3 turns, verify the 5-second idle pulse appears, ship as Markdown outline to a new board, switch toggle to Mermaid and ship, then stop LM Studio and verify editing, saving, and reloading boards still work.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting and full Goldfish review remediation via EGM. -->

*Drafted and reviewed with EGM*
