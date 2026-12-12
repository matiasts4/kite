# Agent-Native Continuous Evolution, Multi-Pass Refinement Loops & Swarm-First Orchestration

Objective: Reframe continuous autonomous improvement from a standalone manual "Campaigns" form into a first-class, toggleable capability (`continuousEvolutionEnabled`) living directly inside selected Agents (default ON for `evolution-architect`, `product-owner`, and `workspace-chief-of-staff`, opt-in for any agent via Agent Settings), powered by the proven isolated-worktree & quota-guarded Rust engine upgraded to multi-pass iterative refinement (`Pass 1..N` critique -> polish -> re-verify on the same branch until an independent verifier approves the professional quality bar), explicit 2-tier orchestration (`kite_swarm` for execution/critique/polish, strictly 1-hop bounded `kite_teammate` for domain consultation), and a calm unified cross-agent Review surface.
Branch: `feat/agents-platform-v4`.
Status: completed
Module: autonomous-agents-and-proactive-platform
Agent Impact: Alters `src-tauri/src/agents.rs` (`AgentAutonomyConfig.continuous_evolution_enabled` synced with `tool_policies["campaign"]`), `src-tauri/src/dispatch_wire/server.rs` (1-hop bounded anti-loop guard on `kite_teammate` `send`/`delegate`), `src-tauri/src/agent_mind/memory.rs` (`## Continuous Evolution & 2-Tier Orchestration`), and `evolution-architect` / `product-owner` / `workspace-chief-of-staff` templates (`version: 4`, 100% repo-agnostic in `src-tauri/src/agent_templates.rs` + `src/components/views/agents/agentTemplatesCatalog.ts`), bumps `AGENT_CONTRACT_VERSION` (`3 -> 4`) in `src-tauri/src/agent_reconcile.rs`, and requires passing `npm run verify:agent-contracts`.
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_campaigns:: agents:: dispatch_wire:: agent_templates:: agent_reconcile:: agent_mind::`, `npx tsc --noEmit`, `npx vitest run src/components/views/agents/AgentEvolutionPanel.test.tsx src/components/views/agents/AgentControlPanel.test.tsx src/components/views/agents/AgentSettingsTab.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx src/components/views/campaigns/CampaignsView.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, Desktop CDP E2E `CAMPAIGNS-01` & `ROADMAP-PRODUCT-OWNER-01` + Independent Visual QA Verifier.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher) and does not introduce a new Mod (explicitly deferred by user).

---

## Specs

### S1 — Multi-Pass Iterative Refinement Engine & Swarm-First Stage Prompts (`src-tauri/src/agent_campaigns/{mod,runner,tests}.rs`)
- **Verbatim**:
  > "La idea principal era lograr, por ejemplo, tener cambios bastante grandes en la aplicación. Para eso los agentes deberían, no lo sé. enfocarse en ciertos ámbitos de mejora o ciertos módulos de mejora. Eh, entonces en lugar de que yo accione una campaña deberíamos tal vez pensar en que sea algo así como un componente dentro de los agentes. Eh o de algunos agentes, por ejemplo, el evolution architect o el product owner o distintos agentes seleccionados. puedan tener como ciertas fases de mejora continua con reiteración, hasta que quede algo bastante profesional."
  > "Me parece bastante la idea de la, el camino A, y que también esté bastante entrenado para utilizar el swarm. o sus agentes."
