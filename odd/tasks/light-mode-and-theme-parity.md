# Light Mode & Visual Theme Parity Overhaul

Objective: Eliminate all visual regressions, contrast collapses, broken topbar/header chrome, invisible dark-only brand logos, inverted Settings theme previews, undefined CSS tokens, and color-override switching bugs across Light Mode and all 5 built-in light visual theme packs (`kite-light`, `warm-atelier`, `catppuccin-latte`, `solarized-light`, `github-light`) while preserving Dark Mode parity.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `npm run verify:ipc`, `npm run verify:design`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 session::`, `npm run verify:desktop:e2e -- --spec light-mode-themes --spec topbar-popovers --spec ui-layout`.
Agent Impact: none — changes are confined to the UI theme engine, CSS design tokens/surfaces, theme-aware brand logos, Settings previews, and native window theme sync; zero changes to agent MCP tools, `agent_mind/`, autonomy/tool policies, routines, ESTOP, or bundled skills.
Does not change protected zones (`TitleBar.tsx` `.mode-toggle--stadium` core geometry `32px` track / `26px` item / `9999px` radius, padding, or `layoutId="titlebar-mode-toggle-indicator"` motion).

## Specs

- **S1 — Topbar, Header Chrome & Backdrop Legibility in Light Mode**:
  - Verbatim:
    > "Mira, tenemos que lanzar un ODD bastante grande, pasando a corregir absolutamente todo con respecto al cambio de el tema de modo claro a oscuro. O sea, me refiero de oscuro a claro, perdón. Básicamente en el modo oscuro se ve todo perfecto, pero en el modo claro todo se rompe. Eh en muchísimas partes se ve mal. A ver, en las partes de configuraciones por lo que veo se ve bien, pero en las partes de, como, los componentes superiores o bueno, en muchas otras partes se ve muy mal. Diría que podemos mejorarlo muchísimo."
  - Behavior:
    - `.titlebar` renders an explicit luminous frosted surface (`--glass-titlebar-bg`) in light glass/backdrop modes and a crisp harmonized light surface in solid light mode, with a subtle bottom hairline (`--shell-seam`), so brand lockup, sidebar toggle, topbar pills (`RAM`, `Quotas`, `AgentUpdatesBadge`, Voice orb toggle), notification bell, side panel toggle, and Windows caption controls maintain WCAG AA contrast (`>= 4.5:1` for text / `>= 3:1` for UI icons) even when switching directly from Dark Mode with an active dark backdrop (e.g., `aurora-mesh`).
    - `html[data-theme='light'] .stage-backdrop__scrim` enforces a luminous light veil floor so dark wallpapers cannot crush light-mode foreground ink across the TitleBar, Sidebar, main panes, code editors, or terminals.
    - `html[data-surface-glass='true'][data-theme='light']` raises opacity floors for `--glass-titlebar-bg`, `--glass-island-bg`, `--glass-sidebar-bg`, `--glass-sticky-bg`, `--glass-sticky-pane-bg`, `--glass-composer-bg`, `--glass-code-bg`, and `--glass-terminal-bg` to keep surfaces bright, airy, and readable.
    - `catppuccin-latte` defaults to `defaultBackdrop: 'none'` (matching all other light packs) so selecting it never loads a dark amber gradient behind light-mode ink; all 5 light packs define solid `--sidebar-fill` values in solid mode and crisp daylight tokens (`kite-light` harmonized with `#f8fafc` / `#ffffff` / `#f1f5f9`).
    - `.update-circular-btn` hover/ready states remain readable in Light Mode (no white-on-light-tint hover).
  - Checks: `src/visual-language.test.ts`, `src/components/TitleBar.test.tsx`, `scripts/e2e/specs/light-mode-themes.e2e.mjs` (computed TitleBar contrast check + visual verification across all 5 light themes and dark-backdrop -> light switch).

