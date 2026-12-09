# Argos Assistant & Voice Mode Architecture

**Argos** is Kite Code's unified conversational operator assistant and live Voice Mode engine (`odd/tasks/argos-voice-mode-roadmap.md`).

---

## 1. Option A — Unified Session Across Two Adaptive Surfaces

Argos and Voice Mode share a single session store (`src/lib/operator/voice/voiceSessionStore.ts`) and turn execution coordinator (`src/lib/operator/index.ts`):

- **Thread & Agent Mode (`SingleThreadPane.tsx`, `AgentChatShell.tsx`, `VoiceModeFooterBar.tsx`)**:
  - Docks the live session directly into the conversation stage and composer footer.
  - Projects spoken user prompts, live stage commentary, `ActionReceipt` / `consultChats` rows, post-call session summary cards, and live `SubagentActivityCard` items inline in chronological order.
- **Code Mode (`ArgosStrip.tsx`, `ArgosOrb.tsx`)**:
  - Morphs the active session into the floating studio-grade WebGL2 orb and micro-dock without dropping microphone capture or losing thread history.
- **Global Companion Bar (`ArgosCompanionBar.tsx`, `companionTransfer.ts`)**:
  - Toggled via `Alt+Space`, coordinating single-host microphone ownership across windows (`VoiceHostSingletonClaim`) and live call transfers (`Thread <-> Orb <-> Companion`) with 1-click visual context snapshots (`captureVisualContextSnapshot`).

---

## 2. Consultative Multi-Turn Loop (`Peek -> Propose -> Hands-Free Refine -> Delegate`)

1. **Fast Read-Only Peeks (`<= 450 ms`, `src/lib/operator/executor/actions/peekWorkspace.ts`)**:
   - `peek_changes`, `peek_runs`, `peek_agents`, `peek_files` (backed by `kite-ctx`), and `recall_conversations`.
2. **Multi-Turn Task Proposals (`DraftTaskProposal` & `ConsultativeDraftCard.tsx`)**:
   - Non-trivial delegations create or refine a `DraftTaskProposal` (`propose_task` -> `refine_proposal` -> `confirm_proposal` / `cancel_proposal`), rendered live above the composer and confirmed hands-free by voice (`"dale"`, `"confirmar"`, `"lánzalo"`) or click.
3. **Line-State Arbitration & Hands-Free Reply Window (`turnArbitrator.ts`)**:
   - Enforces a `180 ms` post-TTS anti-echo guard (`post_tts_guard`) followed by an automatic `12 s` hands-free reply window (`awaiting_reply`) with a soft Web Audio chime, while folding concurrent subagent returns (`foldedUpdates`) and supporting `stay_silent`.

---

## 3. `kite-ctx` Native Bridge (`src-tauri/crates/kite-ctx/` & `src-tauri/src/ctx_bridge.rs`)

- **`CrusherConfig::voice()` (`pack_voice_context`)**: Compresses dynamic workspace, terminal, and subagent context below `250 tokens` per turn.
- **`KvAligner::plan_voice_window`**: Separates the 100% static `messages[0]` prefix of Argos from batch-frozen conversation history for high KV cache hit ratios.
- **`SharedContextStore` & `CcrStore`**: Shares subagent briefs (`brief:<role>`) and findings (`finding:<childThreadId>`, `<<ccr:HASH>>`) with zero prompt bloat.

---

## 4. Deep Thread Diagnosis & Dual-Layer Explorer Handoffs

Closed in `odd/tasks/argos-deep-thread-diagnosis-and-explorer-handoff.md`, Argos diagnoses active or historical threads and consumes explorer outputs without loading raw transcripts into JS or bloating voice prompts:

| Capability | Implementation | Contract & Budget |
| :--- | :--- | :--- |
| **Bounded `inspect_thread`** | `inspect_chat_thread_compact` (`src-tauri/src/chat_commands/threads_cmd.rs`) + `peekWorkspace.ts` | Accepts `threadId` or `query` (resolved via `searchWorkspaceThreads`), `allWorkspaces`, `maxTurns` (`1..12`, default `4`), `includeTools`, and `includeSubagents`. Returns status, provider/model/workspace, `pendingApproval`/`pendingUserInput`/`needsYou`, recent turns, active/failed tools, and bounded `subagentRuns`, storing the full digest in `ccrStoreLocal` + `sharePut('finding:<threadId>')` with `<<ccr:HASH>>` for `read_finding`. |
| **Batched `peek_files`** | `ctx_outline_slices` (`src-tauri/src/ctx_bridge.rs`) + `executePeekFilesAction` | Supports batched `paths`/`ranges` (preserving single-`path` backwards compatibility) via workspace-jailed `kite-ctx` `outline`/`slices` primitives with graceful fallback. |
| **Voice-Safe ReAct Envelope** | `src/lib/operator/context/reactEnvelope.ts` | Dedicated `inspect_thread` formatter strictly bounded to `<= 450` tokens (`REACT_OBSERVATION_MAX_TOKENS`), preserving status, failure cause, approval target, and `<<ccr:HASH>>` while formatting human-readable titles and basenames so Argos never speaks raw UUIDs or deep filesystem paths. |
| **Dual-Layer Explorer & Thread Returns** | `subagentReturnWatcher.ts`, `delegatedThreadWatcher.ts`, `workingContext.ts` | On subagent or delegated thread settlement, persists both (a) full output in `ccrStoreLocal` + `sharePut('finding:<threadId>')` with `<<ccr:HASH>>`, and (b) a `WorkingContext` record carrying spoken `findingsSummary` + `actionableDigest` (`<= 450` chars) + `ccrHash`. Both `trackedSubagents` and delegated thread maps persist across reloads in `localStorage` and support global / Companion-bar scopes when `boundThreadId` is absent. |
| **Realtime & Cascaded Parity** | `src/lib/operator/voice/realtimeBridge.ts`, `launchThread.ts` | Exposes `'inspect_thread'` in `REALTIME_TOOL_NAMES`, extends `TALKER_THINKER_TOOLS` (`call_thinker_agent`) with `mode: 'explore' \| 'execute' \| 'odd'` and `tier: 'worker' \| 'orchestrator'`, and guarantees `launch_thread` publishes a project-scoped `handoffKey` via `sharePut` whenever a workspace is bound. |
