# Argos Fast UI Intent Routing (L0 Deterministic Action Bypass)

Objective: Analyze every action executed by Argos and introduce a strict, confidence-gated L0 deterministic intent router that intercepts unambiguous quick UI actions (`navigate_view`, `control_dock`, `control_thread_layout`, `open_browser`, `close_overlay`, `browser.close`) **before** heavy IPC context hydration (`buildEnrichedTurnContext`) and LLM planning — cutting end-to-end UI action latency from ~500–3,000 ms to `< 30 ms` with zero LLM tokens, zero false-positive hijacks on questions/delegations, full Argos-only authority enforcement, and safe Realtime S2S coordination.
Branch: `feat/linux-port-and-remote-nodes`.
Delivery strategy: `ask-on-risk` (forecast: ~600–850 authored changed lines across implementation, telemetry, and golden utterance tests; spec-only delivery in this pass — zero source edits until approved).
Test runner:
- `npx tsc --noEmit`
- `npx vitest run src/lib/operator src/components/ArgosStrip.test.tsx`
- `npm run verify:ipc`
- `npm run verify:design`
- `node .kite/sanitizer/audit-references.mjs --check`
- `npm run verify:gate -- --tier scoped --spec voice-mode`
Agent Impact: none — all fast intent detection, pre-context bypass, Realtime dedup, and test fixtures live strictly in the frontend Voice/Operator plane (`src/lib/operator/`, `src/components/ArgosStrip.tsx`) under the existing `isArgosDirectorAuthorized()` boundary; zero changes to `src-tauri/src/dispatch/mcp.rs`, `src-tauri/src/agent_mind/`, autonomy policies, routines, ESTOP, or `.agents/skills/`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

---

## Baseline Audit (Verified Against Current Codebase)

Argos currently exposes **40 native actions** (`src/lib/operator/contract.ts`), **7 progressive capability packs** (`src/lib/operator/capabilities/packs/*`), and **4 Realtime Talker/Thinker tools** (`src/lib/operator/voice/realtimeBridge.ts`). Auditing the live execution path revealed **five concrete bottlenecks**:

1. **Zero L0 coverage for modern Director UI actions**: `planTurnHeuristic()` (`src/lib/operator/planner/heuristic.ts`) only covers legacy Code-mode terminal actions (`open_terminals`, `close_terminals`, `inject_prompt`, `narrate_summary`, `manage_pane_layout`, `switch_workspace`, `launch_thread`, `spawn_subagent`, `stop_speaking`, proposal confirm/cancel). Every `navigate_view`, `control_dock`, `control_thread_layout`, `close_overlay`, and `browser.close` utterance falls through to the LLM (and occasionally takes 2 LLM hops via `inspect_capability` -> `run_capability`) just to dispatch a `< 5 ms` `sendUiRequest()`.
2. **Pre-L0 IPC hydration penalty (`src/lib/operator/index.ts:288-300`)**: `runOperatorTurn()` awaits `buildEnrichedTurnContext()` (6 parallel Tauri IPCs in `fetchWorkspaceSnapshot()` + per-profile `fetchAgentChatsByProfile()` + up to 650 ms `loadChatThread` / `loadArgosMindContext`) and `loadWorkspaceEpisodicMemory()` **before** running `planTurnHeuristic()`. When the 3 s cache is cold or invalidated by `kite:threads-changed` / `kite:agents-changed`, even `< 1 ms` local UI commands stall 100–650 ms on unused IPC reads, whereas `getLiveStageSnapshot()` and `voiceSessionStore.getSnapshot()` are synchronous in-memory reads (`< 0.1 ms`).
3. **`DIRECT_LOCAL_CONTROL_TYPES` gap & Code/Thread layout collision**:
   - `DIRECT_LOCAL_CONTROL_TYPES` (`src/lib/operator/planner/heuristic.ts:565-573`) omits `navigate_view`, `control_dock`, `control_thread_layout`, and `open_browser`. Because of `requiresConsultativeDelegation` (`src/lib/operator/index.ts:432-436`), even already-parsed `open_browser` commands are discarded in Voice/Thread mode and escalated to the LLM.
   - `parsePaneLayoutIntent()` (`src/lib/operator/planner/paneLayoutIntent.ts:41-74`) does not inspect `LiveStageSnapshot.workMode`, so Thread-mode utterances like *"iguala los paneles"* or *"enfoca el segundo panel"* are misrouted to Code-mode `manage_pane_layout` instead of `control_thread_layout`.
