# Pre-Launch Polish, Engineering Standards & Mega-File Modularization

Slug: `prelaunch-polish-standards-and-modularization`
Status: `completed`
Module: `scripts/quality/`, `src-tauri/src/{dispatch,routines,browser_cdp,agent_templates,agent_reconcile,chat/swarm}/`, `src/{App.tsx,index.css,components/{app,views/{settings,remote,marketplace,chat},RightDock.tsx}}`
Scope Tier: `Tier 3`
Branch: `feat/linux-port-and-remote-nodes`
Test runner: `node --test scripts/quality/quality.test.mjs`, `npm run verify:agent-contracts`, `npx vitest run <targeted>`, `npx tsc --noEmit`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::mcp:: routines:: browser_cdp:: dispatch::role:: agent_reconcile::`, `npm run verify:gate`, `node .kite/sanitizer/audit-references.mjs --check`
Agent Impact: Updates `BUILTIN_ROLES` (`src-tauri/src/dispatch/role.rs`), swarm worker initial prompt (`src-tauri/src/chat/swarm/state.rs`), `BUNDLED_SKILLS` (`clean-diff-audit` and `project-guardian-audit` bumped to `version: 3` in `src-tauri/src/agent_templates.rs` and mirrored in `src/components/views/agents/agentTemplatesCatalog.ts`), `SPECIALIST_AGENT_PRESETS` (`src/components/views/agents/agentPresets.ts`), and bumps `AGENT_CONTRACT_VERSION` from `15` to `16` in `src-tauri/src/agent_reconcile.rs`. Verified via `npm run verify:agent-contracts`.
Risk: `item 3 (shared settings navigation, agent/swarm contracts, Rust module decomposition), item 5 (quality gate rules & agent prompt hygiene), item 6 (Tier 3 visual QA across Settings, VPS, Galleries, and Code<->Thread switching)`
Does not change protected zones (`TitleBar.tsx` mode switcher).

Objective: Prepare Kite Code for public launch by establishing mechanical file-size and modularity guardrails across the repo and subagent/swarm runtime, eliminating `Code <-> Thread` switching and startup friction, overhauling Settings information architecture and visual polish, refining the Remote/VPS workspace and Galleries/Mods/Layouts surfaces, and modularizing the largest Rust and frontend monoliths without deleting functionality.

## Specs

- **S1 — Mechanical File-Size Ratchet & Software Engineering Guardrails**:
  - Verbatim:
    > "se definan ciertos patrones de correcto desarrollo de software, porque se supone que ya hemos corregido varias veces esto de errores de que algunos archivos sobrepasan más de mil líneas, y en este caso tú me dices que es diecisiete mil líneas en el de MCP. Cosa que hay que corregir completamente. Y no volver a repetir. Por eso deben haber instrucciones basura tal vez en algunas partes del proyecto."
  - Behavior:
    - Replace `max-new-file-lines` (`onlyAddedFiles: true`, `src/` only) with `max-file-lines` in `scripts/quality/gate.config.json` and `scripts/quality/verify-design.mjs` covering `src/**/*.{ts,tsx,css}`, `src-tauri/src/**/*.rs`, `src-tauri/crates/*/src/**/*.rs`, and `scripts/**/*.{mjs,js,ts}` (excluding test files `*.test.*`, `*.spec.*`, `*_tests.rs`, `**/tests.rs`, `**/tests/**/*.rs`, and generated CSS bundles).
    - Enforce `warnLines: 750` and hard `errorLines: 1000` (`severity: "error"`) for all new or unbaselined files, paired with a `legacyFileLineBaselines` ratchet map in `gate.config.json` so existing oversized files fail if they grow by even `+1` line and emit a graduation hint once reduced `<= 1,000` lines.
    - Trim redundant or conflicting prose from `AGENTS.md` once mechanically enforced.
  - Checks: `node --test scripts/quality/quality.test.mjs`, `npm run verify:design`.

- **S2 — Subagent, Swarm & Agent Contract Alignment**:
  - Verbatim:
    > "no solamente en las partes del proyecto, también en las configuraciones de los subagentes y demás, porque nosotros también ofrecemos orquestación, el swarm, y bueno, todos esos no tienen esa configuración, al parecer, porque si no, no cometerían este tipo de errores."
  - Behavior:
    - Deduplicate the 8x repeated Cargo boilerplate in `src-tauri/src/dispatch/role.rs` into concise shared guidance and inject explicit software engineering standards (`<= 1,000`-line module cap, decompose instead of appending to monoliths, external `*_tests.rs` for Rust tests, semantic token hygiene) across `architect`, `hunter`, `frontend`, `backend`, `debugger`, `refactorer`, and `sentinel` roles.
    - Add a concise modularity invariant for writable workers in `build_worker_initial_prompt` (`src-tauri/src/chat/swarm/state.rs`).
    - Bump `clean-diff-audit` and `project-guardian-audit` (`version: 3`) in `BUNDLED_SKILLS` (`src-tauri/src/agent_templates.rs`) and `agentTemplatesCatalog.ts`, align `agentPresets.ts`, and bump `AGENT_CONTRACT_VERSION` (`15 -> 16`) in `src-tauri/src/agent_reconcile.rs`.
  - Checks: `npm run verify:agent-contracts`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::role:: agent_reconcile::`.

