<p align="center">
  <img src="docs/images/grove-banner.png" alt="Grove: your private, local-first mindmap workspace" width="100%">
</p>

# Grove

**A private mindmap and whiteboard workspace that runs on your own machine.**

Grove is a single-user, offline-first TypeScript app. You clone it, start it, and open it at `http://127.0.0.1:<port>`. Your boards are stored in a local SQLite file. There is no login, no telemetry, and no outbound network traffic at runtime.

It is built with `@plait/mind`, `@plait/draw`, React, and Slate, and served by a small Node.js server using the built-in `node:sqlite`.

<p align="center">
  <img src="docs/images/grove-overview.png" alt="Grove overview: a mindmap canvas with data stored locally in SQLite" width="85%">
</p>

## Why this project exists

Grove is a personal project. I wanted a small mindmap application that keeps my data on my own machine, so I could open it when I need it without creating an account or sending my notes to a third party.

I looked at existing tools first. [Drawnix](https://github.com/plait-board/drawnix) comes closest to what I wanted, and Grove is built on the same open-source drawing framework, [Plait](https://github.com/worktile/plait). Grove is a separate app with its own storage, interface, and feature set, written in English.

## Disclaimer

- **Personal use first.** Grove is made for my own needs. It is shared as is, in case it is useful to someone else.
- **No warranty or support.** There is no guarantee of fixes, features, or compatibility between versions. See the Apache-2.0 [LICENSE](LICENSE) for the full terms.
- **Back up your data.** Everything lives in one local SQLite file. If you lose that file or your disk fails, your boards are gone. Use the JSON export or the SQLite snapshot regularly.
- **For one person on one machine.** Grove has no login. It listens on `127.0.0.1` only and is not designed to be exposed to a network, shared, or hosted.
- **Not affiliated.** The name "Grove" is used here for a small personal project. This project is not related to any other product or company with a similar name, and it is not affiliated with Drawnix, Plait, or their authors.

## What Grove is (and is not)

Grove is not a cloud service and it is not a team tool. It is a local workspace for one person who wants their data to stay on their own computer.

| Grove is | Grove is not |
| --- | --- |
| A mindmap and whiteboard editor | A hosted or multi-user service |
| Stored in one local SQLite file | Synced to any cloud |
| Fully usable offline | Dependent on third-party websites or apps |
| Exportable to PNG, JPEG, and PDF | Locked into a proprietary format |

## What changes for you

- **Your data stays local.** Boards, images, folders, and settings live in `./data/mindmaps.db`. Nothing is sent out.
- **No account.** Start the server and begin working.
- **Start from a template.** New boards offer 8 built-in styles, including the classic mindmap.
- **Work with the system theme.** Choose Light, Dark, or System.
- **Use the right shortcuts.** Shortcut hints detect macOS or Windows/Linux and show the matching keys.
- **Keep control of backups.** Export JSON or download a SQLite snapshot whenever you like.

## Quick start

Requires **Node.js `>=26.15.1`** (built-in `node:sqlite` and native TypeScript execution; `.nvmrc` pins `26.15.1`).

```bash
git clone <your-repo-url>
cd mindmaps
npm install
npm run build
npm start
```

Open the printed URL, for example `http://127.0.0.1:47831`.

> `localhost` is intentionally rejected. Grove only accepts requests for `127.0.0.1:<port>`, which avoids IPv4/IPv6 loopback ambiguity and host spoofing.

### Development mode

```bash
npm run dev
```

This starts the same server on `127.0.0.1:47831` with Vite mounted in middleware mode.

## Features

- **Mindmaps and whiteboard (`schemaVersion: 2`).** Mindmap trees, flowchart and basic shapes, straight/curved/elbow arrows, text boxes, and smooth freehand pen strokes.
- **8 mindmap templates.** `Classic Mindmap`, `Organic Flow`, `Vivid Capsule`, `Navy Hub & Cards`, `Concept Pastel`, `Business Hybrid`, `Logic Outline`, and `Hierarchy Chart`. Per topic you can set the node shape (`Box` / `Underline`), branch style (`Curve` / `Step`), and layout (`standard` / `right` / `left` / `downward`).
- **Import.** Markdown outlines and offline Mermaid (`flowchart` / `graph` and `mindmap`).
- **Local images.** Paste or attach PNG, JPEG, or WebP. Images are stored content-addressed in SQLite. SVG uploads are blocked.
- **Folders, tags, and search.** Organize boards, tag them, preview thumbnails, and search titles, tags, and topics with SQLite `FTS5`.
- **Themes.** Light, Dark, and System. Your choice is saved in SQLite.

## Export and backup

- **PNG / JPEG.** A pure-SVG exporter embeds the bundled Inter font and inlines local images, so export works offline in Safari, Chromium, and Firefox. You can match the current theme or force Light or Dark, and PNG supports a transparent background.
- **PDF.** Uses the browser print dialog (`@media print`) with selectable vector text and a Light paper default.
- **JSON backup.** Export one board or the whole workspace, including referenced images. Restoring is non-destructive: boards whose IDs already exist are imported as copies with new IDs.
- **SQLite snapshot.** Download a consistent `.db` copy made with `sqlite.backup()`. Older v1 databases are backed up to `backups/pre-v2-<timestamp>.db` before they are migrated.

## Keyboard shortcuts

Grove detects your OS and shows `Cmd` on macOS or `Ctrl` on Windows/Linux. Hover a toolbar button to see its shortcut.

| Key | Action |
| --- | --- |
| `Tab` | Add a child node |
| `Enter` | Add a sibling node |
| `Shift + Enter` | New line inside a node |
| `Space` + drag | Pan the canvas |
| `Esc` | Return to the Select tool |
| `Cmd/Ctrl + Z` / `Cmd/Ctrl + Shift + Z` | Undo / Redo (up to 100 steps per session) |
| `Cmd/Ctrl + V` | Paste text or an image (HTML is sanitized) |
| `Delete` / `Backspace` | Delete the selection |

## CLI options

| Option | Description |
| --- | --- |
| `--port <number>` or `PORT=<number>` | Listening port (default `47831`) |
| `--db <path>` or `DB_PATH=<path>` | SQLite database path (default `./data/mindmaps.db`) |
| `--lm-studio-url <url>` or `LM_STUDIO_URL=<url>` | Default OpenAI-compatible LM Studio base URL (`http://127.0.0.1:1234/v1`). Can also be changed from the **Chat** panel settings icon (supports `http://`, `https://`, and optional Basic Auth). |
| `--dev` | Mount Vite dev middleware instead of serving `./dist/client/` |
| `--db-check` | Run `PRAGMA integrity_check` and print table row counts without starting HTTP (`npm run db:check`) |

## Local LLM Chat (Optional, LM Studio on Mac mini M4)

Grove includes a collapsible **Chat** panel that connects to a user-managed LM Studio server running on the same machine (for example Gemma on a Mac mini M4). Outbound HTTP traffic occurs **only** to the configured loopback LM Studio endpoint when you open the chat panel, send a message, or click **Confirm to Ship**. All browser requests remain on Grove's `connect-src 'self'` origin.

* **Configure endpoint in UI:** Click the gear icon in the **Chat** panel header to set any `http://` or `https://` OpenAI-compatible endpoint (e.g. `http://127.0.0.1:1234/v1`, `http://host.docker.internal:1234/v1`, or a LAN/remote server) plus optional Basic Auth username and password. Settings are stored in SQLite (`settings` key `llm_connection`).
* **Native (recommended):** Run Grove natively on macOS Node `>=22.18.0` so `http://127.0.0.1:1234/v1` works with zero configuration.
* **Docker (macOS / Windows):** `docker-compose.yaml` defaults `LM_STUDIO_URL=http://host.docker.internal:1234/v1` with `extra_hosts: ["host.docker.internal:host-gateway"]`, and you can also override the URL in the **Chat** panel settings.
* **Docker (Linux):** Use `--network=host` (or enter your host IP in the **Chat** panel settings).
* Click **Confirm to Ship** after brainstorming to update the current board in place (Markdown outline by default, or Mermaid via the format toggle).
* Chat history is stored per board in SQLite (`chat_messages`, schema `user_version = 3`). If LM Studio is offline, board editing, saving, export, and viewing existing chat history continue to work.

## Privacy and security

- Binds to `127.0.0.1` only and validates `Host`, `Origin`, and `Sec-Fetch-Site` on every request.
- Serves a strict Content-Security-Policy and requires a custom request header on writes.
- Pasted HTML, links, and image URLs are sanitized. Only `http(s)` links and local images are allowed.
- Production dependencies are checked against an allowlist of permissive licenses (`npm run check:licenses`).

## Testing

```bash
npm run lint
npm run build
npm run check:licenses
node --disable-warning=ExperimentalWarning --test ./tests/unit ./tests/integration
npm run test:e2e
```

## License

Apache-2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
