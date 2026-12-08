# Proactive Autonomous Agents v2 — Continuous Learning, Safe Background Routines & Sensitive-Module Approval Dots

Objective: Evolve Kite Code's proactive autonomous agent platform (`odd/tasks/proactive-agents-dots-loop-and-odd-taste.md`) with (1) continuous ODD and user-prompt learning backed by structured provenance and clear per-agent visibility UI, (2) safe automatic background routines with worktree isolation, skill binding, and deterministic hygiene/commit guardrails (commit security, skill-backed reference cleanup, and daily safe commits), and (3) a mandatory, non-bypassable approval-dot workflow (`Needs You` + Roster Dots + Mobile/Argos awareness) before any autonomous change touches sensitive modules such as Swarm, Chat, or core runtime boundaries.
Branch: `feat/agents-platform-v4`.
Delivery strategy: `ask-on-risk` (forecast: ~2,200–2,800 authored changed lines across 4 cohesive work-unit waves — Wave 1: Learning Backend + UI [`T1–T2`], Wave 2: Sensitive Guard & Approval-Dot Bridge [`T3–T4`], Wave 3: Safe Background Routines & Presets [`T5–T6`], Wave 4: Remote/Argos Parity & Tier 3 Verification [`T7`]).
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- agent_mind sensitive_guard routines agent_items agent_suggestions notifications agent_campaigns::tests`, `npx tsc --noEmit`, `npx vitest run src/components/views/agents src/components/views/routines src/components/sidebar/AgentRoster.test.tsx src/lib/operator/executor/actions/resolveProactive.test.ts src/lib/operator/workStatusWatcher.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:gate`, `node .kite/sanitizer/audit-references.mjs --check`.
Connected ODDs:
- `odd/tasks/proactive-agents-dots-loop-and-odd-taste.md` (`S1–S3`): v1 ODD taste extractor, deduplicated proactive notifications, roster proposal badges, and `AgentProactiveBriefing.tsx`.
- `odd/tasks/agent-home-soul-and-turn-memory-sync.md` (`S1–S3`): `SOUL.md`, `MEMORY.md`, `memory/<topic>.md`, SHA-256 turn delta sync, and `forget_agent_memory_fact`.
- `odd/tasks/routines-precheck-waits-and-look-around-suggestions.md` (`S1–S3`): zero-token precheck command gates, `oneShot`, `deadlineUnixMs`, and `look_around` sweeps.
- `odd/tasks/agent-work-items-needs-you-and-roster-signals.md` (`S1–S3`): `agent_items.rs`, `Needs You` optimistic concurrency (`expectedVersion`), and left-rail signals.
- `odd/tasks/autonomous-evolution-campaigns.md` (`S4, S5, S9`): isolated git worktree lifecycle (`chat/subagents/worktree.rs`) and deterministic diff/clean-room guardrails (`agent_campaigns/runner.rs`).
- `odd/tasks/argos-proactive-voice-control.md` (`S1–S3`): Argos live work radar, `resolve_proactive_item`, and voice announcements.
Constraints: Does not change protected zones (`src/components/TitleBar.tsx` mode switcher). Adhere strictly to `AGENTS.md` §1–§2 (4-tier radii, 3-tier control heights, zero hardcoded hex colors, zero raw `<select>`), §4.5 (all subprocesses via `crate::hidden_exec::hidden_command` / `windowsHide: true`), and lock-free notification emission (never lock `notifications()` inside `threads()`, `items_lock()`, or `suggestions_lock()`). 100% clean-room product terminology.

---

## Specs

### S1 — Continuous ODD & Prompt Learning Pipeline with Structured Provenance (`src-tauri/src/agent_mind/learning.rs`, `src-tauri/src/agent_mind/memory.rs`, `src-tauri/src/agent_campaigns/debate.rs`, `src-tauri/src/chat/runtime/settle.rs`, `src-tauri/src/routines.rs`)
- **Verbatim**:
  > "Partiendo de la base actual de agentes proactivos (extracción de gustos desde ODDs, rutinas de solo lectura y tarjetas/dots de atención), diseñar en un ODD la evolución completa del sistema para incluir: 1) aprendizaje continuo desde ODDs y prompts del usuario con visibilidad clara de qué aprendió cada agente"
- **Behavior**:
  1. **Structured Per-Agent Learning Store (`<agents_root>/<agent_id>/learned.json`)**:
     - Introduce a bounded, backwards-compatible learning ledger (`MAX_LEARNED_ENTRIES_PER_AGENT = 200`, atomic persistence, lock-guarded) storing `AgentLearningRecord` entries with full provenance:
       - `id`, `agentId`, `text`, `summary`
       - `category`: `"preference" | "dislike" | "convention" | "constraint" | "decision" | "open_odd"`
       - `sourceKind`: `"odd" | "prompt" | "manual" | "agent"`
       - `sourceRef`: repository-relative ODD path (e.g. `odd/tasks/<slug>.md`), thread locator (`thread:<id>`), or `"manual"`
       - `workspaceId`: `Option<String>`
       - `status`: `"active" | "pending_review" | "dismissed"`
       - `confidence`: `"explicit" | "inferred"`
       - `learnedAtUnixMs`, `lastSeenAtUnixMs`, `seenCount`, `pinned`
     - Deduplicate entries by normalized content key and `jaccard_similarity >= 0.80` (updating `seenCount` and `lastSeenAtUnixMs` on repeat observations instead of creating duplicates).
     - Enforce extended secret redaction (`contains_sensitive_token`: API keys, bearer/JWT tokens, private keys, `password=`, `token=`, `.env` secrets) before persisting any entry.
     - Preserve previously `dismissed` (forgotten) keys so subsequent ODD syncs or repeated prompts never resurrect explicitly rejected learnings.
  2. **Incremental ODD Learning Sync (`sync_odd_learnings_for_agent_at`)**:
     - Reuse and extend `extract_odd_taste_profile` (`src-tauri/src/agent_campaigns/debate.rs`) with per-file mtime/SHA-256 fingerprint caching (`<agents_root>/<agent_id>/odd_sync_state.json`) so unchanged `odd/tasks/*.md` documents skip parsing in O(1).
     - Trigger incremental sync automatically on agent turn compilation (bounded fast check), routine execution (`standard`, `look_around`, `watch_pr`, `safe_background`), git commit events touching `odd/tasks/*.md`, and on-demand from the UI.
     - Persist extracted preferences, dislikes, and open ODD tasks into `learned.json` with `sourceKind: "odd"` and exact `sourceRef` (`odd/tasks/<slug>.md`).
  3. **Bilingual Continuous Prompt Learning (`agent_mind/memory.rs` + `chat/runtime/settle.rs`)**:
     - Expand `extract_reflection_candidate` into `extract_reflection_candidates` supporting both **Spanish and English** natural preference, rejection, convention, constraint, and decision markers (e.g. `prefiero`, `me gustó`, `quiero que`, `siguiendo mi línea`, `siempre `, `no me gustó`, `no me convence`, `evitá`, `evitar`, `nunca `, `our convention`, `constraint:`, `we decided`, `avoid`, `prefer`, `never `), skipping internal dispatch/system wakeups (`internalDispatch == true`).
     - Respect per-agent `reflection_mode`:
       - `"auto"`: persists directly as `status: "active"`, updates `MEMORY.md` / `memory.txt` + `AGENTS.md`, and emits `"kite:agent-learning-updated"`.
       - `"ask"` (default): persists as `status: "pending_review"` in `learned.json` (durable across restarts, never lost if the chat card scrolls away) AND still surfaces `AgentReflectionCard` on the active turn.
       - `"off"`: disables automatic prompt extraction.
     - **Assumption (D2 — Workspace prompts outside agent chats)**: When a clear preference/constraint is stated in a normal workspace thread (`profileId == None`), capture it into a shared workspace `pending_review` queue (never silently mutating shared `user.txt` without confirmation) so agents bound to that workspace can inherit it once confirmed.
  4. **Universal Prompt Compilation Injection**:
     - Inject a bounded, prioritized `## Learned Preferences & Guardrails` summary (pinned + top active `dislike`, `constraint`, `preference`, `convention` entries within `memory_budget`) inside `compile_snapshot_instructions_with_context_at` (`agent_mind/memory.rs`) and across **all** routine modes (`standard`, `watch_pr`, `look_around`, `safe_background` in `routines.rs`), closing the v1 gap where only `look_around` and Evolution Campaigns received ODD taste.
  5. **IPC & MCP Surface**:
     - Expose Tauri IPC commands (`src-tauri/src/main.rs` + `src/lib/ipc/agentLearning.ts`): `list_agent_learnings`, `sync_agent_odd_learnings`, `review_agent_learning` (`approve | dismiss | pin | unpin | forget | promote_to_shared`), and `get_agent_learning_summary`.
     - Add read-only `list_learned` action to MCP `kite_memory` (`src-tauri/src/dispatch/mcp.rs`).
- **Checks**: Rust unit tests in `agent_mind::tests`, `agent_campaigns::tests`, and `routines::tests` covering ODD fingerprint incremental sync, bilingual ES/EN prompt extraction, secret redaction, forgotten-entry resurrection suppression, `reflection_mode` (`auto`/`ask`/`off`), universal injection into `compile_snapshot_instructions_with_context_at` and `standard`/`safe_background` routines, and `npm run verify:ipc`.

### S2 — Clear Per-Agent Learning Visibility UI (`src/components/views/agents/AgentLearningPanel.tsx`, `AgentMemoryTab.tsx`, `AgentControlPanel.tsx`, `src/components/views/chat/AgentReflectionCard.tsx`)
- **Behavior**:
  1. **Dedicated `Learned` Sub-Tab in `AgentMemoryTab.tsx` (implemented as modular `AgentLearningPanel.tsx`)**:
     - Add a `Learned` view alongside `Core Memory`, `SOUL.md`, `Topics`, and `Shared User` in `AgentMemoryTab.tsx` (keeping `AgentsView.tsx` tab count unchanged).
     - Display every learned item with clear, scannable provenance:
       - Source badge: `From ODD · <slug>.md` vs `From Prompt` (with jump-to-thread action when `linkedThreadId` exists) vs `Manual`
       - Category badge: `Preference`, `Dislike`, `Convention`, `Constraint`, `Decision`, `Open ODD`
       - Status & recurrence metadata (`Active` / `Pending review`, relative time, `Seen N×`)
     - Provide compact filter chips (`All`, `Pending Review`, `From ODDs`, `From Prompts`, `Preferences`, `Dislikes`, `Conventions`), search input (`32px`), and header **`Sync ODDs`** action button (`32px`).
     - Provide 1-click item controls (`28px` compact row buttons): **Confirm** (for `pending_review`), **Pin / Unpin**, **Promote to Shared (`user.txt`)**, and **Forget** (permanently suppresses re-extraction and removes matching lines from `MEMORY.md`).
  2. **At-a-Glance "What This Agent Learned" Card in `AgentControlPanel.tsx` (`Overview` Tab)**:
     - Show live breakdown counts (`N from ODDs · M from prompts · K pending review`), the top 3 pinned/most-recent active learnings with compact source tags, and a 1-click **"Inspect learnings"** action opening `Memory -> Learned`.
     - Auto-refresh live on `"kite:agent-learning-updated"` and `"kite:agent-turn-settled"`.
  3. **Provenance-Preserving `AgentReflectionCard.tsx`**:
     - Route Save/Dismiss through `reviewAgentLearning` so prompt learnings keep `sourceKind: "prompt"` and `sourceRef: "thread:<id>"` rather than writing untagged lines into `MEMORY.md`.
- **Checks**: Vitest suites (`AgentLearningPanel.test.tsx`, `AgentMemoryTab.test.tsx`, `AgentControlPanel.test.tsx`), `npx tsc --noEmit`, `npm run verify:design` (`0` errors, `0` hardcoded hex, `0` arbitrary radii/heights), and Tier 3 CDP visual verification at `1366×840` and `960×680`.

### S3 — Safe Automatic Background Routines Engine, Worktree Isolation & Built-In Presets (`src-tauri/src/routines.rs`, `src-tauri/src/routines_safety.rs`, `src-tauri/src/chat/subagents/worktree.rs`, `src-tauri/src/agent_campaigns/runner.rs`)
- **Verbatim**:
  > "2) rutinas seguras automáticas en segundo plano (seguridad de commits, limpieza de referencias con skills y commits diarios)"
- **Behavior**:
  1. **Backwards-Compatible Routine Schema Extensions (`src-tauri/src/routines.rs`)**:
     - Extend `routineMode` (`validate_routine_mode`) with `"safe_background"` alongside `"standard" | "look_around" | "watch_pr"`.
     - Add optional fields (defaulting safely on legacy records):
       - `backgroundPreset: Option<String>` (`"commit_safety" | "reference_cleanup" | "daily_commits" | "custom"`)
       - `isolationMode: Option<String>` (`"none" | "worktree"`; defaults to `"worktree"` for write-capable `safe_background` routines and `"none"` for read-only audits)
       - `linkedSkillRefs: Vec<String>` (resolved via `agent_mind::skills` and compiled into the routine prompt with eligibility checks)
       - `commitPolicy: Option<String>` (`"none" | "local_only_guarded"`)
       - `sensitiveApprovalPolicy: Option<String>` (`"inherit_strict" | "always_ask"`; never relaxes built-in sensitive module rules)
     - Extend `RoutineRunRecord` with optional `worktreeBranch: Option<String>`, `worktreePath: Option<String>`, `commitSha: Option<String>`, `approvalItemId: Option<String>`, and status `"waiting_approval"`.
  2. **Shared Isolation & Deterministic Hygiene Guardrails (`src-tauri/src/routines_safety.rs`)**:
     - Generalize `chat/subagents/worktree.rs` helpers (`provision_routine_worktree` under `.kite/worktrees/routine-<slug>-<run_short>/` on branch `auto/routine-<slug>-<timestamp>`, `remove_routine_worktree`, `merge_isolated_branch_into_current`) and reuse `agent_campaigns/runner.rs` diff helpers (`collect_worktree_diff_files`, `check_diff_guardrails`).
     - Enforce **deterministic Rust guardrails** (never prompt-only; all subprocesses via `crate::hidden_exec::hidden_command`):
       - **Hard No-Push Invariant**: background routines NEVER run `git push` or destructive resets (`git reset --hard`, `git clean -fd`).
       - **Secret & Forbidden-Path Scanner**: blocks staging/committing `.kite/`, `.codegraph/`, `.env*`, credential/token patterns (`sk-`, `ghp_`, `AKIA`, private keys), or attribution trailers (`Co-Authored-By`, `Generated by`).
       - **Reference Hygiene Check**: when the workspace provides a clean-room reference audit script (`.kite/sanitizer/audit-references.mjs`), run `--check` deterministically and require `[AUDIT CLEAN]` before any local commit or merge.
       - **Explicit-Path Staging Only**: guarded local commits stage an explicit verified file list (`git add -- <files...>`) — never `git add -A` or `git add .` — using Conventional Commits.
       - **Sensitive Module Escalation (`S5`)**: if ANY modified path matches a sensitive module (`Swarm`, `Chat`, `TitleBar.tsx`, core runtime/security), block auto-commit/auto-merge, quarantine changes, and escalate to a mandatory `Needs You` approval dot.
  3. **Three Curated Safe Background Routine Presets**:
     - **`commit_safety` (Commit Security Audit)**:
       - Default trigger: `event: on_git_commit` (`debounceSecs: 30`) or interval; `isolationMode: "none"`, `permissionMode: "readOnly"`, `commitPolicy: "none"`.
       - Zero-token precheck: checks whether `HEAD` or working tree changed since last audited SHA; skips at `0` tokens if unchanged.
       - Audits recent commit(s) + staged/unstaged diff for secrets, forbidden internal paths, attribution trailers, protected-zone edits, and static gate regressions (`verify:ipc`, `verify:design`). Resolves quietly (`HEARTBEAT_OK`) when clean; creates a `Needs You` dot with remediation choices when findings occur.
     - **`reference_cleanup` (Skill-Backed Reference Cleanup)**:
       - Default trigger: `clock` (daily) or `event: on_git_commit`; `routineMode: "safe_background"`, `isolationMode: "worktree"`, `linkedSkillRefs: ["workspace:pre-push-cleanroom-gate"]`, `commitPolicy: "local_only_guarded"`.
       - Zero-token precheck: runs the workspace reference audit check when present — skips at `0` tokens whenever `[AUDIT CLEAN]`.
       - When violations exist: executes cleanup inside an isolated git worktree guided by bound skills, re-verifies `[AUDIT CLEAN]` + static gates; if all edits are non-sensitive docs/copy, produces a verified branch/patch (or guarded local merge per policy); if ANY edit touches a sensitive module (`Swarm`, `Chat`, etc.), parks cleanly in `waiting_approval` via a `Needs You` approval dot (`S5`).
     - **`daily_commits` (Daily Safe Commits)**:
       - Default trigger: `clock` (weekdays `18:30`, configurable); `routineMode: "safe_background"`, `linkedSkillRefs: ["workspace:work-unit-commits", "workspace:pre-push-cleanroom-gate"]`, `commitPolicy: "local_only_guarded"`.
       - Zero-token precheck: checks `git status --porcelain` is non-empty; skips at `0` tokens on a clean working tree.
       - **Assumption (D1 — Daily Commit Execution Target)**: By default, `daily_commits` groups only **non-sensitive**, cohesive dirty files (strictly excluding `.kite/`, `.codegraph/`, secrets, and sensitive modules) into local Conventional Commits ONLY after passing secret scan, reference audit (`[AUDIT CLEAN]`), and proportionate static checks (`verify:ipc` / `verify:design` / targeted tests), emitting a daily commit summary notification. Whenever dirty files touch sensitive modules (`Swarm`, `Chat`, protected zones), mix multiple unrelated scopes, or fail any deterministic gate, it commits **nothing** automatically and opens a `Needs You` approval dot (`gateKind: "commit_approval"`) with exact file list + proposed commit subject(s) for 1-click user confirmation. *(Alternative if user prefers stricter isolation: stage daily commits exclusively on an isolated `auto/daily-<date>` worktree branch and always require 1-click dot merge.)*
- **Checks**: Rust unit tests in `routines::tests` and `routines_safety::tests` proving backwards-compatible routine loading, zero-token precheck skip behavior for all 3 presets, isolated worktree creation against a dirty repo without mutating the live tree, secret/forbidden-file/no-push/no-attribution deterministic rejection, clean-room audit enforcement, and sensitive-path quarantine to `waiting_approval`.

### S4 — Safe Background Presets & Routine Guardrails UI (`src/components/views/routines/RoutineEditorDrawer.tsx`, `RoutineCard.tsx`, `RoutineRunHistoryDrawer.tsx`, `RoutinesView.tsx`, `types.ts`)
- **Behavior**:
  1. **1-Click Safe Background Presets Gallery**:
     - Add a concise preset selector inside `RoutineEditorDrawer.tsx` (and quick-create action in `RoutinesView.tsx`) to instantiate *Commit Security Audit*, *Reference Cleanup (Skills)*, and *Daily Safe Commits* with pre-filled cadence, zero-token precheck, bound skills, isolation mode, and commit policy.
  2. **Safe Background Configuration Section (`RoutineEditorDrawer.tsx`)**:
     - Support `"safe_background"` in the Mode selector alongside `Standard`, `Look Around`, and `Watch PR`.
     - Render token-compliant controls (strict `AGENTS.md` §1–§2 compliance; `<SelectMenu>`, zero raw `<select>`, zero hardcoded hex):
       - Isolation Mode (`Isolated Worktree` vs `Read-Only Audit`),
       - Linked Skills chip picker (loaded from agent/workspace discovered skills),
       - Commit Policy (`Audit only` vs `Guarded local commits · never push`),
       - Read-only Sensitive Modules Guard summary (`Swarm · Chat · Protected Zones -> Mandatory Dot Approval`).
  3. **Run Status & Approval Deep-Link (`RoutineCard.tsx`, `RoutineRunHistoryDrawer.tsx`)**:
     - Show compact `Safe BG`, `Worktree`, bound skill count, and `Waiting Approval` badges on `RoutineCard.tsx` and run history rows, with a 1-click **"Open Approval Dot"** action jumping directly to the owning agent's `Needs You` approval card.
- **Checks**: `RoutinesView.test.tsx` verifying preset creation, `safe_background` draft serialization, skill linking, `waiting_approval` badge/CTA rendering, `npx tsc --noEmit`, `npm run verify:design`, and Tier 3 CDP visual verification (`1366×840`, `960×680`).

### S5 — Sensitive Module Policy Engine & Mandatory Non-Bypassable Approval-Dot Bridge (`src-tauri/src/sensitive_guard.rs`, `src-tauri/src/chat/runtime/pipeline.rs`, `src-tauri/src/chat/turn_pipeline/coalescer.rs`, `src-tauri/src/agent_items.rs`, `src-tauri/src/routines.rs`, `src-tauri/src/chat/runtime/settle.rs`, `src-tauri/src/agents.rs`)
- **Verbatim**:
  > "3) flujo obligatorio de aprobación vía dots para cambios sensibles en módulos clave como Swarm o chat."
- **Behavior**:
  1. **Deterministic Sensitive Module Classifier (`src-tauri/src/sensitive_guard.rs`)**:
     - **Assumption (D3 — Built-In Sensitive Module Registry)**: Define non-removable core sensitive module rules (extensible with custom glob/path rules per agent in `AgentAutonomyConfig.sensitive_path_rules`):
       - **Swarm**: `src-tauri/src/chat/swarm/**`, `src/components/views/subagents/Swarm*`, `src/components/views/subagents/swarm-*`, `src/components/views/chat/SwarmActivityCard.tsx`, `src/lib/ipc/nativeSwarm.ts`
       - **Chat**: `src-tauri/src/chat/**`, `src/components/views/chat/**`
       - **Protected Shell**: `src/components/TitleBar.tsx`
       - **Core Runtime & Security**: `src-tauri/src/main.rs`, `src-tauri/src/persist.rs`, `src-tauri/src/acp/**`, `src-tauri/src/agents.rs`, `src-tauri/src/routines.rs`, `src-tauri/src/sensitive_guard.rs`, `src-tauri/src/remote/auth.rs`
       - **Dangerous Commands**: `git push`, `git reset --hard`, `git clean -f`, `git rebase`, `git checkout --`, `rm -rf`, mutations touching `.env*` or `.kite/`
     - Canonicalize all extracted paths (`\` -> `/`, lexical resolution of `..` relative to repo root/`cwd`) across tool `path`, `command`, and `parameters` fields (`Path`, `TargetFile`, `file_path`, `command`, `CommandLine`, `files`) so path traversal cannot evade classification.
     - Exempt purely read-only inspection operations (`read_file`, `kite_outline`, `kite_read_slices`, `kite_batch_search`, `git status`, `git diff`, `git log`) from false-positive approval prompts.
  2. **Layer A — Live Pre-Write / Pre-Command Approval Veto (`pipeline.rs`)**:
     - In `project_approval_with_meta` (`src-tauri/src/chat/runtime/pipeline.rs`), evaluate `classify_sensitive_action(...)` **BEFORE** `session_auto || should_auto_approve(effective.effective.as_str(), tool_name)`.
     - Whenever a mutating tool call matches a sensitive module or dangerous command on an autonomous agent/routine run (or any thread with sensitive guard active):
       - **Veto auto-approval** regardless of `acceptEdits`, `auto`, `fullAccess`, or `session_auto`.
       - Enrich `thread["pendingApproval"]` with `sensitiveGate: { matchedModules, matchedPaths, reason }`.
       - Automatically upsert a structured `Needs You` work item in `agent_items.rs` (strictly outside `threads()` and `items_lock()`!) with additive optional fields:
         - `gateKind`: `"live_tool_approval" | "worktree_merge_approval" | "commit_approval"`
         - `approvalRequestId: Option<String>`
         - `linkedRoutineId: Option<String>`
         - `sensitiveModules: Vec<String>` (e.g. `["Swarm"]`, `["Chat"]`)
         - `targetPaths: Vec<String>`
         - `diffStat: Option<String>`
         - `worktreeBranch: Option<String>`, `worktreePath: Option<String>`
         - Options: `allow_once` (`"Approve once"`), `deny` (`"Deny & continue"`), `deny_and_stop` (`"Deny & stop"`).
       - Emit deduplicated `upsert_agent_proactive_notification` (`waiting_for_input = true`) and `remote::publish_remote_event("agent.sensitive_approval_required", ...)`.
  3. **Layer B — Post-Run Worktree & Commit Diff Gate (Defense-in-Depth)**:
     - Even if an agent executes shell edits inside an isolated worktree without per-file ACP approval callbacks, inspect `git diff --name-only <base_sha>..HEAD` before any merge/commit; any match against `sensitive_guard` quarantines the worktree branch and emits a `Needs You` dot (`gateKind: "worktree_merge_approval"` or `"commit_approval"`) with options `approve_and_apply` and `discard`.
  4. **Atomic Approval Resolution & Stale-Dot Cleanup (`agent_items.rs`, `routines.rs`, `settle.rs`)**:
     - Extend `answer_agent_work_item` (retaining `expectedVersion` optimistic concurrency):
       - `live_tool_approval`: resolves the paused provider call via `chat::respond_approval(thread_id, approval_request_id, decision)` (`AllowOnce` / `Deny` / `DenyAndStop`), clears `pendingApproval` and waiting notifications, and lets the routine settlement waiter continue transparently (instead of marking the routine failed!).
       - `worktree_merge_approval`: on `approve_and_apply`, re-validates clean-room/git state and merges via `merge_isolated_branch_into_current` before worktree removal; on `discard`, safely removes the worktree and temporary branch.
       - `commit_approval`: on `approve_and_apply`, runs explicit-path local commit (never push) and records commit SHA; on `discard`, leaves working tree untouched.
     - On turn cancel/crash/settle (`chat/runtime/settle.rs`), automatically transition orphaned `live_tool_approval` items for that `(thread_id, approval_request_id)` to `"canceled"` so stale dots never get stuck in the sidebar.
- **Checks**: Rust unit tests in `sensitive_guard::tests`, `chat::turn_pipeline_tests`, `agent_items::tests`, and `routines::tests` verifying: (1) Swarm/Chat/TitleBar edits veto auto-approval even under `fullAccess` + `session_auto`, (2) `..` path traversal normalization catches `../chat/swarm/state.rs`, (3) read-only Swarm inspection does NOT trigger false gates, (4) answering a `live_tool_approval` dot calls `respond_approval` and unblocks the paused routine, (5) answering `worktree_merge_approval` merges vs discards cleanly, (6) cancelling a thread clears orphaned approval dots, and (7) blast-radius differential check proving existing non-sensitive `acceptEdits`/`fullAccess` and standard `Needs You` quick-reply flows remain unchanged.

### S6 — Approval Dots UX, Sensitive-Module Settings & Mobile/Argos Parity (`src/components/sidebar/AgentRoster.tsx`, `src/components/Sidebar.tsx`, `src/components/sidebar/agentRailHelpers.ts`, `src/components/views/agents/AgentProactiveBriefing.tsx`, `AgentItemsPanel.tsx`, `sections/AgentToolPolicySection.tsx`, `src-tauri/src/remote/`, `src/lib/operator/`)
- **Behavior**:
  1. **Elevated Sensitive-Approval Dots in Left Rail (`AgentRoster.tsx`, `Sidebar.tsx`, `agentRailHelpers.ts`, `AgentsView.tsx`)**:
     - Extend `AgentItemsRailSummary` and `AgentRailActivity` with `sensitiveApprovalCount?: number` and `sensitiveModules?: string[]`.
     - In `AgentRoster.tsx`, prioritize sensitive approval dots above passive proposals and alongside `Needs you`, displaying a distinct token-styled attention dot + concise badge (`Approval` / `Approval (N)`) and hover tooltip naming the protected module(s) (e.g., `"1 sensitive approval · Swarm"`).
     - Ensure `Inspector` button dot in `AgentsView.tsx` illuminates immediately when `sensitiveApprovalCount > 0`.
  2. **Actionable Approval-Dot Cards (`AgentProactiveBriefing.tsx` & `AgentItemsPanel.tsx`)**:
     - Pin `sensitive_approval` / `worktree_merge_approval` / `commit_approval` items at the top of `AgentProactiveBriefing.tsx` (auto-expanded when any sensitive approval is pending) and `AgentItemsPanel.tsx` (`Needs You` tab).
     - Display: sensitive module pill(s) (`Sensitive: Swarm`, `Sensitive: Chat`), exact target file path(s) / command or `diffStat` preview, **"Inspect diff / thread"** link, and explicit 1-click buttons (`Approve once` / `Approve & Apply`, `Deny`, `Deny & Stop`) backed by `expectedVersion`.
  3. **Sensitive Modules Policy Section (`AgentToolPolicySection.tsx`)**:
     - Add a clean **"Sensitive Modules (Mandatory Approval Dots)"** subsection inside `AgentToolPolicySection.tsx` listing locked built-in modules (`Swarm`, `Chat`, `Protected Shell`, `Core Runtime & Security`) and allowing the user to add/remove custom sensitive path globs per agent.
  4. **Mobile HITL & Argos Voice Guardrail Parity (`src-tauri/src/remote/`, `src/lib/operator/`)**:
     - Include `gateKind`, `sensitiveModules`, `targetPaths`, and `diffStat` in remote HITL work-item responses and `agent.sensitive_approval_required` push events so Kite Mobile can inspect and approve/deny dots cleanly.
     - In Argos Voice (`src/lib/operator/workStatusWatcher.ts` & `src/lib/operator/executor/actions/resolveProactive.ts`): announce incoming sensitive approval dots verbally by module name (*"El agente X pidió aprobación para modificar Swarm..."*), block voice execution of `worktree_merge_approval` and `commit_approval` (preserving the zero-voice-merge/commit invariant — requiring desktop/mobile dot tap), and require explicit `confirmed: true` with exact match for any voice `live_tool_approval` response.
- **Checks**: Vitest suites (`AgentRoster.test.tsx`, `AgentChatShell.test.tsx`, `AgentItemsPanel.test.tsx`, `AgentSettingsTab.test.tsx`, `AgentsView.test.tsx`, `resolveProactive.test.ts`, `workStatusWatcher.test.ts`), Rust `remote::tests`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, and Tier 3 live Desktop CDP E2E + Independent Visual Verifier (`1366×840` & `960×680`).

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1, item 3 (new learned.json ledger + shared instruction compiler & IPC/MCP contracts)`, route: `delegated (Wave 1)`): Implemented `src-tauri/src/agent_mind/learning.rs` (`AgentLearningRecord` ledger, ODD mtime/SHA-256 incremental sync reusing `extract_odd_taste_profile`, bilingual ES/EN prompt learning extraction, extended secret redaction, forgotten-key suppression, workspace pending queue), wired into `agent_mind/memory.rs`, `chat/runtime/settle.rs`, `routines.rs`, `main.rs`, and `dispatch/mcp.rs` (`list_learned`); verified via `cargo check --bins`, `agent_mind::tests` (`26/26`), `routines::tests` (`20/20`), `extract_odd_taste_profile` (`1/1`), `mcp::tests` (`1/1`), and `npm run verify:ipc` (`PASS`).
- [x] **T2** (`S2`, Risk: `none`, route: `delegated (Wave 1)`): Created `src/lib/ipc/agentLearning.ts` and `src/components/views/agents/AgentLearningPanel.tsx`, mounted `Learned` sub-tab in `AgentMemoryTab.tsx`, added **What This Agent Learned** card in `AgentControlPanel.tsx`, upgraded `AgentReflectionCard.tsx` to preserve provenance, bridged `kite:agent-learning-updated` in `useAppGlobalEvents.ts`, and verified Vitest (`26/26` agents + `44/44` chat/events), `npx tsc --noEmit` (`0`), `npm run verify:ipc` (`PASS`), and `npm run verify:design` (`0` errors).
- [x] **T3** (`S5`, Risk: `item 2, item 3, item 4 (mandatory security intercept in pipeline.rs, lock ordering across threads/items/notifications, routine waiting_approval lifecycle)`, route: `delegated (Wave 2)`): Implemented `src-tauri/src/sensitive_guard.rs` (Swarm/Chat/Protected Shell/Core Runtime/dangerous-command classifier with lexical normalization & worktree handling + `classify_sensitive_paths`), extended `agents.rs` (`sensitivePathRules` + rail forwarding), `agent_items.rs` (additive gate fields, `upsert_sensitive_approval_work_item`, `cancel_orphaned_approval_items`, atomic `live_tool_approval`/`worktree_merge_approval`/`commit_approval` resolution), `chat/runtime/pipeline.rs` (Layer A veto before `should_auto_approve`), and `settle.rs` orphan cleanup; verified via `cargo check --bins`, `sensitive_guard::tests` (`5/5`), `agent_items::tests` (`9/9`), `agents::tests` (`57/57`), `chat::turn_pipeline` (`22/22`), `settle::tests` (`8/8`), and `remote::tests` (`1/1`).
- [x] **T4** (`S6`, Risk: `item 3 (AgentRailActivity payload & remote HITL / Argos voice contracts)`, route: `delegated (Wave 2)`): Forwarded `sensitiveApprovalCount` & `sensitiveModules` through `Sidebar.tsx`, `sidebar/types.ts`, `agentRailHelpers.ts`, `AgentRoster.tsx`, and `AgentsView.tsx`; rendered elevated sensitive approval cards in `AgentProactiveBriefing.tsx` & `AgentItemsPanel.tsx`; added Sensitive Modules subsection to `AgentToolPolicySection.tsx`; enforced zero-voice-merge/commit block & two-step live-tool confirmation in `resolveProactive.ts` + module announcements in `workStatusWatcher.ts`; verified Vitest (`7 suites / 63 tests passed`) and `verify:design` (`0` errors).
- [x] **T5** (`S3`, Risk: `item 1, item 2, item 4 (routine schema extension, git worktree isolation, deterministic local-only commit & secret/clean-room guards)`, route: `delegated (Wave 3)`): Implemented `src-tauri/src/routines_safety.rs` (secret/forbidden-path/attribution/TitleBar scanner, clean-room audit runner, Layer B `evaluate_routine_post_run_gate`, explicit-path `execute_guarded_local_commit`, safe-background instruction builder), added routine worktree helpers in `chat/subagents/worktree.rs`, and extended `src-tauri/src/routines.rs` (`safe_background` mode, SQLite column migration, skill compilation, `waiting_approval` lifecycle, and presets); verified via `cargo check --bins`, `routines_safety::tests` (`4/4`), `routines::tests` (`22/22`), and `audit-references.mjs --check` (`[AUDIT CLEAN]`).
- [x] **T6** (`S4`, Risk: `none`, route: `delegated (Wave 3)`): Created `src/components/views/routines/safeBackgroundPresets.ts` and updated `types.ts`, `RoutineEditorDrawer.tsx`, `RoutineCard.tsx`, `RoutineRunHistoryDrawer.tsx`, `RoutinesView.tsx`, and `RoutinesView.test.tsx` with 1-click Safe Background Presets, isolation/skills/commit-policy controls, `Waiting Approval` badge & `Open Approval Dot` CTA; verified via `RoutinesView.test.tsx` (`7/7`), `verify:ipc` (`PASS`), and `verify:design` (`0` errors).
- [x] **T7** (`S1–S6`, Risk: `none`, route: `inline + independent verifiers (Wave 4)`): Verified end-to-end with `cargo check --bins` (`0`), consolidated Cargo suite (`155 passed; 0 failed` across all 9 touched modules + `remote::tests` `1/1` + `mcp::tests` `1/1`), `npx tsc --noEmit` (`0`), Vitest (`21 files / 129 tests passed` + `useAppGlobalEvents` `15/15` + `SingleThreadPane` `29/29`), `npm run verify:ipc` (`PASS`), `npm run verify:design` (`PASS`, `0` errors), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`), `npx vite build` (`PASS`), live Isolated Desktop CDP E2E `AGENTS-ROUTINES-01` against fresh `src-tauri/target/debug/deps/kite_code.exe` (`PASS`, `test-results/e2e/2026-12-07T12-58-36-290Z/AGENTS-ROUTINES-01`), Independent Sentinel Code Verifier (`VERDICT: APPROVE`), and Independent Visual Verifier (`VERDICT: APPROVE` across all `12/12` PNGs at `1366×840` & `960×680`).

---

## Log

- **L1 (2026-12-07 — Architecture & ODD Design Request)**:
  > "Partiendo de la base actual de agentes proactivos (extracción de gustos desde ODDs, rutinas de solo lectura y tarjetas/dots de atención), diseñar en un ODD la evolución completa del sistema para incluir: 1) aprendizaje continuo desde ODDs y prompts del usuario con visibilidad clara de qué aprendió cada agente, 2) rutinas seguras automáticas en segundo plano (seguridad de commits, limpieza de referencias con skills y commits diarios), y 3) flujo obligatorio de aprobación vía dots para cambios sensibles en módulos clave como Swarm o chat."
  - Verified current codebase baseline before authoring specs:
    - `src-tauri/src/agent_campaigns/debate.rs` (`extract_odd_taste_profile`) and `src-tauri/src/agent_suggestions.rs` (`build_look_around_instruction_suffix_with_workspace_at`) inject ODD taste only into Evolution Campaigns and `look_around` routines (not standard chats/routines, and with no persisted provenance).
    - `src-tauri/src/agent_mind/memory.rs` (`extract_reflection_candidate`, `MemoryEntryMeta`) runs on turn settle (`src-tauri/src/chat/runtime/settle.rs:662`) with narrow English markers, no Spanish preference/dislike cues, and no provenance fields (`sourceKind`/`sourceRef`/`category`).
    - `src-tauri/src/routines.rs` (`validate_routine_mode`, `effective_permission_mode`, `await_routine_turn_settlement`) lacks `safe_background` worktree isolation, skill binding, deterministic pre-commit hygiene gates, and converts paused `status == "waiting"` runs into error strings instead of actionable `waiting_approval` approval dots.
    - `src-tauri/src/chat/runtime/pipeline.rs:1600` (`should_auto_approve`) checks only `(effective_mode, tool_name)` without path/command sensitivity classification; `src-tauri/src/agent_items.rs:730` (`answer_agent_work_item`) only restarts idle threads (`chat::start_turn`) rather than resolving live `pendingApproval` or worktree-staged sensitive diffs.
  - Authored clean-room ODD `odd/tasks/proactive-agents-v2-learning-routines-and-approval-dots.md` (`S1–S6`, `T1–T7`) with explicit assumptions `D1`, `D2`, and `D3` ready for user confirmation prior to Wave 1 implementation.
- **L2 (2026-12-07 — Full Implementation & Tier 3 Verification Closeout)**:
  > "Comenzar a implementar las 7 tareas del ODD proactive-agents-v2-learning-routines-and-approval-dots en orden, ejecutando las pruebas correspondientes y reportando el avance."
  - Executed Waves 1–4 (`T1–T7`) via parallel disjoint builders + independent Sentinel Code Verifier (`VERDICT: APPROVE`) + Independent Visual Verifier (`VERDICT: APPROVE` across all 12 PNGs at `1366×840` and `960×680`).
  - All gates green: `cargo check --bins`, Cargo (`155/155` + `remote::tests` `1/1` + `mcp::tests` `1/1`), `tsc --noEmit` (`0`), Vitest (`21 files / 129 tests` + `useAppGlobalEvents` `15/15` + `SingleThreadPane` `29/29`), `verify:ipc` (`PASS`), `verify:design` (`PASS`, `0` errors), `audit-references.mjs --check` (`[AUDIT CLEAN]`), `vite build` (`PASS`), and live Isolated Desktop CDP E2E `AGENTS-ROUTINES-01` (`PASS`, `1/1`). Protected zone `TitleBar.tsx` verified untouched (`0` diff lines). Ready to propose consolidated manual QA task (`qa-task-handoff`).
