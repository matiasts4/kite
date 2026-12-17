# Queued Messages Top-Strip Redesign

Slug: queued-runs-top-strip-redesign
Status: completed
Module: `src/components/views/chat/` (`QueuedRunsControl`, `ComposerAttachments`, `ChatComposer`, `SingleThreadPane`) & `src/components/views/agents/` (`AgentChatShell`)
Scope Tier: Tier 3
Objective: Redesign `QueuedRunsControl` into a minimalist, full-width rounded card inside `.kite-composer-shell` (header count pill, subtitle, collapse chevron, zero per-row numbering, zero table dividers, delicate `→ / ✎ / 🗑` row actions) and upgrade `ComposerAttachments` so image attachments render as clean square preview tiles with circular corner close badges and non-image chips use pure-CSS ghost close buttons.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `npm run verify:gate -- --tier large --spec thread-streaming`.
Risk: item 3 (shared `ChatComposer` top-strip slot and `QueuedRunsControl` contract across Thread and Agent Chat).
Agent Impact: none — UI presentation and composer top-strip slot composition only; no MCP, `agent_mind/`, policy, routine, ESTOP, or bundled skill changes.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Non-Goals

- Does not alter sibling composer panels (`SessionLifecycleBar`, `ComposerPendingUserInputPanel`, `BackgroundTasksPill`, `ChatApprovalCard`) beyond seam coordination (`flushTop`) when stacked above `QueuedRunsControl`.
- Does not change persisted `queuedRuns` schema, Rust IPC commands (`update_chat_configuration`), FIFO auto-dispatch semantics, or prompt-edit draft restoration behavior.

## Specs

- **S1 — Minimalist full-width queued card, header count pill, subtitle & collapse control**:
  - Verbatim:
    > "Quiero que mejoremos completamente ciertos componentes como por ejemplo, la parte de en mensajes en cola. Bueno, básicamente todo el cómo se muestra no me gusta, está bastante feo, esos puntitos que tiene, eh, los botones que aparecen, es muy mejorable de hecho. Quiero que abarquemos eso."
    > "Okey, mira, estoy viendo el resultado y la verdad es que no me gusta tanso tanto. Diría que tiene bastante margen de mejora... Quedan bastante lindos, como todos los mensajes. eh, encolados. Sin como una numeración como la que hiciste, que no me gustó mucho. Eh O sea, la numeración la tiene arriba, no va numerando cada uno, eso me gusta bastante. Cada uno se puede editar por separado, diría que queda como más minimalista y se ve mejor, claramente. Me gustaría que hiciéramos algo similar a eso, la verdad."
  - Behavior:
    - `QueuedRunsControl` renders inside `.kite-composer-shell` via `ComposerTopDock` (`queuedRunsSlot`) as a full-width rounded card (`width: 100%`, `border-radius: var(--card-radius, 12px)`, `margin-bottom: 8px`, solid `1px` hairline border, zero `dashed` border) sitting cleanly above `ChangedFilesCard` (if present) and `ComposerSurface.Main` across both Thread Chat and Agent Chat.
    - The header displays clean sentence/title text (`Queued Messages` / `Mensajes en cola`), a compact circular count pill (`{count}` — the ONLY numbering in the component), a quiet muted subtitle (`Sends after agent finishes working` / `Se envía cuando el agente termine`), and a right-aligned collapse/expand chevron button (`aria-expanded`) that folds/unfolds the queued list cleanly with zero harsh horizontal border below the header.
    - When more than 3 items exist while expanded, a quiet inline `Show {count} more` / `Show less` control remains available so long queues never overflow the viewport.
    - Styles live in dedicated `src/components/views/chat/styles/queued-runs.css` (zero legacy `.queued-runs*` CSS in `chat-core.css`) with full dark + `[data-theme='light']` and `prefers-reduced-motion` parity.
  - Checks: `src/components/views/chat/QueuedRunsControl.test.tsx`, `src/components/views/chat/ChatComposer.test.tsx`, `src/components/views/chat/SingleThreadPane.test.tsx`, `src/components/views/agents/AgentChatShell.test.tsx`, `npm run verify:design`.

