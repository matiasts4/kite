# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Kite Code**, please report it responsibly rather than opening a public issue with exploit details.

- **Preferred channel:** Use GitHub Private Vulnerability Reporting ("Security" -> "Report a vulnerability") on this repository once public, or contact the maintainers directly through the repository's published security contact.
- **What to include:**
  - Affected component/file and version or commit SHA.
  - Trust boundary crossed (attacker capability, entry point, missing/broken control, affected resource).
  - Minimal, safe reproduction steps or unit test.
  - Suggested remediation, if available.
- **Response targets:** We aim to acknowledge reports within 72 hours and provide a triage update or remediation timeline within 7 days.

## Supported Scope

Security fixes target the current release line of:
- Kite Code Desktop (`src/`, `src-tauri/`)
- Workspace crates (`src-tauri/crates/*`, `crates/*`)
- Official plugins, template tooling, and CLI (`kite`, `kite-ctx`)

See [`THREAT-MODEL.md`](THREAT-MODEL.md) for documented trust boundaries, security invariants, and out-of-scope self-impact scenarios.

## Security Practices

- **No committed secrets:** Never commit `.env`, `.key`, `.pem`, `.pfx`, `.p12`, `.sig`, or runtime SQLite databases.
- **Static & runtime verification:** Changes touching IPC, auth, storage, or agent safety gates must include regression tests and pass `npm run verify:ipc`, `npm run verify:design`, and `npm run verify:agent-contracts`.
- **Encrypted local credentials:** Provider keys in `kite.sqlite` use authenticated encryption (`AES-256-GCM`) with OS-protected key material; never store plaintext API keys in `localStorage` or logs.
- **Code signing and provenance:** See [`docs/CODE_SIGNING_POLICY.md`](docs/CODE_SIGNING_POLICY.md) for our Windows Authenticode signing policy (SignPath Foundation OSS) and Privacy Policy.
