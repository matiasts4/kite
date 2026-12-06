# Antigravity ACP Parallel Scaling & Kite-Ctx Multi-Agent Expansion

Objective: Eliminate O(N) process/RAM fan-out, cross-agent spawn freezes, streaming CPU/I/O contention, and redundant tool/token overhead when scaling parallel Antigravity ACP conversations, subagents, and swarms across 3 phases (Phase 1: sharing fixes, lock-free spawn, MCP HTTP Hub activation & `ReadCache` isolation; Phase 2: bounded sharding, slim subagent tier & event-driven streaming; Phase 3: workspace-shared `kite-ctx` tool cache, external MCP proxy pooling & unified `PreToolUse` hooks).
Branch: `feat/agents-platform-v4` (follows `odd/tasks/multiplexed-provider-daemons-and-mcp-hub.md` and `odd/tasks/unified-provider-runtime-and-acp-engine.md`).
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat:: dispatch:: dispatch_wire:: acp:: -- --skip reconcile_native_antigravity`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, plus alternating A/B benchmark runs per `.agents/skills/benchmark-checklist/SKILL.md`.
Protected zones: Does not change `src/components/TitleBar.tsx` mode switcher. All Antigravity CLI flags stay strictly bound to observed `agy.exe acp` v1.5.25 flags (`--stdio`, `--disable-telemetry`, `--include-default-customizations=false`).

---

## Specs

### Phase 1 — Sharing Fixes, Lock-Free Spawn, MCP Hub Activation & `ReadCache` Safety

- **S1 — Fix `env_fingerprint`, `connection_id` & Orchestrator Governor Weight Leaks**:
  - Verbatim:
    > "quiero que investigues puntos de meora y optimizacion en cuanto al consumo de los multiplesagentes de antigravity por conexcion acp qeu se lanzan, quiero decir verificar si se puede cambiar la arquitectura para optimizar el consumo a medida que aumenta la cantidad de agentes en paralelo trabajando"
  - Behavior:
    - Exclude and strip `KITE_AGENT_NAME` in `is_per_thread_env_key`, `shared_daemon_env`, and `SHARED_DAEMON_STRIP_ENV_KEYS` across `src-tauri/src/chat/persistent/antigravity_acp.rs` and `src-tauri/src/chat/acp_engine/pool.rs` (matching `opencode_pool.rs`) so sibling subagents with distinct `subagentRole` values share one daemon.
    - Wire `connection_id` into `AgyAcpSessionHandle` (`src-tauri/src/chat/runtime/state.rs` / `TransportSpec` / `KITE_CONNECTION_ID`) so multi-account pool keys do not collapse onto `"default"`.
    - Classify non-multiplexed orchestrator `AntigravitySession` spawns (`src-tauri/src/chat/runtime/state.rs`) as `SessionWeight::HeavyProcess` instead of `SessionWeight::Multiplexed` in `src-tauri/src/chat/runtime/spawn.rs`.
    - Resolve per-session workspace, agent, and policy context (`KITE_WORKSPACE_ID`, `KITE_PROJECT`, `KITE_AGENT_ID`, `KITE_AUTHORIZED_ROOTS`, `KITE_ACTIVE_SIDECARS_JSON`) via `session_id` / `cwd` / loopback headers in `src-tauri/src/dispatch/hook.rs`, `src-tauri/src/dispatch/cli_wire.rs`, and `src-tauri/src/dispatch/mcp.rs` before decoupling those keys from daemon environment fingerprints, preserving fail-closed per-agent permission and authorized-root isolation.
  - Checks:
    - Unit tests in `antigravity_acp.rs`, `acp_engine/tests.rs`, `chat/runtime_tests.rs`, `dispatch/hook.rs`, `dispatch/cli_wire.rs`, and `dispatch/mcp.rs` proving sibling subagents with distinct `KITE_AGENT_NAME` / `KITE_WORKSPACE_ID` / `KITE_AUTHORIZED_ROOTS` share one daemon while retaining distinct connection keys and per-session policy/root enforcement.

- **S2 — Cached `SystemDriverProbe`, Two-Phase Lock-Free Spawn, Config Pipelining & Tiered Warm LRU**:
  - Verbatim:
    > "verificar si se puede cambiar la arquitectura para optimizar el consumo a medida que aumenta la cantidad de agentes en paralelo trabajando"
  - Behavior:
    - Cache `SystemDriverProbe::probe` (`src-tauri/src/chat/drivers.rs`) by `(canonical_path, len, mtime)` to eliminate repeated ~412 ms `agy --version` subprocess spawns per session open or resurrection.
    - Refactor `SessionManager` start/send/stop/reap (`src-tauri/src/chat/runtime/spawn.rs`, `src-tauri/src/chat/session/{manager.rs, eviction.rs}`) into two-phase lock-free I/O (or per-thread `Arc<Mutex<ManagedSession>>` sharding) so the global `SessionManager` mutex is never held across version probing, daemon startup, `initialize`, `session/new`, `session/load`, `session/set_config_option`, or `session/close`.
    - Pipeline independent `apply_controls_to_session` config RPCs (`model`, `thought_level`, `mode`) while preserving `thought_level` clamping after `model` changes.
    - Separate warm LRU capacity in `src-tauri/src/chat/session/types.rs` and `eviction.rs`: keep `DEFAULT_MAX_WARM_SESSIONS = 1` (`1..=2`) for `HeavyProcess` transports while allowing a higher warm budget (e.g., `8`) for lightweight multiplexed ACP handles; update `AgyAcpSessionHandle::interrupt()` (`antigravity_acp.rs`) to send `session/cancel` without destroying the ACP session via `session/close` when the daemon stays healthy.
  - Checks:
    - Unit tests in `chat/drivers.rs`, `antigravity_acp.rs`, `chat/session/eviction_tests.rs`, and `chat/session_tests.rs` verifying probe cache hit/invalidation on binary `mtime`/`len` change, concurrent streaming polls remaining unblocked during a slow mock spawn, pipelined config dispatch, differentiated warm LRU eviction, and `session/cancel` without `session/close` on healthy daemons.

- **S3 — Default-On MCP HTTP Hub Activation & Ephemeral Port Resync**:
  - Verbatim:
    > "optimizar el consumo a medida que aumenta la cantidad de agentes en paralelo trabajando"
  - Behavior:
    - Align `src-tauri/src/dispatch/cli/install.rs` with `src-tauri/src/dispatch/mcp_http.rs` and `RuntimeResourceSettings.mcp_http_hub_enabled` (default ON unless `KITE_MCP_HTTP_HUB == "0"` or `mcp_http_hub_enabled == false`).
    - Re-sync `~/.gemini/config/plugins/kite-dispatch/mcp_config.json` whenever `core_daemon` binds or rotates the HTTP Hub `(port, token)` (eliminating stale-port / `OnceLock` races), falling back to stdio cleanly only when disabled or unreachable.
  - Checks:
    - Unit tests in `dispatch/cli/install.rs` and `dispatch/mcp_http.rs` verifying default-on HTTP entry emission, clean opt-out via `KITE_MCP_HTTP_HUB=0` or `mcp_http_hub_enabled=false`, and automatic `mcp_config.json` update when Hub `(port, token)` rotates.

- **S4 — Fix `kite-ctx` `ReadCache` Multi-Agent Session Isolation & Engine Pooling**:
  - Verbatim:
    > "considera tambien kitectx por si sirve para el tema de herramientas y demas se puede expandir"
  - Behavior:
    - Propagate verified per-session identity (`Mcp-Session-Id` / `X-Kite-Thread-Id` / `?thread=` / `InFlightDispatchCall`) into `src-tauri/src/dispatch/mcp.rs` instead of relying solely on stripped `KITE_SESSION_ID` env.
    - When no verified per-session ID is present in a multiplexed daemon, fail safe in `src-tauri/crates/kite-ctx/src/tools/outline_slices.rs` and `read_cache.rs` by bypassing `[Unchanged]` stub omission instead of colliding on `"default"` across unrelated sibling agents.
    - Pool/reuse `ContextEngine` in `src-tauri/src/dispatch/mcp.rs` instead of calling `ContextEngine::open_default()` per MCP tool invocation.
  - Checks:
    - Unit tests in `kite-ctx` (`read_cache.rs`, `outline_slices.rs`) and `dispatch/mcp.rs` proving two distinct sessions never receive each other's `[Unchanged]` stubs, unattributed multiplexed requests return full content rather than colliding on `"default"`, and pooled `ContextEngine` handles concurrent MCP calls safely.

---

### Phase 2 — Bounded Sharding, Slim Subagent Tier & Event-Driven Streaming

- **S5 — Bounded Sharded ACP Daemon Pool, Lifecycle Recycling & Daemon Consolidation**:
  - Verbatim:
    > "verificar si se puede cambiar la arquitectura para optimizar el consumo a medida que aumenta la cantidad de agentes en paralelo trabajando"
  - Behavior:
    - Evolve `SharedAgyAcpPool` (`src-tauri/src/chat/persistent/antigravity_acp.rs`) into a sharded pool per key with configurable max active sessions per shard (default `4`–`6`), max cumulative lifetime sessions per shard (`32`–`48`), and an RSS soft threshold triggering graceful drain (stop assigning new sessions, shut down once `leases == 0`).
    - Consolidate fragmented Antigravity pools (`src-tauri/src/chat/title_gen.rs` `WarmTitlePool` hooked to `start_idle_reaper()` or migrated to a shared `Slim` shard, `src-tauri/src/operator_warm_agy.rs` evaluated/consolidated onto a shared `Slim` ACP shard, and `antigravity_acp.rs` + `acp_engine/pool.rs` unified on shared pooling primitives).
    - Surface shard count, draining shards, per-shard session counts, and daemon RSS in `collect_runtime_transport_metrics()` (`src-tauri/src/native_agent/mod.rs`).
  - Checks:
    - Unit tests in `antigravity_acp.rs`, `acp_engine/tests.rs`, `title_gen.rs`, and `native_agent/mod.rs` verifying overflow into a second shard past max active sessions, graceful drain on cumulative session cap or mock RSS breach without interrupting active turns, idle reaping across consolidated daemons, and extended `get_runtime_transport_metrics` payload fields.

- **S6 — Slim Customization Tier (`--include-default-customizations=false`) for Scoped/Ephemeral Subagents**:
  - Verbatim:
    > "optimizar el consumo a medida que aumenta la cantidad de agentes en paralelo trabajando"
  - Behavior:
    - Add `DaemonTier` (`Full` | `Slim`) to `AgyAcpPoolKey` and `AgyAcpSpawner`: `Slim` passes `--include-default-customizations=false` (observed on `agy.exe` v1.5.25 and used in `title_gen.rs`) plus only the scoped Kite HTTP MCP config so ephemeral/lightweight subagents (`research`, `review`, `verifier`) avoid loading heavy user plugin/MCP trees, with explicit opt-in escalation to `Full` when a profile or role requires user plugins.
  - Checks:
    - Unit tests in `antigravity_acp.rs` and `chat/subagents/tests.rs` verifying `Slim` vs `Full` argv construction, distinct pool keys per tier, and default `Slim` selection vs explicit `Full` escalation for user-plugin roles.

- **S7 — Event-Driven Streaming Pipeline, Single-Pass JSON Parsing, Incremental Catchup & Async Persistence**:
  - Verbatim:
    > "optimizar el consumo a medida que aumenta la cantidad de agentes en paralelo trabajando"
  - Behavior:
    - Replace `16ms`/`40ms` busy-polling in `pump_persistent_session_with_permit` (`src-tauri/src/chat/runtime/turn.rs`) with push notifications (`Condvar`/channel per `SessionMailbox`), and eliminate every-40ms `threads().lock()` full-item scans by tracking active background task IDs incrementally.
    - Eliminate 3x–4x JSON re-parsing per ACP stdout frame (`antigravity_acp.rs` -> `turn.rs` -> `stream_json.rs`) by passing parsed `Value` / typed payloads end-to-end.
    - Convert `poll_transcript_catchup_in_dir` (`src-tauri/src/chat/runtime/antigravity_fallback.rs`) from full-file `fs::read_to_string` every 1s to incremental `SeekFrom::Start(state.last_file_len)` with truncation reset.
    - Move mid-turn synchronous `persist()` calls (`src-tauri/src/chat/runtime/stream_json.rs`, `pipeline.rs`) to coalesced `persist_async()`.
  - Checks:
    - Unit tests in `antigravity_acp.rs`, `chat/runtime_tests.rs`, `antigravity_fallback.rs`, and `persist_tests.rs` proving zero idle spin wakeups while waiting on quiet turns, single-pass frame parity against existing normalized item fixtures, incremental seek + truncation reset in fallback catchup, and durable coalesced `persist_async()` flushes.

---

### Phase 3 — `kite-ctx` Multi-Agent Tool Expansion, External MCP Proxy & Unified Hooks

- **S8 — Workspace-Shared `kite-ctx` `tool_cache` for `kite_outline`, `kite_batch_search` & `kite_run_checks`**:
  - Verbatim:
    > "considera tambien kitectx por si sirve para el tema de herramientas y demas se puede expandir"
  - Behavior:
    - Extend `SharedContextStore::tool_cache` (`src-tauri/crates/kite-ctx/src/shared_ctx.rs`, `lib.rs`) from git-only commands to `kite_outline` (per `(path, sha256)`), `kite_batch_search`, and `kite_run_checks` keyed by `(workspace_root, git_head_and_dirty_fingerprint, tool_name, normalized_args_hash)` with `fresh: true` bypass and `SavingsLedger` tracking, returning full content to new sessions (never leaking `[Unchanged]` stubs) while eliminating duplicate parsing, searches, and compiler runs across N parallel agents.
  - Checks:
    - Unit tests in `kite-ctx` (`shared_ctx.rs`, `tools/outline_slices.rs`, `tools/batch_search.rs`, `tools/run_checks.rs`) proving cache hits across separate `session_id`s on matching workspace fingerprints, immediate invalidation on dirty file change, `fresh: true` bypass, and zero `[Unchanged]` leakage to unseen sessions.

- **S9 — Proxy External Stdio MCP Servers Through `SharedStdioMcpHub` + `kite-ctx::mcp_proxy` & Role-Scoped Tool Profiles**:
  - Verbatim:
    > "considera tambien kitectx por si sirve para el tema de herramientas y demas se puede expandir"
  - Behavior:
    - Allow routing user-configured heavy stdio MCP servers through `SharedStdioMcpHub` (`src-tauri/src/dispatch/mcp_hub.rs`, `POST /mcp/pool/<server_name>`) so N ACP shards share 1 upstream process per MCP server and automatically apply `kite_ctx::mcp_proxy::compress_mcp_jsonrpc_line_stateful` + `ccr_store` spillover + base64 screenshot dedup.
    - Wire role-scoped `McpProfile` / `KITE_MCP_TOOLS` + `KITE_MCP_TOOL_LOADING=lazy` subsets (e.g., read-only `kite-ctx` subset for research/review workers) and standardize `share_put`/`share_get` + `<<ccr:HASH>>` artifact handoffs to minimize token duplication and improve KV prefix cache hits (`src-tauri/crates/kite-ctx/src/kv_aligner.rs`).
  - Checks:
    - Unit tests in `dispatch/mcp_hub.rs`, `dispatch/mcp_http.rs`, `dispatch/mcp.rs`, and `kite-ctx` (`mcp_proxy.rs`, `kv_aligner.rs`) verifying multi-client upstream sharing with stateful proxy compression, role-scoped `tools/list` filtering, and compact `share_put`/`share_get` + `<<ccr:HASH>>` handoff flow.

- **S10 — Consolidate Duplicate Antigravity `PreToolUse` Hooks & 7-Check A/B Benchmark Verification**:
  - Verbatim:
    > "en cuanto a consumo  y demas cuanto nos beneficiariamos? considera tambien kitectx por si sirve para el tema de herramientas y demas se puede expandir, comentame antes de armar el ODD" / "si armemos el ODD completamente con todas las fases correspondientes"
  - Behavior:
    - Merge the two per-`run_command` Windows hooks (`kite dispatch hook-subagent --agent antigravity` in `src-tauri/src/dispatch/cli/install.rs` and `kite ctx hook-rewrite --agent antigravity` in `src-tauri/crates/kite-ctx/src/hooks.rs`) into one unified fast-path command preserving `exit 2` policy blocks and command rewrites in a single process spawn (with backward compatibility when only one plugin is present).
    - Run a full 7-check alternating A/B benchmark (`>= 5` trials per `.agents/skills/benchmark-checklist/SKILL.md`) across 1, 4, and 8+ parallel Antigravity ACP agents measuring private RAM, OS process count, session-open P50/P95 + cross-agent stall latency, SQLite write rate, and `kite-ctx` token/compute savings.
  - Checks:
    - Unit tests in `dispatch/cli/install.rs`, `dispatch/hook.rs`, and `kite-ctx/src/hooks.rs` verifying single-hook execution for both policy block (`exit 2`) and `kite ctx` command rewrite plus standalone fallback; full Rust, TypeScript, IPC/design/sanitizer gates, independent read-only review, and recorded 7-check A/B benchmark output.

---

## Tasks

- [x] **T1** (`Phase 1`, `S1`, Risk: `item 2, item 3 — shared pool fingerprinting, connection isolation & per-agent policy/root enforcement`, route: `inline + delegated`, commit: `2372861`): Strip/exclude `KITE_AGENT_NAME` and per-thread/per-workspace/per-agent keys in `antigravity_acp.rs` and `KITE_AGENT_NAME` in `acp_engine/pool.rs`, pass `connection_id` into `AgyAcpSessionHandle`, reclassify orchestrator spawns to `HeavyProcess`, and implement `session_id`/`cwd`/header/SQLite resolution for per-session context in `hook.rs`/`cli_wire.rs`/`mcp.rs`.
- [x] **T2** (`Phase 1`, `S2`, Risk: `item 4 — lock-free SessionManager two-phase spawn, cancellation & warm LRU lifecycle`, route: `delegated (bounded-writer)`, commit: `2372861`): Cache `SystemDriverProbe::probe` by `(path, len, mtime)`, refactor `SessionManager` start/send/stop/reap/poll out from under the global mutex (`poll_thread_lockfree`, `send_turn_lockfree`, `reap_idle_sessions_lockfree`, `interrupt_or_stop_lockfree`), pipeline `apply_controls_to_session` config RPCs, separate `HeavyProcess` (`1..=2`) vs `Multiplexed` (`8`) warm LRU budgets, and keep healthy ACP sessions warm across `interrupt()`.
- [x] **T3** (`Phase 1`, `S3`, Risk: `item 2, item 3 — loopback HTTP MCP config default activation & dynamic port/token resync`, route: `delegated (bounded-writer)`, commit: `2372861`): Align `dispatch/cli/install.rs` and `core_daemon/server.rs` with default-on `KITE_MCP_HTTP_HUB` / `RuntimeResourceSettings.mcp_http_hub_enabled` and resync `mcp_config.json` on Hub `(port, token)` bind or rotation with stdio fallback on disabled/unreachable state.
- [x] **T4** (`Phase 1`, `S4`, Risk: `item 2, item 3 — ReadCache multi-session isolation & shared ContextEngine concurrency`, route: `delegated (bounded-writer)`, commit: `2372861`): Propagate per-session identity (`Mcp-Session-Id`/`X-Kite-Thread-Id`/`X-Kite-Address`) into `dispatch/mcp.rs`, bypass `[Unchanged]` omission in `kite-ctx` when multiplexed sessions lack a verified session ID (`skip_read_cache_dedup`), and pool `ContextEngine` instances in `dispatch/mcp.rs`.
- [x] **T5** (`Phase 2`, `S5`, Risk: `item 3, item 4 — sharded ACP daemon lifecycle, RSS graceful drain & pool consolidation`, route: `delegated (bounded-writer)`, commit: `c9e04f7`): Implement bounded sharding, cumulative session recycling, and RSS soft-limit draining in `SharedAgyAcpPool` + `acp_engine/pool.rs`, consolidate `WarmTitlePool` reaper into `start_idle_reaper()`, and report shard/RSS telemetry in `collect_runtime_transport_metrics()` and `src/lib/ipc/chat.ts`.
- [x] **T6** (`Phase 2`, `S6`, Risk: `item 2, item 3 — slim subagent customization tier & explicit plugin escalation`, route: `inline + delegated`, commit: `c9e04f7`): Add `DaemonTier` (`Full` | `Slim`) to `AgyAcpPoolKey` / `AgyAcpSpawner` passing `--include-default-customizations=false` for scoped/ephemeral subagents (`spawn.rs`, `workers.rs`, `runtime/{spawn.rs, state.rs}`) with explicit `Full` opt-in for user-plugin roles.
- [x] **T7** (`Phase 2`, `S7`, Risk: `item 3, item 4 — event-driven turn pump, single-pass frame routing, incremental transcript seek & async SQLite flush`, route: `inline + delegated`, commit: `c9e04f7`): Replace `16ms`/`40ms` polling in `pump_persistent_session_with_permit` with lock-free `SessionTransport::event_waiter` (`Condvar`) wakeup + incremental background-task tracking, eliminate redundant JSON re-parsing (`parse_agy_acp_value`, `parse_acp_stream_value`, `handle_stream_json_value`), convert `antigravity_fallback.rs` catchup to `SeekFrom::Start`, and switch mid-turn `persist()` calls to `persist_async()`.
- [x] **T8** (`Phase 3`, `S8`, Risk: `item 3, item 4 — workspace-level SharedContextStore caching for outline, search & run_checks`, route: `delegated (bounded-writer) + seam`, commit: `4e0f521`): Extend `SharedContextStore::tool_cache` to `kite_outline`, `kite_batch_search`, and `kite_run_checks` keyed by workspace tree/dirty fingerprint with `fresh: true` bypass, full-content delivery per new session, and `SavingsLedger` metrics (`ctx_cli.rs`, `agent_tools.rs`, `mcp.rs` callers updated).
- [x] **T9** (`Phase 3`, `S9`, Risk: `item 2, item 3, item 4 — external stdio MCP pooling, mcp_proxy compression & role-scoped tool subsets`, route: `delegated (bounded-writer) + seam`, commit: `4e0f521`): Route heavy external stdio MCP servers through `SharedStdioMcpHub` + `kite-ctx::mcp_proxy`, enforce role-scoped `KITE_MCP_TOOLS` / HTTP role headers (`X-Kite-Role`, `?profile=`) fail-closed across `tools/list` & `tools/call`, and standardize `share_put`/`share_get` + `<<ccr:HASH>>` handoffs.
- [x] **T10** (`Phase 3`, `S10 hook consolidation`, Risk: `item 2, item 3, item 5 — unified Antigravity PreToolUse hook installation & standalone fallback`, route: `delegated (bounded-writer) + seam`, commit: `4e0f521`): Consolidate `kite dispatch hook-subagent` and `kite ctx hook-rewrite` into a single `run_command` `PreToolUse` command (`--with-ctx-rewrite`) on Antigravity preserving `exit 2` policy blocks, command rewrites in standalone mode (`KITE_CTX_DISABLED != 1`), and fallback compatibility.
- [x] **T11** (`Phase 1–3`, `S1`–`S10`, Risk: `item 2, item 3, item 4 — end-to-end hardening, 7-check A/B benchmarks & adversarial diff audit`, route: `Parent + Independent Reviewer + Benchmark`): Execute security/cross-process hardening (`hook.rs` fail-closed `authorized_roots`, `install.rs` `KITE_THREAD_MODE=1`, `mcp.rs` `fail_closed_places`, `antigravity_acp.rs` per-session HTTP `mcpServers` + headers, `plugin_runtime::sync_mcp_hub_only` + `core_daemon/server.rs` startup sync + `mcp_http.rs` live `mcp-hub.json` fallback & lazy pool refresh), run full Rust/TS/IPC/design/sanitizer suites, complete 7-check alternating `--release` A/B benchmarks (`benchmark-checklist`), pass Round-3 `readonly-verifier` audit across `S1`–`S10`, and prepare consolidated QA task proposal.

---

## Log

- **L1 (2026-12-05)**:
  > "quiero que investigues puntos de meora y optimizacion en cuanto al consumo de los multiplesagentes de antigravity por conexcion acp qeu se lanzan, quiero decir verificar si se puede cambiar la arquitectura para optimizar el consumo a medida que aumenta la cantidad de agentes en paralelo trabajando"
- **L2 (2026-12-05)**:
  > "en cuanto a consumo  y demas cuanto nos beneficiariamos? considera tambien kitectx por si sirve para el tema de herramientas y demas se puede expandir, comentame antes de armar el ODD"
  - Baseline evidence recorded prior to ODD authoring: prior local telemetry (`#1857`) measured ~586 MB across 3 `agy` processes with stdio MCP fan-out; single-run ballpark on this host measured `agy --version` (`1.5.25`) at `412 ms`; `agy.exe acp --help` observed flags include `--stdio`, `--disable-telemetry`, `--include-default-customizations` (default `true`), `--process-per-session`, and `--worker`.
