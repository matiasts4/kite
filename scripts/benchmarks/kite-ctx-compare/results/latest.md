# kite-ctx Real Release Benchmark & Comparative Audit

- **Generated**: 2026-12-16T19:26:11.624Z
- **Binary**: `src-tauri/target/release/kite-ctx.exe` (release build, `13.68 MB`, zero Tauri, zero Python/ONNX)
- **Protocol**: 7-check `benchmark-checklist` (5 alternating A/B trials per workload, median + min-max range, 0 errors)

## 1. Shell & Payload Compression + Lossless Auto-CCR

| Workload | Raw Tokens | Compressed Tokens | Saved | Median Latency (ms) | Range (ms) | Lossless CCR | Errors |
| :--- | ---: | ---: | ---: | ---: | :---: | :---: | ---: |
| `exec_git_log_80_fuller` | 6988 | 2212 | **-68.3%** | 496.29 | 423.98–558.59 | PASS | 0 |
| `exec_500_line_log_auto_ccr` | 11.729 | 2035 | **-82.6%** | 325.05 | 240.62–546.57 | PASS | 0 |
| `json_api_140_items` | 9035 | 215 | **-97.6%** | 79.18 | 76.47–80.97 | PASS | 0 |
| `grep_300_matches` | 9359 | 7328 | **-21.7%** | 82.17 | 75.49–89.18 | PASS | 0 |
| `git_diff_14_files` | 1960 | 1853 | **-5.5%** | 73.65 | 72.05–83.33 | PASS | 0 |
| `cargo_test_280_raw_pipe` | 3712 | 3712 | **-0%** | 80.82 | 74.15–99.18 | PASS | 0 |

## 2. 1/N Batch Tools & Session Read Deduplication

| Operation | Baseline | kite-ctx | Savings | Median Latency (ms) |
| :--- | :--- | :--- | ---: | ---: |
| Session unchanged re-read (`adapters.rs`) | 15.746 tok | 33 tok | **-99.8%** | 92 |
| Symbol outline + targeted slice (`adapters.rs`) | 15.746 tok | 1423 tok | **-91%** | 106.56 |
| 6-query codebase search | 6 turns | 1 turn (2076 tok) | **-83.3% turns** | 1278.76 |

## 3. Host-Optimal Delivery & Compact MCP Schema Tax

- **Tier 1 Native Plugin / Tier 2 Lifecycle Hooks (default for all 8 hosts)**: ~**212 Turn-0 tokens** (zero mandatory MCP schema bloat).
- **Tier 3 Compact Core MCP (`kite-ctx mcp --tools core`)**: 5 tools, **623 tokens** (**-33.7%** vs full 9-tool schema of 939 tokens), with automatic 60-min quiet-window pruning.

## 4. End-to-End 4-Workload Deterministic Replay (`kite-ctx bench-replay`)

- **Aggregate effective tokens**: 29.179.540 -> 3.056.853 (**-89.5%**)
- **Aggregate USD (Sonnet 4.5 pricing)**: $87.5386 -> $9.1706 (**-89.5%**, saved $78.3681)
- **Average cache hit rate**: 13.2% -> **89.8%**
- **Average recall probe accuracy**: 75.0% -> **100.0%**
- **Grand Ledger additive conservation**: `residual === 0` across all 4 workloads (VERIFIED)

## 5. Honest Architectural Comparison & Prioritized Improvement Audit

| Capability | kite-ctx (Standalone Rust) | Shell-Only CLI Filters | MCP-Only Sandboxes | Python ML Proxies | Prompt-Only Skills |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Native Rust + SQLite, 0 MB ML/Python | Yes | Yes | Partial (Node) | No (500+ MB ONNX) | Yes |
| Shell output compression + Lossless CCR (`<<ccr:HASH>>`) | Yes | Lossy only | Via sandbox | Yes | No |
| Session read dedup + symbol outline/slices + `1/N` batch tools | Yes | No | Partial | Partial | No |
| Host-optimal delivery (Plugins -> Hooks -> Compact MCP, 8 hosts) | Yes | Hooks only | MCP/Plugin only | HTTP Proxy | Rules only |
| Evidence-based MCP tool pruning (60m KV quiet window) | Yes | No | No | No | No |
| Zero-LLM cross-session env facts + adaptive failure-loop guard | Yes | No | No | No | No |
| Wire-level HTTP proxy for external CLIs (fold/steering/KV ledger) | v0.2 roadmap (native in Kite Desktop today) | No | No | Yes | No |

### Identified Improvement Opportunities (Observed from Release Measurements)

1. **Local Wire Proxy (`kite-ctx proxy` / `kite-ctx wrap <host>`) for v0.2**: Brings the already-built `fold_engine`, `ViewLatch`, `output_steering`, `reasoning_drop`, and `cache_ledger` to external CLIs that honor `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`.
2. **Windows cold-spawn overhead on single-shot hooks**: Per-invocation CLI spawns average ~496.29ms on Windows (process creation + SQLite open). Adding an optional warm local IPC/socket helper can cut hook latency to sub-5ms on bursty tool loops.
3. **Broader language/ecosystem command filters**: Expand `cmd_filters` beyond Git/Cargo/JS/Python/Docker/GH to Go (`go test`), .NET (`dotnet test`), Maven/Gradle, and Terraform/Kubernetes plans.
4. **Cross-host release binaries & CI matrix**: Wire GitHub Actions matrix builds producing signed SHA-256 tarballs/zips for `x86_64`/`aarch64` across Windows, macOS, and Linux.
