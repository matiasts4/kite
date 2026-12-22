# Embedded Browser Real Design Mode, Named Profiles & Center-Workbench Hosting

- **Slug**: `browser-design-mode-profiles-and-workbench`
- **Status**: `ready`
- **Module**: Embedded Browser & CDP (`BrowserDomAnnotator.tsx`, `browserDomAnnotatorStore.ts`, `BrowserView.tsx`, `browserSurfaceRegistry.ts`, `browserSurfaceIpc.ts`, `src-tauri/crates/kite-browser-core/`, `src-tauri/src/browser.rs`, `src-tauri/src/browser_cdp/`, `src-tauri/crates/kite-ctx/src/dom_grab.rs`, `src-tauri/src/dispatch/mcp/`)
- **Scope Tier**: Tier 3 (Browser Design Mode, Multi-Profile WebView2, Workbench Surface Hosting, New MCP Actions & Monolith Split)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `yes — extends the kite_browser MCP tool enum in src-tauri/src/dispatch/mcp/schemas/tools.rs (lines 242–272, currently 20 actions) with annotations, intercept, pdf, and cookie actions, and adds profile_id support to open. Requires updating handlers in src-tauri/src/dispatch/mcp/handlers/browser.rs, role/skill guidance mentioning kite_browser (src-tauri/src/dispatch/role.rs), bumping AGENT_CONTRACT_VERSION (currently 17 in src-tauri/src/agent_reconcile.rs:43) if bundled skills/templates change, and passing npm run verify:agent-contracts.`
- **Risk**: `item 2 (secret redaction in DOM grab outerHtml/styles via kite-ctx, cookie_set/cookie_delete domain scoping, Fetch.enable network interception guardrails, and nonce-verified CDP element picker binding), item 3 (extends kite_browser MCP schema, browserSurfaceIpc create/move signatures, and named profile_id IPC contract), item 4 (shared surfaceId handoff between RightDock and Center Workbench without WebView2 double-mount or offscreen capture contention), item 6 (cross-view browser E2E verifying real element grab, profile isolation, Center<->RightDock move with zero reload, intercept, and PDF export)`
- **Test runner**: `npx tsc --noEmit`, `npx vitest run src/components/views/browser/ src/components/views/BrowserView.test.tsx`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core -p kite-ctx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 browser:: browser_cdp:: dispatch::mcp::`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals

- Does NOT remove or regress Kite's existing browser strengths: native in-process WebView2 CDP, `kite-ctx` semantic AX diffs, self-healing replay recipes, `hostFacts` receipts, interactive approvals, download guardrails, live Shadow-DOM cursor + perimeter glow + input lock, or USD/token cost strip.
- Does NOT build a standalone OS-level UI Automation (`kite-computer`) desktop-control crate (kept as a separate future ODD).
- Does NOT replace existing `kite-ctx` core compression modules (`lossless`, `crusher`, `ccr_store`, `cmd_filters`, `kv_aligner`, `fold_engine`, `ledger`, `project_memory`); new DOM-grab sanitization lands in a dedicated `<= 400`-line submodule `src-tauri/crates/kite-ctx/src/dom_grab.rs`.
- Does NOT require Center Workbench recursive splits to merge before Design Mode (`S1`), Named Profiles (`S3`), or Interception/PDF (`S4`) can ship independently.

---

## Specs

### S1 — Real Unified Design Mode (Replacing Synthetic Pick Stub With CDP Element Grab)
- **Problem verified in code**:
  - `src/components/views/browser/BrowserDomAnnotator.tsx` (731 lines) uses a **synthetic coordinate-guessing stub** in `handleStageClick` for `mode === 'pick'` (lines 107–122): it invents `regionTag` from `xPct`/`yPct` quadrants (`header`/`footer`/`aside`/`section`) and fabricates `main > ${regionTag}[data-region="..."]` instead of inspecting the real DOM.
  - Meanwhile, `src-tauri/crates/kite-browser-core/src/cdp_dom.rs` (2,298 lines) **already implements** a real nonce-verified Shadow-DOM element picker (`build_element_picker_script`, lines 1609–1811) reporting tag, selector, text, `outerHtml` (900 chars), rect, and 8 computed styles via `window.__kiteElementPicker` — completely disconnected from `BrowserDomAnnotator.tsx`.
- **Behavior**:
  1. Add a focused submodule `src-tauri/crates/kite-browser-core/src/cdp_grab.rs` extending the existing Shadow-DOM picker contract with:
     - **16 allowlisted computed CSS properties** (layout, box model, typography, color, border/radius, flex/grid, z-index/opacity).
     - **Accessible ARIA name** (`aria-label` / `aria-labelledby` / role summary).
     - **`ancestorPath`** (compact tag/id/role chain up to document root, capped cleanly).
     - **Optional React fiber source metadata** (`sourceFile:line` when dev fiber `__reactFiber$`/`_debugSource` is present; gracefully `null` in production builds).
     - **Cropped element PNG capture**: hide the picker overlay briefly, call `Page.captureScreenshot` with `clip` matching the element rect (serialized through an offscreen capture semaphore), and restore overlay cleanly.
     - **`Shift+Click` multi-select** to build ordered multi-element grabs before attaching.
     - **Keyboard shortcuts**: `A` (Annotate/Note mode), `G` (Grab/Pick mode), `D` (Design Mode toggle), `Esc` (cancel/exit).
  2. Add `src-tauri/crates/kite-ctx/src/dom_grab.rs` (`<= 400` lines, without bloating `browser_cache.rs` 2,081L) to elide noisy `<svg>`/`<style>` blobs, redact secret-like attributes/tokens, enforce the 16-property CSS allowlist, spill raw `outerHtml > 1.5 KB` to CCR, and add `evict_tab(tab_id)` cleanup on tab close.
  3. Wire `BrowserDomAnnotator.tsx` and `browserDomAnnotatorStore.ts` (541 lines) to invoke the real CDP grab flow (removing lines 107–122 synthetic stub entirely), persist grabbed elements + notes in a **persistent annotation tray**, and expose `kite_browser(action: "annotations")` (list/get/clear) so agents can read operator annotations directly in one tool call.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core -p kite-ctx`, `npx vitest run src/components/views/browser/BrowserDomAnnotator.test.tsx src/components/views/browser/browserDomAnnotatorStore.test.ts`, live CDP E2E grabbing a real DOM node and verifying selector, 16 CSS props, ARIA name, and cropped PNG.

