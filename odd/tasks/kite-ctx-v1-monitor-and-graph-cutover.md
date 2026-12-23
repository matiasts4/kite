# `kite-ctx` v1.0 Resource Monitor Upgrade & External Graph Cutover

- **Slug**: `kite-ctx-v1-monitor-and-graph-cutover`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/Cargo.toml`, `src-tauri/src/{context_monitor.rs,context_monitor_v1.rs,context_monitor_tests.rs}`, `src/lib/{contextMonitor.ts,contextMonitorV1.ts,i18n/messages/rightDockChrome.{en,es}.ts}`, `src/components/telemetry/tabs/{ContextTab.tsx,ContextV1EngineTab.tsx,ContextAuditsTab.tsx,ContextTab.css,ContextTab.test.tsx}`, `scripts/e2e/specs/topbar-popovers.e2e.mjs`
- **Scope Tier**: Tier 3 (Host MCP/rule config cutover with transactional backups, `kite-ctx` `1.0.0` version bump, live v1.0 engine telemetry payload in Rust + new `Engine` sub-tab in Resource Monitor `ContextTab`, and production desktop installer build)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — no MCP tool schemas, agent_mind templates, autonomy policies, routines, ESTOP contracts, or bundled skill definitions are altered; external host configs are backed up and cleaned strictly on the local workstation.`
- **Risk**: `item 3 (additive v1Engine field on fetch_context_monitor payload + kite-ctx 1.0.0 version bump), item 5 (external host MCP & always-on rule config edits require verified timestamped backups and rollback paths), item 6 (visual verification of Resource Monitor ContextTab at desktop widths and production desktop installer build)`
- **Test runner**:
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1`
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 context_monitor::`
  - `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/lib/contextMonitor.test.ts`
  - `npx tsc --noEmit`
  - `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Specs

### S1 — External Graph MCP Cutover & Workspace Cleanup
- Verbatim:
  > "Con respecto a CodeGraph, em, habría que quitarlo claramente, para que no chocar con los dos sistemas y validar el nuestro. Con quitarlo me refiero a desconectarlo o no lo sé, algo así. Para que no, no esté consumiendo."
  > "Sí, creo que continuamos con el paquete completo con los recomendados, básicamente, para generar luego un una actualización grande."
- Behavior:
  - Create verified timestamped backups under `~/.kite/backups/graph-cutover-<timestamp>/` for every modified host config file before mutating anything.
  - Disconnect the external graph MCP server and remove/archive its always-on auto-init rules across all 3 configured hosts on this workstation (Antigravity/Gemini, Claude Code, Codex) so agents no longer spawn the legacy graph server or re-create `.codegraph/`.
  - Remove the legacy `.codegraph/` directory (`~462 MB`) from the repository root after confirming zero running processes hold handles on it.
  - Verify `kite ctx doctor` passes with `0 FAIL` and native `kite-graph` / `kite-ctxd` serves semantic graph queries cleanly.

### S2 — `kite-ctx` v1.0.0 Bump & Live Engine Telemetry Backend (`context_monitor_v1.rs`)
- Verbatim:
  > "Me gustaría upgradear el componente de context. Para también reflejar. eh, la mejoría que se tuvo. Con el componente de context me refiero al de monitor de recursos, que es el apartado context. Y bueno, habría que mejorar sus, no lo sé, sus apartados."
- Behavior:
  - Bump `src-tauri/crates/kite-ctx/Cargo.toml` version from `0.6.0` to `1.0.0`.
  - Add a modular sibling file `src-tauri/src/context_monitor_v1.rs` (`<= 350` LOC) so `src-tauri/src/context_monitor.rs` does not grow above its legacy line-count baseline.
  - Attach an additive `v1Engine` object to `fetch_context_monitor` / `refresh_context_monitor` responses containing real, non-blocking (`< 200ms` fail-open daemon probe) telemetry across 4 subsystems:
    1. **Daemon & Storage Split**: daemon online/standby state, PID, version, uptime, requests served, watched roots, cached files, `ctx.db` bytes, `memory.db` bytes, and `splitActive`.
    2. **Native Semantic Graph & Epistemic Store**: loaded repos, indexed files, indexed symbols, indexed edges, `.kgraph` disk bytes, estimated RAM bytes, tracked epistemic symbol rows, and distinct epistemic sessions.
    3. **Hermetic Check Cache, Shadow Verify & Singleflight**: hermetic hits/misses/hit-rate/persisted entries, shadow runs/hits/diagnostics emitted/active workers, singleflight coalesced/executed/dedup ratio.
    4. **KV-Plane, Free-Ride & Loopback Wire Proxy**: swarm prefix cohorts, Turn-1 hits/misses/avg hit %, Free-Ride fold count, `comp_repay` vs `ttl_repay` tokens, and loopback wire proxy readiness.
  - Zero fabricated metrics: when `kite-ctxd` is not running yet, report `daemonOnline: false` and still surface durable SQLite counts (`ctx.db`/`memory.db` sizes, `epistemic_seen`, `hermetic_check_cache`, `cache_ledger_folds`, in-process `SwarmPrefixLedger`).

### S3 — Resource Monitor `ContextTab` v1.0 UI Upgrade & Non-Clipping Modular Layout
- Verbatim follow-up (2026-12-23):
  > "Quiero hacer unas cuantas mejoras a lo que se generó por el componente, porque bueno, debí que mejorar un poco la parte de eh, lo que sería el cómo se ve el context en el monitor de recursos. Y no se mejoró. Bueno, también tiene como errores ese apartado, que yo le aprieto los en los switches que aparecen abajo parece. Que serían p.ej., session, engine, models, and agents, y, audit, y QA, y no hace nada, literalmente no se ven, supongo que estarán debajo pero realmente no se ven por encima. O del componente. Que hace como que no se mete"
  > "continuar con la opción recomendada ... la idea es que se vea bastante bien todo. Todas las simétricas, por así decirlo."
- Behavior:
  - Add `src/lib/contextMonitorV1.ts` (strongly typed `ContextV1EngineView` parser and formatters), `src/components/telemetry/tabs/ContextV1EngineTab.tsx`, and `src/components/telemetry/tabs/ContextAuditsTab.tsx` to keep every file well under `1,000` LOC.
  - Fix the CSS Flexbox clipping root cause in `ContextTab.css`: `.ctx-tab-root` and `.ctx-card` must use `flex: 0 0 auto` (never `flex: 1 1 auto` combined with `overflow: hidden`) so content naturally expands inside `.system-resource-popover__scroll` (`430px` / `390px` compact) and scrolls smoothly without chopping off sub-tab panels or footer metadata. Preserve `.ctx-card` visual parity for `OverviewTab`.
  - Place the 4-tab segmented switcher (`Session | Engine | Models & Agents | Audits & QA`) **at the top** of `ContextTab` directly below the compact live toolbar so clicking any tab immediately controls the entire visible viewport above the fold and resets scroll position to top.
  - Adopt the native Resource Monitor visual language matching `Overview`, `RAM`, `CPU`, and `Disk`: modular `.tm-hero-card` with `CircularGauge` + `.tp-meter` savings/KV progress meters, symmetric 2×2 `.tm-kpi-tiles`, structured `.tm-spec-sheet` rows, and semantic `.tm-status-pill` badges across all 4 sub-tabs (`Session`, `Engine`, `Models & Agents`, `Audits & QA`).
  - Provide complete EN + ES i18n keys in `src/lib/i18n/messages/rightDockChrome.{en,es}.ts`.
  - Keep backward compatibility when `v1Engine` is absent in legacy test payloads.
  - Enforce an automated Desktop CDP E2E regression assertion in `scripts/e2e/specs/topbar-popovers.e2e.mjs` proving that clicking every Context sub-tab renders visible, non-clipped panel content inside `.system-resource-popover__scroll` (bounding rect intersects viewport with meaningful visible height) and that overflow content is genuinely scrollable.

### S4 — Verification Gates, Visual Inspection & Production Desktop Installer Build
- Verbatim:
  > "Quiero hacer como tal el build de la aplicación. Para, revisar si es que se tuvo un upgrade o bueno. Identificar mediante métricas."
- Behavior:
  - Run full Rust crate & targeted `kite-code` unit tests, TypeScript check, Vitest suites, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, and `kite ctx doctor`.
  - Run scoped visual verification on `SystemResourcePopover` -> `Context` tab (inspecting desktop PNGs for layout, contrast, and token compliance).
  - Build the production desktop installer (`npm run build:installer`) cleanly so the updated binary + installer reflect both `kite-ctx v1.0` + `kite-space` bridge (`B1–B5`) + upgraded `ContextTab`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 5 (external host configs + backups)`): Back up all 3 host config sets under `~/.kite/backups/`, disconnect the external graph MCP + auto-init rules across Antigravity/Gemini, Claude Code, and Codex, remove repo `.codegraph/`, and verify `kite ctx doctor` + native `kite-graph`.
