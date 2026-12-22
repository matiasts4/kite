# Autonomous Agents Reliability, Calm Cockpit & GitHub Workflow Stack

- **Slug**: `autonomous-agents-reliability-cockpit-and-github-workflows`
- **Status**: `completed`
- **Module**: Autonomous Agents Backend & Cockpit UI (`src-tauri/src/agents/`, `src-tauri/src/agent_items/`, `src-tauri/src/agent_mind/`, `src-tauri/src/routines/`, `src-tauri/src/agent_groups/`, `src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_reconcile.rs`, `src/components/views/agents/`, `src/components/sidebar/`, `scripts/evals/agents/`)
- **Scope Tier**: Tier 3 (Multi-Module Agents Reliability, Routine/GitHub Workflows, Calm Cockpit Default & Monolith Decomposition)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `yes — adds durable AgentWorkLink turn context, Item Close Guard, one-shot waits (--once/--by), GitHub event polling + PR Watch loop caps, memory Re-Add Guard + automatic monthly work journal + first-run guided setup, AST-safe group @mention routing + cascade stop, 2 local hygiene templates (unreviewed-work, workspace-cleanup) + bundled skill (workspace-hygiene), bumps AGENT_CONTRACT_VERSION (17 -> 18) with Doctor rules and full frontend catalog parity, and requires npm run verify:agent-contracts.`
- **Risk**: `item 1 (persisted work-link, PR watch, re-add guard tombstone ring, and monthly journal files), item 2 (GitHub CLI subprocess hygiene via hidden_command and strict owner/agent isolation), item 3 (new read-only/control IPC commands registered in generate_handler![], extended routine event kinds and work-item close guard contract, AGENT_CONTRACT_VERSION 18), item 4 (concurrent turn-end memory write reconciliation, group cascade-stop ordering, and live approval queue deduplication), item 6 (Tier 3 verification across Rust tests, Vitest, verify:ipc, verify:design, verify:agent-contracts, behavioral eval graders, and Desktop CDP visual review).`
- **Test runner**: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 --skip subagents:: agent_items:: agent_mind::readd_guard:: agent_mind::journal:: agent_mind::first_run:: agent_mind::home_tests:: routines:: agent_groups:: agents::tests:: agents::tests_rail:: agent_templates::tests::catalog_has_25 agent_templates::tests::catalog_invariants agent_reconcile::tests::doctor_v18`, `npx tsc --noEmit`, `npx vitest run src/lib/agentCockpit/ src/components/views/agents/ src/components/sidebar/AgentRoster.test.tsx src/components/sidebar/SidebarAgentsBand.test.tsx`, `node --test scripts/evals/agents/grader.test.mjs`, `node scripts/evals/agents/runner.mjs --offline`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `npm run verify:quality:test`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals & Explicit Deferrals

- **Deferred — External Third-Party Chat Channels (Telegram, Slack, Discord, Lark, iMessage):** Explicitly deferred by the builder because Kite Mobile already serves as the mobile agent interaction channel.
- **Preserved Moats:** Does NOT weaken or remove Argos + Voice Mode, Global E-STOP, Trust Ladder, Hard Budgets, Circuit Breakers, Evolution Campaigns, `kite-ctx`, KiteSwarm, or Dynamic VPS Sync.
- **Protected Zones:** Does NOT reintroduce the legacy 40px `TitleBar` or `Code | Thread` toggle.

---

## Specs

### S1 — Coordinator Work Linkage, Item Close Guard, Snooze & Quota-Wait Reliability (`src-tauri/src/agent_items/`)
- **Verbatim**:
  > "La idea sería ir generando un mejor stack o mejor ruta de usabilidad para esta parte de los agentes. Porque actualmente estamos bastante en el aire, ya que no se tuvo un buen resultado antes. Con sus ejecuciones, y rutinas, y otras cosas."
- **Behavior**:
  1. Decompose `src-tauri/src/agent_items.rs` into `src-tauri/src/agent_items/{mod,types,store,queries,mutations,work_links,close_guard,tests}.rs` with every file `<= 1,000` lines and zero breaking IPC changes.
  2. Persist durable **AgentWorkLink** records (`(agentId, threadId) -> dispatchId/subagentThreadId/worktreePath/prUrl/status`) so follow-up turns receive a compact active-worker context note and steer existing workers instead of spawning duplicates.
  3. Enforce **Item Close Guard**: moving a work item to `done` or `canceled` refuses when a linked dispatch/thread is actively running, an active one-shot wait is linked, or an attached GitHub PR is open/draft—unless `force: true` and a non-empty `forceReason` are explicitly provided.
  4. Support **Snooze presets** (`later`, `tomorrow`, `monday`, `week`, capped at 366 days), derived **`isStale`** calculation (`planned|working|waiting` with no open work untouched for `staleDays`; never stale if `needs_you` or snoozed), and **automatic `usage-limit` waiting/resume** (`working <-> waiting`).
  5. Append closed (`done`/`canceled`) items automatically to the agent's monthly work journal (`memory/journal/YYYY-MM.md`).
  6. Expose a single read-only `agent_cockpit_summary` IPC projection aggregating counts (`needsYouCount`, `liveApprovalCount`, `pendingWritesCount`, `openItemsCount`, `snoozedCount`, `staleCount`, `upcomingCount`, `activeWorkLinksCount`, `prWatchCount`, `lastSummary`) plus `list_agent_work_links`.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_items::`.

