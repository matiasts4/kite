# Unified Edge-to-Edge Shell & Refined Left Sidebar

Objective: Fuse Kite Code's 3-column desktop workspace shell (`Sidebar | MainStage | RightDock`) into a flush full-bleed layout separated by crisp `1px` hairline dividers with zero wasted outer/bottom gaps, and upgrade the left sidebar's width ergonomics, visual density, tree indentation, and footer alignment across `Agent`, `Code`, and `Thread` modes.
Branch: `feat/unified-shell-and-sidebar`. Do not commit on `main`.
Delivery strategy: Direct inline implementation (`T1`–`T4`) adhering strictly to `AGENTS.md §1–§3` (TitleBar stadium mode switcher untouched, 4-tier semantic radius tokens & 3-tier control heights preserved, clean-room public artifacts), verified via Vitest, `tsc`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, Tier 3 `verify:gate --tier large` (1366x840 & 960x680 CDP E2E), and Independent Read-Only Visual Verifier review.
Constraints: Protected Zone `src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"` must remain unmodified. No static inline `style={{}}` visual literals in `.tsx`. Preserve `.chat-thread-row` hover clearance and `.sidebar__routines-button` auto-width CSS.
Test runner: `npx vitest run src/components/Sidebar.test.tsx src/components/sidebar/ src/components/RightDock.test.tsx src/components/code/CodeWorkspaceFullscreen.test.tsx src/components/code/PaneDragOverlay.test.tsx src/components/TitleBar.test.tsx`, `npm run verify:gate -- --tier large`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

### S1 — Full-Bleed Fused 3-Pane Desktop Shell with `1px` Hairline Dividers
- **Verbatim**:
  > "Ya no quiero que sean tres cards separadas, lo que defina nuestra aplicación quiere decir. Nosotros tenemos como un espacio entre cada. Parte, por ejemplo, la seita de la izquierda, luego el contenido. Que puede ser agent, code o threads. Y luego viene la sidebar izquierda donde están ciertos componentes. Bueno quisiera realmente fusionar. Eso como lo hacen todos, y dividirlo por una simple línea, en lugar de por un espacio tan grande. Y también utilizar la parte de abajo. Que queda como un espacio también entre. Sin utilizar."
- **Behavior**:
  1. Remove the `14px` `--layout-gutter` outer padding and flex gaps on `.workspace-shell`, connecting `TitleBar` to the workspace stage with a full-width `border-top: 1px solid var(--separator)` while preserving the `40px` `TitleBar` and its protected stadium mode switcher.
  2. Eliminate floating card borders, `14px` outer corner radii, and outer drop shadows on the three top-level shell panes (`.sidebar`, `.main-pane` stage across `Agent`/`Code`/`Thread`/`Routines`, and `.app-browser-sidebar`), extending all three columns full-bleed down to the bottom edge of the window with zero dead margin.
  3. Separate adjacent panes with crisp `1px` vertical hairline dividers (`--separator` / `--glass-border`), centering `.app-browser-sidebar__grip` directly on the right-dock seam and making `.app-browser-sidebar--fullscreen` fill `inset: 0` cleanly.
  4. In `Code` mode multi-pane splits (`PaneNodeRenderer.tsx`), render `.code-pane-panel` flush (`border-radius: 0`, zero outer floating card shadow) and separate split panes cleanly with `1px` hairline dividers while retaining drag-to-resize and drag-to-reorder behavior.
  5. Preserve Glass / Wallpaper mode translucency differentiation (`--glass-sidebar-bg` vs `--glass-island-bg`) without floating card shadows along the fused seams, while keeping elevated radii and shadows intact on genuine cards, composers, menus, popovers, and dialogs.
- **Checks**: `npm run verify:design`, `npx vitest run src/components/RightDock.test.tsx src/components/code/CodeWorkspaceFullscreen.test.tsx src/components/code/PaneDragOverlay.test.tsx src/components/TitleBar.test.tsx`.

### S2 — Resizable Left Sidebar & Refined Content Formatting (`Agents`, `Workspaces`, `Threads`)
- **Verbatim**:
  > "Bueno, siguiendo, habría que mejorar también el formato de ciertas cosas como el espacio de la sidebar. Derecha, no izquierda, perdón. Donde me aparecen los contenidos de agentes y demás, o dreads."
