# kite-ctx Standalone Distribution, Host-Optimal Delivery, Real Benchmarks & HyperFrames Launch Film

Objective: Decouple `kite-ctx` into a zero-Tauri standalone Rust binary and multi-channel open-source distribution package while preserving 100% backwards compatibility with Kite Code Desktop (`kite ctx ...`). Deliver a host-optimal integration matrix (preferring native Plugins -> Lifecycle Hooks -> Compact MCP fallback per host), a standalone compact stdio MCP server (`kite-ctx mcp`), multi-channel installers & clean-room exporter, a release-build comparative benchmark suite following `benchmark-checklist`, and a HyperFrames motion-graphics launch video driven strictly by real verified benchmark output.
Status: done
Module: kite-ctx-standalone
Scope Tier: Tier 3 (multi-crate standalone CLI, MCP contract, host config adapters, release packager, benchmark suite, launch video)
Branch: feat/linux-port-and-remote-nodes
Risk: item 3 (shared `kite-ctx` hooks/harness adapters and CLI dispatch must preserve exact `kite ctx` desktop behavior), item 5 (new workspace member `crates/kite-ctx-cli`, multi-channel installers, and npm/plugin packaging)
Agent Impact: none — standalone `kite-ctx` binary and `kite-ctx mcp` server are additive pure-Rust surfaces that do not modify `src-tauri/src/dispatch/mcp.rs`, `src-tauri/src/agent_mind/`, `src-tauri/src/agents.rs`, `src-tauri/src/routines.rs`, `src-tauri/src/estop.rs`, or Kite Desktop's `AGENT_CONTRACT_VERSION` / bundled templates. Existing `kite ctx ...` and `kite harness ...` defaults remain byte-identical.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml -p kite-ctx-cli --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 standalone:: ctx_mcp:: harness:: hooks::`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- --test-threads=1`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx-cli -- --test-threads=1`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `node --test scripts/benchmarks/kite-ctx-compare/compare.test.mjs`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

- **S1 — Zero-Tauri Standalone `kite-ctx` Binary & Dual-Mode Command Prefix (`crates/kite-ctx-cli`, `kite-ctx/src/standalone.rs`)**:
  - Verbatim:
    > "Como tal, creo que un punto bueno que tenemos es, Kitectx Y bueno, este gran punto bueno que tenemos de ahorro y optimización es un punto que también podemos utilizar para em, para promocionarnos. Ah, ofreciéndolo como una herramienta aparte. Que bueno, que claramente utilizamos en la aplicación, pero también podemos dar, darlo como, em, una herramienta aparte. Como dije. Conectado a otros proveedores o aplicaciones."
    > "Sí, perfecto, bueno, que claramente hay que hacer modificaciones para poder llegar a generar algo desglosado de kite Bueno, y con esto me refiero a la aplicación de escritorio. Para poder generar y, bueno, distribuir de manera desglosada. Me parece perfecto que lo hagamos."
    > "De mira, la verdad que el funcionamiento es bastante bueno. Me gustaría no llegar a romperlo con este, con esta diferenciación que haríamos."
  - Behavior:
    1. Add workspace member `src-tauri/crates/kite-ctx-cli` producing binary `kite-ctx` (`[[bin]] name = "kite-ctx"`) depending strictly on `kite-ctx`, `kite-cli-core`, `kite-exec`, and `serde_json` — zero Tauri, zero WebView2, zero desktop GUI dependencies.
    2. Create `src-tauri/crates/kite-ctx/src/standalone.rs` defining `CliBinaryMode` (`KiteSubcommand` -> `kite ctx ...` vs `StandaloneBinary` -> `kite-ctx ...`) automatically inferred from binary name (`kite-ctx` / `kite-ctx.exe` -> standalone; `kite` / `kite.exe` / default -> desktop subcommand mode).
    3. Parameterize command rewriting, OpenCode plugin rendering, Antigravity/Claude/Cursor/Codex/Gemini/Copilot/Grok hook generation, MCP server args, and rule blocks so standalone installs emit `kite-ctx ...` commands while Kite Desktop (`kite_bin = "kite"`) remains **100% byte-identical**. Both modes recognize `kite ctx` and `kite-ctx` in hook detection and `discover`.
    4. Support `kite-ctx <subcommand>` directly, `kite-ctx ctx <subcommand>` alias, `kite-ctx harness <subcommand>`, and `kite-ctx --version`.
  - Checks: `cargo check --manifest-path src-tauri/Cargo.toml -p kite-ctx-cli --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx standalone:: harness:: hooks::`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx-cli`.

- **S2 — Standalone Compact Stdio MCP Server (`kite-ctx/src/ctx_mcp.rs`, `kite-ctx mcp`)**:
  - Verbatim:
    > "para que a cada proveedor podamos ofrecerle la mejor forma de utilizar nuestro sistema. Por ejemplo, si se puede por plugins, que se haga por plugins. Si se, si lo último que queda es por MCP, que se haga por MCP, aunque es más costoso."
  - Behavior:
    1. Create `src-tauri/crates/kite-ctx/src/ctx_mcp.rs` (plus `ctx_mcp_tests.rs`) implementing a zero-Tauri JSON-RPC 2.0 stdio MCP server (`run_ctx_mcp_stdio`, `handle_ctx_mcp_request`) supporting newline-delimited JSON-RPC and `Content-Length` framing.
    2. Minimize MCP schema token overhead with explicit toolsets:
       - `--tools core` (default): 5 high-ROI tools that shell hooks cannot provide — `ctx_batch_search`, `ctx_outline`, `ctx_read_slices`, `ctx_run_checks`, `ctx_retrieve` (lossless CCR retrieval).
       - `--tools full`: adds `ctx_web_fetch`, `ctx_share`, `ctx_stats`, `ctx_cache_report`.
    3. Integrate `McpToolFilter` (`tool_prune`) on `tools/list` and live auto-unprune on `tools/call` so unused tools prune after the 60-min KV-cache quiet window without breaking invocation.
    4. Expose via `kite-ctx mcp [--tools core|full] [--cwd <dir>]` (and `kite ctx mcp` in desktop CLI).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx ctx_mcp::`.

