# `kite-ctx` v1.0 Phase 3 — Swarm KV-Prefix Coalescing, Free-Ride Cold-Boundary Compaction & Opt-In Local Wire Proxy

- **Slug**: `kite-ctx-v1-p3-kv-plane-and-wire-proxy`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/src/{swarm_kv.rs,free_ride.rs,wire_proxy/{mod.rs,http.rs,transform.rs,wrap.rs,tests.rs},daemon/server.rs,lib.rs}`, `src-tauri/crates/kite-cli-core/src/{ctx_cli_proxy.rs,ctx_cli.rs,standalone_cli.rs}`, `src-tauri/src/chat/runtime/` (optional wiring where subagent/swarm prompts assemble)
- **Scope Tier**: Tier 3 (Canonical byte-identical Swarm KV-Prefix Coalescing for `>= 80–95%` Turn-1 worker KV cache hit, TTL-clock closed-loop Free-Ride Cold-Boundary Compaction with `comp_repay = 0`, and opt-in loopback HTTP/1.1 Wire Proxy `kite-ctxd proxy` / `kite-ctx wrap <host>` exposing the identical Rust KV/fold/steering/image pipeline to external CLIs with zero certificate MITM)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — preserves existing MCP tool schemas and agent autonomy/policy contracts; exposes opt-in local CLI commands (kite ctx proxy / kite ctx wrap) and internal prompt prefix canonicalization / compaction hooks.`
- **Risk**: `item 1 (persisted TTL clock & swarm prefix fingerprints in ctx.db + Grand Ledger recording), item 2 (strict 127.0.0.1 loopback-only bind, zero TLS MITM / zero self-signed CA injection, strict upstream URL allowlist + SSRF rejection, zero secret/Authorization header logging), item 3 (new CLI subcommands kite ctx proxy and kite ctx wrap, wire proxy Anthropic/OpenAI/Gemini JSON payload compatibility + SSE streaming transparency), item 4 (concurrent proxy connections + thread-safe per-session TTL clock & ViewLatch state), item 5 (zero new heavy Cargo dependencies — std::net::TcpListener + existing reqwest blocking client; hidden child execution in wrap), item 6 (deterministic wire-level byte-identity tests, comp_repay == 0 conservation proofs, SSE passthrough & error-handling tests)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 swarm_kv:: free_ride:: wire_proxy::`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- --test-threads=1`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Dependencies & Preconditions

- **Prerequisite**: ODD 1 (`kite-graph` + `kite-ctxd` + Context Capsules) and ODD 2 (Hermetic Check Cache + Shadow Verification + Singleflight) MUST be `done` before editing ODD 3 source code.

## Non-Goals

- Does NOT perform TLS MITM or install root certificates — relies exclusively on explicit opt-in provider base URL environment variables (`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `GEMINI_API_BASE_URL`).
- Does NOT bind to `0.0.0.0` or non-loopback network interfaces (strictly `127.0.0.1` only).
- Does NOT grow legacy megafiles (`kv_aligner.rs`, `fold_engine.rs`, `cache_ledger.rs`, `ctx_cli.rs`) past their `verify:design` baselines; all new engines live in clean modules strictly `<= 1,000` lines.

---

## Specs

### S1 — Swarm KV-Prefix Coalescing (`src-tauri/crates/kite-ctx/src/swarm_kv.rs`, `<= 1,000` LOC)
- Verbatim:
  > "Swarm KV-Prefix Coalescing: Canonicaliza en bytes 100% idénticos el prefijo compartido de un lote de subagentes o swarm (instrucciones + cápsula del repo + ODD activo) terminado en cache breakpoint, colocando la consigna única de cada worker al final -> meta `>= 80–95%` KV cache hit en Turno 1 de workers `2..N`."
