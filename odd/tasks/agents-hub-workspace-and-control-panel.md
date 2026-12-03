# Agents Hub Workspace & Contextual Agent Control Panel

Objective: Elevate `AgentsView` into a structured two-pane Agent Hub pairing Home Chat at center with a collapsible contextual `AgentControlPanel` (`Items` / `Needs You`, `Suggestions`, and `Overview` cards), unique semantic icons across every header/tab action, quick access to `Rooms` and `Routines`, and responsive compact-viewport auto-collapse.
Branch: `feat/agents-platform-v4`. Test runner: `npx vitest run src/components/views/agents/`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium`).

## Specs

- **S1 — Two-Pane Agent Hub with Contextual `AgentControlPanel`**:
  - Verbatim:
    > "En cuanto a la parte de agents también sé que se puede mejorar."
    > "Okey, me parece correcto. ¿Continuamos con eso por ahora? Quiero ver cómo queda. Haz todo lo de. Luego implementa utilizando subagentes."
  - Behavior:
    1. Create `AgentControlPanel.tsx` (`data-testid="agent-control-panel"`, `316px` desktop side panel inside `viewMode === 'chats'`, bordered by `1px` hairline `--separator`) with 3 operational tabs:
       - `Items` (with live `needsYouCount` amber badge) rendering `<AgentItemsPanel />`.
       - `Suggestions` (with pending count badge) rendering `<AgentSuggestionsPanel />`.
       - `Overview` displaying structured **Identity & Purpose**, **Knowledge & Memory** (clickable skill chips & memory entry summary), **Workspaces / Places**, and **Quick Actions** (`Group Rooms`, `Settings`, `Dry-Run Eval`, `Routines`).
    2. Persist open/closed state in `localStorage` (`kite:agent-inspector-open`, default open at `>= 1180px`) and listen for `kite:open-agent-inspector` custom events to open straight to a specific tab (`items` | `suggestions` | `overview`).
  - Checks: `npx vitest run src/components/views/agents/AgentControlPanel.test.tsx src/components/views/agents/AgentsView.test.tsx`.

- **S2 — Operational Header Controls & Unique Semantic Icons Across Tabs**:
  - Verbatim:
    > "implementar íconos profesionales."
  - Behavior:
    1. Preserve `section.pane.agent-pane` and `header.agent-pane__header` for E2E compatibility while enriching the header with engine/status summary, live `N working` badge, quick `Rooms` trigger (`MessagesSquare` icon), `Inspector` toggle (`PanelRight` icon + amber `needsYou` indicator dot), and the `Edit` / `Back to chat` button (`aria-label` preserved).
    2. Assign a distinct Lucide icon from `agentIcons.tsx` to every tab inside `.agent-face-tabs` (`Settings`, `Skills`, `Memory`, `Playbooks`, `Audit`, `Items`, `Suggestions`, `Rooms`) — zero repeated `SlidersIcon` or `BotIcon` placeholders.
  - Checks: `npx vitest run src/components/views/agents/AgentsView.test.tsx`.

- **S3 — Responsive `960x680` Auto-Collapse & Structured Empty State**:
  - Verbatim:
    > "mejorar utilización de espacios y demás."
  - Behavior:
    1. Automatically collapse/hide the docked `AgentControlPanel` below `1120px` viewport width (or provide an overlay/toggle without squeezing `.agent-chat-shell`) so `AgentsView` never overflows horizontally at `960x680`.
    2. Upgrade the `No agents yet` empty state in `AgentsView.tsx` with clean template/blank creation entry points while preserving `section.pane.empty-roster-surface.empty-surface`.
  - Checks: `npx vitest run src/components/views/agents/`, `npm run verify:design`, `npm run verify:gate -- --tier large`.

## Tasks

- [x] **T1** (`S1, S2, S3`, Risk: `none`, route: `delegated (subagent W4)`): Create `AgentControlPanel.tsx`, `agent-hub.css`, and `AgentControlPanel.test.tsx`; upgrade `AgentsView.tsx`, `agent-surface.css`, and `AgentsView.test.tsx`.
- [x] **T2** (`S1, S2, S3`, Risk: `item 3 (AgentsView hub layout, inspector/group custom events, and Sidebar room sync)`, route: `inline`): Connect `App.tsx`/`Sidebar.tsx` inspector and `kite:agent-groups-changed` group room synchronization cleanly, import `agent-hub.css` directly from components, and verify `AGENTS-ROUTINES-01` control panel & edit tab states.
- [x] **T3** (`S1, S2, S3`, Risk: `item 3 (AgentsView hub layout, inspector/group custom events, and Sidebar room sync)`, route: `inline`): Verify `AGENTS-ROUTINES-01` (`1366x840` & `960x680`) and Independent Visual Verifier audit (`APPROVE`), plus clean-room sanitizer check.

## Log

- **L1 (2026-11-28)**:
  > "En cuanto a la parte de agents también sé que se puede mejorar... mejorar utilización de espacios y demás."
  > "Okey, me parece correcto. ¿Continuamos con eso por ahora? Quiero ver cómo queda. Haz todo lo de. Luego implementa utilizando subagentes."
- **L2 (2026-11-28)**:
  - Extended `scripts/e2e/specs/agents-routines.e2e.mjs` to switch through `AgentControlPanel` `Suggestions` (`01b`) and `Overview` (`01c`) tabs plus `Edit` mode tabs (`01d`) with `assertNoHorizontalOverflow`.
  - Verified: targeted Vitest `52 passed (52)` files / `316 passed (316)` tests; `verify:gate -- --tier large` (`2026-11-28T17-05-44-309Z`) `VERDICT: PASS`; Round 2 `visual-verifier` inspected all `AGENTS-ROUTINES-01/*` and full `30/30` E2E PNGs (`1366x840` & `960x680`) + `process-logs.txt` -> `VERDICT: APPROVE`.
  - Risk: `item 3 (AgentsView hub layout, inspector custom-event contract, and Sidebar group room sync)`.
