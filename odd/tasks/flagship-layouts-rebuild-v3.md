# Flagship Layouts Rebuild (Phase 2 — Composable Surface Tree Topologies)

Objective: Rebuild Kite Code's gallery Layouts on top of the Phase 1 Composable Surface Tree (`unified-extension-platform-v3.md`) into 6 unmistakable, workflow-transforming workspace topologies (`Kite Default`, `Calm Inbox`, `Code Studio`, `Orchestrator Deck`, `Architecture & Plans`, `Zen Canvas`) with Light & Dark visual craft parity and zero toy companion clones.
Branch: feat/linux-port-and-remote-nodes.
Status: planned (depends on `odd/tasks/unified-extension-platform-v3.md`).
Module: layouts-gallery.
Scope Tier: Tier 3.
Risk: item 3 (layout catalog consolidation & legacy pack migration) & item 6 (Desktop CDP E2E & Dark/Light preview regeneration).
Test runner: `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`, `npm run verify:gate`.
Agent Impact: none — targets workspace layout topologies, shell surface composition, and preview captures without altering core agent MCP tools, prompt compilation, autonomy policies, routines, ESTOP, or core agent skills.

## Specs

- **S1 — Calm Inbox (`threads` v3)**: Attention-triage sidebar (`Inbox` ↔ `Workspaces` stack), expanded `Needs You` decision cards, folded `Working` / `Snoozed` / `Settled` shelves with hover `Wake` / `Un-settle`, 760px calm reading column, and on-demand full-height `files` / `diffs` right stack.
- **S2 — Code Studio (`workbench` + `review` unified v3)**: Real `FilesView` + `CodeEditorPane` + `DiffsView` with in-place `Code | Review` stack switch, nested git worktrees, **inline diff line-commenting batched to the active agent**, and clean bottom status strip (branch, PR, CI, ports).
- **S3 — Orchestrator Deck (`board` + `mission` unified v3)**: Coordinator -> nested Subagent hierarchy with rolled-up question counts, background shell/workflow step badges (`review-round 2/5`), `Focus (F)` dim mode isolating `Needs You` beside the live workspace, and pane-header `ctx %` (>75% warning) + prompt-cache expiry (`exp.`) with 1-click `Clear + Recap`.
- **S4 — Architecture & Plans (`plans` v3)**: Interactive pan/zoom Plan DAG canvas (`odd/tasks` + git worktrees) paired with formatted inline-editable Markdown/Mermaid spec pane beside the live thread.
- **S5 — Zen Canvas (`zen` v3) & Kite Default Polish**: Centered 780px typography-first reading canvas with hover-only edge rail, `Ctrl+Shift+Enter` instant chrome toggle, single rescue pill when another agent blocks, and Light/Dark studio preview regeneration.

## Tasks

- [ ] **T1** (`S1`, Risk: `item 3`): Build `Calm Inbox` v3 surface tree, folded shelves, and attention triage model.
- [ ] **T2** (`S2`, Risk: `item 3`): Unify `Code Studio` (`Code | Review` stack) and add inline line-comment batching to Kite's native `DiffsView`.
- [ ] **T3** (`S3`, Risk: `item 3`): Build `Orchestrator Deck` (Coordinator -> Subagent tree, `F` Focus dim mode, pane-header context & cache-expiry pills) and migrate retired `board`/`mission` legacy IDs cleanly.
- [ ] **T4** (`S4`, Risk: `item 3`): Wire `Architecture & Plans` layout to the visual Plan DAG + formatted Markdown spec surface.
- [ ] **T5** (`S5`, Risk: `item 6`): Rebuild `Zen Canvas`, regenerate Dark & Light `.webp` previews, sync Rust offline catalog, and pass Tier 3 gate + Sentinel audit.

## Log

- **L1 (2026-12-16 — Queued as Phase 2 of 4-ODD Platform Restructuring Program)**: Created clean-room Phase 2 ODD queued immediately behind `odd/tasks/unified-extension-platform-v3.md`.