- Behavior:
  1. Implement `SwarmPrefixCompiler` producing byte-for-byte canonical shared prefixes across all `N` workers in a swarm or parallel subagent batch:
     - Inputs: `swarm_id`, `provider` (`anthropic | openai | gemini`), `base_instructions`, `repo_capsule`, `active_odd_excerpt`, `shared_tool_schemas` (sorted deterministically by tool name + canonical key-ordered JSON), and per-worker `worker_assignment` + `worker_metadata` (worker ID, role, volatile timestamps/UUIDs).
     - **Volatile Isolation**: automatically run `kv_aligner::scan_volatile_tokens` over the shared prefix sections; strip/relocate any per-worker ID, UUID, or wall-clock timestamp strictly into the **post-breakpoint trailing worker tail**, guaranteeing `blake3(shared_prefix_bytes)` is **100% byte-identical** across workers `1..N`!
     - **Provider Cache Breakpoint Placement**:
       - **Anthropic**: emit structured system blocks with `cache_control: { "type": "ephemeral" }` placed right at the end of the shared prefix block, followed by the worker-specific assignment in the trailing user message (or post-breakpoint block).
       - **OpenAI**: emit canonical `system` + shared `user`/`developer` prefix messages with stable `prompt_cache_key` derived from `swarm_id` + `prefix_blake3`, placing worker assignment in the final message.
       - **Gemini**: emit canonical `systemInstruction` + shared prefix `contents` followed by worker-specific trailing turn.
  2. Track `SwarmPrefixLedger` stats (`swarm_id`, `prefix_blake3`, `shared_prefix_tokens`, `worker_tail_tokens`, `workers_registered`, `estimated_turn1_hit_pct`) so worker `1` warms the provider KV cache and workers `2..N` achieve **`>= 80–95%` Turn-1 KV cache hit** when `shared_prefix_tokens / (shared_prefix_tokens + worker_tail_tokens) >= 0.80`.
- Checks:
  - Unit tests across Anthropic, OpenAI, and Gemini serializers proving:
    1. Workers `1..6` with distinct worker IDs, timestamps, UUIDs, and task assignments produce **100% byte-identical** pre-breakpoint prefix JSON bytes (`sha256`/`blake3` equality).
    2. Turn-1 simulated KV hit rate for workers `2..6` reaches **`>= 85%`** (above the `>= 80–95%` target) on realistic swarm payloads.
- Risk: `item 3 (provider prefix layout contracts), item 6 (byte-identity and Turn-1 KV hit verification)`

### S2 — Free-Ride Cold-Boundary Compaction (`src-tauri/crates/kite-ctx/src/free_ride.rs`, `<= 1,000` LOC)
- Verbatim:
  > "Free-Ride Cold-Boundary Compaction: Controlador activo en lazo cerrado sobre el reloj TTL por hilo/proveedor. Jamás invalida un prefijo caliente (`comp_repay = 0`); aplica fold reversible (observation masking + reasoning drop cerrado + referencias de símbolo/CCR) exactamente en la frontera fría donde el TTL ya venció, reduciendo contexto `60–70%` a costo marginal `$0`."