- **S2 — Theme Engine, Color-Override Safety & Native Window Sync**:
  - Verbatim:
    > "También, bueno, revisa si es que hay errores con respecto a los cambios de temas o colores. Claro, en los temas se cambian los colores. Eh, y bueno, creo que también puede llegar a haber errores con respecto a eso."
  - Behavior:
    - `html[data-theme='light']` explicitly sets `color-scheme: light` in `src/index.css` so native `<select>`, `<option>`, and WebView2 scrollbars match Light Mode.
    - Custom `overrides.accent` computes mode-aware `--accent-fill-hover` (darkens with `#000000` in light mode instead of washing out with `#ffffff`), `--accent-fill-active`, WCAG contrast-safe `--accent-on-fill` / `--accent-ink` (`#ffffff` vs `#0f172a` based on relative luminance), `--focus-ring`, `--selection-fill`, and `--accent-fill-ring`, and cleans up all inline variables on reset or palette switch.
    - Custom `overrides.surface` and `overrides.ink` are polarity-checked against `resolvedMode` in both `applyThemeCustomizationsToDocument` and `resolveTerminalCanvasTheme` so a dark custom surface/light ink set in Dark Mode never turns Light Mode black-on-black (or white-on-white), while preserving the user's saved override when switching back to Dark Mode.
    - `warm-atelier` defines the complete semantic status and syntax token set (`--status-*`, `--warning*`, `--running-text`, `--danger-ink`, `--code-*`), `[data-border-style='soft-glass']` defines light-mode border/shadow rules, and typos (`var(--sidebar)`, `var(--line)`) plus undefined semantic CSS variable aliases (`--text-muted`, `--bg`, `--sidebar`, `--line`, `--border-subtle`, `--success`, `--success-text`, `--status-done`, `--status-ok`, `--status-warn`, `--status-error`, `--status-danger`, `--danger`, `--danger-text`, `--danger-tint`, `--success-tint`, `--surface-overlay`, `--surface-hover`, `--surface-card`, `--bg-muted`, `--error-text`, `--on-accent`, `--scrollbar-thumb-hover`) are reconciled cleanly in `src/visual-language.css`.
    - Native Tauri window theme and WebView2 default background color sync with `appearanceMode` on startup and `save_theme_preferences` so resizing or booting in Light Mode does not flash dark chrome.
  - Checks: `src/lib/themeCustomizations.test.ts`, `src/components/views/terminal/canvas/terminalTheme.test.ts`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 session::`.

- **S3 — Theme-Aware Provider Logos & Isolated Settings Theme Previews**:
  - Verbatim:
    > "En los temas claros sí que se ven mal los componentes superiores y otras partes, pero claro, es algo que tienes que pasar a corregir absolutamente todo."
  - Behavior:
    - Command Palette (`CommandPaletteModal.tsx`) renders engine/provider icons via `<BrandLogo engine={...} size={18} />` instead of hardcoded `-onDark.png` URLs so all provider logos (Codex, Cursor, OpenCode, GitHub Copilot, Kimi, etc.) swap automatically to crisp `-onLight.png` assets in Light Mode.
    - `engineCatalog.ts` and `providerRegistry.ts` provide theme-aware logo resolution helpers while preserving existing export contracts.
    - Settings Theme Pack miniature cards (`.theme-preview--rich[data-surface-glass='true']`) derive rail and pane surfaces from each card's own scoped `--sidebar-fill` / `--pane` tokens rather than inheriting the Settings modal's light `--glass-elevated-bg`, so Dark Theme pack previews stay genuinely dark when browsing Settings in Light Mode.
    - `.zed-figure-preview--*` uses theme-aware borders, and `--glass-modal-scrim` in Light Mode provides sufficient contrast separation behind Settings/modals.
  - Checks: `src/components/modals/CommandPaletteModal.test.tsx`, `src/visual-language.test.ts`, `scripts/e2e/specs/light-mode-themes.e2e.mjs` (verifies `-onLight.png` visible logos in Command Palette and dark luminance on dark theme preview cards in Light Mode).

- **S4 — Whole-App Light-Mode Surface & Token Remediation (All Views, Popovers, Modals, Controls)**:
  - Verbatim:
    > "Básicamente en el modo oscuro se ve todo perfecto, pero en el modo claro todo se rompe. Eh en muchísimas partes se ve mal."
  - Behavior:
    - Remove the `:root` dark palette clobber from `src/components/views/agents.css` (scoping dark defaults exclusively to `[data-theme='dark']` / global theme tokens) so Agents views inherit Light Mode tokens cleanly.
    - Adapt global `.stadium-btn--primary`, `.stadium-btn--secondary`, `.stadium-btn--stone`, `.stadium-circle-btn`, and `.chat-composer__send` to semantic light-mode surfaces instead of hardcoded near-black hexes.
    - Replace unwrapped hardcoded dark/white hex and rgba literals across topbar badges/popovers (`telemetry-popover.css`, `quota-popover.css`, `AgentUpdatesBadge.css`, `topbar-popovers.css`), floating Argos controls (`argosFloat.css`), modals/pickers (`WhatsNewModal.tsx`, `AgentPaneResumeModal.tsx`, `AccountVaultUI.tsx`, `AccountTab.tsx`, `color-picker-popover.css`), Chat & Composer (`chat-core.css`, `composer.css`, `ConsultativeDraftCard.tsx`, `AgentReflectionCard.tsx`, `ChatHome.tsx`), Code Workbench & Terminal (`code-workbench.css`, `terminal.css`), Diffs (`diffs.css`, `DiffFileCard.tsx`, `DiffFocusedHeader.tsx`, `DiffsCommitBar.tsx`), Files & Workspaces (`files.css`, `MarkdownPreviewPane.tsx`, `workspaces.css`), Agents Settings (`agents-settings.css`), and Hero mascot halos (`theme-visuals.css`).
    - All modified CSS adheres to `AGENTS.md` §1–§2 (4-tier semantic radii, 3-tier control heights) and passes `npm run verify:design`.
  - Checks: `npm run verify:design`, `npx tsc --noEmit`, `npx vitest run`, and `scripts/e2e/specs/light-mode-themes.e2e.mjs` at `1366x840` and `960x680` inspected by an independent read-only Verifier.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 3 (shared themeCustomizations & CSS token contract consumed across all views — verified via 75 Vitest tests, tsc, Vite build, Rust session tests, and live WebView2 E2E)`, route: `inline`): Upgrade the core theme engine (`src/lib/themeCustomizations.ts`, `src/components/views/terminal/canvas/terminalCanvasTypes.ts`), global CSS token layer (`src/index.css`, `src/visual-language.css`), backdrop veil & halos (`src/components/theme/StageBackdrop.tsx`, `src/components/theme/theme-visuals.css`), and native Tauri window theme sync (`src-tauri/src/session.rs`, `src-tauri/src/main.rs`).
