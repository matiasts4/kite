# Thread Completion Notification Accuracy & Deduplication

Objective: Eliminate premature thread completion notifications while async subagents or swarm workers remain active, suppress subagent/child notifications that masquerade as main-thread completions, and deduplicate duplicate completion records across backend and frontend delivery paths.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 <mod>::` (`BypassSandbox: true`), `npx vitest run src/components/app/useAppGlobalEvents.test.ts src/lib/notifications/presentation.test.ts`, and `npm run verify:gate -- --tier micro` / `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — fixes runtime notification gating, subagent suppression, and backend deduplication without altering MCP tools, prompts, policies, routine schemas, ESTOP, or bundled skills.
Does not change protected zones (`TitleBar.tsx` mode switcher, `SidebarTopChrome`, `WindowCaptionOverlay`, `StatusBar`).

## Specs

- **S1 — Prevent premature completion notifications while async child work is alive**:
  - Verbatim:
    > "O a veces un thread aún no termina y me notifica"
    > "si claro corrijamos completamente"
  - Behavior:
    - In `finish_run_with_options`, a successful non-stopped top-level turn with live async children (`subagentRuns` with non-empty `childThreadId` and non-terminal status whose child thread is absent/running/waiting, or `swarmState.members` with `state == "working"` or `pendingWake == true`) transitions the parent `status` to `"idle"` so wake-up turns can run, but sets `unread: false`, skips `kite:thread-settled`, sets `awaitingChildren: true` on `chat-thread-event` `threadSettled`, and suppresses `settle_turn_notification` and `settle_routine` until the turn that settles without live async children.
    - Failed (`!ok && !stopped`) turns still notify so real errors are not hidden.
    - `has_active_child_subagent` also recognizes active `swarmState.members` and skips stale `subagentRuns` entries whose local child thread is already `idle`/`error`.
    - `poll_transcript_catchup_in_dir` and `turn.rs` prevent Antigravity fallback from force-settling a coordinator on `TranscriptVerdict::Completed` while Kite async subagents or swarm workers remain active (terminal errors still pass through).
    - `session_liveness.rs` does not force-settle `SettleIdleWithoutCompletion` when `SessionState::Prepared` or when active native swarm workers exist on disk in `brain_logs_dir_for_session`.
  - Checks: Targeted Cargo tests in `chat::runtime::settle::tests`, `chat::runtime::antigravity_fallback::tests`, and `chat::runtime::session_liveness::tests`.

- **S2 — Suppress subagent/child notifications across settled, routine, and approval paths**:
  - Verbatim:
    > "o me notifica y el thread que había terminado era un subagente de el threads principales, es decir, que aún no había terminado. Y me lo notifica como s- que sí había terminado. El thread principal."
    > "si claro corrijamos completamente"
  - Behavior:
    - `finish_run_with_options` determines `settled_is_subagent` via both thread-local child flags (`is_subagent_child_thread`) and parent references (`subagentRuns[].childThreadId`, `swarmState.members[].childThreadId`) without nested `threads()` locks.
    - `settle_routine` skips notification emission when `is_subagent_thread_by_id(thread_id)` is true.
    - Tool approval `needsInput` bell/toast notification insertion in `pipeline.rs` and `stream_json.rs` is skipped for subagent child threads while preserving `sync_child_thread_to_parent` so parent inline child approval bars remain intact.
    - Preserve top-level `launch_thread` (`open=true`) sidebar and `background_tasks::register_watch` behavior (`parentThreadId` / `sideChat` are intentionally not added there).
  - Checks: Targeted Cargo tests covering parent-listed child threads in `finish_run_with_options`, `settle_routine`, and subagent approval suppression.

