# Proactive Autonomous Agents Loop & ODD Taste Learning

Objective: Close the end-to-end proactive loop for Kite Code's autonomous agents so agents learn user preferences and rejections directly from `odd/tasks/*.md` history, surface new `Look-Around` proposals and `Needs You` decisions via deduplicated desktop/mobile notifications and sidebar roster badges, and greet the user with actionable inline briefing cards inside `AgentChatShell`.
Branch: `feat/agents-platform-v4`.
Delivery strategy: Bounded single Canary slice (Rust backend + React sidebar/agent-chat UI + targeted Cargo/Vitest + Tier 3 verification).
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- agent_campaigns::tests agent_suggestions::tests agent_items::tests notifications::tests routines::tests`, `npx tsc --noEmit`, `npx vitest run src/components/sidebar/AgentRoster.test.tsx src/components/views/agents/AgentChatShell.test.tsx src/components/views/agents/AgentsView.test.tsx src/components/views/NotificationsView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Connected ODDs:
- `odd/tasks/routines-precheck-waits-and-look-around-suggestions.md` (`S1–S3`): `look_around` sweeps, `agent_suggestions.rs`, and `dismissedTitles` suppression.
- `odd/tasks/agent-work-items-needs-you-and-roster-signals.md` (`S1–S3`): `agent_items.rs`, `Needs You` quick-reply decisions, and left-rail roster signals.
- `odd/tasks/autonomous-evolution-campaigns.md` (`S1–S10`): ODD corpus mining, blind pre-build debate, and proactive HITL notifications.
Constraints: Never touch protected zones (`src/components/TitleBar.tsx` mode switcher). Adhere strictly to `AGENTS.md` §1–§2 (4-tier radii, 3-tier control heights, zero hardcoded hex colors, zero raw `<select>`). Always invoke notification persistence outside `suggestions_lock()` and `items_lock()`. 100% clean-room product terminology.

---

## Specs

### S1 — ODD Taste & Feedback Mining for Proactive Agents and Campaigns (`src-tauri/src/agent_campaigns/debate.rs`, `src-tauri/src/agent_suggestions.rs`, `src-tauri/src/routines.rs`)
- **Verbatim (sanitized)**:
  > "La idea es que sea proactivo, que pueda realizar acciones. Que pueda darme. Opciones de funcionalidades nuevas a agregar o desarrollo a hacer. Que también sea proactivo pero ta, eh, con respecto a las cosas que estuvimos trabajando, por ejemplo, si es que hicimos un ODD o varios ODDs, y hubieron cosas que no me gustaron. Que yo las diga en esos ODDs, que bueno, que analice eso. Que me proponga. cosas proactivamente, por ejemplo, terminar esos ODDs, o realizar cambios o mejoras siguiendo mi línea, y así, básicamente que aprenda sobre todos los ODDs que hicimos."
- **Behavior**:
  1. Add a deterministic, bounded ODD taste & feedback extractor (`extract_odd_taste_profile(workspace_dir, filters)` in `src-tauri/src/agent_campaigns/debate.rs`, reusable across modules) that scans `odd/tasks/*.md` for:
     - **Open ODD tasks** (`- [ ] ...` with filename and concise title),
     - **Disliked / rejected user taste signals** extracted from verbatim `>` quotes and `## Log` entries containing explicit rejection/removal markers (Spanish & English, e.g. `no me gustó`, `no me convence`, `descartada`, `quitar`, `borrar`, `feo`, `evitar`, `don't like`, `remove`, `avoid`),
     - **Preferred / aligned product direction signals** extracted from verbatim `>` quotes expressing preferred choices (e.g. `me gustó más`, `nos quedaremos`, `quiero que`, `perfecto`, `siguiendo mi línea`, `prefer`).
  2. Extend `OddCorpusSummary` with `#[serde(default)] pub user_dislike_signals: Vec<String>` and `#[serde(default)] pub user_preference_signals: Vec<String>`, injecting both sections into `build_scout_prompt` and `build_judge_a_prompt` so Evolution Architect learns user taste and avoids re-proposing rejected patterns.
  3. Extend `agent_suggestions.rs` with `build_look_around_instruction_suffix_with_workspace_at(root, agent_id, workspace_dir)` and wire `routines.rs` (`compile_routine_prompt`) to resolve `record.get("workspaceId")` via `resolve_routine_cwd(...)` (falling back safely to `None` when null/unmapped) when running `look_around` routines. The suffix includes open ODD tasks, learned user dislikes/preferences, and `dismissedTitles` so proactive `Look-Around` agents propose finishing open ODDs, aligned improvements, and new feature options grounded in the builder's taste.
