# Code Signing Policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Purpose

This document describes how official Windows release binaries of **`kite-ctx`** (`matiasts4/kite-ctx`) are built, verified, and signed with Windows Authenticode certificates, as well as the privacy guarantees of the signed software.

## Team Roles and Governance

- **Committers and Reviewers:** Matias (`@matiasts4`) is the sole repository maintainer. All external contributions are submitted through Pull Requests and reviewed before merging into `main`.
- **Approvers:** Matias (`@matiasts4`) manually reviews and approves every SignPath signing request before signed artifacts are published to GitHub Releases.
- **Account Security:** Multi-factor authentication (2FA/MFA) is enforced on both GitHub and SignPath accounts for all maintainers and approvers.

## Build Provenance and Release Scope

1. **Public CI-Only Builds:** Official signed Windows binaries are compiled exclusively on GitHub-hosted `windows-latest` runners via [`.github/workflows/release.yml`](.github/workflows/release.yml) from tagged commits on `main`. Local developer builds are never submitted for SignPath signing.
2. **Trusted Build System Verification:** Unsigned build output (`kite-ctx.exe`) is uploaded via `actions/upload-artifact@v4` and submitted to SignPath through `signpath/github-action-submit-signing-request@v3` so SignPath independently verifies repository, commit, workflow, and build origin metadata.
3. **Signed Artifacts:** Only first-party Windows executables built directly from this Apache-2.0 repository (`crates/kite-ctx-cli` -> `kite-ctx.exe`, `x86_64-pc-windows-msvc`) are submitted for signing, using [`signpath/artifact-configuration.xml`](signpath/artifact-configuration.xml).
4. **Executable Metadata and Verification:** Every Windows binary embeds native PE `VS_VERSION_INFO` metadata (`CompanyName: Kite Code`, `ProductName: kite-ctx`, `OriginalFilename: kite-ctx.exe`) and an `asInvoker` application manifest. Signed releases are verified in CI via PowerShell `Get-AuthenticodeSignature` (`Status == Valid` + RFC 3161 timestamp) and published with fresh `.sha256` checksums.

### Verifying a Downloaded Windows Binary

```powershell
# Verify SHA-256 archive checksum
Get-FileHash -Algorithm SHA256 .\kite-ctx-x86_64-pc-windows-msvc.zip

# Verify Windows Authenticode signature on the extracted executable
Get-AuthenticodeSignature .\kite-ctx.exe | Format-List Status, SignerCertificate, TimeStamperCertificate
```

## Privacy Policy

`kite-ctx` is a local-first, offline-capable command-line tool and stdio MCP server backed by local SQLite WAL files.

- **Zero Telemetry or Tracking:** `kite-ctx` does not collect, store remotely, or transmit analytics, telemetry, crash reports, usage metrics, or personal data.
- **No Background Network Calls:** During normal CLI, hook, and stdio MCP operation, `kite-ctx` makes zero outbound network connections. Outbound HTTPS requests occur only when explicitly invoked by the user (for example, the `web-fetch` subcommand or the standalone installer scripts downloading release archives from GitHub Releases).
- **Local Data Ownership:** All CCR spillover stores, read caches, and local indexes remain strictly on the user's machine under local user directories and can be inspected or deleted at any time.
