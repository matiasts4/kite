# Git Steward — Autonomous Repository Hygiene

Objective: Give agents dependable, autonomous git management. Dirty work becomes reviewable Conventional Commits, stale worktrees and branches are cleaned up, protected branches and the pre-commit sanitizer are enforced in code (not only by prompt discipline), and push/PR stays an explicit, gated action — so the repo stays clean even with many agents working in parallel.
Status: proposed. Branch: TBD. Delivery: `ask-on-risk`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code git::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat::subagents::worktree::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code routines::`, `npx vitest run src/components/views/diffs/<touched>.test.tsx`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: yes — upgrades the `hygiene-commit-steward` template and `daily_commits` routine preset (`agent_templates.rs:808-823`, `routines.rs`), the `conventional-slice-commit` playbook, and the `work-unit-commits` skill contract. Requires frontend catalog parity (`agentTemplatesCatalog.ts`, `agentPresets.ts`), an `AGENT_CONTRACT_VERSION` bump with reconciliation, and `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

> Source: `## Log` L1 ("un buen manejo de Git"). Behavior details are proposals from the 2026-12-12 git audit; **Assumption** items need confirmation.

- **S1 — Hard git safety in code (`git.rs`)**:
  - Finding: `commit_workspace_changes_sync` (`git.rs:922-960`) and `push_workspace_changes_sync` (`git.rs:985`) have no protected-branch guard, no force-push block, and no sanitizer pre-flight; these rules live only in `AGENTS.md` and skills.
  - Behavior: Commit and push run a pre-flight. The sanitizer `node .kite/sanitizer/audit-references.mjs --check` runs when present and blocks on failure; a secret/path scan runs too. Direct commits by agents to `main`/`master` are blocked. Force push is never available to agents. Users can override from the UI with an explicit confirmation.
  - Checks: `git::` tests for sanitizer-fail block, protected-branch block for agent-origin commits, and user override path.

- **S2 — Work-unit commit proposals (`git.rs`, `DiffsCommitBar.tsx`, `DiffsToolbar.tsx`)**:
  - Behavior: The steward groups dirty files into coherent work units (by ODD/task link, module seam, and test+code pairing; ~400 authored lines is a planning heuristic, not a cap), drafts Conventional Commit messages with no AI attribution, and runs targeted checks per unit. The Diffs view shows the proposed slices with one-click "Commit slice" / "Commit all". Under effective `fullAccess` on a non-protected branch, agents/routines may commit their own units locally without asking **only when the target workspace explicitly opted in** via host-local `autonomy_workspace_policies` (default OFF for every workspace; zero hardcoded project names).
  - Checks: unit tests for grouping determinism and message format; Vitest for the proposal UI.

- **S3 — Checkpoints at task boundaries (`chat/checkpoints.rs`)**:
  - Finding: hidden pre-turn checkpoints already exist (`refs/kite/checkpoints/<thread>/<run>`).
  - Behavior: When an ODD task is checked off with verified evidence, the steward proposes (or, under `fullAccess` on a feature branch, creates) a real work-unit commit referencing the ODD task id (**Assumption**: the task id goes in the commit body, not the subject).
  - Checks: test that checking off a task produces one proposal linked to its files.

- **S4 — Stale worktree & branch cleanup (`chat/subagents/worktree.rs`, `chat/swarm/actions.rs`, `agent_campaigns/`)**:
  - Behavior: `list_stale_worktrees` finds subagent, swarm, and campaign worktrees whose branch is merged, or that are older than a TTL with no live thread. Clean merged ones are pruned automatically (`git worktree prune` + delete merged `auto/*` branches). Dirty or unmerged ones surface as a single cleanup card that requires confirmation.
  - Checks: tests with a temp repo for merged/clean auto-prune and dirty/unmerged confirmation.

- **S5 — Branch hygiene**:
  - Behavior: When an agent starts write work on a protected branch, it creates `feat/<slug>` or `fix/<slug>` first. Long-lived branches with many uncommitted files trigger a steward suggestion instead of piling up.
  - Checks: unit test for auto-branch on protected start.

