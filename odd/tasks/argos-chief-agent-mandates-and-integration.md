# Argos as the Primary Agent — Mandates, Integration Worktree & Autonomy Behavior Contract

Objective: Make Argos the primary agent of Kite: one identity that is both the existing voice/orb/companion assistant and a backend agent in the Agents section, able to delegate to other agents, launch threads, spawn subagents and swarms, and run lightweight assistant duties (briefs, reminders, pending consolidation, "what each agent did"). Implement the agreed autonomy behavior contract: act-and-notify with undo for reversible work, always ask for irreversible work, mandate-based work lanes, one worktree per mandate plus an integration worktree, a consolidated agent team, charters aligned with full access, and a narrowed `.kite/**` hard veto.
Status: verified-pending-cdp-and-assumptions (T1–T8 complete and committed; T9 static/unit/contract/sanitizer gates + blind Gemini 4 Neon Sentinel Round 2 APPROVE complete; Desktop CDP E2E + `Needs You` assumptions confirmation pending before merge). Branch: dedicated feature worktree branch `feat/argos-chief-agent` cut from `feat/linux-port-and-remote-nodes` HEAD (`d9e3a8c`). Delivery: `ask-on-risk`; work-unit Conventional Commits on the feature branch, no push. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core sensitive_guard::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code <touched module>::` (never unfiltered), `npx vitest run <touched files>`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, final `npm run verify:gate -- --tier large`.
Agent Impact: yes — new pinned `Argos` agent template and profile, consolidated team templates (Product Owner, Git Steward, Spec Keeper, Evolution, Verifier), rewritten charters/never-lists and tool policies, new prompt sections (mandates, brief, reminders), routine consolidation, and an updated sensitive-path contract. Requires `BUNDLED_SKILLS`/`STARTERS`/`AGENT_TEMPLATES` updates (`agent_templates.rs`, `agent_mind/types.rs`), frontend catalog parity (`agentTemplatesCatalog.ts`, `agentPresets.ts`), an `AGENT_CONTRACT_VERSION` bump with 3-way reconciliation that preserves existing agents' memory/SOUL, Doctor rules, and `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

> Consensus reached with the builder on 2026-12-12 (`## Log` L1–L6). Items tagged **Assumption** use the recommended default; Argos must surface each one as a single `Needs You` confirmation before the task that depends on it merges, never as repeated prompts.

- **S1 — Argos is the primary agent (one identity, two bodies)**:
  - Verbatim:
    > "Quiero que Argos sea como el agente principal de nuestro sistema. Y bueno, pueda utilizar otros agentes, pueda delegar, pueda lanzar threads, puede hacer de todo. En nuestro sistema. Es decir, como el enfoque principal, también que nos ayude en estas tareas como ligeras, de asistente, y demás."
    > "No sé si implementar un asistente en la parte, un agente en la parte de A, de agentes. Que se llame Argos. Que tenga básicamente el, capacidades similares."
  - Behavior:
    - A pinned, non-deletable `Argos` agent profile appears in the Agents section, seeded from a new template. It shares memory/SOUL/user model with the existing voice operator (`src/lib/operator/`), so voice, orb, companion bar, and the Agents chat are surfaces of the same Argos.
    - The backend half runs in the Rust core (desktop core daemon, or `kite-code --server` on a remote node) so it keeps living without the renderer.
    - Argos gets the full orchestration toolset: delegate to teammates (`kite_teammate delegate`), launch threads, spawn subagents/swarms, and manage routines, campaigns, tasks, and memory.
    - The existing voice capabilities (peeks, `inspect_thread`, `DraftTaskProposal` confirm-by-voice) stay unchanged and route through the agent identity.
  - Checks: `agents::`/`agent_templates::` tests for the seeded pinned profile and non-deletability; reconciliation test; Vitest for the Agents roster pin; regression tests proving voice operator flows still work (existing `src/lib/operator` suites).

- **S2 — Single voice, briefs, and "what each agent did"**:
  - Verbatim:
    > "Un asistente un poco más general con resúmenes, eh, recordatorios o con bueno, que nos ayude en el flujo del desarrollo de la aplicación. Que nos consolide tal vez qué cosas quedaron pendientes, em... qué hizo cada agente."
  - Behavior:
    - Argos is the only agent that proactively addresses the builder. Other agents' suggestions, work items, and completions go to Argos, which dedupes and batches them.
    - Morning and evening brief: done (per agent), ready to review (branches/slices), needs-you decisions in one batch, pending items (open ODD tasks, `Needs You`, unmerged mandate branches, dirty files), plus cost spent. Available on desktop, mobile (`agent.items.*`), and voice.
    - Notification tiers: silent (ledger only), digest (brief), now (push), with a daily cap on "now" per source.
  - Checks: digest builder unit tests (per-agent grouping, dedupe, pending sources); Vitest for brief cards and batch decisions.

