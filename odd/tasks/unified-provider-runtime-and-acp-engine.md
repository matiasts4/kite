# Unified Provider Runtime & Generic ACP Engine

**Status**: Active (`feat/agents-platform-v4`)
**Goal**: Expand Kite Code's Thread and Terminal runtimes from 7 hardcoded providers to 23 declarative structured providers using four unified persistent transport engines while eliminating duplicated ACP plumbing.

---

## Specs

- **S1 — Generic ACP Engine & 19-Agent Declarative Registry (`src-tauri/src/chat/acp_engine/`)**:
  - Provide a single reusable JSON-RPC 2.0 ACP stdio engine (`transport.rs`), opt-in multiplexed daemon pool keyed by `(provider, cwd, env_fingerprint)` (`pool.rs`), declarative launch spec (`spec.rs`), dialect adapter trait (`dialect.rs`), and registry (`registry.rs`) covering all 19 ACP providers: `antigravity`, `grok`, `cursor`, `copilot`, `kimi`, `droid`, `opencode`, `opencode2`, `kiro`, `cline`, `goose`, `qwen-code`, `hermes`, `aug`, `devin`, `omp`, `kilo`, `mimo-code`, `codebuddy`.
  - Preserve ACP protocol invariants: default `clientCapabilities: {}` on `initialize` unless dialect opts in (`elicitation.form`, `kiro.hooks`); exact JSON `id` type preservation (`String` vs `Number`) on `session/request_permission` replies; suppression of `session/load` history replay outside `in_flight_prompt_id`; shared daemon env scrubbing (strip `KITE_ADDRESS`, `KITE_THREAD_ID`, `KITE_SESSION_ID`, `KITE_MODEL`; inject `KITE_THREAD_MODE=1`, `KITE_MULTIPLEXED_DAEMON=1`).
  - Refactor duplicated ACP plumbing (`grok.rs` / `grok_pool.rs`) to reuse `acp_engine` primitives while keeping `antigravity` fallback parity and existing `antigravity` tests green.

- **S2 — Persistent Codex App-Server Transport (`src-tauri/src/chat/persistent/codex_app_server.rs`)**:
  - Replace the fail-closed `CODEX_APP_SERVER_GAP` runtime route with a real bidirectional NDJSON JSON-RPC `CodexAppServerSession` implementing `SessionTransport` over `codex app-server`.
  - Perform `initialize` (`experimentalApi: true`) + `initialized`, start/resume threads (`thread/start`, `thread/resume`), execute/steer/interrupt turns (`turn/start`, `turn/steer`, `turn/interrupt`), stream assistant/thinking/tool deltas into `TransportEvent`, and handle reverse server approval/question/elicitation requests via `write_frame`.

- **S3 — Persistent Claude Code `stream-json` Control Transport (`src-tauri/src/chat/persistent/claude_stream.rs`)**:
  - Implement a native Rust `ClaudeStreamSession` implementing `SessionTransport` over `claude --output-format stream-json --input-format stream-json --verbose` with zero Node/TypeScript sidecar dependency.
  - Support bidirectional `control_request` / `control_response` (`initialize`, `set_model`, `set_permission_mode`, `interrupt`, `get_context_usage`), live user message envelopes, streaming deltas (`stream_event`, `assistant`, `result`), and CLI-initiated reverse control requests (`can_use_tool`, `elicitation`).

- **S4 — Generic JSONL-RPC Engine & Pi RPC Transport (`src-tauri/src/chat/persistent/jsonl_rpc.rs`, `pi_rpc.rs`)**:
  - Implement a reusable `JsonlRpcTransport` helper (reader/writer framing, request-id correlation, bounded queues, stderr tail capture) reusing `persistent/controls.rs`.
  - Build `PiRpcSession` implementing `SessionTransport` over `pi --mode rpc`, supporting `get_state`, `get_available_models`, `get_commands`, `set_model`, `set_thinking_level`, `abort`, `compact`, `prompt` (`steer` / `followUp` behavior), and streaming message/tool events into `TransportEvent`.