- **Behavior**:
  1. Make the left `Sidebar` width resizable via an unclipped right-edge vertical separator grip (`.sidebar__grip`, `role="separator"`, `aria-label="Resize sidebar"`, pointer drag + `ArrowLeft`/`ArrowRight` keyboard ±12px + double-click reset to `252px`), persisted in `localStorage` (`kite:sidebar-width`, clamped `200–360px`), and automatically clamped at narrow viewports (`<= 960px` / `<= 860px`) so `960x680` with `RightDock` open never causes horizontal overflow.
  2. Tighten `.sidebar__section-heading` from `44px` to `36px` with consistent padding (`8px 6px 6px 8px`), keeping `.sidebar__routines-button` `width: auto; white-space: nowrap;` and clean `+` trigger alignment.
  3. Refine `AgentRoster` rows (`min-height: 40px`, `28px` avatars, cleaner title/subtitle hierarchy and activity badge spacing), restyle `ThreadRoster` `.chat-rail__search` into a recessed bordered field (`28px` height, `--control-radius`), reduce excessive nested workspace-thread indentation (`18px` with a subtle `1px` vertical guide rail while strictly preserving hover quick-action clearance), unify `WorkspaceRoster` row/branch spacing with `ThreadRoster`, and anchor `SidebarFooter` flush to the bottom edge via `border-top: 1px solid var(--separator)`.
- **Checks**: `npx vitest run src/components/Sidebar.test.tsx src/components/sidebar/AgentRoster.test.tsx src/components/sidebar/ThreadRoster.test.tsx src/components/sidebar/WorkspaceRoster.test.tsx src/components/sidebar/SidebarFooter.test.tsx`.

### S3 — Tier 3 Quality Gate, Independent Visual Verification & Clean-Room Hygiene
- **Behavior**:
  1. Pass full Tier 3 `npm run verify:gate -- --tier large` (`verify:ipc`, `verify:design`, `audit-references.mjs --check`, `tsc --noEmit`, Vitest, and Desktop CDP E2E `desktop-smoke`, `ui-layout`, `agents-routines`, `orchestration`).
  2. Pass Independent Read-Only Visual Verifier inspection of `report.json`, `process-logs.txt`, and all `1366x840` + `960x680` screenshots (`APPROVE`).
- **Checks**: `npm run verify:gate -- --tier large`, `node .kite/sanitizer/audit-references.mjs --check`.

### S4 — Maximized Window Startup & App-Switch Sidebar Stability
- **Verbatim**:
  > "Cada vez que yo actualizo o abro, la aplicación inicialmente. ¿No se abre expandida? ¿Se abre como co, en su versión más, no lo sé, normal? No expandido básicamente. Tengo que maximizarlo y ahí bueno. Eso sería lo, lo corregir, o sea, no tener que maximizarlo, sino que partiera así. Em, otra cosa, cuando cambio de aplicación. A veces se hace como una animación en la sidebar, como un resize. No sé, no lo hace siempre, pero sucede a veces. Hace como un resize. ¿Debería mantenerse normal toda la aplicación cuando me paso a otra aplicación y luego vuelvo? Bueno, a menos que yo mismo haga el resize, que no he hecho y, bueno, pasan esas cosas. ¿Hay que llegar a corregir eso?"
