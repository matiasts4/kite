# Flagship Developer Instrument Mods — Wave 1 (Phase 3)

Objective: Build Wave 1 of high-craft, domain-native developer instrument Mods on Kite's v3 unified extension platform (`InstrumentPrimitives`, `ModOverlayHost`, `extensionSharedBus`, `SurfaceRegistry`) — shipping `Git Graph & PR Workbench`, `Live Plan & Blueprint Map`, `Decisions & Findings Inbox`, and `Browser DOM Annotator` while retiring superseded generic card-stack mods cleanly.
Branch: feat/linux-port-and-remote-nodes.
Status: completed (Phase 3 of 4 — implemented, verified, and Sentinel-approved).
Module: mods-gallery-wave-1.
Scope Tier: Tier 3.
Risk: item 2 (git/PR action confirmation guards & browser DOM bridge sanitization), item 3 (shared mod catalog & cross-mod diff/node handoff), item 6 (Tier 3 gate & live previews).
Test runner: `npx vitest run src/components/mods/`, `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `npm run verify:gate`.
Agent Impact: none — developer UI instruments consuming read-only git/PR/ODD/browser inspection data and dispatching allowlisted user-gesture intents.

## Specs

- **S1 — Git Graph & PR Workbench (`git-workbench`, supersedes `git-timeline`)**: Multi-lane colored SVG commit/branch graph, branch/remote/tag/HEAD chips, split commit-details inspector, safe confirmation dialogs (checkout/merge/rebase/stash), and GitHub PR tabs (`Overview`, `Comments` -> "Send N unresolved to agent", `Checks` -> "Fix failing CI with agent", `Files` -> hands diff patch to `DiffsView` via `extensionSharedBus`).
- **S2 — Live Plan & Blueprint Map (`plan-blueprint-map`, upgrades `agent-radar`)**: Pan/zoom DAG canvas (`odd/tasks/*.md` with git worktree/branch `INFERRED` fallback) showing live agent editing arcs (`Editing · file.ts ×3 · 12s`) and dashed recent agent trails, paired with a live Mermaid Architecture Blueprint tab where pressing `E` on any node sends a scoped change request to the active agent.
- **S3 — Decisions & Findings Inbox (`decisions-inbox`, upgrades `approvals-triage`)**: 3-tab structured supervision console (`Asks` with Recommendation + Rationale + `1-9` instant keys + snooze | `Finds` non-blocking bugs/follow-ups noticed mid-run | `PRs` awaiting review), plus self-collapsing `sidebar.top-bar` alert strip and `titlebar.pill`.
- **S4 — Browser DOM Annotator (`browser-annotator`)**: Integrated into RightDock Browser: `Pick` element inspector outline + `Notes` numbered pin overlays with intent/priority dispatching selector + DOM snippet + screenshot + notes directly to the active agent, plus live bounding-box overlay showing elements currently inspected by an agent.

## Tasks

- [x] **T1** (`S1`, Risk: `item 2 & 3`): Build multi-lane SVG `Git Graph & PR Workbench` (Rust git-graph/PR IPC + Studio Instrument UI + `DiffsView` handoff via `extensionSharedBus`).
- [x] **T2** (`S2`, Risk: `item 3`): Build pan/zoom `Live Plan & Blueprint Map` canvas with `odd/tasks` DAG, git-inferred fallback, live agent trail overlay, and Mermaid node edit requests.
- [x] **T3** (`S3`, Risk: `item 3`): Build 3-tab `Decisions & Findings Inbox` with recommendation/rationale decision cards, `1-9` shortcuts, and snooze persistence.
- [x] **T4** (`S4`, Risk: `item 2 & 3`): Build `Browser DOM Annotator` overlay (`Pick` + numbered `Notes` -> active thread dispatch).
- [x] **T5** (`S1-S4`, Risk: `item 6`): Retire superseded toy mods cleanly via legacy mapping, regenerate Studio `.webp` previews, sync Rust offline catalog, and pass Tier 3 gate + Sentinel audit.

## Log

- **L1 (2026-12-16 — Queued as Phase 3 of 4-ODD Platform Restructuring Program)**: Created clean-room Phase 3 ODD queued behind Phase 1 foundation.
- **L2 (2026-12-16 — Full Multi-Phase Parallel Execution Authorized)**: User authorized attacking all dependent ODDs in parallel with `gemini-4-neon` subagents and maximum craft detail. Launched Wave A (`T1`, `T2`, `T3`, plus Rust backend IPCs) and queued Wave B (`T4`).
- **L3 (2026-12-16 — Completed, Verified & Sentinel-Approved)**:
  - **Delivered**: `Git Graph & PR Workbench` (`git-workbench` + `src-tauri/src/git_workbench_ipc.rs` + `GitWorkbenchMod.tsx`/`GitWorkbenchPrPane.tsx`/`gitGraphLayout.ts`), `Live Plan & Blueprint Map` (`plan-blueprint-map` + `PlanBlueprintMapMod.tsx`/`planBlueprintGraph.ts`), `Decisions & Findings Inbox` (`decisions-inbox` + `DecisionsInboxMod.tsx`/`decisionsInboxStore.ts`), `Browser DOM Annotator` (`browser-annotator` + `BrowserDomAnnotator.tsx`/`browserDomAnnotatorStore.ts` wired into `BrowserInspectorDrawer.tsx`), `registerBuiltInModRenderers.ts`, legacy retirement mappings in `legacyMods.ts`, Studio `.webp` previews, and synced Rust offline `mod_catalog.rs`.
  - **Observed Verification**: `npx tsc --noEmit` (0 errors), `npm run verify:ipc` (PASS), `npm run verify:design` (0 errors / 229 files), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`), `cargo test -p kite-templates` (41/41 PASS), `cargo check --bin kite-code` (PASS), `cargo test --bin kite-code -- --test-threads=1 git_workbench_ipc::` (PASS within 18/18 IPC batch), `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews` (PASS), `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync` (PASS), and Vitest suites (`gitGraphLayout`, `GitWorkbenchMod`, `planBlueprintGraph`, `PlanBlueprintMapMod`, `decisionsInboxStore`, `DecisionsInboxMod`, `browserDomAnnotatorStore`, `BrowserDomAnnotator`, `modRegistry`, `legacyMods` — 100% PASS).
  - **Independent Sentinel Audit** (`thread:7039e54a-fab3-4492-8ccf-acfd15795b3f`, `gemini-4-neon`): **`VERDICT: APPROVE`** (verified git ref arg-injection guards, `run_git`/`hidden_command` hygiene, DOM snippet sanitization & pin bounds, clean-room audit, and catalog parity).
