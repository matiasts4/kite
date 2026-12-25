# HTML Preview, Ephemeral Local Server, and Loopback Browser Policy

Objective: Deliver hybrid HTML preview across Kite Code's Workbench/Files (`Rendered | Source` + viewport presets + optional external CDN allowlist), add a read-only ephemeral `127.0.0.1` local HTML preview server for opening local `.html` files safely in the embedded Kite Browser (fixing `ShowPrototypeBlock`'s blocked `file:///` flow), expose HTML actions in `FileActionMenuHost`, and allow all loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`) URLs by default when the browser loopback toggle is enabled.
Branch: feat/linux-port-and-remote-nodes. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 html_preview_server::`, `npx vitest run src/lib/security/htmlSandboxCsp.test.ts src/components/workbench/FileActionMenuHost.test.tsx src/components/mods/show/ShowPrototypeBlock.test.tsx src/components/views/files/HtmlPreviewPane.test.tsx src/components/views/BrowserView.test.tsx src/components/app/AppWorkbenchAdapter.test.tsx src/components/views/settings/BrowserTab.test.tsx`, `npx tsc --noEmit`, `npm run verify:ipc`, `node scripts/quality/verify-design.mjs --files <touched>`.
Agent Impact: none — updates browser loopback policy evaluation and settings copy only; MCP tool schemas, prompt compilation, agent autonomy policies, routines, ESTOP, and core agent skills are unchanged.
Does not change protected zones (full-height 3-column shell chrome, `WindowCaptionOverlay`, `StatusBar`).

## Specs

