# AGENTS.md — Grove

Grove is a single-user, offline-first mindmap and whiteboard app powered by React 19, Plait (`@plait/mind`, `@plait/draw`), Slate, and a Node.js (`>=22.18.0`) server using built-in `node:sqlite`.

## Commands

```bash
npm run dev              # Start server + Vite dev middleware on http://127.0.0.1:47831
npm run build            # Build client bundle to dist/client/
npm start                # Start production server on http://127.0.0.1:47831
npm run typecheck        # tsc --noEmit
npm run lint             # eslint .
npm run check:licenses   # Verify production dependency licenses + THIRD_PARTY_NOTICES
npm run db:check         # Run PRAGMA integrity_check and print row counts
npm test                 # Run unit + integration tests (node --test)
npm run test:e2e         # Run Playwright E2E tests (Chromium + WebKit)
```

## Architecture & Key Paths

- `src/shared/` — Constants (`limits.ts`), Zod schemas & helpers (`schema.ts`, `chat.ts`), sanitization (`sanitize.ts`), starter templates (`templates.ts`).
- `src/server/` — Loopback HTTP server (`index.ts`), CLI/env config (`cli.ts`), security guards (`security.ts`), SQLite setup & migrations (`db/sqlite.ts`), repositories (`db/boardRepository.ts`, `db/chatRepository.ts`), API router (`routes/apiRouter.ts`), LM Studio proxy (`routes/chatProxy.ts`).
- `src/client/` — Top-level shell (`App.tsx`), HTTP/SSE client (`api/client.ts`), session/autosave hook (`state/useBoardSession.ts`), Plait canvas (`editor/MindmapCanvas.tsx`), importers (`editor/markdownImport.ts`, `editor/mermaidImport.ts`), UI components (`components/`), styles (`styles/app.css`).
- `tests/` — `unit/`, `integration/`, and `e2e/` (Playwright).

## Non-Negotiable Invariants

- **Loopback security:** Server binds strictly to `127.0.0.1:<port>` and rejects `localhost`. Keep `connect-src 'self'` unchanged (`src/server/security.ts`). Mutating `/api/*` calls must pass `validateMutationRequest` (`Origin`, `Sec-Fetch-Site: same-origin`, `x-requested-with: mindmap-client`, `Content-Type: application/json`).
- **Local LLM proxy:** `src/server/routes/chatProxy.ts` proxies to a configurable OpenAI-compatible LM Studio endpoint (`http://127.0.0.1:1234/v1` default; override via `--lm-studio-url` / `LM_STUDIO_URL` or Chat panel settings stored in SQLite `settings.llm_connection`). Allows `http:`/`https:` with optional Basic Auth (`Authorization: Basic`), never echoes saved passwords back from `GET /api/chat/settings`, and keeps `redirect: 'error'` on outbound `fetch()`.
- **SSE disconnects:** Use `res.on('close')` gated on `!res.writableEnded` (never `req.on('close')`, which fires after the request body finishes reading in Node.js).
- **Schema versioning:** Keep `APP_SCHEMA_VERSION = 2` (board/backup JSON schema) decoupled from `DB_USER_VERSION = 3` (SQLite `PRAGMA user_version` adding `chat_messages`). Chain migrations (`v1 -> v2 -> v3`) with `.tmp`-renamed `sqlite.backup()` snapshots.
- **Zod CSP safety:** Call `z.config({ jitless: true })` in any module defining Zod v4 schemas so `script-src 'self'` stays intact.
- **Plait `rightNodeCount`:** Always set integer `rightNodeCount` (`Math.ceil(children.length / 2)`) on `layout: 'standard'` mindmap roots. `@plait/mind` normalizes missing `rightNodeCount` as `children.length / 2`, which produces floats that fail `BoardDocumentSchema` validation.
- **Sanitization:** Never inject raw HTML. Route imported/shipped content through `src/client/editor/markdownImport.ts` or `src/client/editor/mermaidImport.ts` (`DOMPurify` + `validateSafeHttpUrl`).

## Chat Panel Behavior

