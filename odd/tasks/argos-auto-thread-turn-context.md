# Argos Automatic Existing-Thread Turn Inspection & Context Continuity

Objective: Ensure Argos automatically inspects the recent turns and live state of an existing thread before answering about it or injecting follow-up instructions (across Cascaded voice/text, Realtime S2S, Companion Bar, and `launch_thread` / `threads.send_message`), so prior recommendations, numbered options, pending approvals/questions, and thread state are never lost.
Branch: `feat/linux-port-and-remote-nodes`.
Delivery strategy: `ask-on-risk` (forecast ~550 authored lines across focused TypeScript operator modules, tiny additive Rust fields on `inspect_chat_thread_compact`, and deterministic RED→GREEN tests).
Agent Impact: none — modifies Argos operator/voice context hydration, prompt/Realtime continuity, pre-injection inspection gates, and additive optional fields on `inspect_chat_thread_compact` without altering agent MCP tools, `agent_mind/` prompt compilation, autonomy policies, routines, ESTOP, or bundled agent templates/skills.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).
Test runner:
- `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat_commands::threads_cmd::tests::inspect_chat_thread_compact`
- `npx vitest run src/lib/operator/context/threadContextHydrator.test.ts src/lib/operator/context/reactEnvelope.test.ts src/lib/operator/context/contextMemoryPhase2.test.ts src/lib/operator/planner/prompt.test.ts src/lib/operator/planner/llm.test.ts src/lib/operator/planner/toolSuites.test.ts src/lib/operator/voice/realtimeContext.test.ts src/lib/operator/voice/realtimeBridge.test.ts src/lib/operator/executor/executor.test.ts src/lib/operator/executor/actions/argosV2Peek.test.ts src/lib/operator/operator.test.ts src/components/ArgosStrip.test.tsx`
- `npx tsc --noEmit`
- `npm run verify:ipc`
- `npm run verify:design`
- `node .kite/sanitizer/audit-references.mjs --check`

---

## Specs

- **S1 — Compact Recent-Turn Inspection & Automatic Pre-Response Hydration (`threads_cmd.rs`, `ipc/chat.ts`, `threadContextHydrator.ts`, `workspaceSnapshot.ts`, `operator/index.ts`)**:
  - Verbatim:
    > "Mejorar el flujo de contexto de Argos para que, antes de responder o inyectar instrucciones en un hilo existente, inspeccione automáticamente los últimos turnos de ese hilo y no pierda recomendaciones o estado previo."
  - Behavior:
    1. Extend `inspect_chat_thread_compact` (`src-tauri/src/chat_commands/threads_cmd.rs` + `src/lib/ipc/chat.ts`) additively and backward-compatibly with:
       - Optional `maxTurnChars` request parameter (clamped `200..1600`, default `600` preserving existing callers) so Argos can preserve multi-point recommendations and numbered options in recent assistant turns without transferring full transcripts.
       - Optional `id` on each returned turn in `recentTurns` and `lastAssistantItemId` on the compact response so callers can derive watcher baselines without an extra `loadChatThread` IPC call.
    2. Create `src/lib/operator/context/threadContextHydrator.ts` providing:
       - `ThreadRecentContextSnapshot` (also exported in `src/lib/operator/contract.ts`, attached to `TurnContext` via `activeThreadContext?: ThreadRecentContextSnapshot` and `inspectedThreads?: Record<string, ThreadRecentContextSnapshot>`).
       - `inspectThreadRecentContext(threadId, opts)` using `inspectChatThreadCompact({ threadId, maxTurns: 6, maxTurnChars: 1200, includeTools: true, includeSubagents: true })` under a bounded timeout with graceful `loadChatThread` fallback for non-Tauri/Vitest environments and a short TTL cache invalidated on `kite:threads-changed`.
       - `resolveActiveScreenThreadId(boundThreadId, stage)` resolving real non-ephemeral existing threads in priority order: bound thread (`bound`) -> currently focused/selected UI thread on screen (`stage.focusedThreadId || stage.selectedThreadId`, `stage`), working across active Voice Mode (including unbound Director mode), Companion Bar, and text operator turns.
       - `resolveReferencedExistingThread(input, context)` detecting when a user utterance references a specific existing thread by title/topic (against `context.activeThreads` or bounded `searchWorkspaceThreads` fallback) or deictic screen reference (`este hilo`, `ese hilo`, `el hilo actual`, `el hilo abierto`, `lo que recomendó`) without guessing on ambiguous ties.
    3. Update `buildEnrichedTurnContext()` (`src/lib/operator/context/workspaceSnapshot.ts`) to automatically hydrate `activeThreadContext` and `inspectedThreads` for the resolved active screen/bound thread (skipping only specialist autonomous agents which already receive `agentVoiceContext.recentMessages`) while keeping `boundThreadRecentMessages` populated for backward compatibility.
    4. Update `runOperatorTurn()` (`src/lib/operator/index.ts`) so that before calling the LLM planner, if the user utterance references an existing thread not yet present in `context.inspectedThreads`, Argos automatically inspects its latest turns and merges the snapshot into `context.inspectedThreads` / `context.activeThreadContext`.
  - Checks:
    - Cargo unit test for `inspect_chat_thread_compact` (`maxTurnChars` default & custom clamp, turn `id`, `lastAssistantItemId`).
    - Vitest tests in `src/lib/operator/context/threadContextHydrator.test.ts` and `src/lib/operator/context/contextMemoryPhase2.test.ts`.