- **S1 — Default-allow local loopback URLs for browser agent actuation**:
  - Verbatim:
    > "Y es el tema de las URL permitidas o dominios permitidos, que eso siempre choca con los testeos y manipulación de la gente. Con respecto al browser. Me gustaría que cambiáramos un poco las políticas y que aceptáramos todas eh, URL que esté permitida por defecto. Si es que es local. Claramente. Creo que todas de esas ya no me pida como. Ese permiso, porque al final es una traba. Y no nos beneficia, claramente."
  - Behavior:
    - When `policy.auto_allow_discovered_loopback` is `true` (default), `evaluate_navigation_url` returns `PolicyDecision::Allow` for any valid `http://` or `https://` loopback host (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`) regardless of port discovery.
    - When `policy.auto_allow_discovered_loopback` is `true` and `policy.js_eval_policy == JsEvalPolicy::Ask`, `evaluate_js_eval` also returns `PolicyDecision::Allow` for loopback hosts unless blocked by an explicit rule or sensitive-page pause.
    - Strictly preserves SSRF/metadata/link-local/`0.0.0.0` blocks, non-`http(s)` blocks (including `file://`), explicit user `Deny` and `Ask` rules, `PauseForUser` on sensitive pages (sign-in/payment/CAPTCHA), `JsEvalPolicy::Deny`, and dangerous download blocking.
    - When `policy.auto_allow_discovered_loopback` is `false`, loopback navigation and `js_eval` fall back to `Ask` unless explicitly allowed.
    - `dispatch_actions.rs` skips waiting on port discovery when `policy.auto_allow_discovered_loopback` already permits the loopback URL.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core` + `BrowserTab.test.tsx`.

- **S2 — Ephemeral read-only `127.0.0.1` local HTML preview server & `ShowPrototypeBlock` fix**:
  - Verbatim:
    > "El problema es que nosotros no tenemos una renderización de HTML por defecto, sino que eh... tengo que estarlo abriendo yo manualmente desde otra carpeta. El html se ve bien en un browser o en un navegador. ... Quiero la opción uno."
  - Behavior:
    - Add `src-tauri/src/html_preview_server.rs` exposing `start_local_html_preview` and `stop_local_html_preview` Tauri commands (zero new Cargo deps, `tokio::net::TcpListener` bound strictly to `127.0.0.1:0`).
    - Serves read-only `GET`/`HEAD` requests strictly under `/__kite_preview/<token>/...` mapped to the canonicalized parent directory of a validated `.html`/`.htm`/`.xhtml` entry file.
    - Blocks path traversal (`..`, symlinks escaping root, backslashes/null bytes), dotfiles (e.g., `.env`), wrong tokens (`404`), and non-GET/HEAD methods (`405`). Sets `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and exact MIME types.
    - Reuses active session for the same canonicalized file path and caps active sessions (evicting oldest) so listeners never leak.
    - `ShowPrototypeBlock` uses `startLocalHtmlPreview` in Tauri instead of emitting blocked `file:///` URLs (showing an inline error if server startup fails).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 html_preview_server::` + `ShowPrototypeBlock.test.tsx`.

- **S3 — Sandboxed HTML preview pane in Workbench & Files**:
  - Verbatim:
    > "El problema es que nosotros no tenemos una renderización de HTML por defecto ... O también tenemos otra forma de hacerlo tal vez, que sería eh, desarrollando algo para poder visualizarlo en nuestra sidebar. O simplemente vamos a utilizar el browser ... Quiero la opción uno."
  - Behavior:
    - New `src/components/views/files/HtmlPreviewPane.tsx` reusing `preparePrototypeSrcDoc` (`src/lib/security/htmlSandboxCsp.ts`) inside `iframe sandbox="allow-scripts" referrerPolicy="no-referrer"`.
    - Compact toolbar with `Desktop | Tablet | Mobile` viewport scaler (`1280/768/390`), `Allow external CDN` toggle (strictly curated `PROTOTYPE_EXTERNAL_ASSET_ORIGINS`), and `Open in Kite Browser` button (starts `startLocalHtmlPreview` -> `openBrowserInRightDock`).
    - Auto-enables the curated external CDN allowlist (`PROTOTYPE_EXTERNAL_ASSET_ORIGINS`, preserving `connect-src 'none'`, `frame-src 'none'`, `base-uri 'none'`, `object-src 'none'`, `form-action 'none'`, and zero `'unsafe-eval'`) when the opened HTML references curated CDN assets (e.g., Tailwind Play CDN, Google Fonts, curated images), while keeping pure offline HTML strictly offline by default and resetting per-file user overrides when switching files.
    - Surfaces a compact inline notice banner whenever assets are blocked by the isolated preview (curated CDN manually disabled, non-curated external origins, or relative local assets) with a 1-click action to enable curated CDN or open in Kite Browser.
    - Wired into `CodeEditorPane.tsx` (`.html`/`.htm`/`.xhtml` alongside Markdown with `Rendered | Source` segmented control defaulting to `preview`, or `code` when `targetLine > 0`) and `AppWorkbenchAdapter.tsx` (`WorkbenchEditorSurface` supporting `html` preview kind with `Rendered | Source` toggle honoring `preview: false`).
  - Checks: `htmlSandboxCsp.test.ts` + `HtmlPreviewPane.test.tsx` + `CodeEditorPane.test.tsx` + `npx tsc --noEmit`.

- **S4 — Contextual HTML actions in `FileActionMenuHost` & default open preference**:
  - Verbatim:
    > "Ahí tenemos cierto problema porque no me lo abrió directamente cuando yo aprieto ese html. Dentro de las opciones debería poder aparecer que yo lo pueda abrir. Ya sea donde escojamos, sea en el browser o en, este, renderización de HTML."
  - Behavior:
    - New `src/lib/htmlPreviewPreference.ts` persisting default HTML open target (`'preview' | 'browser' | 'code'`, default `'preview'`).
    - `FileActionMenuHost` shows HTML-specific actions for `.html`/`.htm`/`.xhtml` files: `Preview HTML`, `Open in Kite Browser` (via `startLocalHtmlPreview` + `openBrowserInRightDock`), `View source` (`preview: false`), `Reveal in File Explorer`, and `Open with default app`.
    - `BrowserTab` includes a compact selector for the default HTML file open action (`Preview | Browser | Source`), mirrored by ordering/hint in `FileActionMenuHost`.
  - Checks: `FileActionMenuHost.test.tsx` + `BrowserTab.test.tsx`.

- **S5 — Center Workbench Browser URL navigation & single-tab scope reuse**:
  - Verbatim:
    > "Y los HTML no los pude previsualizar. Le di tanto click, open HTML. O también open in browser. En el de open HTML. Se llegó a ver algo, pero todo como sin formato. ... Y bueno, el de browser, no hizo nada, literalmente, abrió el browser, y no cargó nada, básicamente. Son dos cosas que hay que corregir claramente."
  - Behavior:
    - `AppWorkbenchAdapter.renderBrowser` forwards `tab.metadata.url` (`requestedUrl`) and a monotonic `tab.metadata.navSeq` (`navigationNonce`) into `<BrowserView>`.
    - `<BrowserView>` handles `requestedUrl` / `navigationNonce` via a dedicated hook (`useBrowserRequestedUrl`) after mounting the native anchor and clearing occlusion: creates/navigates the session to the requested URL, reloads matching local `/__kite_preview/` sessions on explicit re-open, never overwrites active agent-controlled surfaces (detaches to a new user tab instead), and deduplicates handled requests per session across remounts so returning to a tab never clobbers later user navigation.
    - `openBrowserTab` in `useWorkbenchController.ts` supports `splitBesideThread` (keeping the source chat thread visible side-by-side) and reuses an existing Workbench `browser` tab when opening subsequent URLs without an explicit split so multiple `<BrowserView>` instances never collide on the same `BrowserSurfaceSession`.
    - Clean fallback tab title for ephemeral `/__kite_preview/<token>/<filename>` URLs (`<filename>` instead of raw loopback URL with token).
  - Checks: `BrowserView.test.tsx` + `AppWorkbenchAdapter.test.tsx` + `npx tsc --noEmit`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 2 (security policy relaxation for loopback URLs)`, route: `inline`): Update loopback evaluation in `src-tauri/crates/kite-browser-core/src/policy.rs` + `src-tauri/src/browser_cdp/dispatch_actions.rs` + `BrowserTab` i18n copy; verify RED -> GREEN in `policy_tests.rs`.