- **S3 — Reminders**:
  - Behavior: Time-based reminders ("mañana a las 10") and condition-based reminders ("avisame cuando termine X para probarlo") are built on the existing reactive background tasks and thread watches. They are created by voice or chat and delivered through the S2 tiers.
  - Checks: `background_tasks::` tests for time and condition triggers; one Vitest for creation from chat.

- **S4 — Work lanes and mandates**:
  - Verbatim:
    > "me parece correcto el hecho de que avancen solos. los agentes, eso es algo bastante bueno. Ahora, claro, ojalá que avancen en temas que yo proponga, o sea. Claro, que yo proponga o que ellos me propongan y que yo autorice. Porque si es que son temas que consumen bastante o que son temas grandes. Van a consumir harto. Entonces, es son temas a validar igualmente."
  - Behavior:
    - Three lanes: **Free** (small, reversible, cheap housekeeping — commits per work unit, ODD hygiene, worktree cleanup, verification — runs without asking, under a daily budget); **Proposal → Mandate** (any new or big topic: the agent proposes scope + estimated cost, the builder authorizes through Argos, and it becomes a mandate); **Builder mandate** (topics the builder proposes go straight to a mandate).
    - A persisted mandate record holds: title, scope, linked ODD, budget (tokens/time), host (local/node), worktree/branch, status, and spend. Inside a mandate, agents act autonomously under S9/D1–D2 until done or out of budget, then park one `Needs You` item.
    - **Assumption**: "big" = more than one ODD task, or >~400 authored lines, or >~30 min / estimated cost above the free-lane budget.
    - **Assumption**: free-lane daily budget defaults to a conservative value editable in Settings.
  - Checks: `agents::`/new module tests for lane classification, mandate lifecycle, budget pause; Vitest for the mandate approval card (desktop) and mobile/voice parity.

- **S5 — One worktree per mandate + integration worktree**:
  - Verbatim:
    > "a veces, eh, se nos complica el trabajar en paralelo con, y poder revisar los cambios. Por ejemplo yo, lanzo agentes y me gusta que podamos ir actualizando sobre la marcha. Quiero decir, hicimos los cambios, probamos, actualizamos. ¿Qué pasa si es que cambiamos muchas veces de rama? Bueno tenemos que estar haciendo merge entre los cambios y ese tipo de cosas. Ahora, si es que utilizamos la VPS, ese problema desaparecería un poco, porque ahí sí podríamos utilizar los work trees. eh, con mejor facilidad. Y bueno, podríamos traer también los cambios con mayor facilidad."
  - Behavior:
    - Every mandate runs in its own worktree + branch, reusing the existing worktree provisioning (`chat/subagents/worktree.rs`). The builder's main checkout is never written by mandate agents.
    - A persistent **integration worktree** is where the Git Steward auto-merges mandates marked ready. The builder runs and tests the combined app there without switching branches. Conflicts are detected and reported there first, with the conflicting mandates named.
    - When a remote node is connected, mandates can run in node worktrees, and the integration worktree fetches their branches (per `remote-execution-host-targeting.md` S6). Without a node, everything works locally.
    - **Assumption**: local worktrees share a Rust build cache (`CARGO_TARGET_DIR` per worktree family or a shared cache) so each worktree does not cold-compile.
    - **Assumption**: the integration worktree is local by default; a node-side one is optional.
  - Checks: temp-repo tests for mandate worktree creation, ready → integration auto-merge, conflict report, and main checkout untouched.

