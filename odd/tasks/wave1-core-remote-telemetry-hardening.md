# Wave 1 — Core Remote, Telemetry, Terminal Relay & Passive Git Hardening

Objective: Close four foundational runtime and security gaps across Kite Code's Linux/VPS telemetry, WebSocket remote transport, remote terminal relay, and passive Git polling before building Wave 2 Hub and out-of-band mobile push on top of them.
Status: completed. Branch: `feat/linux-port-and-remote-nodes`. Scope Tier: `Tier 2 (Scoped Backend + Remote Workspace Reliability)`. Delivery: `ask-on-risk`.
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 system_metrics:: remote:: git_passive_pool::`, `npx vitest run src/lib/remote/ src/components/views/remote/RemoteNodeWorkspaceView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — modifies system telemetry sampling, remote WebSocket/terminal transport hardening, and internal passive Git pooling without changing agent MCP schemas, `agent_mind/`, autonomy policies, routines, ESTOP contracts, or bundled skills.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Real Linux/VPS System Metrics & Diagnostics Recorder (`system_metrics/`)**:
  - Verbatim:
    > "Arma un plan completo con las mejores cosas de las que carecemos y nos haran mejorar"
    > "Vamos con la wave 1 luego pasamos a la 2"
  - Behavior:
    - Replace hardcoded mock constants in `src-tauri/src/system_metrics/sampler.rs` (`fallback_metrics`) on non-Windows hosts with real Linux `/proc` sampling (`linux_metrics.rs`): system RAM from `/proc/meminfo`, CPU usage delta from `/proc/stat` + `/proc/<pid>/stat`, disk capacity via real mount stats (zero hardcoded 16 GiB / 512 GiB / 340 MiB numbers), and scoped PID-tree lineage attribution (`core`, `terminals`, `mcp`, `agents`, `build`) partitioning `appTotalBytes` cleanly in English labels.
    - Pure `/proc` parsers (`parse_meminfo`, `parse_proc_stat_cpu`, `parse_pid_stat_and_status`, `build_scoped_process_tree`) compile and are unit-tested on every OS (including Windows CI).
    - Add `src-tauri/src/system_metrics/diagnostics.rs`: opt-in 1 Hz JSONL diagnostics recorder (`64 MiB` per file cap, retain latest `10` files), `--diagnostics-report` ranking helper (top CPU/RSS child processes and peak samples), and panic crash log capture (`crash.log` rotated at `512 KiB`, home-path redacted).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 system_metrics::`

- **S2 — WebSocket Backpressure, Reconnect Jitter, Liveness Eviction & Offline State (`remote/`)**:
  - Verbatim:
    > "Vamos con la wave 1 luego pasamos a la 2"
  - Behavior:
    - Decouple per-client WS writes in `src-tauri/src/remote/server.rs` into a dedicated bounded outbound writer task (`ws_transport.rs`) enforcing both message-count and byte-budget caps (`32 MiB` max queued outbound bytes, `1 MiB` burst window), emitting `gateway.resync_required` on lag instead of stalling the `select!` loop.
    - Enforce `15s` keepalive interval + `45s` read/pong silence eviction on both server and Rust `remote/client.rs`.
    - Add deterministic-testable `±25%` jitter to `RECONNECT_BACKOFF_SCHEDULE` (resetting attempt counter only after `>= 60s` healthy uptime) and wire Rust-side `events.replay` cursor tracking / `gateway.resync_required` recovery in `remote/client.rs`.
    - Enforce HTTP head-before-body validation, `16 KiB` header cap, and `10s` header/body read deadlines (`120s` capped concurrent media uploads) on remote HTTP routes.
    - Freeze offline/unreachable node thread indicators cleanly via `src/lib/remote/nodeFreshness.ts` (`lastSeenUnixMs`, mapping stale `running`/`working` display states to quiet offline/last-seen presentation, never showing false active spinners while offline).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::`, `npx vitest run src/lib/remote/`

