# Head-to-Head Context Engine Quantitative Benchmark

- **Generated**: 2026-12-27T21:55:29.802Z
- **Host**: 13th Gen Intel(R) Core(TM) i5-13450HX (16 logical cores, 31.69 GB RAM, win32/x64)
- **Tested Versions**: kite-ctx (release (kite-ctx-cli 0.3.0)) | rtk 1.4.0 | context-mode 2.2.25 | CodeGraphContext 0.6.16 | repomix 1.19.0
- **Total Errors**: 0

## 1. Turn-0 MCP Schema Tax
| Tool / Mode | Tools | Turn-0 Schema Tokens |
| :--- | ---: | ---: |
| kite-ctx Native Hooks (default) | 0 | **212** |
| kite-ctx Compact Core MCP | 7 | **844** |
| context-mode 2.2.25 MCP | 9 | 1872 |
| CodeGraphContext 0.6.16 MCP | 29 | 3890 |

## 2. Shell & Payload Compression + Lossless Integrity
| Workload | Vanilla (tok) | kite-ctx (tok / Δ / med ms) | RTK 1.4.0 (tok / Δ / med ms) | context-mode 2.2.25 (tok / Δ / med ms) |
| :--- | ---: | :--- | :--- | :--- |
| git log -n 80 | 4504 | **1944** (-56.8% · 207.83 ms) | 2192 (-51.3% · 202.53 ms) | 1024 (-77.3% · 217.23 ms) |
| 500-line log (err + line 250) | 15605 | 2091 (-86.6% · 172.71 ms · lossless=true) | 55 (-99.6% · 65.77 ms · lossless=false) | 1071 (-93.1% · 133.4 ms · lossless=true) |
| 140-item JSON (anomaly #97) | 9035 | **215** (-97.6% · 58.98 ms · anomaly=true) | 72 (-99.2% · 61.6 ms · anomaly=false) | 225 (-97.5% · 37.13 ms · anomaly=true) |

## 3. Turn-2 Unchanged File Re-Read (`adapters.rs`, 1,550 lines)
| Mode | Delivered Tokens | Saved | Median Latency | Session-Aware |
| :--- | ---: | ---: | ---: | :---: |
| Vanilla full read | 15979 | 0% | 0.27 ms | No |
| RTK 1.4.0 (-l minimal) | 15921 | -0.4% | 61.77 ms | No |
| RTK 1.4.0 (-l aggressive, lossy) | 3682 | -77% | 58.1 ms | No |
| kite-ctx outline + slice | 1428 | -91.1% | 50.75 ms | Yes |
| **kite-ctx Turn-2 dedup** | **33** | **-99.8%** | 42.16 ms | **Yes** |

## 4. 200-File Polyglot Code Graph & Real Subsystem Packing (`harness/`)
| Tool | Cold Index | Warm Query / Pack Latency | Delivered Tokens | Disk Index |
| :--- | ---: | ---: | ---: | ---: |
| CodeGraphContext 0.6.16 (relate) | 14758.32 ms | 11.16 ms (warm MCP) / 2906.2 ms (CLI) | 547 tok | 0.069 MB |
| **kite-graph + kite-ctxd** | **513.64 ms** | **121.07 ms** (warm daemon) / 147.75 ms (CLI) | **450 tok** | **0.092 MB** |
| Vanilla (read all harness/ files) | — | — | 64834 tok | — |
| Repomix 1.19.0 (raw pack) | — | 1224.71 ms | 65354 tok | — |
| Repomix 1.19.0 (--compress) | — | 1355.99 ms | 10078 tok (-84.5%) | — |
| **kite-ctx capsule (harness/)** | warm | **224.39 ms** | **1197 tok** (-98.2%) | — |
