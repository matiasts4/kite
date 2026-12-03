# Subagent & Orchestration Visual Overhaul

Objective: Unify subagent and swarm iconography under Lucide + dual role/provider identity, upgrade timeline subagent/group/swarm cards with live execution peek rails, file diff chips, and parallel fleet progress bars, expose lightweight step/file/usage/branch telemetry from Rust, streamline the RightDock inspector and left sidebar active-child tree, and upgrade Swarm Board into an interactive SVG topology and roster surface.
Branch: `feat/agents-platform-v4`. Do not commit on `main`.
Delivery strategy: `ask-on-risk`.
Test runner: `npx tsc --noEmit`, `npx vitest run src/components/ui/AgentStatusIndicator.test.tsx src/components/views/chat/SubagentActivityCard.test.tsx src/components/views/chat/ChatItemRow.test.tsx src/components/views/subagents/SubagentInspectorView.test.tsx src/components/views/subagents/SwarmBoardInspector.test.tsx src/components/sidebar/ThreadRoster.test.tsx src/components/RightDock.test.tsx`, `cargo test --manifest-path src-tauri/Cargo.toml chat::subagents chat::threads`, `npm run verify:gate -- --tier scoped --spec orchestration --rebuild-rust`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

### S1. Unified Lucide Role Iconography & Dual Role/Provider Identity
User words: "Quiero mejorar íconos en la forma en que se ven."
Acceptance:
- `src/components/ui/SubagentRoleIcon.tsx` replaces hand-drawn SVG `<path>` primitives with Lucide icons (`Globe`, `Compass`, `ShieldCheck`, `Layers`, `Bug`, `Code2`, `Waypoints`, `Cpu`) at `strokeWidth={1.65}` while preserving `resolveAgentRoleKind`, `AgentRoleKind`, `data-testid="subagent-role-icon"`, and `data-role-kind={kind}`.
- `SubagentRoleIcon` supports `variant?: 'plain' | 'badge'` (`'plain'` default); `'badge'` renders a `22x22px` `var(--vl-radius-sm)` container with semantic token tints (`color-mix` using `--accent`, `--status-running`, `--warning`, `--text-primary`, `--text-secondary`) and suppresses bright green completed override on badge variants to eliminate double-green status clutter.
- `src/components/dockIcons.tsx` updates `SubagentsGlyph` from `GitFork` to `Waypoints`.
- `src/components/views/chat/activityGlyph.tsx` updates the `subagent` activity glyph from `BotIcon` to `Waypoints`.
- `src/components/views/chat/ChatWorkLog.tsx` keeps consistent English copy (`'Open agent'` / `'Open thread'`).
- Subagent cards, inspector headers, switcher options, and sidebar child rows pair `SubagentRoleIcon` (role semantic) with `BrandLogo` (provider identity) where provider metadata exists.

### S2. Timeline Subagent Live Execution Strip, Parallel Fleet Container & Swarm Card v2
User words: "el cómo se ven los subagentes en los threads... Completa todas las fases y luego ya me dices cómo se ve."
Acceptance:
- `src/types/index.ts` adds `SubagentStepPreview`, `SubagentChangedFilesSummary`, and `SubagentRunUsage` plus optional telemetry fields (`recentSteps`, `changedFilesSummary`, `usage`, `branchName`) on `SubagentRun`, optional `model`/`latestActivity`/`stepCount` on `ActiveSubagentSummary`, and optional `effort` on `SwarmMember`.
- `SubagentActivityCard.tsx` renders:
  - A strict single-line (`flex-wrap: nowrap`) header with `<SubagentRoleIcon variant="badge" size={13} />`, role title, `<BrandLogo />` + short model pill, `<GitBranch />` + `branchName || workspaceMode` pill (omitting `inherit`), clickable changed-files diff pill (`+A -D`, opening `openDiffsInRightDock` via non-nested sibling/trigger separation), single status/clock/step slot on the right, and Lucide `ChevronRight` only when inspectable.
  - A sibling inline `Stop` button on hover/focus while running and `threadId` is available, calling `stopSubagentRun` with explicit `console.warn` error logging.
  - A live mini-stream peek rail (`2–3` recent steps from `run.recentSteps` or `run.items` with `<ActivityGlyph size={12} />`, highlighting the newest item with `.live-tool-shine`) while `running`, collapsing cleanly to a single preview line on settle.
