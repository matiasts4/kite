# Argos Live Awareness, Fuzzy Thread Search & Voice Mode Coupling

Objective: Upgrade **Argos** into a live workspace coordinator that knows in real time which **Agents**, **Subagents**, and **Threads** are running, waiting for user input, or recently finished with concise spoken summaries of what each one replied; adds fast fuzzy Thread identification and search; wires structured ReAct envelopes (`reactEnvelope.ts`) into the live turn loop; and eliminates the split-brain between Argos and **Voice Mode** (both Realtime S2S and Cascaded) with live context hydration, unified tools, proactive external-work alerts, and hybrid text/voice audio hygiene.
Branch: `feat/agents-platform-v4`.
Delivery strategy: `ask-on-risk` (6 reviewable slices `T1–T6`, strictly scoped to Argos operator & Voice Mode files without altering protected zones).
Test runner: `npx tsc --noEmit`, `npx vitest run src/lib/operator src/components/ZedStrip.test.tsx src/components/ArgosCompanionBar.test.tsx src/components/views/chat/ThreadVoiceMode.test.tsx`, `cargo test --manifest-path src-tauri/Cargo.toml voice_realtime`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Connected ODDs: `odd/tasks/argos-assistant-capabilities-v2.md` (`T1–T8 [x]`), `odd/tasks/argos-voice-mode-roadmap.md` (`T0–T10 [x]`), `odd/tasks/voice-mode-experience-and-talker-architecture.md` (`T1–T16 [x]`).
Constraints: Does not change protected zones (`src/components/TitleBar.tsx` mode switcher) or `AGENTS.md` §1–§3 design tokens. Clean-room public spec with zero external donor references.

---

## Specs

### S1 — Live Work Radar, Snapshot Fix & Structured ReAct Envelopes
- **Verbatim**:
  > "tener contexto de por ejemplo. Agentes en ejecución, si yo le puedo preguntar. Eh, ¿qué tal va? Los agentes que están trabajando. Me haga un breve resumen, por ejemplo. Tal agente sigue trabajando, tal agente respondió y dijo esto. Resumidamente claro."
- **Behavior**:
  1. **Unwrap `list_agent_chat_summaries` properly (`src/lib/operator/context/workspaceSnapshot.ts`)**: handle both `{ summaries: ChatThreadSummary[] }` (canonical Rust IPC response) and raw arrays so autonomous agent chats are never silently dropped.
  2. **Create `src/lib/operator/context/liveWorkRadar.ts`**: aggregate live execution state across all workspace surfaces in parallel within a tight bounded timeout (`<= 600 ms`):
     - `listLiveChatRuns()` for active streaming runs (`runId`, `threadId`, `profileId`, `provider`, `title`, `needsYou`, `startedAtUnixMs`, live streaming `line`).
     - `listChatSummaries()` + unwrapped `list_agent_chat_summaries` + `listAgentProfiles()` + `listAllSubagentRuns()` + `listAgentWorkItems()` (`working` / `needs_you` / `waiting` counts and pending owner questions).
     - Prioritize `running` and `waiting` / `needsYou` threads and agents FIRST before recency sorting so active work never drops off bounded context slices.
     - When `includeReplies: true`, read concise final assistant summaries (via `readThreadFinalOutput` / `loadChatThread`, capped to top 6 relevant entities in parallel) and clean them via `summarizeSubagentFindingsForVoice()` (`<= 160` chars, zero markdown/UUIDs/raw file paths).
  3. **Enrich `TurnContext` & Prompt Roster (`contract.ts`, `workspaceSnapshot.ts`)**: extend `WorkspaceThreadSnapshot` and `WorkspaceAutonomousAgentSnapshot` with optional `liveLine`, `lastReplyPreview`, `needsYou`, `pendingQuestion`, and `activeWorkItemTitle`; format `RUNNING` / `NEEDS_YOU` items first in `formatWorkspaceRosterForPrompt()`.
  4. **Wire `reactEnvelope.ts` into `src/lib/operator/index.ts`**: replace the legacy 400-char `JSON.stringify(r.data).slice(0, 400)` truncation in `formatReactObservation` with `formatReactObservationBatch` from `src/lib/operator/context/reactEnvelope.ts` (`<= 450` tokens per hop) and add structured formatting for `peek_work_status` and `search_threads`.