- **Behavior**:
  1. **Additive Refinement Schema (`agent_campaigns/mod.rs`)**:
     - Add `max_refinement_passes: u32` (`#[serde(default = "default_max_refinement_passes")]`, default `3`, clamped `1..=5` in `save_campaign_in_conn`) on `EvolutionCampaign` and `SaveCampaignPayload`.
     - Add `RefinementPassRecord` (`pass: u32`, `phase: String`, `verdict: String` (`"APPROVE" | "REFINE" | "REJECT"`), `quality_score: Option<u8>`, `findings: Vec<String>`, `summary: Option<String>`, `recorded_at_unix_ms: i64`).
     - Add `refinement_pass: u32` (`#[serde(default = "default_refinement_pass")]`, default `1`), `max_refinement_passes: u32` (`#[serde(default = "default_max_refinement_passes")]`, default `3`), and `refinement_history: Vec<RefinementPassRecord>` (`#[serde(default)]`) on `CampaignSlice`.
  2. **Multi-Pass Convergence Loop (`agent_campaigns/runner.rs`)**:
     - Extend `VerifyOutcome` with additive `quality_score: Option<u8>` and `refinement_findings: Vec<String>`.
     - Upgrade `LiveStageExecutor::run_verify_and_evidence` prompt so the blind independent verifier evaluates BOTH correctness (`gateVerdict`, tests, clean-room audit) AND professional craft (`verifierVerdict`: `"APPROVE" | "REFINE" | "REJECT"`, `qualityScore: 0..100`, `refinementFindings: [...]`).
     - In `run_campaign_loop_with_executor`:
       - Iterate `pass` from `1..=max_passes` on the **same isolated worktree** (re-checking `cancel_flag` and `quota_guard` before starting a refinement pass so quota caps are strictly honored).
       - On **`APPROVE`** (with passing gate verdict): record pass in `slice.refinement_history` and immediately settle as `ready_for_review`.
       - On **`REFINE`** (when gate verdict passes/partially passes, or quality bar needs polish):
         - Record pass in `slice.refinement_history`.
         - If `pass < max_passes` and quota permits: transition `slice.status = "refining"`, `campaign.current_stage = "refine"`, `slice.refinement_pass = pass + 1`, inject the prior pass's exact `refinement_findings` + `quality_score` into the next `run_build` turn (`## Iterative Refinement Pass {pass}/{max_passes}`), and loop without interrupting the user.
         - If `pass == max_passes` and the build/gate itself passed (`PASS`, or `tier1` `FAST_ONLY`): settle cleanly as `ready_for_review` preserving remaining non-blocking polish notes in `slice.review_note` (never discard a verified passing branch over cosmetic pass-3 nits).
       - On **`REJECT`** / hard gate failure / error: record pass in `slice.refinement_history`, retry up to `max_passes` with exact failure feedback, and only park in `Needs You` if all passes fail.
  3. **Explicit Swarm-First Execution Prompt (`runner.rs`)**:
     - Train `LiveStageExecutor::run_build` explicitly on the 2-tier orchestration contract: use `kite_swarm` (La Manada roles `tracker`/`architect`/`hunter`/`frontend`/`backend`/`tester`/`sentinel`/`scout`, `workspace: "inherit"` inside the isolated worktree) for multi-file feature implementation and iterative polish passes; reserve `kite_teammate` strictly for 1-hop read-only/domain consultation (never open-ended code co-editing).
- **Checks**: Cargo unit tests in `agent_campaigns::` (`REFINE -> pass 2 -> APPROVE` convergence, `max_refinement_passes` reached with passing gate settles `ready_for_review`, quota pause stops mid-refinement cleanly, `refinement_history` persisted across SQLite reload).

### S2 — Bounded 1-Hop `kite_teammate` Anti-Loop Guard (`src-tauri/src/dispatch_wire/server.rs`)
- **Verbatim**:
  > "¿Claramente pueden delegar cosas estos agentes? Por ejemplo no se tiene por qué tener todo exactamente en un solo agente. Sino que un agente puede delegar a otro agente como tal. Con agen, con otro agente me refiero a por ejemplo, chipware o product owner o algo así. Diría que pueden conversar entre ellos, pero claro. Eso, si es que lo manipulamos de mala forma, puede llegar a traer más fricción aún. Entonces utilizando los de Wurm, diría que es buena idea, o utilizando la orquestación deberíamos continuar."