- **Checks**: Rust unit tests in `agent_campaigns::tests`, `agent_suggestions::tests`, and `routines::tests` proving ODD dislike/preference/open-task extraction, bounded line limits, and injection into both Scout/Judge prompts and `look_around` routine prompts.

### S2 — Deduplicated Proactive Notifications & Mobile Event Push (`src-tauri/src/notifications.rs`, `src-tauri/src/agent_suggestions.rs`, `src-tauri/src/agent_items.rs`, `src-tauri/src/routines.rs`)
- **Behavior**:
  1. Add `upsert_agent_proactive_notification(dedup_key, agent_id, agent_name, event_kind, title, body_text, waiting_for_input)` in `src-tauri/src/notifications.rs`, mirroring `upsert_campaign_lifecycle_notification` with:
     - `target: { "source": "agentChat", "id": agent_id }` and `profileId: agent_id` so clicking the notification in `NotificationsView.tsx` jumps directly to that agent,
     - Deduplication by `agent_proactive_{event_kind}_{agent_id}` so multiple extracted suggestions in one `look_around` sweep coalesce into a single updated notification (preventing toast spam), preserving unread/waiting agent proactive notifications from eviction,
     - Optional OS notification strictly respecting `osNotificationsEnabled`.
  2. Trigger notifications **strictly outside** `suggestions_lock()` and `items_lock()` AND **only in production non-`_at` wrappers** (never inside `*_at(root: &Path, ...)` temp-root test helpers, preventing user `notifications.json` pollution or test lock races):
     - In `agent_suggestions.rs`: when `extract_suggestions_from_output` adds `added > 0` suggestions or `create_agent_suggestion` creates a pending suggestion, emit `agent.suggestion_created` on `remote::publish_remote_event` and upsert a deduplicated `agentSuggestion` notification (`waiting_for_input = false`).
     - In `agent_items.rs`: when `create_agent_work_item` creates a `"needs_you"` item or `update_agent_work_item` transitions an item into `"needs_you"`, emit `agent.needs_you` on `remote::publish_remote_event` and upsert a deduplicated `needsInput` notification (`waiting_for_input = true`).
     - In `routines.rs`: observe the returned count from `extract_suggestions_from_output` cleanly rather than discarding it silently.
- **Checks**: Rust unit tests verifying grouped deduplication for multi-suggestion sweeps, `needs_you` transition notification upsert, non-`needs_you` updates not firing false alerts, and lock-free emission order.

### S3 — Sidebar Roster Signals & Inline Proactive Briefing Strip (`src/components/Sidebar.tsx`, `src/components/sidebar/`, `src/components/views/AgentsView.tsx`, `src/components/views/agents/AgentChatShell.tsx`, `src/components/views/agents/AgentProactiveBriefing.tsx`)
- **Behavior**:
  1. **Wire `pendingSuggestionsCount` through the sidebar rail**:
     - Forward `row.pendingSuggestionsCount` in `src/components/Sidebar.tsx` (`list_agent_rail_activity` mapping), add `pendingSuggestionsCount?: number` to `AgentRailActivity` in `src/components/sidebar/types.ts`, and preserve it inside `mergeAgentRailActivity` (`src/components/sidebar/agentRailHelpers.ts`) and `AgentRoster.tsx`.
     - Display a compact token-styled proposal indicator when `pendingSuggestionsCount > 0` (when neither `running` nor `usageLimited` nor `needsYou` supersedes the right badge) and include `"N proposals"` in `formatHoverSummary`.
     - Include `pendingSuggestionsCount > 0` in the `Inspector` button attention dot and `aria-label` in `src/components/views/AgentsView.tsx`.
  2. **Inline Proactive Briefing Strip (`AgentProactiveBriefing.tsx` mounted in `AgentChatShell.tsx`)**:
     - When the selected agent has pending `Needs You` work items or pending `Look-Around` suggestions, render a compact, collapsible proactive briefing card inside `AgentChatShell.tsx` (expanded by default in draft/empty state or when the Inspector is collapsed/unavailable `<1120px`, and collapsed to a sleek 1-line interactive bar when the Inspector is already open on wide viewports to avoid duplication).
     - Show at most 2 highest-priority items (`Needs You` first, then newest `Suggestions`):
       - `Needs You` card: question + quick-reply option pills (1-click calls `answerAgentWorkItem` with `expectedVersion` and resumes the linked thread) + custom reply link/open in panel.
       - `Suggestion` card: title + concise `why` + 1-click **Start in chat** (accepts suggestion via `acceptAgentSuggestion` and sends `ask` into chat) and **Dismiss** (`dismissAgentSuggestion`).
     - Auto-refreshes live on `kite:agent-items-changed`, `kite:agent-suggestions-changed`, and `kite:agent-turn-settled` without losing user scroll or draft input.