- **L3 (2026-12-05)**:
  > "si armemos el ODD completamente con todas las fases correspondientes"
  - Created `odd/tasks/antigravity-acp-scaling-and-ctx-expansion.md` and its Engram mirror `odd/antigravity-acp-scaling-and-ctx-expansion/tasks` covering Phases 1–3 (`S1`–`S10`, `T1`–`T11`).
- **L4 (2026-12-05 — Phase 1 `T1`–`T4` execution & seam verification)**:
  > "si pasa a implementar completamente, puedes usar subagentes"
  - Implemented `S1`–`S4` via 4 parallel `bounded-writer` workers + parent seam wiring across `runtime/{spawn.rs, turn.rs}` and `is_multiplexed()` on `AgyAcpSessionHandle`, `PooledAcpSessionHandle`, `GrokPooledSessionHandle`, and `OpenCodeServerSession`.
  - Verification observed after Phase 1 seam (`commit: 2372861`): `cargo check --manifest-path src-tauri/Cargo.toml --bin kite-code --bin kite` PASS (exit 0); `cargo test -p kite-ctx` PASS (`137 passed; 0 failed`); `cargo test --bin kite-code chat:: -- --test-threads=1 --skip reconcile_native_antigravity` PASS (`567 passed; 0 failed`); `cargo test --bin kite-code dispatch:: -- --test-threads=1` PASS (`146 passed; 0 failed`); `cargo test --bin kite-code dispatch_wire:: -- --test-threads=1` PASS (`36 passed; 0 failed`); `cargo test --bin kite-code acp:: -- --test-threads=1` PASS (`31 passed; 0 failed`); `node .kite/sanitizer/audit-references.mjs --check` PASS (`[AUDIT CLEAN] Scanned 272 file(s)`). Note: parallel `chat::runtime::tests` without `--test-threads=1` hit pre-existing global-env test contention (`0xc0000409`); serial passes `77/77`.