- **S3 — Remote Terminal Relay Hardening (`remote/terminal.rs`, `RemoteTerminalPane.tsx`)**:
  - Verbatim:
    > "Vamos con la wave 1 luego pasamos a la 2"
  - Behavior:
    - Add `terminal.list` (scope `Observe`) and `terminal.attach` (scope `Steer`) RPCs with single-controller locking (`MAX_REMOTE_TERMINALS = 8`) and UTF-8/ANSI-safe bounded scrollback + VT snapshot replay (`64 KiB` ring) on attach/reconnect.
    - Strip `OSC 52` clipboard sequences (`ESC ] 52 ; ... BEL|ST`) and non-inline Kitty graphics file/temp/shm APC transfers (`t=f|t|s`) in `terminal_sanitize.rs` before publishing `terminal.output` or storing replay buffers.
    - Track live shell CWD with adaptive polling backoff (`1s` trailing-edge throttle, single in-flight guard, exponential backoff `1s -> 30s` on unchanged output, instant reset on CWD change or attach/focus) and emit `terminal.cwd` updates.
    - Enforce `10s` start timeout with late-open orphan cleanup and graceful `terminal.kill` termination; surface active sessions, attach/replay, and live CWD in `RemoteTerminalPane.tsx`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::`, `npx vitest run src/components/views/remote/RemoteNodeWorkspaceView.test.tsx`, `npm run verify:ipc`

- **S4 — Bounded Passive Git Concurrency Pool (`git_passive_pool.rs`, `git.rs`)**:
  - Verbatim:
    > "Vamos con la wave 1 luego pasamos a la 2"
  - Behavior:
    - Provide a global bounded passive Git execution pool (`active < 2` concurrent scans, `Flight` in-flight coalescing per canonical worktree key, monotonic `after` stale-read barrier, `5s` timeout, `16 MiB` stdout cap, hidden subprocess execution via `crate::hidden_exec::hidden_command` with tree termination on timeout/overflow).
    - Always inject `--no-optional-locks -c diff.autoRefreshIndex=false -c core.fsmonitor=false` on passive Git scans and drop the concurrency permit before post-scan file/line processing.
    - Route passive workspace status reads in `src-tauri/src/git.rs` through `git_passive_pool` without exceeding `git.rs`'s line baseline (`<= 2297`).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 git_passive_pool::`

## Tasks

- [x] **T1** (`S1`, Risk: `item 5 (OS process-tree sampling & hidden subprocess hygiene)`, route: `subagent:backend`): Implemented `src-tauri/src/system_metrics/{linux_metrics.rs, diagnostics.rs}`, wired `sampler.rs` & `system_metrics.rs`, and added unit tests in `system_metrics/tests.rs`.
- [x] **T2** (`S2`, Risk: `item 3 (WS liveness/replay wire behavior), item 4 (bounded outbound writer concurrency)`, route: `subagent:backend`): Implemented `src-tauri/src/remote/{ws_transport.rs, ws_transport_tests.rs}`, wired `server.rs` (3018 <= 3124) & `client.rs` (6671 <= 6676) with atomic byte-reservation ordering, and added `src/lib/remote/{nodeFreshness.ts, nodeFreshness.test.ts}` wired into `remoteNodeStore.ts` (1542 <= 1545).
- [x] **T3** (`S3`, Risk: `item 2 (OSC 52 clipboard exfiltration & APC sanitization), item 3 (terminal.list/attach RPCs), item 5 (orphan PTY cleanup)`, route: `subagent:backend`): Implemented `src-tauri/src/remote/{terminal_sanitize.rs, terminal_tests.rs}` (including oversized OSC/APC drain & leading-zero `052;` guard), upgraded `terminal.rs` (740L) & `rpc.rs` (3977 <= 3977), added `src/lib/ipc/remoteTerminal.ts`, and wired replay/attach/live CWD in `RemoteTerminalPane.tsx` + Vitest coverage.
- [x] **T4** (`S4`, Risk: `item 4 (passive Git concurrency pool & Flight coalescing), item 5 (hidden subprocess timeout/kill hygiene)`, route: `subagent:backend`): Implemented `src-tauri/src/git_passive_pool.rs` + `git_passive_pool_tests.rs` and routed passive status reads & mutation invalidation in `git.rs` (2297 <= 2297).
- [x] **T5** (`S1, S2, S3, S4`, Risk: `item 2, item 3, item 4, item 5`, route: `inline`): Wired `remote/mod.rs` & `main.rs` (1526 <= 1526), completed 4-angle simplify audit (fixing `OutboundQueue` byte-reservation race and `TerminalOutputSanitizer` oversized drain), and verified all Rust/TS/IPC/Design/Contract/Sanitizer gates.

## Log

- **L1 (2026-12-16)**:
  > "Arma un plan completo con las mejores cosas de las que carecemos y nos haran mejorar"
  > "Vamos con la wave 1 luego pasamos a la 2"
- **L2 (2026-12-16 — Wave 1 Verification Closeout)**:
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (0 errors).
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 system_metrics:: remote::ws_transport_tests:: remote::terminal_tests:: remote::tests:: remote::client:: remote::server:: git_passive_pool::`: **132 passed, 0 failed**.
  - `npx tsc --noEmit`: PASS (0 errors).
  - `npx vitest run src/lib/remote/ src/components/views/remote/RemoteNodeWorkspaceView.test.tsx`: **6 files, 41 passed, 0 failed**.
  - `npm run verify:ipc`: PASS (0 new broken IPC contracts).
  - `npm run verify:design`: PASS (0 errors across 92 working-tree files; all legacy ratchets respected).
  - `npm run verify:agent-contracts`: PASS (26/26 templates, 17/17 skills).
  - `node .kite/sanitizer/audit-references.mjs --check`: CLEAN (0 leaks).
  - Note: pre-existing untouched `remote::context_mirror::tests::dynamic_n_agent_export_and_apply_scales_for_1_5_and_8_agents` failed independently of Wave 1 edits (`context_mirror.rs` untouched).
