# Unified Modal Format & In-Modal Settings Navigation

Objective: Eliminate narrow, vertically stretched nested modals by reusing the Settings modal container with top-header Back/Forward navigation and inline wide subviews, and enforce one shared landscape modal geometry standard across all standalone modals and sheets in Kite Code.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx vitest run`, `npx tsc --noEmit`, `npm run verify:gate`.
Agent Impact: none — pure frontend modal geometry tokens, Settings modal history navigation, and inline view rendering; no agent MCP, `agent_mind/`, policy, routine, ESTOP, or skill contract changes.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Unified Modal Geometry Contract**:
  - Verbatim:
    > "algunos modales, por ejemplo los de configuración de cada, em plugin, rompen un poco el formato al extenderse, verticalmente, es decir, son muy angostos y son muy largos en vertical. Deberíamos adaptarnos y mantener un formato modal, de máximo. El mismo ancho de las configuraciones."
    > "también hay que buscar en otras partes y que se abren otros modales de distintos tamaños para que adaptemos a un formato común y ya no tengamos formatos distintos. Esto en el caso que, claro, se abra otro modal de un distinto tamaño."
  - Behavior:
    - Define canonical modal size tokens in `src/visual-language.css` anchored to the Settings modal ceiling: `--modal-max-width: min(1140px, calc(100vw - 48px))` and `--modal-max-height: min(800px, calc(100vh - 56px), 88vh)`, plus semantic width tiers `--modal-width-compact` (`min(540px, calc(100vw - 48px))`), `--modal-width-standard` (`min(760px, calc(100vw - 48px))`), `--modal-width-wide` (`min(960px, calc(100vw - 48px))`), and `--modal-width-shell` (`var(--modal-max-width)`).
    - Align `Sheet` (`workspaces.css` + `Sheet.tsx`), `Modal` (`primitives.css` + `Modal.tsx`), and all standalone modal/drawer surfaces (Routines, Campaigns, Agents, Tickets, Workspaces/SSH, Code Launch Presets, Usage Dashboard, What's New, Gallery Quick Preview, Quotas/Vault, Voice Picker, Resume, Legal Notice, Shortcut Record) to these shared tokens so no modal exceeds the Settings envelope or collapses into a tall narrow column.
  - Checks: `npx vitest run src/visual-language.test.ts src/components/ui/primitives.test.tsx` and `npm run verify:design`.

- **S2 — Settings Modal History Navigation (Back / Forward + Escape Stack)**:
  - Verbatim:
    > "Con botones de avanzar o retroceder también, es decir, tal vez podríamos reutilizar el modal en lugar de desplegar un modal dentro de un modal, utilizar el mismo modal y bueno. Y simplemente con botones de avanzar o retroceder en la zona superior tal como el de close o bueno, algo así."
  - Behavior:
    - `SettingsView` provides a `SettingsNavigationContext` managing a serializable history stack (`{ tab, subviewKey, label }`) with `pushSubview`, `goBack`, `goForward`, `exitSubview`, `canGoBack`, `canGoForward`, and optional header override metadata (breadcrumb back to parent section + subview title/subtitle).
    - Top header bar (`.application-settings__heading`) renders accessible Back (`←`) and Forward (`→`) buttons styled identically to `.settings-modal-close` (`28px` height, `--control-radius` 8px) next to the Close button, plus `Alt+ArrowLeft` / `Alt+ArrowRight` keyboard shortcuts.
    - Pressing `Escape` while inside an inline subview returns to the parent tab (keeping Settings open); pressing `Escape` at tab root (when no nested floating dialog is open) closes Settings.
    - Switching sidebar tabs pushes to history so Back/Forward seamlessly traverses both tabs and subviews.
  - Checks: `npx vitest run src/components/views/settings/SettingsModal.test.tsx`.

- **S3 — Inline Wide Subviews Inside Settings (Zero Modal-in-Modal for Plugins & Settings Flows)**:
  - Verbatim:
    > "los de configuración de cada, em plugin, rompen un poco el formato al extenderse, verticalmente, es decir, son muy angostos y son muy largos en vertical... reutilizar el modal en lugar de desplegar un modal dentro de un modal"
  - Behavior:
    - Inside Settings -> Plugins (`PluginsView`), opening an installed extension (`InstalledPluginDrawer`), connector (`PluginDetailsDrawer`), or extension installer (`InstallPluginModal`) navigates inline within the Settings modal using the full wide column (`980px`) and balanced responsive 2-column grids instead of spawning narrow `<Sheet>`/`<Modal>` popups over Settings.
    - Inside Settings -> Quotas/Account (`AddProviderModal`, `AccountSwitcherModal`), Argos/Zed (`VoicePickerModal`), and General/Account (`PrivacyPolicyCard`), sub-flows also navigate inline inside Settings when hosted in `SettingsNavigationContext`, while retaining clean standardized standalone modal rendering when used outside Settings or in standalone tests.
    - Preserves PluginsView active tab/search/filter state across Back/Forward navigation and gracefully exits an inline subview if an uninstalled plugin disappears.
  - Checks:
    - `npx vitest run src/components/views/PluginsView.test.tsx src/components/views/plugins/InstalledPluginDrawer.test.tsx src/components/views/plugins/PluginDetailsDrawer.test.tsx src/components/views/plugins/InstallPluginModal.test.tsx src/components/quota/Modals.test.tsx src/components/views/settings/argos/VoicePickerModal.test.tsx`
    - `npm run verify:gate` (including `scripts/e2e/specs/settings-tasks.e2e.mjs` inspecting inline Stitch plugin config + Back/Forward navigation at `1366x840` and `960x680`).

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (updates shared visual-language tokens and Sheet/Modal base sizing consumed across views)`, route: `inline`): Define `--modal-max-width`, `--modal-max-height`, and `--modal-width-compact/standard/wide/shell` in `src/visual-language.css` and update `Sheet.tsx`/`workspaces.css` and `Modal.tsx`/`primitives.css` (with sticky header/footer scroll body on `Sheet`).
- [x] **T2** (`S2`, Risk: `item 3 (modifies SettingsView modal shell and Escape handling)`, route: `inline`): Create `src/components/views/settings/settingsNavigation.tsx` and wire history stack, Back/Forward header buttons, breadcrumbs, `Alt+ArrowLeft/Right`, and subview-aware `Escape` into `SettingsView.tsx`, `settings.css`, and `settingsCore.ts` (EN/ES).
- [x] **T3** (`S3`, Risk: `item 3 (changes PluginsView and nested Settings modals to inline subview mode when inside Settings)`, route: `inline`): Add `presentation?: 'modal' | 'inline'` and wide 2-column responsive inline layouts to `InstalledPluginDrawer`, `PluginDetailsDrawer`, `InstallPluginModal`, `AddProviderModal`, `AccountSwitcherModal`, `VoicePickerModal`, and `PrivacyPolicyCard`, wired via `SettingsNavigationContext` in `PluginsView`, `QuotasTab`, `AccountTab`, `ArgosAudioSection`, and `PrivacyPolicyCard`.
- [x] **T4** (`S1`, Risk: `item 3 (standardizes sizing across standalone modals/drawers in Routines, Campaigns, Agents, Tickets, Workspaces, Usage, What's New, Resume, Shortcuts)`, route: `inline`): Align remaining standalone modal containers and `<Sheet>` widths to the canonical `--modal-width-*` / `--modal-max-height` tokens.
- [x] **T5** (`S1`, `S2`, `S3`, Risk: `none`, route: `inline`): Add deterministic Vitest coverage (CSS contract, Settings Back/Forward/Escape navigation, inline Plugin/Quotas/Voice/Legal views), extend `scripts/e2e/specs/settings-tasks.e2e.mjs` to assert inline plugin detail + Back/Forward navigation, run `npm run verify:gate`, and complete Tier 3 Independent Visual Verifier audit across `1366x840` and `960x680` screenshots.