- [x] **T2** (`S1`, `S3`, `S4`, Risk: `none`, route: `subagent`): Fix topbar pill/popover light-mode polish, Command Palette `<BrandLogo>` theme switching (`CommandPaletteModal.tsx`, `engineCatalog.ts`, `providerRegistry.ts`), floating Argos controls (`argosFloat.css`), and modals/pickers (`WhatsNewModal.tsx`, `AgentPaneResumeModal.tsx`, `AccountVaultUI.tsx`, `color-picker-popover.css`, `quota-popover.css`, `telemetry-popover.css`, `AgentUpdatesBadge.css`, `topbar-popovers.css`).
- [x] **T3** (`S3`, `S4`, Risk: `none`, route: `subagent`): Fix Settings dark theme pack preview isolation (`settings.css`), `AccountTab.tsx` semantic status colors, `agents.css` `:root` dark token clobber, and `agents-settings.css` light-mode contrast.
- [x] **T4** (`S4`, Risk: `none`, route: `subagent`): Fix Chat, Composer, Code Workbench, Terminal, Diffs, Files, and Workspaces hardcoded dark literals and light glass contrast (`chat-core.css`, `composer.css`, `ConsultativeDraftCard.tsx`, `AgentReflectionCard.tsx`, `ChatHome.tsx`, `code-workbench.css`, `terminal.css`, `diffs.css`, `DiffFileCard.tsx`, `DiffFocusedHeader.tsx`, `DiffsCommitBar.tsx`, `files.css`, `MarkdownPreviewPane.tsx`, `workspaces.css`).
- [x] **T5** (`S1`, `S2`, `S3`, `S4`, Risk: `none`, route: `inline`): Add/update deterministic Vitest unit and CSS contract tests (`themeCustomizations.test.ts`, `visual-language.test.ts`, `TitleBar.test.tsx`, `CommandPaletteModal.test.tsx`, `terminalTheme.test.ts`) and Rust unit tests (`session.rs`).
- [x] **T6** (`S1`, `S2`, `S3`, `S4`, Risk: `none`, route: `inline`): Author Desktop CDP E2E suite `scripts/e2e/specs/light-mode-themes.e2e.mjs` covering Dark->Light live toggle over dark backdrop, all 5 light themes, TitleBar contrast audit, Command Palette `-onLight.png` logos, Settings dark theme preview luminance, and `1366x840` + `960x680` layout snapshots (with sabotage gate check).
- [x] **T7** (`S1`, `S2`, `S3`, `S4`, Risk: `none — all automated gates, sabotage check, and independent read-only visual verification passed`, route: `inline`): Run full Tier 3 verification (`tsc`, Vitest, Cargo, `verify:ipc`, `verify:design`, `audit-references`, Desktop CDP E2E), pass fresh read-only Verifier inspection over all AFTER PNGs, and close out this ODD.

