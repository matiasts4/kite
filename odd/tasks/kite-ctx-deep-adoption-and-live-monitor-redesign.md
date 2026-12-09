# kite-ctx Deep Adoption & Live Context Monitor Redesign

Objective: Redesign `ContextTab` into a compact, observational 3-block live monitor suited to the `432px x 430px` top-bar popover, move the editable Model Pricing form to Settings (`TelemetryTab`), upgrade `fetch_context_monitor`/`refresh_context_monitor` to async `spawn_blocking` with debounced live event updates, and close four verified `kite-ctx` runtime adoption gaps (Swarm board/wakeups, Thread tool payloads & KV prefix hits, Workspace-bound Autonomous Agents shared project memory, and Android QA shared engine reuse).
Branch: `kite/subagent-6d159a60`.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code context_monitor::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat::swarm::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat::runtime::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code android_qa::`, `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/components/views/settings/ModelPricingSection.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:gate -- --tier large --rebuild-rust --spec topbar-popovers --spec agents-routines`.
Does not change protected zones (`TitleBar.tsx` mode switcher), `browser_cdp.rs`, `browser.rs`, `BrowserView.tsx`, `views/browser/*`, `RightDock.tsx`, or `src-tauri/src/remote/*`.

## Specs

- **S1 — Compact 3-Block ContextTab Redesign & Model Pricing Relocation**:
  - Verbatim:
    > "Reemplazar la pared vertical de 11–14 secciones por un layout limpio en 3 bloques pensado para el popover (`432px x 430px`): (a) Live Hero + Engine Health 2x2 (ahorro neto/bruto, USD, cache hit %, KV prefix hits, CCR), (b) Segmented Breakdown (`Session` | `Models & Agents` | `Audits & QA`) con tope de 4 filas + botón expandir y métricas combinadas Browser + Android QA, (c) badges accionables inline (Turn-0, `>=180k` media, comandos perdidos). Sacar el formulario editable de `Model Pricing` fuera de `BrowserEconomicsSection.tsx` (moverlo a `Settings -> TelemetryTab` o `BrowserTab` o un modal explícito) para que el monitor sea limpio y observacional. Mantener paridad bilingüe ES/EN (`src/lib/i18n/messages/`)."
  - Behavior:
    - `ContextTab` renders cleanly within the `432px x 430px` popover without a tall vertical wall:
      1. Compact top bar with live freshness status (`Live · Xs ago`), Refresh, and Reset controls.
      2. **Live Hero + Engine Health 2x2** card showing net/gross savings, USD saved (and cache-weighted USD when distinct), Real Cache (`hits (rate%)`), KV Prefix Hits (`hits` + `sessions`), CCR FTS5 (`entries` + `queries`), and Tool Cache (`entries` + avg overhead).
      3. **Inline actionable badges strip** surfacing only active issues (Turn-0 wasted tokens, `>=180k` multimodal turns, missed commands) that navigate directly to `Audits & QA`.
      4. **Segmented Breakdown** (`Session` | `Models & Agents` | `Audits & QA`) capping each list to 4 rows with an inline expand/collapse toggle (`Show all (N)` / `Show less`), displaying combined Browser + Android QA economics inside `Audits & QA`.
    - `BrowserEconomicsSection.tsx` is purely observational with zero inline editable form.
    - Editable Model Pricing form moves into a dedicated `ModelPricingSection` mounted inside `Settings -> BrowserTab` (relocated from the pruned orphaned `TelemetryTab` during Wave 3A merge) using Kite visual language tokens (`AGENTS.md` §1–§2).
    - Full ES/EN localization parity in `rightDockChrome.{en,es}.ts` and `settingsRuntime.{en,es}.ts` with zero emoji glyphs.
  - Checks: `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/components/views/settings/ModelPricingSection.test.tsx src/lib/i18n/i18n.test.ts` and `topbar-popovers` CDP screenshots at `1366x840` & `960x680`.

- **S2 — Async Non-Blocking Live Context Monitor Refresh**:
  - Verbatim:
    > "Convertir `fetch_context_monitor` / `refresh_context_monitor` a async `spawn_blocking`, emitir evento `kite:context-monitor-updated` con debounce al registrar ahorros, eliminar llamadas duplicadas en `SystemResourcePopover.tsx`, y mostrar indicador compacto `\"Live · Xs ago\"` (respetando `refreshIntervalMs` solo como fallback visible)."
  - Behavior:
    - `fetch_context_monitor` and `refresh_context_monitor` in `src-tauri/src/context_monitor.rs` are `async fn` commands executing `build_context_monitor_payload` via `tauri::async_runtime::spawn_blocking`, and include `android_cost` alongside `browser_cost`.
    - `kite-ctx::ContextStore` supports a lightweight post-record hook invoked on `ledger.record`, `ledger.reset`, and `browser_cost.record_op`; `shared_context_engine()` attaches a debounced emitter for `"kite:context-monitor-updated"`.
    - `useAppGlobalEvents.ts` bridges `"kite:context-monitor-updated"` to `window`.
    - `SystemResourcePopover.tsx` owns a single shared context monitor subscription + fallback polling timer (honoring `prefs.refreshIntervalMs` only while open), eliminating duplicate `loadContextMonitor()` calls across tab switches and passing shared live state + `lastUpdatedAt` to `OverviewTab` and `ContextTab`.
    - `ContextTab` renders a compact `"Live · Xs ago"` indicator updated cleanly while mounted.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code context_monitor::`, `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/components/app/useAppGlobalEvents.test.ts`.

- **S3 — Close 4 Verified `kite-ctx` Runtime Adoption Gaps**:
  - Verbatim:
    > "Swarm: pasar salidas de `format_posts`, `wait`, `read` y wakeups de coordinador/worker por `output_budget` + `SmartCrusher` + spill `<<ccr:HASH>>` en vez del recorte crudo de `4000` chars. Threads (`src-tauri/src/chat/runtime/turn.rs`): filtrar payloads `kind: \"tool\"` no-browser por `cmd_filters`/`SmartCrusher` + `<<ccr:HASH>>` y registrar KV prefix hits reales en `kv_sessions`. Autonomous Agents (`src-tauri/src/chat/runtime/spawn.rs:1031-1037`): desbloquear `render_shared_project_memory_block(&cwd, 1000)` para perfiles de agentes autónomos atados a workspace (hoy está bloqueado por `profile_id.is_some()`). Android QA (`src-tauri/src/android_qa.rs`): reemplazar los 8 call sites de `ContextEngine::open_default()` por `crate::context_monitor::shared_context_engine()`."
  - Behavior:
    - **Swarm**: `format_posts`, `wait`, `read`, and coordinator/worker wakeup builders route large posts through `kite_ctx` (`SmartCrusher` for JSON + `output_budget` Head-Tail folding + `ccr().put(...)` spilling `<<ccr:HASH>>` + ledger telemetry) rather than destructive `truncate_utf8_preview(..., 4000)`.
    - **Threads**: `build_conversation_context` in `src-tauri/src/chat/runtime/turn.rs` (a) filters non-browser `kind: "tool"` payloads via `cmd_filters::filter_command_output_with_ccr` (for shell/command tools) or `SmartCrusher`/`output_budget` + `<<ccr:HASH>>` spill with ledger recording, and (b) invokes `eng.kv().plan_thread_window` / `plan_browser_window` whenever `!past_items.is_empty()` so multi-turn threads record real `prefix_hits` in `kv_sessions`.
    - **Autonomous Agents**: `spawn.rs` injects `render_shared_project_memory_block(&cwd, 1000)` for workspace-bound autonomous agent profiles (`is_attached_workspace && !kite-ctx disabled`) instead of gating on `profile_id.is_none()`.
    - **Android QA**: All 8 `ContextEngine::open_default()` call sites in `src-tauri/src/android_qa.rs` use `crate::context_monitor::shared_context_engine()`.
  - Checks: Targeted Cargo unit tests for `chat::swarm::`, `chat::runtime::`, `android_qa::`, and `kite-ctx`.

## Tasks

- [x] **T1** (`S2`, `S3`, Risk: `item 3 (shared kite-ctx engine/store contract) & item 4 (async spawn_blocking + debounced event emitter)`, route: `subagent`): Add post-record hook in `kite-ctx`, make `fetch_context_monitor`/`refresh_context_monitor` async `spawn_blocking` with debounced `kite:context-monitor-updated` & `android_cost`, replace 8 `android_qa.rs` calls with `shared_context_engine()`, unblock `spawn.rs` shared project memory for workspace-bound agent profiles, and upgrade Swarm `format_posts`/`wait`/`read`/wakeups to `output_budget` + `SmartCrusher` + `<<ccr:HASH>>`.
- [x] **T2** (`S3`, Risk: `item 3 (thread context builder & kv_sessions tracking)`, route: `subagent`): Upgrade `src-tauri/src/chat/runtime/turn.rs` to filter non-browser `kind: "tool"` payloads via `cmd_filters`/`SmartCrusher` + `<<ccr:HASH>>` and record real `kv_sessions` prefix hits on multi-turn threads, with RED->GREEN Rust tests.
- [x] **T3** (`S1`, `S2`, Risk: `item 3 (context monitor UI & Settings TelemetryTab pricing relocation)`, route: `subagent`): Redesign `ContextTab` (3-block compact layout, `Live · Xs ago`, segmented breakdown with 4-row cap + expand, combined Browser + Android QA economics, inline actionable badges), deduplicate polling in `SystemResourcePopover.tsx`, bridge `kite:context-monitor-updated` in `useAppGlobalEvents.ts`, move Model Pricing form into `Settings -> TelemetryTab`, maintain ES/EN i18n parity, and update Vitest tests.
- [x] **T4** (`S1`, `S2`, `S3`, Risk: `none`): Run full static gates (`tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`), targeted Cargo + Vitest suites, Tier 3 `verify:gate -- --tier large --rebuild-rust --spec topbar-popovers --spec agents-routines`, and Independent Visual Verifier (`1366x840` & `960x680`).

## Log

- **L1 (2026-12-08)**:
  > "ODD 1 — `odd/tasks/kite-ctx-deep-adoption-and-live-monitor-redesign.md` (crear antes de editar código): 1. Rediseño compacto y limpio de `ContextTab.tsx` ... 2. Refresh real en vivo ... 3. Cerrar 4 brechas verificadas de `kite-ctx` (excluyendo `browser_cdp.rs`): Swarm, Threads, Autonomous Agents, Android QA."
- **L2 (2026-12-08)**: Verified & closed `[x]`:
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (0 errors).
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1`: 165 passed, 0 failed (also fixed `snapshot.rs` `scan_deadline` starvation after `collect_git_snapshot`).
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code context_monitor::` (3 passed), `chat::swarm:: -- --test-threads=1` (33 passed), `chat::runtime::spawn::` (15 passed), `android_qa::` (3 passed), `assemble_thread_context_filters_non_browser` (1 passed), `assemble_thread_context_records_real_kv` (1 passed).
  - `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/components/views/settings/ModelPricingSection.test.tsx src/lib/contextMonitor.test.ts src/components/app/useAppGlobalEvents.test.ts src/lib/i18n/i18n.test.ts`: 5 files / 38 tests passed.
  - `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`: ALL PASS (0 reference leaks).
  - Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec topbar-popovers --spec agents-routines` (`test-results/quality-gate/2026-12-08T22-43-49-472Z/report.json`): **PASS** (2/2 CDP specs passed).
  - Independent Visual Verifier (fresh read-only `sentinel`, 29/29 PNGs at `1366x840` & `960x680` + both `process-logs.txt`): **APPROVE** (0 defects).
  - Final Risk: `Risk: item 3 (shared kite-ctx engine/store & context_monitor contracts) & item 4 (async spawn_blocking + debounced event emission)`.
- **L3 (2026-12-09 — Post-Merge `browser_cdp.rs` Shared Engine Closure)**:
  - Migrated all 15 remaining `ContextEngine::open_default()` call sites in `src-tauri/src/browser_cdp.rs` to `crate::context_monitor::shared_context_engine()` so browser snapshot/telemetry/recipe operations share the pooled engine and trigger live `kite:context-monitor-updated` refreshes.
  - Added RED -> GREEN unit test `browser_cdp::tests::browser_cdp_uses_shared_context_engine_and_triggers_live_monitor` (`cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser_cdp::`: `16 passed; 0 failed`).
- **L4 (2026-12-09 — Wave 3A Merge Reconciliation)**:
  - Wave 3A (`57206af`) pruned the orphaned `TelemetryTab.tsx` (unreachable in `SETTINGS_TAB_DEFS`). Mounted `<ModelPricingSection />` cleanly in `src/components/views/settings/BrowserTab.tsx` (per S1's approved target `Settings -> TelemetryTab o BrowserTab`) with regression assertion in `BrowserTab.test.tsx`.
