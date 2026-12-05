# Interactive Show Canvas Official Region Mod (`show` / `kite_show`)

Objective: Deliver a complete, interactive visual canvas capability for agent conversations in Kite Code: a thread-isolated Rust backend store and `kite_show` MCP + CLI tool with automatic drawing instructions, actionable schema validation, live `.mmd` blueprint watching, explicit-approval log execution, and answer-to-thread round-trip delivery, paired with an official built-in `React.lazy` Region Mod (`show`) rendering 14 crafted native visual block types in `RightDock`, a compact status/navigation projection in `sidebar`, an inline summary card in `ChatItemRow`, and full-resolution HTML export into Kite's embedded `Browser`.
Branch: `feat/agents-platform-v4`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml show_canvas`, `cargo test --manifest-path src-tauri/Cargo.toml dispatch::mcp`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --rebuild-rust`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"`).

## Specs

- **S1 — Thread-Isolated Rust Show Store, Strict Validation, Live Blueprints, & Tauri IPC (`src-tauri/src/show_canvas/`)**:
  - Verbatim:
    > "Lo que quiero saber es para que nuestras conversaciones sean un poco más interactivas y mejoren visualmente, poder agregar este tipo de. Este tipo de. Soluciones, como por ejemplo esta. Que se puede ver en pantalla."
    > "Eh, sí, me parece bien, quiero que continúes, quiero que queden bastante lindos, cada uno de los componentes que se puedan llegar a crear. Dentro de ese mod."
  - Behavior:
    1. Implement `src-tauri/src/show_canvas/` (`mod.rs`, `types.rs`, `validation.rs`, `store.rs`, `page_export.rs`, `commands.rs`) with thread-scoped persistence under `<roaming_app_dir>/show/<sanitized_thread_id>/<pane>.json` and automatic 7-day retention pruning.
    2. Validate every view spec strictly (`pane` slug `^[a-z0-9][a-z0-9-]{0,39}$`, `title`, optional `http(s)` `url`, `placement` in `right|down|zoomed|browser`, non-empty `blocks[]`, max 1 `blueprint` per view) and all 14 core block schemas (`stats` 1–8 items, `chart` `line|area|bar|donut` with `horizontal|stacked|percent|show_values|unit` & numeric Y validation, `table` <= 5000 rows, `flow` <= 60 nodes `box|round|decision`, `sequence`, `mermaid`, `blueprint` flowchart header/syntax, `diff` `repo`+`base` or `patch` <= 500k chars, `image` absolute path or `http(s)` URL, `compare` `before`/`after`, `markdown`, `choice` >= 2 options, `confirm` `summary`, `log` `command`+`every`+`lines`). Report the first broken rule with exact JSON pointer path and concrete remediation hint.
    3. Support in-place updates by reusing the same `pane` slug within a thread, plus live `.mmd` blueprint file sync (`<pane>.mmd` written/watched under `<roaming_app_dir>/show/<thread_id>/`; saving updated Mermaid flowchart text refreshes the blueprint view without another tool call).
    4. Support interactive answer round-trip (`show_submit_answer`): format human-readable responses for `choice`, `confirm`, `diff` line/review comments, and `blueprint` node change requests; mark single-shot blocks (`choice`, `confirm`) with `answered` in the persisted JSON while keeping `diff`/`blueprint` repeatable; dispatch the formatted message into the owning thread via Kite's dispatch runtime and emit `kite-show-updated`.
    5. Support explicit user-approval execution for `log` blocks (`show_run_log_command` rejects execution until explicitly approved for `(thread_id, pane, command)`, runs safely via hidden process with timeout & line cap) and self-contained full-resolution HTML export (`show_export_browser_page`) for `placement: "browser"`.
    6. Register `show_list_views`, `show_get_view`, `show_upsert_view`, `show_delete_view`, `show_submit_answer`, `show_run_log_command`, and `show_export_browser_page` in `src-tauri/src/main.rs` and emit `kite-show-updated` on mutations.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml show_canvas` and `npm run verify:ipc`.

- **S2 — Agent Delivery Channel (`kite_show` MCP Tool, CLI Fallback, Wire Bridge, & Automatic Drawing Instructions)**:
  - Verbatim:
    > "Okay, sí, me parece. ¿Podríamos integrar algo similar? En la sidebar, donde por ejemplo los agentes. Están en la conversación, puedan crear. Un, eh. No lo sé, alguna figura o algo, en ese, mod Dirías que eso sería lo aceptado"
  - Behavior:
    1. Register `kite_show` in `src-tauri/src/dispatch/mcp.rs` (`tool_definitions`, `ToolPermissions` gated by `show`/`kite-show` disabled flags, and tool handler) accepting `{ pane, title, placement?, url?, blocks[] }` and resolving the calling thread from `KITE_ADDRESS=thread:<id>` (with optional explicit `thread_id` fallback).
    2. Inject concise proactive drawing guidance into `initialize` `result.instructions` in `mcp.rs` and into `src-tauri/src/dispatch/cli/docs.rs` (`compose_manual_with`, `compose_thread_rules_markdown_with`) so every connected provider knows to render trends, KPIs, charts, tables, diagrams, living plans, diffs, and interactive choices via `kite_show` instead of raw Markdown tables or ad-hoc HTML pages.
    3. Route `kite_show` through `src-tauri/src/dispatch_wire/server.rs` (and CLI `kite show --payload <json>`) into `show_canvas::store` so live GUI updates emit `kite-show-updated` immediately into the owning thread's `RightDock`.
    4. Return clear agent receipts: whether a view was created or updated, the `.mmd` path for `blueprint` updates, and any command-approval notice for `log` blocks.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml dispatch::mcp` and `cargo test --manifest-path src-tauri/Cargo.toml dispatch_wire`.