- **S2 — Prompt, ReAct Envelope & Realtime Continuity + Live Stage Refresh (`prompt.ts`, `reactEnvelope.ts`, `toolSuites.ts`, `realtimeContext.ts`, `ArgosStrip.tsx`)**:
  - Verbatim:
    > "Mejorar el flujo de contexto de Argos para que, antes de responder o inyectar instrucciones en un hilo existente, inspeccione automáticamente los últimos turnos de ese hilo y no pierda recomendaciones o estado previo."
  - Behavior:
    1. In `src/lib/operator/planner/prompt.ts`:
       - Render a dedicated, token-bounded `CONTEXTO DEL HILO EXISTENTE INSPECCIONADO` section from `context.activeThreadContext` and any additional `context.inspectedThreads` (preserving thread title, ID, provider/model, status, `pendingApproval`/`pendingUserInput`, failed/active tools, subagent runs, and recent turns with generous preservation of the latest assistant recommendations, deduplicating against `boundThreadRecentMessages`).
       - Update Rule 16 so Argos explicitly inspects any existing target thread (`inspect_thread`) whose recent turns are not already in context before answering or injecting instructions (`launch_thread` with `threadId` / `threads.send_message`), and preserves prior recommendations/options/state when drafting follow-up instructions.
    2. In `src/lib/operator/context/reactEnvelope.ts`:
       - Preserve up to the last 4 turns in the `inspect_thread` formatter with a richer slice for the latest assistant turn (e.g. `<= 420` chars vs `<= 180` chars for earlier turns) while strictly respecting the `<= 450` token budget and voice-safe stripping of raw UUIDs and deep paths.
    3. In `src/lib/operator/planner/toolSuites.ts`:
       - Ensure utterances referencing recommendations/follow-up injection on existing threads (`recomendación`, `recomendaciones`, `recomendó`, `inyecta`, `dile`, `respóndele`, `continúa`, `sigue`) include `inspect_thread` alongside orchestration tools.
    4. In `src/lib/operator/voice/realtimeContext.ts` and `src/components/ArgosStrip.tsx`:
       - Update `buildRealtimeSessionInstructions` (strictly keeping `<= 1800` chars) to mention `inspect_thread` before answering about or injecting instructions into an existing thread, and include a compact `HILO EN FOCO` excerpt from `context.activeThreadContext` prioritizing the latest assistant turn and pending state.
       - Subscribe `ArgosStrip.tsx` to `subscribeStageSnapshot` so changes to `stage.focusedThreadId || stage.selectedThreadId` during an active unbound Realtime Director call refresh Realtime instructions automatically.
  - Checks:
    - Vitest tests in `src/lib/operator/planner/prompt.test.ts`, `src/lib/operator/context/reactEnvelope.test.ts`, `src/lib/operator/planner/toolSuites.test.ts`, `src/lib/operator/voice/realtimeContext.test.ts`, and `src/components/ArgosStrip.test.tsx`.