- `SubagentGroupRow` upgrades parallel `2+` subagent groups into a `rounded-card` fleet container with a segmented status progress bar (`.chat-subagent-fleet-bar`), an icon-only (`aria-hidden="true"`, no child role text labels) collapsed role strip, hairline tree connectors, and a responsive 2-column grid when container width `>= 640px`.
- `SwarmActivityCard.tsx` uses `<SubagentRoleIcon typeName="orchestrator" variant="badge" />` and enriches member chips with role icons and optional `BrandLogo`.
- Option 1 non-red failure styling and `--glass-subagent-card-bg` / `--glass-subagent-card-hover-bg` token rules in `chat-subagents.css` remain strictly compliant.

### S3. Lightweight Rust Subagent Telemetry & Payload Slimming Parity
Acceptance:
- `src-tauri/src/chat/subagents/types.rs` adds `SubagentStepPreview`, `SubagentChangedFilesSummary`, `SubagentRunUsage`, and optional fields `recent_steps`, `changed_files_summary`, `usage`, `branch_name` on `SubagentRun`.
- `src-tauri/src/chat/subagents/events.rs` adds `summarize_recent_steps` (capped to 3 items) and `summarize_changed_files` (unique file count, additions, deletions, paths capped to 8), emits them in `subagentStepsUpdated`, and preserves `strip_external_run_items` (`items: []` on `subagentRunUpdated`).
- `src-tauri/src/chat/subagents/lifecycle.rs` snapshots child `usage`, `gitBranch` (with `kite/subagent-<short>` fallback from `worktreePath` when `workspaceMode == "branch"`), `recentSteps`, and `changedFilesSummary` into `subagentRuns` during `sync_child_thread_to_parent`.
- `src-tauri/src/chat/threads.rs` includes `model`, clipped `latestActivity`, and `stepCount` in `active_subagent_summaries`.

### S4. RightDock Inspector De-Chroming, Visual Lineage & Actionable Telemetry Footer
Acceptance:
- `SubagentInspectorHeader.tsx` replaces raw Unicode arrows (`←`, `➔`) with Lucide icons (`ArrowLeft`, `ArrowRight`, `ExternalLink`, `Waypoints`, `Square`, `GitBranch`) while preserving existing accessible button names (`sr-only` compatibility), renders a visual `Main -> Subagent` lineage pill pairing `BrandLogo`s, and never renders literal `Working` text in header/overview.
- `SubagentRunSwitcher.tsx` and `SubagentRunCard.tsx` use Lucide icons (`ChevronDown`, `ChevronRight`, `Square`, `GitBranch`), `SubagentRoleIcon variant="badge"`, `<BrandLogo />` inside model badges, and changed-files diff chips (`+A -D`) when edits exist.
- `SubagentStepStream.tsx` adds Lucide icons to `Task Brief` and upgrades `[data-testid="subagent-readonly-footer"]` with telemetry (`steps`, `+A -D`, token count) plus `Copy output`, `Open diffs` (when changed files exist), and `Focus main thread`.
- `SubagentInspectorView.tsx` replaces the empty-state ghost hero figure with a crisp `Waypoints` emblem and adds a `"Configure subagents"` CTA calling `openSettingsTab('subagents')`.
- `GlobalSubagentsView.tsx` adds a compact live/waiting/total summary strip and `<BrandLogo />` in parent thread group headers while keeping all existing tab controls intact.
- `inspector.css` preserves `--glass-subagent-card-bg`, `--glass-subagent-card-hover-bg`, `--menu-plate` + `backdrop-filter: none;` on `.subagent-switcher__popover`, zero `--danger-ink` on failed elements, and zero hardcoded hex colors or arbitrary radii/heights.

### S5. Left Sidebar Orchestration Chip & Tree Connectors
Acceptance:
- `ThreadRoster.tsx` updates `.chat-thread-row__children-toggle` to show a compact `<Waypoints size={10} />` + active count + chevron while preserving `aria-label` and `aria-expanded`.
- `ActiveChildRows.tsx` and `src/components/sidebar/types.ts` surface `SubagentRoleIcon`, `BrandLogo`, L-branch CSS tree connectors in `sidebar-pro.css`, and live micro-activity tooltip/caption from `latestActivity`.

