# Plugin Platform v2 — Declarative SDK, Capability Consent & Developer Experience

- **Slug**: `plugin-platform-v2-declarative-sdk-and-dx`
- **Status**: `in_progress`
- **Module**: `plugin_runtime/` (`execution.rs`, `capabilities.rs`, `consent.rs`, `install_store.rs`, `dev_watcher.rs`, `tsx_transpile.rs`, test-block splits), `src/components/mods/`, `kite plugin` CLI, bundled `kite-plugin-authoring` skill
- **Scope Tier**: Tier 3 (Extension Runtime Architecture, Security Model, Manifest Schema, Authoring CLI & UI Panels)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `Adds bundled kite-plugin-authoring skill, unifies plugin MCP/hook declarations under kite-plugin.json v2, and extends capability/trust diagnostics. Requires updating bundled skills/templates parity, bumping AGENT_CONTRACT_VERSION + Doctor rules, and running npm run verify:agent-contracts.`
- **Risk**: `item 1 (content-addressed plugin install store & atomic rollback metadata), item 2 (closed capability enum, SHA-256 consent fingerprinting, access-growth re-consent, sandboxed UI isolation), item 3 (kite-plugin.json v2 manifest, kite-catalog.v2.json schema, kite plugin CLI flags, plugin IPC contracts), item 5 (managed sidecar lifecycle & zero hidden-console regressions on Windows), item 6 (plugin install/upgrade/rollback & UI panel verification matrix)`
- **Test runner**: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime::`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals

- Does NOT remove support for existing managed sidecar plugins or existing declarative JSON mods; legacy formats remain readable through clean migration adapters.
- Does NOT grant arbitrary unrestricted host filesystem, network, or process execution rights to `data`, `declarative`, or `sandboxed-ui` tiers.
- Does NOT bypass the `16 KB` + auto-CCR tool output cap or fail-safe hook ordering defined in ODD-9 (`kite-ctx-runtime-caps-and-occupancy-ring`).
- Does NOT append new features into `> 1,000`-line `plugin_runtime/*.rs` files prior to modular test/code extraction.

---

## Specs

### S1 — Unified `kite-plugin.json` v2 Manifest & 5-Tier Execution Ladder
- **Behavior**:
  1. Converge standalone plugins and declarative mods under one versioned `kite-plugin.json` v2 manifest declaring an explicit execution tier from the 5-tier ladder:
     - `data`: zero-code packs (themes, terminal themes, icon packs, wallpapers, character packs, syntaxes, i18n bundles, agent skills).
     - `declarative`: JSON mini-mods across shell and dock slots, `statusBarItems`, `keybindings`, and `mcpServers`.
     - `sandboxed-ui`: `ui://` MCP App views, isolated HTML frames, and build-less TSX `components` panels backed by reactive persisted `atom()` / `derived()` state bound exclusively to Kite semantic design tokens.
     - `managed-sidecar`: supervised child-process sidecars (Windows Job-Object lifecycle, hidden-console execution, loopback proxy).
     - `trusted-worker`: lifecycle hooks and event subscriptions composed through the ODD-9 fail-safe middleware pipeline.
  2. Reject manifests whose declared contributions exceed the privileges permitted by their selected execution tier.
- **Checks**: Cargo unit tests validating tier-to-contribution enforcement across all 5 tiers and backward-compatible loading of legacy plugin/mod manifests.

### S2 — Closed Capability Enum, SHA-256 Consent Fingerprinting & Atomic Rollback
- **Behavior**:
  1. Replace free-form permission strings with a closed capability enum (`capabilities.rs`):
     - `workspace:read`, `workspace:write`
     - `agent:read`, `agent:launch`
     - `terminal:read`, `terminal:send`
     - `mcp:invoke`, `sidecar:spawn`, `hooks:intercept`
     - `storage:own`, `secrets:own`, `settings:own`
     - `notifications:show`, `appearance:write`
     - `network:hosts[...]` (explicit host allowlist)
  2. Compute a canonical SHA-256 `consent_fingerprint` over sorted capabilities + execution tier + manifest entrypoints (`consent.rs`).
  3. On plugin upgrade, run `compute_access_growth(previous, next)` to isolate newly added capabilities or widened `network:hosts[...]` entries and require explicit user re-consent before activating the update.
  4. Store installed artifacts content-addressed under `<app_dir>/plugins/<pub>.<id>/<hash>/` (`install_store.rs`) with atomic pointer swaps so users can perform 1-click atomic rollback to any retained previous hash.
- **Checks**: Unit tests covering deterministic SHA-256 fingerprinting, access-growth diff detection (including widened host allowlists), zero-growth silent update, and atomic rollback pointer swap / corruption recovery.

### S3 — Build-Less TSX `components` Panels with Persisted Reactive State
- **Behavior**:
  1. Provide a fast, sandboxed transpilation stage (`tsx_transpile.rs`) enabling authors to ship lightweight TSX UI panels without requiring a local bundler step.
  2. Expose minimal reactive primitives (`atom()`, `derived()`) persisted to the plugin's `storage:own` namespace and rendered onto Kite's semantic CSS custom properties (respecting light/dark themes and `AGENTS.md §1–§2` radius/height tokens).
  3. Reject disallowed host globals and enforce strict render/error boundaries so a crashing panel cannot destabilize the desktop shell.
- **Checks**: Unit tests verifying TSX transpilation, error-boundary isolation, persisted `atom()` round-trip, and token-only styling audit.

### S4 — Unified Catalog v2 (`kite-catalog.v2.json`)
- **Behavior**:
  1. Define `kite-catalog.v2.json` unifying plugins, declarative mods, themes, and asset packs under a single signed/hashed catalog index with tier badges, capability previews, version history, and SHA-256 archive digests.
  2. Preserve transparent fallback reading for existing v1 catalog entries until remote feeds cut over.
- **Checks**: Cargo tests parsing mixed v1/v2 catalog fixtures, rejecting digest mismatches, and verifying tier/capability metadata projection.

### S5 — `kite plugin` Authoring CLI, Generated SDK Artifacts & Bundled Skill
- **Behavior**:
  1. Extend `plugin_runtime/cli.rs` with ergonomic developer subcommands:
     - `kite plugin create` (scaffold from tier template)
     - `kite plugin types` (emit generated JSON Schemas, `.d.ts` definitions, and RPC method catalog)
     - `kite plugin validate` (manifest, tier, capability, token, and digest checks)
     - `kite plugin inspect` (effective tier, `consent_fingerprint`, resolved slots)
     - `kite plugin release-entry` (emit signed `kite-catalog.v2.json` entry)
     - `kite plugin dev watch` (incremental reload watcher via `dev_watcher.rs`)
     - `kite plugin shot` (capture preview screenshot metadata)
     - `kite plugin logs` (stream structured plugin diagnostics)
  2. Ship a bundled `kite-plugin-authoring` agent skill documenting the v2 manifest, 5-tier ladder, closed capability enum, and CLI workflow.
- **Checks**: CLI unit tests for `create`, `validate`, `inspect`, `types`, and `release-entry`; `npm run verify:agent-contracts`.

### S6 — Modular Decomposition Prerequisite (`plugin_runtime/*.rs` <= 1,000 Lines)
- **Behavior**:
  1. Extract inline `#[cfg(test)]` suites from oversized `plugin_runtime/*.rs` files into sibling `*_tests.rs` modules before adding v2 logic:
     - `sidecar.rs` (`2,136`L), `registry.rs` (`2,077`L), `manifest.rs` (`2,050`L), `hooks.rs` (`2,047`L), `proxy.rs` (`1,986`L), `mcp_apps.rs` (`1,890`L), `mcp_bridge.rs` (`1,536`L), `mod.rs` (`1,272`L), `catalog.rs` (`1,208`L), `scheduler.rs` (`1,000`L).
  2. Land all v2 capabilities in dedicated cohesive submodules: `execution.rs`, `capabilities.rs`, `consent.rs`, `install_store.rs`, `dev_watcher.rs`, and `tsx_transpile.rs`.
  3. Enforce `hidden_command` / `windowsHide: true` on all subprocess invocations (zero hidden-console regressions).
- **Checks**: `npm run verify:design` (`max-file-lines` and `no-unhidden-rust-command` checks passing) with zero behavior drift in existing `plugin_runtime::` tests.

---

## Tasks

- [ ] **T1** (`S6`, Risk: `item 5 (preserves sidecar/hidden-exec invariants during split)`, route: `subagent:refactorer`): Split oversized `plugin_runtime/*.rs` inline test blocks into sibling `*_tests.rs` files and extract cohesive helpers so all production files stay `<= 1,000` lines with zero behavior drift.
- [ ] **T2** (`S1, S2`, Risk: `item 2 (closed capability enum & SHA-256 consent fingerprinting)`, route: `subagent:backend`): Implement `execution.rs`, `capabilities.rs`, and `consent.rs` covering the 5-tier ladder, closed capability enum, canonical `consent_fingerprint`, and `compute_access_growth`. *(Partial: `src-tauri/src/plugin_runtime/v2_capabilities.rs` implemented with `PluginExecutionTier`, `PluginCapability`, canonical parse/format/serde, SHA-256 `compute_consent_fingerprint`, `compute_access_growth`, and unit tests; pending remaining `execution.rs`/`consent.rs` wiring and batched Cargo verification.)*
- [ ] **T3** (`S2`, Risk: `item 1 (content-addressed install store & atomic rollback)`, route: `subagent:backend`): Implement `install_store.rs` managing `<app_dir>/plugins/<pub>.<id>/<hash>/`, atomic active-pointer swaps, update re-consent gating, and 1-click rollback. *(Partial: `src-tauri/src/plugin_runtime/v2_install_store.rs` implemented and exported from `src-tauri/src/plugin_runtime/mod.rs` with path-traversal-safe slug/hash validation, deterministic SHA-256 tree hashing, atomic `state.json` swaps, access-growth re-consent gating, 1-click rollback, and unit tests; pending batched Cargo verification and runtime wiring.)*
- [ ] **T4** (`S3`, Risk: `item 2 (sandboxed TSX UI boundary), item 3 (atom/derived runtime API)`, route: `subagent:backend`): Implement `tsx_transpile.rs` and frontend panel host integration for build-less TSX `components` panels with persisted `atom()`/`derived()` state and Kite design tokens.
- [ ] **T5** (`S4`, Risk: `item 3 (kite-catalog.v2.json schema compatibility)`, route: `subagent:backend`): Extend catalog loader/builder to support `kite-catalog.v2.json` alongside legacy v1 fallback and SHA-256 archive verification.
- [ ] **T6** (`S5`, Risk: `item 3 (kite plugin CLI & generated SDK contract)`, route: `subagent:backend`): Implement `dev_watcher.rs`, `kite plugin` v2 subcommands (`create|types|validate|inspect|release-entry|dev watch|shot|logs`), generated JSON Schemas / `.d.ts` / RPC catalog, and bundled `kite-plugin-authoring` skill (updating `AGENT_CONTRACT_VERSION` + parity checks).
- [ ] **T7** (`S1–S6`, Risk: `item 6 (full plugin v2 install/upgrade/rollback/UI matrix)`, route: `inline`): Run batched verification (`cargo check --bins`, `plugin_runtime::` tests, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `verify:gate -- --tier large`) and close ODD-10.

---

## Log

- **L1 (2026-12-18 — Initial ODD-10 Specification)**:
  - Authored clean-room ODD-10 (`odd/tasks/plugin-platform-v2-declarative-sdk-and-dx.md`, `S1–S6`, `T1–T7`) documenting the verified `plugin_runtime/*.rs` line counts (`sidecar.rs` 2,136L through `catalog.rs` 1,208L) and target 5-tier convergence.
- **L2 (2026-12-18 — Wave B Backend Capability Engine)**:
  - Added `src-tauri/src/plugin_runtime/v2_capabilities.rs` (exported from `src-tauri/src/plugin_runtime/mod.rs`) implementing `PluginExecutionTier`, closed `PluginCapability` enum with canonical string parse/format/serde, order-independent SHA-256 `compute_consent_fingerprint`, `compute_access_growth`, and unit tests. Left `T2` open pending batched Cargo verification and remaining `execution.rs` / `consent.rs` integration.
- **L3 (2026-12-18 — Wave C Backend Install Store)**:
  - Added `src-tauri/src/plugin_runtime/v2_install_store.rs` (exported from `src-tauri/src/plugin_runtime/mod.rs`) implementing `<plugins_root>/<publisher>.<plugin_id>/<content_sha256>/` staging, symlink-free SHA-256 tree hashing, atomic temp+rename `state.json` writes, path-traversal-safe slug/hash validation, `stage_and_activate_plugin(...)` access-growth re-consent gating, `rollback_plugin(...)` 1-click atomic pointer swap, and unit tests. Left `T3` open pending batched Wave C Cargo verification and runtime wiring.