4. **Incomplete UI polarity & STT normalization**:
   - `clausePolarity.ts` (`ACTIONABLE_VERB_RE` / `CLAUSE_NEGATION_RE`) lacks UI verbs (`muestra`, `oculta`, `esconde`, `minimiza`, `despliega`, `splitea`, `navega`, `vuelve`, `quita`), and `heuristic.ts:621` hardcodes `"Entendido. No abriré ni cerraré ninguna terminal."` on full negation.
   - `voiceNormalizer.ts` lacks Spanish STT phonetic repairs for Director UI terms (`right dock`, `sidebar`, `split`/`splitea`, `diffs`, `settings`, `localhost`, `marketplace`).
5. **Realtime S2S asymmetry & double-execution hazard**:
   - Typed commands during a Realtime session (`src/components/ArgosStrip.tsx:1397`, `sendUserText`) bypass L0 completely and incur a full cloud round-trip.
   - Naively executing L0 locally on spoken `voice:realtime-user-speech` without deduplication risks double-toggling non-idempotent actions (`toggle_dock`, `close_split`) if the Realtime cloud model concurrently emits `voice:realtime-tool-call`.

### Action Fast-Path Eligibility Matrix

| Tier | Actions | Routing Strategy | Expected Latency |
| :--- | :--- | :--- | :--- |
| **Tier A — Zero-IPC Deterministic L0** | `navigate_view` (9 views + `close_overlay`), `control_dock` (`left-sidebar`, `right-dock`, `bottom-drawer`, 13 built-in panels), `control_thread_layout` (`equalize`, `close_split`, `split_picker`, positional open-pane focus/remove/`keep_only`, `materialize_voice`), `open_browser` (URL/localhost/port without `qaTask`), `browser.close`, `stop_speaking`, proposal confirm/cancel, `switch_workspace`, Code `manage_pane_layout` | Pre-context L0 bypass using synchronous `LiveStageSnapshot` + `voiceSessionStore` + warm cache; zero IPC, zero LLM tokens | `< 30 ms` (matcher `< 2 ms` + `ui-bus` `< 15 ms`) |
| **Tier B — Bounded Fast Lookup L0** | `control_thread_layout` (`open`, `split_open`, `remove_from_split` by spoken topic query), `navigate_view(view: 'agents', agentQuery)` | In-memory `stage.openThreads` / warm `activeThreads` / warm `autonomousAgents` first; at most 1 lightweight lookup (`resolveThreadTargetByQuery`), executing ONLY on exact match or score margin `>= 20`; otherwise fall through to LLM or 1 concrete disambiguation | `< 15 ms` (warm) / `< 80 ms` (single lookup) |
| **Tier C — Stay on LLM / Realtime (Never L0)** | All `peek_*`, `inspect_thread`, `search_threads`, `read_diff`, `read_finding`, `recall_conversations`, `launch_thread` (with complex prompt), `spawn_subagent`, `launch_agent`, `propose_task` / `refine_proposal`, `control_subagent`, `coordinate_swarm`, `manage_tasks`, `manage_routines`, `manage_memory`, `run_check`, `resolve_proactive_item`, `browser.launch_qa_live`, `inspect_capability` / `run_capability`, and all compound UI + question/delegation phrases | Existing L1/L2 cascaded planner (with `classifyIntentSuites`) or Realtime S2S Talker/Thinker | Unchanged |

---

