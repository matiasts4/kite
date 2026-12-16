# Windows AV Hygiene, PE Manifests & Authenticode Signing Pipeline

Objective: Eliminate the Windows Defender ML false positive (`Trojan:Win32/Bearfoos.B!ml`) on `kite.exe`, embed complete Windows PE identity & `asInvoker` application manifests on shipped Windows binaries, add an automated pre-release `MpCmdRun` Defender scan gate, and wire first-class Windows Authenticode code signing (Microsoft Trusted Signing, PFX/cert store, or custom sign command) into the dual-channel release pipeline without breaking local unsigned dev workflows.
Branch: feat/linux-port-and-remote-nodes. Test runner: `npm run verify:defender`, `npm run verify:quality:test`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite`, `node scripts/quality/verify-design.mjs`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier micro`.
Agent Impact: none — no changes to agent MCP tool schemas, `agent_mind/` prompt compilation, tool policies, routines, ESTOP, or core agent skills.
Does not change protected zones (`TitleBar.tsx` mode switcher, local `src-tauri/tauri.conf.json` updater feed).

## Specs

- **S1 — Root-Cause Resolution of `kite.exe` Windows Defender False Positive (`Trojan:Win32/Bearfoos.B!ml`)**:
  - Verbatim:
    > "Eh, mira, recientemente Windows está bloqueando o dándome notificaciones de que nuestra aplicación eh, la clasificó como caballo de Troya o muchas cosas de ese estilo. Eh, la verdad es que tenemos que llegar a corregir esto claramente, porque bueno. En mi caso no me molesta que me lo vaya detectando ni nada, pero si es que lo vamos a ofrecer al público, no puede, no puede estar clasificándose como virus o algo así, entonces hay que identificar esto."
    > "Okay, bueno, la idea sería ir corrigiendo todas estas cosas, así que bueno, creo que continúa prácticamente con todo. Eh, como dije, la idea es eh, ¿quién, bueno, quién no tiene estos avisos ni nada? Porque bueno, no somos una aplicación, dañina ni nada."
  - Observed RED baseline (`2026-12-16`):
    - `MpCmdRun.exe -Scan -ScanType 3 -File src-tauri\target\release\kite.exe -DisableRemediation` -> `ExitCode=2` (`Trojan:Win32/Bearfoos.B!ml`).
    - Windows Defender Event Log (`1116`) flagged `%APPDATA%\Kite Code\bin\kite.exe` as `Trojan:Win32/Bearfoos.A!ml` and `Trojan:Win32/Bearfoos.B!ml` starting `2026-12-16 11:26:18` and quarantined it.
    - `kite-code.exe` and `Kite Code_0.1.138_x64-setup.exe` passed clean (`ExitCode=0`).
  - Behavior: Isolate the exact static PE/build/resource cause of `Bearfoos.B!ml` on `kite.exe`, apply a clean structural fix preserving full `kite` CLI and `kite-exec` functionality, verify fresh release builds of `kite.exe` and `kite-code.exe` pass `MpCmdRun.exe` with `0 threats` (`ExitCode=0`), and resync the clean `kite.exe` binary to installed local/roaming locations.
  - Checks: `npm run verify:defender`, `cargo build --manifest-path src-tauri/Cargo.toml --release --features custom-protocol --bin kite`, `kite.exe ctx --help`.

- **S2 — Complete Windows PE Metadata & `asInvoker` Application Manifest (`src-tauri/build.rs`)**:
  - Behavior: Configure `tauri_build::WindowsAttributes` in `src-tauri/build.rs` with an explicit Windows application manifest declaring `<trustInfo><security><requestedExecutionLevel level="asInvoker" uiAccess="false"/></security></trustInfo>`, `<compatibility>` Windows 10/11 OS GUIDs, `<windowsSettings>` UTF-8 `activeCodePage` / `longPathAware`, and `Common-Controls` v6, while preserving existing icon/dev overrides. Ensure `kite.exe` carries clean PE identity metadata (`ProductName`, `FileDescription`, `CompanyName`, `OriginalFilename`, `LegalCopyright`, `asInvoker` manifest) rather than bare/ambiguous unsigned PE characteristics.
  - Checks: PowerShell `Get-Item` `VersionInfo` + embedded manifest inspection on release `kite.exe` and `kite-code.exe`; `cargo check --manifest-path src-tauri/Cargo.toml --bins`.