### S6. Swarm Board Interactive SVG Topology, Catalog-Assisted Roster & Feed Polish
User words: "El tema del Swarm Command Center, no sé exactamente si es que nos llegará a servir... Pero bueno, implementalo y luego vemos qué tal queda."
Acceptance:
- `SwarmBoardInspector.tsx` compacts the overview header (`Waypoints` icon, worker ratio badge, icon-paired subtabs) and passes `onInspectWorker`, `subagentRuns`, and `parentProvider` to `SwarmActivityGraph`.
- `SwarmActivityGraph.tsx` renders an interactive SVG topology (`data-testid="swarm-topology-svg"`) with top-center Coordinator node, clickable bottom Worker nodes invoking `onInspectWorker(member)`, deduplicated curved Bezier handoff edges with arrowheads and baton flow animation (paused under `prefers-reduced-motion` and minimized window), stall markers, and a chronological handoff trail below.
- `SwarmRosterTab.tsx` adds `<SubagentRoleIcon variant="badge" />`, `<BrandLogo />`, step counts, Lucide action icons, and lazy `listChatProviderModels` quick-pick chips alongside the existing custom model input.
- `SwarmBoardFeed.tsx` adds deterministic author tone accents, role/coordinator icons, and reply/stall left accents while keeping exact channel filter button labels (`All`, `#<channel>`).
- `swarm-board.css` uses zero hardcoded hex colors, zero arbitrary radii, and zero forbidden control heights.

---

## Tasks

- [x] **T1 (S1, S2 types)**: Create ODD spec + Engram mirror, update shared TS types in `src/types/index.ts`, add `formatCompactModelLabel` in `src/lib/subagentNav.ts`, and upgrade `SubagentRoleIcon.tsx`, `agent-indicators.css`, and `dockIcons.tsx`. — **Route**: `inline` (parent foundation for parallel surface contract). — **Commit**: deferred (uncommitted on `feat/agents-platform-v4` — shared WIP working tree contains prior uncommitted v4 hunks in overlapping files).
- [x] **T2 (S3)**: Implement Rust `SubagentRun` / `ActiveSubagentSummary` telemetry (`types.rs`, `events.rs`, `lifecycle.rs`, `threads.rs`, `tests.rs`). — **Route**: `delegated (Worker A: rust-subagent-telemetry)` — **Trigger**: `Writer trigger (a) parallelism: independent backend telemetry surface`. — **Commit**: deferred (uncommitted on `feat/agents-platform-v4`).
- [x] **T3 (S1–S2)**: Upgrade in-thread timeline cards (`activityGlyph.tsx`, `ChatWorkLog.tsx`, `useSubagentEvents.ts`, `SubagentActivityCard.tsx`, `SwarmActivityCard.tsx`, `chat-subagents.css`, `SubagentActivityCard.test.tsx`, `ThreadVoiceMode.test.tsx`). — **Route**: `delegated (Worker B: timeline-subagent-cards)` — **Trigger**: `Writer trigger (a) parallelism: disjoint timeline UI surface`. — **Commit**: deferred (uncommitted on `feat/agents-platform-v4`).
- [x] **T4 (S4–S5)**: Upgrade `RightDock` inspector & left sidebar child tree (`subagents/*` inspector views, `inspector.css`, `SubagentInspectorView.test.tsx`, `threadInteraction.ts`, `ActiveChildRows.tsx`, `ThreadRoster.tsx`, `sidebar-pro.css`, `sidebar/types.ts`, `ThreadRoster.test.tsx`). — **Route**: `delegated (Worker C: rightdock-and-sidebar)` — **Trigger**: `Writer trigger (a) parallelism: disjoint dock & sidebar UI surface`. — **Commit**: deferred (uncommitted on `feat/agents-platform-v4`).
- [x] **T5 (S6)**: Upgrade Swarm Board topology SVG, roster, and feed (`SwarmBoardInspector.tsx`, `SwarmActivityGraph.tsx`, `SwarmBoardFeed.tsx`, `SwarmRosterTab.tsx`, `swarmBoardHelpers.ts`, `swarm-board.css`, `SwarmBoardInspector.test.tsx`). — **Route**: `delegated (Worker D: swarm-command-center)` — **Trigger**: `Writer trigger (a) parallelism: disjoint swarm UI surface`. — **Commit**: deferred (uncommitted on `feat/agents-platform-v4`).
- [x] **T6 (S1–S6)**: Integrate, fix Round 1 Verifier findings (`formatCompactModelLabel`, Swarm card non-shrinking count/seq pills, `.chat-swarm-dot--killed` and `.subagent-inspector__header` Option 1 non-red overrides, loading state placeholder, `parentProvider` wiring, `threadInteraction.ts` `latestActivity` merging, and `scripts/e2e/specs/orchestration.e2e.mjs` `1366x840`/`960x680` captures), run full checks and Round 2 Independent Visual QA Verifier (`APPROVE`). — **Route**: `inline + Independent read-only Verifier` — **Trigger**: `Verification trigger / Tier 3 Lane 4`. — **Commit**: deferred (uncommitted on `feat/agents-platform-v4`).