## Specs

- **S1 — Pre-Context L0 Fast-Path Bypass & Lightweight Stage Context**:
  - Verbatim:
    > "Analizar las acciones que ejecuta Argos (como cambiar de vista, enfocar hilos o controlar el dock) y diseñar un ODD para optimizarlas mediante detección rápida de palabras clave o intenciones en las frases del usuario."
  - Behavior:
    1. In `runOperatorTurn()` (`src/lib/operator/index.ts`), evaluate deterministic L0 routing **before** calling `buildEnrichedTurnContext()` and `loadWorkspaceEpisodicMemory()`, using a synchronous `captureFastStageContext()` built strictly from in-memory `getLiveStageSnapshot()`, `voiceSessionStore.getSnapshot()`, `resolveAuthoritativeWorkspace()`, `getActiveAgentTerminals()`, and any already-warm `WorkspaceSnapshot` cache (zero IPC wait).
    2. Enforce `isArgosDirectorAuthorized(fastContext)` (`!isSpecialistBoundAgent(...)`) before evaluating any Director UI intent. Specialist bound agents MUST NEVER trigger Director UI fast-path actions.
    3. Expand `DIRECT_LOCAL_CONTROL_TYPES` (`src/lib/operator/planner/heuristic.ts`) to include `'navigate_view'`, `'control_dock'`, `'control_thread_layout'` (excluding `split_new` when carrying a task prompt), and `'open_browser'` (excluding `qaTask`), preventing `requiresConsultativeDelegation` from discarding L0 UI actions in Voice/Thread mode.
    4. When L0 resolves a Tier-A action, skip `buildEnrichedTurnContext()`, `loadWorkspaceEpisodicMemory()`, and `planTurnLLM()` completely and execute directly via `executePlan()`. When L0 returns `null`, is vetoed, or requires full workspace context, fall through seamlessly to the existing `buildEnrichedTurnContext()` -> L1/L2 pipeline.
    5. Preserve `shouldPromoteDirectorVoiceSession()` (`voiceSessionStore.ts`) so L0 quick UI turns remain ephemeral under `ARGOS_DIRECTOR_SESSION_KEY` and never create persistent Argos chat threads.
  - Checks:
    - `npx vitest run src/lib/operator/index.fastPath.test.ts src/lib/operator/operator.test.ts src/lib/operator/voice/voiceSessionStore.test.ts` (asserting `buildEnrichedTurnContext` and `planTurnLLM` have `0` calls on Tier-A L0 hits, and normal invocation on fallthroughs and specialist-agent contexts).