## Log

- **L1 (2026-12-13)**:
  > "Hay unas cosas que me gustaría mejorar o corregir. Por ejemplo, me di cuenta que algunos modales, por ejemplo los de configuración de cada, em plugin, rompen un poco el formato al extenderse, verticalmente, es decir, son muy angostos y son muy largos en vertical. Deberíamos adaptarnos y mantener un formato modal, de máximo. El mismo ancho de las configuraciones. Diría que ese sería como lo mejor que podríamos hacer. Eh, podríamos utilizar lo mismo o algo similar a eso. Con botones de avanzar o retroceder también, es decir, tal vez podríamos reutilizar el modal en lugar de desplegar un modal dentro de un modal, utilizar el mismo modal y bueno. Y simplemente con botones de avanzar o retroceder en la zona superior tal como el de close o bueno, algo así. Diré que esos son puntos que podríamos llegar a corregir y mejorar."
- **L2 (2026-12-13)**:
  > "Eh, sí, claro, bueno, también hay que buscar en otras partes y que se abren otros modales de distintos tamaños para que adaptemos a un formato común y ya no tengamos formatos distintos. Esto en el caso que, claro, se abra otro modal de un distinto tamaño. Siguiendo ese estándar, quiero que continúes completamente."
- **L3 (2026-12-13) — Verification & Sign-Off**:
  - Production bundle: `npx vite build` exited `0` (`7332` modules transformed).
  - Scoped Vitest modal/Settings suite: `20/20` files passed (`146/146` tests passed).
  - Authoritative Tier 3 Gate: `npm run verify:gate -- --tier large --spec settings-tasks --spec ui-kit --files <52 files>` -> `VERDICT: PASS` (`test-results/quality-gate/2026-12-13T23-39-16-666Z/report.json`; `ipc`, `design`, `sanitizer`, `tsc`, `vitest`, `e2e` 2/2 passed; `test-results/e2e/2026-12-13T23-53-04-282Z/`).
  - Independent QA & Visual Verifier (Round 2): `APPROVE` across `1366x840` and `960x680` PNGs (`0` console/page errors, `TitleBar.tsx` untouched, zero blocking in-scope defects).
