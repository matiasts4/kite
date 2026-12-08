# Global Bilingual i18n (es / en) Across Kite Code

Objective: Implement a unified, zero-dependency, compile-time type-safe global bilingual i18n system (`es` / `en`) across the entire Kite Code frontend UI (module names, navigation tabs, headings, controls, descriptions, empty states, tooltips, aria-labels, inline statuses/errors), with a live **Español / English** switcher in `Settings -> General` (`GeneralTab.tsx`) persisted via `kitePrefs` (`kite.locale`). Keep technical content, skills, prompts, file paths, git diffs, terminal stdout, model IDs, IPC names, CSS classes, `data-testid` values, and `TitleBar.tsx` protected mode switcher intact.
Branch: `feat/agents-platform-v4`. Test runner: `npx tsc --noEmit`, `npx vitest run src/lib/i18n/i18n.test.ts`, targeted Vitest suites, `npx vite build`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

- **S1 — Typed Core i18n Engine, `kitePrefs` Persistence & Live `Settings -> General` Switcher (`src/lib/i18n/*`, `src/lib/kitePrefs.ts`, `src/main.tsx`, `src/components/views/settings/GeneralTab.tsx`)**:
  - Verbatim:
    > "Diría que podríamos tener doble idioma, inglés y español. ¿Te parece la solución? O sea, ¿puedes configurar lo de las configuraciones claramente? Poder cambiar entre inglés y español. ¿Es bastante que abar, abarcar eso sí? Así que tenemos que hacer. La idea sería utilizar muchos subagentes en paralelo. Muchos. Con tal de hacerlo más rápido. Claramente. No lo sé, unos diez tal vez en paralelo. Utilizando hidrógeno, o sea, Gemini 4 hidrógeno."
  - Behavior:
    - Add `'locale'` (`'es' | 'en'`) to `KITE_PREF_NAMES` in `src/lib/kitePrefs.ts`.
    - Create `src/lib/i18n/` (`core.ts`, `react.ts`, `glossary.ts`, `index.ts`, `i18n.test.ts`) with `AppLocale = 'es' | 'en'`, `detectSystemLocale()` (`/^es\b/i.test(navigator.language)` -> `'es'`, else `'en'`), reactive external store (`getAppLocale`, `setAppLocale`, `preseedLocaleOnBoot`, `resetAppLocaleForTests`, `subscribeLocale`), `<html lang>` + `kite:locale-changed` event synchronization, `defineMessages`, `interpolate`, `translate`, `pickLocale`, and provider-free hooks `useLocale` and `useMessages`.
    - Export canonical module & action terminology in `src/lib/i18n/glossary.ts` and dynamic parity guard tests in `src/lib/i18n/i18n.test.ts` validating key parity, non-empty strings, and `{placeholder}` consistency across all `src/lib/i18n/messages/*.ts` files.
    - Call `preseedLocaleOnBoot()` in `src/main.tsx` and expose a live **Idioma / Language** segmented control (`Español` / `English`, `data-testid="settings-language-es"` / `"settings-language-en"`) in `GeneralTab.tsx`.
  - Checks:
    - `npx tsc --noEmit` and `npx vitest run src/lib/i18n/i18n.test.ts`.