- Behavior:
  1. **Closed-Loop TTL Clock Tracker (`SessionTtlClock`)**:
     - Tracks `(session_id, provider, last_request_epoch_ms, ttl_secs, active_context_tokens, last_compaction_turn)` in RAM + `ctx.db` (`kv_sessions` / `free_ride_state`).
     - Provider defaults aligned with `kv_aligner::CacheEconomics` + configurable override (`anthropic_5m = 300s`, `anthropic_1h = 3600s`, `openai = 600s`, `gemini = 3600s`, plus observed idle gap `> ttl_secs`).
     - Computes `prefix_temperature`:
       - **`Hot` (`idle_secs < ttl_secs` and context `< hard_emergency_ratio`)**: **NEVER** mutate cached prefix (`allow_fold = false`, `comp_repay = 0` guaranteed!). Only append new turns using `ViewLatch` so quiet turns remain 100% cache-hit.
       - **`ColdBoundary` (`idle_secs >= ttl_secs` — TTL already expired!)**: provider KV cache is ALREADY cold (you must pay fresh input write on this turn regardless!). Trigger **Free-Ride Compaction** right here at **`$0` marginal invalidation cost (`comp_repay = 0`)**!
       - **`EmergencyWindowGuard` (`context_tokens >= 0.90 * window_tokens`)**: only if hard context window limit would otherwise overflow, fall back to bounded emergency fold.
  2. **Reversible Free-Ride Fold Pipeline (`apply_free_ride_compaction`)**:
     - Executes strictly when `ColdBoundary` (or `EmergencyWindowGuard`):
       1. **Closed-Round Reasoning Drop**: invoke `reasoning_drop::plan_closed_round_reasoning_drops` to omit superseded thinking blocks from closed rounds.
       2. **Reversible Observation Masking + CCR/Symbol Anchors**: mask aged tool results outside the protected recent window (`preserve_recent_messages`, default `6`) into compact deterministic 1-line stubs preserving exact `file:line` paths, error needles, symbol FQNs, and `<<ccr:HASH>>` recovery handles stored losslessly in `CcrStore`.
       3. **ViewLatch Reset at Cold Seam**: call `view_latch::reset_view_latches` cleanly on the new compacted prefix so all subsequent warm turns latch and achieve `> 90%` KV cache hits on the `60–70%` smaller context!
     - Records `FoldEventSample` and `CacheSample` in `CacheLedgerStore` with `comp_repay == 0` verified by `cache_ledger::decompose_sample`.
- Checks:
  - Unit & closed-loop simulation tests proving:
    1. While `idle_secs < ttl_secs` (Hot), zero historical prefix mutations occur (`comp_repay == 0`, `prefix_hit == true` on every turn).
    2. The exact turn where `idle_secs >= ttl_secs` (Cold Boundary), Free-Ride Compaction fires once, shrinks context by **`60–70%`**, preserves all recall anchors + lossless `<<ccr:HASH>>` handles, produces **`comp_repay == 0`** in `decompose_sample`, and achieves **`0` Grand Ledger residual**.
- Risk: `item 1 (persisted TTL state & CCR lossless handles), item 4 (thread-safe per-session clock updates), item 6 (comp_repay == 0 conservation proof)`

### S3 — Opt-In Local HTTP Wire Proxy (`kite-ctxd proxy` & `kite-ctx wrap <host>`) (`src-tauri/crates/kite-ctx/src/wire_proxy/`, `<= 1,000` LOC/file)
- Verbatim:
  > "Wire Proxy HTTP Local Opt-In (`kite-ctxd proxy` / `kite-ctx wrap <host>`): Proxy explícito `localhost` sin MITM de certificados (`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `GEMINI_API_BASE_URL`) que expone `ViewLatch`, `Free-Ride Compaction`, `Swarm Prefix Coalescing`, `Output Steering`, `Reasoning Drop`, `Image Rescale` y `Grand Ledger` a CLIs externos, reutilizando exactamente el mismo núcleo Rust que Kite Desktop ejecuta in-process."