- **S2 — Deterministic Director UI Intent Engine (`src/lib/operator/planner/directorUiIntent.ts`)**:
  - Verbatim:
    > "Analizar las acciones que ejecuta Argos (como cambiar de vista, enfocar hilos o controlar el dock) y diseñar un ODD para optimizarlas mediante detección rápida de palabras clave o intenciones en las frases del usuario."
  - Behavior:
    1. **View Navigation (`navigate_view` & `close_overlay`)**: Match Spanish (neutral + Rioplatense/voseo) and English imperative commands targeting `threads`, `code`, `agents`, `diffs`, `tasks`, `routines`, `campaigns`, `settings`, `marketplace`, plus overlay-exit phrases (*"cierra ajustes"*, *"sal de configuración"*, *"vuelve atrás"*) mapped to `close_overlay` using `LiveStageSnapshot.workMode`. Support agent-focused navigation (`navigate_view(view: 'agents', agentQuery)`) when the named agent matches cached `autonomousAgents`.
    2. **Dock & Sidebar Controls (`control_dock`)**: Match `open`, `close`, `focus`, and `toggle_dock` across `left-sidebar` (*"barra lateral"*, *"sidebar"*, *"panel izquierdo"*), `right-dock` (*"dock"*, *"panel derecho"*, *"right dock"*), `bottom-drawer` (*"drawer inferior"*, *"panel inferior"*), and all 13 built-in panels (`agents`, `browser`, `files`, `diffs`, `terminal`, `tasks`, `prompts`, `voice-transcript`, `quotas`, `skills`, `odd-tracker`, `project-roadmap`, `show`). Preserve `directorControls.ts` pinned-panel collapse behavior.
    3. **Thread Focusing & Split Layout (`control_thread_layout`)**:
       - Stage-aware routing: when `stage.workMode === 'chat'` (or utterance explicitly references `hilo`/`thread`/`split`), route `equalize`, `close_split`, `split_picker`, and `materialize_voice` (*"pasa esta conversación a un hilo"*, *"muéstrame esta charla en un thread"*) to `control_thread_layout` instead of Code-mode `manage_pane_layout`. Preserve Code-mode `manage_pane_layout` unchanged when `stage.workMode === 'code'` or terminals/consoles are explicitly named.
       - Positional & open-pane targeting (Tier A, zero IPC via `stage.openThreads`): focus/remove/keep splits by ordinal (*"enfoca el segundo hilo"*, *"cierra el tercer split"*, *"enfoca el panel de la izquierda"*) or exact/unambiguous open-pane title fragment.
       - Topic-based thread open / focus / split-open (Tier B): resolve against `stage.openThreads` and warm `activeThreads` first, falling back to a single bounded `resolveThreadTargetByQuery(query)` call only when the utterance is a clean single-intent thread command. Execute ONLY on an exact match, single match, or score gap `>= 20`; otherwise defer cleanly to LLM / disambiguation without guessing.
    4. **Embedded Browser (`open_browser` & `browser.close`)**: Recognize `localhost:PORT`, bare ports (*"abre el puerto 5173 en el browser"*), and domains in embedded RightDock by default, honoring explicit external cues (*"en el navegador externo"* -> `external: true`), and route *"cierra el browser / navegador"* to `control_dock(close, panel: 'browser', region: 'right-dock')`.
    5. **Bounded 2-Clause UI Chains**: Allow up to 2 deterministic Tier-A UI clauses joined by `y` / `luego` / `después` (e.g. *"oculta la barra izquierda y abre diffs"*). If either clause is non-UI, ambiguous, or vetoed, reject L0 for the entire utterance so no second intent is ever silently dropped.
  - Checks:
    - `npx vitest run src/lib/operator/planner/directorUiIntent.test.ts src/lib/operator/planner/heuristic.test.ts src/lib/operator/executor/actions/directorActions.test.ts`

- **S3 — Anti-Hijack Precision Guards, Polarity & Spanish STT Normalization**:
  - Verbatim:
    > "optimizarlas mediante detección rápida de palabras clave o intenciones en las frases del usuario."
  - Behavior:
    1. **Hard Veto Filter (Zero-False-Positive Invariant)**: `parseDirectorUiIntent()` MUST return `{ match: null, rejectReason }` (deferring to L1 LLM) whenever:
       - `activePending` disambiguation or `activeDraftProposal` is present;
       - the utterance is interrogative/informational (*"¿qué hay en diffs?"*, *"¿cuáles agentes están corriendo?"*, *"dime qué..."*, *"explica..."*, *"revisa..."*, *"por qué..."*);
       - the utterance includes delegation, editing, analysis, or QA cues (*"testea"*, *"prueba"*, *"investiga"*, *"arregla"*, *"implementa"*, *"crea una tarea"*, *"lanza un subagente"*, *"delega"*, *"audita"*, *"para arreglar el dock"*);
       - single-clause length exceeds the safe UI ceiling (`> 16` words or `> 110` chars).
    2. **Clause Polarity (`src/lib/operator/planner/clausePolarity.ts`)**: Extend `ACTIONABLE_VERB_RE` and `CLAUSE_NEGATION_RE` with UI control verbs (`muestr\w*`, `mostr\w*`, `ocult\w*`, `escond\w*`, `minimiz\w*`, `despleg\w*`, `desplieg\w*`, `split\w*`, `naveg\w*`, `vuelv\w*`, `volv\w*`, `quit\w*`, `enfoc\w*`) so full UI negations (*"no cierres el dock"*) are blocked cleanly with a neutral reply (`"Entendido, no haré ningún cambio."`), and mixed polarity (*"no cierres el dock, oculta la barra izquierda"*) executes only the affirmative clause.
    3. **Spanish STT Normalization (`src/lib/operator/planner/voiceNormalizer.ts`)**: Add contextual repairs for common Spanish voice misrecognitions of UI targets (`right dock`, `sidebar`, `split`/`splitea`, `diffs`, `settings`, `localhost`, `marketplace`) while preserving raw transcript auditability and avoiding false replacements in non-UI contexts.
  - Checks:
    - `npx vitest run src/lib/operator/planner/voiceNormalizer.test.ts src/lib/operator/planner/intentDisambiguationPhase3.test.ts src/lib/operator/planner/directorUiIntent.test.ts`