- **Checks**: Unit tests in `src/lib/operator/context/liveWorkRadar.test.ts` and `src/lib/operator/context/reactEnvelope.test.ts` covering `{ summaries }` unwrapping, `listLiveChatRuns` merging, running-first priority, `listAgentWorkItems` `needs_you` surfacing, bounded reply condensation, and >400-char ReAct observation preservation.

### S2 — Live Agent & Thread Status Briefing (`peek_work_status`, `peek_agents`, `narrate_summary`)
- **Verbatim**:
  > "si yo le puedo preguntar. Eh, ¿qué tal va? Los agentes que están trabajando. Me haga un breve resumen, por ejemplo. Tal agente sigue trabajando, tal agente respondió y dijo esto. Resumidamente claro."
- **Behavior**:
  1. Add read-only action **`peek_work_status`** (`contract.ts`, `peekWorkspace.ts`, `executor/index.ts`, `toolSuites.ts`, `prompt.ts`, `realtimeBridge.ts`):
     - Params: `scope?: 'all' | 'agents' | 'threads' | 'subagents' | 'terminals'` (default `'all'`), `onlyActive?: boolean`, `includeReplies?: boolean` (default `true`), `allWorkspaces?: boolean` (default `false`).
     - Uses `buildLiveWorkRadar` to generate structured status entries and a natural, concise Spanish spoken summary (`spokenSummaryEs`) distinguishing: actively running items (with live line/activity), items waiting for user confirmation (`needsYou`), and recently finished items (with 1-sentence summary of what they replied).
  2. **Fix `peek_agents` (`peekWorkspace.ts`)**: back `peek_agents` with `buildLiveWorkRadar` instead of reading nonexistent `AgentProfile.status`, preserving live autonomous agent run status, active threads, subagents, routines, and swarm state.
  3. **Upgrade `narrate_summary` (`narrate.ts`)**: when targeting a specific agent, subagent, thread, or collective `"todos"` / `"agentes"`, hydrate from `buildLiveWorkRadar` so spoken summaries reflect current live runs and latest assistant replies rather than stale context.
- **Checks**: Unit tests in `src/lib/operator/executor/actions/workStatusAndSearch.test.ts` verifying `peek_work_status` spoken synthesis, `peek_agents` live autonomous status preservation, and `narrate_summary` live refresh.

### S3 — Fast Fuzzy Thread Identification & Deep Search (`search_threads`, `chatIndex.ts`, STT Normalizer & Prompt Sync)
- **Verbatim**:
  > "en Threads también debería poder entender qué Thread están en ejecución. Si yo le hablo de alguno que lo puede identificar rápidamente, buscándolo"
- **Behavior**:
  1. **Create `src/lib/operator/context/threadSearch.ts`** and expose read-only action **`search_threads`** (`contract.ts`, `peekWorkspace.ts`, `executor/index.ts`, `toolSuites.ts`, `prompt.ts`, `realtimeBridge.ts`):
     - Params: `query?: string`, `status?: 'all' | 'running' | 'waiting' | 'idle' | 'error'`, `provider?: string`, `includePreview?: boolean` (default `true`), `allWorkspaces?: boolean` (default `false`), `limit?: number` (`1..12`, default `6`).
     - Ranks workspace threads, agent chats, and active subagents using accent/stop-word normalization, title exact/token/fuzzy scoring, provider matching, live status/running boost, live streaming line matching, and bounded recent-message content fallback (`loadChatThread` on top candidates when title scores are weak).
     - Returns ranked matches with `id`, `title`, `kind`, `provider`, `status`, `needsYou`, `liveLine`, `lastReplyPreview`, `matchedSnippet`, and `score`, plus a clean human `spokenSummaryEs` free of raw UUIDs.
  2. **Broaden `chatIndex.ts` (`consultChats`)**: support natural Spanish thread references (*"el hilo donde vimos permisos"*, *"qué pasó en el thread de voice mode"*, *"qué threads están corriendo"*) using token-aware matching instead of failing on rigid 1–2 word regexes.
  3. **STT Phonetics, Tool Suites & Prompt Sync**:
     - Add `triads?`, `traiads?`, `threds?` → `thread`/`threads` and `normalizeWithWorkspaceEntities(text, context)` in `src/lib/operator/planner/voiceNormalizer.ts`.
     - Add `peek_work_status`, `search_threads`, `peek_search`, and `read_finding` to `TOOL_SUITE_DEFINITIONS.inspect` in `src/lib/operator/planner/toolSuites.ts` and expand `INSPECT_RE` for natural status & thread-lookup phrasing.
     - Sync `src/lib/operator/planner/prompt.ts` JSON schema and rules with `peek_work_status`, `search_threads`, and all Argos v2 tools so both native-tool and JSON-schema planners can invoke them reliably.