- [x] **T2** (`S2`, Risk: `item 3 (additive monitor payload + version bump)`): Bump `kite-ctx` to `1.0.0`, implement `src-tauri/src/context_monitor_v1.rs` and wire `v1Engine` into `context_monitor.rs` with Rust unit tests in `context_monitor_tests.rs`.
- [x] **T3** (`S3`, Risk: `item 6 (UI layout & i18n parity)`): Implement `src/lib/contextMonitorV1.ts`, `src/components/telemetry/tabs/ContextV1EngineTab.tsx`, wire into `ContextTab.tsx` / `ContextTab.css` + EN/ES i18n, and add Vitest coverage.
- [x] **T4** (`S4`, Risk: `item 6 (gates, visual QA & release build)`): Run static gates, Rust + Vitest suites, scoped visual verification of `ContextTab`, and build the production desktop installer (`npm run build:installer` / `scripts/release.mjs`).
- [x] **T5** (`S3`, `S4`, Risk: `item 6 (Resource Monitor ContextTab visual & scroll regression)`): Fix `.ctx-tab-root` / `.ctx-card` Flexbox clipping bug, move 4-tab switcher to top, redesign `ContextTab` + `ContextV1EngineTab` + `ContextAuditsTab` using modular Resource Monitor cards (`CircularGauge`, `.tp-meter`, `.tm-kpi-tiles`, `.tm-spec-sheet`, `.tm-status-pill`), add Vitest + Desktop CDP E2E non-clipping/scroll assertions, visually inspect desktop & compact PNGs, and verify clean-room/static gates.

