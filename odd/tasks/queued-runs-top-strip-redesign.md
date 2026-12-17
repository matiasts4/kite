# Queued Messages Top-Strip Redesign

Slug: queued-runs-top-strip-redesign
Status: completed
Module: `src/components/views/chat/` (`QueuedRunsControl`, `ChatComposer`, `SingleThreadPane`) & `src/components/views/agents/` (`AgentChatShell`)
Scope Tier: Tier 3
Objective: Redesign `QueuedRunsControl` into a calm, flush-docked recessed `ComposerSurface.TopStrip` tray integrated inside `.kite-composer-shell` across both Thread Chat and Agent Chat, eliminating dashed borders, uppercase tracked headers, boxed index badges, and noisy always-visible bordered action buttons.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `npm run verify:gate -- --tier large --spec thread-streaming`.
Risk: item 3 (shared `ChatComposer` top-strip slot and `QueuedRunsControl` contract across Thread and Agent Chat).
Agent Impact: none — UI presentation and composer top-strip slot composition only; no MCP, `agent_mind/`, policy, routine, ESTOP, or bundled skill changes.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Non-Goals

- Does not alter sibling composer panels (`SessionLifecycleBar`, `ComposerPendingUserInputPanel`, `BackgroundTasksPill`, `ChatApprovalCard`) beyond seam coordination (`flushTop`) when stacked above `QueuedRunsControl`.
- Does not change persisted `queuedRuns` schema, Rust IPC commands (`update_chat_configuration`), FIFO auto-dispatch semantics, or prompt-edit draft restoration behavior.

## Specs

- **S1 — Flush-docked recessed TopStrip integration & clean visual hierarchy**:
  - Verbatim:
    > "Quiero que mejoremos completamente ciertos componentes como por ejemplo, la parte de en mensajes en cola. Bueno, básicamente todo el cómo se muestra no me gusta, está bastante feo, esos puntitos que tiene, eh, los botones que aparecen, es muy mejorable de hecho. Quiero que abarquemos eso."
    > "vamos con la opcion 1" (Bandeja acoplada al composer (`ComposerSurface.TopStrip`) — un solo contenedor flush arriba del composer con borde hairline sólido, sin `dashed`, filas compactas con divisores finos y acciones limpias)
  - Behavior:
    - `QueuedRunsControl` renders as a `ComposerSurface.TopStrip` (`role="region"` via `aria-label={t('queuedMessagesAria')}`, `data-slot="composer-top-strip"`) docked flush atop `ComposerSurface.Main` inside `.kite-composer-shell` via a reusable `queuedRunsSlot` prop on `ChatComposer` (used identically in `SingleThreadPane.tsx` and `AgentChatShell.tsx`).
    - Styles move into a dedicated `src/components/views/chat/styles/queued-runs.css` (legacy `.queued-runs*` rules removed from `chat-core.css`), strictly following Kite's 4px grid, 4-tier radii (`--card-radius`, `--control-radius`, `--vl-radius-sm`, `--vl-radius-xs`), 3-tier heights (`--vl-control-sm` 26px), solid hairline borders (`--glass-border` / `--separator`, zero `border-style: dashed`), and dark + light `[data-theme='light']` parity.
    - When `ChangedFilesCard` (`variant="composer-top"`) and `QueuedRunsControl` coexist inside `.kite-composer-shell`, both join into one continuous recessed top dock (top strip keeps top `var(--card-radius)` corners; lower strip squares its top corners with a single `1px solid var(--separator)` seam), and docked `ChatApprovalCard` coordinates `flushTop` cleanly.
    - The strip header uses sentence case (`Queued (N)` / `En cola (N)`, zero `text-transform: uppercase`), a muted leading `ClockIcon`, and a quiet ghost expand/collapse toggle (`.kite-composer-top-strip__btn`) with rotating chevron when more than 3 messages are queued.
    - Respects `useReduceMotion() || prefersReducedMotion()` for strip enter/exit transitions (`tweens.disclosure`, zero looping animations or `transition-all`).
  - Checks: `src/components/views/chat/QueuedRunsControl.test.tsx`, `src/components/views/chat/ChatComposer.test.tsx`, `src/components/views/chat/SingleThreadPane.test.tsx`, `src/components/views/agents/AgentChatShell.test.tsx`, `npm run verify:design`.