- **Confirm to Ship** updates the active board in place via `session.replaceActiveBoardDocument(doc)` (awaits in-flight saves, updates `activeBoard.document` before incrementing `reloadEpoch`).
- **Update current board** defaults to `true` and passes a compact Markdown outline (via `serializeBoardOutline`, never raw Plait JSON) to both `/chat/stream` and `/chat/ship`.
- `POST /api/boards/:id/chat/ship` must end with a trailing `role: 'user'` prompt so instruction-tuned models like `google/gemma-4-e4b` do not emit empty output.
- Validate shipped Markdown/Mermaid output in memory before modifying the board; render chat messages as plain text.

## Core Functions & Required Live/UI Verification

Every change must verify **all** core functions live—including UI tests—before finishing:

1. **Workspace & boards (`Sidebar`, `NewBoardModal`, `useBoardSession`):** Create board (all 8 templates: `classic`, `organic`, `capsule-mind`, `vivid-grid`, `concept-pastel`, `business-hybrid`, `logic-right`, `hierarchy-down`), rename, delete, switch boards, URL `?board=<id>` persistence, autosave (`Saved`), and `409 VERSION_CONFLICT` / deleted-board recovery.
2. **Organization & search (`Sidebar`, SQLite `FTS5`):** Create/delete folders, filter by folder (`All`, `Unfiled`, custom), add/remove tags, live full-text search across titles/tags/topics, and thumbnail previews.
3. **Mindmap editing (`MindmapCanvas`, `NodeFormatPopover`):** Add child (`Tab`) and sibling (`Enter`) branches on both right and left sides with integer `rightNodeCount`, edit topics (`Shift+Enter` multiline), delete nodes, undo/redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`), layout (`standard`/`right`/`left`/`downward`), node shape (`Box`/`Underline`), branch style (`Curve`/`Step`), colors, emojis, and sanitized `http(s)` links.
4. **Whiteboard & media (`DrawFormatPopover`, `freehandPlugin`, `assets`):** Flowchart/basic shapes, straight/curved/elbow arrows, text boxes, freehand pen strokes, draw styling, and local PNG/JPEG/WebP image attach/paste/delete (SVG uploads blocked).
5. **Import (`MarkdownImportModal`, `MermaidImportModal`):** Markdown outline import (new board & child subtree) and offline Mermaid import (`flowchart`/`graph`/`mindmap`), with DOMPurify/URL sanitization and size/depth/node limits.
6. **Export & backup (`ExportModal`, `BackupModal`):** Offline pure-SVG raster export (PNG with transparent background, JPEG, Light/Dark/theme), selectable vector PDF print export, JSON backup export/non-destructive import, and SQLite `.db` snapshot download (`sqlite.backup()`).
7. **Theme & shortcuts (`Toolbar`, `ShortcutModal`):** Light/Dark/System theme switching persisted in SQLite, OS-aware shortcut hints (`Cmd` on macOS, `Ctrl` on Windows/Linux), and single-row header layout at `1440px`.
8. **Local LLM chat & ship (`ChatPanel`, `chatProxy`, `chatRepository`):** LM Studio health indicator + model selector, SSE streaming with **Stop**/abort cancellation, per-board SQLite chat persistence, **Clear chat**, **Update current board** toggle (default on), **Confirm to Ship** updating the active board in place (Markdown default, Mermaid via toggle) with 5s idle pulse, parse-error banner + **Retry formatting**, and offline editing when LM Studio is stopped.
9. **Security & offline isolation (`security.ts`):** Reject non-loopback/`localhost` `Host`, enforce `connect-src 'self'` with 0 CSP violations, reject mutating `/api/*` calls missing `Origin`/`Sec-Fetch-Site`/`x-requested-with`/`Content-Type`, and confirm 0 unexpected outbound requests.

## Before Finishing Changes

1. Run `npm run typecheck && npm run build && npm run lint && npm run db:check` (plus `npm run check:licenses` if dependencies changed).
2. Run the full unit + integration suite: `npm test`.
3. Run **all** Playwright UI/E2E tests (Chromium + WebKit): `npm run test:e2e`.
4. Verify live in a real browser against `http://127.0.0.1:47831`: exercise affected flows across all core functions above, confirm 0 console/page/CSP errors, and test live LM Studio chat + **Confirm to Ship** (in-place update, branch balance, and reload persistence) whenever LM Studio is running.
5. Remember: `node --test` integration tests and Playwright need loopback `127.0.0.1` sockets.
