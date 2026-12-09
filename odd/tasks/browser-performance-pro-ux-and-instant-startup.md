# Browser Performance, Professional UX, Agentic Control & Instant Startup

Objective: Eliminate the ~3s cold-start freeze and white unpainted regions on maximized Windows launch, make embedded WebView2 browser resizing fluid with zero React re-render storms or white gutters, upgrade the embedded browser chrome with professional IDE browser essentials, and accelerate & harden in-process CDP agent control.
Status: in_progress
Module: browser-and-shell-runtime
Branch: `feat/agents-platform-v4`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code window::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser_cdp::`, `npx vitest run src/components/views/BrowserView.test.tsx src/components/RightDock.test.tsx src/components/views/browser/`, `node .kite/sanitizer/audit-references.mjs --check`, and `npm run verify:gate -- --rebuild-rust`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

## Specs

- **S1 — Zero-Freeze, Zero-White-Flash Maximized Startup**:
  - Verbatim:
    > "Además tengo un error al inicio de la aplicación. Por ejemplo como que se congela unos cuantos segundos. ¿Antes no hacía eso? ¿Se congelaba unos tres segundos inicialmente? Eh según colocó en blanco algunas partes. Diría que esta estos errores vinieron luego de eh, que ellos solicitaran que la aplicación, al reiniciarse o abrirse, se abriera maximizada. Porque antes lo hacían minimizada."
  - Behavior:
    1. Configure `main` window in `src-tauri/tauri.conf.json` with `"visible": false` and `"backgroundColor": "#141414"` while preserving `"maximized": true` and `"decorations": false`.
    2. Set WebView2 `ICoreWebView2Controller2::SetDefaultBackgroundColor` on the main window to match the dark boot background so unpainted regions never flash white on Windows.
    3. Remove eager synchronous `present_main_window(&w, true)` from `.setup()` in `src-tauri/src/main.rs`; expose idempotent `app_window_ready` (`#[tauri::command]`) called from `src/App.tsx` after initial render/paint, backed by a ~500ms Rust safety timer fallback so the window always reveals and maximizes cleanly without mid-boot swap-chain reallocation.
    4. Move blocking startup tasks (`ensure_shared_registry`, `init_os_notifications`, `reconcile_interrupted_campaigns`, `init_companion_global_shortcut`, `start_remote_gateway_if_enabled`) off the main Win32 UI thread onto background workers and log startup phase durations via `log_trace`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code window::`, `npm run verify:ipc`, and Desktop CDP startup smoke (`desktop-smoke`).

- **S2 — Fluid Zero-Lag Embedded Browser Resize & Drag Passthrough**:
  - Verbatim:
    > "Ok, tenemos que preparar un plan. de mejoras para el browser, tanto la usabilidad de los agentes como, hacerlo un poco más profesional, básicamente porque se siente muy lento. Cada, por ejemplo, resize, se siente muy malo."
  - Behavior:
    1. Refactor `RightDock` splitter drag (`onGripDown`) to mutate panel width CSS variables/styles directly inside `requestAnimationFrame` without calling `setDraggingWidth` on every raw `pointermove`, committing React state once on `pointerup`.
    2. Add a dedicated lightweight `resize_browser_surface_bounds` Rust command (`src-tauri/src/browser.rs`) that updates geometry via coalesced atomic `ICoreWebView2Controller::SetBounds(RECT)` + `NotifyParentWindowPositionChanged()` **without** bumping `record.revision`, serializing full `BrowserSurfaceView`, running inactive surface scans, toggling memory target levels, or spawning Tokio tasks. Update `BrowserSurfaceSession` to route live bounds updates to this fast path while reserving `update_browser_surface_presentation` for visibility/tab switches.
    3. Implement `set_browser_drag_passthrough` (`EnableWindow` guard on child WebView2 HWNDs during splitter drag on Windows), configure dark/theme-matched `DefaultBackgroundColor` on child WebView2 surfaces to eliminate white gutter flashes on expansion, cache `.titlebar`/`.sidebar` geometry rects across resize ticks, remove synchronous `getBoundingClientRect()` from `BrowserView` render body, and suppress `onMouseLeavePane` CDP screenshots during active resize drag or when exiting toward the left splitter grip.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser::`, `npx vitest run src/components/RightDock.test.tsx src/components/views/browser/browserSurfaceRegistry.test.ts src/components/views/BrowserView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`.