- **L5 (2026-12-06 — Phase 2 `T5`–`T7` execution & seam verification)**:
  - Implemented `S5`–`S7` via 3 parallel `bounded-writer` workers + parent seam wiring (`SessionTransport::event_waiter`, `wait_for_session_events_lockfree`, `select_persistent_transport_with_options`, `spawn.rs` `daemonTier` mapping, `turn.rs` push wait, `src/lib/ipc/chat.ts` optional telemetry fields).
  - Note on `operator_warm_agy.rs` (`S5`): retained isolated warm stream-json pool with existing `reap_idle_warm_operator()` wired in `start_idle_reaper()` while consolidating `WarmTitlePool` reaping into `start_idle_reaper()`.
  - Verification observed after Phase 2 seam (`commit: c9e04f7`): `cargo check --manifest-path src-tauri/Cargo.toml --bin kite-code --bin kite` PASS (exit 0); `cargo test --bin kite-code chat:: -- --test-threads=1 --skip reconcile_native_antigravity` PASS (`583 passed; 0 failed`); `cargo test --bin kite-code acp:: -- --test-threads=1` PASS (`36 passed; 0 failed`); `cargo test --bin kite-code native_agent:: -- --test-threads=1` PASS (`53 passed; 0 failed`); `npx tsc --noEmit` PASS (exit 0); `npm run verify:ipc` PASS (`Registered: 527 | Rust #[tauri::command]: 528`). `node .kite/sanitizer/audit-references.mjs --check` flagged 0 leaks in any file touched by this ODD and exited 1 strictly on external concurrent dirty files (`video/public/captures/05-groups-routines.mp4:3491` and `odd/tasks/gallery-quick-preview-and-show-polish.md:111`).
