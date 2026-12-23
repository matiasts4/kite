# Parallel Pending Approval Queue and Tool Approval Notification Deduplication

Objective: Replace the single-slot `thread["pendingApproval"]` storage with an ordered FIFO `pendingApprovals` queue while keeping `thread["pendingApproval"]` synchronized as the queue head for Desktop UI and Kite Mobile compatibility, and prevent `notifications_dedup` from collapsing distinct `toolApproval` requests within the same turn (`runId`).
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::pipeline::tests notifications::dedup::tests chat::event_log::tests chat::turn_pipeline_tests`, `npx vitest run src/components/views/chat/turnPolling.test.ts src/lib/session/recovery.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npx tsc --noEmit`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — runtime approval queue projection and notification deduplication only; does not modify agent MCP tools, `agent_mind/` prompt compilation, autonomy policies, routines, ESTOP contracts, or bundled skills.
Does not change protected zones (3-column shell chrome, `WindowCaptionOverlay`, `StatusBar`).

## Specs

- **S1 — FIFO queue for concurrent pending approvals with backwards-compatible `pendingApproval` head**:
  - Verbatim:
    > "Básicamente quiero saber por qué frenó o por qué se frenaron solas. En primera instancia."
    > "El, sí, quiero que hagamos ese fix."
  - Behavior:
    1. When multiple tool approval requests (ACP/provider, stream JSON, host tool approvals, or event-log replay) arrive concurrently for the same thread, all pending approvals are retained in arrival order (FIFO) in `thread["pendingApprovals"]` (deduplicated by `id`/`requestId`), and `thread["pendingApproval"]` always mirrors the queue head (`pendingApprovals[0]`).
    2. When `pendingApprovals` is empty, `thread["pendingApproval"]` is `null` and the `"pendingApprovals"` key is omitted from the thread object so idle/settled threads and `THREAD_FIELD_NAMES` compatibility projections remain unchanged.
    3. Resolving one approval (via `write_approval_to_run`, `respond_approval`, `respond_chat_approval`, host approval settlement, or event-log replay) removes only that matching `request_id` (or the head when `request_id` is empty). If additional approvals remain queued, the next approval immediately promotes to `thread["pendingApproval"]`, `thread["status"]` stays `"waiting"`, and live events do NOT emit a premature `"running"` status transition.
    4. When the last queued approval resolves, `thread["pendingApproval"]` becomes `null`, `"pendingApprovals"` is removed, and `thread["status"]` transitions back to `"running"` (or `"idle"` for host approvals with no live run).
    5. Resolving an unknown or already-settled `request_id` never clears or overwrites an unrelated queued approval.
    6. `DenyAndStop` drains the entire pending queue for that thread (replying deny/cancel to remaining queued provider wire approvals and resolving lingering waiting notifications) before stopping the turn.
    7. When `AllowRiskyCommandsForSession` is granted on an eligible `fullAccess` chat, any remaining queued provider approvals whose `sensitiveGate.allowRiskyCommandsForSession == true` auto-approve immediately in FIFO order, while non-bypassable vetoes (e.g., Protected Shell or non-command sensitive edits with `allowRiskyCommandsForSession == false`) remain queued and promote to `pendingApproval`.
    8. Remote bootstrap (`rpc.rs`), watch/hub digests (`watch_digest.rs`), thread rewind (`threads.rs`), thread transfer (`thread_transfer.rs`), and frontend polling/recovery (`turnPolling.ts`, `recovery.ts`, `threadCache.ts`) preserve the full ordered queue without clobbering sibling approvals.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::approval_queue::tests chat::runtime::pipeline::tests chat::event_log::tests chat::turn_pipeline_tests`
    - `npx vitest run src/components/views/chat/turnPolling.test.ts src/lib/session/recovery.test.ts`