- **S6 — Consolidated agent team and routines**:
  - Behavior:
    - **Product Owner** becomes a specialist Argos consults for roadmap/WIP judgement (no longer a proactive voice). **Ship Guard** becomes the **Git Steward** (implementation per `git-steward-autonomous-repo-hygiene.md`). **ODD Architect + Discovery Architect** merge into **Spec Keeper** (ODD hygiene with evidence, ROADMAP concordance, specs from conversation). **Evolution Architect** stays, mandate-driven, night-time, budget-capped. A new **Verifier** role pinned to `gemini-4-neon` runs `verify:gate` on finished mandate slices.
    - The overlapping routines (`Discovery Spec & Gap Pulse`, `Campaign Charter & Slice Scout`, and `Session Open Roadmap & Focus Pulse` on session open; `Roadmap, Spec & Task Concordance Sync` every 6 h; `Ship Guard — Proactive Look-Around` hourly) are replaced by one Argos heartbeat (zero-token precheck, silent if nothing actionable) plus the S2 briefs. The on-commit audits fold into Git Steward/Verifier.
    - Reconciliation migrates existing persisted agents, preserving memory, SOUL, and threads.
    - **Assumption**: old routines are disabled (not deleted) and can be re-enabled.
  - Checks: reconciliation tests (memory preserved, merged profiles, routines disabled not deleted); `npm run verify:agent-contracts`.

- **S7 — Charters aligned with full access**:
  - Finding: persisted charters contradict effective autonomy. Product Owner's never-list says "Never execute shell commands or mutate repository files without explicit builder approval"; Discovery Architect's autonomy block says `shell: ask | filesystem_write: ask`. Even when `autonomy.rs` resolves `allow`, the agent obeys its prompt and asks.
  - Behavior: All bundled charters and never-lists are rewritten to D1/D2 wording (ask only for irreversible or external actions). `ask` tool policies are removed from full-access templates. A Doctor rule flags any charter or tool policy that contradicts the agent's effective autonomy, offering a one-click fix.
  - Checks: template lint test (no "without explicit builder approval" for reversible actions in full-access templates); Doctor rule test.

- **S8 — Narrow the `.kite/**` hard veto**:
  - Finding: `Sensitive Paths` patterns are `[".env*", ".kite/**"]` (`crates/kite-cli-core/src/sensitive_guard.rs:71`), and any token starting with `.kite` counts as a path (`:1519`). Agents are instructed to write `.kite/tasks/**` and run `.kite/` scripts, so they hit a hard veto constantly.
  - Behavior: Sensitive stays: `.env*`, `.kite/vps/**`, private keys (`*id_ed25519*`, `*id_rsa*`, `*.pem`, `*.key`), and writes to `.kite/sanitizer/**`. Allowed under full access: `.kite/tasks/**`, `.kite/cache/**`, `.kite/diagnostics/**`, `.kite/art-archive/**`, `.kite/chat/**`, and `.kite/worktrees/**` (already special-cased). The read-only sanitizer check stays read-only.
  - Checks: RED/GREEN `sensitive_guard::` tests for each allowed and each still-protected path; regression tests for every existing `.env*` and dangerous-command case.

- **S9 — Act-and-notify with undo (D1)**:
  - Behavior: Full-access threads take a checkpoint (existing `refs/kite/checkpoints/...`) before the first mutating action of a turn. Every autonomous action writes a ledger entry with "why" (deciding layer from `autonomy.rs`) and a one-click **Undo** (checkpoint restore or branch revert), shown in Argos briefs and the thread. Irreversible actions keep asking (D2).
  - Checks: `chat::checkpoints::` tests for auto-checkpoint and restore; ledger entry test; Vitest for the Undo action.

---

## Tasks

