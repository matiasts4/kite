# Terminal UX — Quick Commands, OSC 8 Links, Theme Import, Context Extract, and Floating Drawer

Objective: Author standalone, agent-first terminal UX utility engines and UI components (quick commands store, OSC 8 hyperlink parser and safety validator, Ghostty/Warp theme importer with WCAG contrast adjustment, ANSI-stripping context extractor, right-click context menu, quick commands popover, and `Ctrl+Alt+A` floating terminal drawer) ready to mount in a follow-up integration task without disturbing live terminal surfaces or E2E flows.
Branch: feat/linux-port-and-remote-nodes. Test runner: `npx vitest run src/lib/terminalUx/ src/components/terminal-ux/`.
Agent Impact: none — standalone frontend utility engines and unmounted UI components; no MCP tools, prompt compilation, autonomy policies, routines, ESTOP, or core skills are modified.
Does not change protected zones (`SidebarTopChrome`, `CenterShellHeader`, `DockTabBar`, `WindowCaptionOverlay`, `StatusBar`).

## Specs

- **S1 — Quick Commands & Reusable Agent Prompts Store (`src/lib/terminalUx/quickCommandsStore.ts`)**:
  - Verbatim:
    > "Global + Workspace-scoped quick commands & reusable agent prompts, CRUD, search filter, JSON/localStorage persistence, sensible defaults"
  - Behavior:
    - Manages two scopes (`global` and `workspace`) for quick commands and reusable agent prompts (`kind: 'command' | 'prompt'`).
    - Provides deterministic CRUD (`listQuickCommands`, `addQuickCommand`, `updateQuickCommand`, `deleteQuickCommand`, `resetQuickCommandsToDefaults`), case-insensitive search filtering across title, command/body, description, and tags, plus JSON export/import with schema validation and safe localStorage persistence.
    - Ships sensible built-in defaults (e.g., git status, run tests, check diff, summarize failure, review staged changes) without requiring network or IPC calls.
    - Isolates workspace-scoped records by `workspaceId` so switching workspaces never leaks commands across repositories.
  - Checks: `npx vitest run src/lib/terminalUx/terminalUx.test.ts`.

- **S2 — OSC 8 Hyperlink Parser & Safety Validator (`src/lib/terminalUx/osc8Links.ts`)**:
  - Verbatim:
    > "OSC 8 hyperlink sequence parser + URL safety validator + action descriptors: Open in Kite Browser, Open in System Browser, Copy URL"
  - Behavior:
    - Parses OSC 8 hyperlinks (`ESC ] 8 ; params ; uri (BEL | ESC \) label ESC ] 8 ; ; (BEL | ESC \)`) including optional `id=` parameters, multiple links in one stream, and unterminated/malformed sequence resilience.
    - Validates candidate URLs strictly: allows `https:`, `http:`, and `file:`; rejects dangerous schemes (`javascript:`, `data:`, `vbscript:`, `blob:`, `about:`), empty strings, whitespace-only values, and ASCII control characters.
    - Emits typed action descriptors for safe links: `Open in Kite Browser` (for `http:`/`https:`), `Open in System Browser`, and `Copy URL` (always available for safe links).
  - Checks: `npx vitest run src/lib/terminalUx/terminalUx.test.ts`.

- **S3 — Terminal Theme Importer & WCAG Contrast Guard (`src/lib/terminalUx/terminalThemeImport.ts`)**:
  - Verbatim:
    > "Ghostty config and Warp YAML theme parser -> normalized 16-color ANSI + background/foreground/cursor palette + WCAG contrast auto-adjustment function for unreadable foreground/background pairs"
  - Behavior:
    - Parses Ghostty key-value config syntax (`background`, `foreground`, `cursor-color`, `selection-background`, `selection-foreground`, `palette = N=#rrggbb`) and Warp YAML theme files (`background`, `foreground`, `accent`, `cursor`, `details`, `terminal_colors.normal.*`, `terminal_colors.bright.*`), handling comments, quotes, `#`-prefixed and bare 6-digit/3-digit hex values, and fallback defaults for missing ANSI slots.
    - Normalizes output to a single `ImportedTerminalTheme` shape with 16 uppercase/lowercase-consistent `#rrggbb` ANSI colors, `background`, `foreground`, `cursor`, `selectionBackground`, and detected `mode: 'dark' | 'light'`.
    - Computes exact WCAG 2.1 relative luminance and contrast ratio; `ensureReadableContrast(fg, bg, minRatio = 4.5)` leaves compliant pairs untouched and iteratively lightens/darkens the foreground until reaching `minRatio` (falling back to `#ffffff` or `#000000` if needed).
  - Checks: `npx vitest run src/lib/terminalUx/terminalUx.test.ts`.

