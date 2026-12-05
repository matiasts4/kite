# Workspace Stage Registry & Extensible Modes

Objective: Refactor `AppMainStage.tsx` to support an extensible first-party `StageRegistry` (`React.lazy`) alongside `Code | Thread` without modifying the protected `TitleBar.tsx` mode switcher, and ship two high-signal workspace stages (`Command Center` and `Plans Board`).
Branch: feat/agents-platform-v4. Test runner: `npx vitest run`, `npm run verify:gate -- --tier large`.
Does not change protected zones (`TitleBar.tsx` `.mode-toggle--stadium` mode switcher).

## Specs

- **S1 — First-Party Lazy `StageRegistry` & Non-Invasive Stage Activation**:
  - Verbatim:
    > "Extender AppMainStage.tsx para registrar modos opcionales junto a Code | Thread — arrancando por 1 o 2 stages de uso real (por ejemplo un Command Center con subagentes + cuotas + actividad en vivo, o un Board/Plans sobre tareas y ODDs)."
  - Behavior:
    - Closed first-party `StageRegistry` (`src/lib/stages/stageRegistry.ts`) manages optional lazy workspace stages (`command-center`, `plans-board`) plus `none` (default `Code | Thread` behavior).
    - `useWorkspaceStage.ts` manages active custom stage state, event bus (`kite:open-workspace-stage`), and Escape/Return-to-default flow so `default` remains 100% untouched on startup.
    - Accessible via Command Palette (`Ctrl+K`) and a clean non-intrusive Sidebar footer/quick-access trigger (zero modifications to `TitleBar.tsx` `.mode-toggle--stadium`).
  - Checks: `npx vitest run src/lib/stages/stageRegistry.test.ts src/components/app/AppMainStage.test.tsx`.

- **S2 — Command Center Stage**:
  - Verbatim:
    > "Command Center con subagentes + cuotas + actividad en vivo"
  - Behavior:
    - `commandCenterData.ts` aggregates live threads, active subagent runs, and cached/live subscription quota status into normalized view models.
    - `CommandCenterStage.tsx` + `command-center-stage.css` renders a responsive, high-signal operational canvas (live active runs/subagents panel, quota health rings/bars, recent active threads with click-to-jump, and quick return to Code/Thread), legible at both `1366x840` and `960x680` with zero overflow.
  - Checks: `npx vitest run src/lib/stages/commandCenterData.test.ts src/components/views/stages/CommandCenterStage.test.tsx`.

- **S3 — Plans & Tasks Board Stage**:
  - Verbatim:
    > "Board/Plans sobre tareas y ODDs"
  - Behavior:
    - `plansBoardData.ts` consumes real `getTicketSnapshot()`, `getTaskExecutionSnapshot()`, and `list_odd_task_files` (gracefully handling empty/offline states with explicit notices, zero silent catches) and groups items into `Pending`, `In Progress`, and `Completed` columns with progress counts.
    - `PlansBoardStage.tsx` + `plans-board-stage.css` renders a clean 3-column Kanban/Plans board with search filter, progress meters, source badges (`Task` / `Spec`), and click actions (open thread / refresh), responsive at `1366x840` and `960x680`.
  - Checks: `npx vitest run src/lib/stages/plansBoardData.test.ts src/components/views/stages/PlansBoardStage.test.tsx`.

- **S4 — Layout-Driven Workspace Stage Sync (Zero Quick Layout-Switcher Shortcuts)**:
  - Verbatim:
    > "Eh, a ver, hay algunas cosas que no quiero que implementes, por ejemplo el [Layout Switcher]. Básicamente los comandos rápidos para cambiar de layout. No, no me interesa eso. Pero sí mantenerlos en alguna parte donde se puedan cambiar, en la configuración o algo así."
  - Behavior:
    - Couple `useWorkspaceStage` / `App.tsx` directly to the active structural Layout's `layout.stagePreset`:
      - Activating `mission-control` (`stagePreset: 'command-center'`) activates `CommandCenterStage` cleanly alongside its configured dock/sidebar proportions.
      - Activating `plans-workspace` (`stagePreset: 'plans-board'`) activates `PlansBoardStage` cleanly alongside its bottom dock/sidebar proportions.
      - Reverting to `default` (or selecting any layout with `stagePreset: 'default'`) cleanly restores standard `Code | Thread` without stale stage state.
      - Navigating to a workspace/thread or switching `Code | Thread` via `TitleBar` still allows returning seamlessly to normal workspace work while keeping the layout's regions/mods active.
    - Explicitly DO NOT register any quick layout-switcher keyboard shortcuts (`Ctrl+Shift+L`, etc.) or rapid layout-switch commands; layout changes happen exclusively in `Settings -> Personalización -> Galería de Layouts y Mods`.
  - Checks: `npx vitest run src/lib/stages/stageRegistry.test.ts src/components/app/AppMainStage.test.tsx src/components/app/useAppTemplate.test.tsx`.

## Tasks