- [x] **T2** (`S2`, Risk: `item 2/3/4 (local HTTP server, path guards, new IPC commands, listener lifecycle)`, route: `inline`): Add `src-tauri/src/html_preview_server.rs`, register `start_local_html_preview`/`stop_local_html_preview` in `main.rs`, add IPC helpers in `src/lib/ipc/files.ts`, and update `ShowPrototypeBlock.tsx` to stop emitting `file:///`.
- [x] **T3** (`S3`, Risk: `item 2/6 (sandboxed HTML iframe & CSP toggle)`, route: `inline`): Build `HtmlPreviewPane.tsx` + CSS and integrate into `CodeEditorPane.tsx` and `AppWorkbenchAdapter.tsx` (keeping legacy files under `gate.config.json` ratchets; extracted `WorkbenchHtmlSurface.tsx` and `resolveWorkbenchFile.ts`).
- [x] **T4** (`S4`, Risk: `item 3 (shared FilePreviewRequest / WorkbenchOpenFileRequest flow)`, route: `inline`): Add `src/lib/htmlPreviewPreference.ts`, wire HTML actions into `FileActionMenuHost.tsx`, add default selector in `BrowserTab.tsx`, and verify full test suite.
- [x] **T5** (`S1–S4`, Risk: `item 6 (verification gates)`): Run `cargo test`, `vitest run`, `npx tsc --noEmit`, `npm run verify:ipc`, scoped `verify-design.mjs`, and `audit-references.mjs --check`, then close out ODD and memory.
- [x] **T6** (`S3`, Risk: `item 2/6 (sandboxed HTML preview CSP detection & user notice)`, route: `inline`): Add `inspectHtmlExternalAssets` to `src/lib/security/htmlSandboxCsp.ts`, auto-enable curated CDN origins in `HtmlPreviewPane.tsx` when referenced by the HTML while keeping offline HTML strictly sandboxed, show an actionable inline notice for blocked external/relative assets, and pin with RED -> GREEN unit tests.
- [x] **T7** (`S5`, Risk: `item 3/6 (Workbench Browser URL contract & WebView2 session lifecycle)`, route: `inline`): Add `useBrowserRequestedUrl` hook and `requestedUrl`/`navigationNonce` props to `BrowserView.tsx`, wire `AppWorkbenchAdapter.tsx` and `useWorkbenchController.ts` to forward URLs, split beside thread, and reuse existing Workbench browser tabs cleanly, and pin with RED -> GREEN tests.
- [x] **T8** (`S3/S5`, Risk: `item 6 (verification gates)`): Run targeted Vitest suites, `npx tsc --noEmit`, `npm run verify:ipc`, scoped `verify-design.mjs`, and `audit-references.mjs --check`, then close out ODD and memory.

