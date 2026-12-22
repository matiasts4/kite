# Subagent RightDock Default & Detail Polish

- **Slug**: `subagent-rightdock-default-and-detail-polish`
- **Status**: `completed`
- **Module**: `src/components/views/chat/SubagentActivityCard.tsx`, `src/components/views/subagents/{SubagentInspectorView.tsx,SubagentInspectorHeader.tsx,SubagentStepStream.tsx,subagents.css,inspector-detail.css}`, `src/lib/i18n/messages/subagentsCampaigns.{en,es}.ts`
- **Scope Tier**: `Tier 2 (Scoped Visual & UX Routing — RightDock Subagent Inspector & Chat Card Click)`
- **Risk**: `Risk: none`
- **Agent Impact**: `Agent Impact: none — UI routing and RightDock subagent inspector presentation only; no MCP tools, agent_mind prompts, autonomy policies, routines, ESTOP, or bundled skills changed.`
- **Test runner**: `npx vitest run src/components/views/chat/SubagentActivityCard.test.tsx src/components/views/subagents/SubagentInspectorView.test.tsx src/components/views/chat/subagents/SubagentWorkbenchSurface.test.tsx src/components/RightDock.test.tsx src/components/app/AppWorkbenchAdapter.test.tsx` + `npx tsc --noEmit` + `npx vite build` + `node scripts/quality/verify-design.mjs --files ...` + `npm run verify:ipc` + `node .kite/sanitizer/audit-references.mjs --check`

---

## Specs

- **S1 — Route subagent clicks back to RightDock (`Agents`) by default (keep Files/Diffs/Browser/Terminal in Center Workbench)**
  - Clicking an inline subagent activity card inside a chat thread (`SubagentActivityCard`) opens the subagent detail inside RightDock (`Agents` tab) via `openSubagentInRightDock(...)` instead of auto-splitting the Center Workbench into a fourth cramped column.
  - When RightDock is closed or on another tab, clicking a subagent card opens RightDock and switches to the `Agents` tab focused on that subagent run.
  - Files, Diffs, Browser, and Terminal workbench routing remain untouched in the Center Workbench.
  - `Risk: none`

- **S2 — Optional "Open in Split" action from RightDock subagent detail**
  - When inspecting an individual subagent run in RightDock (`mode === 'subagent' && activeRun && !showingOverview`), `SubagentInspectorHeader` provides a discrete optional **Open in Split** action (`data-testid="subagent-open-in-split-btn"`, `Columns2` icon, localized EN/ES label and tooltip).
  - Clicking **Open in Split** routes the inspected subagent to `openSubagentInWorkbench({ ..., splitBesideThread: true })` so users can explicitly inspect a subagent side-by-side in the Center Workbench whenever desired.
  - `Risk: none`

- **S3 — Calm, unified RightDock subagent detail presentation**
  - Elevate the RightDock single-subagent detail surface (`SubagentInspectorHeader`, `SubagentStepStream`, and dedicated `inspector-detail.css`) to match the calmer, cleaner presentation of the Center subagent detail sheet:
    - Structured **Result** / **Failed** hairline-accented callout at the end of settled runs (reusing `extractSubagentEnding` when a final assistant response is present, deduplicating that final assistant row from the middle step list while preserving `.chat-assistant-row` and avoiding duplicate failure copy when `subagent-failure-card` already renders `latestActivity`).
    - Ghost/borderless header actions and run-switcher trigger with crisp `--hover-fill` states, hairline bottom seam (`--shell-seam` / `--separator`), refined `Task Brief` hairline card typography, and decluttered read-only footer with subtle tabular telemetry and `@container` narrow-width compaction (`<= 380px` / `<= 340px`).
    - 100% semantic design tokens (zero arbitrary pixel radii/heights, zero ad-hoc hex colors), preserving all existing RightDock scopes (`All Threads`, `Sub-agents`, `This Thread`, `Swarm`), live approvals, stop controls, and existing test contracts.
  - `Risk: none`

---

## Tasks

- [x] **T1 (S1)**: Switch `SubagentActivityCard` click handling to `openSubagentInRightDock(...)` and update unit tests to prove `OPEN_RIGHT_DOCK_SUBAGENT_EVENT` fires without dispatching `WORKBENCH_OPEN_SUBAGENT_EVENT`. (`Risk: none`)
- [x] **T2 (S2)**: Add localized EN/ES strings and wire the optional **Open in Split** button (`subagent-open-in-split-btn`) in `SubagentInspectorHeader` and `SubagentInspectorView`, with Vitest coverage verifying `WORKBENCH_OPEN_SUBAGENT_EVENT` dispatch. (`Risk: none`)
- [x] **T3 (S3)**: Upgrade `SubagentStepStream` with the structured `Result` / `Failed` hairline callout (reusing `extractSubagentEnding`) and add `inspector-detail.css` (imported via `subagents.css`) for calmer header, brief card, failure banner, footer, and narrow-width `@container` polish; verify all existing and new unit tests, TypeScript, Vite build, design/IPC gates, and reference sanitizer pass. (`Risk: none`)

---

## Log

- **2026-12-20**: Builder approved Option A after observing visual crowding when clicking a subagent auto-split the center pane alongside an open RightDock (creating 4 narrow columns). Builder requirements (product-normalized): route subagent inspection back to the RightDock `Agents` panel by default while keeping file previews/diffs/browser/terminal in the Center Workbench, upgrade the RightDock subagent detail view with the cleaner visual craft introduced for the companion sheet, and keep an optional discrete action to open a subagent in a Center split when explicitly desired.
- **2026-12-20 (Verification & Closeout)**:
  - `npx vitest run src/components/views/chat/SubagentActivityCard.test.tsx src/components/views/subagents/SubagentInspectorView.test.tsx src/components/views/chat/subagents/SubagentWorkbenchSurface.test.tsx src/components/RightDock.test.tsx src/components/app/AppWorkbenchAdapter.test.tsx src/components/views/subagents/SubagentStallState.test.tsx src/components/views/subagents/AllThreadsAgentsView.test.tsx` -> **7/7 files, 107/107 tests passed**.
  - `npx tsc --noEmit` -> **0 errors**.
  - `npx vite build` -> **7,643 modules transformed, clean build**.
  - `node scripts/quality/verify-design.mjs --files ...` (8 files) -> **0 errors** (1 pre-existing warning on `SubagentActivityCard.tsx` 923L > 750L soft threshold, well below 1,000L limit).
  - `npm run verify:ipc` -> **PASS** (zero new broken IPC contracts).
  - `node .kite/sanitizer/audit-references.mjs --check` -> **`[AUDIT CLEAN]`** (880 files, zero leaks).