- [x] **T1** (`S1`, `S2`, `S3`, Risk: `none`, route: `delegated` — `gemini-4-hydrogen`): Implement `stageRegistry.ts`, `useWorkspaceStage.ts`, `commandCenterData.ts`, `plansBoardData.ts`, and unit tests.
- [x] **T2** (`S2`, Risk: `none`, route: `delegated` — `gemini-4-neon`): Design and implement `CommandCenterStage.tsx` + `command-center-stage.css` (responsive at `1366x840` & `960x680`, strictly compliant with `AGENTS.md` §1–§2).
- [x] **T3** (`S3`, Risk: `none`, route: `delegated` — `gemini-4-neon`): Design and implement `PlansBoardStage.tsx` + `plans-board-stage.css` (responsive 3-column Kanban board, strictly compliant with `AGENTS.md` §1–§2).
- [x] **T4** (`S1`, `S2`, `S3`, Risk: `item 3 (wires optional custom stage layer into AppMainStage.tsx, App.tsx, and CommandPalette)`, route: `inline`): Wire `StageRegistry` into `AppMainStage.tsx`, `App.tsx`, `CommandPalette` / Sidebar entry without touching `TitleBar.tsx`, add tests + CDP verification, and close after Tier 3 gate + Independent Visual Verifier.
- [x] **T5** (`S4`, Risk: `item 3 (connects active layout stagePreset to App.tsx workspace stage lifecycle)`, route: `inline`): Synchronize active Layout `stagePreset` -> `useWorkspaceStage` in `App.tsx` (without adding quick layout-switcher hotkeys), add unit tests verifying stage activation & clean revert to `default`, and verify via Tier 3 gate.

## Log

- **L1 (2026-12-03)**:
  > "Ok me parece correcto, Quisiera que continuaras con todo. Pero para la parte de diseño específicamente me gustaría que utilizaras. Subagentes con Gemini 4 Neón. Pero para la parte de implementación en código. Quiero decir, cosas que no tengan que ver con la visualización. Ahí si quieres puedes utilizar, cuatro hidrogen."
- **L2 (2026-12-03 — Verified Closeout)**:
  - Unit & component tests PASS (`stageRegistry.test.ts` 5/5, `commandCenterData.test.ts` 3/3, `plansBoardData.test.ts` 3/3, `CommandCenterStage.test.tsx` 4/4, `PlansBoardStage.test.tsx` 7/7, `AppMainStage.test.tsx` 6/6, `CommandPaletteModal.test.tsx` 8/8).
  - Split `command-center-stage.css` into `command-center-stage.css` + `command-center-panels.css` to clear `verify:design` `max-new-file-lines` (0 errors).
  - Round 1 Visual Verifier caught `← Back to Workspace` header button clipping at `960x680` with RightDock open; fixed `flex: 0 1 auto; max-width: 100%; min-width: 0` in `command-center-stage.css` and `plans-board-stage.css`.
  - Official Tier 3 Quality Gate (`test-results/quality-gate/2026-12-04T01-52-03-933Z/report.json`): **VERDICT: PASS** (10/10 stages).
  - Independent Read-Only QA & Visual Verifier (`gemini-4-neon`, Round 2): **APPROVE** on `07`, `07b`, `08`, and `08b` (`1366x840` + `960x680`, zero clipping/overflow).
- **L3 (2026-12-04 — Couple Stages to Structural Layouts, Drop Quick Layout Switcher)**:
  > "Eh, a ver, hay algunas cosas que no quiero que implementes, por ejemplo el [Layout Switcher]. Básicamente los comandos rápidos para cambiar de layout. No, no me interesa eso. Pero sí mantenerlos en alguna parte donde se puedan cambiar, en la configuración o algo así. Bueno, quiero continuar con la, con lo recomendado, entonces quiero que modifiques todos los ODD y que comiences a implementar como tal. Debes terminar todo."
  - Decision: Drive `CommandCenterStage` and `PlansBoardStage` directly from active structural Layout `stagePreset` (`mission-control` / `plans-workspace`), with layout selection kept strictly inside `Settings -> Personalización` (no quick-switch hotkeys).
- **L4 (2026-12-04 — S4 Verified Closeout)**:
  - Wired `useEffectiveLayoutStructure().stagePreset` -> `setActiveWorkspaceStage` sync inside `src/App.tsx` with zero quick layout-switcher hotkeys (`Ctrl+Shift+L` omitted per user requirement).
  - Observed verification: `npx vitest run src/App.startup.test.tsx src/components/app/AppMainStage.test.tsx src/lib/templates/surfaceSlotRegistry.test.ts` PASS; Official Tier 3 Gate (`2026-12-04T11-58-36-503Z`) `VERDICT: PASS` (10/10 stages); Visual Verifier `VERDICT: APPROVE` on `07`/`07b` (`Command Center`) & `08`/`08b` (`Plans Board`).
  - Risk: `item 3 (connects active layout stagePreset to App.tsx workspace stage lifecycle)`.