## Log

- **L1 (2026-12-15)**:
  > "Mira, tenemos que lanzar un ODD bastante grande, pasando a corregir absolutamente todo con respecto al cambio de el tema de modo claro a oscuro. O sea, me refiero de oscuro a claro, perdón. Básicamente en el modo oscuro se ve todo perfecto, pero en el modo claro todo se rompe. Eh en muchísimas partes se ve mal. A ver, en las partes de configuraciones por lo que veo se ve bien, pero en las partes de, como, los componentes superiores o bueno, en muchas otras partes se ve muy mal. Diría que podemos mejorarlo muchísimo. Este paso. Entonces, quiero que abarques todo eso. Puedes utilizar muchos subagentes para resolver esto. También, bueno, revisa si es que hay errores con respecto a los cambios de temas o colores. Claro, en los temas se cambian los colores. Eh, y bueno, creo que también puede llegar a haber errores con respecto a eso. A ver, por lo que veo, los temas no se ven mal, pero es simplemente el modo ca, el modo, o sea. El pasar al modo claro. Donde rompe bastante. Ah, bueno. Corrijo. En los temas claros sí que se ven mal los componentes superiores y otras partes, pero claro, es algo que tienes que pasar a corregir absolutamente todo. Entonces, continúa."
  - Completed full static codebase audit (5 parallel tracker subagents + whole-repo unwrapped-CSS & undefined-token scans) and live isolated WebView2 BEFORE visual audit (20 screenshots across all 5 light themes, dark-backdrop -> light switch, Command Palette, Code Workbench, Thread, Agent Argos, RightDock, topbar popovers, and Settings).
  - Key root causes identified: transparent `.titlebar` over dark `StageBackdrop` (compounded by `catppuccin-latte` defaulting to `solar-horizon` and low light glass opacity floors), missing `color-scheme: light`, light-mode custom accent hover washout + polarity bleed of `overrides.surface`/`overrides.ink` across modes, 89 undefined CSS custom properties, `agents.css` `:root` dark clobber, hardcoded `-onDark.png` logos in `CommandPaletteModal`, Settings dark theme preview cards inheriting light `--glass-elevated-bg`, and unwrapped dark hex/rgba literals across 21 production CSS files.
- **L2 (2026-12-15) — Tier 3 Verification & Closeout**:
  - `npx tsc --noEmit`: PASS (0 errors).
  - `npm run build` (`tsc && vite build`): PASS (0 errors).
  - `npm run verify:ipc`: PASS (0 new broken IPC contracts).
  - `npm run verify:design`: 0 errors in any file touched by this ODD (1 unrelated pre-existing dirty branch error in `src/lib/operator/planner/directorUiIntent.ts`).
  - `node .kite/sanitizer/audit-references.mjs --check`: AUDIT CLEAN (840 files, 0 leaks).
  - `npx vitest run` (10 theme/UI test files): PASS (10/10 files, 75/75 tests).
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (0 errors); `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 session::`: PASS (53 passed, 0 failed). Note: `cargo build --bin kite-code` could not overwrite `target/debug/kite-code.exe` (`os error 5`) while the live Kite Code dev app holds an execution lock; native window theme sync takes effect on next binary rebuild/restart.
  - Desktop CDP E2E (`npm run verify:desktop:e2e`):
    - `LIGHT-MODE-THEMES-01`: PASS (25.5s, 12 screenshots across `1366x840` & `960x680`, `consoleErrors=0, pageErrors=0`).
    - `TOPBAR-POPOVERS-01`: PASS (11.8s, dark-mode popover parity verified).
    - `DESKTOP-SMOKE-01`: PASS (3.9s).
    - `--spec light-mode-themes --sabotage=overlay`: SABOTAGE CAUGHT (3.3s, 1/1 passed).
  - Independent Read-Only Visual Verifier (`scout` subagent `thread:788a3646-8b3f-4afd-850e-f02ee19922cd`): **VERDICT: APPROVE** after inspecting all 12 light-mode screenshots, dark-mode popover regression screenshots, and `process-logs.txt` in `test-results/e2e/2026-12-15T16-11-00-022Z`.
  - Final Risk: `none` (all shared theme tokens, polarity-safe overrides, logo pairs, previews, and protected `.mode-toggle--stadium` geometry verified deterministically and visually).