- **S3 — Host-Optimal Delivery Matrix, `kite-ctx setup` & Native Plugin Export (`kite-ctx/src/standalone.rs`, `kite-cli-core/src/standalone_cli.rs`)**:
  - Verbatim:
    > "consolidar eh, para los distintos proveedores todas las formas que podamos siempre que se pueda, claramente. ... para que a cada proveedor podamos ofrecerle la mejor forma de utilizar nuestro sistema. Por ejemplo, si se puede por plugins, que se haga por plugins. Si se, si lo último que queda es por MCP, que se haga por MCP, aunque es más costoso."
  - Behavior:
    1. Encode `HostDeliveryTier` (`NativePlugin`, `LifecycleHooks`, `CompactMcpFallback`) and `HostDeliveryProfile` for all 8 hosts plus generic MCP hosts:
       - **Tier 1 (Native Plugin + Fail-Open Hooks, zero default MCP schema tax)**: Claude Code (`.claude-plugin/` + hooks + skill + opt-in `.mcp.json`), OpenCode (`plugins/kite-ctx.ts` + compact rule), Antigravity (`plugins/kite-ctx/` + rules + skill).
       - **Tier 2 (Native Lifecycle Hooks + Compact Rules, opt-in Batch MCP)**: Cursor, Codex, Gemini CLI, Copilot CLI, Grok.
       - **Tier 3 (Compact MCP + Stdio MCP Proxy Fallback)**: Any generic MCP client (Zed, Windsurf, Cline, Roo, VS Code) or explicit `--with-mcp` opt-in on Tier 1/2 hosts.
    2. Add `kite-ctx matrix [--home <dir>] [--json]` reporting detected hosts, optimal tier, token footprint estimate, and current installation status.
    3. Add `kite-ctx setup [--host <h|all>] [--mode optimal|hooks|mcp|full] [--with-mcp] [--with-memory] [--mcp-tools core|full] [--dry-run] [--json]` wiring each detected/selected host using its lowest-overhead native mechanism with transactional backups + `kite-ctx rollback <backup_id>`.
    4. Add `kite-ctx export-plugin --host claude|opencode|antigravity --out <dir> [--bin <path>] [--with-mcp]` generating ready-to-install native plugin bundles.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx standalone::`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core standalone_cli::`.