- **S2 — Compact single-line rows & hover/focus ghost icon actions**:
  - Verbatim:
    > "esos puntitos que tiene, eh, los botones que aparecen, es muy mejorable de hecho."
    > "opcion 1" (Iconos ghost solo en hover/focus + fila compacta — en reposo ves solo índice sutil + texto en 1 línea y adjuntos compactos; al hover/focus aparecen 3 iconos limpios sin caja: Enviar ahora ↑, Editar, Quitar)
  - Behavior:
    - Each queued row renders inside an ordered list separated by `1px solid var(--separator)` hairlines with three aligned columns:
      1. Quiet tabular monospace index (`1`, `2`, `3`) with no boxed `#1` badge pill (replaced by an inline accent `Editing` / `Editando` state pill + `2px` accent left indicator when actively editing).
      2. Single-line truncated message text (`white-space: nowrap; text-overflow: ellipsis`, full text in `title` tooltip), plus compact inline attachment chips (thumbnail/icon, truncated filename, muted size) when attachments exist.
      3. Borderless ghost action buttons (`26px x 26px`, `--control-radius`) hidden quietly at rest (`opacity: 0`) and revealed cleanly on row `:hover`, `:focus-within`, `.queued-runs__row--editing`, or coarse-pointer touch (`@media (hover: none)`):
         - **Send now**: `<ArrowUpIcon size={13} />` with `aria-label={t('sendNow')}` and `title={t('sendNow')}` (accent ink on hover, no accent box at rest).
         - **Edit** / **Cancel**: `<PencilIcon size={12} />` with `aria-label={t('edit')}` and `title={t('editQueuedMessageTitle')}`; while editing, displays a compact ghost `Cancel` / `Cancelar` button kept visible so exiting edit mode is unmistakable.
         - **Remove**: `<CloseIcon size={12} />` with `aria-label={t('remove')}` and `title={t('removeQueuedMessageTitle')}` (danger tint only on hover).
    - Preserves all existing interactive contracts: expand/collapse beyond 3 items, in-place edit restoring unsent draft + attachments on save/cancel, immediate send-now dispatch, removal with orphan-attachment cleanup, and persistence across thread/agent tab switches.
  - Checks: `src/components/views/chat/QueuedRunsControl.test.tsx`, `src/components/views/chat/SingleThreadPane.test.tsx`, `src/components/views/agents/AgentChatShell.test.tsx`.

- **S3 — Tier 3 Quality Gate, Desktop CDP E2E & Independent Visual Verification**:
  - Behavior:
    - `scripts/e2e/specs/thread-streaming.e2e.mjs` verifies the live queued-messages TopStrip docked flush atop `.kite-composer-main` while a turn runs (solid border, zero dashed border, rest vs hover ghost controls, edit/cancel flow, send-now/remove) and captures `1366x840` and `960x680` screenshots.
    - Tier 3 `npm run verify:gate -- --tier large --files ... --spec thread-streaming` (`verify:ipc`, `verify:design`, sanitizer, `npx tsc --noEmit`, Vitest, Desktop CDP E2E + `--sabotage=overlay`) and Independent Read-Only Visual Verifier pass cleanly.
  - Checks: `verify:gate` `report.json` verdict `PASS`, sanitizer exit code `0`, `--sabotage=overlay` `[SABOTAGE CAUGHT]`, Independent Verifier `APPROVE`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `none`, route: `inline`): Add RED unit & contract tests in `src/components/views/chat/QueuedRunsControl.test.tsx`, `src/components/views/chat/ChatComposer.test.tsx`, `src/components/views/chat/SingleThreadPane.test.tsx`, and `src/components/views/agents/AgentChatShell.test.tsx` covering `ComposerSurface.TopStrip` mounting inside `.kite-composer-shell`, coexistence with `ChangedFilesCard`, sentence-case header, single-line compact rows with tabular indices, ghost icon actions (`Send now`, `Edit`/`Cancel`, `Remove`), editing state styling, and CSS contract (zero `dashed` border, zero `uppercase` header).
