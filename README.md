# Local Mindmap Workspace

A single-user, offline-first TypeScript mindmap application running locally on `http://127.0.0.1:<port>` backed by Node.js built-in `node:sqlite`. Built with `@plait/mind`, React, and Slate—with no login, no telemetry, and zero outbound runtime network traffic.

## Prerequisites

* **Node.js `>=22.18.0`** (uses built-in `node:sqlite` and native erasable TypeScript execution; `.nvmrc` pins `22.18.0`)

## Quick Start

```bash
git clone <your-repo-url>
cd mindmaps
npm install
npm run build
npm start
```

Open the printed `http://127.0.0.1:47831` URL in your browser. (`localhost` is intentionally rejected to avoid IPv6 `::1` vs IPv4 loopback ambiguity and cross-site host spoofing.)

### Development Mode

```bash
npm run dev
```

Starts the same Node server on `127.0.0.1:47831` with Vite mounted in middleware mode.

## CLI Options

* `--port <number>` or `PORT=<number>`: Override listening port (default `47831`)
* `--db <path>` or `DB_PATH=<path>`: Override SQLite database path (default `./data/mindmaps.db`)
* `--dev`: Mount Vite dev middleware instead of serving `./dist/client/`
* `--db-check`: Run `PRAGMA integrity_check` and print table row counts without binding HTTP (`npm run db:check`)

## Keyboard Shortcuts

* `Tab`: Add child node
* `Enter`: Add sibling node
* `Shift + Enter`: Insert newline inside node topic
* `Space` + Drag (or trackpad pan): Pan canvas
* `Cmd / Ctrl + Z` / `Cmd / Ctrl + Shift + Z`: Undo / Redo (up to 100 steps per session)
* `Delete` / `Backspace`: Delete selected node

## Themes, Exports & Backups

* **Themes**: Switch between `Light`, `Dark`, and `System` (`prefers-color-scheme`) in the top toolbar; preference persists across browsers in SQLite.
* **Offline Export**:
  * **PNG / JPEG**: Pure-SVG serializer (`PureSvgExporter`) embeds locally bundled Inter fonts and converts Plait text nodes to pure SVG `<tspan>` text so raster export works offline across Safari, Chromium, and Firefox. Supports `Match current`, `Light`, and `Dark` themes (plus transparent PNG background).
  * **PDF**: Uses browser `@media print` via `window.print()` with selectable vector text and Light paper default.
* **Backups**:
  * **JSON Backup**: Export single boards or the full workspace to versioned `.json`, and restore non-destructively (colliding board IDs clone with new UUIDs).
  * **SQLite Snapshot**: Download a consistent WAL-safe `.db` snapshot generated with `sqlite.backup()`.