- **S4 — Terminal Context Extractor (`src/lib/terminalUx/terminalContextExtract.ts`)**:
  - Verbatim:
    > "ANSI escape sequence stripper + bounded scrollback extractor formatting clean markdown context snippets for `Copy Context` / `Add Selection to Chat`"
  - Behavior:
    - Strips SGR/CSI, OSC (including OSC 8 hyperlinks, preserving link labels), DCS/APC/PM/SOS, carriage-return overwrites, and stray C0 control characters while preserving newlines and tabs.
    - Extracts bounded scrollback (configurable `maxLines` and `maxChars` caps with deterministic tail preservation and truncation marker) so oversized logs never flood chat context.
    - Formats clean Markdown fenced code blocks with optional metadata header (`sessionId`, `cwd`, `source: 'selection' | 'scrollback'`, `lineCount`, `truncated`).
  - Checks: `npx vitest run src/lib/terminalUx/terminalUx.test.ts`.

- **S5 — Standalone Agent-First Terminal UX Components (`src/components/terminal-ux/`)**:
  - Verbatim:
    > "TerminalContextMenu.tsx (Agent-first right-click context menu: Copy, Paste, Copy Context, Add Selection to Chat, Reset Terminal, Quick Commands submenu, Copy Session ID, Continue in Chat; keyboard accessible + viewport clamped); QuickCommandsPopover.tsx (Searchable popover with Global/Workspace tabs + Add/Run/Edit/Delete quick commands); FloatingTerminalDrawer.tsx (Global `Ctrl+Alt+A` floating terminal container with multi-tab strip, CWD badge, Dock-to-Center button, minimize/close, and render-prop slot for PTY pane); terminal-ux.css"
  - Behavior:
    - `TerminalContextMenu`: Renders at viewport-clamped coordinates with full keyboard navigation (`ArrowDown`, `ArrowUp`, `ArrowRight`/`ArrowLeft` for Quick Commands submenu, `Home`, `End`, `Enter`, `Escape`) and ARIA `menu`/`menuitem` semantics.
    - `QuickCommandsPopover`: Searchable popover switching between `Global` and `Workspace` tabs, supporting Run, Add, Edit, and Delete workflows with inline validation and `Escape` close.
    - `FloatingTerminalDrawer`: Registers a global `Ctrl+Alt+A` toggle listener (opt-in via prop, enabled by default), renders a multi-tab strip with active tab selection and close/add triggers, CWD badge, Dock-to-Center action, minimize/restore toggle, close button, and a `renderPane(tab)` render-prop slot for mounting any PTY surface.
    - `terminal-ux.css`: Consumes semantic CSS tokens from `src/visual-language.css` only — zero ad-hoc hex colors and zero arbitrary pixel radii.
  - Checks: `npx vitest run src/components/terminal-ux/TerminalUxComponents.test.tsx`.

## Tasks

- [x] **T1** (`S1`, `S2`, `S3`, `S4`, Risk: `item 2 (OSC 8 URL protocol allowlist & control-char rejection)`, route: `inline`): Create `src/lib/terminalUx/quickCommandsStore.ts`, `osc8Links.ts`, `terminalThemeImport.ts`, and `terminalContextExtract.ts`.
- [x] **T2** (`S1`, `S2`, `S3`, `S4`, Risk: `none`, route: `inline`): Add comprehensive unit tests in `src/lib/terminalUx/terminalUx.test.ts`.
- [x] **T3** (`S5`, Risk: `none`, route: `inline`): Create `src/components/terminal-ux/terminal-ux.css`, `TerminalContextMenu.tsx`, `QuickCommandsPopover.tsx`, and `FloatingTerminalDrawer.tsx`.
- [x] **T4** (`S5`, Risk: `none`, route: `inline`): Add component interaction, keyboard navigation, and viewport clamping tests in `src/components/terminal-ux/TerminalUxComponents.test.tsx`.
- [x] **T5** (`S1`–`S5`, Risk: `none`, route: `inline`): Run `npx vitest run src/lib/terminalUx/ src/components/terminal-ux/`, verify file length (`<= 450` lines), zero hex colors and zero arbitrary pixel radii in CSS, and update checkboxes with observed output.
- [ ] **T6** (`S2`, `S3`, `S5`, Risk: `item 3 (optional canvas/find/mouse props — backward compatible)`): Wave B live canvas integration — wire optional `Aa`/`.*` toggles in `TerminalFindBar.tsx`, optional `onOpenContextMenu` in `useTerminalMouseTracking.ts`, and optional cached `minContrastRatio` auto-boost in `canvasGridRenderer.ts`. Code complete; pending batched Vitest/`tsc` verification at Wave B close.
- [ ] **T7** (`S1`, `S2`, `S4`, `S5`, Risk: `item 6 (live terminal surface stays <= 995 lines via extracted hook)`): Wave C live wiring — extract `src/components/terminal-ux/useTerminalUxOverlay.ts`, wire `TerminalContextMenu` + `onOpenContextMenu` + `TerminalFindBar` `Aa`/`.*` toggle state in `src/components/views/TerminalCanvasSurface.tsx`, mount `QuickCommandsPopover` in `src/components/views/terminal/TerminalToolbar.tsx`, and add collapsible "Import Ghostty / Warp Theme" card in `src/components/views/settings/TerminalTab.tsx`. Code complete; pending batched Vitest/`tsc` verification at Wave C close.

