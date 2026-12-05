# Ephemeral Draft Threads & Empty Thread Cleanup

Objective: Avoid creating and storing unused empty `"New Chat"` / `"New Agent Chat"` threads in SQLite or the sidebar by opening New Thread as an in-memory ephemeral draft that materializes on the first message or voice turn, and purge previously persisted untouched empty threads on startup.
Branch: feat/agents-platform-v4. Test runner: `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml --workspace`, `npm run verify:gate -- --rebuild-rust`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Ephemeral draft creation with zero persistence until first use**:
  - Verbatim:
    > "¿Hay un comportamiento que tal vez podríamos ahorrarnos? La creación de algunos trials. Donde básicamente, se crean trials como. New Trial claramente, o New Chat. Pero nunca se ocupan. Quiero decir que han así como neutras. O sea, new chat, perdón. Y bueno. Quedan simplemente vacíos. Esos, creo que podríamos inclusive, eliminarlos. Quiero decir, no hay necesidad de, almacenar chats vacíos y que queden utilizando espacio. Creo que podríamos hacer eso."
    > "vamos con ese draft efimero"
  - Behavior: Triggering New Thread from any UI entry point (sidebar header, workspace `+`, pane header, empty state, split pane, or agent chat `+`) creates an in-memory ephemeral draft (`draft-...`) without calling `create_general_chat`, `create_agent_chat`, `save_thread_grid`, or writing to `localStorage` thread/summary caches, and without inserting an empty `"New Chat"` / `"New Agent Chat"` entry into `ThreadRoster` or the agent tab bar. Updating provider, model, effort, mode, plan, orchestrator, workspace, or title on an ephemeral draft updates in-memory state only. Navigating away from, replacing, or closing an unused ephemeral draft discards it cleanly and releases any staged attachments tied to it.
  - Checks: Vitest coverage in `src/lib/newThreadRequest.test.ts`, `src/components/views/chat/useChatSession.test.tsx`, `src/components/views/chat/useChatSession.agentIsolation.test.tsx`, `src/components/views/chat/hooks/useChatGridPersistence.test.ts`.

- **S2 — Seamless materialization on first message or voice turn**:
  - Verbatim:
    > "vamos con ese draft efimero"
  - Behavior: Submitting the first prompt (or queuing/steering a prompt, or executing the first voice turn in Thread or Agent chat) materializes the ephemeral draft into a real persisted thread via `create_general_chat` or `create_agent_chat`, carrying over the chosen provider, model, effort, mode, plan, orchestrator, workspace, connection binding, custom title (if edited), and staged attachments. The draft ID is swapped in-place in the split tree, `threadsMap`, `knownThreadsList`, selection state, and `voiceSessionStore` (migrating any voice turns recorded under the draft ID) with in-flight deduplication so concurrent triggers never create duplicate threads.
  - Checks: Vitest coverage for text send, attachment handoff, workspace/config preservation, concurrent send deduplication, and voice turn materialization (`useChatSession.test.tsx`, `voiceSessionStore` tests).

- **S3 — Startup cleanup of existing untouched empty threads**:
  - Verbatim:
    > "Esos, creo que podríamos inclusive, eliminarlos. Quiero decir, no hay necesidad de, almacenar chats vacíos y que queden utilizando espacio."
  - Behavior: On startup inside `load_or_migrate_sqlite`, prune previously persisted untouched empty threads from SQLite (`threads`, `thread_search_fts`), strip pruned IDs from persisted `grid` state, and remove orphaned `chat-attachments/<id>` directories and `thread-events/<id>.jsonl` files. Strictly preserve any thread that has `items`, `hasContent == true`, `itemCount > 0`, a non-empty `providerSessionId`, a non-default user-edited title, `pinned == true`, `archivedAtUnixMs`, non-empty `queuedRuns` / `plans` / `subagentRuns`, `pendingApproval`, `pendingUserInput`, `parentThreadId`, `parentToolCallId`, `swarmId`, `swarmState`, `routineId`, `startedByAgent == true`, or `sideChat == true`.
  - Checks: Rust unit tests in `src-tauri/src/persist_tests.rs` verifying pruning of untouched empty threads, grid/SQLite/FTS cleanup, and preservation of every protected thread category.

- **S4 — Persisted programmatic thread APIs remain unchanged**:
  - Behavior: Programmatic and backend callers of `create_general_chat`, `create_agent_chat`, and `create_thread` (operator launch actions, routines, playbooks, group rooms, subagents, swarms, remote RPC) continue creating persisted threads without behavioral regressions.
  - Checks: Existing Rust tests (`chat_commands_tests.rs`, `threads.rs`, `threads_cmd.rs`) and frontend operator tests (`src/lib/operator/executor/executor.test.ts`).

- **S5 — Tier 3 quality gate, sanitizer audit, and Independent Verifier**:
  - Behavior: TypeScript typecheck, Vitest suite, Cargo workspace tests, `npm run verify:gate -- --rebuild-rust` (IPC, Design, Desktop CDP E2E), `node .kite/sanitizer/audit-references.mjs --check`, and an Independent read-only Visual Verifier audit on captured screenshots and logs all pass.
  - Checks: `verify:gate` report verdict `PASS`, sanitizer exit code `0`, Independent Verifier verdict `APPROVE`.

