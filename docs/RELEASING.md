# Releasing & Updates

## Publish an Update (1 Command)

```bash
npm run release -- patch            # or minor | major | x.y.z
npm run release:dry                 # dry run: builds & signs, restores version, does not publish
```

The pipeline runs: checks/tests -> version bump (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`) -> signed Windows NSIS build of Kite Code -> copies artifacts to `feed/studio/` + `latest.json` -> starts the local feed server (`http://127.0.0.1:9101`) if not running -> verifies the feed. If any step fails, versions are restored automatically. Local channel mode does not modify git.

---

## Verification During Build / Release

- Desktop CDP E2E tests and visual review run **once at ODD closeout** (Tier 2 or Tier 3 per [`.agents/skills/kite-delivery-loop/SKILL.md`](../.agents/skills/kite-delivery-loop/SKILL.md)), not on every routine patch package.
- During build/release (`npm run release`, `npm run release:fast`, `npm run build:installer`), `scripts/release.mjs` runs `verify:ipc` (~1 s) + unit tests (`npm test`, or `verify:ipc` + `tsc --noEmit` in parallel + static Vitest resolution with `--fast`, or `--skip-tests` if tests already passed with zero subsequent edits) + `tauri build --features custom-protocol` (with `CARGO_PROFILE_RELEASE_INCREMENTAL=true` on `--channel local` unless `--no-incremental`), syncs `feed/marketplace` pruning orphans, and compiles the companion `kite.exe` binary from the standalone `kite-cli` crate (`cargo build --release -p kite-cli --bin kite`, optional `--no-kite-cli`).
- For rapid local executable iterations without re-running the NSIS installer, run `npm run update:fast` (`update-and-launch.ps1 -Fast`).
- Reserve `npm run verify:gate -- --profile full` for manual milestone or pre-major audits.

---

## In-App Update Discovery

- Checks automatically 8 seconds after startup (release builds only) and manually via the sidebar **Check for updates** action.
- Errors are classified (`network`, `signature`, `feed-not-found`, `no-asset`, `permissions`, `installer`, `unknown`) with diagnostic details and "Copy diagnostics"; full traces are written to `app.log`.
- Override the update feed without recompiling via the `KITE_UPDATE_URL` environment variable.

---

## Release Channels (`--channel local` vs `--channel public`)

`scripts/release.mjs` supports two channels without mutating `src-tauri/tauri.conf.json` on disk:

- **`--channel local` (default):** Preserves daily local development against `http://127.0.0.1:9101`, copies artifacts into `feed/studio/`, and syncs `kite.exe`.
- **`--channel public`:** Produces a signed build for public HTTPS distribution:
  - Requires `KITE_PUBLIC_UPDATER_ENDPOINT` (or `--public-endpoint=https://...`), strictly validated as a public `https://` URL (rejects `http://`, `localhost`, `127.0.0.1`, and `::1`).
  - Resolves the download asset base URL from `KITE_PUBLIC_ASSET_BASE_URL` (or `--public-asset-base=https://...`), GitHub Releases when `--github` is passed, or the HTTPS parent directory of `KITE_PUBLIC_UPDATER_ENDPOINT` when it ends in `.json`.
  - Injects a temporary `--config` override into `npx tauri build` setting `plugins.updater.endpoints` to the public endpoint and `dangerousInsecureTransportProtocol: false`, cleaning up the temp file in `finally` so `src-tauri/tauri.conf.json` remains untouched.
  - Verifies that the generated `.sig` file is non-empty valid base64 before emitting `latest.json`.
  - Without `--github`, writes the installer, `.sig`, `latest.json`, `studio-latest.json`, and `channel-summary.json` into `releases/v<version>/` without starting the local feed server or touching `feed/studio/`.

### Public Release Examples

To an HTTPS CDN / bucket:

```bash
KITE_PUBLIC_UPDATER_ENDPOINT=https://releases.kitecode.dev/studio/latest.json \
KITE_PUBLIC_ASSET_BASE_URL=https://releases.kitecode.dev/studio/v0.1.165 \
npm run release -- patch --channel=public
```

To GitHub Releases (`matiasts4/kite`):

```bash
KITE_PUBLIC_UPDATER_ENDPOINT=https://github.com/matiasts4/kite/releases/latest/download/latest.json \
npm run release -- patch --channel=public --github
```

---

## Exporting Template Packs to CDN (`templates.kitecode.dev/v1/`)

Generate the static CDN bundle for template packs, region mods, and previews:

```bash
npm run templates:export-cdn
```

By default this targets `--base-url=https://templates.kitecode.dev/v1` and writes to `template-packs/dist/` (gitignored):

- Reuses `build-template-catalog.mjs` to emit `catalog.json`, `mods-catalog.json`, `packs/*.json`, `mods/*.json`, and `previews/**/*` with absolute HTTPS URLs.
- Verifies that every `downloadUrl` and `previewImageUrl` resolves to an emitted file whose SHA-256 matches catalog metadata.
- Emits deterministic `manifest.json` (`schemaVersion`, `counts`, `totalBytes`, per-file `sha256`) and Cloudflare Pages-compatible `_headers` (CORS `*` and `Cache-Control`). Use `--no-headers` to omit `_headers` or `--strict-previews` to require every preview asset.
- Deploy `template-packs/dist/` to Cloudflare Pages/R2 or GitHub Releases under `https://templates.kitecode.dev/v1/`.

---

## Publishing to GitHub (`matiasts4/kite`)

1. Ensure `origin` points to `https://github.com/matiasts4/kite`.
2. Set `KITE_PUBLIC_UPDATER_ENDPOINT=https://github.com/matiasts4/kite/releases/latest/download/latest.json`.
3. Run `npm run release -- patch --channel=public --github` (or pass `--allow-unsigned-public` explicitly when publishing an unsigned preview build while Authenticode signing is not configured).
4. Verify the published GitHub Release contains the installer `.exe`, `.sha256`, `.sig`, and `latest.json` (`https://github.com/matiasts4/kite/releases/latest/download/latest.json` returns HTTP `200`).

### Public Release Cadence & Automatic Website Sync

- Do not force a full installer build on every minor or docs-only push to `main`.
- Whenever user-facing fixes, features, or milestones are pushed to public `main`, compare `origin/main` against the latest published GitHub Release tag (`git describe --tags --abbrev=0 origin/main`) and keep a pending public release reminder visible until the next installer is published.
- Never host desktop installers or standalone archives directly on `kitecode.dev`. The website links directly to GitHub `/releases`, so publishing a new GitHub Release updates public download destinations automatically with zero web edits.

---

## Updater Signing Key (Minisign)

Stored at `~/.tauri/kite.key` (unencrypted). **Keep an offline backup:** without this key, installed desktop apps cannot verify future updates.

> **Important:** Minisign only authenticates `latest.json` inside the Tauri updater; Windows SmartScreen and Microsoft Defender do **not** treat it as a publisher signature. Public Windows distribution requires **Authenticode** code signing (below).

---

## Windows Authenticode Signing (SmartScreen & Antivirus)

`scripts/release.mjs` and `scripts/release-signing.mjs` inject `bundle.windows.signCommand` via a temporary `--config` override (never mutating `src-tauri/tauri.conf.json` or writing passwords to disk), sign `kite-code.exe`, the NSIS installer, and `kite.exe`, and verify every signature with `Get-AuthenticodeSignature`.

On Windows `--channel public`, releases **abort by default** if no Authenticode backend is configured (pass `--allow-unsigned-public` explicitly for internal unsigned dry runs).

### Supported Backends

0. **SignPath Foundation OSS (`$0` via GitHub Actions — default public strategy):** See [`docs/CODE_SIGNING_POLICY.md`](CODE_SIGNING_POLICY.md). Standalone `kite-ctx` builds and signs on `windows-latest` via `signpath/github-action-submit-signing-request@v3` once `SIGNPATH_ORGANIZATION_ID` (repo variable) and `SIGNPATH_API_TOKEN` (repo secret) are configured.
1. **Custom sign command** (`KITE_WIN_SIGN_COMMAND` or `--sign-command="..."`): must include `%1`, which Tauri substitutes with each binary path.
2. **Microsoft Trusted Signing (recommended for public launches)** — immediate SmartScreen reputation with RFC 3161 timestamping (`http://timestamp.acs.microsoft.com`):
   ```powershell
   $env:KITE_TRUSTED_SIGNING_ENDPOINT = "https://eus.codesigning.azure.net"
   $env:KITE_TRUSTED_SIGNING_ACCOUNT  = "<your-trusted-signing-account>"
   $env:KITE_TRUSTED_SIGNING_PROFILE  = "<your-public-trust-profile>"
   # Optional if Azure.CodeSigning.Dlib.dll is outside standard ClientTools/NuGet paths:
   # $env:KITE_TRUSTED_SIGNING_DLIB   = "C:\path\to\Azure.CodeSigning.Dlib.dll"
   npm run release -- patch --channel=public
   ```
3. **Windows Certificate Store (EV/OV/HSM)** — SHA-256 + RFC 3161 timestamp (`http://timestamp.digicert.com` by default; override with `KITE_WIN_TIMESTAMP_URL`):
   ```powershell
   $env:KITE_WIN_CERT_THUMBPRINT = "<SHA1-or-SHA256-hex>"
   # Optional if stored in LocalMachine:
   # $env:KITE_WIN_CERT_MACHINE_STORE = "1"
   ```
4. **PFX / PKCS#12 Certificate**:
   ```powershell
   $env:KITE_WIN_PFX_PATH     = "C:\secure\path\kite-signing.pfx"
   $env:KITE_WIN_PFX_PASSWORD = "<secret>" # env-only, never written to temp files
   ```

---

## Pre-Release Windows Defender Verification (`verify:defender`)

Before syncing or publishing Windows binaries, the pipeline runs `MpCmdRun.exe -Scan -ScanType 3 -DisableRemediation` on `kite-code.exe`, `kite.exe`, and the newest NSIS installer to catch ML false positives (`Bearfoos!ml`, `Wacatac!ml`, etc.) before release:

```bash
npm run verify:defender
node scripts/quality/verify-defender.mjs --strict --json
```

`scripts/release.mjs` runs this automatically unless `--skip-av-scan` is passed.

### If a False Positive Recurs on a Public Release

1. Confirm all `.exe` artifacts carry valid Authenticode signatures (`node scripts/release-signing.mjs --verify-file <path.exe>`).
2. Submit the signed binary or installer via [Microsoft Security Intelligence — Submit a file for malware analysis](https://www.microsoft.com/en-us/wdsi/filesubmission) selecting **Software developer** and noting that the artifact is a signed false positive.

---

## First-Time Install

Install one build containing the updater manually once; subsequent updates are handled automatically in-app.