- **Checks**: Unit tests in `src/lib/operator/context/threadSearch.test.ts`, `voiceNormalizer.test.ts`, `toolSuites.test.ts`, and `chatIndex.test.ts`.

### S4 — Unified Argos ↔ Voice Mode Brain (Zero Split-Brain in Realtime & Cascaded)
- **Verbatim**:
  > "También claramente tenemos que identificar cómo acoplar esto con el voice mode. Ya que diría que no está en su mejor momento. Está. Muy verde."
- **Behavior**:
  1. **Dynamic Live Instructions for Realtime S2S (`src/lib/operator/voice/realtimeContext.ts`)**:
     - Replace the 1-line hardcoded instructions in `ArgosStrip.tsx` with `buildRealtimeSessionInstructions(context)` (`<= 450` tokens via `kite-ctx`), embedding Argos persona, active workspace/branch, current Live Work Radar snapshot (running agents/threads/`needsYou`), and concise tool usage rules (`peek_work_status`, `search_threads`, `read_finding`, `navigate_view`, `control_subagent`, `call_thinker_agent`).
  2. **Hydrated Async Context on Realtime Tool Calls (`realtimeBridge.ts`, `ArgosStrip.tsx`)**:
     - Upgrade `RealtimeVoiceBridge.subscribeEvents()` to accept `() => TurnContext | Promise<TurnContext>` and wire `ArgosStrip.tsx` to call `buildEnrichedTurnContext(mode, workspaceId)` on every tool call instead of passing an empty context shell.
     - Expand `REALTIME_TOOL_NAMES` to include `peek_work_status`, `search_threads`, `peek_search`, `read_finding`, `control_subagent`, `launch_thread`, `launch_agent`, `navigate_view`, `read_diff`, `manage_routines`, and `manage_memory`.
     - Bound tool output payloads returned to Realtime (`<= 1,800` chars structured summary) to keep the S2S audio session fast and coherent.
  3. **Rust Realtime Text & Proactive Injection (`src-tauri/src/voice_realtime.rs`, `src-tauri/src/main.rs`)**:
     - Add `voice_realtime_send_text(text, role?, respond?)` supporting OpenAI/xAI Realtime (`conversation.item.create` + optional `response.create`) and Gemini Live (`clientContent` turn).
     - Expose `sendUserText(text)` and `sendProactiveUpdate(summary)` on `RealtimeVoiceBridge`.
     - Route hybrid composer text inputs during an active Realtime call through `realtimeBridge.sendUserText(text)` instead of firing a colliding Cascaded turn.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml voice_realtime`, `npm run verify:ipc`, and Vitest suites `realtimeContext.test.ts`, `realtimeBridge.test.ts`, `ZedStrip.test.tsx`.

### S5 — Proactive External Thread/Agent Watcher & Voice Mode Stability Hardening
- **Verbatim**:
  > "acoplar esto con el voice mode. Ya que diría que no está en su mejor momento. Está. Muy verde."
- **Behavior**:
  1. **Create `src/lib/operator/workStatusWatcher.ts` & `src/lib/operator/delegatedThreadWatcher.ts`**:
     - Active only while a voice session is open and `progressUpdatesEnabled !== false`.
     - **Manual sibling threads stay quiet (`L4`/`T7`)**: external top-level Threads typed manually by the user outside Voice Mode (e.g. split-pane chats) only emit proactive alerts on blocking `needsYou` confirmation gates and stay pull-only via `peek_work_status` / `search_threads`.
     - **Voice-coupled Threads & Autonomous Agents (`L5`/`T8`)**: whenever Voice Mode itself launches or sends instructions to a top-level Thread (`launch_thread` / `confirm_proposal(targetKind: 'thread')`) or Autonomous Agent (`launch_agent` / `confirm_proposal(targetKind: 'agent')`), that target is registered in `delegatedThreadWatcher.ts` (`trackDelegatedThread`, persisted per `parentThreadId` with 30-min TTL and baseline assistant snapshot so even 1s completions never slip between polls).
     - **Real Rust settlement wakeup (`src-tauri/src/chat/runtime/settle.rs`)**: `finish_run` emits `chat-thread-event` (`{ kind: "threadSettled", threadId, runId, status, ok, stopped, profileId, isSubagent }`) so both `delegatedThreadWatcher` and `ExternalWorkStatusWatcher` wake immediately instead of relying solely on 8s polling.
     - When a Voice-coupled Thread or Agent finishes (`completed` / `waiting` / `failed`), Voice Mode automatically reads its final reply (`readThreadFinalOutput`), condenses a natural qualitative Spanish summary (`summarizeSubagentFindingsForVoice`, zero raw paths/UUIDs), records it into CCR + `SharedContextStore` (`finding:<threadId>`) + `WorkingContext` + `EpisodicMemory`, appends a proactive summary turn to the bound voice thread timeline, and narrates it via `VoiceTurnArbitrator` (Cascaded TTS or Realtime `sendProactiveUpdate`), deduplicating against `ExternalWorkStatusWatcher` so no update is ever spoken twice.
     - Active Voice-coupled Threads/Agents also keep the inactivity auto-sleep guard (`ArgosStrip.tsx`) aware of in-flight delegated work alongside `hasActiveTrackedSubagents()`.
     - Folds multiple simultaneous updates through `VoiceTurnArbitrator` so Argos delivers one clean spoken update when the line is free.
  2. **Zero Audio Overlap & Clean Voice Recovery (`ArgosStrip.tsx`)**:
     - Route proactive voice notices through `realtimeBridge.sendProactiveUpdate()` when Realtime transport is active, and guard Cascaded `ttsNarrator.speak()` so it NEVER speaks over an active Realtime audio stream.
     - Reset `consecutiveEmptyCapturesRef` cleanly on successful speech turns / manual unmute, and surface an explicit non-blocking `statusHint` whenever Realtime falls back to Cascaded mode (including reason, e.g., missing API key vs connection error).
- **Checks**: `src/lib/operator/workStatusWatcher.test.ts` and `src/components/ZedStrip.test.tsx`.

### S6 — End-to-End Verification, Automated Quality Gate & Manual QA Handoff
- **Checks**:
  - `npx tsc --noEmit` (0 errors)
  - `npx vitest run src/lib/operator src/components/ZedStrip.test.tsx src/components/ArgosCompanionBar.test.tsx src/components/views/chat/ThreadVoiceMode.test.tsx`
  - `cargo test --manifest-path src-tauri/Cargo.toml voice_realtime`
  - `npm run verify:ipc` and `npm run verify:design`
  - `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`)
  - Propose 1 consolidated manual QA task in Kite Tasks (`qa-task-handoff`) at closeout awaiting user confirmation.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (TurnContext snapshot shape & ReAct observation envelope in index.ts)`, route: `inline`): Created `src/lib/operator/context/liveWorkRadar.ts` (`unwrapChatSummaries`, `fetchAgentChatsByProfile`, `buildLiveWorkRadar`, `formatLiveWorkBriefingEs`, `sortThreadsRunningFirst`), fixed per-profile `list_agent_chat_summaries({ agentId })` + running-first live merge in `workspaceSnapshot.ts` and `contract.ts`, wired `formatReactObservationBatch` from `reactEnvelope.ts` into `src/lib/operator/index.ts`, and verified `liveWorkRadar.test.ts` + `reactEnvelope.test.ts` green.
