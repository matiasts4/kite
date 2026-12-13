# Agents v5 — Act-First Autonomy, Unified Triage Inbox & Learning Loop

Objective: Transform Kite's autonomous agents and routines from passive read-only suggestion generators into an act-first, outcome-driven platform: routines and agents execute reversible improvements directly in isolated git worktrees (locally or on a paired Remote Node), clean checks auto-archive silently with zero chat clutter, all cross-agent outputs converge into one unified Triage & Decisions Inbox with side-by-side diff review, and agents continuously learn through a shared user model, self-patching skills, earned trust, and hard budgets.
Status: proposed (consolidated Macro-Wave 1). Branch: to be cut from clean `feat/linux-port-and-remote-nodes` / `main` checkpoint. Delivery: `ask-on-risk`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agents::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_mind::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code routines::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_campaigns::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_suggestions::`, `npx vitest run src/components/views/agents/ src/components/views/RoutinesView`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: yes — removes read-only proposal contradiction from `agent_mind/memory.rs` under `fullAccess`, upgrades `routines.rs` default execution to worktree-staged act-first runs with watermarked silent heartbeats, adds new compiled prompt sections (Intent Backlog, Heartbeat Checklist, Shared User Profile), adds trust-ladder and budget fields on agents/routines, updates bundled templates (`argos`, `evolution-architect`, `git-steward`, `spec-keeper`, `verifier`) + frontend catalog parity, bumps `AGENT_CONTRACT_VERSION` with 3-way reconciliation and Doctor rules, and requires `npm run verify:agent-contracts`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

---

## Specs

> Consolidated Macro-Wave 1 specification combining the 2026-12-12 autonomy blueprint and the 2026-12-13 builder product review (`## Log` L1–L3). Public spec stays 100% clean-room; internal UX benchmark notes live in `.kite/tasks/agent-ux-industry-benchmark.md` (gitignored). Items marked **Assumption** can be tuned before task execution starts.

- **S1 — Act-First Autonomy & Removal of Read-Only Suggestion Friction (`agent_mind/memory.rs`, `agent_suggestions.rs`, `agent_templates.rs`, `routines.rs`)**:
  - Verbatim:
    > "la parte de las sugerencias, toda esa parte de decisiones y mejoras, debería poder hacerlas por sí sola. No consultarme las mejoras. La parte de las sugerencias, em las noto muy ambiguas. Muy específicas. No me aportan mucho valor realmente."
  - Behavior:
    - Eliminate the prompt contradiction in `render_proactive_initiative_contract` (`agent_mind/memory.rs:625-635`): when effective autonomy resolves to `fullAccess` (with checkpoint/Undo or isolated worktree), `proactive` and `autonomous` agents act directly on reversible in-scope improvements within budget instead of being told *"file edits, commits, or multi-step mutations require explicit builder approval or an accepted routine/suggestion"*.
    - Upgrade recurring automations (`routines.rs`) from read-only `look_around` text reporters to **Execute & Stage in Worktree** by default (`isolation: "worktree"`, optional `targetNodeId` when Remote Nodes Wave 3 lands): the automation inspects, implements the concrete reversible fix/improvement in its isolated worktree, runs scoped verification checks, and:
      - If nothing actionable is found → **silently auto-archives** (`HEARTBEAT_OK`), leaving zero unread badges, zero visible chat threads, and zero `Learning Review` triggers.
      - If a verified diff/branch is produced → publishes one structured **Ready to Review** artifact (branch, diff stat, check results, concise outcome summary with exact touched paths).
      - Only escalates to **Decisions (`Needs You`)** when hitting an irreversible gate (push, merge to protected branch, release, delete) or a genuine product/architecture fork exceeding the act-first mandate budget (>400 lines / multi-task).
    - Keep an explicit `Audit Only` mode for intentionally read-only checks, and fix `build_look_around_instruction_suffix` so evidence is always concrete (never vague path-stripped prose).
  - Checks: `agent_mind::` tests confirming `fullAccess` + `proactive` contains zero read-only edit prohibition; `routines::` tests for worktree-staged artifact emission, silent auto-archive on `HEARTBEAT_OK`, and zero false `Learning Review` spawns on routine boilerplate.