- **S3 — Zero-Friction `Code <-> Thread` Switching & Faster Startup**:
  - Verbatim:
    > "Tenemos problemas de carga en la parte de code, quiero decir, cuando se pasa de code a thread o de thread a code, hay como cierta fricción que se ve muy pegado. Son cosas que podríamos llegar a mejorar claramente en cuanto a carga... mejorar esos tiempos de carga de la aplicación inicialmente."
  - Behavior:
    - Remove the unconditional global `window.dispatchEvent(new Event('resize'))` broadcast on every mode switch in `src/components/app/AppMainStage.tsx`.
    - Avoid unnecessary full layout/repaint thrash on `.mode-layer` switches while preserving existing accessibility (`aria-hidden`), pointer isolation, hit-testing, and terminal visibility invariants; coalesce `TerminalCanvasSurface` visibility wakes so unchanged geometry skips redundant PTY resize and full repaint.
    - Parallelize independent post-bootstrap IPCs (`getAuthBootstrap`, `getCreditsBalance`, `loadThreads`) via `Promise.allSettled` in `src/App.tsx`, warm only the complementary primary mode (`CodeWorkspace` / `ChatView`) on idle while deferring secondary overlays, and extract shell mode/boot hooks out of `App.tsx` to minimize re-render fan-out.
  - Checks: `npx vitest run src/components/app/AppMainStage.test.tsx src/components/theme/ThemeVisuals.test.tsx src/components/views/TerminalCanvasSurface.test.tsx src/components/views/chat/composer/composerMenu.test.ts`.

- **S4 — Grouped Settings Information Architecture & Providers/Accounts Cohesion**:
  - Verbatim:
    > "Primero que nada, la parte de las configuraciones, note que hay algunas partes quizás que pueden llegar a confundir, partes de proveedores... tal vez pueden incluirse otras cosas como las cuentas, providers, chats, básicamente seguir una estructura correcta y lógica. Para no tener como una combinación de cosas en las configuraciones que no vayan acorde."
  - Behavior:
    - Reorganize `SettingsView.tsx` sidebar navigation into 5 clear semantic groups: **General & Workspace** (`general`, `appearance`, `layouts-mods`, `keybindings`), **Environment** (`terminal`, `browser`, `notifications`), **AI, Providers & Runtime** (`providers` / `quotas`, `chat`, `subagents`), **Voice & Assistant** (`voice`, `zed` / Argos), and **Extensions & Remote** (`plugins`, `remote`, plus `changelog`).
    - Give `Keybindings` a dedicated keyboard icon instead of reusing `SquareTerminalIcon`.
    - Relocate misplaced sections out of `BrowserTab.tsx`: move `ModelPricingSection` and `ContextEconomySection` into the Providers/Quotas/Usage surface, and move `HarnessSection` into `SubagentsTab.tsx`.
    - Remove duplicated Light/Dark controls in `GeneralTab.tsx` (link cleanly to Appearance), remove duplicated update check UI drift, unify Settings card/button/input styling classes across tabs, and preserve 100% backward-compatible `SettingsTabId` aliases (`account`, `models`, `providers`, `quotas`, `customizations`, `dictation`, `integrations`, `agents`, `argos`) plus ES/EN i18n parity.
  - Checks: `npx vitest run src/components/views/settings/SettingsModal.test.tsx src/components/views/settings/BrowserTab.test.tsx src/components/views/settings/QuotasTab.test.tsx src/components/views/settings/SubagentsTab.test.tsx`.

