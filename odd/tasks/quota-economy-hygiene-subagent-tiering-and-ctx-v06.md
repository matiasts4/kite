# Quota Economy: Prefix Hygiene, Subagent Tiering, Multi-Provider TTL Compaction & `kite-ctx` v0.6 Telemetry

- **Slug**: `quota-economy-hygiene-subagent-tiering-and-ctx-v06`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/{Cargo.toml,src/harness/{adapters,rules,legacy_cleanup,tests}.rs,src/hooks.rs,src/trace/antigravity.rs,src/env_facts/fold.rs,src/tool_prune/evidence.rs}`, `src-tauri/src/dispatch/{role.rs,cli/execute.rs,cli/docs.rs,cli/install.rs}`, `src-tauri/src/subagent_settings.rs`, `src-tauri/src/chat/runtime/{prompt_cache_clock,compaction_settings,context_pipeline,settle}.rs`, `src-tauri/src/{usage_ledger,persist,context_monitor}.rs`, `src/lib/{contextMonitor.ts,ipc/usage.ts}`, `src/components/telemetry/tabs/{ContextTab.tsx,ContextTab.test.tsx}`, `src/components/views/modals/usage/*`, `src/components/views/settings/ChatSettingsTab.tsx`, `src/lib/i18n/messages/{rightDockChrome,settingsCore,ticketsPromptsWorkspaces}*`
- **Scope Tier**: Tier 3 (Multi-host rule/hook deduplication, subagent slim-tier & `RoleModelTier` routing, autonomous effort caps & Dev guard, multi-provider TTL-aware deterministic idle compaction, live production `cache_ledger` & `tool_prune` wiring, in-flight quota delta attribution, `kite-ctx` v0.6.0 bump & Performance/Context Monitor + Usage Dashboard efficiency UI)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: Updates `dispatch/role.rs` (slim daemon tier + minimal MCP allowlist for leaf code workers), `dispatch/cli/docs.rs` (concise delegation economy policy in `kite-dispatch` rules), and `kite-ctx/src/hooks.rs` (non-duplicating Antigravity plugin install when `kite-harness` is active). Preserves all MCP tool schemas, ESTOP, routines semantics, and `agent_mind/` templates; verified via `npm run verify:agent-contracts`.
- **Risk**: `item 1 (guarded ALTER TABLE turn_usage_ledger ADD COLUMN effort + live cache_ledger_lines and tool_prune_evidence writes), item 2 (backed-up non-symlink host config deduplication under ~/.gemini/), item 3 (backwards-compatible extensions to SubagentSettings, CompactionSettings, quota_consumption_report, fetch_context_monitor, and kite-ctx v0.6.0), item 4 (multi-provider idle compaction scheduling and in-flight quota delta attribution), item 5 (atomic backed-up host cleanup and zero hidden-console regressions), item 6 (ContextTab, UsageDashboardModal, and ChatSettingsTab UI/i18n parity and quantitative Before/After verification)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 harness:: hooks:: trace:: tool_prune:: env_facts::`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::role:: dispatch::cli:: subagent_settings:: prompt_cache_clock:: compaction_settings:: context_pipeline:: settle:: usage_ledger:: context_monitor::`, `npx tsc --noEmit`, `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/lib/contextMonitor.test.ts src/components/views/modals/UsageDashboardModal.test.tsx src/components/views/settings/ChatSettingsTab.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Non-Goals

- Does NOT force naive fixed-token compaction (e.g., compacting every 40k tokens while KV cache is hot), which empirically increases quota spend by busting warm prefixes before breakeven (`n*`).
- Does NOT alter protected zones (`TitleBar.tsx`, 3-column flush chrome, or `ContextTab`'s compact `432px x 430px` popover dimensions).
- Does NOT delete user-authored rules (`gentle-ai-01-persona.md`, `AGENTS.local.md`) or mutate host files without atomic timestamped backup/rollback.

---

## Specs

### S1 — Root-Cause Prefix, Rule & Hook Deduplication + `kite-ctx` v0.6.0 (`kite-ctx/Cargo.toml`, `harness/`, `hooks.rs`, `dispatch/cli/install.rs`)
- Verbatim:
  > "La idea sería intentar llegar a corregir las partes donde estuvimos mal, realmente. Corregir las reglas duplicadas como comentas. Okey, bueno, entonces la idea sería. Continuar con el plan de mejoras. Eh, vamos en su totalidad, la idea ser, la idea sería mejorar bastante todo."
  > "Tal vez, inclusive, actualizar un poco el la parte de monitor de rendimiento, porque sigue viéndose como V0.3, lo que sería la versión de kitectx"
- Behavior:
  1. Bump `src-tauri/crates/kite-ctx/Cargo.toml` version from `0.3.0` to `0.6.0` so `engine_version` surfaced in the Performance / Context Monitor accurately reflects the current cross-session economy, incremental fold, TTL compaction, and live Grand Ledger engine.
  2. Eliminate the Antigravity + Gemini triple-rule & double-hook duplication root cause:
     - When `kite-harness` plans/syncs `Antigravity` (`~/.gemini/config/rules/kite-*.md` + `plugins/kite-harness/hooks.json`), strip duplicated Kite-managed blocks (`<!-- kite-harness:memory -->`, `<!-- kite-harness:odd -->`, `<!-- kite-harness:ctx -->`, `<!-- kite-ctx -->`, `<!-- kite-dispatch -->`) from `~/.gemini/GEMINI.md` (preserving all user-authored prose and `<!-- CODEGRAPH_* -->`), and archive legacy duplicate `plugins/kite-ctx/{hooks.json, rules/AGENTS.md}` and `plugins/kite-dispatch/rules/AGENTS.md` with full transactional backup/rollback.
     - Update `hooks.rs::install_antigravity_plugin` so when `plugins/kite-harness/hooks.json` is already present, it does NOT re-create duplicate `SessionStart`, `Stop`, `PreToolUse`, or `plugins/kite-ctx/rules/AGENTS.md`.
     - Update `dispatch/cli/install.rs` so `kite-dispatch` rules are written to one canonical Antigravity location instead of both `GEMINI.md` and `plugins/kite-dispatch/rules/AGENTS.md`.
  3. Apply backed-up cleanup on the local `~/.gemini/` host config (archiving duplicate rules, hooks, and duplicate `context7_context7` MCP entry cleanly while keeping rollback backups) and run `kite ctx storage gc` on `store.db` after backup.
- Risk: `item 2 (symlink-safe host config cleanup), item 5 (atomic timestamped backup/rollback before editing ~/.gemini)`

### S2 — Subagent Slim Tier, `RoleModelTier` Routing & Delegation Economy Policy (`dispatch/role.rs`, `subagent_settings.rs`, `dispatch/cli/{execute,docs}.rs`)
- Behavior:
  1. Switch leaf code worker roles (`hunter`, `frontend`, `backend`, `debugger`, `refactorer`, `tester`) in `src-tauri/src/dispatch/role.rs` from `daemon_tier: "full"` to `daemon_tier: "slim"` so they inherit zero-spawn stubbing for heavy non-coding MCP servers (such as design/UI mockup servers and duplicate docs servers) while keeping core code tools (`kite-dispatch`, `kite-memory`, native file/shell/search) available.
  2. Extend `SubagentSettings` in `src-tauri/src/subagent_settings.rs` backwards-compatibly with optional `lightweight_delegation: Option<DefaultDelegation>` (`#[serde(default)]`) so `RoleModelTier::Lightweight` roles (`tracker`, `researcher`, `analyst`, `docs`, `watcher`) can route to a cheaper/separate-quota model and `effort: "low"` automatically when configured, while falling back cleanly to `default_delegation` + role `default_effort` (`low` / `medium`) when unset.
  3. Propagate resolved role `daemon_tier` and `default_effort` cleanly in `dispatch/cli/execute.rs` onto spawned subagent threads unless explicitly overridden by caller flags.
  4. Add concise **Delegation Economy Policy** bullets in `dispatch/cli/docs.rs` (`kite-dispatch` rules): keep small 1–2 file edits inline on warm parent cache; reuse warm workers via `kite_subagent_send` across sequential slices instead of spawning throwaway 1-turn threads; pass compact `kite_ctx share_put`/`share_get` handoffs instead of repeating file walls; reserve new subagent spawns for parallel disjoint work or noisy exploration/QA isolation.
- Risk: `item 3 (backwards-compatible SubagentSettings & role resolution contract)`

### S3 — Multi-Provider TTL-Aware Deterministic Idle Compaction & Autonomous Effort Governance (`prompt_cache_clock.rs`, `compaction_settings.rs`, `context_pipeline.rs`, `settle.rs`)
- Behavior:
  1. Generalize `PromptCacheClock` / `IdleCompactionRegistry` in `src-tauri/src/chat/runtime/prompt_cache_clock.rs` so **all providers** (`antigravity`, `codex`, `claude`, `opencode`, etc.) record last activity timestamp and active `context_tokens` on turn settlement.
  2. Extend `CompactionSettings` (`compaction_settings.rs`) backwards-compatibly with `idle_compaction_threshold_tokens: u64` (default `120_000`) and `idle_compaction_minutes: u64` (default `15`).
  3. Update `start_idle_compaction_watcher` (`context_pipeline.rs`):
     - Keep Claude's native `1h` TTL (`>= 200k` at 90% TTL -> `/compact`) path intact.
     - For non-Claude threads (Antigravity, Codex, OpenCode, etc.) when `idleCompactionEnabled` is on, active `context_tokens >= idle_compaction_threshold_tokens`, thread is idle `>= idle_compaction_minutes` (prompt cache is already cold -> `$0` cache-bust penalty), and no turn is active/queued: trigger zero-LLM-cost deterministic compaction (`compact_thread_context`), marking the divider `idle: true, mode: "deterministic"`.
  4. In `src-tauri/src/chat/runtime/settle.rs`:
     - Cap `Git Steward Handoff` autonomous threads to `effort: "low"` (unless explicitly overridden on the agent profile) and `daemonTier: "slim"`, eliminating `xhigh` autonomous burn.
     - Skip automatic `Git Steward Handoff` spawning in debug/dev builds (`cfg!(debug_assertions)` unless `KITE_DEV_ALLOW_AUTONOMOUS=1`) so running `Kite Code Dev` never double-drains production subscription quota.
- Risk: `item 3 (CompactionSettings fields), item 4 (idle compaction timer coordination across providers)`

### S4 — Activate Production `cache_ledger`, `tool_prune` Folding & Live In-Flight Quota Attribution (`trace/antigravity.rs`, `env_facts/fold.rs`, `tool_prune/evidence.rs`, `settle.rs`, `usage_ledger.rs`, `persist.rs`)
- Behavior:
  1. Wire real settled-turn usage recording into `kite-ctx::CacheLedger::record_sample` from `chat/runtime/settle.rs` (normalizing Antigravity/Claude/Codex `input_tokens`, `cached_tokens`, `output_tokens`, `model`, `provider`, `effort`) so `cache_ledger_lines` and `kite ctx cache-report` track real production KV cache hit %, `new_content`, `comp_repay`, `ttl_repay`, and single-cause attribution across all providers.
  2. Wire real session-end tool pruning evidence folding:
     - Populate `tool_catalog` in `kite-ctx/src/trace/antigravity.rs` (from declared/known MCP catalogs) and invoke `ToolPruneStore::fold_session` during `env_facts::fold` AND expose `fold_settled_mcp_session` called from `settle.rs` so unused MCP tools actually increment `unused_sessions` & `unused_prompts` and settle cleanly after the 60-minute quiet window.
  3. Extend `turn_usage_ledger` (`persist.rs` + `usage_ledger.rs`) with an idempotent guarded `ALTER TABLE turn_usage_ledger ADD COLUMN effort TEXT`, persist `effort` per turn, and close the `attributed_runs = 0` quota attribution blindspot by matching overlapping in-flight runs / deferred settlement catch-up when a quota drop occurs mid-turn.
  4. Enrich `quota_consumption_report` (`usage_ledger.rs`) backwards-compatibly with `cacheHitPct`, `effectiveTokens`, `avgFreshTokensPerTurn`, `effortBreakdown`, `subagentEfficiency` (`avgTurnsPerThread`, `avgFreshPerSpawn`, `outputSharePct`), and concise `efficiencyAlerts`.
- Risk: `item 1 (guarded SQLite column migration + cache_ledger/tool_prune writes), item 3 (quota_consumption_report payload extension), item 4 (in-flight quota attribution synchronization)`

### S5 — Performance / Context Monitor v0.6 & Usage Dashboard Efficiency Upgrade (`context_monitor.rs`, `ContextTab.tsx`, `UsageDashboardModal`, `ChatSettingsTab.tsx`, EN/ES i18n)
- Verbatim:
  > "La idea también sería, por ejemplo, llegar a cuantificar un poco las mejoras. Tal vez, inclusive, actualizar un poco el la parte de monitor de rendimiento, porque sigue viéndose como V0.3, lo que sería la versión de kitectx"
- Behavior:
  1. Enrich `fetch_context_monitor` (`src-tauri/src/context_monitor.rs`) with a compact `quotaEconomy` block (`cacheHitPct`, `subagentSharePct`, `avgTurnsPerSubagent`, `highEffortSharePct`, `prunedToolsCount`, `duplicateRulesDetected`) alongside `engine_version: "0.6.0"` and live `cacheLedger` metrics.
  2. Upgrade `ContextTab.tsx` (`src/components/telemetry/tabs/ContextTab.tsx` + `src/lib/contextMonitor.ts`) while strictly preserving the compact `432px x 430px` popover geometry and semantic CSS tokens (`AGENTS.md` §1–§2):
     - Render updated `kite-ctx v0.6.0` version header.
     - Surface live `cacheLedger` hit rate / `compRepay` / `ttlRepay` and a compact **Quota Economy** health row in `Audits & QA` (showing cache hit %, subagent reuse ratio, high-effort share, and prefix hygiene status).
  3. Upgrade `UsageDashboardModal` (`src/components/views/modals/usage/{UsageOverviewTab,UsageAgentsTab,UsageThreadsTab,usageFormat}.tsx` + `src/lib/ipc/usage.ts`):
     - Display `Cache Hit %`, `Effective Tokens`, per-thread `Effort` badge (`xhigh`/`high`/`medium`/`low`), and actionable **Efficiency Alerts** (e.g., low cache hit, 1-turn subagent churn, `xhigh` autonomous spend).
  4. Update `ChatSettingsTab.tsx` idle compaction copy (EN + ES) to explain multi-provider deterministic TTL compaction (`>= 120k` tokens idle > 15m, `0 LLM tokens`) alongside Claude 1h TTL.
  5. Maintain 100% EN/ES localization parity across all touched i18n message files with zero emoji labels.
- Risk: `item 3 (fetch_context_monitor & UsageSummaryMetrics extensions), item 6 (ContextTab 432x430 layout, UsageDashboardModal readability, and EN/ES i18n parity)`

### S6 — Full Batched Verification, Quantitative Before/After Proof & Independent Sentinel Review
- Behavior:
  1. Execute batched Rust compilation & targeted unit tests (`kite-ctx` + `kite-code`), `npx tsc --noEmit`, scoped Vitest suites, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, and `node .kite/sanitizer/audit-references.mjs --check`.
  2. Capture and compare quantitative **Before vs After** metrics (prefix rule bytes/tokens, active hook duplicates, MCP schema tokens, `store.db` size after `storage gc`, `kite ctx bench-replay` Before/After, and live `cache_ledger` + `tool_prune` evidence).
  3. Run an independent read-only `sentinel` review on Helium over the full diff before closeout.
- Risk: `item 6 (end-to-end verification gate and honest Before/After evidence)`

---

## Tasks

### Wave 0 — Baseline & Tracking
- [x] **T0** (`S1-S6`, Risk: `none`, route: `coordinator`): Capture quantitative BEFORE baseline (`scratch/baseline-before.json`) and create ODD + memory mirror.

### Wave 1 — Parallel Disjoint Helium Implementation (4 Workers)
- [x] **T1** (`S1, S4`, Risk: `item 2 (symlink-safe host cleanup), item 5 (backup/rollback)`, route: `subagent:backend`): Bump `kite-ctx` to `0.6.0`, fix Antigravity/Gemini rule & hook deduplication in `harness/{adapters,rules,legacy_cleanup}.rs` & `hooks.rs`, and wire `tool_catalog` + `ToolPruneStore::fold_session` in `trace/antigravity.rs`, `env_facts/fold.rs`, `tool_prune/evidence.rs`, passing `cargo test -p kite-ctx`.
- [x] **T2** (`S2, S1`, Risk: `item 3 (SubagentSettings & role contracts)`, route: `subagent:backend`): Switch leaf code worker roles to `daemon_tier: "slim"` in `dispatch/role.rs`, add optional `lightweight_delegation` tier in `subagent_settings.rs`, propagate `daemon_tier` + role `default_effort` in `dispatch/cli/execute.rs`, deduplicate `kite-dispatch` rule installation in `dispatch/cli/install.rs`, and add Delegation Economy Policy in `dispatch/cli/docs.rs` with unit tests.
- [x] **T3** (`S3, S4`, Risk: `item 1 (SQLite effort column + live cache_ledger/tool_prune writes), item 4 (idle timer + in-flight quota attribution)`, route: `subagent:backend`): Generalize `prompt_cache_clock.rs` + `compaction_settings.rs` + `context_pipeline.rs` for multi-provider TTL deterministic idle compaction, wire real `cache_ledger` + `tool_prune` + `Git Steward` effort cap/Dev guard in `settle.rs`, and upgrade `persist.rs` + `usage_ledger.rs` (`effort` column, in-flight quota attribution, efficiency metrics/alerts) with unit tests.
- [x] **T4** (`S5`, Risk: `item 3 (context_monitor & usage IPC), item 6 (UI layout & i18n parity)`, route: `subagent:frontend`): Upgrade `context_monitor.rs`, `ContextTab.tsx` (`v0.6.0` + live Grand Ledger + Quota Economy health row), `UsageDashboardModal` (`Cache Hit %`, `Effective Tokens`, `Effort` badge, efficiency alerts), `ChatSettingsTab.tsx`, and EN/ES i18n + Vitest tests.

### Wave 2 — Coordinator Integration, Live Host Cleanup, Quantitative Proof & Sentinel Closeout
- [x] **T5** (`S6`, Risk: `item 6 (monolith compile & quality gates)`, route: `coordinator`): Run ONE batched `cargo check --bins`, ONE batched scoped `cargo test --bin kite-code`, `npx tsc --noEmit`, Vitest, `verify:ipc`, `verify:design`, `verify:agent-contracts`, and `audit-references.mjs --check`; resolve any cross-worker integration gaps cleanly.
- [x] **T6** (`S1, S6`, Risk: `item 2 & item 5 (live host ~/.gemini backup + dedup + store.db gc)`, route: `coordinator`): Run backed-up deduplication on `~/.gemini/` (rules, hooks, duplicate `context7_context7`), run backed-up `kite ctx storage gc` on `store.db`, capture AFTER metrics (`scratch/baseline-after.json`) + `kite ctx bench-replay`, and record exact Before vs After comparison in `## Log`.
- [x] **T7** (`S6`, Risk: `item 6 (independent adversarial review)`, route: `subagent:sentinel`): Run independent read-only `sentinel` review over full diff, fix any confirmed findings, update ODD & memory closeout.

---

## Log

- **L1 (2026-12-20 — Forensic Audit & Full Scope Authorization)**:
  - User request (verbatim):
    > "Okey, mira, yo me refería un poco más a días recientes, no la última semana, pero bueno, ya que hiciste el análisis, bien. ¿Me sirve? La idea sería intentar llegar a corregir las partes donde estuvimos mal, realmente. Corregir las reglas duplicadas como comentas. Okey, bueno, entonces la idea sería. Continuar con el plan de mejoras. Eh, vamos en su totalidad, la idea ser, la idea sería mejorar bastante todo. Entonces, bueno, quiero que continúes, puedes utilizar varios subagentes, idealmente Helium. Eh en tal de que sea más rápido y bueno, que quede mejor detallado. Y hecho, porque, está bastante bueno ese modelo. Em La idea también sería, por ejemplo, llegar a cuantificar un poco las mejoras. Tal vez, inclusive, actualizar un poco el la parte de monitor de rendimiento, porque sigue viéndose como V0.3, lo que sería la versión de kitectx Perdón, creo que funcionó completamente."
  - Baseline verified from production `%APPDATA%/Kite Code/kite.sqlite` + `~/.kite/ctx/store.db` + `~/.gemini/` (Dec 13–20, 2026): 4.87B total tokens (276.5M fresh, 4.56B cached, 36.3M out), 141% weekly quota drops in Prod (+50% in Dev), subagents = 40.5% quota / 675 threads (1.12 turns/thread) / 18.7M output, 55.6 KB (~13.9k tok) duplicated rules (kite-ctx 3x, dispatch/memory/odd 2x), duplicate SessionStart/Stop/PreToolUse hooks, 138.3 KB (~34.6k tok) across 73 MCP schemas, `kite-ctx` v0.3.0, 0 compactions in last 120 threads, 0 prod rows in `cache_ledger_lines`, 0 applied rows in `tool_prune_applied`, 59% unattributed quota drops, `store.db` = 515.74 MB.
- **L2 (2026-12-20 — Wave 1 Parallel Helium Execution, Wave 2 Verification, Live Host Cleanup & Sentinel Closeout)**:
  - **Parallel Helium Workers (`T1–T4`) + Coordinator Integration (`T5`)**:
    - `T1` (`thread:7f84a651-71f1-4c1a-927c-e8e73faf2bbf`): bumped `kite-ctx` `0.3.0 -> 0.6.0`, stripped duplicate Kite blocks from `GEMINI.md` while keeping `plugins/kite-dispatch/rules/AGENTS.md` canonical, skipped duplicate `plugins/kite-ctx` when `kite-harness` manages Antigravity, wired `discover_mcp_tool_catalog` in `trace/antigravity.rs` + `ToolPruneStore` folding in `env_facts/fold.rs` (`fold.rs` graduated to 891 lines via `fold_tests.rs`).
    - `T2` (`thread:993f1a1e-eca6-4ae0-b28c-7720e78359cb`): switched `hunter`/`frontend`/`backend`/`debugger`/`refactorer`/`tester` to `daemon_tier: "slim"` (`role.rs` graduated to 896 lines via `role_tests.rs`), kept core coding MCP allowlist (`kite-dispatch`, `kite-memory`, `codegraph`) in `mcp_proxy_stdio.rs`, added backwards-compatible `lightweight_delegation` tier in `subagent_settings.rs` + `remote/subagent_sync.rs`, deduplicated `GEMINI.md` in `dispatch/cli/install_dedup.rs`, and added terse `< 2 KB` Delegation Economy guidance in `dispatch/cli/docs.rs`.
    - `T3` (`thread:63df4536-01d2-4b7d-8042-823f1c9e1446`): generalized `prompt_cache_clock.rs` + `compaction_settings.rs` + `context_pipeline.rs` + `thread_compaction_ipc.rs` for multi-provider zero-LLM deterministic idle compaction (`>= 120k` tokens idle `>= 15 min`), extracted `settle_economy.rs` wiring real `CacheLedgerStore::record_sample` + `ToolPruneStore::record_session_usage` + `Git Steward` `effort: "low"` / `daemonTier: "slim"` + Dev build autonomous guard, added guarded `turn_usage_ledger.effort` column (`persist.rs`), atomic catch-up attribution for `attributed_runs = 0` quota drops, and efficiency metrics/alerts in `usage_ledger.rs` (`usage_ledger_tests.rs`).
    - `T4` (`thread:1ac2545d-0a70-4a42-a9c6-c7e7d49d8380`): added `quotaEconomy` (7d cache hit %, subagent reuse, high-effort %, duplicate rules hygiene) in `context_monitor.rs` (`context_monitor_tests.rs`), upgraded `ContextTab.tsx` (`v0.6.0` + Grand Ledger + Quota Economy row), upgraded `UsageOverviewTab.tsx` + `UsageThreadsTab.tsx` + `usage.ts` (`Cache Hit %`, `Effective Tokens`, `Effort` badge, efficiency alerts), updated `ChatSettingsTab.tsx` multi-provider idle compaction EN/ES copy.
  - **Independent Sentinel Review (`T7`, `thread:67a970aa-9330-4437-8fe6-f6ea40b25af3`)**:
    - Caught 2 surgical defects (both fixed & re-verified GREEN): (1) `context_monitor.rs::count_duplicate_rules` falsely counted canonical `plugins/kite-dispatch/rules/AGENTS.md` when `GEMINI.md` was already clean; (2) `UsageEfficiencyAlert.metric` typed as `string` while Rust emitted numbers (updated `usage.ts` to `string | number` + formatted cleanly by alert kind in `UsageOverviewTab.tsx`).
  - **Observed Quantitative Before vs After (`T6`, backup manifest `~/.kite/backups/quota-economy-hygiene-2026-12-20T19-03-49-317Z/manifest.json`)**:
    - `~/.gemini/GEMINI.md`: `13,242 B (~3,311 tok)` -> **`806 B (~202 tok)` (-93.9%)**
    - Global Kite-managed rules: `27,614 B (~6,904 tok)` -> **`13,130 B (~3,283 tok)` (-52.5%, -3,621 tok/cold-start)**
    - Total global rules (incl. persona): `32,869 B (~8,217 tok)` -> **`18,385 B (~4,596 tok)` (-44.1%)**
    - Duplicate hook groups (`SessionStart`, `Stop`, `PreToolUse`): `3` -> **`0` (-100%)** (`PreInvocation` migrated safely to `kite-harness/hooks.json`)
    - MCP schemas (`~/.gemini/antigravity-cli/mcp/`): `73 tools / 138,300 B (~34,575 tok)` -> **`54 tools / 90,409 B (~22,602 tok)` (-34.6%)**; leaf code workers on `slim` tier drop further to **`~34.5 KB (~8.6k tok)` (-75.0% vs 138.3 KB)**
    - `compaction-settings.json`: unset (`false/false`) -> **`idleCompactionEnabled: true` (`120k` / `15m`, 0 LLM tokens) + `backgroundCompactionEnabled: true`**
    - `kite-ctx` storage maintenance: backed up `store.db` via `VACUUM INTO` (`380.3 MB`, `quick_check=ok`, reclaiming `135.4 MB` of freelist vs `515.7 MB`) and ran `storage gc --days 14` (`expired_ccr=42`, `deleted_chunks=1847`, `vacuumed=true`)
    - Deterministic `kite ctx bench-replay`: **-89.5% effective tokens** (`29.18M -> 3.06M`), cache hit `13.2% -> 89.8%`, recall `75% -> 100%`, `grand_ledger_residual == 0`
  - **Observed Verification Results**:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS (0 errors)**
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 harness:: hooks:: hooks_harness_tests:: trace:: tool_prune:: env_facts::`: **63 passed; 0 failed**
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::role:: dispatch::mcp_proxy_stdio:: dispatch::cli::docs:: dispatch::cli::install:: subagent_settings:: chat::subagents::spawn:: chat::runtime::prompt_cache_clock:: chat::runtime::compaction_settings:: chat::runtime::settle:: usage_ledger:: context_monitor::`: **100% green** (84 + 21 `docs::/install::` + 6 `context_monitor::` post-sentinel fix, 0 failed)
    - `npx tsc --noEmit`: **PASS (0 errors)**
    - `npx vitest run` (all 5 suites: `ContextTab.test.tsx`, `contextMonitor.test.ts`, `UsageDashboardModal.test.tsx`, `ChatSettingsTab.test.tsx`, `i18n.test.ts`): **5/5 files, 33/33 passed (0 failed)**; post-sentinel re-run (`UsageDashboardModal.test.tsx`, `ContextTab.test.tsx`): **2/2 files, 14/14 passed**
    - `npm run verify:ipc`: **PASS** (`752` registered, 0 new broken contracts)
    - `node scripts/quality/verify-design.mjs --files <all 16 touched files>`: **PASS (0 errors)** (`fold.rs` and `role.rs` graduated <= 1,000 lines)
    - `npm run verify:agent-contracts`: **PASS** (Rust 28/18/5 vs TS 28/18)
    - `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (941 files, 0 leaks)
    - Optional live desktop build/install (`npm run build` / `release:fast`) needed to run the new `v0.6.0` binary in the desktop UI.