- **S3 — Automatic Pre-Injection Inspection Gate Across Cascaded, Realtime & Executor (`operator/index.ts`, `realtimeBridge.ts`, `launchThread.ts`)**:
  - Verbatim:
    > "antes de responder o inyectar instrucciones en un hilo existente, inspeccione automáticamente los últimos turnos de ese hilo y no pierda recomendaciones o estado previo."
  - Behavior:
    1. **Heuristic Fast-Path Safety (`src/lib/operator/index.ts`)**: When `planTurnHeuristic` produces a `launch_thread` targeting an existing `threadId` (e.g. `"en el hilo X ..."`), defer to the LLM planner (`mustDeferToLlm = true`) whenever an LLM provider is active so Argos never blindly injects heuristic prompts without reading recent turns.
    2. **Cascaded Pre-Injection Auto-Inspection Gate (`src/lib/operator/index.ts`)**: Before executing any LLM plan that injects instructions into an existing thread (`launch_thread` with `threadId` + `body`, or `run_capability` `threads.send_message`), if the resolved target thread has NOT yet been inspected in this turn (`!inspectedThreadIds.has(targetThreadId)`), automatically execute read-only `inspect_thread` (`maxTurns: 6`), inject the resulting structured observation (turns, recommendations, pending approvals/questions, status) into `workingHistory` + `context.inspectedThreads`, and re-plan once before dispatching (strictly capped to at most 1 automatic pre-inspection per target thread per turn to prevent loops).
    3. **Realtime S2S Pre-Injection Gate (`src/lib/operator/voice/realtimeBridge.ts`)**: Track recently inspected thread IDs (`inspectedThreadsById`, seeded from `context.activeThreadContext` / `context.inspectedThreads` and `inspect_thread` tool calls, TTL `60s`). When Realtime calls `launch_thread` with an existing `threadId` + `body` (or `run_capability` `threads.send_message`) on a thread that is NOT freshly inspected, automatically run `inspect_thread` first, cache the thread as inspected, and return the structured inspection snapshot (`status: 'pre_inspected_before_send'`, `dispatched: false`) so Realtime preserves prior recommendations/state on the follow-up dispatch (which then executes immediately) or warns the user of pending approvals/conflicts.
    4. **Hardened `executeLaunchThreadAction` (`src/lib/operator/executor/actions/launchThread.ts`)**:
       - Resolve deictic `threadId` aliases (`active`, `current`, `actual`, `este`) cleanly to the active bound/stage thread (returning a clear error instead of dispatching to literal `thread:active` when none exists).
       - When injecting into an existing thread (`!createdNewThread && targetThreadId && action.body`), ensure compact thread context is hydrated (reusing `context.inspectedThreads[targetThreadId]` / `context.activeThreadContext` or calling `inspectThreadRecentContext`), capture `baselineAssistantItemId` cleanly (with `loadChatThread` fallback), enrich the project-scoped `handoff:thread:<targetThreadId>` payload with prior thread context without altering new-thread handoff behavior, and include `preInspected` + compact `preInspection` metadata in `receipt.data`.
  - Checks:
    - Vitest tests in `src/lib/operator/operator.test.ts` (or dedicated `src/lib/operator/context/autoThreadContext.test.ts`), `src/lib/operator/voice/realtimeBridge.test.ts`, and `src/lib/operator/executor/executor.test.ts`.