- [x] **T1** (`S8`, Risk: `item 2 (sensitive path guard)`, route: `delegated (Hydrogen writer)` — parallel wave A, commit `5157900`): Narrow `.kite/**` patterns + tests (`sensitive_guard::` 12/12 pass).
- [x] **T2** (`S7`, Risk: `item 3 (template contract)`, route: `delegated (Hydrogen writer)` — wave A, commit `749c840`): Rewrite charters/never-lists/tool policies + template lint + Doctor rule (`agent_templates::` 8/8, `agent_reconcile::` 8/8, `AgentTemplatesGallery.test.tsx` 9/9, `quality.test.mjs` 38/38, `verify:agent-contracts` PASS).
- [x] **T3** (`S9`, Risk: `item 1 (checkpoint refs), item 4 (turn ordering)`, route: `delegated (Hydrogen writer)` — wave A, commit `245344a`): Auto-checkpoint + ledger + Undo (`chat::checkpoints::` 14/14, `chat::runtime::` 154/154, `ChatAutonomousUndo.test.tsx` 3/3, `ChatItemRow`/`SingleThreadPane` 74/74, `verify:ipc` PASS).
- [x] **T4** (`S1`, Risk: `item 3 (agent profile + operator identity), item 1 (seeded record)`, route: `delegated (Hydrogen writer)` — wave B, commit `043a807`): Pinned Argos agent, shared identity with the voice operator, backend residency, full toolset (`agents::` 100/100, `agent_reconcile::` 9/9, `agent_templates::` 9/9, 8 Vitest files 123/123, `verify:agent-contracts` PASS, `verify:design` PASS).
- [x] **T5** (`S4`, Risk: `item 1 (new persisted mandate records), item 3`, route: `delegated (Hydrogen writer)` — wave B, commit `38b4548`): Lanes + mandate lifecycle + approval card + budgets (`mandates::` 4/4, `MandateApprovalCard`/`SubagentsTab` 19/19, `verify:ipc` PASS, `verify:design` PASS).
- [x] **T6** (`S2`, `S3`, Risk: `none`, route: `delegated (Hydrogen writer)` — wave C, commit `e2c214f`): Briefs, single voice routing, notification tiers, reminders (`argos_brief::` 3/3, `agent_items::` 13/13, `notifications::` 13/13, `background_tasks::` 13/13, 4 Vitest files 53/53, `verify:ipc` PASS, `verify:design` PASS).
- [x] **T7** (`S5`, Risk: `item 1 (worktree/branch lifecycle), item 4 (auto-merge ordering)`, route: `delegated (Hydrogen writer)` — wave C, commit `cb540a9`): Mandate worktrees + integration worktree + conflict reporting + build-cache sharing (`chat::subagents::worktree::` 10/10, `mandates::` 5/5, `MandateApprovalCard` 5/5, `verify:design` PASS).
- [x] **T8** (`S6`, Risk: `item 1 (agent/routine migration), item 3`, route: `delegated (Hydrogen writer)` — wave C, commit `9d3a1d9`): Team consolidation + routine consolidation + reconciliation + single `AGENT_CONTRACT_VERSION` bump (`6 -> 7`) (`agent_templates::` 10/10, `agent_reconcile::` 10/10, `agent_mind::` 60/60, `routines::` 38/38, `AgentTemplatesGallery` 9/9, `quality.test` 39/39, `verify:agent-contracts` PASS, `verify:design` PASS).
- [ ] **T9** (`S1–S9`, Risk: `item 1, 2, 3, 4`, route: `inline + independent Neon verifier`, Sentinel fix commits `2615b71`, `0ec02c0`, `5551c4c`, `ed6924e`): Static/contract/unit/sanitizer gates PASS (`tsc=0`, `verify:ipc=0`, `verify:agent-contracts --diff --base d9e3a8c=0`, `verify:design --base d9e3a8c=0` across 64 files, `quality.test.mjs` 39/39, sanitizer CLEAN, all touched Rust modules green, 95-file/984-test + 68-file/705-test Vitest regression green) + independent blind `gemini-4-neon` Sentinel Round 2 **APPROVE** (`S1–S9` all PASS, all 11 Round-1 findings fixed). Left open pending (a) `verify:gate -- --tier large` Desktop CDP E2E + visual PNG check on built desktop binary (`vitest related` hit pre-existing `.html` preview asset import-analysis error when `src/lib/ipc/index.ts` changed) and (b) builder confirmation of consolidated `Needs You` item `item-c0a5de974dec4b0fadb4e93692233214` (5 S4–S6 Assumptions).

---

## Log

- **L1 (2026-12-12 — Verbatim: agreement on reversible/irreversible + parallel work pain)**:
  > "Okay, mira, perfecto, me parece bastante lógico lo que me propones. La separabilidad o el poder deshacer. Eh, los cambios es algo bastante bueno. Por eso tenemos que trabajar con word trees y demás cosas. Hay algo que eso sí me molesta tal vez el local y que, bueno, por eso hemos tenido tantos commits en una, en una rama específica. Y es el hecho de que a veces, eh, se nos complica el trabajar en paralelo con, y poder revisar los cambios. Por ejemplo yo, lanzo agentes y me gusta que podamos ir actualizando sobre la marcha. Quiero decir, hicimos los cambios, probamos, actualizamos. ¿Qué pasa si es que cambiamos muchas veces de rama? Bueno tenemos que estar haciendo merge entre los cambios y ese tipo de cosas. Ahora, si es que utilizamos la VPS, ese problema desaparecería un poco, porque ahí sí podríamos utilizar los work trees. eh, con mejor facilidad. Y bueno, podríamos traer también los cambios con mayor facilidad. Son buenas cosas eso. Em... y bueno, creo que podríamos llegar a continuar con todo esto. Mejorando las propuestas y demás. Eh, me parece correcto el hecho de que avancen solos. los agentes, eso es algo bastante bueno. Ahora, claro, ojalá que avancen en temas que yo proponga, o sea. Claro, que yo proponga o que ellos me propongan y que yo autorice. Porque si es que son temas que consumen bastante o que son temas grandes. Van a consumir harto. Entonces, es son temas a validar igualmente."