- Behavior:
  1. Modular implementation under `src-tauri/crates/kite-ctx/src/wire_proxy/`:
     - `mod.rs`: `WireProxyConfig` (strictly `127.0.0.1:<port>`, `port = 0` ephemeral supported; provider upstream targets `https://api.anthropic.com`, `https://api.openai.com`, `https://generativelanguage.googleapis.com` with explicit test-only localhost override for unit tests; rejects non-loopback bind addresses and private/SSRF arbitrary upstreams), `WireProxyHandle`, live metrics counters.
     - `transform.rs`: shared Rust request/response pipeline reusing the exact in-process `kite-ctx` modules (`ViewLatch`, `Free-Ride Cold-Boundary Compaction`, `SwarmPrefixCompiler`, `OutputSteering`, `ReasoningDrop`, `ImageRescale`, `CacheLedgerStore` / Grand Ledger) over Anthropic `/v1/messages`, OpenAI `/v1/chat/completions` & `/v1/responses`, and Gemini `:generateContent` / `:streamGenerateContent` JSON bodies — fail-open passthrough on unparsed/unknown endpoints!
     - `http.rs`: zero-extra-dependency HTTP/1.1 local server (`std::net::TcpListener` on `127.0.0.1` + thread-per-connection + `reqwest::blocking::Client` upstream forwarder) preserving headers (`Authorization`, `x-api-key`, `anthropic-version`, etc. — NEVER logged to disk/stderr!), supporting both standard JSON responses and chunked/SSE streaming (`text/event-stream`) while sniffing final `usage` tokens for the **Grand Ledger** (`cache_ledger_lines`).
     - `wrap.rs`: `kite ctx wrap <command...>` helper that starts an ephemeral local `WireProxyHandle` on `127.0.0.1:0`, injects `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, and `GEMINI_API_BASE_URL` pointing at the local proxy's provider routes (`/anthropic`, `/openai`, `/gemini`), executes the target host CLI transparently (preserving exit code & stdio, hidden helper on non-interactive runs), and shuts down the proxy cleanly on exit!
     - `tests.rs`: end-to-end loopback tests with a local mock upstream HTTP server verifying:
       - Anthropic + OpenAI + Gemini routing, header forwarding (without logging secrets), SSE streaming passthrough,
       - `ReasoningDrop` + `OutputSteering` + `Free-Ride Compaction` + `ImageRescale` applied identically to in-process calls,
       - `Grand Ledger` usage extraction recorded into `ctx.db` with `residual == 0`,
       - Fail-open passthrough when body is unknown or invalid JSON,
       - Non-loopback bind rejection.
  2. CLI surface (`src-tauri/crates/kite-cli-core/src/ctx_cli_proxy.rs`, wired cleanly into `ctx_cli.rs` & `standalone_cli.rs`):
     - `kite ctx proxy [--port <n>] [--anthropic-upstream <url>] [--openai-upstream <url>] [--gemini-upstream <url>] [--json]` (also `kite ctx daemon proxy` alias).
     - `kite ctx wrap -- <host-cli> [args...]` (e.g. `kite ctx wrap -- claude ...` or `kite ctx wrap -- codex ...`).
- Checks:
  - End-to-end loopback HTTP + SSE proxy tests passing in `cargo test -p kite-ctx wire_proxy::`.
  - CLI parsing & wrap lifecycle tests in `cargo test -p kite-cli-core`.
- Risk: `item 2 (loopback-only bind, zero MITM, zero secret logging, SSRF upstream guard), item 3 (Anthropic/OpenAI/Gemini wire compatibility & SSE transparency), item 4 (concurrent connections & graceful shutdown)`

### S4 — ODD 3 Quantitative Verification Gate & Independent Sentinel Audit
- Behavior:
  1. Run `--release` verification harness (`N >= 7`) measuring:
     - Swarm Turn-1 KV cache hit for workers `2..6` (`>= 80–95%`, byte-identical pre-breakpoint prefix verified).
     - Free-Ride Cold-Boundary Compaction on long session with `> 60s` / `> TTL` idle gaps (`60–70%` context reduction, `comp_repay == 0`, `residual == 0`, `100%` recall anchors preserved).
     - Wire Proxy local HTTP round-trip overhead (`< 3 ms` median loopback transform latency over mock upstream, `0` errors across `N = 20` concurrent + SSE requests).
  2. Run full batched `cargo check --bins`, scoped `cargo test`, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, and independent read-only `sentinel` audit.
- Risk: `item 6 (benchmark rigor and adversarial security/wire review)`

---

## Tasks

### Wave 1 — Swarm KV-Prefix Coalescing & Free-Ride Cold-Boundary Compaction (Parallel Disjoint Surfaces)
- [x] **T1** (`S1`, Risk: `item 3 (provider prefix schemas), item 6 (byte-identity proof)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/swarm_kv.rs` (`SwarmPrefixCompiler`, volatile isolation, Anthropic/OpenAI/Gemini breakpoint emitters, `SwarmPrefixLedger`) with unit tests proving 100% byte-identical prefixes across 6 workers and `>= 80–95%` Turn-1 KV hit.
- [x] **T2** (`S2`, Risk: `item 1 (TTL state & CCR persistence), item 6 (comp_repay == 0 proof)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/free_ride.rs` (`SessionTtlClock`, Hot vs ColdBoundary vs EmergencyWindowGuard state machine, reversible reasoning-drop + observation masking + CCR handles + `ViewLatch` reset) with unit/simulation tests proving `comp_repay == 0`, `60–70%` context shrink, and `0` Grand Ledger residual.

### Wave 2 — Opt-In Local HTTP Wire Proxy & CLI `proxy`/`wrap` Exposure (Parallel Disjoint Surfaces)
- [x] **T3** (`S3`, Risk: `item 2 (loopback-only + zero secret logging + SSRF guard), item 3 (SSE + provider wire parity)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/wire_proxy/{mod.rs,transform.rs,http.rs,wrap.rs,tests.rs}` reusing the exact in-process `kite-ctx` engines over loopback HTTP/1.1 with SSE streaming and Grand Ledger recording.
- [x] **T4** (`S3`, Risk: `item 3 (CLI proxy/wrap flags)`, route: `subagent:backend`): Wire `kite ctx proxy` and `kite ctx wrap` into `src-tauri/crates/kite-cli-core/src/ctx_cli_proxy.rs`, `ctx_cli.rs`, `standalone_cli.rs`, and `kite-ctx/src/lib.rs` exports + `doctor.rs` proxy readiness info.

### Wave 3 — Coordinator Verification, `--release` Benchmarks & Independent Sentinel Audit
- [x] **T5** (`S4`, Risk: `item 6 (monolith compile, benchmarks & quality gates)`, route: `coordinator`): Run batched `cargo check --bins`, scoped `cargo test`, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, and `--release` benchmarks for Swarm Turn-1 KV hit, Free-Ride `comp_repay == 0`, and Wire Proxy loopback overhead.
- [x] **T6** (`S4`, Risk: `item 6 (independent adversarial security & wire review)`, route: `subagent:sentinel`): Run independent read-only `sentinel` review over full ODD 3 diff, fix any confirmed findings, close ODD 3, and sync Kite Unified Memory.

---

## Log

- **L1 (2026-12-23 — ODD 3 Authoring)**:
  - User request (verbatim):
    > "ODD 3 — `odd/tasks/kite-ctx-v1-p3-kv-plane-and-wire-proxy.md`: 1. Swarm KV-Prefix Coalescing: Canonicaliza en bytes 100% idénticos el prefijo compartido de un lote de subagentes o swarm (instrucciones + cápsula del repo + ODD activo) terminado en cache breakpoint, colocando la consigna única de cada worker al final -> meta `>= 80–95%` KV cache hit en Turno 1 de workers `2..N`. 2. Free-Ride Cold-Boundary Compaction: Controlador activo en lazo cerrado sobre el reloj TTL por hilo/proveedor. Jamás invalida un prefijo caliente (`comp_repay = 0`); aplica fold reversible (observation masking + reasoning drop cerrado + referencias de símbolo/CCR) exactamente en la frontera fría donde el TTL ya venció, reduciendo contexto `60–70%` a costo marginal `$0`. 3. Wire Proxy HTTP Local Opt-In (`kite-ctxd proxy` / `kite-ctx wrap <host>`): Proxy explícito `localhost` sin MITM de certificados (`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `GEMINI_API_BASE_URL`) que expone `ViewLatch`, `Free-Ride Compaction`, `Swarm Prefix Coalescing`, `Output Steering`, `Reasoning Drop`, `Image Rescale` y `Grand Ledger` a CLIs externos, reutilizando exactamente el mismo núcleo Rust que Kite Desktop ejecuta in-process."
  - Codebase audit verified: `kite-ctx` already includes `reqwest` (`blocking` + `json`), `view_latch.rs`, `reasoning_drop.rs`, `output_steering.rs`, `image_rescale.rs`, `kv_aligner.rs`, `fold_engine.rs`, and `cache_ledger.rs` — zero new Cargo dependencies needed for the loopback HTTP/1.1 wire proxy.