### S2 — Shared `surfaceId` Hosting (Center Workbench & RightDock), Smart Link Routing & Memory Saver
- **Problem verified in code**:
  - `src/components/views/browser/browserSurfaceRegistry.ts` (273 lines) keys `sessions` and `scopeSurfacesCache` by `code:<workspaceId>` or `thread:<id>` (lines 47–55, 85–86), binding browser surfaces to RightDock scopes instead of portable surface ownership.
- **Behavior**:
  1. Allow `BrowserView` to mount inside either the **Center Workbench** (ODD-2 `browser` tab kind) or **RightDock**, sharing the **exact same `surfaceId`** via `browserSurfaceRegistry.ts` reparenting — **zero WebView2 teardown or page reload** when moving a live tab between Center and RightDock.
  2. Implement **Smart Link Routing** (`openLinksAs: 'split' | 'tab'` user preference):
     - Reuse an existing tab on exact-URL match instead of spawning duplicates.
     - Support `Shift+Ctrl-click` (`Shift+Cmd-click` on macOS) to invert the default open mode on the fly.
  3. Implement **Memory Saver**: configurable idle timeout discarding inactive background WebView2 surfaces while preserving URL, title, `freezeFrameCache` backdrop snapshot (`browserSurfaceRegistry.ts:87`), and scroll restoration metadata so reactivation restores seamlessly.
- **Checks**: `npx vitest run src/components/views/browser/browserSurfaceRegistry.test.ts`, Desktop CDP E2E moving a live stateful browser tab from RightDock to Center Workbench and confirming identical `surfaceId` and preserved DOM state.

