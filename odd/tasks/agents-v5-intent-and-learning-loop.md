# Agents v5 — Intent, Initiative & Learning Loop

Objective: Move agents from "reactive and scheduled" to "intentional and learning". Agents keep their own backlog of goals, run a silent heartbeat that speaks only when something is actionable, propose work through a daily brief, learn from conversations through a user model and nightly memory consolidation, improve their own skills, and earn more autonomy through a measurable trust ladder — all under hard budgets.
Status: proposed. Branch: TBD. Delivery: `ask-on-risk`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agents::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_mind::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code routines::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_campaigns::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_suggestions::`, `npx vitest run <touched files>`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: yes — new compiled prompt sections (`agent_mind/memory.rs`: Intent Backlog, Heartbeat Checklist, User Profile), new routine mode (`heartbeat`), trust-ladder fields on agents/routines, and template upgrades (`evolution-architect`, `daily-engineering-brief`, `learning-retro-coach`). Requires `BUNDLED_SKILLS`/`STARTERS`/`AGENT_TEMPLATES` updates, frontend catalog parity, an `AGENT_CONTRACT_VERSION` bump with 3-way reconciliation and Doctor rules, and `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

> Source: `## Log` L1. The user asked for ideas; every spec below is a **proposal** to be confirmed, re-ordered, or dropped before any task starts. This ODD records the plan only.

- **S1 — Silent heartbeat (`routines.rs`, `agent_mind/home.rs`)**:
  - Verbatim: > "que los agentes tengan como la intención de hacer cosas."
  - Behavior: Agents with posture `proactive`/`autonomous` get a `heartbeat` routine mode. A zero-token precheck runs first (reusing `evaluate_routine_precheck` fingerprints). Only if something changed does the agent wake to review a short per-agent checklist in its home. The result `nothing actionable` is dropped silently; actionable results become one suggestion or work item. Per-topic cooldowns prevent nagging.
  - Checks: `routines::` tests for silent drop, precheck skip, and cooldown.

- **S2 — Intent backlog (`agent_mind/`, `agent_suggestions.rs`)**:
  - Verbatim: > "proponerme ideas para trabajar."
  - Behavior: Each agent keeps a persistent, self-maintained goals file (Intent Backlog) fed by repo signals: dirty tree, failing checks, open ODD tasks, `ROADMAP.md` focus, TODOs, and recent user corrections. Items carry value/effort/confidence and source evidence. The top items surface as ranked suggestions; accepted ones become threads, routines, or campaign slices. Rejections are remembered so the same idea does not come back.
  - Checks: `agent_mind::` tests for backlog persistence, rejection memory, and dedupe with `is_semantically_similar_title`.

- **S3 — Daily brief with steering (`daily-engineering-brief` template, desktop + mobile + voice)**:
  - Behavior: One morning digest covers overnight activity across agents, routines, campaigns, and remote nodes: done, blocked, needs-you, and proposals. Each card offers `Run` / `Skip` / `Focus on this tomorrow`, and that feedback feeds S2 ranking. The digest can be read aloud on mobile, with replies like "aprobá la 1, saltá la 2".
  - Checks: digest builder unit tests; Vitest for card actions; mobile RPC (`agent.items.*`) parity.

- **S4 — Learning loop v2 (`agent_mind/review_loop.rs`, `agent_mind/pending_writes.rs`)**:
  - Verbatim: > "Aprenden de sus conversaciones."
  - Behavior: Under effective `fullAccess`, low-risk memory and user-note writes auto-apply with undo and an audit log (shared with `global-agent-routine-full-access.md` S7). SOUL and skill edits keep review by default. A nightly consolidation pass dedupes, prunes stale facts, and promotes repeated learnings. Always-loaded memory has a hard size cap, and older detail moves to searchable topic memory.
  - Checks: `agent_mind::` tests for auto-apply + undo, consolidation dedupe, and cap enforcement.

- **S5 — Shared user model**:
  - Behavior: A cross-agent user profile (preferences, review style, language, recurring corrections) is learned from conversations. A correction such as "no, así no" is captured as a guardrail candidate. Every agent reads the profile; agent-specific memory stays separate.
  - Checks: tests that a captured correction appears in other agents' compiled prompts.

- **S6 — Skill self-patching & curator (`agent_mind/skills.rs`)**:
  - Behavior: When a run that used a skill fails, a patch proposal for that skill is drafted. Per-skill usage and success rates are tracked; unused or conflicting skills are proposed for archive.
  - Checks: tests for failure→patch proposal and hit-rate tracking.