- **S2 — Wave 1 Global UI Localization: Settings, Agents / Control Panel, Sidebar & RightDock Chrome**:
  - Verbatim:
    > "O sea, claro, tenemos que también corregir las partes que yo comentaba, por ejemplo, hay que habían partes como que tenían los nombres de módulos, en inglés. Y el contenido era en español, esas partes también deberíamos corregirlas y unificar todo a que se ajuste según. Si quiero que esté en inglés o en español. La parte global, básicamente. Entonces, me gustaría que, continuaras, básicamente."
  - Behavior:
    - Unify module titles, tab labels, headings, descriptions, controls, empty states, tooltips, aria-labels, and inline status/error messages under `src/lib/i18n/messages/*.ts` across all Settings tabs/cards (`SettingsView`, `GeneralTab`, `CustomizationsTab`, `LayoutsPillarView`, `TerminalTab`, `BrowserTab`, `SubagentsTab`, `QuotasTab`, `TelemetryTab`, `RemoteTab`, `VoiceTab`, `ArgosTab`, etc.), all Agents & Control Panel views (`AgentsView`, `AgentControlPanel`, `AgentItemsPanel`, `AgentSuggestionsPanel`, `AgentProposalDetailView`, `AgentProactiveBriefing`, `AgentSettingsTab`, `AgentSkillsTab`, `AgentMemoryTab`, `AgentAutoPilot`, `AgentChatShell`, `AgentsEnvironmentHub`, etc.), `Sidebar` + `sidebar/*`, and `RightDock` + `dock/`/`modals/`/`app/`/`updates/`/`quota/`/`telemetry/`/`theme/`.
    - Convert module-level static label arrays (`SETTINGS_TABS`, `PROACTIVE_POSTURE_OPTIONS`, etc.) to reactive localized lookups so live locale changes update immediately without reload.
  - Checks:
    - `npx tsc --noEmit`, `npx vitest run src/lib/i18n/i18n.test.ts`, and targeted Wave 1 Vitest suites with bilingual switch assertions.

- **S3 — Wave 2 Global UI Localization: Chat, Code/Terminal, Files/Diffs, Subagents/Campaigns/Routines/Plugins/Notifications/Tickets/Prompts/Workspaces/Browser/Mods/Argos/UI & `App.tsx`**:
  - Verbatim:
    > "unificar todo a que se ajuste según. Si quiero que esté en inglés o en español. La parte global, básicamente."
  - Behavior:
    - Complete bilingual `es`/`en` dictionary coverage and `useMessages`/`translate` wiring across all remaining frontend views and shared UI components (`chat/`, `code/`, `terminal/`, `files/`, `diffs/`, `subagents/`, `campaigns/`, `routines/`, `plugins/`, `notifications/`, `tickets/`, `prompts/`, `workspaces/`, `browser/`, `marketplace/`, `panels/`, `stages/`, `mods/`, `pack/`, `Argos*`, `agent-presence/`, `ui/`, and user-facing strings in `App.tsx`) while leaving `src/components/TitleBar.tsx` untouched.
  - Checks:
    - `npx tsc --noEmit`, `npx vitest run src/lib/i18n/i18n.test.ts`, and targeted Wave 2 Vitest suites.

