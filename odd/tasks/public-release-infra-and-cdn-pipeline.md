# Public Release Infrastructure & CDN Pipeline

Objective: Add dual-channel (`local` vs `public`) release automation with temporary Tauri v2 `--config` overrides, signature verification, and a deterministic template-packs CDN bundle exporter with SHA-256 manifest and Cloudflare Pages `_headers`, without modifying `src-tauri/tauri.conf.json`.
Branch: kite/subagent-33197182. Test runner: `npm run verify:quality:test`, `npm run verify:templates`, `node scripts/quality/verify-design.mjs --files scripts/release.mjs scripts/release-channel.mjs scripts/templates/export-cdn-bundle.mjs`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`TitleBar.tsx` mode switcher, `src-tauri/tauri.conf.json`).

## Specs

- **S1 — Dual-Channel Release Parsing & Validation (`scripts/release-channel.mjs`)**:
  - Verbatim:
    > "implementar soporte de canal dual en `scripts/release.mjs` + `docs/RELEASING.md`:"
    > "`--channel local` (comportamiento actual `127.0.0.1:9101` intacto para desarrollo diario)."
    > "`--channel public` (lee `KITE_PUBLIC_UPDATER_ENDPOINT` HTTPS, genera override Tauri de build que elimina `dangerousInsecureTransportProtocol` y apunta al endpoint HTTPS real, empaqueta y verifica firma sin romper el `tauri.conf.json` local de dev)."
  - Behavior: `parseReleaseChannelOptions(argv, env)` defaults to `local` (preserving `http://127.0.0.1:${FEED_PORT}` local feed behavior), validates `public` HTTPS endpoints and asset base URLs, and rejects invalid channels or insecure/loopback URLs. `extractReleaseBumpArg(argv)` extracts the positional bump argument while skipping values of space-separated flags (`--channel public`, etc.). `buildTauriBuildOverrideConfig({ channel, publicEndpoint, skipFrontend })` returns `null` for `local` without `skipFrontend`, or a Tauri v2 `--config` override object setting `plugins.updater.endpoints: [publicEndpoint]` and `plugins.updater.dangerousInsecureTransportProtocol: false` (deep-merged with `build.beforeBuildCommand: ''` when `skipFrontend` is true), never modifying `src-tauri/tauri.conf.json` on disk.
  - Checks: `npm run verify:quality:test` (`release-channel.mjs` unit tests).

- **S2 — Signature Verification, Manifest Generation & `scripts/release.mjs` Wiring**:
  - Verbatim:
    > "empaqueta y verifica firma sin romper el `tauri.conf.json` local de dev"
  - Behavior: `verifySignatureContent(signatureText, assetName)` validates non-empty, valid base64 minisign signature content and throws a descriptive error otherwise. `buildUpdaterManifest({ version, notes, pubDate, signature, assetUrl, channel })` builds the Tauri updater JSON and enforces `https://` on `assetUrl` when `channel === 'public'`. `scripts/release.mjs` passes the temporary override config via `--config "<tmpPath>"` during `npx tauri build`, always removes the temp file in `finally`, keeps `windowsHide: true` on all child processes, writes public artifacts + `channel-summary.json` without starting the local feed server, and preserves 100% backward compatibility for `--channel local`.
  - Checks: `npm run verify:quality:test`, `node scripts/quality/verify-design.mjs --files scripts/release.mjs scripts/release-channel.mjs scripts/templates/export-cdn-bundle.mjs`.

- **S3 — Template Packs CDN Bundle Export (`scripts/templates/export-cdn-bundle.mjs`)**:
  - Verbatim:
    > "Agregar script `scripts/templates/export-cdn-bundle.mjs` (con tests en `scripts/quality/quality.test.mjs`) que empaqueta `template-packs/dist/` (catálogos, packs JSON y manifiesto de hashes) listo para subir a Cloudflare Pages/R2 o GitHub Releases bajo `templates.kitecode.dev/v1/`."
  - Behavior: Validates HTTPS `--base-url` (default `https://templates.kitecode.dev/v1`, unless `allowHttp: true`), delegates catalog/mod/preview generation to `buildTemplateCatalog(...)`, verifies every template and mod `downloadUrl` and `previewImageUrl` / `previewImages` maps to an emitted file in `outDir` with matching SHA-256, writes deterministic sorted `manifest.json` (`schemaVersion: 1`, `channel: 'public'`, `baseUrl`, `generatedAt`, `counts`, `totalBytes`, `files`), writes Cloudflare Pages `_headers` (unless `--no-headers`), and registers `"templates:export-cdn"` in `package.json`.
  - Checks: `npm run verify:quality:test`, `npm run verify:templates`.