---

## Log

- **L1 (Original Request)**: "Mira, quiero que examines muy, pero muy detalladamente toda la parte visual de nuestra parte de subagentes. Orquestación, el cómo se ven los subagentes en los threads. Y todo ese tipo de cosas. Básicamente porque quiero mejorarlo bastante, quiero escuchar propuestas. Quiero mejorar íconos en la forma en que se ven. Porque siento que, a comparación de otras plataformas, estamos bastante atrás en esa visualización. Y me gustaría mejorarlo. Bastante, la verdad." -> Follow-up authorization: "Okey, quiero que pases a implementar como tal. Me gustaría que lo hagas utilizando varios subagentes. Em Completa todas las fases y luego ya me dices cómo se ve. El tema del Swarm Command Center, no sé exactamente si es que nos llegará a servir. Quiero decir eh, utilizamos varios, varias delegaciones. Varios subagentes. Pero no se ve como una swarm en sí. Pero bueno, implementalo y luego vemos qué tal queda."
- **L2 (Verification & Round 2 Visual QA Evidence)**:
  - Rust: `cargo test --manifest-path src-tauri/Cargo.toml chat::subagents chat::threads -- --test-threads=1` -> `72 passed; 0 failed` (`55` `chat::subagents` + `17` `chat::threads`).
  - Frontend tests: `npx vitest run` across all 8 modified suites (`AgentStatusIndicator`, `SubagentActivityCard`, `ChatItemRow`, `ThreadVoiceMode`, `SubagentInspectorView`, `SwarmBoardInspector`, `ThreadRoster`, `RightDock`) -> `Test Files 8 passed (8), Tests 139 passed (139)`.
  - TypeScript: `npx tsc --noEmit` -> `0` errors in any modified ODD file (only 4 pre-existing unrelated WIP errors in `src/lib/operator/argosInstructions.test.ts`).
  - Design & IPC & Sanitizer: `node scripts/quality/verify-design.mjs --strict --files ...` across all 29 modified frontend/CSS files -> `Errors: 0 | Warnings: 0` (`PASS`); `npm run verify:ipc` -> `PASS` (zero new broken IPC contracts); `node .kite/sanitizer/audit-references.mjs --check` -> `[AUDIT CLEAN] Scanned 570 file(s). Zero reference leaks detected.`
  - Global `verify:gate -- --tier scoped --spec orchestration --rebuild-rust` halted before `e2e` on a pre-existing unrelated Argos WIP Vitest failure (`src/components/views/settings/argos/ArgosAudioSection.test.tsx:231`) across the 492-file dirty working tree; isolated `npm run verify:desktop:e2e -- --spec orchestration` (after `--rebuild-rust` build) passed `[PASS] ORCH-E2E-01 (22153ms)` (`1/1 passed, 0 failed`), producing `test-results/e2e/2026-11-29T18-41-52-727Z/ORCH-E2E-01` (9 screenshots across `1366x840` and `960x680` covering live parallel running, settled fleet, detail inspector, Swarm Feed, `Activity Graph` SVG, Roster, and Option 1 non-red collapsed/expanded failure).
  - Independent Visual QA Verifier Round 1 returned `REJECT` (5 concrete layout/wiring/selector defects, fixed and re-verified); Round 2 returned `VERDICT: APPROVE` across all specs `S1`–`S6` and all 9 captured PNGs (with 1 non-blocking polish note on `.chat-subagent-card--active:hover` specificity).
  - Git commits deferred cleanly so shared WIP files on `feat/agents-platform-v4` do not mix unrelated uncommitted changes.
