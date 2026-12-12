# Quota Consumption & Agent Attribution Dashboard

Objective: Capture real per-turn token usage, duration, origin (`manual` vs `routine`/`subagent`/`swarm`/`autonomous`), and live subscription quota delta attribution in SQLite, and surface it in an expanded `UsageDashboardModal` opened from the native top-bar quota popover without crowding the remaining-quota view.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code usage_ledger::`, `npx vitest run src/components/views/modals/UsageDashboardModal.test.tsx src/components/quota/SubscriptionQuota.test.tsx src/components/app/AppModals.test.tsx`, `npm run verify:gate -- --rebuild-rust`.
Agent Impact: none — read-only telemetry capture at turn settlement and quota polling; does not alter agent MCP tools, `agent_mind/` prompt compilation, autonomy/tool policies, routines execution semantics, ESTOP, or core agent skills.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Persistent per-turn consumption & quota delta ledger**:
  - Verbatim:
    > "específicamente para detectar en qué se consumen la cuota de nuestra suscripción, básicamente. Por ejemplo. Quiero saber, más que nada. em, ¿cuánto consumió cada agente? En total, a ver, claramente para eso tendríamos que detectar la, el consumo de cada conversación."
  - Behavior:
    - Append-only SQLite tables `turn_usage_ledger` and `quota_delta_ledger` created via `CREATE TABLE IF NOT EXISTS` in `src-tauri/src/persist.rs`.
    - Each settled turn in `finish_run_with_options` records one idempotent row keyed by `run_id` containing `thread_id`, `thread_title`, `workspace_id`, `agent_id`, `agent_name`, `routine_id`, `origin` (`manual | routine | subagent | swarm | autonomous`), canonical `provider` (preserving `antigravity` instead of collapsing into `claude-code`), `model`, `input_tokens`, `output_tokens`, `cached_tokens`, `total_tokens`, `cost_usd`, `duration_ms`, `is_estimated`, `quota_delta_pct`, `status`, `started_at_unix_ms`, and `finished_at_unix_ms`.
    - When a provider reports exact usage for the turn, `is_estimated = 0`; when the provider omits token counts, fall back to a transparent character-based estimate (`chars / 4`, `is_estimated = 1`) computed strictly from that turn's content (never inventing hardcoded `2400 / 850` constants).
    - When `quota/service.rs` observes a real positive drop in remaining subscription quota (`delta_pct > 0.05` without reset) for a provider between polls, distribute that `delta_pct` proportionally across turns overlapping the poll window and persist the attribution event in `quota_delta_ledger`.
    - Legacy threads predating the ledger are read non-destructively at report time grouped by item timestamp day (without mutating `threads` rows or fabricating fake token counts) so existing workspaces have immediate historical visibility.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code usage_ledger::`