- **S3 — Professional IDE Browser Chrome, Omnibox, Find-in-Page, Inspector Drawer & Downloads**:
  - Verbatim:
    > "tanto la usabilidad de los agentes como, hacerlo un poco más profesional"
  - Behavior:
    1. Keep `.app-browser-toolbar` strictly on a single non-wrapping row (`flex-wrap: nowrap`) with a slim 2px compositor-only loading progress bar (`transform: scaleX`), sleek `BrowserOmnibox` with local-server + persisted history + workspace bookmarks autocomplete and bookmark star toggle, compact Responsive Viewport popover (`Desktop`, `iPhone 15`, `Pixel 8`, `iPad Air`, `Landscape`, `Custom W×H`), Downloads status popover (`browser:download-event`), and an Overflow (`⋯`) menu for Find-in-Page, Inspector Drawer, Zoom `-/100%/+`, and Clear Session — while keeping all existing `data-testid` controls directly accessible and compliant with `AGENTS.md` §1–§2 tokens.
    2. Upgrade `BrowserTabBar` with real tab favicons (`faviconUrl` exposed from WebView2), subtle loading indicator, middle-click close, and occluded right-click tab context menu (`Reload`, `Duplicate`, `Copy URL`, `Close others`, `Close tab`).
    3. Add `BrowserFindBar` (`Ctrl+F` + `browser_find_in_page` IPC returning `{ activeIndex, totalMatches }`) and toggleable bottom `BrowserInspectorDrawer` (`Console / Errors`, `Network`, `Agent Steps`) backed by `get_browser_diagnostics` (exposing existing secret-scrubbed CDP ring buffers) with 1-click **Send to Chat** context attachment.
  - Checks: `npx vitest run src/components/views/browser/ src/components/views/BrowserView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, Desktop CDP E2E (`browser-agent`), and Independent Visual QA Verifier at `1366x840` and `960x680`.

- **S4 — Faster, Higher-Reliability & Collaborative Agentic Browser Control**:
  - Verbatim:
    > "En cuanto al control de agentes, también tenemos que mejorarlo, si es que se puede. Intenta investigar sobre el tema. ¿Y cómo se ha implementado? ¿Cómo puedo mejorarlo, optimizarlo para que se note mucho más fluido?"
  - Behavior:
    1. Collapse per-step Win32 STA main-thread hops in `src-tauri/src/browser_cdp.rs` and `src-tauri/crates/kite-browser-core/src/cdp_dom.rs` by fusing shield-passthrough, scroll-into-view, pre-click actionability checks, cursor target positioning, and box-center resolution into a single `Runtime.evaluate` call and batching `Input.dispatchMouseEvent` / telemetry `*.enable` calls.
    2. Replace polling loops in `wait_for_navigation_ready` with event-driven CDP notifications (`Page.domContentEventFired`, `Page.loadEventFired`, `Page.navigatedWithinDocument`) backed by per-surface `tokio::sync::Notify`.
    3. Enforce pre-click actionability (`elementFromPoint(x, y)` hit-test verifying target isn't obscured by sticky headers/modals, auto-centering once, or returning structured `obscured_by` diagnostic; checking `disabled`/`aria-disabled`), universal controlled-input `fill` fallback (native prototype value setter + `input`/`change` events), and mid-batch `@eN` signature verification (`stable_key`/tag/name) with automatic locator re-resolution before clicking.
    4. Emit structured `browser:agent-step` live step telemetry (`stepIndex`, `totalSteps`, `action`, `label`, `status`, `elapsedMs`) surfaced in the Shadow-DOM floating pill and `BrowserInspectorDrawer` Agent Steps tab for real-time collaborative observability and seamless Pause/Takeover/Resume.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser_cdp::`, and Desktop CDP E2E (`browser-agent` + `--sabotage=overlay`).

## Tasks

