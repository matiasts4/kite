# Persistent Session Liveness & Mid-Turn Invalidation Guard

Objective: Eliminate infinite `"running"`/`"working"` chat turns whenever a persistent provider session is invalidated, stopped, reaped, replaced, or dies silently mid-turn across all providers.
Branch: detached HEAD (`b207e26`). Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::session:: chat::runtime::session_liveness:: chat::threads::tests::configure_thread_` + `npm run verify:ipc` + `npm run verify:design` + `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — does not alter agent MCP tools, prompt compilation (`agent_mind/`), autonomy/tool policies, routines, ESTOP, or core agent skills.
Does not change protected zones (full-height 3-column shell chrome or bottom `StatusBar`).

## Specs

- **S1 — Authoritative Session Liveness & Non-Silent Poll Failure**:
  - Verbatim:
    > "Corregir a nivel general para que no pasen más ese tipo de errores, porque son errores graves."
  - Behavior:
    1. `SessionManager` exposes `poll_thread_state_lockfree` returning `Result<SessionPollSnapshot, SessionError>` with drained events, handles, `SessionState`, `generation`, `spawn_count`, `transport_alive`, and `replaced` without holding `Mutex<SessionManager>` across transport I/O. Existing `poll_thread_lockfree` remains API-compatible.
    2. `pump_persistent_session` NEVER swallows `Err(SessionError::NotAttached(_))` with `.unwrap_or_default()`.
    3. Whenever the polled session is detached (`NotAttached`), replaced by a newer generation, transitioned to a terminal/inactive state (`Closed`, `Interrupted`, `Failed`, `Reaped`, `Resumable`, or persistently `Idle`/`Completed` with no remaining events), or its backing transport dies silently without emitting `Exit`/`TurnEnded`, `pump_persistent_session` detects it deterministically, runs read-only Antigravity exit catchup where applicable, and settles the `TurnRun` cleanly instead of looping forever.
  - Checks: Scoped Cargo unit tests in `chat::session::liveness` and `chat::runtime::session_liveness` covering `NotAttached`, `Closed`/`Interrupted`/`Failed`/`Reaped`, generation replacement, silent `Idle`/`Completed`, and silent transport death.

- **S2 — Lock-Free Mid-Turn Session Invalidation & Active Turn Settlement**:
  - Verbatim:
    > "Corregir a nivel general para que no pasen más ese tipo de errores, porque son errores graves."
  - Behavior:
    1. `invalidate_session_lockfree` removes `thread_id` from `SessionManager` under a short map lock, sets a lock-free `invalidated` atomic flag on the session BEFORE blocking on the per-session mutex, and stops the transport without holding `Mutex<SessionManager>`.
    2. `send_turn_lockfree_with_delivery` checks `session.replaced || session.invalidated` AFTER `ensure_started_for_turn_locked` and BEFORE `write_turn_only_locked`, aborting without writing `session/prompt` (and returning `LockfreeSendError::Turn`, never falling through to a one-shot process spawn).
    3. `configure_thread` (`freshContext`, provider switch, workspace switch) and `dispatch_wire` `set_thread_workspace` (`wd_changed`) use `invalidate_thread_session_and_settle_active_run` so any active `TurnRun` is cleanly settled out of `"running"` rather than orphaned, and `spawn.rs` exits immediately if `run_id` was closed/finished while `session/load` was in flight.
  - Checks: Concurrency regression test simulating slow `session/load` raced with concurrent `invalidate_session_lockfree` / `configure_thread`, asserting zero orphaned `"running"` status, zero wasted `write_turn`, and zero `SessionManager` lock starvation.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 4 (Concurrency — session lock ordering and mid-turn invalidation race)`): Add `src-tauri/src/chat/session/liveness.rs` (`SessionPollSnapshot`, `poll_thread_state_lockfree`, `invalidate_session_lockfree`) + atomic `invalidated` guard in `send_turn_lockfree_with_delivery`, verified RED -> GREEN with unit & concurrency tests.
- [x] **T2** (`S1`, `S2`, Risk: `item 4 (Concurrency — pump settlement and active run teardown)`): Add `src-tauri/src/chat/runtime/session_liveness.rs` (`PumpLivenessTracker`, `LivenessAction`, `invalidate_thread_session_and_settle_active_run`) and wire into `turn.rs`, `spawn.rs`, `threads.rs`, and `dispatch_wire/server.rs`, respecting `max-file-lines` caps, verified RED -> GREEN.
- [x] **T3** (`S1`, `S2`, Risk: `none`): Run scoped Cargo test suites, `npm run verify:ipc`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check`, then close ODD and mirror state to memory.

## Log

- **L1 (2026-12-18)**:
  > "Mira, actualmente hay dos, tres apps importantes, o bueno, hay más realmente, pero hay dos que son específicos de ciertas tareas de creación de juegos. Uno es Nike Code, y el otro, ContraBlock. Creo que Nigth court está o sea, no sé si está trabajando, porque me dice \"working\" hace 225 minutos, y no veo ningún historial de acciones. Entonces, es muy probable que no haya trabajado en todo ese tiempo, o no se esté sincronizando correctamente."
  Forensic trace confirmed Night Court (`afecd34f`) was idle since `08:05:09`; on `11:25:20` `"continua"` took 7.35s in `session/load`, then `0.57ms` after `session/prompt` a mid-turn `configure_thread` -> `invalidate_session` killed the session and cleared `providerSessionId = null` while leaving the `TurnRun` alive; `pump_persistent_session` swallowed `Err(NotAttached)` via `.unwrap_or_default()` and spun indefinitely.
- **L2 (2026-12-18)**:
  > "Okey, a ver, la idea es, primero que nada. Yo ahora actuaré y intentaré mandarle más mensajes si es que lo reanuda, estaré pendiente, pero la idea es. Corregir a nivel general para que no pasen más ese tipo de errores, porque son errores graves."
  Authorized systemic fix tracked in `S1`–`S2` / `T1`–`T3`.
- **L3 (2026-12-18)**:
  Observed genuine RED on 3/3 repro tests (`pump_settles_promptly_when_session_is_invalidated_mid_turn_by_configure_thread`, `pump_settles_promptly_when_session_is_stopped_directly_without_cancel_turn`, `pump_settles_promptly_when_session_is_detached_directly`), implemented `session/liveness.rs` + `runtime/session_liveness.rs` + wiring in `manager.rs`, `eviction.rs`, `turn.rs`, `spawn.rs`, `threads.rs`, and `dispatch_wire/server.rs`, then observed GREEN: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::session:: chat::runtime::session_liveness:: chat::runtime::antigravity_recovery:: chat::threads::tests::configure_thread_` (`68 passed; 0 failed; 1 ignored; 1.67s`), `npm run verify:ipc` (`PASS`, 732 registered), `verify-design.mjs --files ...` (`0 errors, 0 warnings`), and `node .kite/sanitizer/audit-references.mjs --check` (`AUDIT CLEAN`, 475 files). Status: Complete.