- **S2 — Distinct `toolApproval` notifications in the same `runId` do not collapse**:
  - Verbatim:
    > "El, sí, quiero que hagamos ese fix."
  - Behavior:
    1. In `src-tauri/src/notifications_dedup.rs`, `insert_or_dedup_notification` does NOT collapse two `needsInput` notifications within the same `(runId, target.id)` when they have distinct non-empty `id` values (distinct `request_id`s) or distinct `requestKind` values.
    2. Re-emitting the exact same `request_id` still updates/deduplicates in place without creating duplicates.
    3. Resolving notification `req-1` marks only `req-1` attended/read while leaving sibling `req-2` waiting (`isWaitingForInput: true`, `isRead: false`).
    4. Existing `settled` notification dedup rules on `(runId, "settled", target.id)`, `(routineId, target.id)`, and null-`runId` bursts remain unchanged.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 notifications::dedup::tests`

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 6 (regression coverage)`): Add failing RED regression tests covering concurrent FIFO `pendingApproval` projection/promotion/drain (`pipeline_tests.rs`, `event_log_tests.rs`), distinct `toolApproval` notification preservation (`notifications_dedup.rs`), and frontend polling/recovery queue handling (`turnPolling.test.ts`, `recovery.test.ts`).
- [x] **T2** (`S1`, Risk: `item 3 (shared thread/RPC approval JSON contract), item 4 (concurrent ACP/host approval ordering and cancellation)`): Extract `src-tauri/src/chat/runtime/approval_queue.rs` and wire FIFO enqueue/resolve/drain across `pipeline.rs`, `stream_json.rs`, `turns_cmd.rs`, `event_log.rs`, `threads.rs`, `remote/rpc.rs`, `remote/watch_digest.rs`, and `remote/thread_transfer.rs` (including `DenyAndStop` full drain, `AllowRiskyCommandsForSession` safe auto-drain of eligible queued siblings, and preserving queued approvals during parallel auto-approved sibling tools).
- [x] **T3** (`S2`, Risk: `item 3 (shared notification dedup helper)`): Update `src-tauri/src/notifications_dedup.rs` so distinct `needsInput` requests (`id` / `requestKind`) inside the same `runId` stay separate while preserving identical-id and `settled` dedup behavior.
- [x] **T4** (`S1`, Risk: `item 3 (frontend thread/recovery contract)`): Update `src/components/views/chat/turnPolling.ts`, `src/components/views/chat/types.ts`, `src/components/views/chat/session/threadCache.ts`, and `src/lib/session/recovery.ts` to maintain `pendingApprovals` FIFO order and synchronize `pendingApproval` as queue head.
- [x] **T5** (`S1`, `S2`, Risk: `item 3, 4 (blast-radius verification)`): Run targeted Cargo tests, Vitest, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, complete blast-radius proof and `simplify-code` review, and close out ODD + memory summary.

## Log

- **L1 (2026-12-23)**:
  > "Quiero que analices los errores que se obtuvieron en las conversaciones de hace unas 3 h. Eh, básicamente arquitectura de conexión VPS y handoff plan maestro kit."
  > "Básicamente quiero saber por qué frenó o por qué se frenaron solas. En primera instancia."
  > "El, sí, quiero que hagamos ese fix."
  - Forensic root cause confirmed: parallel `scp -i .kite\vps\id_ed25519` tool calls in thread `081f5857` triggered concurrent `sensitive_veto` ACP permission requests; `thread["pendingApproval"]` was a single JSON slot overwritten by the second request, and settling one cleared `pendingApproval = null` + `status = "running"`, permanently orphaning the sibling ACP approval. Simultaneously `notifications_dedup.rs` collapsed all `toolApproval` alerts under the same `runId` into the first notification record.
- **L2 (2026-12-23 — Verified Closeout)**:
  - Observed RED before implementation: 2/2 frontend tests failed (`turnPolling.test.ts`, `recovery.test.ts`) and 5/5 Rust tests failed (`pipeline_tests.rs`, `event_log_tests.rs`, `notifications_dedup.rs`).
  - Also fixed a sibling bug uncovered during implementation: `project_approval_with_meta`'s auto-approve path previously called `write_approval_to_run` -> `settle_prompt_ui_state`, which could clobber a concurrently queued sensitive approval; extracted `send_provider_approval_wire_reply` and pinned with `parallel_auto_approved_tool_does_not_clobber_queued_sensitive_approval`.
  - Observed GREEN verification:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::approval_queue::tests chat::runtime::pipeline::tests chat::event_log::tests chat::turn_pipeline_tests notifications::dedup::tests remote::watch_digest::tests finish_run_resolves_lingering_waiting_approval_notifications` -> `45 passed; 0 failed` (`1.14s`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::approval_queue::tests ... remote::thread_transfer::tests remote::watch_digest::tests chat_commands::tests::thread_persists_subagent_and_swarm_metadata notifications::dedup::tests` -> `17 passed; 0 failed` (`2.24s`).
    - `npx vitest run src/components/views/chat/turnPolling.test.ts src/lib/session/recovery.test.ts src/lib/session/projection.test.ts src/components/views/chat/SingleThreadPane.test.tsx src/components/views/chat/hooks/useChatTurnActions.test.ts` -> `5 passed (72 tests)`.
    - `npx tsc --noEmit` -> `0 errors`.
    - `npm run verify:ipc` -> `PASS` (`Zero new broken IPC contracts detected`).
    - `npm run verify:design` -> `PASS` (`Errors: 0`).
    - `node .kite/sanitizer/audit-references.mjs --check` -> `[AUDIT CLEAN] Scanned 335 file(s). Zero reference leaks detected.`
  - Final Risk: `Risk: item 3 (shared thread/RPC approval JSON contract — proven at level 4 via event_log THREAD_FIELD_NAMES parity, watch_digest, thread_transfer, turnPolling, and recovery tests), item 4 (concurrent ACP/host approval ordering, DenyAndStop drain, AllowRiskyCommandsForSession selective drain, and parallel auto-approve isolation — proven at level 4 via Cargo regression suite)`.