- **S2 — Typed `quota_consumption_report` IPC & multi-dimensional breakdown**:
  - Verbatim:
    > "tenemos que llegar a detectar qué consume bastante, por ejemplo, que si los agentes autónomos consumen bastante, para bueno, luego llegar a verificar si cuáles apagamos, cuáles dejamos, cuáles optimizamos y demás. Pero la idea es poder llegar a detectar ese consumo. Eh, también qué días consumimos más o bueno, cosas de ese estilo. Esto con porcentaje quizás o también con tokens, como se requiera."
  - Behavior:
    - Register `#[tauri::command] pub fn quota_consumption_report(request: Option<Value>) -> Value` in `src-tauri/src/main.rs`.
    - Supports filters: `period` (`today | 7d | 30d | all`), `provider` (`all` or canonical provider id), `origin` (`all | autonomous | manual`), and `tzOffsetMinutes` for exact local calendar day grouping.
    - Returns:
      - `summary`: total tokens (`input`, `output`, `cached`), total attributed `quotaDeltaPct`, `autonomousTokens` / `autonomousSharePct` vs `manualTokens` / `manualSharePct`, `turnCount`, `threadCount`, `totalDurationMs`, `exactTurnCount` vs `estimatedTurnCount`, `peakDay`, and `activeDays`.
      - `providers`: per-provider totals, share `%`, attributed `quotaDeltaPct`, turns, and threads.
      - `agents`: ranked per Kite agent profile (plus direct/unassigned chats) with tokens, share `%`, attributed `quotaDeltaPct`, autonomous vs manual split, routine/subagent tokens, turns, threads, total duration, avg tokens/turn, and burn classification (`high_burn | autonomous_heavy | normal`).
      - `threads`: top conversations ranked by consumption (or duration/recent) with title, agent, origin badge, provider, model, tokens, share `%`, attributed `quotaDeltaPct`, turn count, duration, `isEstimated`, and `heavyReason`.
      - `days` (filtered range daily breakdown split by manual vs autonomous and by provider) and `heatmapDays` (last 26 weeks).
    - Fix `misc.rs::agent_usage_snapshot` to recognize `antigravity` cleanly and stop fabricating hardcoded `2400 / 850` tokens on empty threads.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code usage_ledger::`, `npm run verify:ipc`

- **S3 — Expanded `UsageDashboardModal` from native top-bar quota popover**:
  - Verbatim:
    > "Agregar un botón en el. En el, por ejemplo. En el componente que ya utilizamos en la zona superior, porque a ver, yo ese es un componente nativo... ese componente no sé si podríamos agregarle un botón, que abra un modal o que me abra otra vista más específica dentro de ese mismo componente."
    > "Oye, ahí se me parece correcto, quiero que vayan con todo eso. Si es que no nos gusta, bueno, podemos pasar a otro modo pero continuemos con eso"
  - Behavior:
    - Keep `SubscriptionQuotaPopover` focused on remaining quota; update its footer button label to clearly advertise quota consumption analytics (`Usage & agents` / `Consumo y agentes`) and open the redesigned `UsageDashboardModal`.
    - Redesigned `UsageDashboardModal` (decomposed into cohesive subcomponents under `src/components/views/modals/usage/`) provides:
      - Filter bar: period selector (`Today | 7d | 30d | All`), origin selector (`All | Autonomous | Manual`), provider filter via Kite `SelectMenu` (no raw `<select>`), and metric emphasis (`Tokens + %`).
      - 3 tabs (`Overview & Days`, `By Agent`, `Top Conversations`):
        - **Overview & Days**: 4 KPI tiles (Total Consumption & Quota %, Autonomous vs Manual share, Peak Day, Active Conversations & Duration), Autonomous vs Manual breakdown bar, daily stacked chart (hoverable day breakdown), 26-week heatmap, and provider breakdown strip.
        - **By Agent**: ranked list of Kite agents showing tokens, `%` of total, attributed `%` of subscription quota, autonomous vs manual ratio bar, turns/threads/duration, burn tag (`High burn` / `Autonomous heavy`), and a quick **"Open agent"** button that closes the modal and navigates directly to that agent to pause/optimize routines.
        - **Top Conversations**: searchable/sortable list (by Tokens, Duration, Recent) showing title, agent, origin pill (`Manual | Routine | Subagent | Swarm`), provider/model, tokens + `%` share + attributed quota `%`, turns & duration, `~est` marker when estimated, and a quick **"Open chat"** button that closes the modal and opens that thread directly.
    - Full Visual Language & Design Gate compliance (`AGENTS.md` §1–§2: semantic radii, control heights, CSS tokens, zero inline static styles, zero silent IPC catches, EN + ES i18n parity).
  - Checks: `npx vitest run src/components/views/modals/UsageDashboardModal.test.tsx src/components/quota/SubscriptionQuota.test.tsx src/components/app/AppModals.test.tsx`, `npm run verify:design`, `npm run verify:gate -- --rebuild-rust`

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 1 (adds append-only SQLite tables turn_usage_ledger and quota_delta_ledger)` & `item 3 (adds quota_consumption_report IPC and fixes misc.rs antigravity/fallback handling)`, route: `inline`): Implement `src-tauri/src/usage_ledger.rs`, add SQLite tables to `persist.rs`, capture `TurnRun.turn_usage` in `chat/runtime/*` and settle hook in `settle.rs`, hook quota delta attribution in `quota/service.rs`, register `quota_consumption_report` in `main.rs`, and fix `misc.rs`.
- [x] **T2** (`S1`, `S2`, Risk: `none`, route: `inline`): Add comprehensive Rust unit tests for `usage_ledger::` (per-turn persistence, idempotency, origin classification, `antigravity` canonicalization, quota delta proportional attribution, reset ignore, local-day grouping, legacy thread fallback without fake tokens) and pass `cargo check --bins` + targeted `cargo test`.
- [x] **T3** (`S3`, Risk: `item 3 (extends UsageDashboardModal and AppModals props for thread/agent jump navigation)`, route: `inline`): Create typed IPC module `src/lib/ipc/usage.ts` and modular `UsageDashboardModal` components (`Overview`, `Agents`, `Conversations`) + compliant `usageDashboard.css` + EN/ES i18n messages, and wire `onOpenThread`/`onOpenAgent` in `App.tsx` and `AppModals.tsx`.
- [x] **T4** (`S3`, Risk: `none`, route: `inline`): Add Vitest unit tests (`UsageDashboardModal.test.tsx`), update `SubscriptionQuota.test.tsx` & `AppModals.test.tsx`, and add Desktop E2E coverage in `scripts/e2e/specs/topbar-popovers.e2e.mjs` (capturing `UsageDashboardModal` across tabs at `1366x840` and `960x680`).
- [x] **T5** (`S1`, `S2`, `S3`, Risk: `none`, route: `inline`): Run full Tier 3 verification (`verify:ipc`, `verify:design`, `tsc`, `build:vite`, Vitest, Cargo tests, Desktop CDP E2E `topbar-popovers`), Independent QA & Visual Verifier on captured screenshots/logs (`APPROVE`), sanitizer audit (`[AUDIT CLEAN]`), and ODD closeout.