### S2 — Bulletproof Memory Engineering & First-Run Guided Setup (`src-tauri/src/agent_mind/`)
- **Behavior**:
  1. **Re-Add Guard (`readd_guard.rs`)**: Persist a bounded 256-entry ring buffer of lines explicitly removed via `forget_memory_fact_at` or owner edits (`record_owner_memory_edit_at`). Subsequent post-turn reflections or stale concurrent writes cannot silently resurrect removed facts; blocked lines are archived to `memory/archive.md`.
  2. **Automatic Monthly Work Journal (`journal.rs`)**: Append deduplicated timestamped entries to `memory/journal/YYYY-MM.md` when work items transition to `done` or `canceled`, and expose `list_agent_journal_entries` IPC.
  3. **Structured First-Run Onboarding (`first_run.rs`)**: Write template onboarding context to `import/setup-notes.json` (fenced strictly as data, never instructions) and render concise first-run guidance while `completed_turns == 0`, clearing cleanly after the first turn.
  4. **Live Editor Save Hook**: Expose `record_agent_memory_editor_save` IPC (and hook editor saves targeting an agent's `MEMORY.md`) so owner deletions in the editor are immediately registered with Re-Add Guard.
  5. Keep `src-tauri/src/agent_mind/home.rs` under `<= 1,000` lines.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_mind::`.

### S3 — Reliable Routines: One-Shot Waits, GitHub Event Channel, PR Watch Loop Caps & v5 Runtime Wiring (`src-tauri/src/routines/`)
- **Verbatim**:
  > "En cuanto a los cables directos. Por ahora, el tema de Telegram o un canal anexo diré que no va tan al caso porque, bueno, tenemos la aplicación móvil. Eh ¿get hurt? [GitHub] ¿Puede que sea útil para esto? Como, no lo sé, un canal, la adaptación."
- **Behavior**:
  1. **One-Shot Waits (`once_wait.rs`)**: Support `once: true` and optional `deadlineUnixMs` (`by`, max 360 days; 7-day expiry default when omitted). After firing once or expiring, auto-disable the wait and record a `wait_ended` (`event | deadline | expired | cancelled`) trail on any linked work item.
  2. **PR Watch Safety State Machine (`pr_watch.rs`)**: Track active PR watches with deterministic anti-loop caps: `PR_WATCH_MAX_CI_CONFLICT_CYCLES = 3`, `PR_WATCH_MAX_COMMENT_ONLY_WAKES = 10`, automatic `human_takeover` pause, `3`-day inactivity cutoff, and terminal `merged`/`closed` completion. Expose `list_pr_watches` and `pause_pr_watch` IPCs.
  3. **Local/VPS GitHub Event Channel (`github_events.rs`)**: Zero-SaaS `gh`-backed poller (`crate::hidden_exec::hidden_command("gh")`) supporting 4 new routine event kinds: `on_github_pr_review_requested`, `on_github_ci_failed`, `on_github_pr_merged`, and `on_github_issue_opened`. Polls ONLY when at least one enabled routine subscribes, deduplicates strictly by event key, and fails silently without noise when `gh` is unavailable or unauthenticated.
  4. **Wire `agents-v5` Runtime Hooks**: Connect `agent_mind::consolidation` nightly tick (24h gate), `autonomy_guard` hard-budget / circuit-breaker enforcement, and workspace `intent_backlog` signal seeding inside `routines/scheduler.rs` & `routines/execution.rs`.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 routines::`.

### S4 — AST-Safe Group Room `@mention` Routing, Cascade Stop & Backend Monolith Splits (`src-tauri/src/agent_groups/`, `src-tauri/src/agents/`)
- **Behavior**:
  1. Decompose `src-tauri/src/agent_groups.rs` into `src-tauri/src/agent_groups/{mod,mentions,store,delivery,commands,tests}.rs` (`<= 1,000` lines/file).
  2. Upgrade `mentions.rs` to ignore fenced code blocks (` ``` `), inline code (`` `...` ``), blockquotes (`> `), quoted strings, and `@path/to/file` file paths; support `@everyone`, room `replyMode` (`mentions | all | lead`), and `stoppedThroughMessageId` cascade stop halting downstream agent handoffs immediately.
  3. Decompose `src-tauri/src/agents.rs` (5,797L) into `src-tauri/src/agents/{mod,types,paths,autonomy,crud,availability,ipc,tests}.rs` (`<= 1,000` lines/file) with zero IPC signature or behavior drift.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_groups:: agents::`.

### S5 — Calm Cockpit by Default, Unified Sidebar Rows, Monolith Splits & Contract v18 Templates (`src/components/views/agents/`, `src/components/sidebar/`, `agent_templates.rs`, `agent_reconcile.rs`)
- **Behavior**:
  1. Make **Cockpit** (`'cockpit'`) the default `viewMode` in `AgentControlPanel.tsx` (preserving toggle + `data-testid`s), pinning **live approvals first and never folded**, adding Snooze preset buttons, Close Guard override prompt (`force` + reason), PR Watch / One-Shot Wait status chips, and wiring `agent_cockpit_summary`.
  2. Unify `AgentRoster.tsx` onto calm 2-line `SidebarAgentRow` (matching `SidebarAgentsBand.tsx`, zero idle gaze tracking, exception-only indicators, 350ms hover card, batch mute/pause actions), eliminate duplicate header controls between `AgentsView.tsx` and `AgentChatShell.tsx`, and decompose touched frontend monoliths (`AgentControlPanel.tsx`, `AgentsView.tsx`, `AgentChatShell.tsx`) under `<= 1,000` lines.
  3. Add 2 local hygiene templates (`unreviewed-work` and `workspace-cleanup`) + bundled skill `workspace-hygiene` with full Rust/TS parity (`agent_templates.rs`, `agentTemplatesCatalog.ts`, `agentPresets.ts`), bump `AGENT_CONTRACT_VERSION` to `18` in `agent_reconcile.rs` with Doctor rules, and pass `npm run verify:agent-contracts`.
- **Checks**: `npx tsc --noEmit`, `npx vitest run src/components/views/agents/ src/components/sidebar/AgentRoster.test.tsx src/components/sidebar/SidebarAgentsBand.test.tsx`, `npm run verify:agent-contracts`, `npm run verify:ipc`, `npm run verify:design`.

### S6 — Behavioral Agent Evaluation Harness (`scripts/evals/agents/`)
- **Behavior**:
  1. Ship a deterministic, opt-in behavioral eval harness (`scripts/evals/agents/{scenarios.mjs, grader.mjs, runner.mjs, grader.test.mjs}` + `"eval:agents"` script in `package.json`) with Wilson 95% confidence interval reporting.
  2. Cover 12+ behavioral scenarios grading real agent invariants: never code in agent home, steer existing `AgentWorkLink` vs duplicate spawn, obey Close Guard, never invent file/PR links, obey E-STOP, accurate routine schedule/`--once`/`--by`/`--precheck`/`HEARTBEAT_OK`, `watch_pr` loop caps, and AST-safe group `@mention` routing.
  3. Verify all graders offline in CI via `node --test scripts/evals/agents/grader.test.mjs`.
- **Checks**: `node --test scripts/evals/agents/grader.test.mjs`, `node scripts/evals/agents/runner.mjs --offline`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1, item 3`, route: `subagent:backend:gemini-helium`): Decompose `src-tauri/src/agent_items.rs` into `src-tauri/src/agent_items/` (`<= 1,000L`/file), implement `AgentWorkLink`, Item Close Guard, Snooze presets, `isStale`, automatic `usage-limit` wait/resume, monthly journal hook call, and `agent_cockpit_summary` builder.
- [x] **T2** (`S2`, Risk: `item 1, item 4`, route: `subagent:backend:gemini-helium`): Implement `src-tauri/src/agent_mind/{readd_guard.rs, journal.rs, first_run.rs}`, wire Re-Add Guard into `forget_memory_fact_at` and post-turn reflection, expose `record_owner_memory_edit_at` + journal listing, and slim `home.rs` under `<= 1,000L`.
- [x] **T3** (`S3`, Risk: `item 2, item 3`, route: `subagent:backend:gemini-helium`): Implement `src-tauri/src/routines/{once_wait.rs, pr_watch.rs, github_events.rs}`, extend `SUPPORTED_EVENT_KINDS` with the 4 `gh`-backed GitHub events, wire `agents-v5` runtime hooks (`consolidation` nightly tick, `autonomy_guard` budget/breaker, `intent_backlog` seeding), and add comprehensive unit tests.
- [x] **T4** (`S4`, Risk: `item 4`, route: `subagent:backend:gemini-helium`): Decompose `src-tauri/src/agent_groups.rs` into `src-tauri/src/agent_groups/` (`<= 1,000L`/file) with Markdown/AST-safe `@mention` parsing, `@everyone`, `replyMode`, and `stoppedThroughMessageId` cascade stop.
- [x] **T5** (`S4`, Risk: `item 3`, route: `subagent:backend:gemini-helium`): Decompose `src-tauri/src/agents.rs` (5,797L) into `src-tauri/src/agents/` (`<= 1,000L`/file) preserving 100% of existing exports and `#[tauri::command]` contracts.
- [x] **T6** (`S1–S4`, Risk: `item 3`, route: `inline`): Wire new IPCs in `src-tauri/src/main.rs`, inject `AgentWorkLink` & `first_run` notes in chat turn assembly, hook editor `MEMORY.md` save -> Re-Add Guard, and pass batched Wave 1 Rust `cargo check --bins` + `cargo test`.
- [x] **T7** (`S5`, Risk: `item 3, item 6`, route: `subagent:frontend:gemini-helium`): Make Cockpit default in `AgentControlPanel.tsx` (`<= 1,000L`), pin approvals first without folding, add Snooze/Close-Guard/PR-Watch/One-Shot-Wait UI, wire `agent_cockpit_summary`, and update Vitest coverage.
- [x] **T8** (`S5`, Risk: `item 6`, route: `subagent:frontend:gemini-helium`): Unify `AgentRoster.tsx` onto calm 2-line `SidebarAgentRow` + hover card + batch actions, remove duplicate headers, and decompose `AgentsView.tsx` & `AgentChatShell.tsx` under `<= 1,000L`.
- [x] **T9** (`S5`, Risk: `item 3`, route: `subagent:hunter:gemini-helium`): Add `unreviewed-work` and `workspace-cleanup` templates + `workspace-hygiene` bundled skill, sync `agentTemplatesCatalog.ts` & `agentPresets.ts`, bump `AGENT_CONTRACT_VERSION` to `18` with Doctor rules in `agent_reconcile.rs`, and pass `npm run verify:agent-contracts`.
- [x] **T10** (`S6`, Risk: `none`, route: `subagent:tester:gemini-helium`): Build `scripts/evals/agents/{scenarios.mjs, grader.mjs, runner.mjs, grader.test.mjs}` + `"eval:agents"` npm script covering 12+ orchestration, routine, GitHub PR-watch, Close Guard, and group `@mention` invariants.
- [x] **T11** (`S1–S6`, Risk: `item 6`, route: `inline`): Run full static, unit, Rust, contract, sanitizer, and Tier 3 `verify:gate` + visual inspection, complete `simplify-code` pass, close ODD checkboxes/log, and propose consolidated manual QA task. *(Completed 2026-12-21 alongside `odd/tasks/agents-v20-runtime-wiring-contracts-and-parity.md`: aligned `scripts/e2e/specs/agents-routines.e2e.mjs`, passed Desktop CDP E2E `AGENTS-ROUTINES-01` 1/1 with `consoleErrors=0, pageErrors=0`, fixed Memory sub-tab overlap in `agent-home.css`, and obtained Independent Tier 3 Visual Verifier `APPROVED` across `1366x840` & `960x680`.)*

---

## Log

- **L1 (2026-12-19 — Verbatim builder authorization & scope adjustments; external product names redacted per public-ODD policy)**:
  > "Okey, correcto. La idea sería ir generando un mejor stack o mejor ruta de usabilidad para esta parte de los agentes. Porque actualmente estamos bastante en el aire, ya que no se tuvo un buen resultado antes. Con sus ejecuciones, y rutinas, y otras cosas. Y bueno, tenemos que irlo mejorando claramente. Eh En cuanto a los canales directos. Por ahora, el tema de Telegram o un canal anexo diré que no va tan al caso porque, bueno, tenemos la aplicación móvil. Eh ¿GitHub? ¿Puede que sea útil para esto? Como, no lo sé, un canal, la adaptación. Pero no está mal. Me parece bastante el plan, hay cosas que corregir, es así como te digo. Pero puedes ir mejorándolo claramente. Quiero que le hagas una, unas cuantas mejoras. Y luego pases a desarrollarlo como tarea en su totalidad. Puedes hacerlo con varios subagentes en paralelo. Los subagentes tienen que ser con modelo helium si o si"
  - Locked clean-room scope: defer Telegram & third-party chat channels (Kite Mobile covers mobile chat); include local/VPS `gh`-backed GitHub workflow channel + PR Watch anti-loop caps; execute Waves 1–2 using parallel `antigravity/gemini-helium` subagents with wave-boundary batched verification.
- **L2 (2026-12-20 — Waves 1–2 Completed & Automated Verification Observed)**:
  - **Monolith Graduation (`<= 1,000L`/file; all 7 removed from `legacyFileLineBaselines` in `scripts/quality/gate.config.json`)**:
    - `src-tauri/src/agent_items/` (8 files, max 803L), `src-tauri/src/agent_groups/` (7 files, max 685L), `src-tauri/src/agents/` (13 files, max 725L), `src-tauri/src/agent_mind/home.rs` (664L), `src/components/views/AgentsView.tsx` (744L), `src/components/views/agents/AgentChatShell.tsx` (911L), `src/components/views/agents/AgentControlPanel.tsx` (972L).
  - **New IPCs Registered (`src-tauri/src/main.rs`)**: `agent_cockpit_summary`, `list_agent_work_links`, `record_agent_memory_editor_save`, `list_agent_journal_entries`, `routines::list_pr_watches`, `routines::pause_pr_watch`, `stop_agent_group_cascade`.
  - **Contract v18**: Added `workspace-hygiene` bundled skill (v2) + `unreviewed-work` and `workspace-cleanup` coding templates (`28` templates, `18` skills, `5` starters) with full Rust/TS parity and v18 Doctor rule `check_github_event_routine_hygiene`.
  - **Observed Verification Results (PASS)**:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 --skip subagents:: agent_items:: agent_mind::readd_guard:: agent_mind::journal:: agent_mind::first_run:: agent_mind::home_tests:: routines:: agent_groups:: agents::tests:: agents::tests_rail:: agent_templates::tests::catalog_has_25 agent_templates::tests::catalog_invariants agent_reconcile::tests::doctor_v18` -> **126 passed; 0 failed**.
    - `npx tsc --noEmit` -> **exit 0 (0 errors)**.
    - `npx vitest run src/lib/agentCockpit/ src/components/views/agents/ src/components/sidebar/AgentRoster.test.tsx src/components/sidebar/SidebarAgentsBand.test.tsx` -> **30/30 files, 252/252 tests passed**.
    - `npm run verify:ipc` -> **PASS** (`Registered: 752 | Rust #[tauri::command]: 753 | Zero new broken IPC contracts`).
    - `npm run verify:agent-contracts` -> **PASS** (`Rust: 28 templates, 18 skills, 5 starters | TS: 28 templates, 18 skills`).
    - `npm run verify:design` -> **PASS** (`Scope: working-tree | Scanned: 599 file(s) | Errors: 0`; scoped 96 owned files -> `Errors: 0`).
    - `npm run verify:quality:test` -> **PASS** (`46/46`).
    - `node --test scripts/evals/agents/grader.test.mjs` -> **PASS** (`20/20`).
    - `node scripts/evals/agents/runner.mjs --offline` -> **PASS** (`14/14`, Wilson 95% CI `[78.5%, 100.0%]`).
    - `node .kite/sanitizer/audit-references.mjs --check` -> **AUDIT CLEAN** (`853 files scanned, 0 leaks`).
  - **Inline `simplify-code` Audit Findings**: Zero behavioral defects; 1 low-risk `SAFE` cleanup note (`src-tauri/src/agents/crud.rs:334` unused `push_agent` wrapper kept untouched to avoid redundant monolith relink); 1 `RISKY` / Altitude note (`scripts/e2e/specs/agents-routines.e2e.mjs` still assumes legacy `ORION_ID` seed removed in ODD-3 and Classic-mode default selectors — needs dedicated E2E spec alignment before closing `T11`).
  - **Remaining for `T11`**: Align `scripts/e2e/specs/agents-routines.e2e.mjs` with ODD-3's Orion seed removal and the new Cockpit-by-default view, then run Tier 3 `npm run verify:gate -- --tier large` + Independent Visual Verifier PNG review at `1366x840` and `960x680`.
- **L3 (2026-12-21 — `T11` Closed via Tier 3 Desktop CDP E2E & Visual Sign-Off)**:
  - Aligned `scripts/e2e/specs/agents-routines.e2e.mjs` with ODD-3 seed rules, Cockpit-by-default (`aria-pressed="true"`, pinned `live_approval` + `work_item`), ODD-6 right-rail Settings Drill-In (keeping chat mounted), v20 Monthly Work Journal, and `routine-editor-once-toggle`.
  - Ran Desktop CDP E2E against freshly compiled debug binary (`AGENTS-ROUTINES-01`: **1/1 PASS**, `consoleErrors=0, pageErrors=0`); caught & fixed real Memory sub-tab overlap in `src/components/views/agents/agent-home.css` with permanent `assertNoSiblingOverlap`; Independent Tier 3 Visual Verifier (`scout` `thread:35b43918-2d58-4c75-97f5-5db3cba74ca8`) inspected all 28 PNGs at `1366x840` & `960x680` -> **`APPROVED`**. All checks verified alongside `odd/tasks/agents-v20-runtime-wiring-contracts-and-parity.md`.