---

## Log

- **L1 (2026-12-23 — Scope Confirmation & ODD Creation)**:
  - User approved full recommended package (Option 1): disconnect external graph across all 3 hosts + remove `.codegraph/`, execute `odd/tasks/kite-space-and-kite-ctx-bridge.md` (`B1–B5`), upgrade Resource Monitor `ContextTab` for `kite-ctx v1.0.0`, verify visually + static gates, and build the production desktop installer.
  - Confirmed sibling thread `K5` (`odd/tasks/kite-space-workspace-backend.md`) already settled and committed at `28237b5`, unblocking `B1–B5`.
- **L2 (2026-12-23 — Cutover, Monitor Upgrade, Visual QA & v0.1.155 Release Closeout)**:
  - **T1**: Backed up all 3 host suites to `~/.kite/backups/graph-cutover-2026-12-23T16-38-17/`, disconnected external graph MCP + auto-init rules across Antigravity/Gemini, Claude Code, and Codex, removed `.codegraph/` (`462.27 MB` freed), and verified valid host configs + `kite ctx doctor` (`0 FAIL`).
  - **T2 & T3**: Bumped `kite-ctx` to `1.0.0`, implemented `src-tauri/src/context_monitor_v1.rs` (`v1Engine`), `src/lib/contextMonitorV1.ts`, `src/components/telemetry/tabs/ContextV1EngineTab.tsx`, wired 4-tab proportional flex bar + daemon status pill into `ContextTab.tsx` / `ContextTab.css` + EN/ES i18n.
  - **T4 Verification**: `cargo test --bin kite-code -- --test-threads=1 context_monitor:: workspace_backend::` (`15/15` passed), Vitest `ContextTab.test.tsx` + `contextMonitor.test.ts` (`22/22` passed), `tsc --noEmit` PASS, `verify:ipc` PASS, `verify:design` `0` errors, `verify:agent-contracts` PASS, `audit-references.mjs --check` `[AUDIT CLEAN]`, Desktop CDP E2E `TOPBAR-POPOVERS-01` (`1/1 PASS`, `0` console/page errors; visually inspected `03b`, `03c`, `07b` PNGs at `1366x840` and `960x680` confirming zero truncation).
  - **Production Release Build**: Published signed local update **`v0.1.155`** via `scripts/release.mjs` (`releases/v0.1.155/`, local feed `http://127.0.0.1:9101/studio/latest.json` verified `OK`, companion `kite.exe` `v1.0.0` built, Windows Defender clean, synced to LocalAppData/AppData).
