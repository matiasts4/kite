# Kite Code

Local-first desktop environment for autonomous coding agents, multi-model threads, real-time swarm orchestration, voice operations, and mobile remote control — built with React, TypeScript, Rust, and Tauri 2.

---

## Core Capabilities

| Pillar | What It Delivers |
| :--- | :--- |
| **Multi-Model Threads & La Manada (`KiteSwarm`)** | Unified sessions across Antigravity, Claude Code, Codex, Gemini, Grok, OpenCode, and Cursor; cross-provider subagents, shared swarm message board, reactive background tasks & persistent thread/process watches, and word-level diff inspection. |
| **Autonomous Agents v4** | Workspace-bound specialist profiles with isolated `SOUL.md`/`MEMORY.md`, global `fullAccess` defaults, live mutable suggestions, localized work-item answer chips, routines, evolution campaigns, shared SQLite v6 Project Memory, and the living [`odd/ROADMAP.md`](odd/ROADMAP.md) engine. |
| **Argos Assistant & Voice Mode v2** | Full-duplex Realtime and Cascaded Voice Mode across Thread, Agent, Code Orb, and Global Companion surfaces, featuring `kite-ctx`-compressed `inspect_thread` diagnosis, batched `peek_files` outlines/slices, and dual-layer reload-persisted explorer handoffs. |
| **`kite-ctx` v3 & Live Context Monitor** | Lossless and crushed context compression, FTS5 CCR spillover (`<<ccr:HASH>>`), KV-prefix alignment across Threads/Swarm/Agents/Browser/Android, and a compact real-time 3-block `ContextTab` monitor with combined Browser + Android QA economics. |
| **Hybrid Real Layouts & Mods Gallery** | Slot-based shell layouts, official region mods (`Project Roadmap`, `ODD Tracker`, `Show`, `Quotas`, `Skills`), bundled `.webp` quick previews, and SHA-256 verified template marketplace packs. |
| **Agentic Browser Pro UX & Android QA** | Instant dark startup, Pro embedded browser chrome with CDP actuation guardrails and recipe replay, plus Android device/AVD automation via `kite-android` and Device Hub mirroring. |
| **Remote Control (`kite-remote/v2`) & Kite Mobile `v0.5.0`** | LAN and Tailscale Serve/Funnel gateway with QR pairing, bilingual (`en`/`es`) locale sync, fast thread loading and diff summaries, read-only Context/Roadmap/Memory queries, and Argos Voice Mode v2 parity. |

---

## Quick Start

### 1. Local Development

Install dependencies and launch either the Vite frontend shell or the full native Tauri desktop app:

```powershell
npm install
npm run dev      # Vite frontend dev server
npm run app      # Native Kite Code desktop app (Tauri dev runtime)
```

### 2. Packaging & Releases

| Goal | Command |
| :--- | :--- |
| Build standalone native desktop installer | `npm run build:installer` |
| Publish local dev updater feed (`--channel local`, default) | `npm run release -- patch` |
| Publish signed HTTPS public release (`--channel public`) | `npm run release -- patch --channel public` |
| Export template packs & mods CDN bundle (`templates.kitecode.dev/v1/`) | `npm run templates:export-cdn` |

> Public releases require `KITE_PUBLIC_UPDATER_ENDPOINT` (HTTPS) and inject a temporary Tauri `--config` override without modifying `src-tauri/tauri.conf.json`. See [`docs/RELEASING.md`](docs/RELEASING.md) for full release and signing workflows.

---

## Verification Gates

```powershell
npx tsc --noEmit          # TypeScript check
npm run verify:ipc        # Rust <-> frontend IPC handler parity
npm run verify:design     # Visual tokens, hidden spawns, compositor lints
npm run verify:quality:test
npm run verify:gate:fast  # Fast scoped quality gate
```

---

## Architecture & Documentation

| Document | Scope |
| :--- | :--- |
| [`odd/ROADMAP.md`](odd/ROADMAP.md) | Living product roadmap mapping all 9 modules and ODD specifications. |
| [`docs/argos-assistant/README.md`](docs/argos-assistant/README.md) | Argos Voice Mode v2, `inspect_thread`, `kite-ctx` bridge, and explorer handoffs. |
| [`docs/remote-protocol-v1.md`](docs/remote-protocol-v1.md) | `kite-remote/v1` + additive `kite-remote/v2` HTTP/WebSocket remote protocol. |
| [`docs/RELEASING.md`](docs/RELEASING.md) | Dual-channel (`local` / `public`) release pipeline and template CDN export. |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history and unreleased changes. |