### S3 — Named WebView2 Profiles & Selective Domain Cookies
- **Problem verified in code**:
  - `src-tauri/src/browser.rs` (6,086 lines) currently models session isolation as a boolean (`pub isolated: bool`, lines 304 & 334), mapping strictly to `builder.incognito(true)` (lines 2944–2946). There are no named persistent profiles or selective cookie management actions.
- **Behavior**:
  1. Replace boolean-only isolation with named persistent `profile_id: Option<String>` (keeping `isolated: bool` accepted as backward-compatible shorthand mapped to an ephemeral profile):
     - On Windows WebView2, bind each named profile via `ICoreWebView2Environment10::CreateCoreWebView2ControllerOptions` + `SetProfileName` (isolated persistent cookies, storage, and auth sessions per profile, e.g., `default`, `work`, `qa-staging`).
     - Expose profile selector in `BrowserToolbar.tsx` (349 lines) / `BrowserTabBar.tsx` (297 lines) and optional `profile_id` parameter on `kite_browser(action: "open")`.
  2. Add selective cookie operations (`cookie_get`, `cookie_set`, `cookie_delete`) scoped strictly by target domain/URL (enforced through `kite-browser-core` policy checks + redaction of cookie values in logs/telemetry).
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 browser::`, `npx vitest run src/components/views/browser/`, verifying two named profiles do not leak cookies or `localStorage`.

### S4 — Network Interception (`Fetch.enable`), `pdf` Export & Offscreen Capture Semaphore
- **Problem verified in code**:
  - `src-tauri/src/dispatch/mcp/schemas/tools.rs` (lines 242–272) lists 20 `kite_browser` actions (`discover`, `tabs`, `open`, `close`, `snapshot`, `act`, `batch`, `replay`, `save_recipe`, `console`, `network`, `errors`, `screenshot`, `eval`, `emulate`, `storage`, `metrics`, `takeover`, `resume`, `receipt`) — missing `annotations`, `intercept`, `pdf`, and `cookies`.
- **Behavior**:
  1. Add **Network Interception** (`action: "intercept"`, backed by CDP `Fetch.enable` / `Fetch.requestPaused` with rule ops `add | list | remove | clear`): match URL pattern + method to mock status/body/headers, abort, or modify headers for deterministic QA and failure-mode testing. Always clear rules cleanly on surface close.
  2. Add **PDF Export** (`action: "pdf"`, backed by CDP `Page.printToPDF`): support landscape/margins/page ranges and return saved workspace-safe artifact path + `hostFacts` receipt.
  3. Add a bounded **offscreen capture semaphore** guarding concurrent `Page.captureScreenshot` (full, clipped element grab) and `Page.printToPDF` calls so multi-agent bursts cannot starve WebView2 rendering or OOM the process.
  4. Extend `kite_browser` MCP tool schema (`src-tauri/src/dispatch/mcp/schemas/tools.rs:242-272`) and `src-tauri/src/dispatch/mcp/handlers/browser.rs` with `annotations`, `intercept`, `pdf`, and `cookies`, plus `profile_id` on `open`. Update `src-tauri/src/dispatch/role.rs` browser role instructions concisely and verify `npm run verify:agent-contracts`.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 browser_cdp:: dispatch::mcp::`, `npm run verify:agent-contracts`.

### S5 — Monolith Decomposition (`browser.rs` & `BrowserView.tsx`) & Tier 3 Verification
- **Problem verified in code**:
  - `src-tauri/src/browser.rs` is **6,086 lines** and `src/components/views/BrowserView.tsx` is **1,071 lines** (both above the `<= 1,000`-line `max-file-lines` ratchet).
- **Behavior**:
  1. Decompose `src-tauri/src/browser.rs` into `src-tauri/src/browser/{mod.rs, registry.rs, win32_bounds.rs, profiles.rs, lifecycle.rs, ipc.rs, tests.rs}` with **zero IPC command breaks**.
  2. Trim `src/components/views/BrowserView.tsx` under `1,000` lines by extracting profile/link-routing/memory-saver controller hooks into `src/components/views/browser/`.
  3. Pass full Tier 3 `npm run verify:gate -- --tier large` (including `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`) plus Independent Visual Verifier PNG review at `1366x840` and `960x680`.