## Log

- **L1 (2026-12-22)**:
  > "El problema es que nosotros no tenemos una renderización de HTML por defecto, sino que eh... tengo que estarlo abriendo yo manualmente desde otra carpeta. El html se ve bien en un browser o en un navegador. ... Dentro de las opciones debería poder aparecer que yo lo pueda abrir. Ya sea donde escojamos, sea en el browser o en, este, renderización de HTML."
- **L2 (2026-12-22)**:
  > "Okay, mira. Sí, me parece correcto. Quiero la opción uno. Lo que sí también hay un comportamiento que me gustaría llegar a corregir y mejorar. Además de esto que comento. Y es el tema de las URL permitidas o dominios permitidos, que eso siempre choca con los testeos y manipulación de la gente. Con respecto al browser. Me gustaría que cambiáramos un poco las políticas y que aceptáramos todas eh, URL que esté permitida por defecto. Si es que es local. Claramente. Creo que todas de esas ya no me pida como. Ese permiso, porque al final es una traba. Y no nos beneficia, claramente."
- **L3 (2026-12-22 — Verification evidence)**:
  - RED (`kite-browser-core`): `auto_allows_all_loopback_urls_when_enabled` and `gates_js_eval_according_to_policy` failed with `Ask` instead of `Allow` on `http://localhost:5173/`.
  - GREEN (`kite-browser-core`): `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core policy::tests::` -> `17 passed; 0 failed` (`0.02s`).
  - GREEN (`kite-code` preview server): fixed `E0603` by calling `crate::resolve_confined_workspace_target`, then `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 html_preview_server::` -> `1 passed; 0 failed` (`0.06s`).
  - GREEN (Vitest): `npx vitest run src/components/views/files/HtmlPreviewPane.test.tsx src/components/workbench/FileActionMenuHost.test.tsx src/components/mods/show/ShowPrototypeBlock.test.tsx src/components/views/settings/BrowserTab.test.tsx src/components/views/files/CodeEditorPane.test.tsx` -> `5 passed (5)`, `26 passed (26)`, followed by `CodeEditorPane.test.tsx` with added HTML preview toggle test -> `10 passed (10)`.
  - GREEN (Typecheck / IPC / Design / Sanitizer): `npx tsc --noEmit` exit `0`, `npm run verify:ipc` `PASS` (`0` new broken IPC contracts), `node scripts/quality/verify-design.mjs --files <18 touched/new files>` `Errors: 0` (4 legacy `max-file-lines` warnings below 1,000), `node .kite/sanitizer/audit-references.mjs --check` `[AUDIT CLEAN] Scanned 1210 file(s).`.
  - Not run: live Desktop CDP E2E (`verify:desktop:e2e`), local installer/update rebuild (`scripts/release.mjs`).
  - Final Risk: `Risk: item 2/3/4/6 (loopback browser policy relaxation, new read-only token-scoped 127.0.0.1 preview server + IPC commands, shared FileActionMenu/Workbench open flow; Desktop CDP E2E not yet run)`.