- **S2 — Divider-free minimalist rows & delicate per-row actions (`→`, `✎`, `🗑`)**:
  - Verbatim:
    > "Sin como una numeración como la que hiciste, que no me gustó mucho. Eh O sea, la numeración la tiene arriba, no va numerando cada uno, eso me gusta bastante. Cada uno se puede editar por separado, diría que queda como más minimalista y se ve mejor, claramente."
  - Behavior:
    - Queued messages render inside an unnumbered list (`<ul>`) with zero per-row numbers and zero horizontal divider lines between rows; each row uses clean rounded hover wash (`var(--control-radius)`), single-line message truncation with full `title` tooltip, and compact attachment previews when present.
    - Each row exposes 3 delicate, borderless, background-free ghost icon buttons on the right (soft resting opacity `0.62`, crisp `1.0` on hover/focus — never boxed or heavy):
      - **Send now**: `<ArrowRightIcon size={14} />` (`aria-label={t('sendNow')}`, `title={t('sendNow')}`).
      - **Edit** / **Cancel**: `<PencilIcon size={13} />` (`aria-label={t('edit')}`, `title={t('editQueuedMessageTitle')}`); while editing that row (`data-editing="true"`), highlights the row with a soft rounded accent surface + `Editing` pill and surfaces a clean ghost `Cancel` control.
      - **Remove**: `<TrashIcon size={13} />` (`aria-label={t('remove')}`, `title={t('removeQueuedMessageTitle')}`, danger tint on hover only).
    - Preserves all existing interactive contracts: expand/collapse beyond 3 items, individual per-row edit + draft restoration on save/cancel, immediate send-now dispatch, removal with orphan-attachment cleanup, and persistence across thread/agent tab switches.
  - Checks: `src/components/views/chat/QueuedRunsControl.test.tsx`, `src/components/views/chat/SingleThreadPane.test.tsx`, `src/components/views/agents/AgentChatShell.test.tsx`.

- **S4 — Clean image attachment tiles & pure-CSS circular close buttons in `ComposerAttachments`**:
  - Verbatim:
    > "Eh, también otro punto a corregir. En nuestro estado actual de, por ejemplo, cuando se adjuntan imágenes, adjunto una con ella, eh, la X, bueno, tiene mala forma, no se puede cerrar como muy detalladamente, y bueno, me gustaría mejorar eso. Claramente."
  - Behavior:
    - Image attachments (`isImageAttachment(att)` in `ComposerAttachments.tsx`) render as crisp square preview tiles (`52px x 52px`, `border-radius: var(--control-radius, 8px)`, `1px solid var(--glass-border)`, `object-fit: cover` thumbnail keeping `.kite-composer-attachment-thumb` class) with a circular corner remove button (`18px x 18px`, `border-radius: var(--pill-radius)`, dark elevated overlay surface + hairline border, centered `CloseIcon`, danger hover tint) positioned cleanly at the top-right corner (`top: -6px; right: -6px`) with zero clipping.
    - Non-image file and folder chips replace uncompiled Tailwind button classes (`size-4 bg-transparent...`, which previously fell back to WebView2's native grey rectangle button) with pure CSS `.kite-composer-attachment-remove` (`appearance: none`, transparent circular ghost button with crisp hover & focus-visible states) in a dedicated `src/components/views/chat/styles/composer-attachments.css` (removing legacy attachment rules from `composer.css`).
  - Checks: `src/components/views/chat/ChatComposer.test.tsx`, `src/components/views/chat/composer/ComposerAttachments.test.tsx`, `scripts/e2e/specs/thread-streaming.e2e.mjs`, `npm run verify:design`.

- **S3 — Tier 3 Quality Gate, Desktop CDP E2E & Independent Visual Verification**:
  - Behavior:
    - `scripts/e2e/specs/thread-streaming.e2e.mjs` verifies the live queued-messages TopStrip docked flush atop `.kite-composer-main` while a turn runs (solid border, zero dashed border, rest vs hover ghost controls, edit/cancel flow, send-now/remove) and captures `1366x840` and `960x680` screenshots.
    - Tier 3 `npm run verify:gate -- --tier large --files ... --spec thread-streaming` (`verify:ipc`, `verify:design`, sanitizer, `npx tsc --noEmit`, Vitest, Desktop CDP E2E + `--sabotage=overlay`) and Independent Read-Only Visual Verifier pass cleanly.
  - Checks: `verify:gate` `report.json` verdict `PASS`, sanitizer exit code `0`, `--sabotage=overlay` `[SABOTAGE CAUGHT]`, Independent Verifier `APPROVE`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `none`, route: `inline`): Add RED unit & contract tests in `src/components/views/chat/QueuedRunsControl.test.tsx`, `src/components/views/chat/ChatComposer.test.tsx`, `src/components/views/chat/SingleThreadPane.test.tsx`, and `src/components/views/agents/AgentChatShell.test.tsx` covering `ComposerSurface.TopStrip` mounting inside `.kite-composer-shell`, coexistence with `ChangedFilesCard`, sentence-case header, single-line compact rows with tabular indices, ghost icon actions (`Send now`, `Edit`/`Cancel`, `Remove`), editing state styling, and CSS contract (zero `dashed` border, zero `uppercase` header).