- **S4 — Integration & Full Frontend Quality Verification**:
  - Behavior:
    - Confirm compile safety, 100% dictionary key & placeholder parity, passing Vitest suites, clean Vite production bundle, clean IPC parity, clean design tokens (`0` blocking errors), clean reference audit, and intact `src/components/TitleBar.tsx`.
  - Checks:
    - `npx tsc --noEmit`, `npx vitest run src/lib/i18n/i18n.test.ts`, Vitest across modified test suites, `npx vite build`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `git diff --name-only src/components/TitleBar.tsx`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared kitePrefs key 'locale', document lang boot, and shared i18n hooks across frontend)`, route: `inline`): Create `odd/tasks/global-bilingual-i18n-es-en.md` + Engram mirror, add `'locale'` to `src/lib/kitePrefs.ts`, implement `src/lib/i18n/` (`core.ts`, `react.ts`, `glossary.ts`, `index.ts`, `i18n.test.ts`), wire `preseedLocaleOnBoot()` in `src/main.tsx`, and add live **Idioma / Language** segmented control in `src/components/views/settings/GeneralTab.tsx` (Verified: `npx tsc --noEmit` exit `0`, `npx vitest run src/lib/i18n/i18n.test.ts src/lib/liveChatRunsStore.test.ts` -> `6/6` passed).
- [x] **T2** (`S2`, Risk: `item 3 (global UI i18n rollout across Settings, Agents/Control Panel, Sidebar, and RightDock/Chrome)`, route: `delegated (10 parallel i18n-worker subagents, Model: flash)`): Executed Wave 1 across W1-01..W1-10 (`settingsCore`, `settingsCustomization`, `settingsRuntime`, `settingsVoiceArgos`, `agentControlPanel`, `agentConfigSkills`, `agentMemoryAutopilot`, `agentShellHub`, `sidebarNavigation`, `rightDockChrome`) with disjoint file ownership, fixed exhaustive `ShelfAction` switch (`TS2366`) in `ThreadRoster.tsx`, and verified Wave 1 checkpoint (`npx tsc --noEmit` exit `0`, `npx vitest run src/lib/i18n/i18n.test.ts src/components/sidebar/ThreadRoster.test.tsx` -> `42/42` passed).
- [x] **T3** (`S3`, Risk: `item 3 (global UI i18n rollout across Chat, Code/Terminal, Files/Diffs, Remaining Views, Mods, Argos/UI, and App.tsx)`, route: `delegated (10 parallel i18n-worker subagents, Model: flash) + parent inline App.tsx`): Executed Wave 2 across W2-01..W2-10 (`chatViewCore` 106/106, `chatComposerTools` 266/266, `codeTerminal` 82/82, `filesDiffs` 74/74, `subagentsCampaigns` 71/71, `routinesPluginsNotifications` 75/75 in owned suites, `ticketsPromptsWorkspaces` 38/38, `browserMarketplacePanels` 78/78, `modsPrimary` 102/102, `modsSecondaryAndArgosUi` 58/58) plus localized `src/App.tsx` via `src/lib/i18n/messages/appShell.ts` (`App.startup.test.tsx` + `i18n.test.ts` 11/11) and aligned the 7 legacy mixed/Spanish test suites (`RightDock`, `UnifiedAccountSync`, `NotificationsView`, `PluginsView`, `ArgosCompanionBar`, `ArgosStrip`, `ZedStrip`).
- [x] **T4** (`S4`, Risk: `item 3 (cross-app frontend localization verification)`, route: `inline + verification gates`): Split the 8 `>1000`-line dictionaries into `.en.ts` / `.es.ts` + wrapper modules, annotated 2 pre-existing raw `<select>` pickers (`DiffFocusedHeader.tsx`, `TerminalToolbar.tsx`), and verified all final gates (`tsc --noEmit` exit 0, `vitest` 8-file integration + parity batch `78/78`, `vite build` `28.70s`, `verify:ipc` `561/562` 0 broken, `verify:design` `Errors: 0` across 974 files, `audit-references.mjs --check` `[AUDIT CLEAN]` on 966 files, `TitleBar.tsx` diff empty).

---

## Log

- **L1 (2026-12-08 — Initial Request & Architecture Scope Confirmation)**:
  > "En unas partes de las configuraciones que están en inglés, eso me gustaría también llegar a corregir. A ver, no me molesta que esté en inglés, por ejemplo, los nombres de las partes, por ejemplo, \"item\", \"suggestions\", \"overview\". Sino que me molesta que estén los contenidos como tal en inglés. A ver. No, creo que me estoy equivocando un poco. No es que estén los contenidos en inglés, es que las skills y demás están en inglés, que eso está bien. Quiero decir, es como el idioma por defecto. Pero bueno, hay otras partes que sí me gustaría corregir, que no quiero que estén en inglés. Em, sería todas las partes como del control panel. Y bueno. Otras partes, de hecho. En las configuraciones, por ejemplo, tenemos bastantes partes en español, algunas en inglés. Creo que tenemos que abordar ese tema para ver cómo es que lo dejamos, realmente. Diría que podríamos tener doble idioma, inglés y español. ¿Te parece la solución? O sea, ¿puedes configurar lo de las configuraciones claramente? Poder cambiar entre inglés y español. ¿Es bastante que abar, abarcar eso sí? Así que tenemos que hacer. La idea sería utilizar muchos subagentes en paralelo. Muchos. Con tal de hacerlo más rápido. Claramente. No lo sé, unos diez tal vez en paralelo. Utilizando hidrógeno, o sea, Gemini 4 hidrógeno."
  > "O sea, claro, tenemos que también corregir las partes que yo comentaba, por ejemplo, hay que habían partes como que tenían los nombres de módulos, en inglés. Y el contenido era en español, esas partes también deberíamos corregirlas y unificar todo a que se ajuste según. Si quiero que esté en inglés o en español. La parte global, básicamente. Entonces, me gustaría que, continuaras, básicamente."
  - Audited codebase (`src/lib/kitePrefs.ts`, `SettingsView.tsx`, `GeneralTab.tsx`, `AgentControlPanel.tsx`, `AgentSettingsTab.tsx`, `src/main.tsx`): confirmed zero existing frontend i18n framework, mixed Spanish/English UI copy (387 TSX files across `src/components/`), and `KITE_DISPATCH` unset in current session (will use 2 waves of 10 parallel `i18n-worker` subagents with `Model: "flash"` and `Workspace: "inherit"`).
- **L2 (2026-12-08 — Wave 0, Wave 1 x10, Wave 2 x10, Integration Alignment & Full Verification PASS):**
  - Built zero-dependency compile-time-safe i18n engine in `src/lib/i18n/` (`core.ts`, `react.ts`, `glossary.ts`, `index.ts`, `i18n.test.ts`), added `'locale'` pref in `src/lib/kitePrefs.ts`, wired `preseedLocaleOnBoot()` in `src/main.tsx`, test cleanup `resetAppLocaleForTests()` in `src/test/setup.ts`, live **Idioma / Language** switcher in `src/components/views/settings/GeneralTab.tsx`, and 21 namespace dictionaries under `src/lib/i18n/messages/` (`settingsCore`, `settingsCustomization`, `settingsRuntime`, `settingsVoiceArgos`, `agentControlPanel`, `agentConfigSkills`, `agentMemoryAutopilot`, `agentShellHub`, `sidebarNavigation`, `rightDockChrome`, `chatViewCore`, `chatComposerTools`, `codeTerminal`, `filesDiffs`, `subagentsCampaigns`, `routinesPluginsNotifications`, `ticketsPromptsWorkspaces`, `browserMarketplacePanels`, `modsPrimary`, `modsSecondaryAndArgosUi`, `appShell`).
  - Split the 8 `>1000`-line dictionaries into `.en.ts` / `.es.ts` + thin wrapper modules (`max-new-file-lines <= 766`) and added `kite-design-ok` annotations on 2 pre-existing raw `<select>` pickers (`DiffFocusedHeader.tsx:164`, `TerminalToolbar.tsx:82`).
  - Aligned 3 Wave 2 test TS issues (`ChatComposer.test.tsx`, `SingleThreadPane.test.tsx`, `VoiceCallBar.test.tsx`) and 7 legacy-Spanish / mixed test suites (`RightDock.test.tsx`, `UnifiedAccountSync.test.tsx`, `NotificationsView.test.tsx`, `PluginsView.test.tsx`, `ArgosCompanionBar.test.tsx`, `ArgosStrip.test.tsx`, `ZedStrip.test.tsx`).
  - **Observed Final Verification Results:**
    - `npx tsc --noEmit`: **PASS** (exit `0`).
    - `npx vitest run src/lib/i18n/i18n.test.ts src/components/views/diffs/DiffsView.test.tsx src/components/views/TerminalView.test.tsx src/components/views/settings/SettingsModal.test.tsx src/components/views/agents/AgentControlPanel.test.tsx src/components/views/tickets/TicketDetailView.test.tsx src/components/views/tickets/TicketsViewModules.test.tsx src/App.startup.test.tsx`: **PASS** (`8 passed (8)`, `78 passed (78)` in `28.34s`).
    - All 20 Wave 1 & Wave 2 worker test batches + aligned integration batch passed (`W1-01`..`W1-10` and `W2-01`..`W2-10` + `task-1602` `55/55` across `RightDock`, `UnifiedAccountSync`, `NotificationsView`, `PluginsView`, `i18n.test.ts`).
    - `npx vite build`: **PASS** (`built in 28.70s`).
    - `npm run verify:ipc`: **PASS** (`561` registered / `562` Rust commands, `0` broken IPC contracts).
    - `npm run verify:design`: **PASS** (`974` files scanned, `Errors: 0`).
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`[AUDIT CLEAN]`, `966` files scanned).
    - `git diff --name-only src/components/TitleBar.tsx`: empty (`TitleBar.tsx` untouched).
  - **Risk:** `Risk: item 3 (shared kite.locale preference in kitePrefs, document lang boot, commonGlossary & 21 i18n message namespaces, shared helper optional locale parameters, and cross-app frontend UI string rendering across all views)`