- **Checks**: `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Tasks

- [ ] **T1** (`S5`, Risk: `item 3 (preserves exact existing browser IPC contracts during module split)`, route: `subagent:backend`): Decompose `src-tauri/src/browser.rs` (6,086L) into `src-tauri/src/browser/{mod,registry,win32_bounds,profiles,lifecycle,ipc,tests}.rs` with zero behavior drift, keeping every module `<= 1,000` lines and adding the bounded offscreen capture semaphore. Ownership: `src-tauri/src/browser.rs` -> `src-tauri/src/browser/`.
- [ ] **T2** (`S1`, Risk: `item 2 (secret redaction in DOM grab and nonce-verified CDP picker binding)`, route: `subagent:backend`): Create `src-tauri/crates/kite-browser-core/src/cdp_grab.rs` (16 CSS props, ARIA name, `ancestorPath`, optional React fiber `sourceFile:line`, overlay-hidden clipped PNG, `Shift+Click` multi-select) and `src-tauri/crates/kite-ctx/src/dom_grab.rs` (`<= 400L`, SVG/style elision, secret redaction, CCR spill for `outerHtml > 1.5 KB`, `evict_tab`). Ownership: `src-tauri/crates/kite-browser-core/src/cdp_grab.rs`, `src-tauri/crates/kite-browser-core/src/lib.rs`, `src-tauri/crates/kite-ctx/src/dom_grab.rs`, `src-tauri/crates/kite-ctx/src/lib.rs`.
- [ ] **T3** (`S1`, Risk: `item 2 (replaces synthetic DOM stub with live CDP element grab)`, route: `subagent:frontend`): Remove the synthetic coordinate-guessing stub in `src/components/views/browser/BrowserDomAnnotator.tsx:107-122`; connect `BrowserDomAnnotator.tsx`, `browserDomAnnotatorStore.ts`, and `BrowserInspectorDrawer.tsx:370` to the real CDP grab flow with `Shift+Click` multi-select, `A`/`G`/`D`/`Esc` hotkeys, cropped PNG thumbnails, and persistent annotation tray with Vitest coverage. Ownership: `src/components/views/browser/BrowserDomAnnotator.tsx`, `src/components/views/browser/browserDomAnnotatorStore.ts`, `src/components/views/browser/browser-dom-annotator.css`, `src/components/views/browser/BrowserInspectorDrawer.tsx`.
- [ ] **T4** (`S3, S4`, Risk: `item 2 (domain-scoped cookie ops and Fetch.enable cleanup), item 3 (extends kite_browser MCP schema)`, route: `subagent:backend`): Implement named WebView2 `profile_id` (`CreateCoreWebView2ControllerOptions` + `SetProfileName`), domain-scoped `cookie_get`/`cookie_set`/`cookie_delete`, `Fetch.enable` network interception (`intercept`), `Page.printToPDF` (`pdf`), and `annotations` handler; extend `src-tauri/src/dispatch/mcp/schemas/tools.rs:242-272`, `src-tauri/src/dispatch/mcp/handlers/browser.rs`, and `src-tauri/src/dispatch/role.rs`, and run `npm run verify:agent-contracts`. Ownership: `src-tauri/src/browser/profiles.rs`, `src-tauri/src/browser_cdp/`, `src-tauri/src/dispatch/mcp/schemas/tools.rs`, `src-tauri/src/dispatch/mcp/handlers/browser.rs`, `src-tauri/src/dispatch/role.rs`.
- [ ] **T5** (`S2, S5`, Risk: `item 4 (shared surfaceId reparenting across Center Workbench and RightDock with zero reload)`, route: `subagent:frontend`): Enable shared `surfaceId` hosting across Center Workbench and RightDock in `browserSurfaceRegistry.ts` / `browserSurfaceIpc.ts`, add Smart Link Routing (`openLinksAs: 'split' | 'tab'`, exact-URL reuse, `Shift+Ctrl-click` invert) + configurable Memory Saver idle discard + profile picker UI, and split `BrowserView.tsx` (1,071L -> `<= 1,000L`). Ownership: `src/components/views/BrowserView.tsx`, `src/components/views/browser/browserSurfaceRegistry.ts`, `src/components/views/browser/browserSurfaceIpc.ts`, `src/components/views/browser/BrowserToolbar.tsx`, `src/components/views/browser/BrowserTabBar.tsx`, `src/components/views/browser/useBrowserSurface.ts`.
- [ ] **T6** (`S1–S5`, Risk: `item 6 (cross-view browser E2E and visual gate)`, route: `inline`): Update affected unit tests and Desktop CDP E2E specs, run `simplify-code` pre-review pass, execute `npm run verify:gate -- --tier large`, complete Independent Visual Verifier PNG review at `1366x840` and `960x680`, and close ODD-8.

---

## Log

- **L1 (2026-12-18 — Codebase-Verified Specification)**:
  - Verified exact current locations and line counts: `BrowserDomAnnotator.tsx` (731L, synthetic `pick` stub at L107–122), `browserDomAnnotatorStore.ts` (541L), `BrowserInspectorDrawer.tsx` (mounts `<BrowserDomAnnotator region="right-dock" />` at L370), `browserSurfaceRegistry.ts` (273L), `browserSurfaceIpc.ts` (35L), `BrowserView.tsx` (1,071L), `kite-browser-core/src/cdp_dom.rs` (2,298L, `build_element_picker_script` L1609–1811), `src-tauri/src/browser.rs` (6,086L, `isolated: bool` + `builder.incognito(true)` at L2944–2946), `kite-ctx/src/browser_cache.rs` (2,081L), `src-tauri/src/dispatch/mcp/schemas/tools.rs` (`kite_browser` enum at L242–272).
  - Authored clean-room ODD-8 ready for Wave B/C execution.
- **L2 (2026-12-18 — Wave C Live Wiring: Real CDP Design Mode, Smart Link Routing & Profile Indicator)**:
  - Created `src/lib/browserWorkbench/useBrowserDesignBridge.ts` (251L): invokes existing registered `browser_agent_action` (`action: 'eval'`) IPC via `ipc.browserAgentAction` (zero new IPC commands), builds a self-contained DOM grab script matching `cdp_grab.rs` JSON shape (16 computed CSS properties mapped kebab-case -> camelCase to match `COMPUTED_STYLE_ALLOWLIST`, ARIA name/role, `ancestorPath`, React fiber `_debugSource`, viewport-clamped `clipRect`), handles `Shift+Click` multi-select annotations, runs `A`/`G`/`D`/`Esc` hotkeys via `resolveDesignHotkey`, formats/dispatches `kite:insert-prompt` payloads, wraps `resolveLinkRoute` (`resolveSmartNavigation`) for exact-URL reuse & `Shift+Ctrl-click` / `Shift+Cmd-click` inversion, and wraps `namedProfilesModel` (`resolveActiveProfileSummary`) for active profile metadata. Falls back explicitly to `[data-grab-fallback="detached-surface"]` only when no live WebView2/CDP surface is attached.
  - Updated `src/components/views/browser/BrowserDomAnnotator.tsx`: removed the synthetic `regionTag` quadrant-guessing stub (former L107–122), wired `BrowserDomAnnotatorOverlay` + `BrowserDomAnnotator` to `useBrowserDesignBridge`, synced `A`/`G`/`D`/`Esc` hotkeys with Pick/Notes mode toggles, preserved all existing pin/agent-box `data-testid`s, and mounted `<DesignAnnotationTray />` when grabbed annotations exist.
  - Updated `src/components/views/BrowserView.tsx` (trimmed strictly below original 1,071L count): synced active `{ surfaceId, url }` into `setActiveBrowserDesignTarget`, wired `openAddress` through `resolveSmartNavigation` (exact-URL reuse + unsafe scheme rejection + modifier inversion support), and surfaced the active named profile indicator (`data-profile-id`, `data-profile-incognito`, and `browser-active-profile-badge` for non-default profiles).
  - Status: awaiting coordinator batched Wave C verification (`tsc --noEmit`, `vitest`, `verify:ipc`, `verify:design`, and CDP E2E) before marking `T3`/`T5` `[x]`.