- [x] **T2** (`S1`, `S2`, Risk: `item 3 (shared ChatComposer top-strip slot and QueuedRunsControl contract across Thread and Agent Chat)`, route: `inline`): Redesign `QueuedRunsControl.tsx` + create `src/components/views/chat/styles/queued-runs.css` (removing legacy `.queued-runs*` CSS from `chat-core.css`), add `queuedRunsSlot` to `ChatComposer.tsx` (preserving its `max-file-lines` ratchet and coordinating seam + `flushTop` with `ChangedFilesCard` and `ChatApprovalCard`), and wire `SingleThreadPane.tsx` and `AgentChatShell.tsx`; verify RED -> GREEN across targeted Vitest suites and `npx tsc --noEmit`.
- [x] **T3** (`S3`, Risk: `item 6 (cross-view Thread + Agent Chat visual and E2E gate)`, route: `delegated verifier`): Extend `scripts/e2e/specs/thread-streaming.e2e.mjs` with queued-messages TopStrip probes + `1366x840` & `960x680` captures, run `simplify-code` pre-review pass, run Tier 3 `npm run verify:gate -- --tier large --files ... --spec thread-streaming` + `--sabotage=overlay`, pass Independent Read-Only Visual Verifier (`APPROVE`), run `node .kite/sanitizer/audit-references.mjs --check`, and close ODD.
- [x] **T4** (`S1`, `S2`, `S4`, Risk: `none`, route: `inline`): Update/add RED unit tests in `QueuedRunsControl.test.tsx`, `src/components/views/chat/composer/ComposerAttachments.test.tsx`, `ChatComposer.test.tsx`, `SingleThreadPane.test.tsx`, and `AgentChatShell.test.tsx` asserting the minimalist full-width queued card (header count pill, subtitle, collapse chevron, zero per-row numbering, divider-free `<ul>`, `→ / ✎ / 🗑` icons) and pure-CSS image attachment tiles + circular close buttons.
- [x] **T5** (`S1`, `S2`, `S4`, Risk: `item 3 (shared QueuedRunsControl, ComposerTopDock, and ComposerAttachments contracts across Thread and Agent Chat)`, route: `inline`): Implement the minimalist `QueuedRunsControl.tsx` + `queued-runs.css` + `ArrowRightIcon`/`TrashIcon` + i18n keys (`chatViewCore.ts`) + `ComposerTopDock.tsx` ordering, and upgrade `ComposerAttachments.tsx` + dedicated `src/components/views/chat/styles/composer-attachments.css` (removing legacy rules from `composer.css`); verify RED -> GREEN across Vitest, `npx tsc --noEmit`, `verify:ipc`, and `verify:design`.
- [x] **T6** (`S3`, `S4`, Risk: `item 6 (cross-view visual and Desktop CDP E2E verification for queued card + image attachment tile)`, route: `delegated verifier`): Update `scripts/e2e/specs/thread-streaming.e2e.mjs` to assert the minimalist queued card (header pill, collapse/expand, zero row numbers, `→ / ✎ / 🗑` actions, edit/cancel) AND a live pasted/attached image tile + circular close button in the composer across `1366x840` & `960x680`, pass Tier 3 `verify:gate` + `--sabotage=overlay` + Independent Read-Only Visual Verifier (`APPROVE`) + sanitizer, and close ODD.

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
- **L3 (2026-12-17)**:
  > "Okey, mira, estoy viendo el resultado y la verdad es que no me gusta tanso tanto. Diría que tiene bastante margen de mejora. Mira, por ejemplo, tengo un buen caso base donde se ve bastante bien. Quedan bastante lindos, como todos los mensajes. eh, encolados. Sin como una numeración como la que hiciste, que no me gustó mucho. Eh O sea, la numeración la tiene arriba, no va numerando cada uno, eso me gusta bastante. Cada uno se puede editar por separado, diría que queda como más minimalista y se ve mejor, claramente. Me gustaría que hiciéramos algo similar a eso, la verdad. Eh, también otro punto a corregir. En nuestro estado actual de, por ejemplo, cuando se adjuntan imágenes, adjunto una con ella, eh, la X, bueno, tiene mala forma, no se puede cerrar como muy detalladamente, y bueno, me gustaría mejorar eso. Claramente. Eh, vamos con esas correcciones y mejoras. A ver si puede generarme algo mucho más lindo."
  - Visual audit of user-attached screenshots confirmed: (1) the first pass looked too cramped/tabular due to inset width, per-row numbering (`1`, `2`), hard row dividers, and rest-hidden actions; (2) `ComposerAttachments.tsx:79` used uncompiled Tailwind classes (`size-4 bg-transparent...`) inside the zero-Tailwind composer stylesheet, falling back to WebView2's native grey rectangle `<button>` and cramping image attachments into text chips instead of clean square preview tiles with circular corner close badges.
  - Reopened ODD with `S1`/`S2` refinement, new `S4`, and tasks `T4`–`T6`.