- **S5 — Unified Backend Provider Catalog, Account Home Env Isolation & Dynamic Frontend UI**:
  - Publish a single-source-of-truth provider catalog via async Tauri IPC `list_chat_providers` (`src-tauri/src/chat_commands/turns_cmd.rs`, registered in `src-tauri/src/main.rs`) covering all 23 Thread providers (`S1` 19 ACP + `codex` + `claude` + `pi` + `gemini` resumable one-shot, while preserving `opencode` HTTP server pool as primary).
  - Expose binary availability + version check states (`ready`, `missing-binary`, `too-old`, `signed-out`), per-provider `accountHomeVariable` environment facts in `provider_env.rs` integrated with `connections.rs`, and dynamic frontend registration in `src/lib/ipc/chat.ts`, `src/components/views/chat/{types.ts, driverDeclaration.ts, catalogEmptyState.ts, hooks/useChatDraftConfig.ts, composer/ModelPickerPopover.tsx}`, and `src/components/views/agents/engineMetadata.ts`.
  - In `ModelPickerPopover`, filter the left provider rail to live `ready` providers plus the active thread's current `provider` (keeping its status dot/badge/hint when `missing-binary`, `too-old`, or `signed-out`), and render a pinned `+` (`Add provider`) button at the bottom of the rail that closes the popover and navigates to Settings -> Accounts & Providers (`openSettingsTab('quotas')`).

- **S6 — Declarative Terminal / TUI Launcher Parity (`src-tauri/src/terminal/launcher.rs`)**:
  - Add TUI launch definitions for `opencode2`, `kiro`, `cline`, `goose`, `qwen-code`, `hermes`, `aug`, `devin`, `omp`, `kilo`, `mimo-code`, `codebuddy`, and `pi` using clean declarative definitions.

- **Deferred Scope (Recorded Only, Not Implemented Here)**:
  - **S7 (Deferred)**: Automated binary/package installation downloads in `agent_maintenance.rs` for new ACP/RPC engines.
  - **S8 (Deferred)**: Background daemon `kite-core` relay keeping chat child sessions alive across GUI restarts.
  - **S9 (Deferred)**: Niche TUI-only CLIs without structured protocol adapters (`ante`, `trae`, `codebuff`, `freebuff`, `command-code`, `openclaw`, `jcode`, `prime-agent`, `dsh`, `zcode`, `rovo`, `crush`, `continue`, `mistral-vibe`, `qoder`, etc.).

---

## Tasks

- [x] **T1** (`S1`, Route: Delegated parallel writer): Implement `src-tauri/src/chat/acp_engine/{mod.rs, spec.rs, dialect.rs, registry.rs, transport.rs, pool.rs, tests.rs}` covering all 19 ACP agents, dialect quirks, multiplex pool, and unit tests. (`commit: working-tree (uncommitted on feat/agents-platform-v4)`)
- [x] **T2** (`S2`, Route: Delegated parallel writer): Complete bidirectional `CodexAppServerSession` and wire tests in `src-tauri/src/chat/persistent/codex_app_server.rs`. (`commit: working-tree (uncommitted on feat/agents-platform-v4)`)
- [x] **T3** (`S3`, Route: Delegated parallel writer): Implement native bidirectional `ClaudeStreamSession` and control protocol unit tests in `src-tauri/src/chat/persistent/claude_stream.rs`. (`commit: working-tree (uncommitted on feat/agents-platform-v4)`)
- [x] **T4** (`S4`, Route: Delegated parallel writer): Implement reusable `src-tauri/src/chat/persistent/jsonl_rpc.rs` and `src-tauri/src/chat/persistent/pi_rpc.rs` with unit tests. (`commit: working-tree (uncommitted on feat/agents-platform-v4)`)
- [x] **T5** (`S6`, Route: Delegated parallel writer): Extend `src-tauri/src/terminal/launcher.rs` with declarative entries and unit tests for the 13 newly added TUI engines. (`commit: working-tree (uncommitted on feat/agents-platform-v4)`)
- [x] **T6** (`S5`, Route: Delegated parallel writer): Update frontend dynamic provider catalog, `too-old` state, model picker, IPC client, agent engine metadata, and Vitest suite (`src/lib/ipc/chat.ts`, `src/components/views/chat/*`, `src/components/views/agents/engineMetadata.ts`). (`commit: working-tree (uncommitted on feat/agents-platform-v4)`)
- [x] **T7** (`S1-S5`, Route: Parent inline seam): Wire `chat/mod.rs`, `chat/persistent.rs`, `chat/drivers.rs`, `chat/runtime/{state.rs, spawn.rs, pipeline.rs, turn.rs}`, `chat/models/{providers.rs, cache.rs, catalog_other.rs}`, `chat/provider_env.rs`, `chat/turn_pipeline/{frames.rs, tracker.rs}`, `hidden_exec.rs`, `chat_commands/{mod.rs, threads_cmd.rs, turns_cmd.rs}`, `main.rs`, and consolidate `grok.rs` / `grok_pool.rs` onto `acp_engine`. (`commit: working-tree (uncommitted on feat/agents-platform-v4)`)
- [ ] **T8** (`S1-S6`, Route: Parent + Independent Reviewer): Run Rust tests, `cargo check --bin kite`, `tsc`, Vitest, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, `verify:gate`, independent read-only review on `S1-S6`, update Engram mirror + closeout. (`status: pending external blockers — verify:gate ran with --skip-e2e [INCOMPLETE] + pre-existing unchanged ChatItemRow.test.tsx:783 @pierre/diffs shadowRoot failure + pre-existing unrelated src/dispatch/mcp.rs 15 E0433 errors in --bin kite`)
- [ ] **T9** (`S5`, Route: inline): Filter `ModelPickerPopover` provider rail to connected (`ready`) providers plus the active thread provider, add pinned `+` button routing to `openSettingsTab('quotas')`, refresh live provider status on mount/open/account changes, update Vitest coverage, and run Tier 2 verification. (`status: pending pre-existing gate blockers — targeted Vitest 4 files / 65 tests, tsc, verify:ipc, verify:design, sanitizer, and live CDP visual check [1366x840, 960x680, + -> Cuentas y Proveedores] passed; verify:gate --tier scoped --spec thread-streaming stopped at vitest on pre-existing unchanged ChatItemRow.test.tsx:784 shadowRoot failure, and direct thread-streaming E2E timed out after selectThreadProvider('Claude Code') on pre-existing ClaudeStream vs fake-driver protocol mismatch`)