- **S4 — Fast Feedback Ergonomics & Realtime S2S Coordination**:
  - Verbatim:
    > "Analizar las acciones que ejecuta Argos (como cambiar de vista, enfocar hilos o controlar el dock) y diseñar un ODD para optimizarlas mediante detección rápida de palabras clave o intenciones en las frases del usuario."
  - Behavior:
    1. **Non-Blocking Feedback on Cascaded L0 UI Hits (`src/lib/operator/voice/voiceSoundCues.ts`, `src/lib/operator/index.ts`)**:
       - Execute the UI action (`sendUiRequest`) immediately before any feedback.
       - Add a lightweight Web Audio action-ack cue (`playVoiceActionCue()`, `< 5 ms`, honoring `__KITE_TEST_SILENT_AUDIO__` and mute state).
       - Default L0 quick UI hits to crisp audio cue + silent UI reply in voice mode (skipping remote ElevenLabs TTS latency on routine view/dock switches while still speaking errors/clarifications aloud), with an opt-in config flag for brief spoken confirmations (`fastUiVoiceFeedback: 'cue' | 'brief_tts'`).
    2. **Realtime S2S Coordination (`src/components/ArgosStrip.tsx`, `src/lib/operator/voice/realtimeBridge.ts`)**:
       - **Typed commands during Realtime sessions**: Run the L0 Director UI router BEFORE `realtimeBridge.sendUserText(text)`. On a high-confidence Tier-A hit, execute locally (`< 20 ms`), record the ephemeral turn receipt, refresh Realtime instructions with the updated `LiveStageSnapshot`, and skip the cloud Realtime round-trip.
       - **Spoken commands during Realtime S2S** (*[Assumption — conservative default]*): Keep spoken Realtime S2S execution on the cloud Realtime channel by default to avoid double-toggling non-idempotent commands (`toggle_dock`, `close_split`). If speculative spoken pre-execution is later enabled, restrict it strictly to idempotent actions (`navigate_view`, explicit `visible: true|false` dock state) backed by a 2.5 s `(toolName, canonicalArgs)` deduplication map inside `RealtimeVoiceBridge.handleToolCallEvent()` returning `{ ok: true, alreadyApplied: true }` on duplicate cloud tool calls.
  - Checks:
    - `npx vitest run src/lib/operator/voice/voiceSoundCues.test.ts src/lib/operator/voice/realtimeBridge.test.ts src/components/ArgosStrip.test.tsx`

