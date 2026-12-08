# Proactive Agents v3 — Unified Voice/Agent Context, Live Proactive Engine, Proactive Templates & 5-Layer Verification

Objective: Eliminate Voice Mode / Argos context collisions with Autonomous Agents and threads, fix broken Safe Background routine prechecks and warm-session memory/approval durability, introduce a universal 3-level Proactive Posture with a dedicated `Proactive` template category that actually works out of the box, and verify everything end-to-end with a 5-layer test and Desktop CDP E2E suite.
Branch: `feat/agents-platform-v4`.
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- agent_templates::tests routines::tests routines_safety::tests agent_mind::tests agent_items::tests agent_suggestions::tests agents::tests chat::recipe::tests chat::turn_pipeline_tests ctx_bridge::tests remote::tests agent_campaigns::tests`, `npx tsc --noEmit`, `npx vitest run`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `node scripts/e2e/run.mjs --spec proactive-agents-voice`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

---

## Specs

- **S1 — Voice Mode ↔ Thread Persistence & Agent Voice Mode Identity (`src-tauri/src/chat_commands/turns_cmd.rs`, `src-tauri/src/agent_mind/memory.rs`, `src/lib/ipc/voiceContext.ts`, `src/lib/operator/voice/voiceSessionStore.ts`, `src/components/views/agents/AgentChatShell.tsx`, `src/components/views/chat/SingleThreadPane.tsx`, `src/lib/operator/context/workspaceSnapshot.ts`, `src/lib/operator/planner/prompt.ts`, `src/lib/operator/voice/realtimeContext.ts`)**:
  - Verbatim (sanitized):
    > "También hay cierto como error de lógica que tal vez tenemos y es relacionado con el voice mode o no lo sé, todas esas cosas que tal vez no tienen como cierto contexto con lo demás, chocan básicamente."
  - Behavior:
    1. Add `sync_voice_turn_to_thread` (idempotent persistence of completed voice user+assistant turns into `thread["items"]` keyed by `voiceTurnId`, `origin: "voice"`) and `get_agent_voice_context` (bounded summary of agent profile, `SOUL.md`, `MEMORY.md`, active `learned.json` entries, enabled skills, pending `needs_you` work items, pending suggestions, and last 6 persisted thread messages).
    2. Track `boundAgentId` / `boundAgentName` in `voiceSessionStore.ts` (`startSession(..., opts)`), hydrate persisted `thread.items` into voice/Realtime history (`getConversationHistory` and `buildRealtimeSessionInstructions` alongside `WorkingContext` and `EpisodicMemory`), and deduplicate `mergeTimeline` by `voiceTurnId` across `SingleThreadPane.tsx` and `AgentChatShell.tsx`.
    3. Give `AgentChatShell.tsx` full Voice Mode UI parity (`VoiceTeleprompterDock`, `VoiceTranscriptCard`, `inactivityNotice`, `onSessionEnded` flush), and when `boundAgentId` is set, instruct both Cascaded and Realtime voice planners to answer as that Autonomous Agent using its Soul, memory, skills, and thread context rather than generic Argos.
  - Checks: Cargo tests for `sync_voice_turn_to_thread` idempotency and `get_agent_voice_context` bounding; Vitest in `voiceSessionStore.test.ts` and `AgentChatShell.test.tsx`.

- **S2 — Consultative Action Confirmations, Allowlisted `ctx_exec`, & Live Chat Approval Bridge (`src/lib/operator/executor/actions/manageRoutines.ts`, `manageTasks.ts`, `peekWorkspace.ts`, `workspaceOps.ts`, `resolveProactive.ts`, `src-tauri/src/ctx_bridge.rs`)**:
  - Verbatim (sanitized):
    > "corregir y mejorar... todas esas cosas que tal vez no tienen como cierto contexto con lo demás, chocan básicamente."
  - Behavior:
    1. Attach `deferredAction` to `DraftTaskProposal` for `manage_routines` (`create` / `fullAccess`) and bulk `manage_tasks` so `executeConfirmProposalAction` runs the real routine or ticket mutation instead of `launch_agent`.
    2. Implement allowlisted `ctx_exec` IPC in `src-tauri/src/ctx_bridge.rs` (registered in `main.rs`) supporting `tsc`, `vitest`, `cargo_check`, `cargo_test`, `sanitizer`, `verify_ipc`, `verify_design` with strict shell-metacharacter rejection, discrete args via `crate::hidden_exec::hidden_command`, bounded timeout, and CCR storage; fix `workspaceOps.ts` payload shape.
    3. Bridge `resolve_proactive_item(answer_needs_you)` to inspect live runs/threads carrying `pendingApproval` and invoke `respond_chat_approval` with explicit two-step `confirmed: true` validation, while preserving the zero-voice-merge/commit block on `worktree_merge_approval` and `commit_approval`.
  - Checks: Cargo tests in `ctx_bridge::tests` (allowlist + injection rejection); Vitest in `manageRoutines.test.ts`, `manageTasks.test.ts`, `workspaceOps.test.ts`, and `resolveProactive.test.ts`.

- **S3 — Voice/Realtime Lifecycle, Companion Context & Remote Session Isolation (`src/components/ArgosStrip.tsx`, `src/lib/operator/voice/voiceSessionStore.ts`, `voiceCallReceipts.ts`, `planner/llm.ts`, `src/components/ArgosCompanionBar.tsx`, `src/App.tsx`, `src-tauri/src/remote/voice.rs`, `src-tauri/src/voice_realtime.rs`)**:
  - Behavior:
    1. Clear `manualCommandResult` on every new turn/session start so TTS is never permanently silenced after an error; keep `realtimeActiveTurnRef.current` open across intermediate tool receipts until spoken/text reply finishes, merge late user STT before tool calls without splitting receipts, route orb text/confirm through Realtime when active, refresh Realtime instructions on workspace/agent switch, and document `resolve_proactive_item`, `propose_task`, `manage_tasks`, and `manage_routines` in `realtimeContext.ts`.
    2. Snapshot `activeTransport` / `activeRealtimeProvider` before resetting state in `stopSession()` and clear `draftProposal`, `draftProposalByScope`, `pendingDisambiguationByScope`, `handsFreeReplyUntilMs`, `boundAgentId`, and `boundAgentName`. Transition `voiceTurnArbitrator` through `'post_tts_guard'` around `POST_TTS_ECHO_GUARD_MS`; enforce `progressUpdatesEnabled` and `isVoiceSessionOpen()` across `subagentReturnWatcher.ts` and `proactiveWatcher.ts`; remove duplicate `pendingPromptSuffix` append in `llm.ts` `staticPrefix`.
    3. Mount `ArgosStripHost` when `companionBarOpen` is true (with safe fallback in `ArgosCompanionBar.tsx`), expose `data-active-view` / `data-work-mode` / `data-active-agent-id` / `data-active-view-title` on the main workspace shell container in `App.tsx` (never `TitleBar.tsx`), and consume `getLastAttachedContextSnapshot()` in `prompt.ts`.
    4. Prevent mobile `voice.realtime.start` from hijacking an active desktop Realtime call (`desktop_voice_session_active`) and pass `capture_local_mic: false` so remote mobile calls never open the desktop microphone.
  - Checks: Vitest in `ArgosStrip.test.tsx`, `ArgosCompanionBar.test.tsx`, `voiceSessionStore.test.ts`, `llm.test.ts`; Cargo `remote::tests`.

- **S4 — Safe Background Routine Precheck Fixes, `sensitive_guard` & Clean Seed (`src-tauri/src/routines.rs`, `routines_safety.rs`, `src/components/views/routines/safeBackgroundPresets.ts`, `src-tauri/crates/kite-cli-core/src/sensitive_guard.rs`, `src-tauri/src/agents.rs`, `persist.rs`)**:
  - Verbatim (sanitized):
    > "continuar con puntos de mejora, correcciones e implementaciones... algunos, ejecutar tareas autónomamente."
  - Behavior:
    1. Add backwards-compatible `precheckExpect` (`"zero"` default | `"nonzero"`), refactor `run_precheck_command` to use `crate::hidden_exec::hidden_command`, and fix all 3 `SAFE_BACKGROUND_PRESETS`: `reference_cleanup` uses `precheckExpect: "nonzero"`; `commit_safety` uses persisted git-fingerprint delta precheck so clean unchanged repos skip at 0 tokens; `daily_commits` operates on real uncommitted dirty files (`isolationMode: "none"`, `commitPolicy: "local_only_guarded"`, explicit `git add -- <paths>`, zero push, mandatory Approval Dot on sensitive modules or mixed scopes) skipping cleanly at 0 tokens when clean.
    2. Fix `sensitive_guard.rs` self-protection path (`src-tauri/crates/kite-cli-core/src/sensitive_guard.rs`), add `"campaign"` and `"subagents"` to `CANONICAL_TOOL_FAMILIES` (`agents.rs` + `AgentToolPolicySection.tsx`), fix `persist.rs` seeded `Orion` routine (`workspaceId: Null`, `routineMode: "look_around"`, `outputActions: ["notify_desktop"]`, `enabled: false`), add authorized workspace fallback in `resolve_routine_cwd`, and pass `root` cleanly in `compile_routine_prompt_with_root_at`.
  - Checks: Cargo tests in `kite-cli-core`, `routines::tests`, `routines_safety::tests`, `agents::tests`; Vitest `RoutinesView.test.tsx`.

- **S5 — Warm-Session Mind Deltas, Durable Macro-Approvals, `on_session_open` & Campaign Auto-Resume (`src-tauri/src/chat/recipe.rs`, `spawn.rs`, `pipeline.rs`, `routines.rs`, `agent_campaigns/mod.rs`, `runner.rs`, `main.rs`)**:
  - Behavior:
    1. Include `SOUL.md`, active `learned.json` fingerprint, `memory/*.md`, `linked_skill_refs`, and `tool_policies` in `recipe_revision`; on `StartMode::Warm`, prepend a compact `[Agent Mind Update]` delta when the agent's mind fingerprint changed since the last turn in that thread (zero overhead when unchanged).
    2. Persist `thread["proposalApproved"] = true` on `grant_thread_proposal_approval`, and resolve `is_thread_proposal_approved` across restarts and up to 3 `parentThreadId` hops so spawned child subagents inherit non-sensitive macro-approval while `sensitive_guard` keeps vetoing sensitive modules.
    3. Add `"on_session_open"` trigger (minimum 4h cooldown) fired asynchronously on startup after `start_routine_scheduler()`; run incremental ODD commit learning in `poll_workspace_git_events` even when no git routines are enabled; and allow `maybe_auto_resume_scheduled_campaigns()` to auto-resume system-paused (`active_hours` / `app_restart`) campaigns while respecting explicit manual pauses.
  - Checks: Cargo tests in `chat::recipe::tests`, `chat::turn_pipeline_tests`, `routines::tests`, `agent_campaigns::tests`.

- **S6 — Universal 3-Level Proactive Posture & Initiative Contract (`src-tauri/src/persist.rs`, `agents.rs`, `agent_mind/memory.rs`, `home.rs`, `routines.rs`, `src/components/views/agents/AgentControlPanel.tsx`, `AgentSettingsTab.tsx`, `src/lib/ipc/agents.ts`)**:
  - Verbatim (sanitized):
    > "La idea es que puedan llegar a ser más... serviciales y proactivos que puedan, algunos, ejecutar tareas autónomamente... todos quizás puedan ser proactivos, pero claro, tenemos que comenzar a configurarlos correctamente y demás."
  - Behavior:
    1. Add optional backwards-compatible `proactivePosture` (`"on_demand"` default | `"proactive"` | `"autonomous"`) to `AgentProfile` with optional `syncStarterRoutines` on profile updates.
    2. Inject `## Proactive Initiative Contract` for `"proactive"` / `"autonomous"` agents (silent `HEARTBEAT_OK` rule, `kite_agent_suggest` / `:::suggestion { ... } :::` extraction across `look_around`, `standard`, `watch_pr`, and `safe_background`, `needs_you` escalation, and ```` ```kite-agent-offer ``` ```` syntax matching `AgentOfferCard.tsx`) plus proactive Turn-0 onboarding rules in `home.rs`.
    3. Expose a 3-segment token-compliant **Proactive Posture** control (`On Demand` · `Proactive` · `Autonomous`) in `AgentControlPanel.tsx` and `AgentSettingsTab.tsx`.
  - Checks: Cargo `agents::tests`, `agent_mind::tests`, `routines::tests`; Vitest `AgentControlPanel.test.tsx`, `AgentSettingsTab.test.tsx`.

- **S7 — `Proactive` Template Category, Rich Souls & Opt-In Live Routines (`src-tauri/src/agent_templates.rs`, `src/components/views/agents/agentTemplatesCatalog.ts`, `AgentTemplatesGallery.tsx`, `AgentTemplatePartsPicker.tsx`, `AgentCreatePane.tsx`, `src/lib/ipc/agentTemplates.ts`)**:
  - Verbatim (sanitized):
    > "diría que podríamos inclusive como crear cierta categoría de agentes que estén en los templates. Que sean agentes proactivos."
  - Behavior:
    1. Add `("proactive", "Proactive")` as the first category in `TEMPLATE_CATEGORIES` (7 categories total) and 4 repo-agnostic proactive templates (`workspace-chief-of-staff`, `odd-product-scout`, `hygiene-commit-steward`, `autonomous-delivery-watchdog` -> 24 templates total) with multi-section `SOUL.md` templates and real bundled skills.
    2. Refactor `seed_template_routines` to resolve workspace UUIDs or paths cleanly, persist `routineMode`, `backgroundPreset`, `precheckCommand`, `precheckExpect`, `isolationMode`, `commitPolicy`, and `outputActions`, and honor `activateRoutinesOnInstall` (defaulting `true` for proactive starter routines, `false` for standard templates).
    3. Update `AgentTemplatesGallery.tsx` & `AgentTemplatePartsPicker.tsx` to highlight `Proactive` / `Autonomous` postures, routine mode/trigger tags, and the explicit **"Activate selected routines on install"** checkbox.
  - Checks: Cargo `agent_templates::tests`; Vitest `AgentTemplatesGallery.test.tsx`.

- **S8 — 5-Layer Testing, Sabotage Gate, Visual Verification & QA Handoff (`scripts/e2e/specs/proactive-agents-voice.e2e.mjs`, `docs/qa/catalog.md`)**:
  - Verbatim (sanitized):
    > "Okay, me parece perfecto, pero también hay una parte de testeo que quiero también considerar para esto. Quiero que se haga bastante bien. Todas las partes de testeos y demás."
  - Behavior:
    1. Cover every Wave 1–3 defect and capability with deterministic Rust unit tests + Vitest unit/UI tests (RED -> GREEN).
    2. Run all static/build gates (`cargo check --bins`, `tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, `vite build`).
    3. Add isolated Desktop CDP E2E spec `scripts/e2e/specs/proactive-agents-voice.e2e.mjs` (`PROACTIVE-AGENTS-VOICE-01`) covering `Proactive` template installation with live routines, `Proactive Posture` switching, fixed Safe Background presets in `RoutinesView`, and Agent Voice Mode parity + `sync_voice_turn_to_thread` roundtrip without duplicates across `1366x840` and `960x680`; execute `agents-routines`, `proactive-agents-voice`, `voice-audio-pipeline`, `argos-capabilities`, `voice-visual-matrix`, and `--sabotage=overlay` on both `proactive-agents-voice` and `voice-audio-pipeline`.
    4. Complete independent Sentinel code + visual PNG inspection and propose 1 consolidated QA task in Kite Tasks.
  - Checks: Full observed command outputs recorded in `## Log` before checking `[x]`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1, item 3, item 4 (thread persistence, new voice-context IPCs, bidirectional voice/text sync)`, route: `inline + bounded helper`) — Implement `sync_voice_turn_to_thread` & `get_agent_voice_context` (including `_kiteStub: true` hydration via `hydrate_thread`), `boundAgentId` tracking in `voiceSessionStore`, `interimTranscript` stop snapshot, timeline dedup, `AgentChatShell` voice UI parity, and Agent Soul/Memory/Thread hydration in Cascaded & Realtime planners.
- [x] **T2** (`S2`, Risk: `item 2, item 3 (allowlisted ctx_exec subprocesses, proposal confirm dispatch, respond_chat_approval bridge)`, route: `inline`) — Fix `manage_routines`/`manage_tasks` confirm dispatch via `deferredAction`, implement allowlisted `ctx_exec` in `ctx_bridge.rs`, and bridge `resolve_proactive_item(answer_needs_you)` to `respond_chat_approval`.
- [x] **T3** (`S3`, Risk: `item 3, item 4 (realtime/TTS lifecycle, arbitrator transitions, remote mic isolation)`, route: `inline`) — Fix `manualCommandResult` silencing, Realtime post-tool reply & late STT, `stopSession()` cleanup & fallback receipts, `post_tts_guard` & watcher gates, duplicate `pendingPromptSuffix`, `ArgosCompanionBar` mount & visual context attributes, and mobile `voice.realtime.start` isolation.
- [x] **T4** (`S4`, Risk: `item 1, item 2, item 3 (routine schema precheckExpect, safe background working-tree commits, sensitive_guard path)`, route: `inline`) — Add `precheckExpect` + `hidden_command` in `routines.rs`, fix all 3 `safeBackgroundPresets.ts` presets and `daily_commits` execution, `<SelectMenu>` label resolution in `RoutineEditorDrawer`, `sensitive_guard.rs` self-path, `CANONICAL_TOOL_FAMILIES`, `Orion` seed, `resolve_routine_cwd`, and `compile_routine_prompt_with_root_at`.
- [x] **T5** (`S5`, Risk: `item 1, item 3, item 4 (warm session delta injection, persisted proposalApproved inheritance, startup/campaign scheduler)`, route: `inline`) — Expand `recipe_revision` & warm-session mind delta injection, persist & inherit `proposalApproved` across child subagents (while preserving `readOnly`/routine permission mode ceilings), add `"on_session_open"` trigger, decouple ODD git-commit sync, and add campaign auto-resume.
- [x] **T6** (`S6`, Risk: `item 1, item 3 (AgentProfile proactivePosture schema & universal initiative contract)`, route: `inline`) — Add `proactivePosture` (`on_demand` | `proactive` | `autonomous`), `## Proactive Initiative Contract` + proactive Turn-0 rules + multi-mode suggestion extraction, and 3-segment switcher in `AgentControlPanel` & `AgentSettingsTab`.
- [x] **T7** (`S7`, Risk: `item 3 (template catalog schema & live opt-in routine seeding)`, route: `inline`) — Add `Proactive` category first with 4 repo-agnostic templates (24 total), rich multi-section `SOUL.md`, `seed_template_routines` with live opt-in & `precheckExpect`/`outputActions`, and `AgentTemplatesGallery` / `AgentTemplatePartsPicker` UI (with badge dedup).
- [x] **T8** (`S8`, Risk: `item 6 (comprehensive regression coverage)`, route: `inline`) — Author and pass all Cargo unit tests (`kite-cli-core` + 17 `kite-code` modules) and Vitest test suites covering every Wave 1–3 fix and feature.
- [x] **T9** (`S8`, Risk: `item 3, item 6 (static gates, Desktop CDP E2E & sabotage gate)`, route: `inline`) — Pass all static/build gates, add `scripts/e2e/specs/proactive-agents-voice.e2e.mjs` + `docs/qa/catalog.md`, run silent CDP E2E + Argos QA specs, and verify `[SABOTAGE CAUGHT]` on `--sabotage=overlay`.
- [x] **T10** (`S1–S8`, Risk: `none`, route: `independent verifiers + inline closeout`) — Independent `Model: "pro"` Sentinel code (`Final-Sentinel-Code-Audit`) & visual PNG (`Final-Visual-PNG-Auditor`) reviews both returned `APPROVE`, updated ODD checkboxes/`## Log`, updated `docs/qa/catalog.md`, synced Engram memory (attempted), and proposed 1 consolidated QA task (`qa-task-handoff`).

---

## Log

- **L1 (2026-12-07 — Initial Request, verbatim sanitized)**:
  > "Oye, quiero que realicemos una serie de mejoras y correcciones y implementaciones a toda la parte de agentes. Mira, hace bastantes ODDs que venimos intentando como replicar cierto comportamiento de [external proactive agent patterns]. Bueno, básicamente no hemos conseguido algo similar a eso y necesitamos continuar con puntos de mejora, correcciones e implementaciones. Pensar un poco más en el plan en sí, el comportamiento que deben tener y demás. La idea es que puedan llegar a ser más, em no lo sé. Serviciales y proactivos que puedan, algunos, ejecutar. tareas. Eh autónomamente. Mira, diría que podríamos inclusive como crear cierta categoría de agentes que estén en los templates. Que sean agentes proactivos. No lo sé. O bueno, todos quizás puedan ser proactivos, pero claro, tenemos que comenzar a configurarlos correctamente y demás. También pensar en el comportamiento, para eso me gustaría que leyeras todos los ODDs que tienen, que tenemos relacionados con esto. Y que vayamos corrigiendo y mejorando. También hay cierto como error de lógica que tal vez tenemos y es relacionado con el voice mode o no lo sé, todas esas cosas que tal vez no tienen como cierto contexto con lo demás, chocan básicamente."
- **L2 (2026-12-07 — Testing Scope Confirmation, verbatim)**:
  > "Okay, me parece perfecto, pero también hay una parte de testeo que quiero también considerar para esto. Quiero que se haga bastante bien. Todas las partes de testeos y demás."
- **L3 (2026-12-07 — Parallel Execution Structure Request, verbatim)**:
  > "Ok, mira, porque te vas a demorar demasiado, me gustaría que utilizaras muchos subagentes en paralelo y luego fueras optimizando y mejorando cada una de las funcionalidades. Puedes utilizar varios subagentes con hidrógeno. Gemini cuatro hidrógeno. Y bueno, luego vas eh mejorando, si es que hay algún error, utilizando un revisor con Gemini cuatro neón o tú incluso. Quiero que sigas esa estructura mejor para hacernos más rápido incluso."
- **L4 (2026-12-07 — Verification & Final `pro` Sentinel Closeout)**:
  - **Architecture & Reviews**: Multi-wave parallel execution (`wave-worker` with `Model: "flash"` / `wave-reviewer` & `jd-judge-a` with `Model: "pro"` because `KITE_DISPATCH` is unset in this Antigravity IDE session). Wave 1–3 reviews caught and drove fixes for routine permission ceilings, stub hydration (`hydrate_thread` in `turns_cmd.rs`), `interimTranscript` stop snapshot (`voiceSessionStore.ts`, `voiceCallReceipts.ts`), `ArgosStrip` realtime context key alignment, `SelectMenu` label resolution in `RoutineEditorDrawer`, `AgentChatShell` rail `×` padding & `960x680` voice draft strip clearance (`agent-surface.css`, `chat-core.css`), Settings stacked `SelectMenu` label width (`visual-language.css`), and `1 turno` singularization (`ArgosAudioSection.tsx`).
  - **Rust Verification**:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core` -> `17 passed; 0 failed` (after final `kite-cli-core` edit).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- agent_templates::tests routines::tests routines_safety::tests agent_mind::tests agent_items::tests agent_suggestions::tests agents::tests chat::recipe::tests chat::runtime::spawn::tests chat::runtime::pipeline::tests chat::turn_pipeline::tests chat::swarm::workers ctx_bridge::tests remote::tests agent_campaigns::tests voice_realtime::tests chat_commands -- --test-threads=1` -> `303 passed; 0 failed; 1 ignored` (`elevenlabs_realtime_live_canary_probe` ignored).
    - Post-final Rust edit (`turns_cmd.rs`, `agent_templates.rs`, `chat_commands_tests.rs`): `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- chat_commands agent_templates::tests -- --test-threads=1` -> `32 passed; 0 failed`.
  - **Frontend Vitest & Static / Build Gates**:
    - 60-file Wave 1–4 + Argos corpus (`npx vitest run ... --reporter=basic --maxWorkers=4`) -> `60 passed (60)`, `619 passed (619)` (before final P1/P2 CSS/TS/stub fix round).
    - Post-final edit rerun (`voiceCallReceipts.test.ts`, `ArgosStrip.test.tsx`, `AgentChatShell.test.tsx`, `AgentTemplatesGallery.test.tsx`, `RoutinesView.test.tsx`) -> `5 passed (5)`, `50 passed (50)`.
    - Post-final edit static & build gates: `npx tsc --noEmit` (exit 0), `npm run verify:ipc` (`Registered: 550`, exit 0), `npm run verify:design` (`[PASS] Zero blocking design/hygiene violations in target scope`), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN] Scanned 449 file(s)`), `npm run build` (`51.34s`, exit 0), `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code` (`40.19s`, exit 0). `src/components/TitleBar.tsx` verified clean (`git status --short`).
  - **Desktop CDP E2E & Sabotage Gate (`KITE_AUDIO_TEST_MODE=virtual`)**:
    - Post-final edits: `PROACTIVE-AGENTS-VOICE-01` (`PASS`, `15547ms`, `test-results/e2e/2026-12-07T23-57-38-857Z/PROACTIVE-AGENTS-VOICE-01`), `VOICE-VISUAL-MATRIX-01` (`PASS`, `17250ms`, `test-results/e2e/2026-12-07T23-58-11-604Z/VOICE-VISUAL-MATRIX-01`), `VOICE-PIPELINE-01` (`PASS`, `10388ms`), and `--sabotage=overlay` on `proactive-agents-voice` (`[SABOTAGE CAUGHT]` `2789ms`).
    - Pre-final-round suite passes (before final P0 stub + P1 UI/CSS polish): `AGENTS-ROUTINES-01` (`PASS`, `46069ms`), `ARGOS-CAPABILITIES-01` (`PASS`, `14634ms`), and `--sabotage=overlay` on `voice-audio-pipeline` (`[SABOTAGE CAUGHT]` `4829ms`).
  - **Final `Model: "pro"` Verdicts**:
    - `Final-Sentinel-Code-Audit` (`jd-judge-a`): **`APPROVE`** (0 P0/P1/P2 remaining).
    - `Final-Visual-PNG-Auditor` (`wave-reviewer`): **`APPROVE`** across all regenerated PNGs (`1366x840` & `960x680`, 0 P0/P1/P2 remaining).