- **S3 — Official Built-In Region Mod (`show`), Typed IPC, & Layout/Chart/Diff Engines**:
  - Verbatim:
    > "Eh, sí, me parece bien, quiero que continúes, quiero que queden bastante lindos, cada uno de los componentes que se puedan llegar a crear. Dentro de ese mod."
  - Behavior:
    1. Register `'show'` as an official built-in Mod (`OFFICIAL_SHOW_MOD`, `builtInPanelId: 'show'`, `allowedRegions: ['right-dock', 'sidebar']`, `defaultRegion: 'right-dock'`, `iconName: 'presentation'`) across Rust (`template_catalog/mod_schema.rs`, `template_catalog/schema.rs`) and TypeScript (`modTypes.ts`, `modRegistry.ts`, `panelRegistry.ts`, `builtInPanels.ts`, `templateTypes.ts`, `ModGalleryCards.tsx`, `DeclarativeModRenderer.tsx`, `DockNewTabMenu.tsx`).
    2. Keep default clean-boot sidebar untouched (`enabledById` starts empty in `modRuntime.ts`), while `Show` appears in `New tab`, `Settings -> Personalización -> Galería -> Mods -> Instalados`, and opens automatically in the active thread's `RightDock` whenever `kite_show` draws a view for that thread.
    3. Implement clean TypeScript engines under `src/lib/show/` (`types.ts`, `chartUtils.ts`, `diagramLayout.ts`, `diffParser.ts`, `showStore.ts`) and typed IPC wrapper `src/lib/ipc/showCanvas.ts` (zero silent `catch {}` blocks) covering unit scaling (`ms`/`s`/`bytes`/compact), layered DAG & sequence diagram auto-layout, Mermaid `flowchart`/`sequenceDiagram` parsing, and unified diff hunk parsing.
  - Checks: `npx vitest run src/lib/show/ src/lib/ipc/showCanvas.test.ts src/lib/mods/modRegistry.test.ts src/lib/panels/panelRegistry.test.ts`.