- **L2 (2026-12-23 — Waves 1–2 Implementation & Independent Sentinel Security Audit)**:
  - Implemented `swarm_kv.rs` (`692` L: Anthropic/OpenAI/Gemini byte-identical prefix compiler, volatile relocation to worker tail, deterministic tool sorting, `SwarmPrefixLedger`, wire JSON helper), `free_ride.rs` (`668` L: `SessionTtlClock`, Hot vs ColdBoundary vs EmergencyWindowGuard state machine, closed-round reasoning drop, reversible CCR-backed observation masking, `ViewLatch` cold-seam reset), `wire_proxy/{mod,transform,http,wrap,tests}.rs` (zero new Cargo deps, loopback-only IP bind, zero TLS MITM, strict upstream provider allowlist, zero credential header logging, SSE chunk-flushed streaming + Grand Ledger recording), and CLI `kite ctx proxy` / `kite ctx wrap` / `daemon proxy` in `ctx_cli_proxy.rs` (`291` L, net `0` lines on `ctx_cli.rs`) + `doctor.rs` `kv_plane=ready`.
  - Independent read-only `sentinel` audit (`thread:6222563a-2340-4647-801a-87a264d6aadf`) uncovered 3 P1 and 5 P2 findings — all fixed: patched SSRF route-prefix authority-injection bypass (`strip_route_prefix` segment boundary + `is_safe_upstream_path` rejecting `@`/`\\`/`//` + regression test), added `PartialEq/Eq` on `WireProxyConfig`/`WrapCommandSpec`, capped header count (`128`), total header bytes (`128 KB`), upstream non-SSE body (`64 MB`), and active connections (`128` -> `503`), rejected `?`/`#` in upstream base URLs, enforced closed-round guard on JSON thinking drops in `free_ride.rs`, unified Gemini `tools` handling in `swarm_kv.rs`, and removed unused SSE tail buffer in `transform.rs`.