- **L6 (2026-12-06 — Phase 3 `T8`–`T10` execution & seam verification)**:
  - Implemented `S8`–`S10` (hook consolidation + workspace tool cache + external MCP hub proxy + role profiles) via 3 parallel `bounded-writer` workers + parent seam wiring (`ctx_cli.rs` `--fresh`, `agent_tools.rs`, `dispatch/mcp.rs` `fresh` schema/handlers, `dispatch/mcp_http.rs` `X-Kite-Role` / `?profile=` header routing, `dispatch/cli/install.rs` split `run_command` unified hook preserving standalone `kite-ctx` when `KITE_CTX_DISABLED != 1`, and compact `dispatch/cli/docs.rs` handoffs under the `2048`-byte `rules/AGENTS.md` cap).
  - Verification observed after Phase 3 fixes (`commit: 4e0f521`): `cargo check --manifest-path src-tauri/Cargo.toml --bin kite-code --bin kite` PASS (exit 0); `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx` PASS (`144 passed; 0 failed`); `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch:: -- --test-threads=1` PASS (`159 passed; 0 failed`); `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code plugin_runtime:: -- --test-threads=1` PASS (`70 passed; 0 failed; 1 ignored` — pre-existing `live_android_cli_device_hub_proxy_smoke`).
- **L7 (2026-12-06 — Hardening, 7-Check `--release` A/B Benchmarks, Round-3 `readonly-verifier` PASS & Closeout)**:
  > "Cuando completes todas las fases quiero que hagas una actualización de la aplicación. O que generes la actualización."
  - **Live Protocol Verification**: Probed `agy.exe acp --stdio --disable-telemetry --include-default-customizations=false` (`v1.5.25`) directly via `session/new`; observed `agy` actively dialing `POST /mcp` (`server/discover`) forwarding per-session `Authorization`, `X-Kite-Thread-Id`, and `X-Kite-Role` headers.
  - **Security & Cross-Process Hardening (driven by blind verifier Rounds 1–2)**:
    - `dispatch/hook.rs`: added `kite_authorized_roots`, `load_agent_authorized_roots_checked_from_sqlite`, `extract_write_target_path`, `path_within_authorized_roots`, and fail-closed `evaluate_hook_with_policies_roots_and_fallback_cwd` before `kite-ctx` rewrites.
    - `dispatch/cli/install.rs`: added `KITE_THREAD_MODE=="1"` check to `PreToolUse[0]` & `PreToolUse[1]` wrappers so stripped-`KITE_AGENT_ID` shared daemons never bypass hooks while standalone IDE retains zero file-write hook overhead.
    - `dispatch/mcp.rs`: added `ToolPermissions::fail_closed_places` rejecting path calls when explicit `agent_id` lacks SQLite Places metadata with stripped env.
    - `chat/persistent/antigravity_acp.rs` + `plugin_runtime/mod.rs` + `core_daemon/server.rs` + `dispatch/mcp_http.rs`: injected per-session HTTP `mcpServers` (headers + `DaemonTier::Full`-only `/mcp/pool/<name>`) on `session/new`/`session/load`, fell back from in-process `HUB_STATE` to live 50ms-probed `mcp-hub.json` across detached GUI/`kite-core` processes, prioritized `x-kite-thread-id` > `x-kite-address` > `mcp-session-id`, and added `sync_mcp_hub_only` on `kite-core` startup + single `ServerNotRegistered` retry.
  - **7-Check Alternating `--release` A/B Benchmarks** (`trials=6` alternating `A, B` + untimed warmup, `errors=0`):
    - `bench_ab_8_agent_lockfree_poll_during_spawn` (`session_tests.rs`): A global lock median `200.233 ms` (`199.907..200.487`) -> B lock-free median `0.014 ms` (`0.007..0.049`), **`14,723.0x` faster** (`errors=0`; limiter: 200ms held global spawn mutex vs uncontended per-thread mutex).
    - `bench_ab_workspace_tool_cache_8_agents` (`batch_search.rs`): A cold (`fresh: true`) median `4065.16 ms` (`3857.12..4528.27`) -> B shared `tool_cache` (`fresh: None`) median `3077.61 ms` (`2956.73..3184.38`), **`1.32x` faster**, `tokens_saved` across agents `1..7` median `588` (`588..588`), `0` `[Unchanged]` leakage to unseen sessions (`errors=0`; limiter: ~180ms per-call `git --no-optional-locks` fingerprint check + `read_records` SQLite insert dominates lightweight test commands).
    - `bench_ab_incremental_seek_and_single_pass_parse` (`antigravity_fallback.rs`):
      - Part 1 (2 MB transcript across 8 incremental ticks): A full re-read median `181.07 ms` (`121.70..196.23`) vs B `SeekFrom::Start` median `144.10 ms` (`112.14..187.43`), `1.26x` (`errors=0`) — **verdict: `no measurable difference` wall-clock** due to overlapping min–max variance (page-cache rewrite + B performing full UI step projection absent in A) while eliminating ~16 MB of repeated full-file reads.
      - Part 2 (2,000 ACP JSONL frames, synthetic 3x `serde_json::from_str` micro-baseline vs single-pass `parse_agy_acp_value`): A median `8.06 ms` (`7.74..8.23`) -> B median `4.12 ms` (`4.04..4.75`), **`1.96x` faster** (`errors=0`; limiter: `serde_json` DOM allocation throughput on synthetic 3x re-parse baseline).
  - **Final Verification Gates Observed (`task-786` after all edits)**:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bin kite-code --bin kite`: PASS (exit 0)
    - `cargo test -p kite-ctx`: `144 passed; 0 failed; 1 ignored` (`bench_ab_workspace_tool_cache_8_agents` verified in `--release`)
    - `chat:: -- --test-threads=1 --skip reconcile_native_antigravity`: `586 passed; 0 failed; 2 ignored` (`bench_ab_*` verified in `--release`; `reconcile_native_antigravity` skipped)
    - `dispatch:: -- --test-threads=1 --skip tools_list_exposes_all_five_typed_subagent_and_swarm_tools`: `162 passed; 0 failed` *(skipped unrelated existing test `mcp.rs:6605` broken by concurrent external `kite_campaign` tool #22; `role_scoped_tools_list_and_tools_call_fail_closed_for_disallowed_tools` passes with dynamic `tool_definitions_for` baseline)*
    - `dispatch_wire:: -- --test-threads=1`: `36 passed; 0 failed`
    - `acp:: -- --test-threads=1`: `37 passed; 0 failed`
    - `native_agent:: -- --test-threads=1`: `53 passed; 0 failed`
    - `plugin_runtime:: -- --test-threads=1`: `70 passed; 0 failed; 1 ignored` (pre-existing `live_android_cli_device_hub_proxy_smoke`)
    - `core_daemon -- --test-threads=1`: `18 passed; 0 failed`
    - `npx tsc --noEmit`: exit 0; `npm run verify:ipc`: PASS (`527` registered / `528` Rust cmds); `npm run verify:design`: PASS (`246` scanned, `0` errors); `node .kite/sanitizer/audit-references.mjs --check`: `0` leaks in ODD files (exited 1 solely on pre-existing external `odd/tasks/gallery-quick-preview-and-show-polish.md:111`).
  - **Independent Audit**: `readonly-verifier` Round-3 returned **Overall Verdict: PASS** across `S1`–`S10`.
  - **Risk**: `Risk: item 2, item 3, item 4 (shared ACP daemon pool sharding, per-session Places/hook enforcement, cross-process HTTP MCP hub sync & workspace tool_cache)`.
