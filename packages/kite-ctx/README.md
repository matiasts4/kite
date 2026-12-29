<div align="center">

<img src="assets/kite-symbol.png" alt="Kite logo" width="68" height="68" />

# kite-ctx

**Zero-ML Rust + SQLite context optimization engine, lossless CCR store, host-optimal hooks/plugins, and compact MCP server for AI coding agents.**

[![Release](https://img.shields.io/github/v/release/matiasts4/kite-ctx?style=flat&color=2563eb&label=release)](https://github.com/matiasts4/kite-ctx/releases/latest)
[![CI](https://github.com/matiasts4/kite-ctx/actions/workflows/ci.yml/badge.svg)](https://github.com/matiasts4/kite-ctx/actions/workflows/ci.yml)
![Tokens Saved](https://img.shields.io/badge/tokens---89.5%25-16a34a?style=flat)
![Lossless Recall](https://img.shields.io/badge/recall-100%25%20lossless-16a34a?style=flat)
![Runtime](https://img.shields.io/badge/runtime-Zero%20Python%20%2F%20ML-d97706?style=flat)
[![License](https://img.shields.io/badge/license-Apache--2.0-475569?style=flat)](LICENSE)

[Website](https://kitecode.dev) · [Benchmarks](#verified-release-benchmarks-0-errors-5-alternating-ab-trials) · [8 Hosts](#why-kite-ctx) · [Quick Install](#quick-install) · [Comparison](#honest-architectural-comparison--roadmap) · [Kite Code](https://github.com/matiasts4/kite)

</div>

<p align="center">
  <img src="assets/kite-ctx-benchmarks.png" alt="kite-ctx v0.3.0 verified benchmark overview showing -89.5% replay token reduction, $87.54 to $9.17 cost drop, 89.8% KV cache hit rate, and 100.0% lossless recall across 8 native coding hosts" width="100%" />
</p>

One standalone native Rust + SQLite WAL binary (`7.0–8.0 MB` SHA-256 compressed release download / `~22 MB` unzipped with embedded Tree-Sitter `kite-graph`). Zero Python runtimes, zero 500+ MB ONNX models, zero desktop dependencies. Built inside [Kite Code](https://github.com/matiasts4/kite) and distributed standalone for **Claude Code, Codex, Cursor, OpenCode, Antigravity, Gemini CLI, Copilot CLI, Grok**, and any MCP-compatible host.

---

## Why `kite-ctx`?

Developers typically glue together 4–5 separate utilities to fight context bloat (a shell output filter, an MCP wrapper, a read-cache tool, a prompt rule pack, and a loop monitor). `kite-ctx` consolidates the entire stack into one deterministic Rust + SQLite WAL engine — and wires each coding host using its **lowest-token native mechanism**:

1. **Tier 1 — Native Plugins + Fail-Open Hooks (`~212` Turn-0 tokens, zero mandatory MCP schema bloat)**:
   - **Claude Code**: Native plugin bundle (`.claude-plugin/` + `hooks/hooks.json` + `skills/kite-ctx/SKILL.md`) or `kite-ctx setup --host claude`.
   - **OpenCode**: Native TypeScript plugin (`~/.config/opencode/plugins/kite-ctx.ts`).
   - **Antigravity**: Native plugin directory (`~/.gemini/config/plugins/kite-ctx/`).
2. **Tier 2 — Native Lifecycle Hooks + Compact Rules (`~212` Turn-0 tokens)**:
   - **Cursor**, **Codex**, **Gemini CLI**, **Copilot CLI**, **Grok** — fail-open `SessionStart`, `PreToolUse`, `PostToolUse`, `PreCompact`, `Stop`, and `SessionEnd` hooks.
3. **Tier 3 — Compact Stdio MCP Fallback (`623` tokens for 5 core tools, `-33.7%` vs full schema) + `mcp-proxy`**:
   - Universal fallback for hosts without native hooks (Zed, Windsurf, Cline, Roo, VS Code) — or opt-in on Tier 1/2 hosts (`--with-mcp`) for `1/N` batch tools (`ctx_batch_search`, `ctx_outline`, `ctx_read_slices`, `ctx_run_checks`, `ctx_retrieve`). Unused tools auto-prune after a 60-minute KV-cache quiet window while live `tools/call` auto-unprunes transparently.

---

## Verified Release Benchmarks (0 Errors, 5 Alternating A/B Trials)

Measured on the compiled `--release` binary (`win32/x64`, isolated SQLite WAL store, median + min–max range across 5 alternating A/B trials, 100% lossless CCR retrieval verified):

### 1. Command & Payload Compression + Lossless Auto-CCR

| Workload | Raw Tokens | `kite-ctx` Tokens | Saved | Median Latency | Lossless Recovery |
| :--- | ---: | ---: | ---: | ---: | :---: |
| `json_api_140_items` (`SmartCrusher`) | 9,035 | 215 | **-97.6%** | 79.2 ms | PASS |
| `exec_500_line_log_auto_ccr` (`<<ccr:HASH>>`) | 11,729 | 2,035 | **-82.6%** | 325.1 ms | PASS (FTS5 BM25) |
| `exec_git_log_80_fuller` (`cmd_filters::git`) | 6,988 | 2,212 | **-68.3%** | 496.3 ms | PASS |
| `grep_300_matches` | 9,359 | 7,328 | **-21.7%** | 82.2 ms | PASS |
| `git_diff_14_files` | 1,960 | 1,853 | **-5.5%** | 73.7 ms | PASS |
| `cargo_test_280_raw_pipe` (piped without command label) | 3,712 | 3,712 | **0.0%** | 80.8 ms | PASS *(known gap -> v0.4)* |

### 2. `1/N` Batch Tools & Session Read Deduplication

| Operation | Vanilla Baseline | `kite-ctx` | Savings | Median Latency |
| :--- | :--- | :--- | ---: | ---: |
| Unchanged session re-read (`adapters.rs`, 1,550 lines) | 15,746 tokens | 33 tokens | **-99.8%** | 92.0 ms |
| Symbol outline + targeted slice (`adapters.rs`) | 15,746 tokens | 1,423 tokens | **-91.0%** | 106.6 ms |
| 6-query codebase search (`ctx_batch_search`) | 6 turns | 1 turn (2,076 tok) | **-83.3% turns** | 1,278.8 ms |

### 3. 4-Workload End-to-End Deterministic Replay (`kite-ctx bench-replay`)

Across 4 reproducible session workloads (`short_fit_window` 8t, `medium_coding_40t` 40t, `marathon_300t` 300t, `multimodal_and_recovery` 60t) under Claude Sonnet 4.5 pricing with exact Grand Ledger additive conservation (`residual === 0` across all 4 workloads):

- **Aggregate effective tokens**: `29,179,540` -> `3,056,853` (**-89.5%**)
- **Aggregate USD cost**: `$87.54` -> `$9.17` (**-89.5%**, saved `$78.37`)
- **Average KV cache hit rate**: `13.2%` -> **`89.8%`**
- **Average recall probe accuracy**: `75.0%` -> **`100.0%`** (`0%` -> **`100%`** on the 300-turn marathon, with `183/184` incremental folds paying back!)

---

## Quick Install

### Windows PowerShell (1-liner, SHA-256 verified + User PATH)
```powershell
irm https://raw.githubusercontent.com/matiasts4/kite-ctx/main/install.ps1 | iex
```

### macOS / Linux (1-liner, SHA-256 verified)
```bash
curl -fsSL https://raw.githubusercontent.com/matiasts4/kite-ctx/main/install.sh | sh
```

### Homebrew / npm / Cargo
```bash
# Homebrew
brew tap matiasts4/tap && brew install kite-ctx

# npm wrapper (fetches platform-native Rust binary)
npm install -g @kite-code/ctx

# Cargo (build pure-Rust binary from source)
cargo install --path crates/kite-ctx-cli
```

### Claude Code Plugin Marketplace
```bash
/plugin marketplace add matiasts4/kite-ctx
/plugin install kite-ctx@kite-ctx
```

### Auto-Wire Your Installed Hosts (Host-Optimal + Transactional Rollback)
```bash
# Inspect detected hosts and lowest-token delivery tier per host
kite-ctx matrix

# Dry-run plan before modifying any host config
kite-ctx setup --dry-run

# Apply host-optimal plugins/hooks (transactional backup created automatically)
kite-ctx setup

# Opt in to compact 5-tool 1/N batch MCP alongside hooks
kite-ctx setup --mode full --mcp-tools core

# Undo cleanly at any time
kite-ctx rollback <backup_id>
```

---

## Honest Architectural Comparison & Roadmap

| Capability | `kite-ctx` (Standalone Rust) | Shell-Only CLI Filters | MCP-Only Sandboxes | Python ML Proxies | Prompt-Only Skills |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Single native binary, 0 MB ML/Python | Yes (`7–8 MB` dl) | Yes | Partial (Node) | No (500+ MB ONNX) | Yes |
| Shell filtering + Lossless CCR (`<<ccr:HASH>>`) | Yes | Lossy only | Via sandbox | Yes | No |
| Session read dedup + symbol outline/slices + `1/N` batch | Yes | No | Partial | Partial | No |
| Host-optimal delivery (Plugins -> Hooks -> MCP, 8 hosts) | Yes | Hooks only | MCP/Plugin only | HTTP Proxy | Rules only |
| Evidence-based MCP tool pruning (60m KV quiet window) | Yes | No | No | No | No |
| Zero-LLM env facts + adaptive failure-loop guard | Yes | No | No | No | No |
| Wire-level HTTP proxy (`fold_engine`, `ViewLatch`, `output_steering`) | **v0.4 CLI roadmap** *(live in Kite Desktop today)* | No | No | Yes | No |

### Transparent Engineering Roadmap (Driven by Benchmark Findings)
1. **Local Wire Proxy (`kite-ctx proxy` / `kite-ctx wrap <host>`)**: Expose the already-built `fold_engine`, `ViewLatch`, `output_steering`, `reasoning_drop`, `image_rescale`, and `cache_ledger` to external CLIs supporting `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`.
2. **Sub-5ms warm hook socket**: Reduce Windows single-shot CLI hook spawn latency (~80 ms) during bursty tool loops.
3. **Command-agnostic passing-test folding & more ecosystems**: Fold passing test-suite noise even on unlabeled pipes (`compress --kind log`), and add filters for Go, .NET, Maven/Gradle, and Terraform/Kubernetes.

---

## Security, Code Signing & License

- **License:** Apache-2.0 — see [LICENSE](LICENSE).
- **Security Policy:** See [SECURITY.md](SECURITY.md) for private vulnerability reporting.
- **Code Signing & Privacy Policy:** See [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md). Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
