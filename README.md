# Kite Code

**Local-first native desktop workspace for autonomous coding agents, multi-model threads, parallel swarms, and deterministic context optimization — built with React, TypeScript, Rust, and Tauri 2.**

Website: **[kitecode.dev](https://kitecode.dev)** · Standalone Context Engine: **[`kite-ctx`](https://github.com/matiasts4/kite-ctx)** · License: **[Apache-2.0](LICENSE)**

---

## Platform Support

| Target | Status | Notes |
| :--- | :--- | :--- |
| **Windows 10 / 11 (x64)** | **Supported (Wave 1)** | Native Rust + Tauri 2 desktop build with WebView2, ConPTY split terminals, and signed NSIS installer. |
| **Linux Desktop** | **Planned Roadmap** | Core Rust crates (`kite-ctx`, `kite-graph`, remote server) already run on Linux; desktop shell adaptation is scheduled for a future track. |
| **macOS Desktop** | **Planned Roadmap** | Planned after Wave 1 Windows stabilization and signing rollout. |
| **`kite-ctx` Standalone CLI** | **Windows · macOS · Linux** | Pure-Rust zero-Tauri binary distributed separately at [`matiasts4/kite-ctx`](https://github.com/matiasts4/kite-ctx). |

---

## Core Capabilities

| Pillar | What It Delivers |
| :--- | :--- |
| **Multi-Model Threads & `KiteSwarm`** | Unified sessions across Antigravity, Claude Code, Codex, Gemini, Grok, OpenCode, and Cursor; cross-provider subagents, shared swarm message board, reactive background tasks, persistent watches, and word-level diff inspection. |
| **Autonomous Agents & Routines** | Workspace-bound specialist profiles with isolated `SOUL.md`/`MEMORY.md`, triage and decisions inbox, scheduled routines, evolution campaigns, shared SQLite Project Memory, and the [`odd/ROADMAP.md`](odd/ROADMAP.md) tracker. |
| **Argos Assistant & Voice Mode** | Full-duplex Realtime and Cascaded Voice Mode across Thread, Agent, and Global Companion surfaces, backed by `kite-ctx`-compressed thread inspection and batched file outlines/slices. |
| **`kite-ctx` Engine & Live Monitor** | Zero-ML Rust + SQLite context compression, FTS5 lossless CCR spillover (`<<ccr:HASH>>`), semantic code graph (`kite-graph`), KV-prefix alignment, and real-time token/cost telemetry. |
| **Hybrid Layouts & Mods Gallery** | Slot-based shell layouts, official region mods (`Project Roadmap`, `ODD Tracker`, `Show`, `Quotas`, `Skills`), bundled `.webp` previews, and SHA-256 verified template marketplace packs. |
| **Embedded Browser & Android QA** | Fast native embedded browser with CDP guardrails and recipe replay, plus native WebCodecs Android device/AVD mirroring and automation via `kite-android`. |
| **Remote Control (`kite-remote/v2`) & Kite Mobile** | LAN and Tailscale Serve/Funnel gateway with QR pairing, bilingual (`en`/`es`) locale sync, live thread and diff review, and mobile approval controls. |

---

## Getting Started

### 1. Prebuilt Desktop Installer (Windows x64)

Download the signed Windows NSIS installer from [GitHub Releases](https://github.com/matiasts4/kite/releases) or [kitecode.dev](https://kitecode.dev).

### 2. Standalone `kite-ctx` Context Engine

Want only the deterministic context compression CLI and compact MCP server for Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Copilot CLI, or Grok? See **[`matiasts4/kite-ctx`](https://github.com/matiasts4/kite-ctx)**.

### 3. Local Development (From Source)

> **Workspace note:** Full desktop source builds currently link local sibling workspaces (`../canto-ui` for `@canto-ui/*` and `../../kite-space` for `kite-space-core`) ahead of their Wave 2 standalone package releases. Pure-Rust `kite-ctx` crates have zero external workspace dependencies and can be checked independently via `node scripts/release/export-kite-ctx-standalone.mjs --check-build`.

```powershell
npm install
npm run dev      # Vite frontend dev server
npm run app      # Native Kite Code desktop app (Tauri dev runtime)
```

### 4. Packaging & Releases

| Goal | Command |
| :--- | :--- |
| Build standalone native desktop installer | `npm run build:installer` |
| Publish local dev updater feed (`--channel local`, default) | `npm run release -- patch` |
| Publish signed HTTPS public release (`--channel public`) | `npm run release -- patch --channel public` |
| Export template packs & mods CDN bundle (`templates.kitecode.dev/v1/`) | `npm run templates:export-cdn` |

> Public releases require `KITE_PUBLIC_UPDATER_ENDPOINT` (HTTPS) and inject a temporary Tauri `--config` override without modifying `src-tauri/tauri.conf.json`. See [`docs/RELEASING.md`](docs/RELEASING.md) for the full signing, Defender verification, and release workflow.

---

## Verification Gates

```powershell
npx tsc --noEmit               # TypeScript check
npm run verify:ipc             # Rust <-> frontend IPC handler parity
npm run verify:design          # Visual tokens, hidden spawns, compositor lints
npm run verify:agent-contracts # Agent template, skill, and reconciliation parity
npm run verify:quality:test    # Quality-gate regression suite
npm run verify:gate:fast       # Fast scoped quality gate
```

---

## Documentation & Governance

| Document | Scope |
| :--- | :--- |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Repository layout, local workflow, and PR verification checklist. |
| [`SECURITY.md`](SECURITY.md) | Private vulnerability reporting, supported scope, and security practices. |
| [`LICENSE`](LICENSE) | Apache License 2.0. |
| [`odd/ROADMAP.md`](odd/ROADMAP.md) | Living product roadmap mapping modules and ODD specifications. |
| [`docs/RELEASING.md`](docs/RELEASING.md) | Dual-channel (`local` / `public`) release pipeline, Windows Authenticode signing, and CDN export. |
| [`docs/argos-assistant/README.md`](docs/argos-assistant/README.md) | Argos Voice Mode, `inspect_thread`, `kite-ctx` bridge, and explorer handoffs. |
| [`docs/remote-protocol-v1.md`](docs/remote-protocol-v1.md) | `kite-remote/v1` + additive `kite-remote/v2` HTTP/WebSocket remote protocol. |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history and recent changes. |
