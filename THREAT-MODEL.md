# Threat Model — Kite Code

Status: Drafted during pre-open-source security audit (2026-12-17). Owners should review and update whenever trust boundaries or deployment modes change.

## System Overview

Kite Code is a Tauri v2 desktop application (React + TypeScript WebView frontend, Rust native backend, local `core_daemon`, local MCP/dispatch HTTP & TCP hubs, standalone `kite-ctx` CLI/memory engine, and an optional Remote Gateway / Remote Nodes control plane for paired mobile/VPS hosts).

## Principals & Trust Levels

| Principal | Trust Level | Capabilities |
| :--- | :--- | :--- |
| **Local Desktop Owner** | Trusted | Interactive desktop user running Kite Code, approving tool calls, pairing devices, managing API keys and workspaces. |
| **Untrusted Model / Tool Output & Workspace Content** | Untrusted | LLM responses, Markdown/Mermaid/HTML blocks, MCP server responses, cloned repository files (`.kite/`, scripts, symlinks, git metadata), and web pages fetched via `kite_web_fetch` or embedded browser. |
| **Arbitrary Browser Tab / Local Unprivileged Process** | Lower-Trust | Web pages open in the user's normal browser (DNS rebinding, CORS, CSWSH) or other OS accounts on a shared Unix host. |
| **Paired Remote Device (Mobile / Peer Node)** | Scoped-Trust | Authenticated via 32-byte CSPRNG `device_token` (SHA-256 hashed at rest) with explicit scopes (`observe`, `approve`, `steer`). Must not exceed granted scopes or traverse outside registered workspaces. |
| **Unauthenticated Network / LAN / MITM Actor** | Untrusted | Passive or active network observer on LAN, Wi-Fi, or WAN able to intercept cleartext HTTP/WS traffic or attempt brute-force/replay against exposed listeners. |
| **Third-Party Plugin / Template Catalog Author** | Untrusted | Supplies plugin archives (`.zip`), manifests, and remote catalog feeds; must be integrity-checked and isolated from host filesystem escapes. |

## Core Security Invariants

1. **WebView Isolation & Zero Script Injection**: Untrusted Markdown, Mermaid diagrams, and HTML replies must never execute JavaScript in the privileged Tauri WebView (`tauri.conf.json` enforces a restrictive CSP; `MermaidDiagram` uses `securityLevel: 'strict'` + DOMPurify; `MarkdownMessage` restricts link schemes; `HtmlRenderFrame` verifies `event.source`, restricts URL schemes, and applies sandbox CSP).
2. **Loopback & Local Server Authentication**: Every localhost HTTP/IPC listener capable of mutating state or executing commands (`dispatch/mcp_http.rs`, `dispatch_wire/server.rs`, `core_daemon`, `server/server.mjs`) must bind strictly to loopback, validate `Host`/`Origin` where HTTP is spoken, authenticate callers with a CSPRNG bearer token compared in constant time, and enforce bounded reads.
3. **Secrets Protected at Rest & Origin-Bound in Transit**: Provider API keys in `credentials_vault` are encrypted with `AES-256-GCM` (`ring::aead`), unique random 96-bit nonces, and an OS-protected 256-bit master key (DPAPI on Windows, `0o600` inside `0o700` on Unix). Secrets are never persisted to `localStorage` in desktop mode, never logged unredacted, and never injected into arbitrary caller-controlled URLs (`operator_runtime.rs`, `voice_realtime.rs`, `stt_ws.rs`).
4. **SSRF Protection**: `kite_web_fetch` and `kite-browser-core` must block cloud metadata (`169.254.169.254`), private/link-local/CGNAT ranges, IPv4 shorthand, IPv4-mapped/compatible IPv6, and DNS rebinding across redirects; untrusted MCP callers must never override SSRF allowlists (`allowCidrs`).
5. **Filesystem & Command Confinement**: File, attachment, workspace, ODD task, Show Canvas, DB Explorer, Services Hub, and Git IPC handlers must reject UNC paths before `canonicalize()`, reject `..`/symlink/drive-prefix escapes, fail closed on canonicalization errors, avoid raw shell interpolation, and validate Git flags/refs against option injection (`--` + leading-`-` rejection).
6. **Remote Gateway Least Privilege & Safe Defaults**: Remote gateway defaults to `loopback` bind (`127.0.0.1`), prioritizes `https://` (`tailscale_https_url`/`public_url`), rejects long-lived device tokens in URL query strings (`?token=`), enforces per-route scopes (`observe`/`approve`/`steer`) across both WS RPC and HTTP routes, and trusts proxy headers (`X-Forwarded-Proto`) only from loopback peers.
7. **Autonomous Safety & ESTOP Authority**: Global ESTOP (`estop::is_estop_active()`) must halt all autonomous execution paths (chat spawn, routines, playbooks, campaigns, autopilot, remote steer). `sensitive_guard` must fail closed on nested/unparseable commands, shell wrappers, backticks, single-`&` chaining, and mutating flags on read-only commands.
8. **Supply-Chain Integrity**: Remote updater feeds and plugin/template downloads require `https://` (except explicit local-dev overrides), disabled unsafe redirects, cryptographic signature or mandatory SHA-256 verification, and strict pre-extraction ZIP validation (no Zip64 bypass, no symlinks/reparse points, no zip-slip, bounded uncompressed size).

## Wanted

- RCE, arbitrary file read/write/delete, or credential theft reachable from untrusted model output, cloned repositories, remote peers, browser tabs, or malicious plugins.
- Auth, scope, ESTOP, SSRF, CSP, or sandbox bypasses.
- Cryptographic flaws in vault storage, pairing, or token handling.

## Not Wanted

- Self-impact actions deliberately initiated by the authenticated Local Desktop Owner within their own OS account privileges (e.g., typing a destructive command into their own interactive terminal).
- Missing defense-in-depth headers on read-only non-sensitive static assets without a concrete boundary violation.
- Advisories in dev-only dependencies that are unreachable in shipped desktop/CLI binaries.
