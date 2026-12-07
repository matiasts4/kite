# Argos Voice Assistant — Hands-Free Proactive Agent & Campaign Control

Objective: Extend Argos Voice Mode (`Cascaded` and `Realtime S2S`) with live awareness of proactive `Look-Around` agent suggestions and `Evolution Campaigns` proposals (`awaiting_approval` / `ready_for_review`), safe hands-free resolution (`answer_needs_you`, `decide_suggestion`, `approve_campaign_proposal`) with strict anti-accidental-approval guards, and non-intrusive spoken announcements during active calls.
Branch: `feat/agents-platform-v4`.
Delivery strategy: Bounded single Canary slice inside `src/lib/operator/` (zero Rust changes, zero protected-zone edits, full Vitest + `verify:ipc` + `verify:design` + sanitizer verification).
Test runner: `npx tsc --noEmit`, `npx vitest run src/lib/operator/context/liveWorkRadar.test.ts src/lib/operator/executor/actions/workStatusAndSearch.test.ts src/lib/operator/executor/actions/resolveProactive.test.ts src/lib/operator/workStatusWatcher.test.ts src/lib/operator/voice/realtimeBridge.test.ts src/lib/operator/argosInstructions.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Connected ODDs:
- `odd/tasks/argos-live-awareness-and-voice-coupling.md` (`S1–S6`): `liveWorkRadar.ts`, `peek_work_status`, `workStatusWatcher.ts`, and `realtimeBridge.ts`.
- `odd/tasks/proactive-agents-dots-loop-and-odd-taste.md` (`S1–S3`): proactive suggestions, `Needs You` decisions, and ODD taste learning.
- `odd/tasks/autonomous-evolution-campaigns.md` (`S8–S10`): `propose_first` approval queue and review digest.
Constraints: Never expose `accept_campaign_slice` (`git merge`) or destructive actions to voice commands. Keep all Realtime tool schemas flat JSON (zero union-type arrays) for Gemini Live compatibility and bound tool output payloads (`<= 1,800` chars). Preserve `<= 600 ms` latency budget in `liveWorkRadar.ts`.

---

## Specs

### S1 — Proactive Suggestions & Campaigns Awareness in `liveWorkRadar.ts` and `peek_work_status`
- **Verbatim**:
  > "Lo uno sí me parece y lo dos tam. Bien, y lo tres también. La idea es que sea proactivo, que pueda realizar acciones."
- **Behavior**:
  1. Extend `LiveWorkRadarSnapshot` in `src/lib/operator/context/liveWorkRadar.ts` with optional `suggestions: ProactiveSuggestionEntry[]` and `campaignProposals: CampaignProposalEntry[]` (representing `awaiting_approval` and `ready_for_review` campaign slices).
  2. Fetch proactive summaries strictly within the existing `<= 600 ms` timeout budget without N+1 IPC overhead on idle agents:
     - Invoke `list_agent_rail_activity` (1 IPC call via `invokeCommand('list_agent_rail_activity', { supportedSchemaVersion: 1 })`) and fetch `listAgentSuggestions(agentId, 'pending')` **only** for profiles reporting `pendingSuggestionsCount > 0` (capped to top 6 profiles in parallel).
     - Call `getCampaignReviewDigest()` (1 IPC call, gracefully optional when absent) to collect `awaitingApprovalSlices` and `readyForReviewSlices`.
  3. Update `formatLiveWorkBriefingEs` and `peek_work_status` (`src/lib/operator/executor/actions/peekWorkspace.ts`) to include concise, human-spoken Spanish counts and titles of pending `Look-Around` suggestions and campaign proposals (zero raw UUIDs or markdown).
- **Checks**: Unit tests in `liveWorkRadar.test.ts` and `workStatusAndSearch.test.ts` verifying zero `listAgentSuggestions` calls when `pendingSuggestionsCount === 0`, bounded summary inclusion when pending items exist, and graceful fallback on missing/timed-out IPC.

### S2 — Safe Hands-Free `resolve_proactive_item` Action (Cascaded + Realtime S2S Parity)
- **Behavior**:
  1. Add `ResolveProactiveItemActionSchema` (`type: 'resolve_proactive_item'`) in `src/lib/operator/contract.ts` with flat JSON fields (Gemini Live compatible — no union array types):
     - `operation`: `'answer_needs_you' | 'accept_suggestion' | 'dismiss_suggestion' | 'approve_campaign_proposal'`
     - `targetQuery`: string (item/suggestion/proposal title or agent name)
     - `agentQuery?: string`
     - `answer?: string`
     - `optionId?: string`
     - `confirmed?: boolean`
  2. Implement `src/lib/operator/executor/actions/resolveProactive.ts` and wire into `executor/index.ts`, `planner/toolSuites.ts`, `planner/prompt.ts`, and `voice/realtimeBridge.ts` (`REALTIME_TOOL_NAMES`):
     - **Zero-merge guard**: `accept_campaign_slice` / `git merge` is NEVER exposed or executed via voice.
     - **Ambiguity & anti-false-positive guard**: match candidates via accent/case-insensitive token matching. If `0` matches or `>1` ambiguous matches exist, execute NO mutation and return a concise Spanish disambiguation reply listing the top 2–3 matching titles.
     - **Two-step confirmation guard for quota-spending actions**: `approve_campaign_proposal` requires either `confirmed: true` with an unambiguous title match OR returns an explicit confirmation prompt (`needsConfirmation: true`) without spending build quota.
     - **Optimistic concurrency**: `answer_needs_you` always fetches the current work item and forwards `expectedVersion: item.version` to `answerAgentWorkItem`, surfacing version conflicts cleanly in Spanish.
     - **`accept_suggestion` / `dismiss_suggestion`**: calls `acceptAgentSuggestion` / `dismissAgentSuggestion` and, on accept, returns the accepted prompt/title clearly so the user knows the task can start in chat.
- **Checks**: Unit tests in `resolveProactive.test.ts`, `realtimeBridge.test.ts`, `toolSuites.test.ts`, and `argosInstructions.test.ts` verifying disambiguation on multiple matches, `expectedVersion` forwarding, `approve_campaign_proposal` confirmation guard, flat Gemini Live schema validation, and non-exposure of merge actions.

### S3 — Non-Intrusive Proactive Announcements During Active Voice Calls (`workStatusWatcher.ts`)
- **Behavior**:
  1. Extend `ExternalWorkStatusWatcher` (`src/lib/operator/workStatusWatcher.ts`) to detect newly arriving `awaiting_approval` campaign proposals and new pending `Look-Around` suggestions (seeded cleanly on startup so historical items never spam on call start).
  2. Route any new arrival through the existing `VoiceTurnArbitrator` / `speak` callback ONLY when `progressUpdatesEnabled !== false` and a voice session is active, folding simultaneous arrivals into one concise Spanish notice (e.g., *"Evolution Architect dejó una propuesta lista para aprobar: ..."*) and projecting an `isProactiveReport: true` turn into the bound voice thread.
  3. Record a regression case in `src/lib/operator/fixtures/failures.json` covering hands-free proactive safety (ambiguous approval blocked).
- **Checks**: Unit tests in `workStatusWatcher.test.ts` confirming historical items are seeded silently, newly arriving `awaiting_approval` proposals and `Look-Around` suggestions announce once, and disposal cleans up cleanly.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared LiveWorkRadarSnapshot shape & peek_work_status)`, route: `delegated (hydrogen)`): Extended `src/lib/operator/context/liveWorkRadar.ts` (`ProactiveSuggestionEntry`, `CampaignProposalEntry`, `invokeCommand('list_agent_rail_activity', { supportedSchemaVersion: 1 })` gating zero-N+1 `listAgentSuggestions` + `getCampaignReviewDigest` within `<=600ms`) and `src/lib/operator/executor/actions/peekWorkspace.ts` (`formatLiveWorkBriefingEs` & `executePeekWorkStatusAction`).
- [x] **T2** (`S2`, Risk: `item 2, item 3 (voice-triggered mutations, optimistic concurrency & Realtime tool schema parity)`, route: `delegated (hydrogen)`): Added `resolve_proactive_item` across `contract.ts` (`ActionSchema`, flat Gemini Live-safe `OPERATOR_NATIVE_TOOLS`, `ActionReceipt.errorCode`), `executor/actions/resolveProactive.ts`, `executor/index.ts`, `planner/toolSuites.ts`, `planner/prompt.ts`, and `voice/realtimeBridge.ts` (`REALTIME_TOOL_NAMES`), enforcing unambiguous match, `confirmed: true` guard on `approve_campaign_proposal`, `expectedVersion` on `answer_needs_you`, and zero exposure of `accept_campaign_slice`.
- [x] **T3** (`S3`, Risk: `item 4 (voice watcher polling/event concurrency & dedup seeding)`, route: `delegated (hydrogen)`): Extended `src/lib/operator/workStatusWatcher.ts` to seed `seenSuggestionIds`/`seenCampaignProposalIds` silently, retain them across transient IPC errors, announce new `awaiting_approval` campaign proposals and pending suggestions via `VoiceTurnArbitrator`, and recorded `ambiguous-voice-campaign-approval-blocked` in `src/lib/operator/fixtures/failures.json`.
- [x] **T4** (`S1–S3`, Risk: `none`, route: `inline + independent verifier`): Verified with `npx tsc --noEmit` (0 errors), Vitest operator shard (`8 files / 85 tests passed`), `npm run verify:ipc` (`PASS`), `npm run verify:design` (`PASS`, 0 errors), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`), and Independent Post-Build Verifier (`APPROVE`).

---

## Log

- **L1 (2026-12-06 — User Authorization)**:
  > "Lo uno sí me parece y lo dos tam. Bien, y lo tres también. La idea es que sea proactivo, que pueda realizar acciones."
  - Authored clean-room ODD `odd/tasks/argos-proactive-voice-control.md` (`S1–S3`, `T1–T4`) before modifying source code.
- **L2 (2026-12-06 — Blind Debate, Implementation & Verification Closeout)**:
  - Passed 2-judge blind pre-build debate (Judge A `APPROVE 9/10`, Judge B guards folded: `invokeCommand('list_agent_rail_activity', ...)` zero-N+1 gating, flat Gemini Live schema in `OPERATOR_NATIVE_TOOLS`, and transient-error-safe watcher seeding).
  - Implemented `T1–T3`, resolved `ActionReceipt.errorCode` typing, passed `tsc` (`0`), Vitest (`8 files / 85 tests`), `verify:ipc` (`PASS`), `verify:design` (`PASS`), `audit-references.mjs --check` (`[AUDIT CLEAN]`), and Independent Post-Build Verifier (`APPROVE`). Ready to propose consolidated manual QA task (`qa-task-handoff`).