- **S6 — Release notes & PR slicing drafts**:
  - Behavior: The steward drafts release notes from verified `git log` and proposes chained PR slices per the `chained-pr` skill. `git push` and PR creation are always explicit user actions.
  - Checks: draft generation unit test; assertion that no push is issued without user action.

- **S7 — Steward template upgrade**:
  - Behavior: `hygiene-commit-steward` uses S1–S6 as tools rather than prompt-only instructions, and publishes a trust table:

    | Action | Auto under `fullAccess` (feature branch) | Always asks |
    | :--- | :---: | :---: |
    | Local work-unit commit | ✅ | |
    | Prune clean merged worktree | ✅ | |
    | Create feature branch | ✅ | |
    | Remove dirty/unmerged worktree | | ✅ |
    | Commit to protected branch | | ✅ |
    | Push, PR, history rewrite | | ✅ |

  - Checks: `npm run verify:agent-contracts`; template reconciliation test.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 2 (commit/push guards), item 3 (shared git IPC)`, route: `delegated`): Pre-flight sanitizer + protected-branch + fail-closed origin/actor + destructive/force-push guards in `git.rs` (`13/13` `git::tests` PASS, Gemini 4 Neon Sentinel `VERDICT: APPROVE`).
- [ ] **T2** (`S2`, Risk: `item 3 (new IPC)`, route: `delegated`): Work-unit grouping + messages + Diffs proposal UI.
- [ ] **T3** (`S3`, Risk: `none`, route: `delegated`): Task-boundary commit proposals.
- [ ] **T4** (`S4`, Risk: `item 1 (deleting worktrees/branches)`, route: `delegated`): Stale worktree/branch detection and cleanup.
- [ ] **T5** (`S5`, `S6`, Risk: `none`, route: `delegated`): Branch hygiene + release-notes/PR-slice drafts.
- [ ] **T6** (`S7`, Risk: `item 3 (template contract)`, route: `delegated`): Steward template upgrade + catalog parity + contract bump.
- [ ] **T7** (`S1–S7`, Risk: `item 1, 2, 3`, route: `inline + independent verifier`): Tier 3 gate, `verify:agent-contracts`, sanitizer, independent verifier, ODD update.

---

## Log

- **L1 (2026-12-12 — Verbatim request; external product names redacted per public-ODD policy)**:
  > "Mira, mi idea principal en sí en la aplicación es mejorar bastante la parte de autonomía. En la parte de agentes, en la parte de que los agentes tengan como la intención de hacer cosas. Em, proponerme ideas para trabajar. O que hagan autónomamente algunas tareas. Por ejemplo, el tema de los cómics, un buen manejo de Git."
  - Note: "cómics" is a speech-to-text transcription of "commits".
- **L2 (2026-12-12 — Audit evidence)**: `git.rs` exposes 13 IPC commands (read + write) with `run_git` hidden execution. Worktrees are provisioned and merged for subagents, swarms, and campaigns. There is no auto-commit engine, and commit hygiene is prompt/skill-driven (`hygiene-commit-steward`, `work-unit-commits`). The current branch carries mixed dirty files from parallel agents, which is the pain this ODD targets.
- **L3 (2026-12-12 — Per-workspace opt-in scope & Bloque 1 coupling)**:
  > "Mm, sí confirmo, aunque bueno. Hay que tener ciertas consideraciones que para este proyecto, en este caso, sí lo confirmo, pero para otros. No lo hago. Quiero decir, para el proyecto de. kite si quiero dejarlo pero para otro como conecta logistica no lo quiero hacer"
  - Coupled `S1` (hard git guards in `git.rs`: protected branch block, force-push block, hygiene/secret/attribution scan, and clean-room sanitizer pre-flight) directly with `global-agent-routine-full-access.md` S7 so autonomous routine local commit/merge never runs without code-level guards and is strictly opt-in per workspace (default OFF for all workspaces).
  - Verified `T1` (`S1`) green: `git::tests` **13/13 PASS** (protected branch block, fail-closed non-human origin/actor, pre-staging secret/attribution/`.env` block, sanitizer pre-flight, `--force`/`--mirror`/`--delete`/`:refspec` agent rejection, human `forceWithLease` preservation) and Gemini 4 Neon Sentinel `VERDICT: APPROVE`.