- **L2 (2026-12-12 — Verbatim: assistant-style agent, external product name redacted per public-ODD policy)**:
  > "También me gustaría analizar el comportamiento de un asistente que implementó [producto externo omitido] hace poco [...] en nuestra aplicación deberíamos poder llegar a tener un asistente como este tipo. Un asistente un poco más general con resúmenes, eh, recordatorios o con bueno, que nos ayude en el flujo del desarrollo de la aplicación. Que nos consolide tal vez qué cosas quedaron pendientes, em... qué hizo cada agente. Bueno, para eso también tenemos a Argos que podríamos llegar a utilizar, pero no lo sé. No sé si implementar un asistente en la parte, un agente en la parte de A, de agentes. Que se llame Argos. Que tenga básicamente el, capacidades similares. Y ahí agregarle estos plus de que, no lo sé, tenga más capacidades así, de asistente. Que esté conectado a ciertas cosas y demás."
- **L3 (2026-12-12 — Verbatim: Argos primary + delegation instructions)**:
  > "Eh, sí, correcto. Quiero que Argos sea como el agente principal de nuestro sistema. Y bueno, pueda utilizar otros agentes, pueda delegar, pueda lanzar threads, puede hacer de todo. En nuestro sistema. Es decir, como el enfoque principal, también que nos ayude en estas tareas como ligeras, de asistente, y demás. Pero claro, quiero que consolides todo esto. En En este, no lo sé, planeación, o de D, y demás, para que pasemos a delegar a otro agente. O tú mismo puedes lanzar un nuevo triage, consolidando todo esto. Utilizando como en este nuevo triage. Modelo Google 4 Neon. Y con varios subagentes Google 4 Hydrogen. Por último, revisar con 4 Neon también."