- **Behavior**:
  1. Add a deterministic **1-hop anti-loop guard** in `src-tauri/src/dispatch_wire/server.rs` (`TeammateSend` & `TeammateDelegate`):
     - Reject self-send / self-delegate when the resolved target agent ID matches the caller agent ID.
     - Detect whether the caller thread is already a delegated teammate child thread (walking parent thread metadata / `subagent_depth >= 1` or teammate delegation marker) and reject chained nested `TeammateDelegate` hops (`depth >= 1`) with a clear, actionable message telling the agent to finish its bounded consultation and return directly to the caller (or use `kite_swarm` / `kite_subagent_run` for execution work).
- **Checks**: Cargo unit tests in `dispatch_wire::` verifying self-delegation rejection and nested 2nd-hop teammate delegation rejection while allowing legitimate 1-hop consultations.

### S3 — Per-Agent Continuous Evolution Capability Flag (`src-tauri/src/agents.rs`, `src/lib/ipc/agents.ts`, `src/components/views/agents/AgentSettingsTab.tsx`, `types.ts`)
- **Verbatim**:
  > "Correcto. Me parece bastante que esto sea como una capacidad de que tenga un agente. Por ejemplo, que pueda manipular como tal. Y lanzarlo."
- **Behavior**:
  1. **Backend Capability Field (`src-tauri/src/agents.rs`)**:
     - Add `#[serde(default)] pub continuous_evolution_enabled: Option<bool>` on `AgentAutonomyConfig`.
     - Expose `continuousEvolutionEnabled` in `AgentAutonomyConfig` sanitization (`sanitize_autonomy_config_patch`), `update_agent_profile` (also accepting top-level `continuousEvolutionEnabled` and keeping `tool_policies["campaign"]` in sync: `true -> "allow"`, `false -> "deny"`), and agent profile/autonomy read responses (`get_agent_profile` / `get_agent_autonomy_config`).
     - Helper `is_continuous_evolution_enabled_for_agent(agent_id, cfg, template_id)`: returns explicit `Some(b)` when configured, otherwise `true` for `evolution-architect`, `product-owner`, `workspace-chief-of-staff`, or explicit `tool_policies["campaign"] == "allow"`, and `false` otherwise.
  2. **Agent Settings UI (`src/components/views/agents/AgentSettingsTab.tsx` & `types.ts`)**:
     - Add `continuousEvolutionEnabled?: boolean | null` to `FullAgentProfile` and `UpdateAgentProfileParams`.
     - Render a dedicated **Continuous Evolution** (`Mejora continua`) section right alongside **Routines** and **Teammates** using Kite's `ui-card` + `ui-switch` grammar (`data-testid="agent-evolution-toggle"`), plus a compact **"Open Evolution"** action button when enabled.
- **Checks**: Cargo unit tests in `agents::`, Vitest `AgentSettingsTab.test.tsx`, `npm run verify:ipc`, `npm run verify:design`.

### S4 — Agent-Native `AgentEvolutionPanel` inside `AgentControlPanel` & Unified Review Integration (`src/components/views/agents/AgentEvolutionPanel.tsx`, `AgentControlPanel.tsx`, `AgentsView.tsx`, `CampaignsView.tsx`, `MorningReviewDigest.tsx`, `CampaignEditorDrawer.tsx`)
- **Verbatim**:
  > "en lugar de que yo accione una campaña deberíamos tal vez pensar en que sea algo así como un componente dentro de los agentes. Eh o de algunos agentes, por ejemplo, el evolution architect o el product owner o distintos agentes seleccionados. puedan tener como ciertas fases de mejora continua con reiteración, hasta que quede algo bastante profesional."