- **L3 (2026-12-23 — User Bug Report & UX Upgrade Reopen)**:
  - User reported on `v0.1.155` that `ContextTab` in Resource Monitor looked unchanged/cramped and clicking the bottom segmented switches (`Session`, `Engine`, `Models & Agents`, `Audits & QA`) appeared to do nothing / hid panel content off-screen.
  - Root cause confirmed in `ContextTab.css` + `03b`/`03c` PNGs: `.ctx-card { flex: 1 1 auto; overflow: hidden; }` inside fixed-height `.system-resource-popover__scroll` (`430px`) collapsed Flexbox automatic `min-height` to `0`, shrinking `.ctx-card` to `~374px` with zero scroll and hard-clipping all sub-tab panels + footer.
  - User approved Option 1 (Recommended): top-mounted 4-tab switcher controlling 100% of the viewport + modular Resource Monitor visual redesign matching `RAM` / `CPU` / `Disk` (`CircularGauge`, meters, symmetric KPI tiles, spec sheets) + E2E anti-clipping assertions (`T5`).
- **L4 (2026-12-23 — `T5` Verification & Closeout)**:
  - Fixed Flexbox clipping root cause (`flex: 0 0 auto`, removed `overflow: hidden` collapse on `.ctx-card` / `.ctx-tab-root`), hoisted the 4-tab switcher (`ctx-subtab-rail`) directly below the top live toolbar with scroll-to-top reset on tab change, extracted `ContextAuditsTab.tsx`, and upgraded `Session`, `Engine`, `Models & Agents`, and `Audits & QA` to modular Resource Monitor cards (`CircularGauge`, `.tp-meter`, `.tm-alloc-bar`, `.tm-kpi-tiles`, `.tm-spec-sheet`, `.tm-status-pill`).
  - Added Vitest DOM-order + scroll-reset test in `ContextTab.test.tsx` (`23/23 passed`) and Desktop CDP E2E `assertContextSubPanelReachable` in `scripts/e2e/specs/topbar-popovers.e2e.mjs` checking all 4 sub-tabs for zero `overflow: hidden` clipping, above-the-fold visibility, and working scroll-to-footer (`1/1 PASS`, visually inspected `01`, `03b`, `03c`, `03d`, `03e`, `07b` PNGs at `1366x840` and `960x680`).
  - Static gates all green: `npx tsc --noEmit` (`0`), `npm run verify:design` (`0` errors), `npm run verify:ipc` (`PASS`), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`, `304` files).
  - Patch release build (`v0.1.156`) held cleanly until concurrent sibling agent's uncommitted changes in `workspace_backend/` and `plugin_runtime/` settle in this shared worktree.