- **S4 — Multi-Channel Standalone Distribution Package & Clean-Room Exporter (`packages/kite-ctx/`, `scripts/release/export-kite-ctx-standalone.mjs`)**:
  - Behavior:
    1. Create `packages/kite-ctx/` with Apache-2.0 `LICENSE`, clean-room `README.md` (with host-optimal delivery matrix and real verified benchmark results), `install.sh` (macOS/Linux SHA-256 verified binary installer), `install.ps1` (Windows PowerShell installer + User PATH setup), `npm/` (`package.json`, `bin/kite-ctx.mjs`, `scripts/postinstall.mjs` with `windowsHide: true`), `Formula/kite-ctx.rb` (Homebrew), and `claude-plugin/` (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `hooks/hooks.json`, `skills/kite-ctx/SKILL.md`, `.mcp.json`).
    2. Create `scripts/release/export-kite-ctx-standalone.mjs` exporting a self-contained pure-Rust standalone workspace (`Cargo.toml` + `crates/{kite-exec,kite-ctx,kite-cli-core,kite-ctx-cli}` + distribution files) into an output directory and optionally verifying `cargo check` with zero Tauri dependencies.
  - Checks: `node scripts/release/export-kite-ctx-standalone.mjs --out .kite/diagnostics/kite-ctx-export --check-build` and `node .kite/sanitizer/audit-references.mjs --check`.

- **S5 — Release-Build Quantitative Benchmark Suite & Honest Improvement Audit (`scripts/benchmarks/kite-ctx-compare/`)**:
  - Verbatim:
    > "mostrando los resultados reales de esto, comparando con otras herramientas quizás. A ver qué resultados se tienen en ellas. Y bueno, tienen que ser resultados claramente reales, de, decir simplemente qué es lo que hacemos, porque hacemos muchísimas cosas, es un todo. en uno prácticamente, porque hemos ido fusionando cosas. También tenemos que diferenciarnos. Claramente, entonces, bueno, tenemos que ir acotando todas esas cosas. Eh ver también si es que tenemos puntos de mejora. y demás."
  - Behavior:
    1. Build `kite-ctx` in release mode (`cargo build --manifest-path src-tauri/Cargo.toml --release -p kite-ctx-cli --bin kite-ctx`) and run `scripts/benchmarks/kite-ctx-compare/run.mjs` adhering strictly to all 7 checks of `benchmark-checklist` (>= 5 alternating trials per workload, median + min–max range, error count = 0, lossless CCR retrieval verification, limiter identification, end-to-end replay).
    2. Measure and persist real verified results to `scripts/benchmarks/kite-ctx-compare/results/latest.json` and `latest.md`:
       - Pillar 1: Command & payload compression + lossless Auto-CCR recovery (`git diff`, `git log`, `cargo test` failure/pass, `tsc`/`vitest`, large JSON, `rg` output).
       - Pillar 2: `1/N` batch tools & session read deduplication (`ctx_batch_search`, `ctx_outline` + `ctx_read_slices`, unchanged & delta file re-reads).
       - Pillar 3: Compact MCP schema tax (`--tools core` vs full toolsets) + `mcp-proxy` JSON compression & tool pruning.
       - Pillar 4: Full 4-workload deterministic session replay (`kite-ctx bench-replay --json` across 8t / 40t / 300t / 60t multimodal, `grand_ledger_residual == 0`).
       - Architectural differentiation matrix vs single-purpose categories (Shell-only filters, MCP-only sandboxes, Python ML proxies, Prompt-only skills) + honest prioritized improvement audit.
  - Checks: `node --test scripts/benchmarks/kite-ctx-compare/compare.test.mjs`, `node scripts/benchmarks/kite-ctx-compare/run.mjs --trials 5`.