- [ ] **T1** (`S1`, Risk: `item 3, 4 (main window startup lifecycle, new app_window_ready IPC, background setup threads)`): Implement zero-white-flash maximized startup (`tauri.conf.json`, `window.rs`, `main.rs`, `src/lib/ipc/core.ts`, `src/App.tsx`) with unit tests. *(Code implemented with 0 Rust/TS errors in touched files; `cargo test --bin kite-code window::` execution blocked by concurrent `reactive-background-tasks` WIP compile errors in `terminal/lifecycle.rs`, `chat/runtime/settle.rs`, and `dispatch_wire/server.rs`.)*
- [ ] **T2** (`S2`, Risk: `item 3, 4 (new browser geometry & passthrough IPCs, Win32 HWND bounds/EnableWindow concurrency)`): Implement Rust fast-path `resize_browser_surface_bounds`, `set_browser_drag_passthrough`, child `DefaultBackgroundColor`, `faviconUrl`, `browser_find_in_page`, and `get_browser_diagnostics` in `src-tauri/src/browser.rs` with unit tests. *(Initial implementation passed `23/23` `browser::` tests; coordinator added `DISABLED_CHILD_HWNDS` re-enable hardening with 0 compile errors in `browser.rs`; re-run of `browser::` tests pending unblock of concurrent `reactive-background-tasks` WIP.)*
- [x] **T3** (`S4`, Risk: `item 3, 4 (CDP STA marshaling batching, event-driven Notify load waiters, actionability gate)`): Upgrade `kite-browser-core/src/cdp_dom.rs` and `src-tauri/src/browser_cdp.rs` for collapsed STA hops, event-driven navigation waits, pre-click actionability, universal controlled-input fill, mid-batch `@eN` drift guard, `browser:agent-step` HUD events, `find_in_page_on_webview`, and `snapshot_diagnostics` with unit tests. *(Verified: `cargo test -p kite-browser-core cdp_dom::` 8/8 PASS; `cargo test --bin kite-code browser_cdp::` 15/15 PASS.)*
- [x] **T4** (`S3`, Risk: `none`): Build modular Pro browser frontend components (`browserHistoryStore`, `BrowserOmnibox`, `BrowserFindBar`, `BrowserInspectorDrawer`, `BrowserToolbarMenus`, upgraded `BrowserTabBar`, `browser-pro.css`, and EN/ES i18n keys) with unit tests. *(Verified: `browserHistoryStore.test.ts` 7/7 PASS, `tsc --noEmit` 0 errors, `verify:design` 0 errors.)*
- [x] **T5** (`S2`, Risk: `item 3 (RightDock splitter drag architecture & browser IPC contract)`): Wire zero-React-render rAF drag + `setBrowserDragPassthrough` in `RightDock.tsx`, typed IPC wrappers in `src/lib/ipc/browser.ts` & `src/types/index.ts`, fast-path resize routing & geometry caching in `browserSurfaceSession.ts` / `browserGeometry.ts` / `useBrowserAttachAndBackdrop.ts`, and update tests. *(Verified: `RightDock.test.tsx` 28/28 PASS, `browserSurfaceRegistry.test.ts` 4/4 PASS, `build:vite` PASS.)*
- [x] **T6** (`S3`, `S4`, Risk: `none`): Integrate single-row non-wrapping Pro chrome, `BrowserOmnibox`, `BrowserFindBar`, `BrowserInspectorDrawer`, Downloads popover, shortcuts (`Ctrl+F`), and live `browser:agent-step` trail into `BrowserView.tsx`, `browser-v2.css`, `useBrowserContextActions.ts`, and `BrowserView.test.tsx`. *(Verified: `BrowserView.test.tsx` 14/14 PASS, `tsc --noEmit` 0 errors, `verify:design` 0 errors, `build:vite` PASS.)*
- [ ] **T7** (`S1`–`S4`, Risk: `item 3, 4`): Run full Tier 3 quality gate (`npm run verify:gate -- --rebuild-rust`), `node .kite/sanitizer/audit-references.mjs --check`, and confirm `PASS` across IPC, design lint, TypeScript, Vitest, Cargo, and Desktop CDP E2E. *(Blocked by concurrent `reactive-background-tasks-and-thread-watches` WIP in same workspace: 4 unregistered IPC calls in `src/lib/ipc/backgroundTasks.ts` and 5 Rust compile errors in `terminal/lifecycle.rs`, `chat/runtime/settle.rs`, and `dispatch_wire/server.rs`.)*
- [ ] **T8** (`S1`–`S4`, Risk: `none`): Run Independent Read-Only Visual QA Verifier across all captured `1366x840` and `960x680` PNGs + `process-logs.txt`, fix any defects if needed, and close out ODD + manual QA handoff proposal.