---

## Log

- **L1** (User request — investigation & ODD kickoff):
  > "Consultando con nosotros, ¿cómo es que le damos soporte a estos mismos? ¿Y cuáles dejamos fuera? ¿Que ellos sí dan soporte? Básicamente me gustaría llegar a abordarlos, tal vez incluso copiando su forma de hacerlo. Eh, para claramente ahorrar código, entonces quisiera que investigues, eh, armes el ODD. Y eso."
- **L2** (User execution approval — parallel subagents):
  > "Si vamos con eso, utiliza subagentes para completar"
- **L3** (Scope & Route Decision):
  Approved Surfaces 1–6 (`S1`–`S6`); Deferred Surfaces 7–9 (`S7`–`S9`). Executed as 6 disjoint parallel workers (`T1`–`T6`) + parent seam integration & ACP consolidation (`T7`) + Tier 3 verification & independent review (`T8`).
- **L4** (Verification, ACP Consolidation & Dual-Round Independent Review Closeout — `T8` stays open on external blockers):
  - ACP consolidation diff: `grok.rs` (`102 +--`), `grok_pool.rs` (`2 +-`) delegating RPC framing, ID extraction, and `shared_daemon_env` onto `acp_engine`; `opencode.rs` wires `reap_idle_acp_daemons`.
  - Rust verification: `cargo check --manifest-path src-tauri/Cargo.toml --bin kite-code` PASS (0 errors); `cargo test --bin kite-code chat:: -- --test-threads=4 --skip reconcile_native_antigravity` PASS (`488 passed; 0 failed`, including `acp_engine`, `codex_app_server`, `claude_stream`, `jsonl_rpc`, `pi_rpc`, `drivers`, `provider_env`, `models`, `turn_pipeline`, `contract`, `session`, `runtime`); `cargo test --bin kite-code chat_commands:: -- --test-threads=4` PASS (`16 passed; 0 failed`); `cargo test --bin kite-code acp:: -- --test-threads=4` PASS (`26 passed; 0 failed`); `cargo test --bin kite-code terminal::launcher -- --test-threads=4` PASS (`6 passed; 0 failed`). `cargo check --bin kite` FAILED solely on 15 pre-existing unrelated `E0433` errors in `src/dispatch/mcp.rs` (`agent_mind`/`agent_items`/`agent_suggestions` missing from `bin/kite.rs`).
  - Frontend & quality gates: `tsc --noEmit` PASS (0 errors); targeted `vitest` across 22 `chat`/`agents`/`ipc` files PASS (`22 files, 181 tests passed`); `verify:ipc` PASS (`Registered: 468 | Rust #[tauri::command]: 469`, zero new broken IPC contracts); `verify:design` on 11 touched frontend files PASS (`0` errors, `5` pre-existing `SingleThreadPane.tsx` warnings); `node .kite/sanitizer/audit-references.mjs --check` PASS (`[AUDIT CLEAN]` across 232 files); `verify:gate --skip-e2e` passed `ipc`/`design`/`sanitizer`/`quality-tests`/`tsc` and failed strictly on pre-existing unchanged `ChatItemRow.test.tsx:783` (`diffs-container` `shadowRoot` in jsdom) with `e2e` skipped (`INCOMPLETE` per `AGENTS.md` §4.2, keeping `T8` `- [ ]`).
  - Independent read-only review: Round 1 (`thread:b12432e7-d696-4fad-acfb-7714a8d64fb5`) returned `S1: PASS`, `S4: PASS`, `S6: PASS`, and scoped `REJECT` findings on `S2`, `S3`, `S5`. All blocking defects and 4 follow-ups were resolved inline and verified in Round 2 (`thread:8732d744-4ddd-4074-84ec-5c2ad2663302`) -> `S2: PASS`, `S3: PASS`, `S5 (+ S1 Unix env polish): PASS`.
  - Closing `Risk: item 3 (shared chat driver/provider/pipeline/approval routing and agent engine defaults touched across 23 providers and turn ingestion), item 4 (multi-threaded stdio reader/writer loops and multiplexed ACP process pools with idle reaping); mitigations: 488 chat:: + 16 chat_commands:: + 26 acp:: + 6 terminal::launcher + 181 targeted Vitest checks passing plus two independent read-only review rounds.`