- **S4 — Verification, Differential Backward-Compatibility & ODD Closeout**:
  - Behavior:
    - Verify zero regressions on new-thread launches (`createdNewThread === true`), specialist autonomous agent isolation, Realtime `<= 1800` char budget, `reactEnvelope <= 450` token budget, IPC parity, design lint, and reference sanitizer.
  - Checks:
    - All commands listed under `Test runner` pass with observed output logged under `## Log`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (Shared Contracts — additive optional maxTurnChars/id/lastAssistantItemId on inspect_chat_thread_compact + TurnContext extensions), item 4 (bounded TTL cache invalidation)`, route: `inline`): Enhance `inspect_chat_thread_compact` (`threads_cmd.rs` + `src/lib/ipc/chat.ts`), create `src/lib/operator/context/threadContextHydrator.ts`, wire automatic active-thread and referenced-thread hydration into `workspaceSnapshot.ts` and `operator/index.ts`, with RED→GREEN Cargo (`2/2`) and Vitest (`5/5`) tests.
- [x] **T2** (`S2`, Risk: `item 3 (Shared Contracts — operator prompt rules, reactEnvelope inspect_thread budget, Realtime instructions <=1800 chars), item 4 (stage snapshot subscription in ArgosStrip)`, route: `inline`): Update `prompt.ts`, `reactEnvelope.ts`, `toolSuites.ts`, `realtimeContext.ts`, and `ArgosStrip.tsx` to surface inspected existing-thread turns/recommendations/state cleanly and refresh Realtime instructions on stage thread changes, with RED→GREEN Vitest tests (`prompt.test.ts` `14/14`, `reactEnvelope.test.ts` `6/6`, `toolSuites.test.ts` `9/9`, `realtimeContext.test.ts` `5/5`, `ArgosStrip.test.tsx` PASS).
- [x] **T3** (`S3`, Risk: `item 3 (Shared Contracts — launch_thread deictic target resolution & pre-injection metadata, RealtimeVoiceBridge pre-inspection gate), item 4 (anti-loop per-turn/per-session deduplication)`, route: `inline`): Implement the automatic pre-injection inspection gate across Cascaded `runOperatorTurn` (`index.ts`), `RealtimeVoiceBridge` (`realtimeBridge.ts`), and `executeLaunchThreadAction` (`launchThread.ts`) plus heuristic deferral for existing-thread injections, with RED→GREEN Vitest tests (`autoThreadContext.test.ts` `4/4`, `realtimeBridge.test.ts` `20/20`, `executor.test.ts` `39/39`, `argosV2Peek.test.ts` `7/7`).
- [x] **T4** (`S1–S4`, Risk: `none`, route: `inline`): Run full targeted Cargo + Vitest suites, `npx tsc --noEmit`, `npm run verify:ipc`, `verify:design` on all owned files, and `node .kite/sanitizer/audit-references.mjs --check`, update ODD checkboxes/log, and mirror ODD + summary to Engram.

---

## Log

- **L1 (2026-12-15)**:
  > "Mejorar el flujo de contexto de Argos para que, antes de responder o inyectar instrucciones en un hilo existente, inspeccione automáticamente los últimos turnos de ese hilo y no pierda recomendaciones o estado previo.
  >
  > Trabaja con enfoque ODD: explora primero el código relevante, crea o actualiza la especificación en `odd/tasks/<slug>.md` con specs verificables y tareas antes de editar código, y valida los cambios con pruebas."
- **L2 (2026-12-15 — Implementation & Verification Evidence)**:
  - **S1 / T1**: Extended `inspect_chat_thread_compact` (`src-tauri/src/chat_commands/threads_cmd.rs` + `src/lib/ipc/chat.ts`) with backward-compatible `maxTurnChars` (`200..1600`, default `600`), turn `id`, and `lastAssistantItemId`. Created `src/lib/operator/context/threadContextHydrator.ts` (`resolveActiveScreenThreadId`, `inspectThreadRecentContext`, `mightReferenceExistingThread`, `resolveReferencedExistingThread`, `formatInspectedThreadContextForPrompt`, `formatInspectedThreadForRealtime`) and wired automatic active/focused screen thread hydration in `workspaceSnapshot.ts` (covering Voice Mode, unbound Director mode, Companion Bar, and text turns while preserving specialist `agentVoiceContext`) plus synchronous-guarded pre-response referenced-thread hydration in `src/lib/operator/index.ts`.
  - **S2 / T2**: Surfaced `## Contexto del Hilo Existente Inspeccionado` and updated Rule 16 in `prompt.ts` (deduplicated against `boundThreadRecentMessages`), expanded `reactEnvelope.ts` `inspect_thread` turn budget (last 4 turns with up to `420` chars on latest assistant turn while staying `<= 450` tokens and voice-safe), extended `toolSuites.ts` `INSPECT_RE`, added `inspect_thread` rule + `HILO EN FOCO` excerpt (`<= 1800` chars) + `preInspected`/`dispatched` preservation in `realtimeContext.ts`, and subscribed `ArgosStrip.tsx` to `subscribeStageSnapshot` for live focused-thread Realtime instruction refresh.
  - **S3 / T3**: Added heuristic deferral for existing-thread `launch_thread` in `index.ts`, added a single-pass anti-loop pre-injection `inspect_thread` gate in Cascaded `runOperatorTurn` (`index.ts`) and `RealtimeVoiceBridge` (`realtimeBridge.ts`, 60s inspected-thread cache + `syncInspectedContext` + `pre_inspected_before_send` gate), hardened `executeLaunchThreadAction` (`launchThread.ts`) with deictic alias resolution (`active`/`current`/`actual`/`este` -> focused/bound thread or `no_active_thread`), automatic compact pre-inspection reuse/fallback, project `handoff:thread:<id>` continuity enrichment (preserving new-thread payload format), and `preInspected`/`preInspection` receipt metadata; updated `executeInspectThreadAction` (`peekWorkspace.ts`) to request `maxTurnChars: 1200`.
  - **Observed Verification**:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat_commands::threads_cmd::tests::inspect_chat_thread_compact`: **PASS** (`2 passed; 0 failed`).
    - Vitest matrix (13 files, 196 tests): `threadContextHydrator.test.ts` (5/5), `autoThreadContext.test.ts` (4/4), `reactEnvelope.test.ts` (6/6), `contextMemoryPhase2.test.ts` (PASS), `prompt.test.ts` (14/14), `llm.test.ts` (14/14), `toolSuites.test.ts` (9/9), `realtimeContext.test.ts` (5/5), `realtimeBridge.test.ts` (20/20), `executor.test.ts` (39/39), `argosV2Peek.test.ts` (7/7), `operator.test.ts` (56/56 — caught & fixed unnecessary microtask before `planTurnLLM` via synchronous `mightReferenceExistingThread`), `ArgosStrip.test.tsx` (PASS).
    - `npx tsc --noEmit`: **PASS** (0 errors).
    - `npm run verify:ipc`: **PASS** (`Registered: 669 | Rust #[tauri::command]: 670 | Zero new broken IPC contracts detected`).
    - `node scripts/quality/verify-design.mjs --files <14 owned files>`: **PASS** (`Errors: 0 | Warnings: 0`; working-tree scan flagged 1 unrelated sibling error in `src/lib/operator/planner/directorUiIntent.ts`).
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`AUDIT CLEAN — Scanned 787 file(s). Zero reference leaks detected.`).
  - **Risk**: `item 3 (Shared Contracts — additive optional maxTurnChars/id/lastAssistantItemId on inspect_chat_thread_compact, TurnContext activeThreadContext/inspectedThreads, launch_thread deictic resolution & pre-injection gates across Cascaded/Realtime; covered by differential Cargo & Vitest suites and verify:ipc)` and `item 4 (Concurrency — bounded 4s/60s inspection caches, anti-loop single pre-inspection per target thread per turn, and stage-change Realtime instruction refresh; covered by TTL/invalidation, abort-signal, and multi-pass Vitest tests)`.