- **L4 (2026-12-24 — User bug report & root-cause verification)**:
  > "Mira, recientemente en un chat, eh, específicamente de mejora de interfaz de equipo móvil. Eh, básicamente. Estuve hablando. Sobre, eh, bueno, una generación de tal cosa, me adjuntó unos cuantos links, que está perfecto. Junto con HTML. Y los HTML no los pude previsualizar. Le di tanto click, open HTML. O también open in browser. En el de open HTML. Se llegó a ver algo, pero todo como sin formato. No sé si era error justamente de ese. Estaba como con error de compilación, justo ese HTML, o fue error nuestro de, hidratación, por así decirlo. Y bueno, el de browser, no hizo nada, literalmente, abrió el browser, y no cargó nada, básicamente. Son dos cosas que hay que corregir claramente."
  - Forensic findings:
    1. **Preview HTML unformatted (`HtmlPreviewPane.tsx:39`)**: The HTML files from `Mejora de interfaz Kite Mobile` (`.../google-stitch/screens/kite-mobile-redesign-v2/.../index.html`) are valid Tailwind Play CDN (`https://cdn.tailwindcss.com?plugins=forms,container-queries`) + Google Fonts + `lh3.googleusercontent.com` prototypes. `HtmlPreviewPane` defaulted `allowExternalAssets` to `false` ("Strict sandbox"), silently blocking Tailwind CDN & Google Fonts (verified live in headless Edge: `ReferenceError: tailwind is not defined`, unstyled block layout, 404px SVG icons), while enabling `buildPrototypeCspPolicy(true)` renders Tailwind CDN + fonts cleanly with zero errors and zero `'unsafe-eval'`.
    2. **Open in Kite Browser loads blank (`AppWorkbenchAdapter.tsx:813-823`)**: `FileActionMenuHost` / `HtmlPreviewPane` started the local HTTP preview server and dispatched `kite:workbench:open-browser`, which `AppWorkbenchAdapter` intercepted (`e.preventDefault()`) and stored in `tab.metadata.url`, but `renderBrowser` rendered `<BrowserView>` without passing `tab.metadata.url` or invoking `session.openAddress(url)`. Opening multiple URLs also risked creating competing retained `<BrowserView>` instances sharing one `BrowserSurfaceSession`.
- **L5 (2026-12-24 — T6–T8 Verification evidence)**:
  - RED (Vitest): `npx vitest run src/lib/security/htmlSandboxCsp.test.ts src/components/views/files/HtmlPreviewPane.test.tsx src/components/views/BrowserView.test.tsx src/components/app/AppWorkbenchAdapter.test.tsx` -> `4 failed (4) | 6 failed | 48 passed (54)`.
  - Additional race caught during GREEN verification: detaching an active agent tab via `detachToBlank()` briefly entered `phase === 'blank'`, causing `useBrowserAttachAndBackdrop` to auto-reattach the agent tab before `openAddress(normalized)` ran; fixed by passing `suppressAutoAttach: Boolean(requestedUrl?.trim())` into `useBrowserAttachAndBackdrop`.
  - GREEN (Vitest — ODD suites): `npx vitest run src/lib/security/htmlSandboxCsp.test.ts src/components/views/files/HtmlPreviewPane.test.tsx src/components/views/BrowserView.test.tsx src/components/app/AppWorkbenchAdapter.test.tsx src/components/workbench/FileActionMenuHost.test.tsx src/components/mods/show/ShowPrototypeBlock.test.tsx src/components/views/files/CodeEditorPane.test.tsx` -> `7 passed (7) | 75 passed (75)`.
  - GREEN (Vitest — sibling blast-radius suites): `npx vitest run src/components/RightDock.test.tsx src/lib/terminalLinkNav.test.ts` -> `2 passed (2) | 50 passed (50)`.
  - GREEN (Typecheck / IPC / Design / Sanitizer): `npx tsc --noEmit` exit `0`, `npm run verify:ipc` `PASS` (`0` new broken IPC contracts), `node scripts/quality/verify-design.mjs --files <8 touched/new files>` `Errors: 0` (1 pre-existing warning on `AppWorkbenchAdapter.tsx` at 930 lines < 1,000), `node .kite/sanitizer/audit-references.mjs --check` `[AUDIT CLEAN] Scanned 297 file(s).`.
  - Not run: live Desktop CDP E2E (`verify:desktop:e2e`) and local installer rebuild (`npm run update` / `scripts/release.mjs`).
  - Final Risk: `Risk: item 2/3/6 (auto-enabling curated HTTPS CDN allowlist in HtmlPreviewPane while keeping connect-src/frame-src/base-uri/object-src/form-action none and zero unsafe-eval; Workbench Browser URL navigation & single-tab reuse; live Desktop CDP E2E not yet run)`.