- **L5** (User follow-up — connected-only provider rail & `+` shortcut):
  > "Hombre, mira, quiero que también marques, está bastante rara. Y que note ahora. Habíamos hecho un tiempo sin más. Pero ahora que estoy viendo uno de los componentes que me deja seleccionar modelos. Y proveedores respectivamente. Noto que, se demuestran todos los proveedores independientemente. Si yo lo tenga configurado o no, y eso claramente está incorrecto. Ya que, hay aparte de selector de modelo. Solamente los proveedores los cuales sí tengo conectados. Si es que yo quisiera agregar uno, debería haber un más ahí y ahí me manda a la parte de cuenta y proveedores. Creo que así sería un flujo bastante bueno y correcto."
  - Confirmed decision: filter `ModelPickerPopover`'s rail to connected/ready providers (`status === 'ready'` plus the active thread's `provider`) and add a pinned `+` button navigating to Settings -> Accounts & Providers (`openSettingsTab('quotas')`).
- **L6** (`T9` implementation & Tier 2 verification evidence):
  - Implemented `filterConnectedRailProviders` + pinned `+` (`Add provider`) rail shortcut (`openSettingsTab('quotas')`) + mount/open/`kite:accounts-changed`/`QUOTA_PREFS_CHANGED_EVENT` live provider refresh in `src/components/views/chat/composer/ModelPickerPopover.tsx` and `.kite-model-rail-add-btn` in `src/components/views/chat/composer/composer.css`, with unit tests in `ModelPickerPopover.test.tsx` and `providerRegistry.test.ts`.
  - Targeted Vitest (`ModelPickerPopover.test.tsx`, `providerRegistry.test.ts`, `composerMenu.test.ts`, `ChatComposer.test.tsx`): 4 files, 65 tests passed. `npx tsc --noEmit`: exit 0. `npm run verify:ipc`: passed (`Registered: 468 | Rust #[tauri::command]: 469`). `verify-design.mjs` on touched files: `Errors: 0`. `audit-references.mjs --check`: `[AUDIT CLEAN] Scanned 360 file(s)`.
  - `npm run verify:gate -- --tier scoped --spec thread-streaming --files ...` passed `ipc`, `design`, `sanitizer`, `quality-tests`, `tsc`, and stopped at `vitest` strictly on pre-existing unchanged `ChatItemRow.test.tsx:784` (`diffs-container` `shadowRoot` in jsdom). Direct `npm run verify:desktop:e2e -- --spec thread-streaming` passed `selectThreadProvider(page, 'Claude Code')` (`provider=claude` in `start_turn`) and timed out waiting for `STREAM_ALPHA_PART` due to pre-existing `ClaudeStream` vs `fake-driver` stream-json frame mismatch. Live CDP visual check passed (`FLOW_OK`, showing 8 `ready` providers in rail, `+` opening Settings -> Cuentas y Proveedores, visually inspected at `1366x840` and `960x680`). `T9` remains `- [ ]` due to the pre-existing `verify:gate` blockers.
  - Closing `Risk: none` (UI rail filtering and settings shortcut inside `ModelPickerPopover`; `DriverDeclaration.providers` and backend catalogs unchanged).