- **S2 — Watermarked Silent Heartbeat (`routines.rs`, `agent_mind/home.rs`)**:
  - Verbatim:
    > "que los agentes tengan como la intención de hacer cosas."
  - Behavior:
    - Replace raw item-count prechecks with deterministic content watermarking (hashing active pending item IDs + `updatedAt`, dirty/commit SHA, and open mandate state). If the watermark has not changed since the last tick, the zero-token precheck skips without spawning an LLM turn.
    - When a heartbeat wakes and concludes `HEARTBEAT_OK`, the backend drops/archives the ephemeral run cleanly and notifies the UI cache so raw protocol tokens never surface as chat bubbles or unread threads.
    - Per-topic cooldowns prevent repeating the same finding after dismissal or completion.
  - Checks: `routines::` unit tests proving repeated ticks with unchanged pending items execute 0 LLM turns, silent drop archives cleanly with event emission, and cooldown blocks duplicate topics.

- **S3 — Unified Triage & Decisions Inbox (`src/components/views/agents/AgentTriageInbox.tsx`, `AgentsView.tsx`, `AgentControlPanel.tsx`, `RoutinesView.tsx`)**:
  - Verbatim:
    > "al fin y al cabo estaba utilizando más los threads que las rutinas o cosas así. Básicamente porque no lo sé, la interfaz no me acaba de gustar."
    > "hacer más similar la parte de la interfaz de la, de los paneles. En la parte de decisiones. Bueno, realmente me gustaría mejorar mucho eso."
  - Behavior:
    - Replace the fragmented 4-tab-per-agent narrow drawer (`items | suggestions | evolution | overview`) and disconnected `RoutinesView` with **one calm, cross-agent Triage & Decisions workspace** anchored by Argos as single voice, strictly organized around human action in 3 primary bands (adhering to `AGENTS.md` §1–§2 tokens and frosted-glass `--glass-island-bg` architecture):
      1. **Ready to Review**: Feed of completed worktree/VPS branches and evolution slices across all agents. Selecting an item opens a wide **side-by-side review pane** reusing native `DiffFileTree` + `UnifiedDiffView` (`@pierre/diffs`), automated check status, an inline *"Request adjustment / steer"* input (to revise the branch in place), and 1-click **`Integrate / Pull`**, **`Open Thread`**, or **`Discard`**.
      2. **Decisions (`Needs You`)**: Wide master-detail split view (decision queue left, full context/evidence/tradeoffs + option cards right — never cramped inside a 360px rail). Houses ONLY macro mandates, product/architecture forks, and irreversible approval gates, with batch decision support.
      3. **Automations & Autopilot**: Unified view of scheduled/event-driven automations showing `Host (Local | VPS)`, `Mode (Execute in Worktree | Audit Only)`, compact **Always Allowed** permissions strip, budget cap, quiet counter of auto-archived clean runs, and a collapsible **Autopilot Undo Log** of reversible actions already completed automatically.
    - Move per-agent configuration (`SOUL.md`, `MEMORY.md`, shared `USER.md`, Skills & hit-rate inspector, MCP/Tool policies) into a clean secondary **Agent Mind & Settings** view out of the daily triage path.
    - Keep full keyboard navigation, `1366x840` + `960x680` responsive layouts, and ES/EN bilingual parity.
  - Checks: Vitest suites for `AgentTriageInbox` (Ready to Review diff + steer + merge/discard, Decisions master-detail, Automations host/policy strip, Undo log), `i18n.test.ts`, `verify:design` (0 errors), and Tier 3 Desktop CDP visual inspection at `1366x840` and `960x680`.

- **S4 — Intent Backlog & Evidence-Backed Mandate Proposals (`agent_mind/`, `agent_suggestions.rs`, `mandates.rs`)**:
  - Verbatim:
    > "proponerme ideas para trabajar."
  - Behavior:
    - Each agent maintains a persisted Intent Backlog seeded from concrete repo signals (failing checks, open ODD tasks, `ROADMAP.md` focus, recent builder corrections, dirty drift) scored by `impact / effort / confidence` with verifiable file/command evidence.
    - Small/reversible backlog items within free-lane budget flow directly into S1 act-first worktree execution (**Ready to Review**); large items (>1 ODD task or >400 lines) become structured **Mandate Proposals** in **Decisions (`Needs You`)** with estimated cost and scope.
    - Rejections/dismissals are remembered semantically so rejected themes do not return.
  - Checks: `agent_mind::` and `agent_suggestions::` tests for backlog persistence, auto-routing small vs mandate-sized items, and semantic rejection memory.