- **S6 — HyperFrames Promotional Video Driven by Real Benchmark Output (`video-kite-ctx/`)**:
  - Verbatim:
    > "Entonces, creo que también necesitamos hacer su propio video, generación de video. Para eso. Eh, como tal no es necesario que se genere utilizando la vista real de la aplicación, sino que bueno, como es algo, que va por debajo, podemos hacer simplemente como videos de motion o hyperframes, preferentemente hyperframes, con varios componentes y varias vistas mostrando los resultados reales de esto, comparando con otras herramientas quizás."
  - Behavior:
    1. Scaffold a genuine HyperFrames project (`heygen-com/hyperframes`: HTML5/CSS3 + GSAP paused timelines + deterministic CDP MP4 render) under `video-kite-ctx/` consuming real verified data generated from `scripts/benchmarks/kite-ctx-compare/results/latest.json` (zero fabricated metrics).
    2. **v2 Cinematic Live-Simulation Upgrade**: Replace static card slides with 5 modular HyperFrames sub-compositions (`compositions/act1-pain.html` .. `act5-outro.html`, `48.0s @ 30fps`, `1920x1080`) featuring live character-by-character terminal typing, scrolling stdout, realistic coding-agent threads, a side-by-side **Vanilla vs `kite-ctx` split-screen race** (live `PreToolUse` hook interception, expanding `<<ccr:HASH>>` lossless retrieval drawer, `33 tok` read-dedup stub collapse, and `6 -> 1` batch search), subtle 2.5D camera motion, and real verified release benchmark readout.
    3. **Calibrated Audio Mastering**: Replace the loud trailer bed (`-13.99 LUFS`) with a dedicated calm minimal ambient stereo bed (`scripts/master-audio.mjs`, 48 kHz stereo, 2-pass `loudnorm` at `-24.5 LUFS`, warm low-pass filtering, smooth fade-in/fade-out) layered with restrained tactile keyboard/detent Foley verified via `loudnorm` + 24-bit PCM zero-clip scan.
    4. Render curated keyframe stills and final MP4, visually inspecting every scene and post-render spot frame via `read_file`.
  - Checks: HyperFrames render exit 0, `ffprobe` / media inspection, visual verification of all rendered scene stills and final MP4 spot frames via `read_file`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared harness/hooks behavior must keep desktop kite ctx byte-identical)` + `item 5 (new workspace member crate)`, route: `inline`): Created `kite-ctx/src/standalone.rs` + `standalone_tests.rs` and wired dual-mode prefix support in `harness/adapters.rs`, `hooks.rs`, and `discover.rs` while keeping `kite` desktop mode byte-identical. Verified: `cargo test -p kite-ctx -- --test-threads=1 standalone:: ctx_mcp:: harness:: hooks::` -> `39 passed; 0 failed`.
- [x] **T2** (`S2`, Risk: `item 3 (new MCP stdio tool contract)`, route: `inline`): Implemented standalone compact stdio MCP server in `kite-ctx/src/ctx_mcp.rs` + `ctx_mcp_tests.rs` (`--tools core` 5 tools / 623 schema tokens vs `--tools full` 9 tools / 939 tokens, `McpToolFilter` auto-pruning + live auto-unprune, newline + `Content-Length` framing). Verified inside the 39-test `kite-ctx` pass.
- [x] **T3** (`S1`, `S2`, `S3`, Risk: `item 5 (new workspace binary crate)`, route: `inline`): Added `kite-cli-core/src/standalone_cli.rs` (`setup`, `matrix`, `mcp`, `export-plugin`, `rollback`, standalone `hook-rewrite`, `version`) and zero-Tauri crate `src-tauri/crates/kite-ctx-cli` (`[[bin]] name = "kite-ctx"`). Verified: `cargo test -p kite-cli-core -- --test-threads=1 standalone_cli::` -> `1 passed; 0 failed`; `cargo build --release -p kite-ctx-cli --bin kite-ctx` -> `13.68 MB` (`kite-ctx 0.3.0`).
- [x] **T4** (`S4`, Risk: `item 5 (packaging/install scripts)`, route: `inline`): Authored `packages/kite-ctx/` (`LICENSE`, `README.md`, `install.sh`, `install.ps1`, `npm/` wrapper, `Formula/kite-ctx.rb`, `claude-plugin/` marketplace bundle) and `scripts/release/export-kite-ctx-standalone.mjs`. Verified: exported standalone zero-Tauri workspace compiled cleanly with `cargo check --manifest-path .kite/diagnostics/kite-ctx-standalone/Cargo.toml --bins` (`exit 0`).
- [x] **T5** (`S5`, Risk: `none`, route: `inline`): Implemented and ran `scripts/benchmarks/kite-ctx-compare/` (`compare.test.mjs` 2/2 pass; `run.mjs --trials 5` 0 errors, 5 alternating A/B trials on release `kite-ctx.exe`): `-99.8%` unchanged re-read, `-97.6%` JSON payload, `-91.0%` outline+slice, `-82.6%` 500-line log Auto-CCR (lossless FTS5 verified), `-68.3%` `git log`, `-83.3%` search turns, `-89.5%` 4-workload replay effective tokens & USD (`residual === 0`), synced into `results/latest.{json,md}` and `packages/kite-ctx/README.md`.
- [x] **T6** (`S6`, Risk: `item 5 (HyperFrames tooling dependencies)`, route: `inline`): Built HyperFrames project `video-kite-ctx/` (`index.html`, `styles.css`, `timeline.js`, offline fonts/GSAP/logos/audio, `scripts/sync-assets.mjs`, `scripts/render-stills.mjs`, `scripts/render-video.mjs`) hydrated directly from `results/latest.json`; passed `hyperframes check` (`0` layout/motion/contrast errors, `211/211` WCAG AA) and rendered `video-kite-ctx/out/kite-ctx-launch.mp4` (`6.5 MB`, `1920x1080`, `30fps`, `45.0s`, H.264 `yuv420p` + AAC audio).
- [x] **T7** (`S6`, Risk: `item 6 (visual verification gate)`, route: `inline`): Visually inspected `out/stills/contact-sheet.jpg`, `frame-03-at-29.5s.png`, and post-render MP4 spot frames (`s4-bench.png`, `s5-compare.png`, `s6-install.png`) via `read_file`; fixed CSS accent cascade specificity on Scene 4 KPI tiles, single-line Grand Ledger footer, and raw backtick pills in Scenes 5–6 before final MP4 encode.
- [x] **T8** (`S1–S6`, Risk: `item 3 (regression check across desktop + standalone)`, route: `inline`): Verified `cargo check --manifest-path src-tauri/Cargo.toml --bins` (`exit 0`), `npm run verify:ipc` (`PASS`), `npm run verify:design` (`PASS`, 0 errors), `npm run verify:agent-contracts` (`PASS`), and `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN] 402 files, 0 leaks`).
- [x] **T9** (`S6`, Risk: `none`, route: `inline`): Synthesized and 2-pass `loudnorm`-mastered calm minimal ambient stereo bed (`video-kite-ctx/scripts/master-audio.mjs` -> `ambient-bed-v2.wav`, `LUFS=-24.50`, `TP=-13.15 dBTP`, `LRA=3.50`) plus synced mechanical key/click Foley via `sync-assets.mjs`.
- [x] **T10** (`S6`, Risk: `none`, route: `inline`): Rebuilt `video-kite-ctx/` into 5 modular HyperFrames sub-compositions (`compositions/act1-pain.html` .. `act5-outro.html`, `48.0s @ 30fps`) with character-by-character terminal typing, scrolling stdout, simulated coding-agent threads, side-by-side Vanilla vs `kite-ctx` split-screen race with live `<<ccr:e66f2b09>>` lossless FTS5 drawer, deterministic `onUpdate` frame seeking, subtle 2.5D camera motion, and real `results/latest.json` hydration; removed obsolete `timeline.js` and added `scripts/check-video.mjs`.
- [x] **T11** (`S6`, Risk: `item 6 (visual & audio QA gate)`, route: `inline`): Passed `hyperframes lint` (`0 errors, 0 warnings`) and `hyperframes check` (`0` layout/runtime/motion/audio errors, `192/192` WCAG AA contrast); rendered `video-kite-ctx/out/kite-ctx-launch.mp4` (`14.1 MB`, `1920x1080`, `30fps`, `48.000s`, H.264 `yuv420p` + AAC `48kHz stereo`), verified calm EBU R128 loudness (`-27.66 LUFS`, `-14.52 dBTP`, `4.10 LU` LRA) and full 24-bit PCM zero-clip scan (`4,608,000` samples, `0` clipped), visually verified all rendered stills (`out/stills/`) and post-render MP4 spot frames (`out/spot-frames/`) via `read_file`, and passed `npm run verify:design` + `audit-references.mjs --check` (`0` errors, `0` leaks).

---

## Log

- **L1 (2026-12-16)**:
  > "Okey, mira, nosotros actualmente tenemos una arquitectura bastante variada. Tenemos varias herramientas implementadas en la aplicación. Eh, para esto, bueno. Se me ocurre que, pronto, haremos nuestra salida, como al código abierto, a dar acceso a otras personas, o sea, invitando a que puedan llegar a modificar, o dando acceso libre a nuestra aplicación. Como tal, creo que un punto bueno que tenemos es, Kitectx Y bueno, este gran punto bueno que tenemos de ahorro y optimización es un punto que también podemos utilizar para em, para promocionarnos. Ah, ofreciéndolo como una herramienta aparte. Que bueno, que claramente utilizamos en la aplicación, pero también podemos dar, darlo como, em, una herramienta aparte. Como dije. Conectado a otros proveedores o aplicaciones. Entonces, creo que también necesitamos hacer su propio video, generación de video. Para eso. Eh, como tal no es necesario que se genere utilizando la vista real de la aplicación, sino que bueno, como es algo, que va por debajo, podemos hacer simplemente como videos de motion o hyperframes, preferentemente hyperframes, con varios componentes y varias vistas mostrando los resultados reales de esto, comparando con otras herramientas quizás. A ver qué resultados se tienen en ellas. Y bueno, tienen que ser resultados claramente reales, de, decir simplemente qué es lo que hacemos, porque hacemos muchísimas cosas, es un todo. en uno prácticamente, porque hemos ido fusionando cosas. También tenemos que diferenciarnos. Claramente, entonces, bueno, tenemos que ir acotando todas esas cosas. Eh ver también si es que tenemos puntos de mejora. y demás."
- **L2 (2026-12-16)**:
  > "Sí, perfecto, bueno, que claramente hay que hacer modificaciones para poder llegar a generar algo desglosado de kite Bueno, y con esto me refiero a la aplicación de escritorio. Para poder generar y, bueno, distribuir de manera desglosada. Me parece perfecto que lo hagamos. Em y eso."
- **L4 (2026-12-16 — Closeout Evidence)**:
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 standalone:: ctx_mcp:: harness:: hooks::`: 39 passed, 0 failed.
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- --test-threads=1 standalone_cli::`: 1 passed, 0 failed.
  - `cargo build --manifest-path src-tauri/Cargo.toml --release -p kite-ctx-cli --bin kite-ctx`: PASS (`13.68 MB`, `kite-ctx 0.3.0`).
  - `cargo check --manifest-path .kite/diagnostics/kite-ctx-standalone/Cargo.toml --bins`: PASS (exported standalone workspace compiles cleanly with zero Tauri deps).
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (desktop `kite-code`, companion `kite`, standalone `kite-ctx` all compile cleanly).
  - `node --test scripts/benchmarks/kite-ctx-compare/compare.test.mjs`: 2/2 PASS.
  - `node scripts/benchmarks/kite-ctx-compare/run.mjs --trials 5`: PASS (`errors=0`, `trials=5`, `-59.4%` compression aggregate, `-99.8%` unchanged re-read, `-97.6%` JSON payload, `-82.6%` Auto-CCR lossless, `-68.3%` git log, `-89.5%` 4-workload replay effective tokens & USD, `residual=0`).
  - `hyperframes check video-kite-ctx --no-browser-gpu`: PASS (`0` layout/motion/contrast errors, `211/211` WCAG AA).
  - `node video-kite-ctx/scripts/render-video.mjs`: PASS (`video-kite-ctx/out/kite-ctx-launch.mp4`, `6.5 MB`, `1920x1080`, `30fps`, `45.0s`, H.264 `yuv420p` + AAC audio); visually verified contact sheet and post-render spot frames.
  - `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`: ALL PASS (`0` errors, `0` leaks across 402 files).
  - Final `Risk: item 3 (shared kite-ctx hooks/harness adapters kept byte-identical for desktop kite mode; verified with 39 passing differential tests and cargo check --bins), item 5 (new zero-Tauri crate crates/kite-ctx-cli, multi-channel packages/kite-ctx installers, and video-kite-ctx HyperFrames toolchain verified end-to-end)`.
- **L5 (2026-12-16 — Pre-Commit Hygiene & Work-Unit Slices)**:
  - Sanitized machine-local `binaryPath` in `scripts/benchmarks/kite-ctx-compare/{run.mjs,results/latest.json,results/latest.md}` with regression test in `compare.test.mjs` (`3/3` pass) and ignored generated/synced `video-kite-ctx/assets/` (17.8 MB local WAV/PNG/font/GSAP copies preserved on disk) in `video-kite-ctx/.gitignore`.
  - Work-unit commit slices on `feat/linux-port-and-remote-nodes` (stopping before `git push`): `de3946b` (T1–T2 `kite-ctx` core + MCP), `d7644e7` (T3 `kite-ctx-cli` + `standalone_cli`), `c515104` (T4 `packages/kite-ctx` + exporter), `53c3701` (T5 benchmark suite + sanitized results), and this commit (T6–T8 HyperFrames launch film source + ODD closeout).
- **L6 (2026-12-16 — Video v2 Direction)**:
  > "Okey, a ver, pasando a cosas del video. En sí los componentes no están mal, pero, la lógica del video tal vez podría mejorar bastante. En lugar de mostrar todo estático y con componentes fijos, podríamos hacer como una muestra de terminales. O... threads. Mostrarnos prácticamente cómo es que funcionaría. No tiene que ser cien por ciento real, pero sí algo simulado. Dentro del entorno. Que se parezca un poco realista. Que quede bastante bien y profesional. Hay que hacerlo mejor. La música, eh, muy fuerte. Se debe ajustar de mejor manera. Investiga más esos puntos y genéralos de me-mejor forma."
- **L7 (2026-12-16)**:
  > "Okay, creo que se me interpretó, eh, no quería decir Google Cuaderno. Simplemente continuaba con las cosas que te dije."
- **L8 (2026-12-16 — Video v2 Closeout Evidence)**:
  - `node video-kite-ctx/scripts/master-audio.mjs`: PASS (`assets/audio/ambient-bed-v2.wav`, `48.000s`, `48kHz stereo`, `LUFS=-24.50`, `TP=-13.15 dBTP`, `LRA=3.50`).
  - `hyperframes lint video-kite-ctx`: PASS (`0 errors, 0 warnings` across `index.html` + 5 modular sub-compositions).
  - `node video-kite-ctx/scripts/check-video.mjs`: PASS (`0` lint/runtime/layout/motion/audio issues, `192/192` WCAG AA contrast checks pass).
  - `node video-kite-ctx/scripts/render-stills.mjs`: PASS (`9` stills + `contact-sheet.jpg`, `Fonts: 20 loaded`; inspected via `read_file` and refined Act 1 alert beat, Act 4 bar spacing, and Act 5 settle timing before final encode).
  - `node video-kite-ctx/scripts/render-video.mjs`: PASS (`video-kite-ctx/out/kite-ctx-launch.mp4`, `14.1 MB`, `1920x1080`, `30/1 fps`, `48.000s`, `h264 yuv420p` + `aac 48kHz stereo`; `loudnorm` `input_i=-27.66 LUFS`, `input_tp=-14.52 dBTP`, `input_lra=4.10 LU`; 24-bit PCM scan `4,608,000` samples, `peak=-14.52 dBFS`, `clipped=0`). Visually inspected post-render MP4 spot frames (`act1-drain.png`, `act4-proof.png`, `act5-outro.png`, `act5-fade.png`) via `read_file`.
  - `npm run verify:design`: PASS (`0` errors); `node .kite/sanitizer/audit-references.mjs --check`: `[AUDIT CLEAN]` (`374` files, `0` leaks).
  - Final `Risk: item 3 (desktop kite ctx untouched and byte-identical), item 6 (visual and audio QA verified on final rendered MP4 via ffprobe, loudnorm, 24-bit PCM zero-clip scan, and spot-frame inspection)`.