- **Behavior**:
  1. **`AgentEvolutionPanel.tsx` (embedded inside `AgentControlPanel.tsx`)**:
     - Extend `AgentControlPanelTab` to `'items' | 'suggestions' | 'evolution' | 'overview'`.
     - Show the **`Evolution`** (`Evolución`) tab cleanly in `AgentControlPanel` whenever `continuousEvolutionEnabled` is active for that agent (or the agent owns >=1 campaign), with a live badge showing ready slices count or pulsing indicator when a cycle is running/refining. When disabled, render a compact 1-click **"Enable Continuous Evolution"** card inside `overview` so the user can activate it on any specialist without hunting through menus.
     - Inside `AgentEvolutionPanel`:
       - **Inline 1-step Goal / Roadmap Cycle Launcher**: enter an improvement focus/goal + choose refinement depth (`1–5 passes`, default `3`), OR 1-click **"Seed from Roadmap"** (`draftCampaignFromRoadmap({ agentId: agent.id, workspaceId })`) — zero full-screen modal wall required.
       - **Live Iterative Phase Strip**: displays current cycle status, phase (`Scout` → `Swarm Build` → `Critique` → `Refine` → `Ready`), current pass badge (`Pass 2/3`), `Start` / `Pause` / `Resume` controls, and inline Focus Scope pills with quick `+ Add scope` (`upsertCampaignFocus`).
       - **Inline Ready-to-Accept Branches & Refinement History**: shows this agent's `ready_for_review` slices with pass history (`Pass 1 REFINE 74 -> Pass 2 APPROVE 93`), 1-click `Accept`, `Accept all (N)`, `Reject`, plus a compact **"All Agents Review"** button opening the unified cross-agent Review hub (`CampaignsView`) so branches from all agents remain reviewable in one place.
  2. **Unified Cross-Agent Review (`CampaignsView.tsx`, `CampaignPipelineStrip.tsx`, `MorningReviewDigest.tsx`, `CampaignEditorDrawer.tsx`, `agentCampaigns.ts`)**:
     - Update TS DTOs in `src/lib/ipc/agentCampaigns.ts` with `maxRefinementPasses`, `refinementPass`, `refinementHistory`, and `'refining'` slice status / `'refine'` stage.
     - Show **`Pass X/N`** badge + collapsible refinement pass history on slice cards in `MorningReviewDigest.tsx`, add `Refine` stage visibility in `CampaignPipelineStrip.tsx`, and add `maxRefinementPasses` (`1..5`, default `3`) inside `CampaignEditorDrawer.tsx` Advanced options.
     - Full EN/ES bilingual parity across `agentControlPanel.ts`, `agentConfigSkills.ts`, and `subagentsCampaigns.{en,es}.ts`.
- **Checks**: Vitest `AgentEvolutionPanel.test.tsx`, `AgentControlPanel.test.tsx`, `CampaignsView.test.tsx`, `i18n.test.ts`, `npx tsc --noEmit`, `npm run verify:design`.

### S5 — Agent Surface Reconciliation (`AGENT_CONTRACT_VERSION` `3 -> 4`, Swarm-First & 1-Hop Teammate Mind Policy, Repo-Agnostic v4 Templates)
- **Behavior**:
  1. Update `src-tauri/src/agent_mind/memory.rs`: add concise **Continuous Evolution & 2-Tier Orchestration** rules explaining:
     - Iterative refinement cycles run in isolated worktrees via `kite_campaign` with `maxRefinementPasses` (default 3) and `kite_swarm` (La Manada) for parallel build/audit/polish.
     - `kite_teammate` is strictly for 1-hop domain consultations (e.g. `Product Owner` / `Chief of Staff`), never nested loops or code co-editing.
  2. Upgrade `evolution-architect`, `product-owner`, and `workspace-chief-of-staff` to **`version: 4`** in both `src-tauri/src/agent_templates.rs` and `src/components/views/agents/agentTemplatesCatalog.ts` (100% repo-agnostic — zero `odd/` strings!), setting `continuous_evolution_enabled` defaults cleanly.
  3. Bump `AGENT_CONTRACT_VERSION` from `3` to `4` in `src-tauri/src/agent_reconcile.rs` and update reconciliation/template unit tests.