- [x] **T2** (`S1`, `S2`, Risk: `item 3 (shared ChatComposer top-strip slot and QueuedRunsControl contract across Thread and Agent Chat)`, route: `inline`): Redesign `QueuedRunsControl.tsx` + create `src/components/views/chat/styles/queued-runs.css` (removing legacy `.queued-runs*` CSS from `chat-core.css`), add `queuedRunsSlot` to `ChatComposer.tsx` (preserving its `max-file-lines` ratchet and coordinating seam + `flushTop` with `ChangedFilesCard` and `ChatApprovalCard`), and wire `SingleThreadPane.tsx` and `AgentChatShell.tsx`; verify RED -> GREEN across targeted Vitest suites and `npx tsc --noEmit`.
- [x] **T3** (`S3`, Risk: `item 6 (cross-view Thread + Agent Chat visual and E2E gate)`, route: `delegated verifier`): Extend `scripts/e2e/specs/thread-streaming.e2e.mjs` with queued-messages TopStrip probes + `1366x840` & `960x680` captures, run `simplify-code` pre-review pass, run Tier 3 `npm run verify:gate -- --tier large --files ... --spec thread-streaming` + `--sabotage=overlay`, pass Independent Read-Only Visual Verifier (`APPROVE`), run `node .kite/sanitizer/audit-references.mjs --check`, and close ODD.

## Log

- **L1 (2026-12-17)**:
  > "Quiero que mejoremos completamente ciertos componentes como por ejemplo, la parte de en mensajes en cola. Bueno, básicamente todo el cómo se muestra no me gusta, está bastante feo, esos puntitos que tiene, eh, los botones que aparecen, es muy mejorable de hecho. Quiero que abarquemos eso."
  - Alignment completed via 3 focused grilling rounds:
    1. Container architecture: Option 1 — Flush-docked recessed `ComposerSurface.TopStrip` integrated inside `.kite-composer-shell` (solid hairline border, zero `dashed`).
    2. Row density & actions: Option 1 — Compact single-line rows with quiet tabular index + borderless ghost icon actions revealed on hover/focus (`Send now` ↑, `Edit`/`Cancel`, `Remove`).
    3. Scope: Option 1 — Focus this ODD exclusively on `QueuedRunsControl` across Thread Chat & Agent Chat first, leaving sibling components for subsequent slices.
  - Drafted ODD (`T1`–`T3`, Tier 3 Proposer Slice) and paused for explicit user approval before editing source files.
- **L2 (2026-12-17)**:
  > "Sí, quiero que implementes completamente."
  - Observed RED (`6 failed | 117 passed (123)` across `QueuedRunsControl.test.tsx`, `ChatComposer.test.tsx`, `SingleThreadPane.test.tsx`, `AgentChatShell.test.tsx`).
  - Implemented `QueuedRunsControl.tsx` on `ComposerSurface.TopStrip` + dedicated `src/components/views/chat/styles/queued-runs.css` (removed legacy `.queued-runs*` CSS from `chat-core.css`), extracted `src/components/views/chat/composer/ComposerTopDock.tsx` (reducing `ChatComposer.tsx` well under its `max-file-lines` ratchet while coordinating `data-stacked` and `approvalFlushTop` with `ChangedFilesCard` and `ChatApprovalCard`), and wired `queuedRunsSlot` in both `SingleThreadPane.tsx` and `AgentChatShell.tsx`.
  - Extended `scripts/e2e/specs/thread-streaming.e2e.mjs` with live queued-strip rest/hover/editing/`1366x840`/`960x680` verification and stabilized the pre-existing `ModelPickerPopover` / `PermissionPickerPopover` throttled-opacity wait against frame-0 animation timing.
  - Verified:
    - Tier 3 `npm run verify:gate -- --tier large --files ... --spec thread-streaming`: **`VERDICT: PASS`** (`report.json`: `test-results/quality-gate/2026-12-17T15-52-15-552Z/report.json` — `ipc` PASS, `design` PASS, `sanitizer` PASS, `tsc` PASS, `vitest related` PASS, `e2e` `THREAD-STREAM-01` `1/1 passed`).
    - Sabotage gate: `node scripts/e2e/run.mjs --spec thread-streaming --sabotage=overlay` (`[SABOTAGE CAUGHT]`, exit code `0`).
    - Inline `simplify-code` 4-angle audit (Reuse, Quality, Efficiency, Altitude): clean (0 defects, 0 risky changes).
    - Independent Read-Only QA & Visual Verifier (`thread:fbd9a802-b031-43e7-80cb-f616c9a9aa90`): **`VERDICT: APPROVE`** across all 11 PNG captures (`01`–`11`), `report.json`, `verifier-handoff.md`, `process-logs.txt` (`consoleErrors=0, pageErrors=0`), and source files.