## Log

- **L1 (2026-12-12)**:
  > "Me gustaría que creáramos un componente o también puede ser un mod. Bueno, específicamente para detectar en qué se consumen la cuota de nuestra suscripción, básicamente. Por ejemplo. Quiero saber, más que nada. em, ¿cuánto consumió cada agente? En total, a ver, claramente para eso tendríamos que detectar la, el consumo de cada conversación. Pero lo quiero saber porque, bueno, tenemos algunas conversaciones que consumen bastante o que duran bastante. Entonces tenemos que llegar a detectar qué consume bastante, por ejemplo, que si los agentes autónomos consumen bastante, para bueno, luego llegar a verificar si cuáles apagamos, cuáles dejamos, cuáles optimizamos y demás. Pero la idea es poder llegar a detectar ese consumo. Eh, también qué días consumimos más o bueno, cosas de ese estilo. Esto con porcentaje quizás o también con tokens, como se requiera."
- **L2 (2026-12-12)**:
  > "A ver, no estoy totalmente seguro si es que tendríamos que tocar ese componente de cuotas que ya contamos. Ese es para saber cuánto nos queda. Me gustaría tener otro exactamente para o una ampliación de este para saber cuánto es que estamos consumiendo por cada agente o algo similar a eso. A ver, la verdad que no sé exactamente dónde podríamos llegar a colocar los semoconso, se me ocurre que las posibilidades son. Agregar un botón en el. En el, por ejemplo. En el componente que ya utilizamos en la zona superior, porque a ver, yo ese es un componente nativo, no lo tomo como una. Posible. Un posible mod, sino que lo tomo como un componente nativo. Básicamente el de las cuotas. Eh, bueno, ese componente no sé si podríamos agregarle un botón, que abra un modal o que me abra otra vista más específica dentro de ese mismo componente. Diría que esas son las opciones. O también una vista detallada en la sidebar lateral. Analicemos cómo, eh, sería, bueno, y dónde estaría también."
- **L3 (2026-12-12)**:
  > "Oye, ahí se me parece correcto, quiero que vayan con todo eso. Si es que no nos gusta, bueno, podemos pasar a otro modo pero continuemos con eso"
- **L4 (2026-12-12 — Verification & Closeout)**:
  - Rust unit tests: `usage_ledger::` 5/5 passed, `chat::runtime::settle::` 10/10 passed (`src-tauri/target/debug/deps/kite_code-788f3a471ba25663.exe`).
  - Frontend tests & typecheck: `npx tsc --noEmit` exit 0; `npm run build:vite` exit 0 (7288 modules); Vitest 37/37 passed (`UsageDashboardModal.test.tsx`, `SubscriptionQuota.test.tsx`, `AppModals.test.tsx`, `TitleBar.test.tsx`, `UnifiedAccountSync.test.tsx`, `App.startup.test.tsx`).
  - Static gates: `npm run verify:ipc` PASS (0 new broken contracts); `verify-design.mjs --files ...` PASS (0 errors, 0 warnings on all 10 touched/added files); `node .kite/sanitizer/audit-references.mjs --check` `[AUDIT CLEAN]`.
  - Desktop CDP E2E: `KITE_E2E_BIN=src-tauri/target/debug/deps/kite_code.exe npm run verify:desktop:e2e -- --spec topbar-popovers` PASS (1/1, `consoleErrors=0, pageErrors=0`).
  - Independent QA & Visual Verifier (`scout`, `thread:002839d1-dfdc-44ee-b946-83edcbb29e62`): `APPROVE` after inspecting `04-quota-popover-1366x840.png`, `04b-usage-overview-1366x840.png`, `04c-usage-agents-1366x840.png`, `04d-usage-threads-1366x840.png`, `08-quota-compact-960x680.png`, `08b-usage-compact-960x680.png`, and `process-logs.txt`.