## Tasks

- [x] **T1** (`S3`, Risk: `item 1 (deletes persisted untouched empty threads from SQLite on startup)`, route: `inline`): Add `is_abandoned_empty_thread` + `prune_abandoned_empty_threads` + grid/disk cleanup in `src-tauri/src/persist.rs`, wired into `load_or_migrate_sqlite`, with RED -> GREEN tests in `src-tauri/src/persist_tests.rs`. (`cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code persist::tests`: 17 passed, 0 failed)
- [x] **T2** (`S1`, `S2`, Risk: `item 3 (changes shared thread creation, selection, and grid persistence lifecycle)`, route: `inline`): Add `src/components/views/chat/ephemeralDraft.ts` and update `src/lib/newThreadRequest.ts`, `src/components/views/chat/hooks/useChatGridPersistence.ts`, `src/components/views/chat/hooks/useChatTurnActions.ts`, and `src/components/views/chat/useChatSession.ts` so New Thread and split-new create in-memory ephemeral drafts, discard unused drafts cleanly, keep persistence/localStorage/sidebar free of drafts, and materialize seamlessly on first send. (`npx tsc --noEmit` PASS; 9 focused Vitest suites PASS)
- [x] **T3** (`S1`, `S2`, Risk: `item 3 (shared voice session & thread pane contract)`, route: `inline`): Add `voiceSessionStore.rebindThread` and wire `onEnsurePersistedThread` into `ChatView.tsx`, `ThreadGrid.tsx`, `SingleThreadPane.tsx`, and `AgentChatShell.tsx` so voice sessions never persist or rename unsent drafts until a voice turn executes. (`voiceSessionStore.rebind.test.ts` PASS)
- [x] **T4** (`S1`, `S2`, `S4`, Risk: `none`, route: `inline`): Update and add deterministic Vitest tests covering ephemeral draft creation, config/workspace updates without IPC, discard + attachment release, materialization on send/voice, grid persistence filtering, and E2E selector compatibility if needed. (170/170 focused Vitest assertions PASS)
- [x] **T5** (`S5`, Risk: `none`, route: `delegated verifier`): Run `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml --workspace`, `npm run verify:gate -- --rebuild-rust`, `node .kite/sanitizer/audit-references.mjs --check`, run Independent Read-Only Verifier over Tier 3 artifacts, and close ODD with verified evidence. (`verify:gate` report `test-results/quality-gate/2026-12-04T00-31-44-390Z/report.json` VERDICT: PASS — 19/19 stages including 5/5 Desktop CDP E2E specs; Independent Verifier verdict: APPROVE across S1-S5)

## Log

- **L1 (2026-12-03)**:
  > "¿Hay un comportamiento que tal vez podríamos ahorrarnos? La creación de algunos trials. Donde básicamente, se crean trials como. New Trial claramente, o New Chat. Pero nunca se ocupan. Quiero decir que han así como neutras. O sea, new chat, perdón. Y bueno. Quedan simplemente vacíos. Esos, creo que podríamos inclusive, eliminarlos. Quiero decir, no hay necesidad de, almacenar chats vacíos y que queden utilizando espacio. Creo que podríamos hacer eso."
- **L2 (2026-12-03)**:
  > "vamos con ese draft efimero"
- **L3 (2026-12-03 — Verification Evidence)**:
  - Rust unit tests: `persist::tests` (17/17 PASS), `chat::` (530/530 PASS), `chat_commands` (17/17 PASS), `chat_attachments` (2/2 PASS), plus all 11 Cargo suites inside `verify:gate` PASS.
  - Frontend tests & static gates: `verify:ipc` PASS (0 errors), `verify:design` PASS (0 blocking errors), `audit-references.mjs --check` PASS (0 leaks), `tsc --noEmit` PASS, Vitest (all 11 matched areas + new `voiceSessionStore.rebind.test.ts`) PASS.
  - Tier 3 Quality Gate (`test-results/quality-gate/2026-12-04T00-31-44-390Z/report.json`): `VERDICT: PASS` (19/19 stages, including `rust-debug-build` and 5/5 Desktop CDP E2E specs: `AGENTS-ROUTINES-01`, `THREAD-SEARCH-TITLES-01`, `THREAD-STREAM-01`, `UI-LAYOUT-01`, `VOICE-MODE-01`).
  - Independent Read-Only Verifier (`thread:3bcb2555-3b06-47f4-bdc3-5daa36b9203b`): Round 1 caught unconditional `'Sesión de voz'` rename on `turn.start` (fixed via `isDefaultDraftTitle` guard in `SingleThreadPane.tsx` and `AgentChatShell.tsx`) and required a fresh `PASS` `quality-gate/report.json`; Round 2 returned `APPROVE` (`S1`-`S5` all `PASS`, visually verified zero phantom `"New Chat"` rows across `1366x840` and `960x680` captures).