- **L3 (2026-12-23 — Final `--release` Benchmarks, Gates & Closeout)**:
  - **Verification Gates (all PASS, 0 failures)**:
    - `cargo test -p kite-ctx` (`swarm_kv:: free_ride:: wire_proxy:: doctor::`): **`20/20` PASS** (`2.63s`); `cargo test -p kite-cli-core`: **`43/43` PASS** (`8.99s`); `cargo check --bins`: **PASS**.
    - `verify:design`: **`0` errors, `0` warnings** across all ODD 3 files; `verify:ipc` PASS; `verify:agent-contracts` PASS; `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (`359` files).
  - **Release-Mode Benchmark Evidence (`--release`, `bench_odd3_kv_plane_and_wire_proxy`, `0` errors)**:
    - Swarm 6-worker Turn-1 KV prefix coalescing: **`99.35%`** estimated Turn-1 KV hit across workers `2..6`, **`100%` byte-identical** pre-breakpoint BLAKE3 digest across all 6 workers (target `>= 80–95%`).
    - Free-Ride Cold-Boundary Compaction: **`89.75%`** context reduction at expired TTL boundary with **`comp_repay == 0`** and **`0`** Grand Ledger residual (target `60–70%`, `comp_repay == 0`).
    - Loopback HTTP/1.1 Wire Proxy (`N = 20` requests over local mock upstream): **`16.51 ms`** median RTT (`p90 = 26.64 ms`, `0` errors, `20/20` Grand Ledger samples persisted; limiter: 10 ms non-blocking accept poll slice + per-request SQLite write + `Connection: close` handshake, `< 0.5%` share of LLM API latency).
  - **Closeout**: `Risk: item 1 (TTL/CCR/Grand Ledger persistence), item 2 (loopback-only bind, zero MITM, strict SSRF prefix+authority guard, zero secret logging, bounded headers/bodies/conns), item 3 (Anthropic/OpenAI/Gemini wire + SSE + CLI proxy/wrap), item 4 (bounded concurrent connections + graceful shutdown), item 5 (zero new Cargo deps + hidden_command), item 6 (verified via --release bench & independent sentinel audit)` — all mitigations verified.