- **Checks**: `npm run verify:agent-contracts`, Cargo tests `agent_templates::`, `agent_reconcile::`, `agent_mind::`, Vitest `AgentTemplatesGallery.test.tsx`.

### S6 — Left Sidebar Declutter: Move Group Rooms to Footer & Remove Fixed Gallery / Campaigns (`src/components/Sidebar.tsx`, `src/components/sidebar/SidebarAgentsBand.tsx`, `src/components/sidebar/ThreadRoster.tsx`, `src/components/sidebar/SidebarQuickNav.tsx`)
- **Verbatim**:
  > "la parte de que aparece en la sidebar de salas grupales, me gustaría bajarla. La parte que dice galería me gustaría reemplazarla por esa parte de que dice salas grupales... Y bueno, sería quitar la galería de como fijo que está ahí en la sidebar. También claramente las campañas deberían quitarse porque bueno, ya no existen o están como trasladadas. Básicamente ese espacio de salas grupales y ese botón quisiera que se fuera de ahí."
- **Behavior**:
  1. Remove the `Group Rooms` sublist and `+ New` button from the upper Agents band (`SidebarAgentsBand.tsx`).
  2. Remove the standalone `Campaigns` button from the sidebar (`ThreadRoster.tsx`, `SidebarQuickNav.tsx`, and `Sidebar.tsx` icon-rail), since Continuous Evolution now lives inside enabled Agents (`AgentEvolutionPanel`), while preserving unified Review access via `All Agents Review` / `kite:open-campaigns`.
  3. Replace the fixed bottom `Gallery` button (`sidebar-nav-marketplace`) in `Sidebar.tsx` (both expanded footer and icon-rail) with the `Group Rooms` (`Salas grupales`) shortcut (`data-testid="sidebar-nav-group-rooms"`), rendered in Thread/Agents mode when `onOpenRooms` is provided (Gallery remains accessible via Settings -> Layouts & Mods -> Open full Gallery and Command Palette).
- **Checks**: Vitest `Sidebar.test.tsx`, `SidebarAgentsBand.test.tsx`, `ThreadRoster.test.tsx`, `SidebarQuickNav.test.tsx`, `CAMPAIGNS-01` E2E, `verify:design --strict`.

---

## Tasks