## Log

- **L1 (2026-12-18)**:
  > "Build the clean-room ODD-5 specification and standalone Agent-First Terminal UX modules (`odd/tasks/terminal-ux-quick-commands-and-floating.md`, `src/lib/terminalUx/`, `src/components/terminal-ux/`). Exclusive file ownership (do NOT modify `App.tsx` or any live mounted terminal files yet so E2E is unaffected). Follow `AGENTS.md §1-§2`: semantic CSS tokens only, zero ad-hoc hex colors in CSS, zero arbitrary pixel radii, `<= 450` lines per file."
- **L2 (2026-12-18)**: Verified `npx vitest run src/lib/terminalUx/ src/components/terminal-ux/` -> `Test Files 2 passed (2)`, `Tests 19 passed (19)` (`terminalUx.test.ts`: 13/13, `TerminalUxComponents.test.tsx`: 6/6). Fixed indented Warp YAML base-indent handling in `parseWarpTheme`, compacted `quickCommandsStore.ts` (375 lines) and `terminal-ux.css` (395 lines) to stay `<= 450` lines across all files, and confirmed zero hex colors and zero arbitrary pixel radii in `terminal-ux.css`.
- **L3 (2026-12-18)**: Wave B live integration updated `TerminalFindBar.tsx` (optional `caseSensitive`/`useRegex` toggles with `aria-pressed`), `useTerminalMouseTracking.ts` (optional `onOpenContextMenu` with existing copy/paste fallback preserved), and `canvasGridRenderer.ts` (optional cached `minContrastRatio` contrast boost delegating to `ensureReadableContrast`, disabled by default). Did not edit `TerminalTab.tsx` because `src/components/views/terminal/TerminalTab.tsx` does not exist (real live components are `TerminalView.tsx`, `TerminalToolbar.tsx`, and `TerminalCanvasSurface.tsx` at 989 lines — outside this worker's exclusive file ownership). Also noted exact exports in `src/lib/terminalUx/`: `formatTerminalContextMarkdown` (not `extractTerminalContext`) and `validateOsc8Url`/`getOsc8LinkActions` (not `classifyOsc8Url`). Verification deferred to Wave B coordinator batch.
- **L4 (2026-12-18)**: Wave C live wiring complete within exclusive file ownership (no `vitest`/`tsc`/`cargo` executed inside worker; deferred to Wave C coordinator batch):
  - Created `src/components/terminal-ux/useTerminalUxOverlay.ts` (255 lines): manages `contextMenuPos`, `quickCommandsOpen`, `caseSensitive`/`useRegex` toggle state, `Copy Context` (`extractBoundedScrollback` + `formatTerminalContextMarkdown`), `Add Selection to Chat` (`kite:chat-insert-draft` + clipboard fallback), `Continue in Chat` (`kite:chat-continue-from-terminal` + clipboard fallback), `Copy Session ID`, `Quick Commands` execution (shell `sendInput` / prompt chat draft event), local non-destructive `Reset Terminal`, and `inspectOsc8Link` (`validateOsc8Url` + `getOsc8LinkActions`).
  - Updated `src/components/views/TerminalCanvasSurface.tsx` (994 lines, `<= 995` cap): wired `useTerminalUxOverlay` via `openContextMenuRef` into `useTerminalMouseTracking`, passed `caseSensitive`/`useRegex` toggles into `TerminalFindBar`, and rendered `<TerminalContextMenu {...ux.contextMenuProps} />`. Note: controller-level regex/case-sensitive match recomputation inside `useTerminalFindController.ts` / `terminalGridText.ts` was outside Wave C ownership and remains a follow-up.
  - Updated `src/components/views/terminal/TerminalToolbar.tsx` (243 lines): added compact `Commands` trigger button mounting `<QuickCommandsPopover />` with direct `write_terminal` PTY execution for commands, chat draft dispatch + clipboard fallback for prompts, outside-click dismissal, and optional `onRunQuickCommand` override prop.
  - Updated `src/components/views/settings/TerminalTab.tsx` (628 lines): added collapsible "Import Ghostty / Warp Theme" card using `parseGhosttyTheme` / `parseWarpTheme`, live core + 16-color ANSI preview swatches with contrast readout, and Apply action persisting via `writeThemeCustomizations` + `applyThemeCustomizationsToDocument` + `kite:theme-changed`.