- **L4 (2026-12-12 — Agreed decisions)**: D1 reversible → act and notify with undo. D2 irreversible/external → always ask. D3 agents work only on builder-proposed or builder-authorized topics, and big/expensive topics are always validated. D4 Argos is the primary agent and single voice; Product Owner becomes a specialist Argos consults.
- **L5 (2026-12-12 — Evidence)**: Current team = 5 agents (Ship Guard, Discovery Architect, ODD Architect, Evolution Architect, Product Owner) and 8 routines (7 enabled: 3 on session open, 2 on git commit, concordance every 6 h, Ship Guard look-around hourly). The effective-autonomy resolver (`autonomy.rs`, `e8980ad`, released in `v0.1.127`) is in place; remaining friction sources are the S7 charter contradictions and the S8 `.kite/**` veto. Argos today is renderer-resident (`src/lib/operator/`, `docs/argos-assistant/README.md`) with no agent profile, memory, or routines of its own.
- **L6 (2026-12-12 — Execution plan)**: Orchestrator thread on `gemini-4-neon`; parallel `gemini-4-hydrogen` writers per wave (A: T1–T3, B: T4–T5, C: T6–T8) with declared disjoint edit surfaces; final independent `gemini-4-neon` review (T9). Related specs: `agents-v5-intent-and-learning-loop.md` (heartbeat/backlog/learning — Argos consumes S1/S3), `git-steward-autonomous-repo-hygiene.md`, `global-agent-routine-full-access.md` (S6/S7), `remote-execution-host-targeting.md`, `argos-hands-free-app-director.md` (voice surfaces; do not regress).
- **L7 (2026-12-12 — Implementation, Sentinel Audit & Evidence on `feat/argos-chief-agent`)**:
  - Consolidated `Needs You` assumptions item created: `item-c0a5de974dec4b0fadb4e93692233214` (covers S4 big-task threshold & free-lane daily budget default, S5 shared `CARGO_TARGET_DIR` & local default integration worktree, S6 disabling vs deleting overlapping routines).
  - Work-unit commits from base `d9e3a8c`:
    - `5157900` — T1 (`S8`): narrow `.kite/**` sensitive-path veto (`sensitive_guard::` 12/12 -> 13/13 after `#1` fix).
    - `51441d6` — test unblocker: export `extract_effort_from_provider_options` + legacy effort normalization in `src-tauri/src/chat/models/providers.rs` (pre-existing `threads.rs:3006` test compile failure on base branch).
    - `749c840` — T2 (`S7`): D1/D2 full-access charters/tool policies + template lint + `charter_autonomy_contradiction` Doctor rule.
    - `245344a` — T3 (`S9`): per-run auto-checkpoint, `actionLedger` with `autonomy.rs` deciding layer, and one-click Undo.
    - `043a807` — T4 (`S1`): pinned non-deletable primary `Argos` agent (`ARGOS_PRIMARY_AGENT_ID`), shared voice operator identity, daemon & headless residency.
    - `38b4548` — T5 (`S4`): Free/Proposal/Builder lanes, persisted SQLite mandates, budget auto-pause, `MandateApprovalCard`, Settings free-lane daily budget.
    - `cb540a9` — T7 (`S5`): `mandate/<slug>` worktrees, persistent `kite/integration` auto-merge, conflict attribution, remote branch fetch, shared `CARGO_TARGET_DIR`.
    - `e2c214f` — T6 (`S2`, `S3`): single-voice routing, morning/evening/on-demand briefs, notification tiers + daily `now` cap, reactive time/condition reminders.
    - `9d3a1d9` — T8 (`S6`): consolidated team (`argos`, `product-owner` on-demand, `git-steward`, `spec-keeper`, `evolution-architect`, `verifier` on `gemini-4-neon`), Argos 0-token heartbeat + brief routines, prompt sections, S6 migration preserving memory/SOUL, single `AGENT_CONTRACT_VERSION` bump (`6 -> 7`).
    - `2615b71` — integration fix: align `AgentBundleModal` and `AgentAuditAndEval.test.tsx` with S6 consolidated templates (5/5 pass).
    - `0ec02c0` — Sentinel Round 1 fixes `#4, #7, #8`: mount `MandateApprovalCard` in Argos brief, gate global brief strictly on Argos, wire `SOUL.md` mind bridge + voice brief/reminder/mandate routing (`src/lib/operator/` 68 files / 705 tests pass).
    - `5551c4c` — Sentinel Round 1 fixes `#1, #3, #10, #11`: cwd-canonicalized read-only shell traversal check in `sensitive_guard.rs` (`13/13`), normalize budget-pause `agentId` to `ARGOS_PRIMARY_AGENT_ID` (`mandates::` 6/6), `INTEGRATION_WORKTREE_MUTEX` (`worktree::` 11/11), async `update_mandate_status` via `spawn_blocking`.
    - `ed6924e` — Sentinel Round 1 fixes `#2, #5, #6, #9`: reassign merged architect's disabled routines to `primary.id` (`agent_reconcile::` 11/11), tick due reminders in `tick_due_routines_at` (`routines::` 39/39), single-count `Now` push cap (`background_tasks::` 14/14, `notifications::` 13/13), dedupe non-Argos `needs_you` routing (`agent_items::` 14/14).
  - Blind `gemini-4-neon` Sentinel Round 2 verdict: **APPROVE** (`S1`–`S9` all PASS; `#1`–`#11` all FIXED; 0 remaining findings; `TitleBar.tsx` untouched).
  - Final static & contract gates: `npx tsc --noEmit` (0), `npm run verify:ipc` (0, 634 registered / 0 new broken), `node scripts/quality/verify-agent-contracts.mjs --diff --base d9e3a8c` (0, 26 templates / 17 skills / 5 starters), `npm run verify:design -- --base d9e3a8c` (0 errors across 64 files), `node --test scripts/quality/quality.test.mjs` (39/39), sanitizer (`[AUDIT CLEAN]`, 0 leaks).
  - Remaining before merge: (1) builder decision on `item-c0a5de974dec4b0fadb4e93692233214`; (2) local Desktop CDP E2E + visual PNG check (`npm run verify:desktop:e2e`) and follow-up on pre-existing `vitest related` `.html` asset scan error in `verify:gate`.