- **Checks**: Vitest suites (`AgentRoster.test.tsx`, `AgentChatShell.test.tsx`, `AgentsView.test.tsx`, `NotificationsView.test.tsx`), `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, and Tier 3 CDP visual verification at `1366×840` and `960×680`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared ODD corpus summary & look_around prompt builder)`, route: `delegated (hydrogen)`): Implemented `OddTasteProfile` + `extract_odd_taste_profile` in `src-tauri/src/agent_campaigns/debate.rs`, wired `user_dislike_signals`/`user_preference_signals` into `OddCorpusSummary` (`build_scout_prompt`, `build_judge_a_prompt`) and `agent_suggestions.rs` (`build_look_around_instruction_suffix_with_workspace_at`) + `routines.rs` (`compile_routine_prompt` via `resolve_routine_cwd`), verified in Cargo (`60/60` passed).
- [x] **T2** (`S2`, Risk: `item 4 (notification lock ordering & deduplication)`, route: `delegated (hydrogen)`): Added `upsert_agent_proactive_notification` in `src-tauri/src/notifications.rs` (with eviction protection), wired strictly outside locks and only in production non-`_at` wrappers of `agent_suggestions.rs` and `agent_items.rs` alongside `remote::publish_remote_event`, verified in Cargo (`60/60` passed).
- [x] **T3** (`S3`, Risk: `none`, route: `delegated (hydrogen)`): Forwarded `pendingSuggestionsCount` through `src/components/Sidebar.tsx`, `sidebar/types.ts`, `agentRailHelpers.ts`, `AgentRoster.tsx`, and `AgentsView.tsx`; built `AgentProactiveBriefing.tsx` + token CSS in `agent-hub.css` and mounted in `AgentChatShell.tsx`, verified in Vitest (`7 files / 53 tests passed`) and `verify:design` (`0` errors, `0` warnings).
- [x] **T4** (`S1–S3`, Risk: `none`, route: `inline + independent verifier`): Verified with `cargo check --bins`, Cargo (`60/60` passed), `npx tsc --noEmit` (`0`), Vitest (`7 files / 53 tests passed`), `npm run verify:ipc` (`PASS`), `npm run verify:design` (`PASS`, `0` errors), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`), `vite build` (`PASS`), Desktop CDP E2E `AGENTS-ROUTINES-01` (`PASS`, `test-results/e2e/2026-12-07T03-23-44-841Z/AGENTS-ROUTINES-01`), Independent Post-Build Code Verifier (`APPROVE`), and Independent Visual Verifier (`APPROVE` across all 12 PNGs at `1366×840` & `960×680`).

---

## Log

- **L1 (2026-12-06 — User Authorization & ODD Taste Learning Requirement)**:
  > "Lo uno sí me parece y lo dos tam. Bien, y lo tres también. La idea es que sea proactivo, que pueda realizar acciones. Que pueda darme. Opciones de funcionalidades nuevas a agregar o desarrollo a hacer. Que también sea proactivo pero ta, eh, con respecto a las cosas que estuvimos trabajando, por ejemplo, si es que hicimos un ODD o varios ODDs, y hubieron cosas que no me gustaron. Que yo las diga en esos ODDs, que bueno, que analice eso. Que me proponga. cosas proactivamente, por ejemplo, terminar esos ODDs, o realizar cambios o mejoras siguiendo mi línea, y así, básicamente que aprenda sobre todos los ODDs que hicimos. Esa sería como la línea. Me refiero a ti y a los agentes proactivos."
  - Authored clean-room ODD `odd/tasks/proactive-agents-dots-loop-and-odd-taste.md` (`S1–S3`, `T1–T4`) before modifying source code.
- **L2 (2026-12-06 — Blind Debate, T1–T3 Implementation & Independent Code Verification)**:
  - Passed 2-judge blind pre-build debate (Judge A `APPROVE 9/10`, Judge B guards folded: forward `pendingSuggestionsCount` in `Sidebar.tsx`, keep notifications/remote pushes outside locks & outside `*_at` test helpers, resolve workspace cwd via `resolve_routine_cwd`).
  - Implemented `T1–T3` via parallel disjoint workers; verified `cargo check --bins`, Cargo `60 passed / 0 failed`, `tsc` `0`, Vitest `7 files / 53 tests passed`, `verify:ipc` `PASS`, `verify:design` `PASS`, `audit-references.mjs --check` `[AUDIT CLEAN]`, `vite build` `PASS`, Desktop CDP E2E `AGENTS-ROUTINES-01` `PASS`, Independent Code Verifier `APPROVE`, and Independent Visual Verifier `APPROVE` (12/12 PNGs at `1366×840` & `960×680`).