- **L4 (2026-12-17)**:
  - Observed RED (`4 failed | 2 passed` across `QueuedRunsControl.test.tsx` and new `ComposerAttachments.test.tsx`), then implemented:
    - Minimalist full-width `QueuedRunsControl.tsx` + `queued-runs.css` (`Queued Messages` + circular count pill + muted subtitle + collapse/expand chevron, unnumbered `<ul>` with zero row dividers, delicate `ArrowRightIcon` / `PencilIcon` / `TrashIcon` ghost actions, accented per-row editing state, positioned cleanly above `ChangedFilesCard` in `ComposerTopDock.tsx`).
    - Upgraded `ComposerAttachments.tsx` + dedicated pure-CSS `src/components/views/chat/styles/composer-attachments.css` (removed legacy attachment CSS from `composer.css` and eliminated all uncompiled Tailwind utility classes): square `52x52` image preview tiles with circular `18x18` floating corner close badges, plus clean pure-CSS circular ghost close buttons on non-image file/folder chips.
  - Verified:
    - Direct Vitest suites (`QueuedRunsControl.test.tsx`, `ComposerAttachments.test.tsx`, `ChatComposer.test.tsx`, `SingleThreadPane.test.tsx`, `AgentChatShell.test.tsx`, `ChatIcons.test.tsx`, `i18n.test.ts`): 100% PASS.
    - Scoped `verify:design` across all 14 touched files (including `ChatIcons.tsx`, `chatViewCore.ts`, `composer.css`): PASS (`0` errors).
    - Tier 3 `npm run verify:gate -- --tier large --files ... --spec thread-streaming`: **`VERDICT: PASS`** (`report.json`: `test-results/quality-gate/2026-12-17T16-26-34-964Z/report.json` — `ipc`, `design`, `sanitizer`, `tsc`, `vitest related`, `e2e` `THREAD-STREAM-01` `1/1 passed` including live pasted image tile + circular close badge verification). Note: `composerMenu.test.ts:103` has a pre-existing unrelated assertion drift against untouched `src/visual-language.css` when `composer.css` is passed directly to `vitest related`.
    - Sabotage gate: `node scripts/e2e/run.mjs --spec thread-streaming --sabotage=overlay` (`[SABOTAGE CAUGHT]`, exit code `0`).
    - Independent Read-Only QA & Visual Verifier (`thread:6648f8f5-24d2-49b6-88d9-2fa257f31a52`): **`VERDICT: APPROVE`** across all 11 PNG captures (`01`–`11`), `report.json`, `verifier-handoff.md`, `process-logs.txt` (`consoleErrors=0, pageErrors=0`), and source/CSS files.