- **S5 — Telemetry, Latency SLOs & Golden Adversarial Benchmark**:
  - Verbatim:
    > "optimizarlas mediante detección rápida de palabras clave o intenciones en las frases del usuario."
  - Behavior:
    1. Extend `intent.route` trace events (`src/lib/operator/trace/types.ts`) and `runLedger.ts` voice classification with `fastIntentId`, `fastIntentTier` (`tier_a_zero_ipc` | `tier_b_cached_lookup`), `fastIntentBypassedContext` (`boolean`), and `fastIntentRejectReason`.
    2. Author a golden utterance + adversarial trap fixture (`src/lib/operator/fixtures/directorFastIntents.es.json`) with:
       - `>= 80` positive utterances (views, overlays, left-sidebar, right-dock, bottom-drawer, panels, thread focus/split/positional/materialize, browser localhost/ports/close, 2-clause UI chains, Rioplatense/voseo, English, and STT typos);
       - `>= 40` adversarial negative traps (questions, compound UI + question/QA/delegation sentences, negations, mixed polarity, long utterances, specialist bound agent contexts, Code-mode terminal commands).
    3. Enforce SLO assertions in Vitest: `0` false positives on the adversarial trap suite (`100%` precision), `< 2 ms` p99 matcher latency over the full corpus, and `100%` backward compatibility with existing `utterances.es.json` and `src/lib/operator/` suites.
  - Checks:
    - `npx vitest run src/lib/operator src/components/ArgosStrip.test.tsx`
    - `npx tsc --noEmit`
    - `npm run verify:ipc`
    - `npm run verify:design`
    - `node .kite/sanitizer/audit-references.mjs --check`

---

## Tasks

- [x] **T1** (`S3`, Risk: `item 3 (shared voiceNormalizer & clausePolarity helpers consumed by existing terminal heuristics)`, route: `inline`): Extend `voiceNormalizer.ts` with Director UI STT phonetic repairs and extend `clausePolarity.ts` with UI control verbs + neutral negation message in `heuristic.ts`, with RED->GREEN unit + differential tests proving zero regression on `utterances.es.json` and `heuristic.test.ts`.
- [x] **T2** (`S2`, `S3`, Risk: `item 2 (Argos-only Director authorization boundary), item 3 (stage-aware disambiguation with paneLayoutIntent.ts)`, route: `inline`): Implement `src/lib/operator/planner/directorUiIntent.ts` (views, `close_overlay`, `control_dock`, `control_thread_layout` open-pane/positional/Tier-B topic lookup, `open_browser` localhost/port/`browser.close`, bounded 2-clause UI chains, and hard anti-hijack veto filter) and make `paneLayoutIntent.ts` stage-mode aware (`code` vs `chat`), adding RED->GREEN unit tests.
- [x] **T3** (`S1`, `S5`, Risk: `item 3 (runOperatorTurn orchestration order & DIRECT_LOCAL_CONTROL_TYPES), item 4 (speculative context & abort ordering)`, route: `inline`): Refactor `runOperatorTurn()` (`src/lib/operator/index.ts`) to run synchronous pre-context L0 evaluation before `buildEnrichedTurnContext()` / `loadWorkspaceEpisodicMemory()`, update `DIRECT_LOCAL_CONTROL_TYPES` in `heuristic.ts`, add `fastIntent*` telemetry fields to `trace/types.ts` and `runLedger.ts`, and verify zero IPC/LLM calls on Tier-A hits.
- [x] **T4** (`S4`, Risk: `item 3 (ArgosStrip Realtime text turn path & voiceSoundCues), item 4 (Realtime session instruction sync)`, route: `inline`): Add `playVoiceActionCue()` in `voiceSoundCues.ts`, wire non-blocking fast-action feedback in `index.ts`, and intercept high-confidence L0 Director UI typed commands before `realtimeBridge.sendUserText()` in `ArgosStrip.tsx` (syncing updated `LiveStageSnapshot` via `updateInstructions`); add idempotent-only dedup map in `realtimeBridge.ts` (`recordLocalIdempotentAction`).
- [x] **T5** (`S5`, Risk: `none`, route: `inline`): Create `src/lib/operator/fixtures/directorFastIntents.es.json` (`88` positive + `47` adversarial trap cases) and `directorUiIntent.test.ts` + `index.fastPath.test.ts` enforcing `0` false positives, `< 2 ms` p99 matcher latency, and Argos-only boundary checks.
- [ ] **T6** (`S1`–`S5`, Risk: `item 3/6 (shared operator pipeline verification)`, route: `inline`): Static checks (`tsc`, `verify:ipc`, `verify:design`, `audit-references.mjs`) and all targeted operator/`ArgosStrip` Vitest suites passed (`123/123` + `56/56` + `43/43` + `22/22`); `verify:gate --tier micro` returned `FAILED` solely on an unrelated pre-existing `SettingsModal.test.tsx:486` (`findByText('GitHub')`) failure (reproduced in isolation: `19/20` passed), and Desktop CDP E2E has not been executed yet — left open until clean gate pass.

