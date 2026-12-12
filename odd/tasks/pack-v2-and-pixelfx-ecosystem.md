# Pack V2 (40x40 3/4) & Baked PixelFX Ecosystem Integration

Objective: Promote the structurally redesigned 40x40 3/4-view animated Pack V2 characters (50.5 KB across 36 strips) and depth-layered 12-fps baked PixelFX (139.1 KB across 9 back+front strips) into Kite's live Argos / Voice Mode, La Manada / Swarm, Theme Hero Figures, and Settings surfaces while keeping Kite's legacy brand logo untouched and preserving zero-rAF GPU-composited performance.
Branch: feat/agents-platform-v4. Test runner: `npx vitest run src/lib/pixelfx src/components/pixelfx src/components/ui/PackCharacterAvatar.test.tsx src/components/ArgosOrb.test.tsx src/components/ZedOrb.test.tsx src/components/views/subagents/SwarmPackTerritoryMap.test.tsx src/components/views/settings/argos/VoicePickerModal.test.tsx src/components/views/settings/ZedTab.test.tsx src/motion/animate/lab.test.tsx`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:desktop:e2e -- --spec orchestration --spec voice-mode --spec ui-kit`.
Agent Impact: none — pure frontend visual presentation upgrade with zero MCP, prompt compilation, autonomy/policy, routine, ESTOP, or core skill changes.
Does not change protected zones (`TitleBar.tsx` mode switcher or legacy `public/assets/kite-symbol.*` brand assets).

## Specs

- **S1 — Keep legacy Kite brand logo untouched and remove rejected logo candidates**:
  - Verbatim:
    > "Ok, con respecto a la generación de iconos, bueno. ¿Rechazo el que generaste? Quiero decir, ¿mantenemos el que tenemos por defecto? Es decir, el legacy."
  - Behavior: Keep `public/assets/kite-symbol.png`, `public/assets/kite-symbol.svg`, `src-tauri/icons/*`, and `src/components/TitleBar.tsx` 100% untouched. Remove rejected brand logo prototype files (`src/lib/brand/kiteLogoDirections.tsx`, `src/lib/brand/kiteLogoDirections.test.tsx`, `src/motion/animate/pages/brand-pixelfx/BrandIdentitySection.tsx`, `.kite/scratch/logo-flagship/`) and refocus AnimateLab Page 12 purely on `Pack V2 & PixelFX`.
  - Checks: `npx vitest run src/motion/animate/lab.test.tsx`, `npx tsc --noEmit`, `git status` confirms zero edits to `kite-symbol.*` / `TitleBar.tsx`.

- **S2 — Shared PixelFX performance budget preference (`Balanced 12fps` / `Eco 6fps` / `Off`)**:
  - Verbatim:
    > "En cuanto a las mejoras, utilizando Pixel FX. Me gustaron mucho, me quise, quise implementarlas como tal. En nuestro ecosistema."
    > "Aunque considerando un poco cierta cosa que es el consumo. No quiero que se dispare tanto tanto, sino que bueno, quiero llegar a un buen resultado realmente. A un equilibrio."
  - Behavior: Provide a persisted `localStorage` preference `kite:pixelfx-budget` (`'balanced' | 'eco' | 'off'`, default `'balanced'`) via `usePixelFxBudget()` (`useSyncExternalStore` + cross-tab storage event), plus a Settings -> Customizations control (`Efectos PixelFX` / `PixelFX effects`) directly below `Estilo pixel de La Manada` with EN/ES i18n copy. All animations remain pure CSS GPU-composited (`transform: translate3d` + `steps()`), with 0 JS `rAF` loops, 0 Canvas loops, 0 WebGL contexts, and automatic pause on `html[data-window-state='minimized']`, `html[data-motion='reduce']`, and `prefers-reduced-motion: reduce`.
  - Checks: `src/lib/pixelfx/pixelFxPrefs.test.ts`, `CustomizationsTab` render & toggle coverage.

- **S3 — Argos Assistant (`ArgosEmblemOrb`) powered by Pack V2 Alpha + depth-layered PixelFX**:
  - Behavior: On the default `pack` preset, `ArgosEmblemOrb` renders the `40x40` 3/4-view `coordinator` (Alpha) Pack V2 sprite sandwiched between depth-layered baked PixelFX (`argos-listening`, `argos-thinking`, `argos-speaking`, `pack-idle`, `pack-alert`, `pack-glitch`) governed by `usePixelFxBudget()`. In `thumbnail` mode (Settings figure picker), render crisp zero-animation frame-0. Preserve `.argos-emblem`, `--orb-*` reactivity, `data-emblem-state`, `data-pack-render="pixel"`, `data-pack-preset`, and alternate pixel presets (`prowl`, `kittens`, `owls`, `bots`).
  - Checks: `src/components/ArgosOrb.test.tsx`, `src/components/ZedOrb.test.tsx`, `src/components/views/settings/argos/VoicePickerModal.test.tsx`, `src/components/views/settings/ZedTab.test.tsx`, Desktop CDP E2E `voice-mode`.

- **S4 — La Manada (`PackPoseFigure`, `PackCharacterAvatar`, `ArgosHeroSvg`) upgraded to Pack V2 + PixelFX across all Swarm & Hero surfaces**:
  - Behavior: On the default `pack` preset:
    - `PackPoseFigure` (Swarm Territory Map, Swarm Overview, Theme Hero Figures) renders the animated `40x40` 3/4 Pack V2 character strip (`coordinator`/`alpha`, `tracker`, `hunter`, `sentinel`, `arctic`/`scout`, `watcher`) across all 6 states (`working`, `waiting`, `needs_you`, `done`, `issue`, `retired`) paired with depth-layered baked PixelFX (`pack-working`, `pack-idle`, `pack-alert`, `pack-complete`, `pack-glitch`) governed by `usePixelFxBudget()` and `animated`.
    - `PackCharacterAvatar` (Swarm Roster, Board Feed, Activity Graph, Chat Activity Card, MiniTree Mod, Subagent Inspector, Role Icons) renders static crisp frame-0 of the browser-cached `40x40` 3/4 Pack V2 sprite strip in O(1) DOM with zero extra requests.
    - `ArgosHeroSvg` avoids double-stacking redundant SVG optical rings when `PackPoseFigure` already renders active PixelFX (`pack` preset + `budget !== 'off'`).
    - Alternate presets (`prowl`, `kittens`, `owls`, `bots`) and `SwarmMentionsConstellation` SVG GIF export remain 100% backwards-compatible.
    - All existing `data-testid` and `data-pack-*` attributes (`pack-character-avatar`, `pack-pose-figure`, `pack-archetype-pill`, `data-pack-archetype`, `data-pack-pixel-archetype`, `data-pack-state`, `data-pack-pixel-state`, `data-pack-render="pixel"`, `data-pack-preset`) remain intact.
  - Checks: `src/components/ui/PackCharacterAvatar.test.tsx`, `src/components/pixelfx/PixelFxSprite.test.tsx`, `src/components/views/subagents/SwarmPackTerritoryMap.test.tsx`, Desktop CDP E2E `orchestration` + `ui-kit`.

- **S5 — Tier 3 Quality Gate & Independent Visual Verification**:
  - Behavior: Zero TypeScript errors, zero new broken IPC contracts, zero blocking `verify:design` violations (0 errors / 0 warnings on touched files), `[AUDIT CLEAN]` on cleanroom sanitizer, passing Vite production build, passing Desktop CDP E2E (`orchestration`, `voice-mode`, `ui-kit`), and `APPROVE` verdict from an independent read-only Visual & QA Verifier inspecting `1366x840`, `960x680`, and feature PNG captures.
  - Checks: Explicit per-stage Tier 3 checks + Desktop CDP E2E + Independent Verifier subagent audit.

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `inline`): Remove rejected brand logo prototype files (`kiteLogoDirections.tsx`, `kiteLogoDirections.test.tsx`, `BrandIdentitySection.tsx`, `.kite/scratch/logo-flagship/`), keep legacy `kite-symbol.*` untouched, and update AnimateLab Page 12 to `12 · Pack V2 & PixelFX`.
- [x] **T2** (`S2`, Risk: `none`, route: `inline`): Create `src/lib/pixelfx/pixelFxPrefs.ts` (`PixelFxBudget`, `usePixelFxBudget`, `localStorage` persistence + cross-tab sync) with unit tests in `src/lib/pixelfx/pixelFxPrefs.test.ts`.
- [x] **T3** (`S3`, Risk: `item 3 (shared Argos emblem primitive)`, route: `inline`): Upgrade `src/components/ArgosEmblemOrb.tsx` and `src/components/argosFloat.css` to render Pack V2 Alpha (`40x40` 3/4) + depth-layered PixelFX with thumbnail static mode and alternate preset support.
- [x] **T4** (`S4`, Risk: `item 3 (shared Pack UI primitives across 15+ views)`, route: `inline`): Upgraded `src/components/ui/PackCharacterAvatar.tsx`, `src/components/ui/pack-characters.css`, `src/components/ui/SubagentRoleIcon.tsx`, `src/components/ui/agent-indicators.css`, and `src/components/theme/argosHeroFigures.tsx` to render Pack V2 + depth-layered PixelFX across `PackPoseFigure` and frame-0 Pack V2 in `PackCharacterAvatar` + `SubagentRoleIcon`, preserving alternate presets and Constellation GIF export.
- [x] **T5** (`S2`, Risk: `none`, route: `inline`): Added `Efectos PixelFX` (`Balanceado 12fps` / `Eco 6fps` / `Desactivado`) selector to `src/components/views/settings/CustomizationsTab.tsx` with EN/ES i18n keys in `settingsCustomization.{en,es}.ts`.
- [x] **T6** (`S1..S5`, Risk: `item 3 (Tier 3 quality gate & independent visual audit)`, route: `inline` + `delegated verifier`): Verified `vitest` (`15/15` suites, `140/140` tests PASS), `npx tsc --noEmit` PASS, `npm run verify:ipc` PASS (0 new broken contracts), `verify:design --strict` PASS (0 errors / 0 warnings across all 15 touched files), `audit-references.mjs --check` PASS (`[AUDIT CLEAN]`, 640 files), `npm run build:vite` PASS, Desktop CDP E2E `5/5` PASS (`ARGOS-COMPANION-01`, `ORCH-E2E-01`, `VOICE-VISUAL-MATRIX-01`, `SETTINGS-TASKS-01`, `UI-KIT-01`, `consoleErrors=0, pageErrors=0`), and Independent Tier 3 Visual & QA Verifier (`sentinel`, `thread:ee002ce6-5d9e-4a28-a55c-5bbdf68706aa`) verdict **`APPROVE`** across all 16 PNGs (`1366x840` & `960x680`, Dark + Light).

## Log

- **L1 (2026-12-11)**:
  > "Ok, con respecto a la generación de iconos, bueno. ¿Rechazo el que generaste? Quiero decir, ¿mantenemos el que tenemos por defecto? Es decir, el legacy. En cuanto a las mejoras, utilizando Pixel FX. Me gustaron mucho, me quise, quise implementarlas como tal. En nuestro ecosistema."
  > "si hazlo"
  - Approved Tier 3 Proposer Slice Contract: keep legacy Kite logo untouched, clean up rejected brand icon prototypes, promote Pack V2 (`40x40` 3/4) + baked depth-layered PixelFX across Argos, La Manada (Swarm + Theme Hero Figures + Subagent role icons), and add Settings PixelFX budget control.
  - Also fixed locale drift in `scripts/e2e/specs/voice-visual-matrix.e2e.mjs` (EN/ES selectors) so `VOICE-VISUAL-MATRIX-01` runs green on the English default locale.
  - Closed T1..T6 `[x]` after Tier 3 Independent Visual Verifier (`sentinel`, `thread:ee002ce6-5d9e-4a28-a55c-5bbdf68706aa`) returned **`APPROVE`** across all 16 screenshots and 3 process logs (`consoleErrors=0, pageErrors=0`).
