<div align="center">

<img src="docs/images/kite-symbol.png" alt="Kite Code logo" width="68" height="68" />

# Kite Code

**Local-first native desktop workspace for autonomous coding agents, multi-model threads, parallel swarms, and deterministic context optimization — built with React, TypeScript, Rust, and Tauri 2.**

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-2563eb?style=flat)](#platform-support)
[![Stack](https://img.shields.io/badge/stack-Rust%20%2B%20Tauri%202-0f766e?style=flat)](#core-capabilities)
[![Context Engine](https://img.shields.io/badge/context-kite--ctx%20built--in-16a34a?style=flat)](https://github.com/matiasts4/kite-ctx)
[![Agents](https://img.shields.io/badge/agents-7%20CLI%20Providers-7c3aed?style=flat)](#core-capabilities)
[![Roadmap](https://img.shields.io/badge/roadmap-Linux%20%26%20macOS%20Next-d97706?style=flat)](#platform-support)
[![License](https://img.shields.io/badge/license-Apache--2.0-475569?style=flat)](LICENSE)

[Website](https://kitecode.dev) · [Showcase](#workspace-showcase) · [Platform Support](#platform-support) · [Core Capabilities](#core-capabilities) · [Getting Started](#getting-started) · [kite-ctx](https://github.com/matiasts4/kite-ctx)

</div>

<p align="center">
  <img src="docs/images/showcase-swarm.png" alt="Kite Code native desktop workspace showing a multi-agent KiteSwarm coordination graph, active thread, and telemetry status bar" width="100%" />
</p>

---

## Workspace Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/showcase-subagents.png" alt="Parallel subagents running across files with inline summary and Agents inspector" width="100%" />
      <br />
      <strong>Parallel Subagents &amp; Live Inspector</strong><br />
      <sub>Launch scoped workers across files and track structured progress inline.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/showcase-browser-qa.png" alt="Embedded agentic browser verifying a live web application inside Kite Code" width="100%" />
      <br />
      <strong>Embedded Browser QA</strong><br />
      <sub>Agents navigate localhost, test flows, and check console errors in-app.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/showcase-agents-inbox.png" alt="Autonomous workspace agent with Triage and Decisions Inbox approvals" width="100%" />
      <br />
      <strong>Autonomous Agents &amp; Decisions Inbox</strong><br />
      <sub>Workspace-bound agents with isolated memory, approvals, and scheduled routines.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/showcase-workbench-diffs.png" alt="Native ConPTY terminal alongside live file diffs in Kite Code" width="100%" />
      <br />
      <strong>Unified Workbench, ConPTY &amp; Diffs</strong><br />
      <sub>Native split terminals alongside clean commit-ready file diffs.</sub>
    </td>
  </tr>
</table>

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