---

## Log

- **L1 (2026-12-15)**:
  > "Analizar las acciones que ejecuta Argos (como cambiar de vista, enfocar hilos o controlar el dock) y diseñar un ODD para optimizarlas mediante detección rápida de palabras clave o intenciones en las frases del usuario."
  - Audited `src/lib/operator/` (`index.ts`, `contract.ts`, `executor/index.ts`, `planner/heuristic.ts`, `planner/toolSuites.ts`, `planner/paneLayoutIntent.ts`, `planner/workspaceThreadIntent.ts`, `planner/voiceNormalizer.ts`, `planner/clausePolarity.ts`, `planner/disambiguation.ts`, `context/stageSnapshot.ts`, `context/workspaceSnapshot.ts`, `capabilities/registry.ts` + all 7 packs, `executor/actions/directorControls.ts`, `executor/actions/workspaceOps.ts`, `executor/actions/openBrowser.ts`, `voice/realtimeBridge.ts`, `voice/voiceSessionStore.ts`, `voice/voiceSoundCues.ts`, `src/components/ArgosStrip.tsx`) and related ODDs (`argos-hands-free-app-director.md`, `argos-voice-fluency-cross-project-and-sidebar-chats.md`, `seth-voice-latency-optimization.md`).
  - Authored spec-only ODD `odd/tasks/argos-fast-ui-intent-routing.md` (`S1`–`S5`, `T1`–`T6`). No source code modified pending Builder review and confirmation on open UX assumption (`S4` fast UI audio feedback mode).
  - Note: Engram recovery mirror (`odd/argos-fast-ui-intent-routing/tasks`) is pending because the Engram MCP server resolved `C:\Users\PC\AppData\Local\Kite Code` instead of `C:\Users\PC\Desktop\Proyectos\kite`.
- **L2 (2026-12-15 — Explicit Implementation Authorization)**:
  > "Avancemos con la implementación completa del ODD de optimización de acciones rápidas de Argos."
  - Proceeding with `T1`–`T6` using the recommended `S4` defaults (`fastUiVoiceFeedback: 'cue'` with opt-in `'brief_tts'` config support; typed Realtime L0 bypass + conservative spoken Realtime default with idempotent dedup helper).