- **Behavior**:
  1. Configure the `main` window in `src-tauri/tauri.conf.json` with `"maximized": true` (retaining `width: 1400`, `height: 900`, `center: true`, and `decorations: false` for clean unmaximize/restore bounds) and ensure `.setup(...)` in `src-tauri/src/main.rs` maximizes the window on both normal startup and post-update relaunch while only calling `unminimize()` when actually minimized (also preserving maximized state in single-instance and global-hotkey focus paths).
  2. Remove the legacy `[hidden]`-era CSS `transition: width, min-width, opacity, transform` on `body.kite-app .workspace-shell > .sidebar` in `src/visual-language.css` (leaving show/hide animation strictly to Framer Motion `<motion.aside>` with `<AnimatePresence initial={false}>`), so restoring from minimized/occluded/app-switch states never plays a phantom sidebar width resize animation.
  3. Guard viewport width listeners in `Sidebar.tsx`, `RightDock.tsx`, and `AppMainStage.tsx` via a shared helper (`src/lib/viewportGuard.ts`) against hidden, minimized, zero-sized, and Win32 iconic (`<=200x100`) transient dimensions, and guard `clampSidebarWidth` against `viewportWidth <= 0`.
  4. Scope `.app-browser-sidebar` width transitions in `src/index.css` and `isWidthGliding` in `RightDock.tsx` strictly to intentional open/close and thread-scope width changes — never OS window resizes or app-switch restores — and disable dock width transitions while `html[data-window-state='minimized']`.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code window::tests`, `npx vitest run src/lib/viewportGuard.test.ts src/components/Sidebar.test.tsx src/components/RightDock.test.tsx src/components/app/AppMainStage.test.tsx`, `npm run verify:gate -- --tier large --rebuild-rust`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shell layout geometry across all modes, RightDock fullscreen/spacer, and Code multi-pane splits)`): Convert `.workspace-shell`, `.sidebar`, `.main-pane` views (`.pane`, `.chat-surface`, `.terminal-view-container`, `.code-pane-panel`, `.pane.agent-pane`), and `.app-browser-sidebar` to a full-bleed `1px`-hairline fused shell (`src/index.css`, `src/visual-language.css`, `src/components/views/terminal.css`, `src/components/views/agents/agent-surface.css`, `src/components/code/PaneNodeRenderer.tsx`).
- [x] **T2** (`S2`, Risk: `none`): Add persisted resizable left sidebar grip + responsive compact viewport clamping (`src/components/Sidebar.tsx`) and refine sidebar headers, recessed thread search, tighter nested tree indentation with guide rails, `AgentRoster` density, and flush `SidebarFooter` (`src/components/sidebar/AgentRoster.tsx`, `src/components/sidebar/SidebarFooter.tsx`, `src/index.css`, `src/visual-language.css`).
- [x] **T3** (`S2, S3`, Risk: `none`): Add unit tests for sidebar resize grip, keyboard/pointer persistence, double-click reset, and responsive clamping (`src/components/Sidebar.test.tsx`) and run targeted Vitest suite (`10 files, 70 tests passed`).
- [x] **T4** (`S3`, Risk: `item 3`): Pass Tier 3 `npm run verify:gate -- --tier large` (`4/4` E2E specs passed across 16 screenshots at `1366x840` & `960x680`), Independent Read-Only Visual Verifier (`APPROVE`, `thread:4426d38f-ab6d-4750-b42a-e6ffe8f4d5dd`), and `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`).
- [x] **T5** (`S4`, Risk: `item 3 (main window startup config & focus helper)`): Configure `main` window startup maximized in `src-tauri/tauri.conf.json`, harden startup/single-instance/hotkey focus in `src-tauri/src/main.rs` and `src-tauri/src/window.rs`, and assert `main_window.maximized` in `window::tests`.
- [x] **T6** (`S4`, Risk: `item 3 (shared shell/sidebar CSS transitions & viewport resize listeners)`): Add `src/lib/viewportGuard.ts`, guard `Sidebar.tsx`/`RightDock.tsx`/`AppMainStage.tsx` against transient hidden/minimized/iconic viewports, disable legacy `.sidebar` CSS width transition in `src/visual-language.css`, add `<AnimatePresence initial={false}>` in `Sidebar.tsx`, and scope `RightDock` width transitions in `src/index.css` & `RightDock.tsx` with RED -> GREEN Vitest coverage.
- [ ] **T7** (`S4, S3`, Risk: `item 3`): Re-run Tier 3 `npm run verify:gate -- --tier large --rebuild-rust` once the running dev `kite-code.exe` lock is closed and the 5 pre-existing unrelated `dispatch::`/`dispatch_wire::` failures in dirty `feat/agents-platform-v4` are resolved so `report.json` records `PASS` (`DESKTOP-SMOKE-01`, `UI-LAYOUT-01`, and visual inspection of all 22 PNGs are already clean).

---

## Log

- **L1 (2026-11-28 — User Request & Visual Authorization)**:
  > "Ya no quiero que sean tres cards separadas, lo que defina nuestra aplicación quiere decir. Nosotros tenemos como un espacio entre cada. Parte, por ejemplo, la seita de la izquierda, luego el contenido. Que puede ser agent, code o threads. Y luego viene la sidebar izquierda donde están ciertos componentes. Bueno quisiera realmente fusionar. Eso como lo hacen todos, y dividirlo por una simple línea, en lugar de por un espacio tan grande. Y también utilizar la parte de abajo. Que queda como un espacio también entre. Sin utilizar. Bueno, siguiendo, habría que mejorar también el formato de ciertas cosas como el espacio de la sidebar. Derecha, no izquierda, perdón. Donde me aparecen los contenidos de agentes y demás, o dreads."
  > "Bueno, con respecto a las modificaciones visuales, sí quiero que se apliquen como tal."