- **S3 — Automated Pre-Release Windows Defender Gate (`scripts/quality/verify-defender.mjs`)**:
  - Behavior: Add `scripts/quality/verify-defender.mjs` (registered as `npm run verify:defender` in `package.json`) using `windowsHide: true` to scan built release executables (`kite-code.exe`, `kite.exe`, and latest NSIS `*setup*.exe`, or explicit `--files`) via `MpCmdRun.exe -Scan -ScanType 3 -DisableRemediation`. Parse detected threats and fail with non-zero exit code if any binary is flagged. Gracefully skip on non-Windows platforms or when Defender CLI is absent (`--strict` forces failure if scanner unavailable). Wire into `scripts/release.mjs` after building the NSIS bundle and `kite.exe` (skippable only with explicit `--skip-av-scan`).
  - Checks: `npm run verify:defender`, `npm run verify:quality:test` (unit tests for `MpCmdRun` output parsing, target discovery, and skip/fail behavior).

- **S4 — Windows Authenticode Code Signing Pipeline (`scripts/release-signing.mjs`, `scripts/release-channel.mjs`, `scripts/release.mjs`)**:
  - Behavior: Add `scripts/release-signing.mjs` resolving Windows Authenticode signing from environment variables or CLI options without mutating `src-tauri/tauri.conf.json`:
    1. **Microsoft Trusted Signing** (`KITE_TRUSTED_SIGNING_ENDPOINT`, `KITE_TRUSTED_SIGNING_ACCOUNT`, `KITE_TRUSTED_SIGNING_PROFILE`, optional `KITE_TRUSTED_SIGNING_DLIB`, `KITE_WIN_TIMESTAMP_URL` defaulting to `http://timestamp.acs.microsoft.com`).
    2. **Local Certificate Store / PFX** (`KITE_WIN_CERT_THUMBPRINT` or `KITE_WIN_PFX_PATH` + `KITE_WIN_PFX_PASSWORD`, RFC 3161 SHA-256 timestamping defaulting to `http://timestamp.digicert.com`).
    3. **Custom Command** (`KITE_WIN_SIGN_COMMAND`, supporting `%1` target placeholder).
  - Inject `bundle.windows.signCommand` into the temporary Tauri v2 `--config` override built by `buildTauriBuildOverrideConfig(...)` so Tauri automatically signs `kite-code.exe` and the NSIS installer. Sign `kite.exe` directly after compiling it and verify Authenticode signatures on produced `.exe` binaries (`verifyAuthenticodeSignature`) when signing is enabled.
  - On `--channel public`, fail fast when no Windows Authenticode signing backend is configured unless `--allow-unsigned-public` is explicitly passed (never silently ship an unsigned public Windows installer).
  - Checks: `npm run verify:quality:test` (unit tests covering all 3 signing backends, Tauri `--config` override merging, public-channel unsigned guard, and Authenticode verification parser).