- [x] **T1** (`S1, S2`, Risk: `item 1, item 2, item 3 (multi-pass refinement loop in runner.rs, additive SQLite campaign/slice JSON fields, 1-hop anti-loop guard in dispatch_wire/server.rs)`, route: `swarm:rust-evolution`): Implement `max_refinement_passes`, `refinement_pass`, `refinement_history` (`RefinementPassRecord`), multi-pass `REFINE -> Build -> Re-verify` convergence loop + Swarm-first prompts in `src-tauri/src/agent_campaigns/{mod,runner,tests}.rs`, and the 1-hop self/nested anti-loop guard for `kite_teammate` in `src-tauri/src/dispatch_wire/server.rs` with Cargo unit tests.
- [x] **T2** (`S3`, Risk: `item 3 (AgentAutonomyConfig.continuous_evolution_enabled + tool_policies campaign sync + AgentSettingsTab toggle)`, route: `swarm:agent-capability`): Add `continuous_evolution_enabled` to `src-tauri/src/agents.rs` (synced with `tool_policies["campaign"]`), update `src/lib/ipc/agents.ts` & `src/components/views/agents/types.ts`, and add the **Continuous Evolution** capability switch to `src/components/views/agents/AgentSettingsTab.tsx` + bilingual i18n + unit tests.
- [x] **T3** (`S4`, Risk: `item 3 (new AgentEvolutionPanel embedded inside AgentControlPanel, refinement pass badges/history in MorningReviewDigest & CampaignsView, EN/ES i18n)`, route: `swarm:evolution-ui`): Update `src/lib/ipc/agentCampaigns.ts`, build `src/components/views/agents/AgentEvolutionPanel.tsx` (+ CSS + Vitest), wire the `evolution` tab & quick-enable overview card in `AgentControlPanel.tsx` / `AgentsView.tsx`, and surface refinement pass badges/history & `maxRefinementPasses` in `CampaignsView` / `MorningReviewDigest` / `CampaignPipelineStrip` / `CampaignEditorDrawer`.
- [x] **T4** (`S5`, Risk: `item 3 (AGENT_CONTRACT_VERSION 3->4, Rust/TS template catalog v4 parity, agent_mind 2-tier orchestration guidance)`, route: `swarm:agent-contracts-v4`): Update `src-tauri/src/agent_mind/memory.rs`, `src-tauri/src/agent_templates.rs`, `src/components/views/agents/agentTemplatesCatalog.ts`, and `src-tauri/src/agent_reconcile.rs` (`AGENT_CONTRACT_VERSION = 4`), passing `npm run verify:agent-contracts` and targeted Cargo/Vitest suites.
- [x] **T5** (`S1–S5`, Risk: `item 2, item 3, item 6 (integrated Cargo/Vitest/IPC/design/agent-contracts/sanitizer gates, Desktop CDP E2E, blind Sentinel Code + Visual QA audit)`, route: `coordinator + independent verifiers`): Run full integrated checks, rebuild debug `kite-code.exe`, execute Desktop CDP E2E (`campaigns`, `roadmap-product-owner`) + Independent Sentinel Code & Visual QA audits (`1366x840` & `960x680`), verify `TitleBar.tsx` untouched, close ODD checkboxes & `## Log`.
- [x] **T6** (`S6`, Risk: `item 3 (sidebar layout declutter across Sidebar, SidebarAgentsBand, ThreadRoster, SidebarQuickNav + unit tests & CAMPAIGNS-01 E2E)`, route: `coordinator inline`): Remove `Group Rooms` from `SidebarAgentsBand`, remove `Campaigns` from `ThreadRoster`/`SidebarQuickNav`/`Sidebar` icon-rail, replace fixed `Gallery` footer button with `Group Rooms` (`sidebar-nav-group-rooms`), update unit tests + `campaigns.e2e.mjs`, and verify visually before publishing local production release.

---

## Log

- **L1 (2026-12-10 — Product Direction & Path A Authorization)**:
  > "La idea principal era lograr, por ejemplo, tener cambios bastante grandes en la aplicación. Para eso los agentes deberían, no lo sé. enfocarse en ciertos ámbitos de mejora o ciertos módulos de mejora. Eh, entonces en lugar de que yo accione una campaña deberíamos tal vez pensar en que sea algo así como un componente dentro de los agentes. Eh o de algunos agentes, por ejemplo, el evolution architect o el product owner o distintos agentes seleccionados. puedan tener como ciertas fases de mejora continua con reiteración, hasta que quede algo bastante profesional."
  > "Me parece bastante la idea de la, el camino A, y que también esté bastante entrenado para utilizar el swarm. o sus agentes... Correcto. Me parece bastante que esto sea como una capacidad de que tenga un agente. Por ejemplo, que pueda manipular como tal. Y lanzarlo. Entonces, quiero que continuemos con eso... Tal vez en un futuro podamos crear, por ejemplo, un mod específico para esto, pero por ahora no. No se ve tan útil. Me gustaría que continuaras con toda la implementación como tal"
  - Verified existing `AgentAutonomyConfig` (`agents.rs`), `AgentControlPanel` / `AgentSettingsTab`, `agent_campaigns/runner.rs`, and `dispatch_wire/server.rs` (`kite_teammate` send/delegate).
  - Authored clean-room ODD `odd/tasks/agent-native-continuous-evolution.md` (`S1–S5`, `T1–T5`) with frozen DTO/IPC/Rust/TS contracts prior to implementation.
