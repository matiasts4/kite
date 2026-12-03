# Unified Icon System (`lucide-react`) & UI Copy Normalization

Objective: Standardize all iconography across Kite Code on `lucide-react` via a shared `<Icon>` UI primitive (`xs`/`sm`/`md`/`lg` optical scale and `1.75`/`2` stroke rhythm), eliminate duplicate inline SVGs and raw Unicode symbols, and normalize all mixed UI strings to clean professional English.
Branch: `feat/agents-platform-v4`. Test runner: `npx vitest run src/components/ui/Icon.test.tsx src/components/sidebar/UpdatePill.test.tsx src/components/quota/ src/components/modals/CommandPaletteModal.test.tsx src/components/TitleBar.test.tsx`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"`).

## Specs

- **S1 — Shared `<Icon>` UI Primitive & `lucide-react` Dependency**:
  - Verbatim:
    > "La idea sería llegar a plantear cierta propuesta para modificar. Eh, implementar íconos profesionales. Eh, no lo sé, todo ese tipo de cosas, mejorar utilización de espacios y demás."
    > "Okey, me parece correcto. ¿Continuamos con eso por ahora? Quiero ver cómo queda. Haz todo lo de. Luego implementa utilizando subagentes."
  - Behavior:
    1. Install `lucide-react` in `package.json` and expose a shared `<Icon>` wrapper in `src/components/ui/Icon.tsx` (re-exported from `src/components/ui/index.ts`) with `ICON_SIZES = { xs: 12, sm: 14, md: 16, lg: 20 }`, default resting strokeWidth `1.75`, active strokeWidth `2`, `focusable="false"`, and `aria-hidden` when no accessible `label` is provided.
  - Checks: `npx tsc --noEmit`, `npx vitest run src/components/ui/Icon.test.tsx`.

- **S2 — Migrate Icon Barrels & Remove Inline SVGs / Unicode Marks**:
  - Verbatim:
    > "implementar íconos profesionales."
  - Behavior:
    1. Rewrite `src/components/sidebar/sidebarIcons.tsx`, `src/components/views/agents/agentIcons.tsx`, `src/components/code/codeIcons.tsx`, and `src/components/dockIcons.tsx` on top of `lucide-react` while preserving all existing exported component names and prop signatures.
    2. Add distinct semantic icons to `agentIcons.tsx` and `codeIcons.tsx` so navigation items, tabs, and workbench triggers never fall back to duplicated icons or raw Unicode symbols (`✓`, `✕`, `✦`).
    3. Replace ad-hoc inline SVGs in `TitleBar.tsx` (leading panel toggle, notification bell, right dock toggle, window caption controls — keeping the protected stadium mode switcher completely untouched), `UpdatePill.tsx`, and `CommandPaletteModal.tsx` with `lucide-react` icons.
  - Checks: `npx vitest run src/components/TitleBar.test.tsx src/components/sidebar/UpdatePill.test.tsx src/components/modals/CommandPaletteModal.test.tsx`.

- **S3 — Consistent Professional English UI Copy**:
  - Verbatim:
    > "el principal foco es que nuestra aplicación no está pareciendo lo suficientemente profesional"
  - Behavior:
    1. Normalize mixed Spanish/English UI labels, titles, aria-labels, placeholders, and categories in `TitleBar.tsx`, `UpdatePill.tsx`, `SubscriptionQuotaBadge.tsx`, `SubscriptionQuotaPopover.tsx`, `QuotaPopoverHeader.tsx`, `QuotaPopoverContent.tsx`, `AccountSwitcherModal.tsx`, `QuotaAccountSwitcher.tsx`, `ProviderConnectionPanel.tsx`, `SystemResourceBadge.tsx`, and `CommandPaletteModal.tsx` (plus corresponding unit test assertions) into consistent English while keeping E2E/DOM hooks intact (`.subscription-quota-badge`, `.subscription-quota-popover[role="dialog"]`, `[data-testid="system-resource-badge"]`, `[data-testid="system-resource-ram-value"]`).
  - Checks: `npx vitest run src/components/sidebar/UpdatePill.test.tsx src/components/quota/ src/components/modals/CommandPaletteModal.test.tsx`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 5 (new dependency lucide-react in package.json)`, route: `inline`): Install `lucide-react`, create `src/components/ui/Icon.tsx`, export from `src/components/ui/index.ts`, and verify `src/components/ui/Icon.test.tsx`.
- [x] **T2** (`S2, S3`, Risk: `none`, route: `delegated (subagent W1)`): Migrate `sidebarIcons.tsx`, `agentIcons.tsx`, `codeIcons.tsx`, `dockIcons.tsx`, `TitleBar.tsx`, `UpdatePill.tsx`, quota/telemetry badges, `CommandPaletteModal.tsx`, and matching unit tests to `lucide-react` and clean English copy.
- [x] **T3** (`S1, S2, S3`, Risk: `item 5 (new dependency lucide-react in package.json)`, route: `inline`): Run full static checks (`tsc`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`), targeted Vitest suite, Tier 3 Desktop CDP E2E (`verify:gate -- --tier large` + `topbar-popovers`), and Independent Visual Verifier audit.

## Log

- **L1 (2026-11-28)**:
  > "La idea sería llegar a plantear cierta propuesta para modificar. Eh, implementar íconos profesionales. Eh, no lo sé, todo ese tipo de cosas, mejorar utilización de espacios y demás."
  > "Okey, me parece correcto. ¿Continuamos con eso por ahora? Quiero ver cómo queda. Haz todo lo de. Luego implementa utilizando subagentes."
- **L2 (2026-11-28)**:
  - Fixed Round 1 `visual-verifier` findings: removed UTF-8 mojibake (`â€”` -> `—`) in `TitleBar.tsx` `MODE_DESCRIPTIONS` (keeping `.mode-toggle--stadium` untouched), fixed `QuotaPopoverHeader.tsx` empty `qt-provider-tabs` pill when zero providers are connected (now displays crisp `"Quotas"` title), and normalized all remaining Spanish copy across `SystemResourcePopover.tsx`, `tabs/{OverviewTab,CpuTab,DiskTab,MemoryProcessTab,ContextTab,HeadroomTab}.tsx`, `src/lib/{systemMetrics,contextMonitor,headroomMonitor}.ts` (including `normalizeTelemetryLabel` mapping for Rust host labels), plus matching test files.
  - Verified: targeted Vitest `52 passed (52)` files / `316 passed (316)` tests; `verify:gate -- --tier large` (`2026-11-28T17-05-44-309Z`, scoped `--files`) `VERDICT: PASS` (`ipc`, `design` [non-blocking warn on pre-existing `HeadroomTab.tsx:220`], `sanitizer`, `quality-tests`, `tsc`, `vitest`, `e2e` `5/5`); Round 2 read-only `visual-verifier` inspected all `30/30` screenshots (`1366x840` & `960x680`) + `process-logs.txt` -> `VERDICT: APPROVE`. Unscoped working-tree `vitest` previously failed solely on pre-existing untouched `src/components/views/chat/ChatItemRow.test.tsx:784`.
  - Risk: `item 5 (new dependency lucide-react in package.json)`.
