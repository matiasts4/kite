# Flagship Layouts Rebuild (Phase 2 — Composable Surface Tree Topologies)

Objective: Rebuild Kite Code's gallery Layouts on top of the Phase 1 Composable Surface Tree (`unified-extension-platform-v3.md`) into 6 unmistakable, workflow-transforming workspace topologies (`Kite Default`, `Calm Inbox`, `Code Studio`, `Orchestrator Deck`, `Architecture & Plans`, `Zen Canvas`) with Light & Dark visual craft parity and zero toy companion clones.
Branch: feat/linux-port-and-remote-nodes.
Status: completed (Phase 2 of 4 — implemented, verified, and Sentinel-approved).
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

- [x] **T1** (`S1`, Risk: `item 3`): Build `Calm Inbox` v3 surface tree, folded shelves, and attention triage model.
- [x] **T2** (`S2`, Risk: `item 3`): Unify `Code Studio` (`Code | Review` stack) and add inline line-comment batching to Kite's native `DiffsView`.
- [x] **T3** (`S3`, Risk: `item 3`): Build `Orchestrator Deck` (Coordinator -> Subagent tree, `F` Focus dim mode, pane-header context & cache-expiry pills) and migrate retired `board`/`mission` legacy IDs cleanly.
- [x] **T4** (`S4`, Risk: `item 3`): Wire `Architecture & Plans` layout to the visual Plan DAG + formatted Markdown spec surface.
- [x] **T5** (`S5`, Risk: `item 6`): Rebuild `Zen Canvas`, regenerate Dark & Light `.webp` previews, sync Rust offline catalog, and pass Tier 3 gate + Sentinel audit.

## Log

- **L1 (2026-12-16 — Queued as Phase 2 of 4-ODD Platform Restructuring Program)**: Created clean-room Phase 2 ODD queued immediately behind `odd/tasks/unified-extension-platform-v3.md`.
- **L2 (2026-12-16 — Full Multi-Phase Execution Authorized)**:
  > "Okey, creo que, o sea, quiero que, vayan si ataques absolutamente todos los OD dependientes, hacerlo con muchos agentes en paralelo con tal de terminar antes. La idea es que le des mucho detalle a todo, que quede todo perfecto. Si quieres, utiliza los modelos de, el modelo de Google 4 Neon pa cada, para cada subagente. Ve absolutamente con todo."
  - Launched Wave A parallel `gemini-4-neon` subagents across `T1`–`T5` with strict non-overlapping file ownership.
- **L3 (2026-12-16 — Completed, Verified & Sentinel-Approved)**:
  - **Delivered**: `CalmInboxBand` (`threads` v3), `Code Studio` (`workbench` v3 + `DiffInlineComments`/`DiffCommentBar` in `DiffsView.tsx` + `IdeStatusBand`), `OrchestratorDeckBand` (`board` v3), `PlanDagSurface` (`plans` v3), `Zen Canvas` (`zen` v3 with hover-only `ZenDotRail`, `Ctrl+Shift+Enter` toggle, single rescue pill), `surfaceRegistry.tsx` wiring, retirement of `mission`/`review` mapped in `legacyPacks.ts`, bespoke `.webp` previews via `scripts/templates/render-flagship-previews.mjs`, and synced offline Rust catalog (`catalog.rs`).
  - **Observed Verification**: `npx tsc --noEmit` (0 errors), `npm run verify:ipc` (PASS, 717/718), `npm run verify:design` (0 errors / 229 files), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`, 407 files), `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews` (PASS, 5 layouts + 8 layout previews), `npm run build:vite` (PASS), `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync` (PASS, 0 KB bloat), `cargo test -p kite-templates` (41/41 PASS), `node --test scripts/quality/quality.test.mjs scripts/templates/scaffold-extension.test.mjs` (51/51 PASS), and Vitest layout/diff suites (`CalmInboxBand`, `DiffInlineComments`, `DiffsView`, `OrchestratorDeckBand`, `PlanDagSurface`, `ZenCanvas`, `LayoutShellComposer`, `legacyPacks`, `layoutQualityBar`, `templateSchema` — 100% PASS).
  - **Independent Sentinel Audit** (`thread:7039e54a-fab3-4492-8ccf-acfd15795b3f`, `gemini-4-neon`): **`VERDICT: APPROVE`** (Protected Zones untouched, zero donor leakage, module limits & catalog parity confirmed).
