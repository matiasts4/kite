# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **`kite-ctx`**, please report it responsibly rather than opening a public issue with exploit details.

- **Preferred channel:** Use GitHub Private Vulnerability Reporting (**Security -> Report a vulnerability**) on [`matiasts4/kite-ctx`](https://github.com/matiasts4/kite-ctx/security).
- **What to include:**
  - Affected crate/file and release tag or commit SHA.
  - Minimal, safe reproduction steps or failing unit test.
  - Expected vs. observed security boundary behavior.
- **Response targets:** We aim to acknowledge reports within 72 hours and provide a triage update or remediation plan within 7 days.

## Supported Scope

Security fixes target the current release line of:
- Pure-Rust workspace crates (`crates/kite-ctx`, `crates/kite-ctx-cli`, `crates/kite-cli-core`, `crates/kite-exec`, `crates/kite-graph`)
- Official installation scripts (`install.ps1`, `install.sh`), Homebrew formula, npm wrapper, and Claude Code plugin bundle

## Code Signing and Provenance

See [`CODE_SIGNING_POLICY.md`](CODE_SIGNING_POLICY.md) for our Windows Authenticode signing policy, SignPath Foundation attribution, build provenance guarantees, and Privacy Policy.