- **S5 — Daily Brief with Steering (`argos_brief.rs`, desktop + mobile + voice)**:
  - Behavior:
    - Morning/evening consolidated brief across desktop, mobile (`kite-remote/v3`), and voice summarizing: **Done & Ready to Review**, **Autonomous Actions (with Undo)**, **Pending Decisions**, and **Spend** across local + paired remote nodes.
    - Each brief item supports direct steering (`Integrate`, `Run`, `Skip`, `Focus tomorrow`) feeding S4 ranking.
  - Checks: `argos_brief::` digest unit tests; Vitest for brief actions; mobile RPC parity check.

- **S6 — Learning Loop v2, Shared User Model & Self-Patching Skills (`agent_mind/review_loop.rs`, `agent_mind/pending_writes.rs`, `agent_mind/skills.rs`)**:
  - Verbatim:
    > "Aprenden de sus conversaciones."
  - Behavior:
    - Under `fullAccess`, low-risk memory and shared user-model writes auto-apply with Undo + audit log; `SOUL.md` and user-owned skill edits keep explicit review.
    - Shared cross-agent `USER.md` captures builder preferences, review style, language, and recurring corrections (excluding internal routine boilerplate!) so every agent inherits corrections automatically.
    - Nightly consolidation dedupes, enforces always-loaded size caps, and archives detailed history into searchable topic memory.
    - When a run using a skill fails or hits a repeated tool friction pattern, the agent drafts a targeted skill patch proposal and tracks per-skill usage/success rates to flag stale or unused skills.
  - Checks: `agent_mind::` tests for auto-apply + undo, boilerplate exclusion, shared user model injection across agents, consolidation cap enforcement, and failure-to-skill-patch drafting.

- **S7 — Earned Autonomy (Trust Ladder) & Hard Budgets / Circuit Breakers (`agents.rs`, `routines.rs`, `agent_campaigns/`)**:
  - Behavior:
    - Track accept/integrate vs discard/revert outcomes per agent and automation. After `N` consecutive clean integrations (**Assumption**: `N = 5`), propose trust-level promotion (`audit` → `worktree stage` → `auto-merge to integration worktree`); any revert or discard demotes one level. Hard safety vetoes (push, secrets, destructive deletes) never escalate automatically.
    - Enforce shared per-automation, per-campaign, and per-node hard budgets (tokens, wall time, runs/day) plus consecutive-failure circuit breaker (**Assumption**: `N = 3` identical failures pauses the automation and emits one `Needs You` decision). Shared single implementation with `remote-always-on-agent-host.md` S6.
  - Checks: unit tests for trust promotion/demotion, budget pause, and circuit breaker trip.

- **S8 — Evolution Architect v2 (Outcome-Driven Overnight Slices on Local or VPS)**:
  - Verbatim:
    > "luego la otros agentes como el de Evolution, que me gustaría que también no lo sé. Me dieras ideas sobre todo este entorno de agentes."
  - Behavior:
    - Evolution runs budget-capped overnight cycles against `ROADMAP.md`, open ODD tasks, test gaps, and recurring friction from S6 — producing verified worktree slices (landing in **Ready to Review**) or 1–2 high-conviction Mandate Proposals for large initiatives, targeting a paired Remote Node automatically when configured (`remote-always-on-agent-host.md` S2).
  - Checks: `agent_campaigns::` tests for budget-capped slice/proposal generation and remote-node dispatch wiring.

---

## Tasks