- **L3 (2026-12-15 — Implementation of `T1`–`T5` & Verification Log for `T6`)**:
  - **Implemented (`T1`–`T5`)**:
    - `T1`: Extended `src/lib/operator/planner/voiceNormalizer.ts` with Director UI Spanish STT phonetic repairs (`right dock`, `sidebar`, `split`/`splitea`, `diffs`, `settings`, `localhost`, `marketplace`), extended `src/lib/operator/planner/clausePolarity.ts` with UI control verbs/negations (including Spanish `z->c`/`g->gu` subjunctives) and neutral negation reply in `heuristic.ts`, plus `voiceNormalizer.test.ts` and `clausePolarity.test.ts`.
    - `T2`: Implemented `src/lib/operator/planner/directorUiIntent.ts` (views across all 9 surfaces, `close_overlay`, `left-sidebar`/`right-dock`/`bottom-drawer` + 13 built-in dock panels with strict cue guards so Code terminals are never hijacked, stage-aware `control_thread_layout` equalize/split/positional/warm-Tier-A/cold-Tier-B/`materialize_voice`, embedded browser localhost/port/domain/`browser.close`, bounded 2-clause UI chains, and hard anti-hijack veto filter with Spanish Unicode boundaries), added stage-mode guard in `paneLayoutIntent.ts`, expanded `DIRECT_LOCAL_CONTROL_TYPES` & integrated into `heuristic.ts`, and added `directorAuthorized: false` guard in legacy terminal-only `src/lib/operator/appOperatorController.ts:951` (blast-radius catch).
    - `T3`: Added synchronous zero-IPC `getCachedWorkspaceSnapshot()` (`workspaceSnapshot.ts`) + `captureFastStageContext()` (`index.ts`), moved deterministic L0 routing ahead of `buildEnrichedTurnContext()` and `loadWorkspaceEpisodicMemory()` in `runOperatorTurn()`, and added `fastIntentId` / `fastIntentTier` / `fastIntentBypassedContext` / `fastIntentRejectReason` telemetry to `trace/types.ts` and `runLedger.ts`.
    - `T4`: Added `playVoiceActionCue()` (`voiceSoundCues.ts`), `fastUiVoiceFeedback: 'cue' | 'brief_tts'` (`config/types.ts`, `config/storage.ts`, default `'cue'`), cue-only non-blocking voice feedback on successful L0 Director UI hits (`index.ts`, `ArgosStrip.tsx` teleprompter/re-arm path; errors and clarifications always spoken aloud), typed Tier-A L0 interception before `realtimeBridge.sendUserText()` in `ArgosStrip.tsx` (with async `updateInstructions` stage sync), and `recordLocalIdempotentAction()` 2.5 s idempotent-only deduplication in `realtimeBridge.ts` (strictly rejecting non-idempotent toggles).
    - `T5`: Authored `src/lib/operator/fixtures/directorFastIntents.es.json` (`88` positive golden utterances + `47` adversarial false-positive traps) and SLO tests in `directorUiIntent.test.ts` (`0` false positives, `< 2 ms` p99 matcher latency) + `index.fastPath.test.ts`.
  - **Observed Verification Evidence (`T6`)**:
    - `npx tsc --noEmit`: **PASS** (`exit 0`, 0 errors).
    - `npm run verify:ipc`: **PASS** (`Registered: 669 | Rust #[tauri::command]: 670 | 0 new broken IPC`, `exit 0`).
    - `node scripts/quality/verify-design.mjs --files <15 source files>` & `<7 test files>`: **PASS** (`0` errors, `0` warnings).
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`[AUDIT CLEAN] Scanned 787 file(s). Zero reference leaks detected.`, `exit 0`).
    - Targeted post-edit Vitest (`voiceNormalizer`, `clausePolarity`, `directorUiIntent`, `heuristic`, `intentDisambiguationPhase3`, `index.fastPath`, `voiceSoundCues`, `realtimeBridge`, `directorActions`, `ArgosStrip`): **10 passed (10), 123 passed (123)** (`exit 0`).
    - Additional post-edit regression Vitest (`operator.test.ts` `56/56`, `executor.test.ts` + `ui-bus.test.ts` `43/43`, `registry.test.ts` + `voiceSessionStore.test.ts` + `toolSuites.test.ts` `22/22`): **100% PASS** (`exit 0`).
    - `node scripts/quality/verify-gate.mjs --tier micro --files <15 source files>`: `ipc` `passed`, `design` `passed`, `agent-contracts` `not-applicable`, `sanitizer` `passed`, `tsc` `passed`, `vitest` `failed` (`1` failure in unrelated pre-existing `src/components/views/settings/SettingsModal.test.tsx:486` `findByText('GitHub')` on `initialTab="plugins"`, confirmed failing identically in isolation at `19/20` passed); `VERDICT: FAILED` (`test-results/quality-gate/2026-12-15T13-18-02-943Z/report.json`). `T6` kept `[ ]` honestly per ODD gate discipline.