- [x] **T2** (`S2`, Risk: `item 3 (shared operator contract & peek_agents/narrate_summary actions)`, route: `inline`): Added `peek_work_status` action schema & executor backed by `buildLiveWorkRadar`, upgraded `peek_agents` (real live status without nonexistent `AgentProfile.status` overwrite) and `narrate_summary` (live radar refresh before stale context fallback), verified in `workStatusAndSearch.test.ts` and `argosV2Peek.test.ts`.
- [x] **T3** (`S3`, Risk: `item 3 (shared chatIndex, voiceNormalizer, toolSuites & planner prompt)`, route: `inline`): Created `src/lib/operator/context/threadSearch.ts`, wired `search_threads` action schema & executor, broadened `chatIndex.ts` with Spanish stop-word filtering, added `triads?`/`traiads?`/`threds?` + `normalizeWithWorkspaceEntities` in `voiceNormalizer.ts`, fixed `heuristic.ts` non-terminal agent guard, added `peek_work_status`/`search_threads`/`peek_search`/`read_finding` to `toolSuites.ts`, and synced `prompt.ts` (`threadSearch.test.ts`, `workStatusAndSearch.test.ts`, `chatIndex.test.ts`, `llm.test.ts` green).
- [x] **T4** (`S4`, Risk: `item 3, item 4 (new voice_realtime_send_text IPC command, Realtime tool loop & async context hydration)`, route: `inline`): Added `voice_realtime_send_text` + `build_provider_text_events` + Gemini Live union-type schema sanitization (`sanitize_gemini_schema`) in `src-tauri/src/voice_realtime.rs` and registered in `src-tauri/src/main.rs` (`cargo test voice_realtime` `11/11` passed), created `src/lib/operator/voice/realtimeContext.ts`, upgraded `realtimeBridge.ts` (expanded tools, generation-guarded `subscribeEvents`, async `TurnContext`, bounded output, `sendUserText`/`sendProactiveUpdate`), and wired into `ArgosStrip.tsx` (`realtimeContext.test.ts`, `realtimeBridge.test.ts` green).
- [x] **T5** (`S5`, Risk: `item 4 (voice session watcher concurrency, Realtime/Cascaded audio mutual exclusion & re-arm loop)`, route: `inline`): Created `src/lib/operator/workStatusWatcher.ts` (disposal-guarded external Thread & Autonomous Agent completion/`needs_you`/error watcher), mounted in `ArgosStrip.tsx` with Realtime/Cascaded audio mutual exclusion, `voiceTurnArbitrator` Realtime sync, hybrid Realtime text routing, active fallback `statusHint` in `SingleThreadPane.tsx`, and S4/S5 tests in `workStatusWatcher.test.ts` + `ZedStrip.test.tsx`.
- [x] **T6** (`S6`, Risk: `none`, route: `inline + independent verifier`): Verified all automated gates & Round 2 Independent Verifier (`APPROVE`):
  - `npx tsc --noEmit`: 0 errors.
  - `npx vitest run src/lib/operator src/components/ZedStrip.test.tsx src/components/ArgosCompanionBar.test.tsx src/components/views/chat/ThreadVoiceMode.test.tsx`: `59/59` files passed, `619/619` tests passed.
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code voice_realtime`: `11/11` passed, `0` failed.
  - `npm run verify:ipc`: `[PASS]` (`469` registered, `0` new broken IPC contracts).
  - `npm run verify:design`: `[PASS]` (`0` blocking errors).
  - `node .kite/sanitizer/audit-references.mjs --check`: `[AUDIT CLEAN]` (`458` files, `0` leaks).
  - Live desktop CDP E2E (`npm run verify:desktop:e2e`) & hardware mic manual QA pending user confirmation for consolidated Kite Tasks handoff (`qa-task-handoff`).
- [x] **T7** (`S5`, Risk: `item 3 (proactive watcher notification scope)`, route: `inline`): Restricted `ExternalWorkStatusWatcher` so manual sibling chat threads do not emit unsolicited spoken completion/error notices while preserving Autonomous Agent lifecycle alerts and blocking `needs_you` alerts; verified via `workStatusWatcher.test.ts` (3/3), full operator+ArgosStrip suite (58/58 files, 609/609 tests), and Independent Spec Verifier (`APPROVE`).
- [x] **T8** (`S5`, Risk: `item 3, item 4 (Rust chat-thread-event emission, voice-coupled thread/agent return watcher & deduplication with ExternalWorkStatusWatcher)`, route: `inline`): Emitted `chat-thread-event` (`threadSettled`) in `src-tauri/src/chat/runtime/settle.rs`; created `src/lib/operator/delegatedThreadWatcher.ts` (`trackDelegatedThread`, `localStorage` persistence with 45m TTL, `baselineAssistantItemId` fast-completion detection, CCR/WorkingContext/EpisodicMemory persistence, timeline summary turn + `VoiceTurnArbitrator` spoken summary); wired `launchThread.ts`, `launchAgent.ts`, `workStatusWatcher.ts` (dedupe via `isDelegatedThreadTracked`/`wasDelegatedThreadRecentlyHandled` while keeping manual sibling threads quiet per `L4`/`T7`), and `ArgosStrip.tsx`. Verified: `tsc --noEmit` (`0`), Vitest (`63/63` files, `707/707` tests incl. `delegatedThreadWatcher.test.ts` `4/4` & `workStatusWatcher.test.ts` `6/6`), Cargo (`build_thread_settled_event_payload` + `finish_run_marks_unread` `2/2` passed), `verify:ipc` (`PASS`), `verify:design` (`PASS`), `audit-references.mjs --check` (`[AUDIT CLEAN]`).

---

## Log

- **L1 (2026-11-28 — Initial Audit & Scope Alignment)**:
  > "Okey, necesitamos ver cómo continuamos mejorando la parte de el asistente. Argos, para hacerlo mucho más, eh, funcional. ¿A qué me refiero con esto? Que no lo sé, pueda, te, tener contexto de por ejemplo. Agentes en ejecución, si yo le puedo preguntar. Eh, ¿qué tal va? Los agentes que están trabajando. Me haga un breve resumen, por ejemplo. Tal agente sigue trabajando, tal agente respondió y dijo esto. Resumidamente claro. Ese tipo de cosas. O, por ejemplo, en Threads también debería poder entender qué Thread están en ejecución. Si yo le hablo de alguno que lo puede identificar rápidamente, buscándolo en, no lo sé, se me ocurren ese tipo de cosas, pero claro, tenemos que llegar a aterrizar para construir algo muchísimo mejor y avanzar rápidamente hasta tener un asistente muy pero muy capaz. También claramente tenemos que identificar cómo acoplar esto con el voice mode. Ya que diría que no está en su mejor momento. Está. Muy verde."
  - Audited Kite's live Argos + Voice Mode code on `feat/agents-platform-v4` and confirmed 5 concrete architectural defects: orphaned `reactEnvelope.ts` (400-char JSON truncation in `index.ts:129`), `list_agent_chat_summaries` object-unwrap bug in `workspaceSnapshot.ts:207`, stale `AgentProfile.status` overwrite in `peek_agents`, rigid thread lookup in `chatIndex.ts` + missing `triads` normalization + missing inspect tools in `toolSuites.ts`, and Realtime Voice Mode split-brain (`ArgosStrip.tsx:794-829` hardcoded 1-line instructions + empty `TurnContext` + Cascaded/Realtime proactive TTS overlap).
- **L2 (2026-11-28 — User Authorization)**:
  > "A ver, realmente quiero que abarquemos todo. O sea, con todo me refiero a lo que hablamos. ... todo lo que hablamos sobre las funcionalidades y demás, qué vamos a resolver eso"
  - User confirmed full scope across live Agent/Thread awareness, fast fuzzy Thread search, and Argos ↔ Voice Mode coupling (leaving unrelated external dictation work aside). Created `odd/tasks/argos-live-awareness-and-voice-coupling.md` (`S1–S6`, `T1–T6`) and Engram mirror before starting `T1`.
- **L3 (2026-11-28 — Implementation Complete, Round 1 Verifier Fixes & Round 2 `APPROVE`)**:
  - Implemented `T1–T5` across `liveWorkRadar.ts`, `threadSearch.ts`, `workspaceSnapshot.ts`, `reactEnvelope.ts`, `index.ts`, `contract.ts`, `peekWorkspace.ts`, `narrate.ts`, `executor/index.ts`, `chatIndex.ts`, `voiceNormalizer.ts`, `heuristic.ts`, `toolSuites.ts`, `prompt.ts`, `realtimeContext.ts`, `realtimeBridge.ts`, `workStatusWatcher.ts`, `ArgosStrip.tsx`, `SingleThreadPane.tsx`, `src-tauri/src/voice_realtime.rs`, and `src-tauri/src/main.rs`.
  - Round 1 Independent Spec Verifier flagged 5 real production edge cases (Rust `list_agent_chat_summaries(None)` excluding `profileId` chats, Gemini Live union array `type` schema rejection for `control_subagent`, async listener/connect race guards, `narrate.ts` stale-context order, and hidden fallback `statusHint` + Realtime `voiceTurnArbitrator` sync). All 5 were fixed and re-verified (`APPROVE` across `S1–S5`).
  - Final gates: `tsc` `0`, Vitest `59/59` files (`619/619` tests), `cargo test voice_realtime` `11/11`, `verify:ipc` PASS, `verify:design` PASS, sanitizer `[AUDIT CLEAN]` (`458` files). Ready to propose 1 consolidated manual QA task in Kite Tasks.
- **L4 (2026-11-28 — Live Split-Pane Feedback Correction)**:
  > "Primero que nada probé lo de splitear, y colocar una sesión a un lado, de esta. Me sirvió, le puse hola. Bueno, lo raro que me pareció es que me dijera en la sesión de voz, que esa sesión hola había terminado, siendo que yo no pregunté absolutamente nada"
  - Updated `S5` and added `T7`: `ExternalWorkStatusWatcher` must not speak unsolicited completion/error notices for manual sibling chat threads (such as split-pane threads typed by the user directly); those threads remain queryable via `peek_work_status` / `search_threads` and only surface proactively on blocking `needs_you` gates, while Autonomous Agents (`ExternalWorkStatusWatcher`) and Argos-spawned subagents (`SubagentReturnWatcher`) keep full proactive completion alerts. User authorized implementation ("Sí, claro, quiero que recorras todo.").
- **L5 (2026-12-07 — Live Feedback: Voice-Launched Threads & Agents Must Stay Coupled & Summarize on Completion)**:
  > "Em por otro lado le di como una tarea de que revisara bastante bien el tema de que los agentes no se desligaran de sus conversaciones, quiero decir, por ejemplo, si una... si un voice mode lanzó una... un hilo o un thread que no se desligue de él, que, por ejemplo, si termina ese thread que me haga un resumen, el mismo voice mode. Diré que eso es bastante útil, ya que ahora mismo como que se desliga."
  - Code audit confirmed: (1) `launchThread.ts` and `launchAgent.ts` fired-and-forgot without registering delegated targets back to the voice session; (2) `ExternalWorkStatusWatcher` skipped all `entry.kind === 'thread'` completions after `T7` (even threads launched by Voice Mode itself); (3) Rust `finish_run` in `src-tauri/src/chat/runtime/settle.rs` never emitted `'chat-thread-event'`, leaving `workStatusWatcher.ts:97` listening to a phantom event. Updated `S5` and added `T8` to keep manual sibling threads quiet while coupling all Voice-launched Threads & Agents so Voice Mode automatically reads, summarizes, remembers, and narrates their completion.
- **L6 (2026-12-07 — `T8` Verified Complete)**:
  - Implemented Rust `chat-thread-event` (`threadSettled`) in `settle.rs`, created `delegatedThreadWatcher.ts` + `delegatedThreadWatcher.test.ts`, and wired `launchThread.ts`, `launchAgent.ts`, `workStatusWatcher.ts`, and `ArgosStrip.tsx`. Verified after final edit: `tsc --noEmit` (`0`), Vitest (`63/63` files, `707/707` tests), Cargo (`build_thread_settled_event_payload` + `finish_run_marks_unread` `2/2`), `verify:ipc` (`PASS`), `verify:design` (`PASS`), `audit-references.mjs --check` (`[AUDIT CLEAN]`).