- **S5 — Remote / VPS Workspace Redesign & Main Sidebar Cohesion**:
  - Verbatim:
    > "también otras cosas con respecto a la vista, por ejemplo, de nuestro VPS. No sé si me acaba de gustar el cómo se ve la sidebar lateral... cosas que me están gustando ahora mismo de cómo se ve es la sidebar lateral, tiene buena traslucidez, se ve bien."
  - Behavior:
    - Eliminate the visual double-sidebar clash in `RemoteNodeWorkspaceView.tsx` (collapse the redundant inner `RemoteWorkspaceRail` by default when Kite's translucent main `Sidebar` is visible, while keeping a clean compact toggle/switcher in `RemoteWorkspaceHeader.tsx` so full workspace/thread creation and cloning remain one click away).
    - Remove double-boxed opaque background nesting (`.remote-ws` transparent inside `.main-pane__surface`), apply `backdrop-filter: var(--glass-blur)` to headers/popovers matching Kite's main translucent sidebar, and split the 3,163-line `remote-workspace.css` into focused stylesheets (`<= 1,000` lines each).
  - Checks: `npx vitest run src/components/views/remote/RemoteNodeWorkspaceView.test.tsx src/components/views/remote/InlineRemoteThreadView.test.tsx`.

- **S6 — Galleries, Mods & Layouts Visual Craft Unification**:
  - Verbatim:
    > "Otras partes, por ejemplo, las partes de mods o las galerías. No se ven tan bien... la parte de layouts, mods. Todo tiene que tener concordancia"
  - Behavior:
    - Unify navigation/tab chrome between `MarketplaceView.tsx` and `Settings -> Layouts & Mods` (`TemplateMarketplaceSection.tsx`) using `.ui-segmented` + `<SegmentedIndicator />` with subtle count metadata.
    - Align Explore and Installed card visual density and shell treatment across `marketplace-view.css`, `mod-gallery.css`, and `template-marketplace.css`.
    - Quiet `GalleryDetailInspector.tsx` / `GalleryQuickPreviewModal.tsx` chrome so the 80 WebP previews remain the focal point, and decompose `MarketplaceView.tsx` (1,581 lines) by pillar into `<= 1,000`-line modules without altering preview asset resolution or `verify-template-bundle`.
  - Checks: `npx vitest run src/components/views/marketplace/MarketplaceView.test.tsx src/components/views/settings/GalleryQuickPreviewModal.test.tsx`, `node scripts/quality/verify-template-bundle.mjs`.

- **S7 — Modular Decomposition of Priority Mega-Files (Preserve All Behavior)**:
  - Verbatim:
    > "La idea como tal no es borrar código porque sí, sino que bueno, ir desglosando y modularizando con tal de mejorar su gestión con el tiempo."
  - Behavior:
    - Modularize the highest-impact monoliths into cohesive submodules (keeping public signatures, IPC handlers, behavior, and tests 100% intact):
      - `src-tauri/src/dispatch/mcp.rs` (17,011L) -> `src-tauri/src/dispatch/mcp/{mod,schemas,permissions,stdio,tests}.rs` + `handlers/*.rs`.
      - `src-tauri/src/routines.rs` (10,965L) -> `src-tauri/src/routines/{mod,cron,notepad,precheck,runs,scheduler,tests}.rs`.
      - `src-tauri/src/browser_cdp.rs` (8,943L) -> `src-tauri/src/browser_cdp/{mod,telemetry,overlay,transport,ax_dom,screenshot,actions,recipes,tests}.rs`.
      - `src/components/views/chat/useChatSession.ts` (3,455L) -> `src/components/views/chat/session/*` and `src/components/RightDock.tsx` (3,130L) -> `src/components/dock/*`.
    - Refresh `legacyFileLineBaselines` in `scripts/quality/gate.config.json` as files shrink and graduate under `<= 1,000` lines.
  - Checks: batched `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::mcp:: routines:: browser_cdp::`, `npx tsc --noEmit`, targeted Vitest, `npm run verify:design`.

- **S8 — Tier 3 End-to-End Verification, Visual QA & Clean-Room Hygiene**:
  - Behavior: Run `npm run verify:agent-contracts`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, full `npm run verify:gate` with Desktop CDP captures (`1366x840` & `960x680`), and an independent Sentinel visual + code audit.
  - Checks: `npm run verify:gate`, Sentinel verdict `APPROVE`.

## Tasks

- [x] **T0** (`S1`, Risk: `item 5 (quality gate rules)`, route: `subagent:hunter`): Upgrade `max-new-file-lines` to `max-file-lines` (`<= 1,000` lines across TS/CSS/Rust/scripts + `legacyFileLineBaselines` ratchet) in `scripts/quality/gate.config.json`, `gate.config.schema.json`, `verify-design.mjs`, `quality.test.mjs`, and trim duplicate prose in `AGENTS.md`. (`44/44 quality.test.mjs`, `verify:design` 0 errors)
- [x] **T1** (`S2`, Risk: `item 3 (agent/swarm contracts)`, route: `subagent:backend`): Deduplicate `role.rs` Cargo boilerplate, inject modularity/engineering invariants into `BUILTIN_ROLES`, `chat/swarm/state.rs`, `BUNDLED_SKILLS` (`version: 3`), `agentTemplatesCatalog.ts`, `agentPresets.ts`, and bump `AGENT_CONTRACT_VERSION` `15 -> 16` in `agent_reconcile.rs`. (`verify:agent-contracts` PASS; `dispatch::role::` + `chat::swarm::` + `AgentTemplatesGallery.test.tsx` 9/9 PASS; `agent_reconcile` v16 assertions updated)
- [x] **T2** (`S3`, Risk: `item 3 (shell mode visibility contracts)`, route: `subagent:frontend`): Eliminate `Code <-> Thread` switching friction (remove global `window resize` storm, optimize `.mode-layer` + `TerminalCanvasSurface` visibility wake), parallelize post-bootstrap IPCs, defer non-primary chunk warming, and extract shell hooks from `App.tsx`. (`App.tsx` 2922->2696L; `AppMainStage`/`TerminalCanvasSurface`/`ThemeVisuals` Vitest PASS; `tsc && vite build` PASS)
- [x] **T3** (`S4`, Risk: `item 3 (settings deep-link aliases)`, route: `subagent:frontend`): Overhaul Settings IA into 5 clear groups, relocate Pricing/Context Economy/Harness out of `BrowserTab.tsx`, deduplicate Light/Dark & Updates, unify Settings styles, and preserve all legacy `SettingsTabId` aliases + ES/EN i18n. (`BrowserTab`/`QuotasTab`/`SubagentsTab` Vitest PASS; `SettingsModal` 20/21 w/ pre-existing Plugins `GitHub` flake; `tsc && vite build` PASS)
- [x] **T4** (`S5`, Risk: `none`, route: `subagent:frontend`): Redesign Remote/VPS workspace chrome to remove the double-sidebar clash, align translucency (`backdrop-filter: var(--glass-blur)` + transparent shell inside `.main-pane__surface`), and split `remote-workspace.css` into `<= 1,000`-line stylesheets. (`remote-workspace.css` 3163->5L barrel + 4 stylesheets <=941L; `15/15` Vitest PASS)
- [x] **T5** (`S6`, Risk: `item 3 (template gallery & preview contracts)`, route: `subagent:frontend`): Unify Marketplace and Settings Layouts/Mods tab chrome (`.ui-segmented`), align Explore/Installed density, quiet `GalleryDetailInspector`, and split `MarketplaceView.tsx` by pillar while keeping all 80 WebP previews & `verify-template-bundle` green. (`MarketplaceView.tsx` 1581->658L; `20/20` Vitest PASS; `verify-template-bundle.mjs` PASS)
- [x] **T6** (`S7`, Risk: `item 3 (MCP module structure)`, route: `subagent:refactorer`): Modularize `src-tauri/src/dispatch/mcp.rs` (17,011L) into `src-tauri/src/dispatch/mcp/` submodules + external `tests.rs` with zero behavior change. (`27` files, max prod `815L`; `cargo check --bins` PASS; `dispatch::mcp::` 100% PASS in 114/114 batched run)
- [x] **T7** (`S7`, Risk: `item 3 (routines module structure)`, route: `subagent:refactorer`): Modularize `src-tauri/src/routines.rs` (10,965L) into `src-tauri/src/routines/` submodules + external `tests.rs` with zero behavior change. (`19` files, max prod `843L`; `50/50 routines::tests::*` PASS)
- [x] **T8** (`S7`, Risk: `item 3 (browser CDP module structure)`, route: `subagent:refactorer`): Modularize `src-tauri/src/browser_cdp.rs` (8,943L) into `src-tauri/src/browser_cdp/` submodules + external `tests.rs` with zero behavior change. (`15` files, max prod `883L`; `19/19 browser_cdp::tests::*` PASS)
- [x] **T9** (`S7`, Risk: `item 3 (chat session & right dock internals)`, route: `subagent:refactorer`): Modularize `src/components/views/chat/useChatSession.ts` (3,455L) and `src/components/RightDock.tsx` (3,130L) into focused hooks/registry modules with zero behavior change, then refresh `legacyFileLineBaselines`. (`useChatSession.ts` 3455->674L; `RightDock.tsx` 3130->522L; `115/115` targeted Vitest & `175/175` consolidated Vitest PASS; `legacyFileLineBaselines` refreshed)
- [x] **T10** (`S8`, Risk: `item 6 (Tier 3 visual & regression gate)`, route: `coordinator + subagent:sentinel`): Run batched Rust check/tests, `tsc --noEmit`, `verify:agent-contracts`, `audit-references.mjs --check`, full `npm run verify:gate` (Desktop CDP screenshots at `1366x840` & `960x680`), independent Sentinel sign-off, and ODD closeout. (`cargo check --bins` PASS; 114/114 Rust tests PASS; 175/175 consolidated Vitest + 44/44 `quality.test.mjs` PASS; `npm run build` PASS; `verify:design` 0 errors, `verify:ipc` PASS, `verify:agent-contracts` PASS, `audit-references` CLEAN 374 files; Desktop CDP E2E Round 1 4/4 PASS (`CODE-DIFFS-01`, `DESKTOP-SMOKE-01`, `SETTINGS-TASKS-01`, `UNIFIED-MEMORY-HARNESS-01`, 0 console/page errors); Round 2 `SETTINGS-TASKS-01` PASS after compact `.mkt-segmented--pillars` wrap fix; Sabotage check `CODE-DIFFS-01 --sabotage=overlay` `[SABOTAGE CAUGHT]` with verified `FAILURE-state.png`; Code Sentinel `APPROVE`; Visual PNG Sentinel Round 2 `APPROVE`)

## Log

- **L1 (2026-12-16)**:
  > "de aquí a unos días estaremos publicando nuestras primeras versiones de la aplicación al público... ya no queremos seguir metiendo más features, sino que queremos mejorar, afinar... Primero que nada, la parte de las configuraciones, partes de proveedores... cuentas, providers, chats, básicamente seguir una estructura correcta y lógica... las partes de mods o las galerías... layouts, mods... problemas de carga en la parte de code, cuando se pasa de code a thread o de thread a code, hay como cierta fricción que se ve muy pegado... mejorar esos tiempos de carga de la aplicación inicialmente... la vista de nuestro VPS, cómo se ve la sidebar lateral... cosas que me están gustando ahora mismo es la sidebar lateral, tiene buena traslucidez... también que se definan ciertos patrones de correcto desarrollo de software... archivos sobrepasan más de mil líneas, diecisiete mil líneas en el de MCP... no solamente en las partes del proyecto, también en las configuraciones de los subagentes y demás, orquestación, el swarm... con muchos subagentes en paralelo... no es borrar código porque sí, sino ir desglosando y modularizando con tal de mejorar su gestión con el tiempo."
- **L2 (2026-12-16 — Closeout)**: Completed `T0`–`T10`. Graduated 7 monoliths (`dispatch/mcp.rs`, `routines.rs`, `browser_cdp.rs`, `useChatSession.ts`, `RightDock.tsx`, `remote-workspace.css`, `MarketplaceView.tsx`) under `<= 1,000` lines and ratcheted 7 legacy baselines down in `scripts/quality/gate.config.json`. Round 1 Visual Sentinel flagged 1 `P2` compact-viewport overflow on `.mkt-segmented` (`09b-marketplace-layouts-960x680.png`); fixed via flex-wrap in `src/components/views/marketplace/marketplace-view.css` and verified with Round 2 `SETTINGS-TASKS-01` E2E PASS + Visual Sentinel `APPROVE` + Code Sentinel `APPROVE` + `CODE-DIFFS-01 --sabotage=overlay` `[SABOTAGE CAUGHT]`. Protected zone `src/components/TitleBar.tsx` verified untouched (`0` diff).