- **S3 — Deduplicate completion records across backend producers and frontend announce listeners**:
  - Verbatim:
    > "se está recibiendo como doble notificación a veces."
    > "si claro corrijamos completamente"
  - Behavior:
    - Centralize `insert_or_dedup_notification` in `src-tauri/src/notifications.rs` preserving campaign truncation hygiene:
      - Deduplicate exact `(runId, kind.kind, target.id)` matches in place keeping the original `id`.
      - Deduplicate `(routineId, target.id, kind.kind == "settled")` matches within the dedup window keeping the original `id`.
      - Deduplicate burst `(target.id, kind.kind == "settled", outcome)` matches within the dedup window when at least one record has a null/empty `runId` (preventing `settle_turn_notification` + `local_autopilot` or repeated `notifications_report_attention` from double-toasting while preserving distinct consecutive turns that carry distinct non-empty `runId`s).
    - `routines/runs.rs` (`notify_desktop`) enriches an existing `settle_routine` bell record in place (preserving its `id`, `actorName`, `threadTitle`, `module`, `target`, and `routineId`) and avoids inserting a duplicate `agent_proactive_*` record or firing a second `send_os_notification` even for Argos or failed routines.
    - `local_autopilot.rs` and `notifications_report_attention_direct` use `insert_or_dedup_notification`.
    - `useAppGlobalEvents.ts` deduplicates identical `kite:agent-announce` payloads arriving across both DOM `window` and Tauri `listen` channels within a short TTL (`2500ms`).
  - Checks: Targeted Cargo tests in `notifications::tests` (including Argos and failed routines) and Vitest test in `src/components/app/useAppGlobalEvents.test.ts`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (chat-thread-event payload gains optional awaitingChildren flag)`, `item 4 (turn settlement and async child lifecycle ordering)`, route: `inline`): Add RED tests and implement premature-settlement guards in `settle.rs`, `chat/subagents/dedup.rs`, `antigravity_fallback.rs`, `turn.rs`, and `session_liveness.rs`.
- [x] **T2** (`S2`, Risk: `item 3 (subagent notification suppression contract)`, route: `inline`): Add RED tests and implement consistent subagent suppression across `finish_run_with_options`, `settle_routine`, `pipeline.rs`, and `stream_json.rs` using shared `is_subagent_thread_by_id` and `emit_tool_approval_notification_if_top_level` helpers.
- [x] **T3** (`S3`, Risk: `item 3 (shared notification insertion & dedup helper across producers)`, `item 4 (Argos/routine/autopilot ordering)`, route: `inline`): Add RED tests and implement centralized backend deduplication in `notifications_dedup.rs` (re-exported via `notifications.rs`), `settle.rs`, `routines/runs.rs`, and `local_autopilot.rs`, plus `kite:agent-announce` channel dedup extracted into `src/components/app/agentAnnounceHandler.ts`.
- [x] **T4** (`S1`, `S2`, `S3`, Risk: `item 6 (verification coverage)`): Run batched Cargo tests, targeted Vitest, `npx tsc --noEmit`, `verify:ipc`, `verify:design --files`, `audit-references.mjs --check`, `codegraph sync -q`, update ODD checkboxes, and persist session summary.

## Log

- **L1 (2026-12-21)**:
  > "Me gustaría revisar un bug bastante grande que estamos teniendo actualmente en la aplicación. Tiene que ver directamente con la parte de, eh, notificaciones, o bueno, que Montreal terminó básicamente. Porque bueno, muchas veces ahora se están revisando, se está recibiendo como doble notificación a veces. O a veces un thread aún no termina y me notifica, o me notifica y el thread que había terminado era un subagente de el threads principales, es decir, que aún no había terminado. Y me lo notifica como s- que sí había terminado. El thread principal. Entonces, tienes que revisar absolutamente todo. con respecto a eso, por qué está pasando eso, claramente."
  - Note: interpreted "Montreal" as voice-to-text transcription of "un thread" from context. Full read-only audit recorded in Kite Unified Memory observation `3979`.
- **L2 (2026-12-21)**:
  > "si claro corrijamos completamente"
- **L3 (2026-12-21) — Verification & Closeout**:
  - RED observed before fixes: Vitest `useAppGlobalEvents.test.ts` failed (`2` calls instead of `1` on duplicate `kite:agent-announce`); Cargo `finish_run_and_settle_routine_suppress_parent_listed_subagents` failed (`unread: Bool(true)` on parent-listed child).
  - Refactored cleanly to keep all touched legacy mega-files below their `scripts/quality/gate.config.json` baselines without bumping thresholds: extracted `src-tauri/src/notifications_dedup.rs`, `src-tauri/src/chat/runtime/settle_notification_tests.rs`, `src-tauri/src/chat/runtime/antigravity_fallback_notif_tests.rs`, `src/components/app/agentAnnounceHandler.ts`, shared `emit_tool_approval_notification_if_top_level`, and shared `has_live_async_children_in`.
  - GREEN verification observed:
    - `node scripts/quality/verify-design.mjs --files <15 files>` -> `Errors: 0 | Warnings: 0` (`PASS`).
    - `npm run verify:ipc` -> `PASS` (0 new broken IPC contracts; 6 pre-existing legacy baseline items untouched).
    - `npx tsc --noEmit` -> exit `0`.
    - `npx vitest run src/components/app/useAppGlobalEvents.test.ts src/lib/notifications/` -> `6 passed (6)`, `53 passed (53)`.
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::settle:: chat::runtime::antigravity_fallback::notif_tests:: chat::runtime::session_liveness::tests:: chat::runtime_tests::finish_run_emits_settled_notifications_for_normal_threads_but_not_subagents notifications::` -> `40 passed; 0 failed`.
    - `node .kite/sanitizer/audit-references.mjs --check` -> `[AUDIT CLEAN] Scanned 1143 file(s). Zero reference leaks detected.`
  - Note: Desktop CDP live notification E2E was not executed (not requested; unit + static gates verified). Changes remain uncommitted alongside pre-existing dirty branch WIP.
  - Risk: `item 3/4/6` (optional `awaitingChildren` flag on `chat-thread-event`, shared dedup/suppression contract, async child/swarm settle ordering; verified by targeted Cargo/Vitest suites, `tsc`, `verify:ipc`, and `verify:design`).