- **S4 — Crafted Visual Renderers for All 14 Core Blocks (`src/components/mods/show/`)**:
  - Verbatim:
    > "quiero que queden bastante lindos, cada uno de los componentes que se puedan llegar a crear. Dentro de ese mod."
  - Behavior:
    1. Adhere strictly to `AGENTS.md` §1–§2 (zero hardcoded hex in CSS, semantic 4-tier radii `4/6/8/12/14px`, 26/28/32px control heights, full dark/light parity, tabular numerals, `prefers-reduced-motion`, zero idle `requestAnimationFrame` loops, full-width `100%` flush framing inside RightDock).
    2. **Data Blocks (`ShowStatsBlock`, `ShowChartBlock`, `ShowTableBlock`)**:
       - `stats`: Responsive KPI tile grid with eyebrow label, hero tabular number, semantic good/bad delta pill, caption note, and smooth SVG gradient sparkline.
       - `chart`: Custom interactive SVG engine for `line`, `area`, `bar` (vertical, `horizontal`, `stacked`, `percent`, `show_values`), and `donut` (folding >6 slices into `Other`), with smart unit axes, crosshair hover tooltips, clickable series legend toggles, and `−`/`+`/`Reset` zoom controls.
       - `table`: Sticky sortable headers (numeric + string), pointer-draggable column resizers, live search filter + windowed rendering for up to 5,000 rows, and 1-click Copy CSV.
    3. **Diagram & Living Plan Blocks (`ShowDiagramBlock`, `ShowBlueprintBlock`)**:
       - `flow`, `sequence`, `mermaid`: Crisp SVG diagrams (`box`/`round`/`decision` nodes, curved labeled edges, actor lifelines, reply arrows, note banners) with Fit / Zoom controls and hover states.
       - `blueprint`: Header with live progress stats (`updated ... · X of Y done · now: ...`), legend (`Done`, `In progress`, `To do`), progress bar (`%`), dotted technical canvas, interactive status-styled DAG nodes, and inline node-click **Change Request Composer** sending structured feedback back to the thread.
    4. **Diff, Media & Prose Blocks (`ShowDiffBlock`, `ShowMediaBlock`)**:
       - `diff`: Collapsible per-file accordion with `+/-` counters, Unified | Split mode switch, line-click inline comment composer, and single/batch review submit back to the thread.
       - `image`: Crisp framed media card (local asset or URL, animated GIF support, caption, lightbox zoom).
       - `compare`: Interactive pointer + keyboard Before/After image split slider with labeled handles.
       - `markdown`: Clean styled typography, lists, blockquotes, and copyable code blocks.
    5. **Interactive & Live Blocks (`ShowInteractiveBlock`)**:
       - `choice`: Numbered option cards (`1..9` keyboard shortcuts + optional preview text) + expandable free-text "Otra respuesta..." composer -> dispatches answer and locks into an Answered receipt pill.
       - `confirm`: Markdown summary + semantic consequence callout + Confirm / Decline buttons -> dispatches decision and locks into an Answered receipt pill.
       - `log`: Monospace live tail card gated behind an explicit user approval banner (*Approve & run*) before running shell commands, with pause/resume, manual refresh, and copy.
  - Checks: `npx vitest run src/components/mods/show/` and `npm run verify:design --strict`.

- **S5 — Multi-Surface Shell Integration (`RightDock`, `Sidebar`, `ChatItemRow`)**:
  - Verbatim:
    > "¿Podríamos integrar algo similar? En la sidebar, donde por ejemplo los agentes. Están en la conversación, puedan crear. Un, eh. No lo sé, alguna figura o algo, en ese, mod"
  - Behavior:
    1. **`ShowPanel.tsx` in `RightDock.tsx`**: Lazy-loaded tab (`kind: 'show'`), view switcher pills for all views of the active thread (newest first, pending-question dot indicator), `j`/`k` block navigation, `zoomed` expansion mode, `Abrir en Browser` button (`placement: "browser"` / export), and automatic focus when `kite-show-updated` fires for the active thread.
    2. **`ShowSidebarWidget.tsx` in `RegionModHost.tsx` (`sidebar`)**: Compact per-thread summary projection listing active thread views and pending questions; clicking any item dispatches `kite:open-mod-tab` / opens and focuses that exact `pane` in `RightDock`.
    3. **`ShowInlineCard.tsx` in `ChatItemRow.tsx`**: Compact inline card rendered on `kite_show` tool calls in the thread transcript showing view title, pane slug, block-type chips, and a 1-click **"Abrir en Show"** button that opens and focuses that view in `RightDock`.
  - Checks: `npx vitest run src/components/RightDock.test.tsx src/components/mods/RegionModHost.test.tsx src/components/views/chat/SingleThreadPane.test.tsx`.

