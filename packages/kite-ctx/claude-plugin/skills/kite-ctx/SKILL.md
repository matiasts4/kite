---
name: kite-ctx
description: "Optimize context windows, compress noisy shell and MCP outputs with lossless CCR retrieval, deduplicate file reads, and protect KV prompt caches using kite-ctx."
---

## Kite Context Engine (`kite-ctx`) — Token & Cache Hygiene

- **Native small reads first**: Keep 1-2 small files (`<=800` lines) on built-in file reads; avoid shelling out for trivial reads.
- **Batch multi-op work (`1/N` turns)**: Use `ctx_batch_search` (`>=2` queries), `ctx_outline` / `ctx_read_slices` (files `>800` lines or `>=3` files), and `ctx_run_checks` (`>=2` lint/test commands) — or `kite-ctx tool <search|outline|slice|check>` in shell.
- **Lossless CCR retrieval**: When output ends with `<<ccr:HASH>>`, inspect only the needed slice via `ctx_retrieve` or `kite-ctx retrieve <hash> --search <term>` / `--lines N-M`.
- **Session snapshot & cache stability**: Read the `SessionStart` workspace snapshot before running `ls` or `git status`. Avoid mid-session model switching.
- **Diagnostics**: Audit live savings and cache health with `kite-ctx stats`, `kite-ctx doctor`, `kite-ctx benchmark`, and `kite-ctx bench-replay`.