- **S7 — Earned autonomy (trust ladder)**:
  - Behavior: Approval and rejection rates are tracked per agent and routine. After N clean approvals (**Assumption**: N = 5), the agent proposes promotion (`suggest` → `auto in branch` → `auto local merge`); a rejection or revert demotes one level. Hard vetoes never move.
  - Checks: `agents::` tests for promotion and demotion thresholds.

- **S8 — Evolution agent v2 (`evolution-architect`, `agent_campaigns/`)**:
  - Verbatim: > "luego la otros agentes como el de Evolution, que me gustaría que también no lo sé. Me dieras ideas sobre todo este entorno de agentes."
  - Behavior: Evolution runs an overnight, budget-capped scan (roadmap drift, test gaps, dirty diffs, recurring friction from S5) and produces 1–3 ODD proposals with evidence. Approved proposals launch as campaigns, on a remote node when one is available (`remote-always-on-agent-host.md` S2).
  - Checks: `agent_campaigns::` tests for proposal generation within budget.

- **S9 — Budgets & circuit breakers**: one shared implementation with `remote-always-on-agent-host.md` S6, applied to heartbeat, backlog, Evolution, and every unattended run.

---

## Tasks

- [ ] **T0** (`S1–S9`, Risk: `none`, route: `inline`): User review — confirm, re-order, or drop proposals and resolve assumptions before implementation.
- [ ] **T1** (`S1`, Risk: `item 3 (new routine mode)`, route: `delegated`): Heartbeat mode with silent drop and cooldowns.
- [ ] **T2** (`S2`, Risk: `item 3 (prompt section + persisted backlog)`, route: `delegated`): Intent backlog + ranked suggestions.
- [ ] **T3** (`S3`, Risk: `none`, route: `delegated`): Daily brief with steering feedback (desktop/mobile/voice).
- [ ] **T4** (`S4`, `S5`, Risk: `item 1 (memory rewrites), item 2 (auto-apply policy)`, route: `delegated`): Learning loop v2 + shared user model.
- [ ] **T5** (`S6`, Risk: `item 3 (skill contract)`, route: `delegated`): Skill self-patching + curator.
- [ ] **T6** (`S7`, Risk: `item 2 (autonomy escalation)`, route: `delegated`): Trust ladder.
- [ ] **T7** (`S8`, `S9`, Risk: `item 3 (campaign contract)`, route: `delegated`): Evolution v2 + shared budgets.
- [ ] **T8** (`S1–S9`, Risk: `item 1, 2, 3`, route: `inline + independent verifier`): Tier 3 gate, `verify:agent-contracts`, independent verifier, ODD update.

---

## Log

- **L1 (2026-12-12 — Verbatim request; external product names redacted per public-ODD policy)**:
  > "Mira, mi idea principal en sí en la aplicación es mejorar bastante la parte de autonomía. En la parte de agentes, en la parte de que los agentes tengan como la intención de hacer cosas. Em, proponerme ideas para trabajar. O que hagan autónomamente algunas tareas. Por ejemplo, el tema de los cómics, un buen manejo de Git. Have, em luego la otros agentes como el de Evolution, que me gustaría que también no lo sé. Me dieras ideas sobre todo este entorno de agentes. Em para que podamos seguir mejorando. Las cosas que pienso, por ejemplo que ten... que tomen como ejemplo, [referencias a productos externos omitidas]. Que son bastante autónomos. Aprenden de sus conversaciones. Eh y bueno, todo ese tipo de cosas."
- **L2 (2026-12-12 — Baseline)**: The platform already has 30+ templates, `proactivePosture`, routines with zero-token prechecks and `look_around`, suggestion dots, `Needs You` work items, Evolution campaigns, post-turn reflection, and an idle learning-review queue (`review_loop.rs`). Of the 17 agent ODDs audited, 16 are complete; `agents-calm-ux-and-thread-continuity.md` has T6–T9 open. The gap is continuity of intent (no self-maintained backlog), learning that stops at a review queue, and no silent-heartbeat or earned-autonomy model. Git automation is split into `git-steward-autonomous-repo-hygiene.md`; approval friction goes to `global-agent-routine-full-access.md` S7. Internal inspiration notes live in `.kite/tasks/agent-autonomy-inspiration.md` (gitignored).
