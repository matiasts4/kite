# Kite Code Documentation

Concise technical documentation index for **Kite Code** — a local-first native desktop workspace (React + TypeScript + Rust + Tauri 2) for multi-model coding agents, parallel swarms, deterministic context optimization (`kite-ctx`), and embedded QA.

## Quick Path

1. **Product overview & local build:** Read the root [`README.md`](../README.md) and [`CONTRIBUTING.md`](../CONTRIBUTING.md).
2. **Design & engineering contracts:** Review [`AGENTS.md`](../AGENTS.md) for the 4-tier radius system, control height tokens, Windows hidden-subprocess hygiene, and verification gates.
3. **Standalone context engine:** See [`packages/kite-ctx/README.md`](../packages/kite-ctx/README.md) or the standalone repository [`matiasts4/kite-ctx`](https://github.com/matiasts4/kite-ctx).

## Architecture Overview

| Layer | Location | Responsibility |
| :--- | :--- | :--- |
| **Desktop Frontend** | `src/` | React 18 + TypeScript + Vite UI (`views/chat`, `views/agents`, `views/subagents`, `views/diffs`, `views/settings`, `sidebar/`, `lib/operator/`, `motion/`). |
| **Native Backend** | `src-tauri/src/` | Rust + Tauri 2 runtime (`chat/`, `acp/`, `agent_mind/`, `agents.rs`, `dispatch/`, `dispatch_wire/`, `remote/`, `persist.rs`, `terminal/`, `vt_engine/`). |
| **Context Engine (`kite-ctx`)** | `src-tauri/crates/kite-ctx/` | Standalone zero-Tauri Rust + SQLite context compression, FTS5 lossless spillover (`<<ccr:HASH>>`), KV-prefix alignment, and hook/MCP tooling. |
| **Code Graph (`kite-graph`)** | `src-tauri/crates/kite-graph/` | Pure-Rust Tree-Sitter semantic symbol graph and impact analysis. |
| **Companion CLIs & Core Crates** | `src-tauri/crates/kite-{cli,ctx-cli,cli-core,dispatch-core,exec,odd}/` | Standalone zero-Tauri binaries, hidden process execution, dispatch CLI parsing, and workspace specification parser. |
| **Quality Gates** | `scripts/quality/` | Automated IPC handler parity, design-token lints, Windows hidden-spawn checks, agent-contract reconciliation, and bundle/asset ratchets. |

## Technical Guides

| Area | Document | Summary |
| :--- | :--- | :--- |
| **Voice & Assistant** | [`argos-assistant/README.md`](argos-assistant/README.md) | Argos Voice Mode, `inspect_thread` diagnosis, `kite-ctx` compression bridge, and explorer handoffs. |
| **Remote Protocol** | [`remote-protocol-v1.md`](remote-protocol-v1.md) | `kite-remote/v1` + additive `kite-remote/v2` HTTP/WebSocket remote control, QR pairing, and mobile sync protocol. |
| **Benchmarks** | [`benchmarks/kite-ctx-v1-report.md`](benchmarks/kite-ctx-v1-report.md) | Reproducible 300-turn replay benchmark results (`-89.5%` token cost, `100%` lossless recall). |
| **Releases & Signing** | [`RELEASING.md`](RELEASING.md) · [`CODE_SIGNING_POLICY.md`](CODE_SIGNING_POLICY.md) | Dual-channel (`local` / `public`) release pipeline, SignPath Foundation OSS signing policy, Defender checks, and CDN export. |
| **Visual System** | [`visual-language.md`](visual-language.md) | Semantic color, surface, border, and corner-radius token system. |
| **Motion Standard** | [`motion-standard.md`](motion-standard.md) | Compositor-only motion timings, presence transitions, and reduced-motion rules. |
| **Layouts & Mods** | [`layouts-and-mods-quality-bar.md`](layouts-and-mods-quality-bar.md) | Hybrid slot-based layouts, official region mods, and marketplace quality bar. |
| **Templates** | [`TEMPLATE_ARCHITECTURE.md`](TEMPLATE_ARCHITECTURE.md) | Structural workspace templates, SHA-256 verified packs, and lazy preview bundles. |
| **Performance** | [`STARTUP_AND_THREAD_PERFORMANCE.md`](STARTUP_AND_THREAD_PERFORMANCE.md) | Startup boot path, thread loading, and memory budget guidelines. |
| **Settings & Providers Perf** | [`SETTINGS_AND_PROVIDERS_PERFORMANCE.md`](SETTINGS_AND_PROVIDERS_PERFORMANCE.md) | Two-phase settings hydration and provider probing performance notes. |
| **UI Primitives Integration** | [`CANTO_UI_INTEGRATION.md`](CANTO_UI_INTEGRATION.md) | Integration notes for `@canto-ui/*` geometry, palettes, and animated icons. |
| **Brand Guidelines** | [`brand/BRAND_GUIDELINES.md`](brand/BRAND_GUIDELINES.md) | Logo marks, lockups, color usage, and brand assets (`docs/brand/kite-brand-kit/`). |
| **Cloud Sandbox Setup** | [`AI_STUDIO_AGENT_SETUP.md`](AI_STUDIO_AGENT_SETUP.md) | Running frontend and doc checks in cloud or browser sandboxes. |
| **Security** | [`../SECURITY.md`](../SECURITY.md) · [`../THREAT-MODEL.md`](../THREAT-MODEL.md) | Private vulnerability disclosure and threat model. |

## Verification Commands

```powershell
npx tsc --noEmit               # TypeScript check
npm run verify:ipc             # Rust <-> frontend IPC handler parity
npm run verify:design          # Design tokens, hidden spawns, compositor lints
npm run verify:agent-contracts # Agent template, skill, and reconciliation parity
npm run verify:quality:test    # Quality-gate regression suite
```