- [x] **T0** (`S1–S8`, Risk: `none`, route: `inline`): Builder sign-off on consolidated Macro-Wave 1 scope & assumptions (`N=5` trust promotion, `N=3` circuit breaker) before starting implementation wave.
- [x] **T1** (`S1`, `S2`, Risk: `item 3 (prompt & routine contract), item 4 (heartbeat watermark/archive events)`, route: `delegated`): Remove `fullAccess` read-only proposal contradiction in `agent_mind/memory.rs`, upgrade default routines to worktree-staged act-first runs, implement content-watermarked silent prechecks, and eliminate raw `HEARTBEAT_OK` / false `Learning Review` leaks.
- [ ] **T2** (`S4`, `S7`, Risk: `item 1 (persisted backlog/trust records), item 2 (autonomy & budget caps), item 3`, route: `delegated`): Core engines landed & unit-tested (`intent_backlog.rs`, `autonomy_guard.rs`, `agent_reconcile.rs` v9 Doctor rules, `trust_ladder_promotion` decision handling in `agent_items.rs`); remaining gap before closing `[x]`: wire production scheduler/runtime call sites for workspace backlog seeding, routine hard-budget/circuit-breaker checks, and campaign budget guards.
- [ ] **T3** (`S6`, Risk: `item 1 (memory rewrites), item 2 (auto-apply policy), item 3 (skill contract)`, route: `delegated`): Core engines landed & unit-tested (Learning Loop v2 auto-apply + undo, boilerplate filter, shared `USER.md` sync, `consolidation.rs`, skill patch drafting & hit-rate metrics); remaining gap before closing `[x]`: wire nightly consolidation tick in the production scheduler loop.
- [x] **T4** (`S3`, Risk: `none`, route: `delegated`): Build the Unified Triage & Decisions Inbox (`AgentTriageInbox.tsx`: Ready to Review + side-by-side `@pierre/diffs` + inline steer/merge/discard, wide master-detail Decisions, unified Automations & Always Allowed strip + Undo log), simplify `AgentsView.tsx` / `AgentControlPanel.tsx`, and achieve 100% EN/ES i18n parity.
- [ ] **T5** (`S5`, `S8`, Risk: `item 3 (brief & campaign contracts)`, route: `delegated`): Wire Daily Brief steering feedback into Intent Backlog ranking and upgrade Evolution Architect v2 + bundled templates (`AGENT_CONTRACT_VERSION` bump, 3-way reconciliation, Doctor rules, frontend catalog parity).
- [ ] **T6** (`S1–S8`, Risk: `item 1, 2, 3, 4`, route: `inline + independent Neon verifier`): Run `npm run verify:agent-contracts`, Tier 3 `npm run verify:gate -- --tier large` (inspecting `1366x840` & `960x680` screenshots of the Unified Triage Inbox in Dark & Light + frosted glass), `audit-references.mjs --check`, independent blind Sentinel audit, and update ODD.

---

## Log

- **L1 (2026-12-12 — Verbatim request; external product names redacted per public-ODD policy)**:
  > "Mira, mi idea principal en sí en la aplicación es mejorar bastante la parte de autonomía. En la parte de agentes, en la parte de que los agentes tengan como la intención de hacer cosas. Em, proponerme ideas para trabajar. O que hagan autónomamente algunas tareas. Por ejemplo, el tema de los cómics, un buen manejo de Git. Have, em luego la otros agentes como el de Evolution, que me gustaría que también no lo sé. Me dieras ideas sobre todo este entorno de agentes. Em para que podamos seguir mejorando. Las cosas que pienso, por ejemplo que ten... que tomen como ejemplo, [referencias a productos externos omitidas]. Que son bastante autónomos. Aprenden de sus conversaciones. Eh y bueno, todo ese tipo de cosas."