- **S6 — Tier 3 Verification Gate, Desktop CDP E2E, & Independent Visual Verification**:
  - Verbatim:
    > "quiero que queden bastante lindos, cada uno de los componentes que se puedan llegar a crear. Dentro de ese mod."
  - Behavior:
    1. Add Desktop CDP E2E coverage (`scripts/e2e/specs/show-canvas.e2e.mjs` or integrated into `settings-tasks.e2e.mjs`) that populates real multi-block views (`stats`, `chart`, `table`, `blueprint`, `diff`, `compare`, `choice`, `confirm`, `markdown`) via Tauri IPC `show_upsert_view`, verifies live RightDock rendering, full-width utilization, interactive choice/blueprint controls, sidebar projection, and captures `1366x840` & `960x680` screenshots.
    2. Run full Tier 3 gate (`npm run verify:gate -- --tier large --rebuild-rust --spec show-canvas --spec settings-tasks`), `node .kite/sanitizer/audit-references.mjs --check`, and an Independent Read-Only QA & Visual Verifier over the live Desktop CDP PNGs.
  - Checks: Official Tier 3 `verify:gate` `VERDICT: PASS` (`0` consoleErrors, `0` pageErrors), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifier `APPROVE`.

- **Deferred Surfaces (Explicitly Agreed)**:
  - Guided diff `walkthrough` panel (deferred to a follow-up ODD).
  - External proprietary metrics/CI connectors (`metabase`, `datadog`, external `ci` runner mapping; agents query their own MCPs and pass `rows` directly into `chart`/`table`).

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 2 (explicit approval gate for log shell commands) + item 3 (adds kite_show MCP tool, CLI command, wire op, docs instructions, Rust mod_schema/schema allowlists, and show_* Tauri commands in main.rs)`, route: `delegated (Rust Show Backend & MCP Worker)`): Implement `src-tauri/src/show_canvas/{mod,types,validation,store,page_export,commands}.rs`, add `kite_show` + drawing instructions in `dispatch/mcp.rs` and `dispatch/cli/{parse_cmd,agent_tools,docs,types}.rs`, bridge through `dispatch_wire/server.rs`, allow `'show'`/`'presentation'` in `template_catalog/{mod_schema,schema}.rs`, register commands in `main.rs`, and pass `cargo test` for `show_canvas`, `dispatch::mcp`, `dispatch_wire`, and `template_catalog`.
- [x] **T2** (`S3`, Risk: `none`, route: `delegated (Frontend Show Engines Worker)`): Implement `src/lib/show/{types,chartUtils,diagramLayout,diffParser,showStore}.ts`, typed IPC wrapper `src/lib/ipc/showCanvas.ts`, and comprehensive unit tests (`*.test.ts`).
- [x] **T3** (`S4`, Risk: `none`, route: `delegated (Show Data & Diagram Blocks UI Worker)`): Craft `src/components/mods/show/{ShowStatsBlock,ShowChartBlock,ShowTableBlock,ShowDiagramBlock,ShowBlueprintBlock}.tsx`, `show-blocks-data.css`, and Vitest component tests strictly adhering to `AGENTS.md` §1–§2 tokens.
- [x] **T4** (`S4`, `S5`, Risk: `none`, route: `delegated (Show Diff, Media, Interactive & Panel UI Worker)`): Craft `src/components/mods/show/{ShowDiffBlock,ShowMediaBlock,ShowInteractiveBlock,ShowPanel,ShowSidebarWidget,ShowInlineCard}.tsx`, `show-panel.css`, and Vitest component tests strictly adhering to `AGENTS.md` §1–§2 tokens.
- [x] **T5** (`S3`, `S5`, Risk: `item 3 (extends shared modTypes, modRegistry, panelRegistry, builtInPanels, templateTypes, ModGalleryCards, DeclarativeModRenderer, DockNewTabMenu, RegionModHost, RightDock, ChatItemRow, and App/Sidebar wiring)`, route: `inline`): Wire official `'show'` Mod + Panel across shared registries, `RegionModHost.tsx`, `RightDock.tsx` (including `kite-show-updated` live auto-open/focus + `browser` export tab), `ChatItemRow.tsx` (`ShowInlineCard`), and `App.tsx`/`Sidebar.tsx` (`activeThreadId`), and update shared unit tests.
- [x] **T6** (`S1`–`S6`, Risk: `item 2 + item 3 (full Rust + UI + IPC + live Desktop CDP E2E verification)`, route: `inline + independent visual verifier`): Add Desktop CDP E2E spec (`scripts/e2e/specs/show-canvas.e2e.mjs`), run full Tier 3 verification (`npm run verify:gate -- --tier large --spec show-canvas --spec settings-tasks`, `audit-references.mjs --check`), run Independent Read-Only QA & Visual Verifier over `1366x840` & `960x680` PNGs, and close ODD `[x]`.

## Log

- **L1 (2026-12-04)**:
  > "Me ofrece analizar ese stock. Bueno, nosotros estamos trabajando en lo que serían los mods. Pero. No sé si es que esto se consideraría un mod. Lo que quiero saber es para que nuestras conversaciones sean un poco más interactivas y mejoren visualmente, poder agregar este tipo de. Este tipo de. Soluciones, como por ejemplo esta. Que se puede ver en pantalla. ¿Puedes inspeccionarlo, clonarlo, realizarlo más a detalle?"
  > "Okay, sí, me parece. ¿Podríamos integrar algo similar? En la sidebar, donde por ejemplo los agentes. Están en la conversación, puedan crear. Un, eh. No lo sé, alguna figura o algo, en ese, mod Dirías que eso sería lo aceptado"
  > "Eh, sí, me parece bien, quiero que continúes, quiero que queden bastante lindos, cada uno de los componentes que se puedan llegar a crear. Dentro de ese mod."
  - Confirmed totality: Official built-in `show` Region Mod (`right-dock` full interactive panel + `sidebar` compact projection) + compact `ShowInlineCard` in `ChatItemRow` + core `kite_show` MCP tool, CLI fallback, drawing instructions, thread-isolated store, `.mmd` live blueprint watch, explicit-approval `log` execution, `browser` HTML export, and answer-to-thread loop covering all 14 core blocks (`stats`, `chart`, `table`, `flow`, `sequence`, `mermaid`, `blueprint`, `diff`, `image`, `compare`, `markdown`, `choice`, `confirm`, `log`). Deferred: `walkthrough` and external proprietary metrics/CI connectors.

- **L2 (2026-12-04 — Tier 3 Verification & Closeout)**:
  - Official Tier 3 Quality Gate (`test-results/quality-gate/2026-12-04T21-23-44-321Z/report.json`): **VERDICT: PASS** (`ipc` 1219ms, `design` 555ms [0 errors / 0 warnings], `sanitizer` 3015ms [clean], `quality-tests` 1212ms, `tsc` 24974ms, `vitest` 128351ms, `cargo:show_canvas` 97690ms, `e2e` 58984ms [`SHOW-CANVAS-01` + `SETTINGS-TASKS-01` 2/2 passed]).
  - Additional targeted Vitest check (`src/components/mods/show/`, `src/lib/show/`, `src/lib/ipc/showCanvas.test.ts`, `src/components/views/chat/SingleThreadPane.test.tsx`): **PASS**.
  - Independent Read-Only QA & Visual Verifier (thread `17466c24-e600-4d4d-aec9-f78fa78e9238`): **APPROVE** across all specs `S1`–`S6`, both `process-logs.txt` (`consoleErrors=0, pageErrors=0`), and all 10 live Desktop CDP screenshots in `test-results/e2e/2026-12-04T21-28-01-636Z/` (`SHOW-CANVAS-01` `01`–`05` + `SETTINGS-TASKS-01` `02i`/`02j`/`02k`), confirming zero clipping on `.show-card-frame--focused`, inline Blueprint composer visibility, Choice receipt visibility, compact `960x680` wrapping/fit, cohesive Spanish UI copy, and protected TitleBar `.mode-toggle--stadium` intact.
  - Final Risk: `Risk: item 2 (explicit user-approval gate for log shell commands) + item 3 (adds show_* Tauri IPC commands in main.rs, kite_show MCP tool/CLI/wire/docs instructions, and shared ModRegistry/PanelRegistry/RightDock/Sidebar/ChatItemRow/chatItemHelpers wiring)`.