- **S4 — Release & CDN Documentation (`docs/RELEASING.md`)**:
  - Verbatim:
    > "implementar soporte de canal dual en `scripts/release.mjs` + `docs/RELEASING.md`"
  - Behavior: `docs/RELEASING.md` documents `--channel local` vs `--channel public`, `KITE_PUBLIC_UPDATER_ENDPOINT`, `KITE_PUBLIC_ASSET_BASE_URL`, temporary `--config` override protecting `src-tauri/tauri.conf.json`, signature verification, and `npm run templates:export-cdn` publishing under `templates.kitecode.dev/v1/`.
  - Checks: `node .kite/sanitizer/audit-references.mjs --check`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 5 (release scripts and updater feed configuration)`, route: `inline`): Implement `scripts/release-channel.mjs` and wire dual-channel support, temporary `--config` override cleanup, and `.sig` verification into `scripts/release.mjs`.
- [x] **T2** (`S3`, Risk: `item 5 (template CDN bundle export and package.json script)`, route: `inline`): Implement `scripts/templates/export-cdn-bundle.mjs` with integrity verification, `manifest.json`, `_headers`, and `package.json` `"templates:export-cdn"` script.
- [x] **T3** (`S4`, Risk: `item 5 (release documentation)`, route: `inline`): Update `docs/RELEASING.md` with `--channel local`/`public` and CDN bundle export instructions.
- [x] **T4** (`S1`, `S2`, `S3`, `S4`, Risk: `item 5 (release and CDN pipeline tests and quality gates)`, route: `inline`): Add `node:test` coverage in `scripts/quality/quality.test.mjs`, run all verification commands, and close ODD tasks.

## Log

- **L1 (2026-12-09)**:
  > "Crear un ODD limpio y acotado e implementar soporte de canal dual en `scripts/release.mjs` + `docs/RELEASING.md`: `--channel local` (comportamiento actual `127.0.0.1:9101` intacto para desarrollo diario), `--channel public` (lee `KITE_PUBLIC_UPDATER_ENDPOINT` HTTPS, genera override Tauri de build que elimina `dangerousInsecureTransportProtocol` y apunta al endpoint HTTPS real, empaqueta y verifica firma sin romper el `tauri.conf.json` local de dev). Agregar script `scripts/templates/export-cdn-bundle.mjs` (con tests en `scripts/quality/quality.test.mjs`) que empaqueta `template-packs/dist/` (catálogos, packs JSON y manifiesto de hashes) listo para subir a Cloudflare Pages/R2 o GitHub Releases bajo `templates.kitecode.dev/v1/`."
- **L2 (2026-12-09 — Verification & Closeout)**:
  - Added `extractReleaseBumpArg(argv)` in `scripts/release-channel.mjs` and wired into `scripts/release.mjs` so space-separated flags (`--channel public minor`, `--channel public`) resolve version bumps cleanly.
  - `npm run verify:quality:test` -> PASS (30/30 tests, 0 failed).
  - `npm run verify:templates` -> PASS (zero optional template archives or packs in `public/`, `dist/`, `src-tauri/tauri.conf.json`).
  - `node scripts/quality/verify-design.mjs --files scripts/release.mjs scripts/release-channel.mjs scripts/templates/export-cdn-bundle.mjs` -> PASS (0 errors, 0 warnings).
  - `audit-references.mjs --check` -> PASS (`[AUDIT CLEAN]`, 176 files scanned, zero reference leaks).
  - `npm run verify:gate -- --tier large --spec topbar-popovers --spec settings-tasks` -> `VERDICT: PASS` + Lane 4 Verifier `APPROVE` (confirmed `src-tauri/tauri.conf.json` untouched).
  - `Risk: item 5 (release scripts, updater feed configuration, and template CDN export)`.