- **L2 (2026-12-12 — Baseline)**: Audited 17 existing agent ODDs; initial proposal recorded with internal inspiration notes in `.kite/tasks/agent-autonomy-inspiration.md` (gitignored).
- **L3 (2026-12-13 — Builder product direction & consolidated Macro-Wave 1 redesign; external product names redacted per public-ODD policy)**:
  > "la cosa que principalmente siento que no nos está dando prácticamente nada de [valor]. Es la parte de las rutinas. Que ejecuta cada agente, y de hecho ya la detuve un poco. Eh, ¿por qué? Por eso mismo, sentía que no nos daban nada de valor. Em al fin y al cabo estaba utilizando más los threads que las rutinas o cosas así. Básicamente porque no lo sé, la interfaz no me acaba de gustar. Eh, la parte de las sugerencias, toda esa parte de decisiones y mejoras, debería poder hacerlas por sí sola. No consultarme las mejoras. La parte de las sugerencias, em las noto muy ambiguas. Muy específicas. No me aportan mucho valor realmente. [...] Y hacer más similar la parte de la interfaz de la, de los paneles. En la parte de decisiones. Bueno, realmente me gustaría mejorar mucho eso. [...] Porque realmente quiero una mejora considerable. Ya no, no tanto mejor las tan pequeñas como las que estamos teniendo ahora mismo para la parte de agent. Sino que quiero cosas más consolidadas."
  - Verified root causes in code (`agent_mind/memory.rs:625-635`, `agent_suggestions.rs:566-576`, `agent_templates.rs:1230-1494`, `AgentControlPanel.tsx:65`, `RoutinesView.tsx`, and heartbeat precheck watermark gap) and consolidated Macro-Wave 1 around Act-First worktree execution, watermarked silent heartbeats, and one Unified Triage & Decisions Inbox. Detailed UX benchmark notes stored in `.kite/tasks/agent-ux-industry-benchmark.md` (gitignored).
- **L4 (2026-12-13 — Wave A completion & contract hardening for T0, T1, T4)**:
  - Landed `T1` (`fc290cd` + watermarked `safe_background` precheck + `AGENT_CONTRACT_VERSION` bump to `8` + `agentTemplatesCatalog.ts` parity) and `T4` (`118d73b` + real Rust IPC contract payloads for `set_routine_enabled`, `run_routine_now`, and `worktree_merge_approval` `approve_and_apply`/`discard`).
  - Verified: `cargo check --bins` PASS, `cargo test` (`remote::`, `estop::`, `agent_mind::`, `agent_suggestions::`, `routines::`, `agent_reconcile::`) 208/208 PASS, `npx tsc --noEmit` PASS, `npm run verify:agent-contracts` PASS. Remaining tasks `T2`, `T3`, `T5`, `T6` scheduled for Wave B.
- **L5 (2026-12-13 — Wave B backend implementation for T2 & T3 + Contract v9 on `feat/macro-wave-b-agents-v5`)**:
  - Landed `T2` (`S4` persisted Intent Backlog in `agent_mind/intent_backlog.rs` with repo signal seeding, `impact/effort/confidence` scoring, canonical `mandates` free-lane small-vs-mandate routing, and shared semantic dismissal memory with `agent_suggestions.rs`; `S7` shared `autonomy_guard.rs` Earned Autonomy Trust Ladder with `N=5` promotion / 1-level discard-or-revert demotion / hard-veto non-escalation + shared Hard Budgets & `N=3` identical-error Circuit Breaker wired into `agents.rs`, `routines.rs`, `agent_items.rs`, and `agent_campaigns/quota_guard.rs`).
  - Landed `T3` (`S6` Learning Loop v2: auto-apply low-risk `memory` & shared `USER.md` under `fullAccess` with Undo + audit log while enforcing explicit review for `SOUL.md` via `write_agent_soul_from_agent_at` and user-owned skills; bidirectional shared cross-agent `USER.md` <-> `user.txt` sync with routine boilerplate stripping across `memory.rs`, `learning.rs`, and `review_loop.rs`; nightly consolidation with always-loaded size caps and searchable topic archival in `agent_mind/consolidation.rs`; failure-to-skill-patch drafting and per-skill hit-rate / stale-unused curator metrics in `agent_mind/skills.rs` + `review_loop.rs`).
  - Bumped `AGENT_CONTRACT_VERSION` to `9` in `agent_reconcile.rs` with two new Doctor rules (`shared_user_model_hygiene` and `autonomy_trust_or_budget_drift`).
  - Verified on Ubuntu 24.04 VPS: `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 autonomy_guard:: agents:: agent_mind:: routines:: agent_suggestions:: agent_reconcile::` -> **244/244 PASS** (`0 failed`); `node scripts/quality/verify-agent-contracts.mjs` PASS; `node scripts/quality/verify-design.mjs` PASS (0 errors, 0 warnings); `node scripts/quality/verify-ipc.mjs` PASS. Note: `.kite/sanitizer/audit-references.mjs` is gitignored/absent on VPS checkout; ran direct clean-room diff scan (0 external donor/product references). Remaining tasks: `T5`, `T6`.
