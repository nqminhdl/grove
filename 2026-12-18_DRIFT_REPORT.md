## local_mindmap_workspace.md

*   **[Medium] Missing implementation**: Deleted-board (`404`) save recovery lacks a dedicated `404` recovery modal/banner and `"Save as New Board"` action
    *   Design: `docs/designs/local_mindmap_workspace.md:166,408` requires `"409 / 404 recovery modals"` and `"on 404 deleted-board saves or failed writes, offer Save as New Board or one-click emergency BackupEnvelope .json download"`.
    *   Code: `src/client/state/useBoardSession.ts:155-171` treats HTTP `404` (`BOARD_NOT_FOUND`) identically to any generic non-conflict `ApiClientError` (`setSaveStatus('failed')`), and `src/client/App.tsx:233-287` offers only `Download .json` (`data-testid="emergency-json-btn"`) on `failed`/`disconnected` status with no `"Save as New Board"` button or `404` modal.
    *   Priority: A user editing a board that was deleted in another tab or browser receives only a generic failure pill and `.json` file download instead of one-click in-app recovery to a new board.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: Installed Plait, Slate, and license-checker package versions differ from pinned spec versions, alongside unmentioned `remark-parse`, `unified`, `jsdom`, and `typecheck` additions
    *   Design: `docs/designs/local_mindmap_workspace.md:294-296,304` specifies `@plait/*` `^0.94.1`, `@plait-board/react-board` `^0.1.0`, `@plait-board/react-text` `0.4.0-0`, `slate` `^0.148.0`, `slate-react` `^0.147.11`, `slate-dom` `^0.147.3`, `slate-history` `^0.144.0`, and `@lizenz/checker` `^4.0.0`, with no `remark-parse`, `unified`, or `jsdom` entries.
    *   Code: `package.json:16,24-42,50,53,60` pins `@plait/*` `^0.92.1`, `@plait-board/react-board` `0.4.0-2`, `@plait-board/react-text` `0.4.0-2`, `slate` `^0.116.0`, `slate-dom` `^0.116.0`, `slate-history` `^0.115.0`, `slate-react` `^0.116.0`, and `@lizenz/checker` `^0.0.2`, adds runtime dependencies `remark-parse` (`^11.0.0`) + `unified` (`^11.0.5`) plus dev dependencies `jsdom` + `@types/jsdom`, and adds `"typecheck": "tsc --noEmit"`.
    *   Priority: Engineers planning v2 `@plait/draw` integration or verifying React 19 peer coupling from the design doc would assume `0.94.x` Plait and `0.148.x` Slate APIs that differ from the installed `0.92.1` and `0.116.0` packages.
    *   Proposed action: Design correction

*   **[Medium] Intentional deviation**: `MindElementSchema` validates `@plait/mind` `0.92.1` AST structures (`topic` object, `{ name }` emojis, `'mind_child'` type, 9 layouts, and stroke/shape/branch properties) rather than the simplified draft shape in the design plan
    *   Design: `docs/designs/local_mindmap_workspace.md:336,343-344` specifies `topic: SlateParagraphNode[]`, `emojis?: string[]`, `type: "mindmap"`, `layout?: "standard" | "right" | "left"`, `SlateTextNode` with 4 marks, and omits node color presets from `limits.ts`.
    *   Code: `src/shared/schema.ts:37-142` validates `topic` as a single `SlateParagraphNode`, `emojis` as `Array<{ name: string }>`, `type` as `'mindmap' | 'mind' | 'mind_child'`, all 9 `@plait/layouts` enum values, `SlateTextNode` with added `strike`, `color`, `'font-size'`, and Plait layout/shape properties (`rightNodeCount`, `manualWidth`, `strokeWidth`, `strokeStyle`, `shape`, `branchColor`, `branchWidth`, `branchShape`, `start`, `end`, `points`), while `src/shared/limits.ts:50-59` exports `MINDMAP_NODE_COLOR_PRESETS`.
    *   Record: Required by installed `@plait/mind` (`0.92.1`) and `@plait/layouts` runtime data shapes in commit `7243f89` (`src/shared/schema.ts:66-142`).
    *   Priority: Any v2 schema migration or export consumer built from the spec's `emojis?: string[]` and array `topic` shape would fail runtime validation and Plait deserialization.
    *   Proposed action: Design correction

