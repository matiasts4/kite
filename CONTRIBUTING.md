# Contributing to Kite Code

Thank you for your interest in contributing to **Kite Code** and its companion pure-Rust context engine **[`kite-ctx`](https://github.com/matiasts4/kite-ctx)**.

---

## Repository Layout

| Path | Ownership |
| :--- | :--- |
| `src/` | React 18 + TypeScript + Vite desktop frontend |
| `src-tauri/src/` | Rust / Tauri 2 desktop backend (`chat`, `acp`, `agent_mind`, `dispatch`, `persist`, `terminal`) |
| `src-tauri/crates/kite-ctx/` | Standalone zero-Tauri pure-Rust context optimization crate |
| `src-tauri/crates/kite-graph/` | Pure-Rust Tree-Sitter semantic code graph crate |
| `src-tauri/crates/kite-ctx-cli/` | Standalone `kite-ctx` CLI and compact MCP server binary |
| `src-tauri/crates/kite-cli/` | Companion `kite` CLI binary |
| `packages/kite-ctx/` | Standalone `kite-ctx` distribution scripts, Formula, npm wrapper, and plugin manifests |
| `docs/` | Public technical architecture, benchmarks, release workflow, and protocol docs |
| `scripts/quality/` | Automated IPC, design-token, agent-contract, and security/hygiene gates |

---

## Platform Focus

- **Kite Code Desktop (Wave 1):** Actively built and verified on **Windows 10 / 11 (x64)** with WebView2 and ConPTY. Linux and macOS desktop support are planned roadmap tracks — issues and incremental portability PRs are welcome.
- **Standalone `kite-ctx`:** Pure-Rust CLI with zero Tauri dependencies, targeting Windows, macOS, and Linux.

---

## Local Development

### Prerequisites

- **Node.js** `>= 20` and `npm`
- **Rust** stable toolchain (`rustup`, `cargo`)
- **Windows desktop builds:** Visual Studio C++ Build Tools and Microsoft Edge WebView2 Runtime

> **Note on sibling workspaces:** The desktop app (`package.json` and `src-tauri/Cargo.toml`) currently references local sibling workspaces for `@canto-ui/*` (`../canto-ui`) and `kite-space-core` (`../../kite-space`) ahead of their standalone Wave 2 package releases. Standalone `kite-ctx` crates (`kite-exec`, `kite-graph`, `kite-ctx`, `kite-cli-core`, `kite-ctx-cli`) have zero external workspace dependencies and can be exported and checked directly:
>
> ```bash
> node scripts/release/export-kite-ctx-standalone.mjs --out .kite/diagnostics/kite-ctx-export --check-build
> ```

---

## Pull Request Guidelines

1. **Keep changes focused:** Prefer small, single-purpose PRs with tests covering the behavior you added or fixed.
2. **Follow design & process hygiene:**
   - Use semantic radius/height CSS tokens (see `AGENTS.md`).
   - On Windows, spawn subprocesses with hidden windows (`hidden_command` in Rust, `windowsHide: true` in Node scripts).
   - Never commit secrets, keys (`.key`, `.pfx`, `.pem`, `.env`), or local SQLite databases.
3. **Use Conventional Commits:** `feat(scope): ...`, `fix(scope): ...`, `perf(scope): ...`, `docs(scope): ...`, `test(scope): ...`.
4. **Run verification checks before opening a PR:**

```bash
npx tsc --noEmit
npm run verify:ipc
npm run verify:design
npm run verify:quality:test
npm run verify:agent-contracts
```

For scoped Rust unit tests:

```bash
cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx
cargo test --manifest-path src-tauri/Cargo.toml -p kite-graph
```

---

## Security & Licensing

- Report vulnerabilities privately following [`SECURITY.md`](SECURITY.md) — never open public issues with exploit details.
- By contributing, you agree that your contributions will be licensed under the **Apache License 2.0** (see [`LICENSE`](LICENSE)).