- **S5 — Public Windows Trust & Signing Documentation (`docs/RELEASING.md`)**:
  - Behavior: Update `docs/RELEASING.md` with clear, production-ready instructions for Microsoft Trusted Signing, PFX/Cert Store/custom `signCommand`, `--allow-unsigned-public` safety guard, `npm run verify:defender`, and Microsoft Security Intelligence developer false-positive submission.
  - Checks: `node .kite/sanitizer/audit-references.mjs --check`, `node scripts/quality/verify-design.mjs`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 5 (Rust release build / Windows binary packaging)`, route: `inline`): Probe and isolate the exact trigger behind `Trojan:Win32/Bearfoos.B!ml` on `src-tauri/target/release/kite.exe` using `MpCmdRun.exe -DisableRemediation`, implement the root-cause fix, and verify `ExitCode=0` on fresh release `kite.exe`.
- [x] **T2** (`S2`, Risk: `item 5 (Windows PE manifest and build.rs resource linking)`, route: `inline`): Upgrade Windows PE manifest (`asInvoker`, Win10/11 compatibility, UTF-8) and `VS_VERSION_INFO` metadata in `src-tauri/build.rs` (and `kite` CLI binary metadata if separated), verifying both `kite-code.exe` and `kite.exe` build cleanly and pass `MpCmdRun.exe`.
- [x] **T3** (`S3`, Risk: `item 5 (release quality gate and Windows subprocess hygiene)`, route: `inline`): Implement `scripts/quality/verify-defender.mjs`, register `npm run verify:defender`, integrate into `scripts/release.mjs`, and add unit tests in `scripts/quality/quality.test.mjs`.
- [x] **T4** (`S4`, Risk: `item 2 (signing secrets handling), item 5 (release signing & public channel guard)`, route: `inline`): Implement `scripts/release-signing.mjs`, integrate Authenticode override & signing verification into `scripts/release-channel.mjs` and `scripts/release.mjs`, and add full `node:test` coverage in `scripts/quality/quality.test.mjs`.
- [x] **T5** (`S1`, `S2`, `S3`, `S4`, `S5`, Risk: `item 5 (public release documentation and end-to-end verification)`, route: `inline`): Update `docs/RELEASING.md`, resync clean `kite.exe` to local/roaming dirs, run full verification (`verify:defender`, `verify:quality:test`, `verify:design`, `audit-references`, `verify:gate -- --tier micro`, `cargo test`), and close ODD.

## Log

- **L1 (2026-12-16)**:
  > "Eh, mira, recientemente Windows está bloqueando o dándome notificaciones de que nuestra aplicación eh, la clasificó como caballo de Troya o muchas cosas de ese estilo. Eh, la verdad es que tenemos que llegar a corregir esto claramente, porque bueno. En mi caso no me molesta que me lo vaya detectando ni nada, pero si es que lo vamos a ofrecer al público, no puede, no puede estar clasificándose como virus o algo así, entonces hay que identificar esto."
  > "Okay, bueno, la idea sería ir corrigiendo todas estas cosas, así que bueno, creo que continúa prácticamente con todo. Eh, como dije, la idea es eh, ¿quién, bueno, quién no tiene estos avisos ni nada? Porque bueno, no somos una aplicación, dañina ni nada."
- **L2 (2026-12-16 — Forensic RED Baseline)**:
  - Defender Operational Log (`Event ID 1116`) & `Get-MpThreatDetection` confirmed zero Kite detections prior to `2026-12-16 11:26:18`.
  - Starting `11:26:18`, Defender flagged `%APPDATA%\Kite Code\bin\kite.exe` as `Trojan:Win32/Bearfoos.A!ml` and `Trojan:Win32/Bearfoos.B!ml` (quarantined).
  - Live `MpCmdRun.exe -Scan -ScanType 3 -DisableRemediation` baseline:
    - `src-tauri\target\release\kite.exe`: `ExitCode=2` (`Trojan:Win32/Bearfoos.B!ml`).
    - `%LOCALAPPDATA%\Kite Code\kite.exe`: `ExitCode=2` (`Trojan:Win32/Bearfoos.B!ml`).
    - `%APPDATA%\Kite Code\kite.exe`: `ExitCode=2` (`Trojan:Win32/Bearfoos.B!ml`).
    - `src-tauri\target\release\kite-code.exe`: `ExitCode=0` (clean).
    - `src-tauri\target\release\bundle\nsis\Kite Code_0.1.138_x64-setup.exe`: `ExitCode=0` (clean).
    - `src-tauri\target\debug\kite.exe` (v0.1.136, pre-`6442d28`/`b3f6277`): `ExitCode=0` (clean).
- **L3 (2026-12-16 — Verification & Closeout)**:
  - Root cause confirmed & fixed: adding explicit Windows application manifest (`src-tauri/windows-app-manifest.xml`: `<trustInfo>` `asInvoker`, Windows 10/11 `<compatibility>`, `<longPathAware>`, `Common-Controls` v6) via `tauri_build::WindowsAttributes` in `src-tauri/build.rs` plus `bundle.publisher` ("Kite Code") and `bundle.copyright` ("Copyright © 2026 Kite Code") in `src-tauri/tauri.conf.json` resolved `Trojan:Win32/Bearfoos.B!ml` on fresh release `kite.exe` (`SHA-256: FA45D73804F7157DC27CDA4E528592F2F69A1108E26FB58056C84765CF5060DF`).
  - Synced clean `kite.exe` to `%LOCALAPPDATA%\Kite Code\kite.exe`, `%APPDATA%\Kite Code\kite.exe`, and `%APPDATA%\Kite Code\bin\kite.exe`; verified live execution (`ctx --help`, `harness --help`, `dispatch --help`, plus `kite-ctx` pre-tool hook) with `NEW_ALERTS_SINCE_T0=0` and `RECENT_DEFENDER_ALERTS_4M=0`.
  - Observed passing verification commands:
    - `cargo build --manifest-path src-tauri/Cargo.toml --release --features custom-protocol --bin kite` -> Exit 0.
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins` -> Exit 0.
    - `node scripts/quality/verify-defender.mjs --strict` -> Exit 0 (`kite.exe`, `kite-code.exe`, `Kite Code_0.1.138_x64-setup.exe` all CLEAN).
    - `node scripts/release-signing.mjs --verify-file src-tauri/target/release/kite.exe` -> Exit 1 (`NotSigned`); `--verify-file C:\Windows\System32\cmd.exe` -> Exit 0 (`Valid`, timestamped).
    - `npm run verify:quality:test` -> 44/44 PASS (0 failed).
    - `node scripts/quality/verify-design.mjs --files scripts/release.mjs scripts/release-channel.mjs scripts/release-signing.mjs scripts/quality/verify-defender.mjs scripts/quality/quality.test.mjs src-tauri/build.rs` -> 0 errors, 0 warnings (`PASS`).
    - `node scripts/quality/verify-ipc.mjs` -> `PASS`.
    - `node .kite/sanitizer/audit-references.mjs --check` -> `[AUDIT CLEAN]` (274 files, 0 leaks).
  - `Risk: item 2 (signing secrets stay env-only via wrapper, never written to disk), item 5 (Windows PE manifest, build.rs, release signing & Defender gate)`.
