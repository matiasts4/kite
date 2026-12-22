# Subagent Pro Identity & Orchestration UX

Objective: Replace pixel character avatars on individual subagent surfaces with crisp provider logos (falling back to semantic Lucide role icons) plus semantic status rings, roll up child state and hover-revealed Stop actions onto parent rows, and add zero-shift idle-child sidebar folding with `Escape` scroll-preserving drill-down. Strictly preserve Character Packs for Swarms and opt-in Autonomous Agents.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx vitest run src/lib/subagentIdentity/`.
Agent Impact: `none — UI presentation only (no changes to MCP tools, prompt compilation, policies, routines, ESTOP, or skills)`.
Does not change protected zones (`SidebarTopChrome`, `CenterShellHeader`, `DockTabBar`, `WindowCaptionOverlay`, `StatusBar`).

## Specs

- **S1 — Provider Logo + Semantic Status Ring default for individual subagents (Character Packs preserved for Swarms & opt-in Autonomous Agents)**:
  - Verbatim:
    > "Individual subagent (`scope: 'subagent'`) -> default `'provider'` (`BrandLogo` engine normalized from provider/model, falling back to semantic Lucide role icon when provider unknown), NEVER pixel pack unless explicitly opted in for a specific debug surface."
    > "Swarm (`scope: 'swarm'`) & opt-in Autonomous Agent (`scope: 'autonomous-agent'`) -> preserves user's selected Character Pack (`'pack'`)."
    > "Crisp status ring & corner-dot descriptor (`running | waiting_approval | waiting_input | completed | failed | stopped`) with semantic token keys."
  - Behavior:
    - `resolveSubagentVisualMode` resolves visual identity deterministically from `{ scope, provider, model, typeName, role, id, name, status, hasPendingApproval, hasPendingUserInput, isSwarmMember, debugSurface, debugOptInPack }`.
    - When `scope` is `'subagent'` (the default), visual mode is `'provider'` whenever a canonical `BrandLogo` engine can be normalized from `provider` or inferred from `model` prefix. When neither resolves to a known engine, mode falls back to `'role'` with a semantic role category (`browser | explore | review | architect | debug | code | orchestrator | bot`) and matching Lucide icon name.
    - Pixel Character Pack rendering (`mode: 'pack'`) is forbidden on individual subagents unless BOTH `debugSurface === true` AND `debugOptInPack === true`.
    - When `scope` is `'swarm'` (or `isSwarmMember === true` with omitted scope) or `'autonomous-agent'`, visual mode is `'pack'` and `preserveCharacterPack` is `true`, while still returning normalized `brandEngine` for secondary metadata badges.
    - `resolveStatusRingDescriptor` maps any raw lifecycle status (plus approval/input flags) onto one of 6 canonical states (`running | waiting_approval | waiting_input | completed | failed | stopped`) with Kite semantic CSS variables (`--accent`, `--warning`, `--status-running`, `--danger-ink`, `--text-tertiary`), ring style, corner-dot visibility/pulse flags, and accessibility metadata (`ariaLive`).
  - Checks: `npx vitest run src/lib/subagentIdentity/`; Wave B visual verification across all 6 callsites.

- **S2 — Parent waiting/running/failed rollup & hover-revealed per-row Stop**:
  - Verbatim:
    > "`S2` Parent waiting/running/failed rollup & hover-revealed per-row Stop"
    > "Parent status rollup (`computeParentOrchestrationRollup`: waiting > running > failed > completed priority + concise count badges)"
  - Behavior:
    - `computeParentOrchestrationRollup` aggregates child states with strict priority `waiting > running > failed > completed > stopped > idle`.
    - Waiting counts combine `waiting_approval` and `waiting_input` (exposing both individual and combined counts) so parent rows surface attention immediately.
    - Produces concise ordered count badges (`badges`) and a single-line `summaryLabel` (for example `2 waiting · 1 running`), plus `needsAttention` and `canStopAny`.
    - In Wave B live callsites, per-row Stop actions appear on hover or keyboard `:focus-visible` inside a fixed/reserved slot so row height and horizontal label truncation never shift.
  - Checks: `npx vitest run src/lib/subagentIdentity/`; Wave B hover/focus-visible Stop layout check.

- **S3 — Zero-shift idle-child sidebar folding & `Escape` scroll-preserving drill-down**:
  - Verbatim:
    > "`S3` Zero-shift idle-child sidebar folding & `Escape` scroll-preserving drill-down"
    > "Idle-child sidebar folding (`partitionSidebarChildRows`: keeps active/waiting/recent-failed visible, folds settled idle children behind a clean summary pill with zero layout shift)"
    > "`Escape` drill-down navigation stack (`DrilldownScrollStack`: captures & restores exact parent transcript `scrollTop` + focused item ID)."
  - Behavior:
    - `partitionSidebarChildRows` keeps `waiting_approval`, `waiting_input`, `running`, and recent `failed` children (within `recentFailureWindowMs`, default `300_000` ms, or untimestamped failures) visible, sorted strictly by attention bucket (`approval -> input -> running -> recentFailed`) while preserving input order within each bucket to avoid live-tick jitter.
    - Settled `completed`, `stopped`, and stale `failed` children are grouped into `foldedRows` behind a single summary pill (`summaryLabel`, `foldedCount`, `foldedBreakdown`, `preserveSlot: true`). Toggling `expanded: true` reveals settled rows below active rows while keeping `foldedRows` metadata stable so the toggle pill swaps label in place without jumping above the active rows.
    - `DrilldownScrollStack` (and pure stack helpers) records `{ viewId, scrollTop, focusedItemId, metadata, capturedAtUnixMs }`, clamps invalid/negative `scrollTop` values to `0`, deduplicates consecutive pushes of the same `viewId`, and unwinds LIFO on `handleEscape()` returning `{ handled, restored, remainingDepth }` so the caller restores exact parent transcript scroll position and focus.
  - Checks: `npx vitest run src/lib/subagentIdentity/`; Wave B sidebar fold and `Escape` drill-down CDP E2E.

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `inline`): Author pure presentation resolver `src/lib/subagentIdentity/subagentPresentation.ts` with provider/model normalization, Swarm/Autonomous-Agent pack preservation, debug-surface opt-in guard, Lucide role fallback, and semantic status-ring descriptors; cover with Vitest in `src/lib/subagentIdentity/subagentIdentity.test.ts`.
- [x] **T2** (`S2`, `S3`, Risk: `none`, route: `inline`): Author pure orchestration state helpers `src/lib/subagentIdentity/subagentOrchestrationState.ts` (`computeParentOrchestrationRollup`, `partitionSidebarChildRows`, `DrilldownScrollStack` + pure helpers); cover with Vitest in `src/lib/subagentIdentity/subagentIdentity.test.ts`.
- [x] **T3** (`S1`, `S2`, `S3`, Risk: `item 3 (shared SubagentRoleIcon prop contract consumed by 6 callsites)`, route: `wave-b`): Integrate `subagentPresentation` and `subagentOrchestrationState` across the 6 live callsites (`SubagentRoleIcon.tsx`, `SubagentActivityCard.tsx`, `ActiveChildRows.tsx`, `SubagentInspectorHeader.tsx`, `SubagentRunCard.tsx`, `SubagentRunSwitcher.tsx`) plus `SwarmActivityCard.tsx` (`scope="swarm"`) and `CustomizationsTab.tsx` (`scope="autonomous-agent"`) with hover/focus-visible per-row Stop, zero-shift idle folding pill, and `Escape` scroll-preserving drill-down *(implemented in Wave B; pending coordinator batched verification)*.
- [ ] **T4** (`S1`, `S2`, `S3`, Risk: `item 6 (cross-view visual and interaction verification gate)`, route: `wave-b`): Run `npm run verify:gate` (including Desktop CDP visual captures at `1366x840` and `960x680` plus `Escape` scroll-restore check) and confirm Swarm/Autonomous-Agent views retain Character Packs while individual subagents show Provider Logos + semantic status rings.

## Log

- **L1 (2026-12-18)**:
  > "Build the clean-room ODD-7 specification and standalone subagent identity & orchestration state engine (`odd/tasks/subagent-pro-identity-and-orchestration-ux.md`, `src/lib/subagentIdentity/`)."
  > "Exclusive file ownership (do NOT modify live mounted UI files like `SubagentRoleIcon.tsx` yet while ODD-1 E2E runs; inspect them read-only so your module and patch blueprint are 100% exact!)"
  - Wave A scope completed read-only against all 6 live callsites (`SubagentRoleIcon.tsx`, `SubagentActivityCard.tsx`, `ActiveChildRows.tsx`, `SubagentInspectorHeader.tsx`, `SubagentRunCard.tsx`, `SubagentRunSwitcher.tsx`), authoring the ODD spec, pure TS modules, unit tests, and line-level Wave B patch blueprint. Live UI edits remain deferred to Wave B (`T3`, `T4`).
- **L2 (2026-12-18)**:
  > "Wave B Live Integration — ODD-7 (`odd/tasks/subagent-pro-identity-and-orchestration-ux.md`): wire `src/lib/subagentIdentity/` across all 6 individual subagent callsites + 2 Swarm/Customizations callers."
  - Wired `SubagentRoleIcon` (`scope="subagent"` default -> `BrandLogo` or semantic Lucide fallback inside semantic status ring + optional corner dot; `scope="swarm"` and `scope="autonomous-agent"` preserve Character Packs).
  - Updated `SwarmActivityCard.tsx` (`scope="swarm"`) and `CustomizationsTab.tsx` (`scope="autonomous-agent"`).
  - Dropped redundant duplicate `<BrandLogo size={11} />` badges when the leading icon already resolves to a provider logo across `SubagentActivityCard.tsx`, `ActiveChildRows.tsx`, `SubagentInspectorHeader.tsx` (subagent hierarchy leg), `SubagentRunCard.tsx`, and `SubagentRunSwitcher.tsx`.
  - Wired `computeParentOrchestrationRollup` in `SubagentActivityCard.tsx` group header, `partitionSidebarChildRows` + fixed-slot hover/focus Stop button in `ActiveChildRows.tsx`, and `DrilldownScrollStack` `Escape` scroll/focus restoration in `SubagentInspectorHeader.tsx`.
  - Added `src/components/ui/SubagentRoleIcon.test.tsx`. Pending coordinator batched verification (`vitest`, `tsc`, `verify:gate`); note existing assertions in `ThreadRoster.test.tsx:1021` and `SubagentActivityCard.test.tsx:657` expect the removed duplicate `<BrandLogo>` badges.
