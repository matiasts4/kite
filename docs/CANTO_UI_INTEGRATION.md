# Canto UI Integration in Kite Desktop

Reference guide documenting how **Kite Desktop** (`React 18.3.1`, `Vite 5.4.21`, `Tailwind CSS 3.4.19`, `motion ^12.4.7`, Tauri 2 / Win32 Rust backend) consumes local `@canto-ui/*` packages cleanly alongside Kite's existing visual system.

---

## 1. Linking, Bundler Deduplication & Theme Bridge

| File | Responsibility |
| :--- | :--- |
| `package.json` | Removes the legacy toast package and links `@canto-ui/{tokens,shapes,motion,icons,primitives,ui}` from `file:../canto-ui/packages/*`. |
| `vite.config.ts` | Adds `resolve.dedupe: ['react', 'react-dom', 'motion']`, extends `server.fs.allow` with `../canto-ui`, splits `@canto-ui/*` into the `vendor-canto` manual chunk (`620.11 kB` minified in production build), and configures `test.server.deps.inline: [/@canto-ui/, /@base-ui/]` for Vitest. |
| `tsconfig.json` | Enables `"preserveSymlinks": true` so TypeScript resolves React 18 types from Kite's own `node_modules` rather than traversing symlinks into Canto UI's React 19 dev environment. |
| `src/styles/canto-bridge.css` | Imports `@canto-ui/{tokens,shapes,motion,ui}` CSS with `@tailwind components;` (required for Tailwind v3 PostCSS to flatten `@canto-ui/ui`'s `@layer components` before `index.css`), and maps Kite's live dark/light CSS variables onto `--p-*` and `--canto-*` strictly inside `[data-canto-root]` and `.canto-kite-scope` so legacy Kite selectors never drift. |
| `src/main.tsx` | Mounts `KiteCantoRoot` (`<CantoProvider runtime="desktop" shape="soft" border="hairline">` + `<IconPackProvider>`) reacting to `document.documentElement.dataset.theme` (`dark`/`light`) and `dataset.iconPack` (`bulk`/`solid` with legacy alias normalization). |

> **Portal Scoping Rule:** Any overlay rendered via `createPortal(..., document.body)` (such as popovers or floating cards using Canto primitives or tokens) must include `canto-kite-scope` on the portaled root element so `--p-*` tokens and light/dark variables resolve cleanly outside `#root`.

---

## 2. Subsystems Replaced or Upgraded

1. **Toast Notifications (`src/lib/toast.ts`, `src/lib/toast.css`, `video/scripts/capture-desktop.mjs`)**
   - Migrated Kite's imperative `toast` facade (`success`, `error`, `warning`, `info`, `action`, `promise`, `copy`, `agentApproval`, `agentSettled`, `dismiss`, `clear`, `registerToastNavigator`) and `<Toaster>` onto Canto UI `IslandToastProvider` + `IslandToaster`.
   - Configured with `runtime="desktop"`, `gooey={false}`, `position="bottom-right"`, and dynamic `offset` — eliminating heavy SVG `<filter>` rasterization and fixing the straight-corner rectangular backdrop artifact behind rounded toasts.
   - Updated video/capture selectors to `[data-slot="island-toast"], [data-slot="island-toaster"]`.

2. **Iconography (`src/components/ui/Icon.tsx`, `sidebarIcons.tsx`, `dockIcons.tsx`, `codeIcons.tsx`, `agentIcons.tsx`)**
   - Routed semantic icon names (`CANTO_ICON_BY_NAME`) and mapped Lucide glyphs (`CANTO_ICON_BY_LUCIDE`) through `@canto-ui/icons`, defaulting to **`solid` (`Sculpted Solid`)** SVG `<mask>` cutouts (with explicit `packId="bulk"` / `dataset.iconPack="bulk"` opt-in for `Bulk Glass`) and automatic static zero-Motion `<svg>`/`<path>` fast-path rendering (`data-animated="false"` when idle).
   - Kept micro-chrome utilities (`X` close, `Plus`, plain `Check`, chevrons, `RefreshCw`, sliders, `Menu`) plus unmapped glyphs (`Bug`, `Folder`, `Blocks`, `Square`, etc.) on crisp unboxed Lucide strokes so window buttons, tabs, and toolbars render cleanly without enclosing containers or accent fills, while preserving `lucide-*` selector classes and `ICON_REGISTRY` / `ICON_SIZES`.

3. **Resource Monitor (`src/components/telemetry/*`, `src/lib/systemMetrics.ts`, `src-tauri/src/system_metrics*.rs`)**
   - **Performance & Correctness Fixes**: Added `inFlightRef` guard in `SystemResourceBadge.tsx` against overlapping slow IPC calls, tracked and cleared `visibilityTimerRef`, clamped closed-popover background polling to `>= 10s`, normalized badge height to `var(--vl-control-sm, 26px)`, memoized workspace `localStorage` parsing in `MemoryProcessTab.tsx`, paused hidden-tab FPS `requestAnimationFrame` loops in `SystemResourcePopover.tsx`, fixed duplicate label keys in `systemMetrics.ts`, fixed Win32 `mcps_bytes` double-counting inside `terminals_bytes`, separated `privateBytes` vs `workingSetBytes`, standardized English telemetry labels in `win_metrics.rs`/`win_process.rs`, and switched production `get_system_metrics` IPC execution to `tauri::async_runtime::spawn_blocking`.
   - **Visual Upgrade**: Adopted `@canto-ui/icons` `CpuChipIcon` plus Canto sparkline gradient/terminal-dot and crisp tabular `CircularGauge` presentation inside `TelemetryGauges.tsx` & `telemetry-popover.css`.

4. **Subscription Quotas (`src/lib/panels/quotasPanelData.ts`, `QuotasTelemetryPanel.tsx`, `src/components/quota/*`, `QuotaHandoffBanner.tsx`)**
   - Routed RightDock quota panel fetches through `subscriptionQuotaManager` so empty `enabledProviders` (`[]`) performs zero IPC polling, fresh caches (`< 30s`) are reused, and usable cached quota windows survive transient errors.
   - Removed a dead `window` `pointerdown` listener in `SubscriptionQuotaBadge.tsx` and standardized height to `26px`.
   - Upgraded `SubscriptionQuotaPopover`, `QuotaPopoverHeader`, and `QuotaPopoverContent` to Canto `QuotaMonitor` telemetry (`CircularGauge` dial, burn pace badge, 12-tick window tracks, live `% left` / `% used` toggle, `.canto-kite-scope` portal wrapper) and upgraded `QuotaHandoffBanner.tsx` with `ZapIcon` and `--vl-radius-xs`.

5. **App & Agent Updates (`src/hooks/useAppUpdater.ts`, `src/components/sidebar/UpdatePill.tsx`, `src/components/updates/AgentUpdates*.tsx`)**
   - Fixed `useAppUpdater.ts` by binding `visibilitychange` to `document` with ref-counted cleanup for window/document/Tauri listeners, blocking background 2-minute polls from overwriting active `downloading` state, and carrying `version`/`notes` into `ready`.
   - Upgraded `UpdatePill.tsx` to wrap Canto `UpdateCircularButton` + `UpdateDetailCard` (`3`-stage `Fetch -> Verify -> Stage` pipeline, parsed highlights, localized CTAs) and refreshed `AgentUpdatesBadge`/`AgentUpdatesPopover` with `@canto-ui/icons` (`26px` control height, `.canto-kite-scope` portal styling).

6. **Threads Sidebar (`src/components/sidebar/ThreadRoster.tsx`, `sidebar-pro.css`, `SidebarFooter.tsx`)**
   - Adopted Canto `WorkspaceSidebar` hierarchy: emerald live running count pill (`thread-sidebar-live-count`), `28px` recessed search input with `⌘F` hint and clean clear button, responsive `@container` wrap at `<= 224px`, animated workspace chevron & pill counts, left luminous `2.5px` active bar, two-tier thread row metadata, and refined `SidebarFooter` alignment.

7. **All-Surface Pixel Pack / La Manada (`src/lib/pack/packPixelPack.ts`, `PackCharacterAvatar.tsx`, `ThemeHeroFigure.tsx`, `argosHeroFigures.tsx`, `ArgosEmblemOrb.tsx`, `SubagentRoleIcon.tsx`, `CustomizationsTab.tsx`, `Swarm*`)**
   - Removed idle `will-change: transform` GPU layer promotions in `pack-characters.css`, parameterized pedestal stops via CSS custom properties with full `html[data-theme='light']` styling, memoized Pack sprites, and wired global `usePackPixelPreset()` reactivity across `PackCharacterAvatar`, `PackPoseFigure`, `SwarmMentionsConstellation`, `ArgosEmblemOrb`, and `SubagentRoleIcon` (plus live `Pack Wolves (24px)` vs `Arcade Critters (18px)` switchers in both `SwarmPackTerritoryMap.tsx` and Settings `CustomizationsTab.tsx`).
   - Replaced all 7 matte PNG Pack silhouettes (`/assets/argos/*.png`) in `argosHeroFigures.tsx` (ChatHome, ChatView, AgentsView, and Settings Customizations Gallery) and `ArgosEmblemOrb.tsx` (Voice orb and Settings thumbnail) with Canto Pixel Pack sprites paired with clean centered optical/acoustic overlays.
   - Upgraded `SubagentRoleIcon.tsx` across Sidebar `ActiveChildRows`, Chat `SubagentActivityCard`, RightDock `SubagentRunCard` / `SubagentRunSwitcher` / `SubagentInspectorHeader`, `SwarmActivityCard`, and `kite-mobile` (`a104d51`) to render Pixel Pack sprites while deduplicating adjacent avatars/icons on swarm chips and inspector headers.

---

## 3. Protected Zones Preserved

- `src/components/TitleBar.tsx` (`mode-toggle--stadium mode-toggle--dual`, `32px` track, `26px` item, `9999px` pill geometry, sliding `layoutId="titlebar-mode-toggle-indicator"`) was **not modified** (`git diff -- src/components/TitleBar.tsx` is empty; `TitleBar.test.tsx` `9/9` passed).

---

## 4. Verification Commands & Observed Results (2026-12-09)

```powershell
Set-Location c:\Users\PC\Desktop\Proyectos\kite

npx tsc --noEmit                          # PASS (exit 0)
npm run verify:ipc                        # PASS (exit 0; 6 pre-existing legacy baseline items only)
npm run verify:design                     # PASS (175 file(s), Errors: 0)
npm run build:vite                        # PASS (7216 modules transformed; vendor-canto 618.91 kB)
node .kite/sanitizer/audit-references.mjs --check # PASS (0 reference leaks detected)

cargo check --manifest-path src-tauri/Cargo.toml --bins
# PASS (exit 0, verified on Rust telemetry updates)

cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code system_metrics::
# PASS (14 passed; 0 failed; 0 ignored)
```

Touched frontend Vitest gates:
- Wave 1–3 Canto UI adoption gate: `19/19` test files, `188/188` assertions PASSED (`toast.test.ts`, `useNotifications.test.ts`, `presentation.test.ts`, `Icon.test.tsx`, `SystemResourceBadge.test.tsx`, `ContextTab.test.tsx`, `SubscriptionQuota.test.tsx`, `QuotasTelemetryPanel.test.tsx`, `quotasPanelData.test.ts`, `UpdatePill.test.tsx`, `AgentUpdates.test.tsx`, `ThreadRoster.test.tsx`, `SidebarFooter.test.tsx`, `Sidebar.test.tsx`, `TitleBar.test.tsx`, `packPixelPack.test.ts`, `PackCharacterAvatar.test.tsx`, `SwarmPackTerritoryMap.test.tsx`, `visual-language.test.ts`).
- Full Pixel Pack rollout gate: `12/12` test files, `175/175` assertions PASSED (`ThemeVisuals.test.tsx`, `CustomizationsTab.test.tsx`, `PackCharacterAvatar.test.tsx`, `AgentStatusIndicator.test.tsx`, `SubagentActivityCard.test.tsx`, `ChatItemRow.test.tsx`, `SubagentInspectorView.test.tsx`, `SwarmBoardInspector.test.tsx`, `SwarmPackTerritoryMap.test.tsx`, `ThreadRoster.test.tsx`, `ArgosOrb.test.tsx`, `ZedOrb.test.tsx`).
- `kite-mobile` Pixel Pack parity (`feat/desktop-visual-parity` @ `a104d51`): `npm run typecheck` PASS and `31/31` Vitest files (`284/284` tests) PASS.
- `App.startup.test.tsx`: `6/6` tests passed with 1 pre-existing unhandled rejection at `App.tsx:190` due to an unmocked `windowApi` in that test file.
- Full Desktop CDP visual E2E (`npm run verify:desktop:e2e`) was not run during this headless code integration pass.
