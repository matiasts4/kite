# Code Signing Policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Scope

This policy governs official Windows Authenticode code signing for open-source projects published under the **Kite** brand (`Apache-2.0`):

1. **`kite-ctx`** ([`matiasts4/kite-ctx`](https://github.com/matiasts4/kite-ctx)) — Standalone zero-ML Rust + SQLite context optimization CLI (`kite-ctx.exe`).
2. **Kite Code Desktop** ([`matiasts4/kite`](https://github.com/matiasts4/kite)) — Native Windows desktop application (`kite-code.exe`, NSIS installer, and companion `kite.exe` CLI) once public GitHub Actions builds are self-contained.

## Team Roles and Governance

- **Committers and Reviewers:** Matias (`@matiasts4`) is the sole repository maintainer. External contributions arrive via Pull Requests and are reviewed before merging into `main`.
- **Approvers:** Matias (`@matiasts4`) manually reviews and approves every SignPath signing request before signed artifacts are published.
- **Account Security:** Multi-factor authentication (2FA/MFA) is required on both GitHub and SignPath accounts.

## Build Provenance

- Signed releases are compiled exclusively on public GitHub-hosted `windows-latest` runners from tagged commits on `main`, never on local developer workstations.
- Unsigned binaries are staged via `actions/upload-artifact@v4`, submitted to SignPath via `signpath/github-action-submit-signing-request@v3`, and verified with PowerShell `Get-AuthenticodeSignature` (valid chain + RFC 3161 timestamp) before publishing with `.sha256` checksums.
- All first-party Windows executables (`kite-code.exe`, `kite.exe`, `kite-ctx.exe`) embed native PE `VS_VERSION_INFO` metadata and `asInvoker` manifests.

## Privacy Policy

Kite Code and `kite-ctx` are local-first developer tools:

- **Zero Telemetry:** Neither Kite Code nor `kite-ctx` collects analytics, usage tracking, or crash telemetry.
- **Local-First Storage:** Workspaces, threads, memories, CCR stores, and encrypted provider keys stay strictly on the user's machine.
- **Explicit Network Traffic Only:** Outbound network calls occur only when configured or requested by the user (AI model providers chosen by the user, optional remote LAN/Tailscale pairing, optional template CDN downloads, or explicit update checks against GitHub Releases).