- **L2 (2026-11-28 — Verification & Closeout, commit `a52317e`)**:
  - **Commit**: `a52317e` (`feat(shell): fuse workspace layout with hairline dividers and resizable sidebar` on `feat/unified-shell-and-sidebar`).
  - **Unit Tests & Static Checks**: Targeted Vitest (`10 passed (10)`, `70 passed (70)` including 4 new `Sidebar resize grip` tests), `tsc --noEmit` PASS, `verify:ipc` PASS (`441` registered, `0` new broken calls), `verify:design` PASS (`0` errors), `audit-references.mjs --check` `[AUDIT CLEAN]`.
  - **Tier 3 Gate (`2026-11-28T13-22-57-874Z`)**: `VERDICT: PASS` (`agents-routines`, `desktop-smoke`, `ui-layout`, `code-diffs`: `4/4 passed, 0 failed`).
  - **Independent Visual Verifier (`reviewer`, `thread:4426d38f-ab6d-4750-b42a-e6ffe8f4d5dd`)**: `APPROVE` after inspecting `report.json`, `process-logs.txt` across all 4 specs, and all 16 `1366x840` / `960x680` screenshots.

- **L3 (2026-12-07 — Follow-up Correction Request & Approval)**:
  > "Me gustaría que fuéramos a atacar cosas bastante pequeñas sobre el comportamiento que se tiene en algunos puntos. Por ejemplo. Cada vez que yo actualizo o abro, la aplicación inicialmente. ¿No se abre expandida? ¿Se abre como co, en su versión más, no lo sé, normal? No expandido básicamente. Tengo que maximizarlo y ahí bueno. Eso sería lo, lo corregir, o sea, no tener que maximizarlo, sino que partiera así. Em, otra cosa, cuando cambio de aplicación. A veces se hace como una animación en la sidebar, como un resize. No sé, no lo hace siempre, pero sucede a veces. Hace como un resize. ¿Debería mantenerse normal toda la aplicación cuando me paso a otra aplicación y luego vuelvo? Bueno, a menos que yo mismo haga el resize, que no he hecho y, bueno, pasan esas cosas. ¿Hay que llegar a corregir eso?"
  > "sih azlo"

- **L4 (2026-12-07 — S4 Implementation & Tier 3 Verification)**:
  - **Unit Tests & Static Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code window::tests` (`4 passed; 0 failed`), targeted shell blast-radius Vitest (`viewportGuard.test.ts`, `Sidebar.test.tsx`, `sidebar/`, `RightDock.test.tsx`, `dock/`, `TitleBar.test.tsx`, `AppMainStage.test.tsx` — all passed), `npx tsc --noEmit` PASS, `verify:ipc` PASS (`0` new broken contracts), `verify:design` PASS (`0` errors on all 12 changed files), `audit-references.mjs --check` PASS.
  - **Desktop CDP E2E (fresh binary `src-tauri/target/debug/deps/kite_code.exe`)**: `DESKTOP-SMOKE-01` PASS (`consoleErrors=0, pageErrors=0`) and `UI-LAYOUT-01` PASS (`consoleErrors=0, pageErrors=0`, 22 screenshots across `1366x840` & `960x680`).
  - **Independent Visual Verifier (`reviewer`, `thread:028bd17c-002a-4197-bce1-f23e38989ba4`)**: Visual & shell inspection **PASS / CLEAN** across all 22 PNGs (confirming Windows **Restore** icon on initial launch, intact `.mode-toggle--stadium`, flush `1px` dividers, zero overlap/overflow/clipping); overall gate verdict held `REJECT` solely because `test-results/quality-gate/2026-12-07T22-58-13-515Z/report.json` failed on 5 pre-existing unrelated tests in dirty `dispatch/`/`dispatch_wire/`, leaving `T7` open until those are cleared and dev `kite-code.exe` is unlocked for final `--rebuild-rust` gate pass.
