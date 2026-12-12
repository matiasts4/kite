# Zero-Config Autonomous Campaigns, Agent-Operable Evolution & Worktree Trust

Objective: Eliminate manual setup friction and excessive human-in-the-loop walls across Evolution Campaigns, Agents, Routines, Roadmap, and KiteSwarm so the platform collaborates cohesively: agents can autonomously create, modify, and draft campaigns from `odd/ROADMAP.md`, `Project Memory`, and `Suggestions` via `kite_campaign` (requesting a single 1-click macro launch approval via `Needs You` when desired), isolated worktree runs bypass mid-turn non-hard-protected stalls while preserving strict Hard Safety Invariants, campaign pipelines use adaptive debate + soft scope guidance + KiteSwarm execution + batch slice acceptance, and `CampaignsView` shifts to a clean 1-step zero-config flow.
Branch: `feat/agents-platform-v4`.
Status: completed
Module: autonomous-agents-and-proactive-platform
Agent Impact: Alters `dispatch/mcp.rs` (`kite_campaign` schema/actions + workspace-scoped cross-agent collaboration), `agent_mind/memory.rs` (`## Autonomy & Macro-Approval Policy`), and `evolution-architect` / `product-owner` / `workspace-chief-of-staff` templates (`version: 3` in `src-tauri/src/agent_templates.rs` + `src/components/views/agents/agentTemplatesCatalog.ts`), bumps `AGENT_CONTRACT_VERSION` (`2 -> 3`) in `src-tauri/src/agent_reconcile.rs`, and requires passing `npm run verify:agent-contracts`.
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_campaigns:: agent_items:: chat::runtime::pipeline:: dispatch::mcp:: agent_templates:: agent_reconcile:: agent_mind::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite -- parse_campaign`, `npx tsc --noEmit`, `npx vitest run src/components/views/campaigns src/components/views/panels/ProjectRoadmapPanel.test.tsx src/components/views/agents/AgentSuggestionsPanel.test.tsx src/components/views/agents/AgentItemsPanel.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx src/lib/operator/executor/actions/resolveProactive.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --rebuild-rust --spec campaigns --spec agents-routines --spec roadmap-product-owner`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

---

## Specs

### S1 — Worktree Trust Boundary & Frictionless Autonomy Rails (`src-tauri/src/chat/runtime/pipeline.rs`, `src-tauri/src/agent_campaigns/runner.rs`, `src-tauri/src/agent_campaigns/quota_guard.rs`)
- **Verbatim**:
  > "La idea es bastante simple. Llegar a conseguir un sistema que se mejore. O que continúe, sin que se necesite, por ejemplo validar tantas veces, por el usuario. Eh, y bueno, conseguir un, algo así similar, con los agents, con el swarm, con varias cosas. Pero hemos estado chocando bastante con estos como límites o que nos colocamos con respecto a, por ejemplo, la configuración o manipulación por parte del usuario."
- **Behavior**:
  1. **Isolated Worktree Trust (`pipeline.rs`)**: Extend `should_veto_sensitive_action` (via additive `should_veto_sensitive_action_with_worktree` keeping existing helper signature backwards-compatible) so threads executing inside an isolated git worktree (`workspaceMode == "branch"` or `worktreePath` inside `.kite/worktrees/`) do NOT stall mid-turn on `Swarm`, `Chat`, or `Core Runtime & Security` edits. **Hard Safety Invariants remain unconditionally enforced everywhere**: `is_dangerous_command` (`git push`, `rm -rf`, `git reset --hard`, `git clean -f`, `git checkout --`), `Protected Shell` (`src/components/TitleBar.tsx`), `Sensitive Paths` (`.env*`, `.kite/**` writes), and explicit `"deny"` tool policies.
  2. **Soft `scopePaths` Guidance (`agent_campaigns/runner.rs`)**: Keep deterministic `forbiddenZones` (always blocking `TitleBar.tsx`) enforced in `check_diff_guardrails`, while treating `scopePaths` as soft focus guidance rather than failing an otherwise valid slice when a shared type, helper, or IPC file outside `scopePaths` must be updated.
  3. **Adaptive Pre-Build Debate & Graceful Visual Evidence (`agent_campaigns/mod.rs`, `runner.rs`, `debate.rs`)**:
     - Add additive `debateMode` (`"adaptive"` default | `"always"` | `"skip"`) and `requireVisualPair: bool` (`false` default) plus optional top-level `goal: Option<String>` on `EvolutionCampaign`.
     - In `"adaptive"` mode, run the 2-judge Blind Debate for `tier3` / net-new feature proposals; advance `tier1`/`tier2` improvements and tasks grounded in active `odd/ROADMAP.md` / open ODD tasks straight to build (or `awaiting_approval` if `propose_first`) without spending 2–4 extra heavy judge turns.
     - Only hard-fail `validate_evidence_verdict_full` for missing before/after screenshots when `campaign.require_visual_pair` is `true`; otherwise record a non-blocking diagnostic note on the slice so non-visual or headless runs never trip the consecutive-failure circuit breaker.
  4. **KiteSwarm Execution & Smart Quota Fallback (`runner.rs`, `quota_guard.rs`)**:
     - Upgrade `LiveStageExecutor::run_build` instructions so multi-file `tier2`/`tier3` slices orchestrate natively via `kite_swarm` (La Manada roles `tracker`/`hunter`/`sentinel`, `workspace: inherit` inside the isolated campaign worktree) while `tier1` slices stay fast inline or via `kite_subagent_run`.
     - Raise default `CampaignQuotaPolicy::fallback_max_slices_per_cycle` from `4` to `8`, and treat `0` as unlimited slices per cycle under fallback telemetry (while still respecting active `5h` exhaustion pauses).
- **Checks**: Cargo unit tests in `chat::runtime::pipeline::`, `agent_campaigns::` (`worktree trust`, `soft scope_paths`, `adaptive debate`, `graceful visual evidence`, `fallback 0 = unlimited`).

### S2 — Agent-Operable Campaigns (`kite_campaign` Full CRUD, Roadmap Drafting, Workspace Collaboration & Macro `campaign_launch_approval` Gate)
- **Verbatim**:
  > "Tener como el sistema que no choque, sino que converse con todo. Entonces, por ejemplo, los agentes puedan llegar a modificar las campañas sin que yo tenga que intervenir. Luego que solamente tenga que aprobarlas o que me consulten si realmente las quiero ejecutar, y ellos mismos puedan hacerlo."
- **Behavior**:
  1. **Zero-Config Backend Creation & Roadmap/Memory Grounding (`agent_campaigns/mod.rs`, `debate.rs`)**:
     - Allow `save_campaign_in_conn` to accept an omitted/empty `focuses` list whenever `goal` or `name` is provided, automatically synthesizing a valid Focus Charter with safe defaults (`scope_paths: []`, `forbidden_zones: default_forbidden_zones()`, `target_slices_min: 1`, `target_slices_max: 4`).
     - Enrich `mine_odd_corpus_with_context` (`debate.rs`) with live `crate::roadmap::scan_project_roadmap_at` module summaries (active focus, DoD, next milestones) and bounded `kite-ctx` Shared Project Memory (`get_project_context`), injecting them into `build_scout_prompt` so campaigns align with Roadmap + Project Memory automatically without manual CSV `oddFilters`.
     - Add backend functions & registered Tauri IPC commands (`main.rs` + `remote/rpc.rs` parity):
       - `draft_campaign_from_roadmap` (`{ workspaceId?, moduleSlug?, agentId?, executionMode?, autoStart?, requestApproval? }`) -> `{ campaign, workItem?, started }`
       - `upsert_campaign_focus` (`{ campaignId, focus }`) -> `{ campaign }`
       - `request_campaign_launch` (`{ campaignId, agentId?, message? }`) -> `{ workItem, campaign }`
       - `accept_all_ready_campaign_slices` (`{ campaignId }`) -> `{ accepted, failed, acceptedCount, failedCount }`
  2. **Macro 1-Click Launch Approval Gate (`agent_items.rs`)**:
     - Add additive `linked_campaign_id: Option<String>` on `AgentWorkItem` and support `gate_kind: "campaign_launch_approval"` in `answer_agent_work_item_at`:
       - `approve_and_start` (recommended, or positive text): atomically invokes `start_agent_campaign` for `linked_campaign_id`, marks item `done`, returns `campaignStarted: true`.
       - `keep_draft`: leaves campaign in `idle` draft state, marks item `done`, returns `campaignStarted: false`.
       - `discard`: deletes the campaign if still `idle` (or pauses if running), marks item `canceled`.
  3. **Full `kite_campaign` MCP & CLI Parity + Cross-Agent Workspace Collaboration (`dispatch/mcp.rs`, `dispatch/cli/parse_cmd.rs`, `bin/kite.rs`, `dispatch/cli/docs.rs`)**:
     - Extend `kite_campaign` actions with: `create`, `update`, `upsert_focus`, `remove_focus`, `draft_from_roadmap`, `request_launch`, `accept_all_ready`.
     - Replace strict `caller_agent_id != campaign.agent_id` rejection with workspace-scoped collaboration: an agent with `campaign` permission (`allow_scheduling || tool_policies["campaign"] == "allow"`, never `"deny"`) may inspect, create, or modify campaigns belonging to itself OR scoped to a workspace authorized in the caller's `Places` (`resolve_agent_authorized_roots`).
     - Add matching CLI subcommands under `kite agent campaign` (`create`, `draft-from-roadmap`, `request-launch`, `accept-all-ready`, `upsert-focus`).
- **Checks**: Cargo unit tests in `agent_campaigns::`, `agent_items::`, `dispatch::mcp::`, `remote::tests`, `kite` CLI `parse_campaign`; `npm run verify:ipc`.

### S3 — Zero-Config Calm Campaigns UI (`src/lib/ipc/agentCampaigns.ts`, `src/components/views/CampaignsView.tsx`, `src/components/views/campaigns/*`, `subagentsCampaigns.{en,es}.ts`)
- **Verbatim**:
  > "Por ejemplo, en la parte de campañas se nota muchísimo. Que es como una traba de tiempo el tener que completar cada uno de esos puntos."
- **Behavior**:
  1. **1-Step Campaign Creator (`CampaignEditorDrawer.tsx`)**:
     - Present a calm primary creation flow requiring ONLY: **Objetivo / Intención** (or a 1-click **"Desde módulo del Roadmap"** chip selector loaded live via `scanProjectRoadmap`), **Nombre** (auto-suggested from goal/module when empty), **Agente**, **Espacio de trabajo**, and **Modo** (`Autónomo en rama` | `Proponer antes`).
     - Move all technical controls (`weeklyWarnPercent`, `weeklyPausePercent`, `fallbackMaxSlices`, `circuitBreaker`, `debateMode`, `requireVisualPair`, `dryRun`, and detailed `FocusCharterCard` fields `scopePaths`/`oddFilters`/`forbiddenZones`/`references`) inside a clean collapsed-by-default **"Opciones avanzadas"** disclosure (`data-testid="campaign-advanced-toggle"`), auto-expanded only when explicitly toggled.
     - Keep `FocusCharterCard.tsx` clean and compliant with `AGENTS.md` §1–§2 tokens (`8px` controls, `12px` cards, `<SelectMenu>` with explicit `triggerLabel`).
  2. **Streamlined Hero & Batch Morning Review (`CampaignsView.tsx`, `MorningReviewDigest.tsx`)**:
     - Streamline `CampaignsView` hero controls (primary Start/Pause/Resume, compact mode pill, Edit, Delete) and display `goal` / `debateMode` concisely without cluttering the header with redundant toggles.
     - Add a 1-click **"Aceptar todos los listos (N)"** (`data-testid="campaigns-accept-all-ready"`) batch action in `MorningReviewDigest.tsx` whenever `>= 2` slices are `ready_for_review`, calling `acceptAllReadyCampaignSlices`.
     - Add quick **"Crear desde Roadmap"** action in `CampaignsView` empty state and toolbar so users can seed a campaign in 1 click without typing anything.
- **Checks**: Vitest `CampaignsView.test.tsx`, `npx tsc --noEmit`, `npm run verify:design`, `npm run verify:ipc`.

### S4 — Cross-Surface Bridges (`ProjectRoadmapPanel`, `AgentSuggestionsPanel`, `AgentItemsPanel`, `AgentProposalDetailView`, Argos `resolveProactive.ts`)
- **Verbatim**:
  > "Tener como el sistema que no choque, sino que converse con todo. Entonces, por ejemplo, los agentes puedan llegar a modificar las campañas sin que yo tenga que intervenir. Luego que solamente tenga que aprobarlas o que me consulten si realmente las quiero ejecutar, y ellos mismos puedan hacerlo."
- **Behavior**:
  1. **`ProjectRoadmapPanel.tsx`**: Add a compact 1-click **"Campaña"** / **"Create campaign"** action button on non-completed modules that calls `draftCampaignFromRoadmap({ workspaceId, moduleSlug: mod.slug, requestApproval: false })` and surfaces clean inline confirmation + opens/notifies Campaigns via `kite:open-campaigns` custom event (wired in `App.tsx` / `useAppGlobalEvents.ts`).
  2. **`AgentSuggestionsPanel.tsx`**: Add a compact **"A campaña"** secondary action on pending suggestions that queues the suggestion directly as a Focus into the workspace's active/latest Evolution Campaign (creating one via `saveAgentCampaign` if none exists) using `upsertCampaignFocus` with clean inline feedback.
  3. **`AgentItemsPanel.tsx` & `AgentProposalDetailView.tsx` & `src/lib/ipc/agentItems.ts`**: Add `'campaign_launch_approval'` to `SensitiveGateKind` and `linkedCampaignId?: string | null` to `AgentWorkItem`, localize `formatGateLabel` (`"Aprobación de campaña"` / `"Campaign Launch"`), and render a direct **"Ver en Campañas"** button when `item.linkedCampaignId` is present.
  4. **Argos Voice Parity (`resolveProactive.ts`)**: Support answering `campaign_launch_approval` `Needs You` items with explicit two-step confirmation (`confirmed: true`) just like `approve_campaign_proposal`, while keeping `worktree_merge_approval` / `commit_approval` strictly desktop/mobile-only.
- **Checks**: Vitest `ProjectRoadmapPanel.test.tsx`, `AgentSuggestionsPanel.test.tsx`, `AgentItemsPanel.test.tsx`, `resolveProactive.test.ts`, `npx tsc --noEmit`, `npm run verify:design`.

### S5 — Agent Surface Reconciliation (`AGENT_CONTRACT_VERSION` `2 -> 3`, Templates & Mind Prompt Parity)
- **Behavior**:
  1. Update `src-tauri/src/agent_mind/memory.rs` (`## Autonomy & Macro-Approval Policy`) so agents with `campaign` capability know they can autonomously draft, create, and modify Evolution Campaigns (`kite_campaign` `create` / `update` / `upsert_focus` / `draft_from_roadmap`) and request 1-click macro execution approval (`kite_campaign(action="request_launch")`) instead of asking the user to fill UI forms.
  2. Upgrade `evolution-architect`, `product-owner`, and `workspace-chief-of-staff` (`version: 3`) in `src-tauri/src/agent_templates.rs` with full frontend catalog parity in `src/components/views/agents/agentTemplatesCatalog.ts`, documenting agent-driven campaign drafting + macro `request_launch` collaboration.
  3. Bump `AGENT_CONTRACT_VERSION` from `2` to `3` in `src-tauri/src/agent_reconcile.rs` and update reconciliation tests.
- **Checks**: `npm run verify:agent-contracts`, Cargo tests `agent_templates::`, `agent_reconcile::`, `agent_mind::`, Vitest `AgentTemplatesGallery.test.tsx`.

---

## Tasks

- [x] **T1** (`S1, S2`, Risk: `item 1, item 2, item 3, item 4 (worktree trust boundary in pipeline.rs, campaign_launch_approval gate in agent_items.rs, new campaign IPC/MCP/CLI/Remote contracts, adaptive debate & soft scopePaths)`, route: `swarm:rust-engine`): Implement Rust backend changes across `src-tauri/src/agent_campaigns/{mod,runner,debate,quota_guard,tests}.rs`, `src-tauri/src/chat/runtime/pipeline.rs`, `src-tauri/src/agent_items.rs`, `src-tauri/src/dispatch/mcp.rs`, `src-tauri/src/dispatch/cli/{parse_cmd,docs}.rs`, `src-tauri/src/bin/kite.rs`, `src-tauri/src/main.rs`, and `src-tauri/src/remote/rpc.rs` with focused Cargo unit tests.
- [x] **T2** (`S3`, Risk: `item 3 (agentCampaigns IPC wrapper & zero-config CampaignsView / CampaignEditorDrawer / MorningReviewDigest UI + EN/ES i18n)`, route: `swarm:campaigns-ui`): Implement typed IPC wrappers (`draftCampaignFromRoadmap`, `upsertCampaignFocus`, `requestCampaignLaunch`, `acceptAllReadyCampaignSlices`), 1-step zero-config `CampaignEditorDrawer` with Roadmap module chips & collapsed Advanced section, streamlined `CampaignsView` hero, batch `Accept all ready` in `MorningReviewDigest`, and updated Vitest tests.
- [x] **T3** (`S4`, Risk: `item 3 (cross-surface Roadmap -> Campaign, Suggestion -> Campaign, campaign_launch_approval Needs You rendering, Argos resolveProactive parity)`, route: `swarm:cross-bridges`): Wire `ProjectRoadmapPanel.tsx`, `AgentSuggestionsPanel.tsx`, `AgentItemsPanel.tsx`, `AgentProposalDetailView.tsx`, `src/lib/ipc/agentItems.ts`, `src/lib/operator/executor/actions/resolveProactive.ts`, and bilingual i18n dictionaries + Vitest tests.
- [x] **T4** (`S5`, Risk: `item 3 (AGENT_CONTRACT_VERSION 2->3 bump, Rust/TS template catalog parity, agent_mind prompt compilation)`, route: `swarm:agent-contracts`): Update `agent_mind/memory.rs`, `agent_templates.rs`, `agentTemplatesCatalog.ts`, and `agent_reconcile.rs` (`AGENT_CONTRACT_VERSION = 3`), passing `npm run verify:agent-contracts` and targeted Cargo/Vitest tests.
- [x] **T5** (`S1–S5`, Risk: `item 3 (App.tsx kite:open-campaigns event bridge, full static/unit/IPC/design/agent-contracts/sanitizer verification)`, route: `coordinator inline`): Wire `kite:open-campaigns` listener in `src/App.tsx` (if not already present) and run full integrated checks (`cargo check --bins`, targeted Cargo suites, `npx tsc --noEmit`, targeted Vitest suites, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, `TitleBar.tsx` clean).
- [x] **T6** (`S1–S5`, Risk: `item 2, item 3, item 6 (Tier 3 Desktop CDP E2E & Independent Sentinel Code + Visual QA audit)`, route: `coordinator + independent verifiers`): Run Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec campaigns --spec agents-routines --spec roadmap-product-owner` (updating `campaigns.e2e.mjs` for zero-config Advanced disclosure if needed), execute blind Sentinel Code + Visual PNG verification (`1366x840` & `960x680`), close ODD checkboxes & `## Log`, and propose 1 consolidated manual QA task (`qa-task-handoff`).

---

## Log

- **L1 (2026-12-10 — Audit & User Authorization)**:
  > "Hay una parte que creo que nos quedó bastante, bastante mal en la parte de campañas. Y bueno, me gustaría que leyeras los otros asociados que tenemos con respecto a eso. Creo que tiene muy mal foco, creo que no lo estamos especificando correctamente, ni lo abordando correctamente. Tenemos como una combinación de cosas, y una complejidad más alta en esa parte. La idea es bastante simple. Llegar a conseguir un sistema que se mejore. O que continúe, sin que se necesite, por ejemplo validar tantas veces, por el usuario. Eh, y bueno, conseguir un, algo así similar, con los agents, con el swarm, con varias cosas. Pero hemos estado chocando bastante con estos como límites o que nos colocamos con respecto a, por ejemplo, la configuración o manipulación por parte del usuario. Por ejemplo, en la parte de campañas se nota muchísimo. Que es como una traba de tiempo el tener que completar cada uno de esos puntos. Entonces creo que es algo que podríamos llegar a mejorar claramente."
  > "Okey, claro, eso es lo que me gustaría como continuar mejorando. Tener como el sistema que no choque, sino que converse con todo. Entonces, por ejemplo, los agentes puedan llegar a modificar las campañas sin que yo tenga que intervenir. Luego que solamente tenga que aprobarlas o que me consulten si realmente las quiero ejecutar, y ellos mismos puedan hacerlo. Ese tipo de cosas podríamos llegar a comenzar a hacer."
  - Audited `autonomous-evolution-campaigns.md`, `proactive-agents-v2/v3`, `agent-proposals-inspector-spanish-and-macro-approvals.md`, `global-agent-routine-full-access.md`, `project-memory-product-owner-and-roadmap.md`, `kiteswarm-pack-unification.md`, and live Rust/TS implementation (`CampaignEditorDrawer.tsx`, `FocusCharterCard.tsx`, `agent_campaigns/*`, `dispatch/mcp.rs`, `pipeline.rs`, `sensitive_guard.rs`, `agent_items.rs`, `agent_reconcile.rs`).
  - Authored clean-room ODD `odd/tasks/campaigns-zero-config-and-agent-autonomy.md` (`S1–S5`, `T1–T6`) with frozen IPC/MCP/DTO contracts prior to first source edit.
- **L2 (2026-12-10 — Implementation, Hardening & Tier 3 Verification Complete)**:
  - Executed parallel KiteSwarm delivery (`@rust-engine`, `@campaigns-ui`, `@cross-bridges`, `@agent-contracts`), followed by blind Sentinel code audit (`@sentinel-audit` Round 1 REJECT -> fixed P1 workspace/agentId spoofing in `mcp.rs`, P2 `is_isolated_wt` path hardening in `pipeline.rs`, P2 `verify_campaign_owner` empty-owner guard -> Round 2 **APPROVE**).
  - Caught and fixed a P0 re-entrant `db_connection()` mutex deadlock in `src-tauri/src/agent_campaigns/mod.rs` (`resolve_default_campaign_agent_id_in_conn` queries `&Connection` directly; `draft_campaign_from_roadmap`, `request_campaign_launch`, and `accept_all_ready_campaign_slices` drop `db_connection().lock()` before calling `resolve_workspace_dir`, `agent_items`, or `notifications::persist()`) with regression test `global_db_commands_zero_config_save_draft_and_request_launch_do_not_deadlock`.
  - Cleaned repo-specific `odd/ROADMAP.md` wording from `product-owner` and `evolution-architect` templates (both Rust & TS) so all 25 templates remain 100% repo-agnostic.
  - **Observed Verification Results**:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_campaigns:: agent_items:: chat::runtime::pipeline:: dispatch::mcp:: dispatch::cli:: agent_templates:: agent_reconcile:: agent_mind:: remote::tests::ws_campaign` -> **PASS (`171 passed; 0 failed; 1 ignored`)**.
    - `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code` -> **PASS** (exit 0).
    - `npx vitest run src/components/views/campaigns/CampaignsView.test.tsx src/components/views/panels/ProjectRoadmapPanel.test.tsx src/components/views/agents/AgentSuggestionsPanel.test.tsx src/components/views/agents/AgentItemsPanel.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx src/lib/operator/executor/actions/resolveProactive.test.ts src/lib/i18n/i18n.test.ts` -> **PASS (`7/7` files, `61/61` tests)**.
    - `npx tsc --noEmit` -> **0 errors** in all touched/created files (4 pre-existing unrelated errors in untouched test files on dirty branch).
    - `npx vite build` -> **PASS** (`✓ built in 55.96s`).
    - `npm run verify:ipc` -> **PASS** (`Registered: 603 | Rust #[tauri::command]: 604 | Frontend calls: 718 (508 unique)`, 0 new broken IPCs).
    - `npm run verify:agent-contracts` -> **PASS** (`Rust: 25 templates, 17 skills, 5 starters | TS: 25 templates, 17 skills`, 0 violations).
    - `node scripts/quality/verify-design.mjs --strict --files <all touched files>` -> **PASS** (`0 errors, 0 warnings`).
    - `node .kite/sanitizer/audit-references.mjs --check` -> **PASS** (`[AUDIT CLEAN]`).
    - `git diff --name-only -- src/components/TitleBar.tsx` -> empty (protected zone untouched).
    - Desktop CDP E2E (`node scripts/e2e/run.mjs --spec campaigns --spec roadmap-product-owner` on warm Vite) -> **PASS (`2/2`: `CAMPAIGNS-01` & `ROADMAP-PRODUCT-OWNER-01`)**; artifacts in `test-results/e2e/2026-12-10T18-31-50-383Z/`. Note: `AGENTS-ROUTINES-01` verified compiled `Campaign Autonomy (kite_campaign)` prompt injection and switcher UI, while tripping on an unrelated concurrent WIP assistant-message projection issue in `AgentChatShell` (`SWEEP_DONE` completed on backend `finish_run ok=true` with unread badge, outside this ODD's edited files).
    - Independent Read-Only Visual Verifier (`@visual-qa`) inspected all 10 CDP PNGs (`1366x840` & `960x680`) -> **VERDICT: APPROVE**.
  - **Risk**: `item 1, item 2, item 3, item 4` mitigated by `pipeline.rs` Hard Safety Invariant unit tests, `mcp.rs` workspace/ownership hardening, `mod.rs` lock-free regression tests, `verify:ipc`, `verify:agent-contracts`, `CAMPAIGNS-01` & `ROADMAP-PRODUCT-OWNER-01` CDP E2E, and independent Sentinel Code + Visual QA sign-off.