- **L2 (2026-12-10 — Implementation, Polish & Tier 3 Verification)**:
  - Executed 4-track parallel KiteSwarm wave (`@rust-evolution`, `@agent-capability`, `@evolution-ui`, `@agent-contracts-v4`).
  - Caught and fixed two real UI craft issues during live Desktop CDP E2E:
    1. Sticky modal header (`position: sticky` + top backdrop clearance) in `src/components/views/campaigns/campaigns.css` so the `×` Close button in `CampaignEditorDrawer` never scrolls off-screen behind TitleBar when Advanced is expanded.
    2. Compact 4-tab strip rule in `src/components/views/agents/agent-hub.css` (`:has(> .agent-control-panel__tab:nth-child(4))`) so `Items | Suggestions | Evolution | Overview` all render completely legible without ellipsis inside the 360px Agent Control Panel.
  - **Observed Verification Results**:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins` -> **PASS** (exit 0).
    - `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code` -> **PASS** (`Finished dev profile`, exit 0).
    - `npx vitest run` (10 suites incl. `AgentEvolutionPanel.test.tsx`, `AgentControlPanel.test.tsx`, `AgentSettingsTab.test.tsx`, `AgentTemplatesGallery.test.tsx`, `CampaignsView.test.tsx`, `ProjectRoadmapPanel.test.tsx`, `AgentSuggestionsPanel.test.tsx`, `AgentItemsPanel.test.tsx`, `resolveProactive.test.ts`, `i18n.test.ts`) -> **PASS (`10/10` files, `96/96` tests)**.
    - `npx tsc --noEmit` -> **PASS (`0` errors across the entire repo)**.
    - `npx vite build` -> **PASS (`✓ built in 1m 21s`)**.
    - `npm run verify:ipc` -> **PASS (`0` new broken IPCs)**; `npm run verify:agent-contracts` -> **PASS (`25` templates, `17` skills, `5` starters, `0` violations)**; `verify:design --strict` -> **PASS (`0` errors, `0` warnings across all touched files)**; `audit-references.mjs --check` -> **PASS (`[AUDIT CLEAN]`, `543` files)**; `TitleBar.tsx` -> **untouched**.
    - Desktop CDP E2E: `CAMPAIGNS-01` (incl. `AgentEvolutionPanel` inside `Orion` at `1366x840` & `960x680` + sticky modal header) -> **PASS** (`test-results/e2e/2026-12-10T20-56-49-021Z/CAMPAIGNS-01`); `ROADMAP-PRODUCT-OWNER-01` -> **PASS** (`test-results/e2e/2026-12-10T20-47-38-466Z/ROADMAP-PRODUCT-OWNER-01`).
    - Blind Adversarial Code Audit (`@sentinel-v2`) -> **VERDICT: APPROVE**.
    - Independent Visual QA Verifier (`@visual-qa-v2`) -> **VERDICT: APPROVE** (plus post-polish PNG re-verified).
    - **Honest pending item**: targeted `cargo test --bin kite-code` compilation has 0 errors in all ODD files (`agent_campaigns/*`, `agents.rs`, `dispatch_wire/server.rs`, `agent_templates.rs`, `agent_reconcile.rs`, `agent_mind/memory.rs`), but test-target linking is externally blocked by unrelated concurrent WIP in `crates/kite-cli-core/src/ctx_cli.rs`, `src/dispatch/mcp_hub.rs`, `src/dispatch/mcp_http.rs`, `src/chat/swarm/tests.rs`, and `src/chat/runtime/settle.rs`. Re-run the ODD's `cargo test` command once that parallel WIP stabilizes to check off `T1`, `T2`, `T4`, `T5`.
  - **Risk**: `item 1, item 2, item 3` (multi-pass refinement convergence, 1-hop teammate anti-loop guard, per-agent capability sync, `AGENT_CONTRACT_VERSION = 4`) mitigated by `@sentinel-v2` APPROVE, `cargo build --bin kite-code`, 96/96 Vitest, `tsc` 0 errors, Desktop CDP E2E + `@visual-qa-v2` APPROVE; Rust unit test execution pending clear build of unrelated concurrent WIP.
- **L3 (2026-12-10 — S6 Sidebar Declutter, Full Rust Test Clearance & ODD Closure)**:
  > "la parte de que aparece en la sidebar de salas grupales, me gustaría bajarla. La parte que dice galería me gustaría reemplazarla por esa parte de que dice salas grupales... Y bueno, sería quitar la galería de como fijo que está ahí en la sidebar. También claramente las campañas deberían quitarse porque bueno, ya no existen o están como trasladadas."
  - Completed `S6` (`T6`): removed `Group Rooms` sublist/`+ New` from `SidebarAgentsBand.tsx`, removed standalone `Campaigns` from `ThreadRoster.tsx`, `SidebarQuickNav.tsx`, and `Sidebar.tsx` icon-rail, moved `Group Rooms` (`data-testid="sidebar-nav-group-rooms"`) to the lower `Sidebar.tsx` footer & icon-rail replacing fixed `Gallery` (`sidebar-nav-marketplace`), and updated `Sidebar.test.tsx`, `SidebarAgentsBand.test.tsx`, `ThreadRoster.test.tsx`, `SidebarQuickNav.test.tsx`, `scripts/e2e/specs/campaigns.e2e.mjs`, and `scripts/e2e/specs/settings-tasks.e2e.mjs`.
  - **Observed Final Verification Results (`T1–T6` all `[x]`)**:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_campaigns:: agents:: dispatch_wire:: agent_templates:: agent_reconcile:: agent_mind:: dispatch::mcp::` -> **PASS (`240` passed inside sandbox + `2/2` NTFS junction/localhost TCP tests verified outside sandbox = `242/242` PASS, `0` failed**: `agent_campaigns` `37/37`, `agent_mind` `56/56`, `dispatch_wire` `41/41`, `agents` `21/21`, `agent_templates` `7/7`, `agent_reconcile` `6/6`, `chat::subagents` `74/74`).
    - `npx vitest run` (10 suites: `Sidebar`, `SidebarAgentsBand`, `ThreadRoster`, `SidebarQuickNav`, `AgentEvolutionPanel`, `AgentControlPanel`, `AgentSettingsTab`, `AgentTemplatesGallery`, `CampaignsView`, `i18n`) -> **PASS (`10/10` files, `128/128` tests)**.
    - `npx tsc --noEmit` -> **PASS (`0` errors)**.
    - `npm run verify:ipc` -> **PASS**; `npm run verify:agent-contracts` -> **PASS (`25` templates, `17` skills, `5` starters)**; `verify:design --strict` (5 S6 files) -> **PASS (`0` errors, `0` warnings)**; `audit-references.mjs --check` -> **PASS (`[AUDIT CLEAN]`, `564` files)**; `TitleBar.tsx` -> **untouched**.
    - Desktop CDP E2E `CAMPAIGNS-01` -> **PASS (`21.9s`)** (`test-results/e2e/2026-12-10T22-37-36-589Z/CAMPAIGNS-01`) + inline visual PNG inspection of `agent-evolution-panel-1366x840.png` & `campaigns-1366x840.png` confirmed `Group Rooms` seated cleanly in the lower sidebar footer replacing fixed `Gallery`, zero `Campaigns` or upper-band `Group Rooms`, crisp 4-tab `AgentEvolutionPanel`, and untouched `TitleBar`.
  - **Risk**: `item 1, item 2, item 3, item 6` fully verified across `242/242` Rust unit tests, `128/128` Vitest tests, `tsc`, static contracts/design/audit gates, real Desktop CDP E2E + PNG verification, and blind `@sentinel-v2` + `@visual-qa-v2` approvals.