## Log

- **L1 (2026-12-08)**:
  > "Ok, tenemos que preparar un plan. de mejoras para el browser, tanto la usabilidad de los agentes como, hacerlo un poco más profesional, básicamente porque se siente muy lento. Cada, por ejemplo, resize, se siente muy malo. En cuanto al control de agentes, también tenemos que mejorarlo, si es que se puede. Intenta investigar sobre el tema. ¿Y cómo se ha implementado? ¿Cómo puedo mejorarlo, optimizarlo para que se note mucho más fluido? Además tengo un error al inicio de la aplicación. Por ejemplo como que se congela unos cuantos segundos. ¿Antes no hacía eso? ¿Se congelaba unos tres segundos inicialmente? Eh según colocó en blanco algunas partes. Diría que esta estos errores vinieron luego de eh, que ellos solicitaran que la aplicación, al reiniciarse o abrirse, se abriera maximizada. Porque antes lo hacían minimizada."
- **L2 (2026-12-08)**:
  > "como prefieras, la idea es que abarquemos todo con subagentes de forma de hacerlo mas rapido usa varios, si quieres en paralelo"
  - Created clean-room ODD `odd/tasks/browser-performance-pro-ux-and-instant-startup.md` covering all 4 blocks (`S1`–`S4`, `T1`–`T8`) and initiated parallel Wave 1 subagent execution with strictly disjoint file ownership.
- **L3 (2026-12-08)**:
  - Completed full code implementation of **T1–T6** across all 4 blocks (`S1`–`S4`) using parallel Wave 1 + Wave 2 workers plus coordinator hardening (`present_main_window` maximize-before-show atomic reveal in `window.rs`, `DISABLED_CHILD_HWNDS` guaranteed Win32 re-enable tracking in `browser.rs`, and `useLayoutEffect` DOM width sync in `RightDock.tsx`).
  - Observed checks:
    - `npx vitest run src/components/RightDock.test.tsx src/components/views/BrowserView.test.tsx src/components/views/browser/`: **PASS** (`4` test files, `53 passed; 0 failed`).
    - `npx tsc --noEmit`: **PASS** (`0` errors).
    - `npm run build:vite`: **PASS** (`6220 modules transformed`).
    - `npm run verify:design`: **PASS** (`0` blocking errors).
    - `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (`232` files, `0` leaks).
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core cdp_dom::`: **PASS** (`8 passed; 0 failed`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser_cdp::`: **PASS** (`15 passed; 0 failed`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser::`: **PASS** (`23 passed; 0 failed` prior to `DISABLED_CHILD_HWNDS` hardening; `browser.rs` compiled with `0` errors afterward).
    - `npm run verify:ipc`: **0 errors on all 5 new commands** (`app_window_ready`, `resize_browser_surface_bounds`, `set_browser_drag_passthrough`, `browser_find_in_page`, `get_browser_diagnostics`), blocked only by 4 unrelated commands in untracked `src/lib/ipc/backgroundTasks.ts` from a concurrent `reactive-background-tasks-and-thread-watches` thread.
    - `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code`: **0 errors** in `window.rs`, `browser.rs`, `main.rs`, `tauri.conf.json`; blocked by 5 unrelated errors in concurrent `reactive-background-tasks` WIP (`src/terminal/lifecycle.rs:344`, `src/chat/runtime/settle.rs:908`, `src/dispatch_wire/server.rs:1239,1262,1329`) and stale `kite-browser-core` rlib rebuild behind active host Cargo lock.
  - Ready to re-run `window::`/`browser::` unit tests, `npm run verify:gate -- --rebuild-rust`, and Lane 4 Independent Visual QA Verifier (`T7`, `T8`) once the concurrent `reactive-background-tasks` thread finishes wiring `main.rs` and `dispatch_wire/server.rs`.