*   **[Medium] Intentional deviation**: Plait canvas contrast styling, system-first topic fonts, and live-SVG export reuse deviate from pure CSS-variable / Inter-first offscreen rendering
    *   Design: `docs/designs/local_mindmap_workspace.md:154,156,192,409,452` describes mapping Plait classes purely through Light/Dark CSS variables, cloning an offscreen themed mount for `PureSvgExporter`, and rendering topic text in bundled Inter.
    *   Code: `src/client/styles/plait.css:15-73,194` and `src/client/styles/app.css:298-300` apply explicit `#181c24`/`#eef1f7` root/custom-fill `:has(...)` contrast overrides and align `.plait-text-container` to `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Inter', sans-serif`, `src/client/export/offscreenRender.tsx:37-47` reuses the live `board-host-svg` directly when `currentTheme === targetTheme`, and `src/client/export/pureSvgSerializer.ts:162-163,190-192` still sets `'Inter', sans-serif` on `<text>`/`<tspan>` runs and hardcodes `'#181c24'` on `.mindmap-node-emoji` runs.
    *   Record: Dark-mode contrast/wrapping fixes documented in `src/client/styles/plait.css:15-16` and commit `7243f89`; live-host export reuse documented in `src/client/export/offscreenRender.tsx:24-26`.
    *   Priority: Live DOM (`-apple-system` first) and exported pure SVG (`'Inter'` first) measure text with different primary fonts, and v2 canvas elements must preserve or extend the Plait contrast selectors cleanly.
    *   Proposed action: Design correction

*   **[Medium] Unexplained deviation**: File layout, canvas mount key, Vite inline asset configuration, and Plait popover selection retention omit several implemented modules and behaviors
    *   Design: `docs/designs/local_mindmap_workspace.md:330,402,408,420,434,448,464` omits `plait.css`, `mindmapGuardPlugin.ts`, `bundledFonts.ts`, `offscreenRender.tsx`, and `scripts/license-clarifications.json` from numbered file deliverables, specifies `<MindmapCanvas key={activeBoardId} />`, and asks `vite.config.ts` to configure `?inline` font bundling.
    *   Code: `src/client/styles/plait.css`, `src/client/editor/mindmapGuardPlugin.ts`, `src/client/export/bundledFonts.ts`, `src/client/export/offscreenRender.tsx`, and `scripts/license-clarifications.json` exist as standalone modules; `src/client/App.tsx:344` keys `<MindmapCanvas key={`${session.activeBoard.id}:${reloadEpoch}`} />` (`src/client/editor/MindmapCanvas.tsx:327`); `src/client/components/NodeFormatPopover.tsx:2,64` adds Plait `ATTACHED_ELEMENT_CLASS_NAME` (`data-testid="node-format-popover"`) to prevent `globalPointerUp` deselection; `vite.config.ts:5-13` only configures `assetsInlineLimit: 0`.
    *   Priority: Developers adding v2 whiteboard plugins, SVG asset re-inlining, or shape popovers would look in the wrong files or accidentally reintroduce Plait selection loss without those modules documented.
    *   Proposed action: Design correction

*   **[Low] Missing implementation**: Hard `<= 2 writes/sec/tab` write throttle, `importBackup` rollback test, and explicit `System` theme E2E click test are absent
    *   Design: `docs/designs/local_mindmap_workspace.md:255,397,470` specifies `<= 2 writes/sec/tab` write throttling, testing `importBackup` rollback in `sqliteRepository.test.ts`, and verifying `Light/Dark/System` switching in E2E.
    *   Code: `src/client/state/useBoardSession.ts:179-207,295-303` relies only on the `750 ms` edit debounce (`flushActiveSave` / `renameBoard` have no rate limiter); `tests/integration/sqliteRepository.test.ts:105-115` verifies collision cloning/duplicates without triggering a transaction rollback failure; `tests/e2e/offlineIsolationAndExport.spec.ts:129-151` starts in `system` default and clicks `theme-btn-dark` and `theme-btn-light` without clicking `theme-btn-system`.
    *   Priority: Normal interactive edits already stay below 2 writes/sec and SQLite `BEGIN IMMEDIATE` rolls back atomically in code, so risk is limited to test breadth and rapid imperative saves.
    *   Proposed action: Code change

*   **[Low] Unexplained deviation**: Document status, gitignored root review references, and SQLite temp snapshot filename differ from implementation
    *   Design: `docs/designs/local_mindmap_workspace.md:4,41,262,386` sets `* **Status:** Proposed`, links `../../concepts_brief.md`, and specifies temp snapshot filename `./data/<uuid>.tmp.db`.
    *   Code: v1 Phases 1–5 are committed on `main` (`7243f89`), `.gitignore:10-17` ignores `/concepts_brief.md` and the 7 other root EGM reports, and `src/server/routes/apiRouter.ts:306` names temporary backup snapshots `snapshot-${crypto.randomUUID()}.tmp.db`.
    *   Priority: Documentation status and temporary snapshot naming do not affect runtime behavior or v1 compatibility.
    *   Proposed action: Design correction
