# Unified Memory Engine, Multi-Host Harness Manager & Bidirectional Sync

- **Slug**: `unified-memory-harness-and-bidirectional-sync`
- **Status**: `Completed`
- **Module**: `kite-ctx-and-agent-runtime`
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Scope Tier**: `Tier 3 (SQLite Schema v9, Modular Memory Core, Standalone Stdio/HTTP MCP, Bidirectional Remote Sync, Multi-Host Harness Manager, Calm-UX UI, Agent Contract v14, Desktop CDP E2E & Dual Blind Neon Review)`
- **Agent Impact**: Extends `src-tauri/src/dispatch/mcp.rs` (`kite_memory` full project/personal/graph/timeline/consolidate/prompt/session parity), `src-tauri/src/dispatch/mcp_http.rs` & `mcp_hub.rs` (`/mcp/memory` route & dedup), `src-tauri/src/agent_mind/memory.rs` & `chat/recipe.rs` (3-layer dedup + personal/project digest), `src-tauri/src/agent_templates.rs` + `src/components/views/agents/{agentTemplatesCatalog.ts,agentPresets.ts}` parity, and bumps `AGENT_CONTRACT_VERSION` from `13` to `14` in `src-tauri/src/agent_reconcile.rs` with 3-way reconciliation and Agent Doctor rules (split-brain external memory detection, host rule token-budget warnings, pending judgment checks); verified by `npm run verify:agent-contracts`.
- **Risk**: `item 1 (SQLite v8->v9 migration, full external DB importer, lossless conflict versioning), item 2 (secret scrubbing, memory_guard, symlink-safe harness writers, paired-node auth on remote memory HTTP/MCP), item 3 (public kite-ctx/kite_memory/IPC/CLI contracts & Agent Contract v14), item 4 (multi-host SQLite WAL concurrency & bidirectional delta sync cursors), item 5 (external host config backup/rollback & Windows hidden-subprocess hygiene), item 6 (Desktop CDP E2E + sabotage + dual blind Neon verification)`
- Does not modify protected zones (`src/components/TitleBar.tsx` mode switcher).
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- --test-threads=1`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 ctx_bridge:: dispatch::mcp:: dispatch::mcp_hub:: remote:: agent_reconcile:: agent_mind:: chat::recipe::`, `npx tsc --noEmit`, `npx vitest run src/components/views/panels src/components/views/settings src/lib/ipc/projectMemory.test.ts src/lib/ipc/remote.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `node scripts/e2e/run.mjs --spec unified-memory-harness`.

---

## Specs

### S1 — SQLite Schema v9 & Modular Unified Memory Core (`src-tauri/crates/kite-ctx/src/store.rs`, `project_memory/*`)
- Verbatim (sanitized):
  > "Lo que quiere es la creación y upgrades muy grande para completar todo lo que comentaba. Básicamente utilizarlo en totalidad, reemplazando [external memory MCP]. Utilizando nuestro propio sistema mejorándolo claramente."
  > "Por ejemplo, la creación de nuevos proyectos. Por ejemplo, desde Antigravity... ¿crea directamente los nuevos proyectos?"
- Behavior:
  1. Upgrade `ContextStore` (`~/.kite/ctx/store.db`) atomically from schema `v8` to `v9` inside a single `IMMEDIATE` transaction preserving 100% of existing tables and rows:
     - Guarded `ALTER TABLE` on `pm_observations`: `origin_node TEXT NOT NULL DEFAULT 'local'`, `updated_seq INTEGER NOT NULL DEFAULT 0`, `content_hash TEXT NOT NULL DEFAULT ''`, `deleted_at INTEGER`.
     - Guarded `ALTER TABLE` on `pm_relations`: `sync_id TEXT`, `marked_by_actor TEXT NOT NULL DEFAULT 'agent'`, `model_provenance TEXT`, `updated_seq INTEGER NOT NULL DEFAULT 0`.
     - Guarded `ALTER TABLE` on `pm_sessions`: `status TEXT NOT NULL DEFAULT 'active'`, `origin_node TEXT NOT NULL DEFAULT 'local'`, `updated_seq INTEGER NOT NULL DEFAULT 0`.
     - Add `pm_prompts` + `pm_prompts_fts` (FTS5 `porter unicode61` with triggers), `pm_sync_cursors`, `pm_recovery_tokens`, and `pm_meta` (persisted `node_id` + monotonic `change_seq`).
  2. Modularize `project_memory.rs` into `src-tauri/crates/kite-ctx/src/project_memory/{mod,types,sanitize,resolver,observations,relations,prompts,timeline,consolidate,importer,git_sync,delta_sync}.rs`, preserving all existing public exports and tests.
  3. **Canonical Project Detection & Auto-Creation (`resolver.rs`):**
     - `resolve_project(cwd)` detects via `git_remote` -> `git_root` -> `dir_basename`, detects multi-root parent ambiguity (`project_source = "ambiguous"`, returning `available_projects` + short-lived `recovery_token`), and automatically creates new project keys on the first verified save from any host (e.g., Antigravity opening a brand-new repository), failing closed on unbacked invented names or unresolved ambiguity.
  4. **Full Memory Operations:**
     - `save_observation` with `scope: "project" | "personal" | "global"`, `topic_key` upsert, `capture_prompt`, `project_choice_reason` + `recovery_token`, returning `judgment_required` + pending `candidates[]` (persisting proposed `pm_relations` rows with `sync_id = "rel-<hex>"`).
     - `update_observation(id, ...)` with version archiving; `suggest_topic_key(...)`; `list_projects()`; `pin` / `unpin`; `review_queue` / `mark_reviewed`; `search_observations` supporting `match_mode: "all" | "any"`, `scope`, `obs_type`, `all_projects`, `response_format: "compact"`.
     - `judge_relation(judgment_id, relation, ...)` & `judge_many(...)` & `compare_observations(a, b, relation, confidence, reasoning, model)` (idempotent, cross-project rejection, `not_conflict` caching, `supersedes` propagation).
     - `timeline(obs_id, before, after)` + full session lifecycle (`session_start`, `session_summary`, `session_end`, `session_finalize`).
     - `save_prompt` / `search_prompts` + `capture_passive` (extracting `## Key Learnings:` / `## Aprendizajes Clave:` deduplicated items).
     - `consolidate_observations` (strict preview-by-default returning SHA-256 `fingerprint`, atomic merge on `confirm=true` with drift rejection) + `merge_projects(from_keys, to_key)`.
     - Full-fidelity read-only `import_external_memory_db` (observations, versions, relations, prompts, sessions, topic_key, pinned, review_after, sync_id, secret-scrubbed, symlink & 64 MiB safe).
     - Portable **Git Chunk Sync (`git_sync.rs`)**: secret-scrubbed, deterministic `.kite/memory/*.jsonl` chunks + `manifest.json` (`project` scope strictly — never exports `personal` scope).
     - **Incremental Delta Sync (`delta_sync.rs`)**: `extract_deltas_since(since_seq, exclude_origin, max_bytes)` and `apply_deltas(batch)` with lossless conflict resolution (deterministic `(updated_at DESC, origin_node ASC)` winner, archiving losing bodies in `pm_observation_versions` and creating proposed `conflicts_with` relations on concurrent divergence).
- Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx store:: project_memory:: -- --test-threads=1`.

### S2 — Standalone Memory MCP Server & Complete CLI (`kite-ctx/src/memory_mcp.rs`, `kite-cli-core/src/{memory_cli,harness_cli,ctx_cli}.rs`)
- Verbatim (sanitized):
  > "nos gustaría que pudiéramos conectar nuestro propio sistema con otras aplicaciones mediante MCP o plugin, por ejemplo hacia la aplicación como tal de Antigravity, hacia la aplicación de Claude Code o OpenCode, cualquier otro... para tener la misma memoria unificada."
- Behavior:
  1. Implement a standalone JSON-RPC 2.0 stdio MCP server in `kite-ctx/src/memory_mcp.rs` invoked via `kite ctx memory-mcp` (zero Desktop dependency; reads/writes `~/.kite/ctx/store.db` in WAL mode with `busy_timeout(5s)`).
  2. Expose the full unified `mem_*` toolset: `mem_current_project`, `mem_context`, `mem_search`, `mem_get_observation`, `mem_timeline`, `mem_list_projects`, `mem_doctor`, `mem_save`, `mem_update`, `mem_pin`, `mem_unpin`, `mem_suggest_topic_key`, `mem_consolidate`, `mem_judge`, `mem_judge_many`, `mem_compare`, `mem_review`, `mem_capture_passive`, `mem_save_prompt`, `mem_search_prompts`, `mem_session_start`, `mem_session_summary`, `mem_session_end`, `mem_session_finalize`.
  3. Expose reusable JSON-RPC request dispatch (`handle_memory_mcp_request`) so local MCP Hub (`dispatch/mcp_http.rs`) and VPS Remote Server (`remote/server.rs`) can serve identical Streamable-HTTP MCP at `/mcp/memory`.
  4. Add complete CLI subcommands in `kite-cli-core`:
     - `kite ctx memory-mcp [--cwd <dir>]`
     - `kite ctx memory <current-project|context|search|get|save|update|timeline|judge|compare|review|consolidate|merge-projects|prompts|capture-passive|sessions|sync|import|doctor>`
     - `kite harness <plan|apply|sync|backups|rollback|profile|doctor|migrate-memory>` (wired into `src-tauri/src/bin/kite.rs`).
- Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx memory_mcp::`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core`.

### S3 — Multi-Host Harness Manager & Token-Budgeted `always_on` Rules (`kite-ctx/src/harness/*`)
- Verbatim (sanitized):
  > "Diría que las reglas always on, no es que sean malas... entregan bastante usabilidad y así los agentes saben que están disponibles y no se las saltean como por ejemplo algunas skills a veces."
  > "También la parte de harness manager, poder hacer backups, sincronización."
- Behavior:
  1. Build modular `src-tauri/crates/kite-ctx/src/harness/{mod,types,rules,adapters,planner,backup,profiles,cutover,doctor}.rs`:
     - **Budget-Safe `always_on` Rules (`rules.rs`)**: Compact, high-signal Memory Protocol (~3.5 KB), ODD Workflow (~3.5 KB), and CTX Routing (~1.5 KB) rules totaling ~8.5 KB so 100% stay loaded inline across hosts without budget truncation; preserves user-owned `AGENTS.local.md` and custom files.
     - **8 Host Adapters (`adapters.rs`)**: Antigravity, Claude Code, OpenCode, Cursor, Codex, Gemini CLI, Copilot CLI, Grok — configuring `kite-memory` MCP entry, fail-open hooks (`SessionStart`, `PreToolUse`, `PostToolUse`, `PreCompact`, `Stop`, `SessionEnd`), `always_on` rules, and optional safe permission guardrails (`.env*`, SSH keys, private keys).
     - **Declarative Planner (`planner.rs`)**: Read-only dry-run diff showing exact file actions (`Create | Update | Disable | Skip`) plus per-host `always_on` rule token-budget meter.
     - **Atomic Backup & Rollback (`backup.rs`)**: Snapshots every target file + SHA-256 manifest under `~/.kite/harness/backups/<id>/` BEFORE mutating disk; `rollback(id)` restores exact prior content and removes newly created managed files cleanly; symlink-escape guards on all target paths.
     - **Coordinated Profiles (`profiles.rs`)**: `economic | balanced | deep-audit` aligning `kite-ctx` economy config + harness options.
     - **Reversible External Memory Cutover (`cutover.rs`)**: Read-only preflight inspection + lossless SQLite import + verification + atomic backup & disabling of duplicate legacy external memory MCP/rule entries (reversible via rollback).
     - **Unified Read-Only Doctor (`doctor.rs`)**: Checks DB/FTS5 integrity, split-brain duplicate external MCPs, host `always_on` rule token budgets, hook health, pending judgments, review queue, and sync lag.
  2. All tests run strictly in isolated temp directories (never touching real user home configs during automated tests).
- Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx harness::`.

### S4 — Native `kite-ctx` Synergies (`loop_guard`, `fold_engine`, `env_facts`, `snapshot`, `hooks`, `doctor`)
- Behavior:
  1. **Loop Guard × Memory (`loop_guard/turn.rs`)**: On repeated `fail_sig` nudge, run bounded `<5ms` FTS5 lookup against active `bugfix`/`lesson`/`decision` observations and append up to 2 concise historical precedent lines into the redirect nudge.
  2. **Zero-LLM Passive Capture & Contradiction Flagging (`fold_engine.rs`, `env_facts/fold.rs`)**: On session fold, extract structured `## Key Learnings:` blocks via `capture_passive`, deduplicate against active `env_facts` (zero 3-layer duplication), and mark active observations contradicted by newly verified failures as `needs_review`.
  3. **KV-Cache-Safe `SessionStart` + `PreCompact` Hooks (`snapshot.rs`, `hooks.rs`)**: Include pinned project memory + `personal` preferences + active ODD + `env_facts` + pull-first pointer in `SessionStart` with byte-identical replay via `session_injections`, and handle `PreCompact` / `Stop` / `SessionEnd` fail-open checkpointing.
- Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx loop_guard:: env_facts:: snapshot:: hooks:: doctor::`.

### S5 — Dispatch Hub Bridge, Bidirectional Local ↔ VPS Sync & Remote Cloud HTTP/MCP (`dispatch/*`, `remote/*`, `ctx_bridge.rs`)
- Verbatim (sanitized):
  > "teniendo el sync bidireccional como mencionas eso es un gran acierto... Cosas con la nube o nuestra versión remota, todo eso suma bastante."
- Behavior:
  1. **Dispatch & Tauri IPC Parity (`dispatch/mcp.rs`, `mcp_http.rs`, `mcp_hub.rs`, `ctx_bridge.rs`, `main.rs`):**
     - Extend `kite_memory(target="project")` with full parity (`current_project`, `update`, `judge`, `judge_many`, `compare`, `timeline`, `consolidate`, `merge_projects`, `capture_passive`, `save_prompt`, `search_prompts`, `session_start`, `session_end`, `git_sync`, `doctor`, `scope: "personal"`), enforcing strict read-only role boundaries in `agent_tools.rs`.
     - Mount local `/mcp/memory` route on `mcp_http.rs` and avoid duplicate tool schemas when external `kite-memory` overlaps inside Kite Desktop sessions.
     - Add typed Tauri IPC commands for Memory v2 (`project_memory_timeline`, `project_memory_judge`, `project_memory_compare`, `project_memory_consolidate`, `project_memory_update`, `project_memory_git_sync`, `project_memory_list_conflicts`, `project_memory_sync_remote`) and Harness Manager (`harness_plan`, `harness_apply`, `harness_sync`, `harness_list_backups`, `harness_rollback`, `harness_doctor`, `harness_set_profile`, `harness_migrate_memory`) registered in `main.rs`.
  2. **Bidirectional Remote / VPS Delta Sync & Self-Hosted Remote HTTP/MCP (`remote/memory_sync.rs`, `context_mirror.rs`, `rpc.rs`, `client.rs`, `server.rs`):**
     - Add `memory_sync.push_deltas` (`Steer`), `memory_sync.pull_deltas` (`Observe`), and `memory_sync.status` (`Observe`) RPC methods over Kite's paired-node tunnel, strictly preserving `--no-automations`.
     - Wire debounced outbound push on local memory mutations + on-connect & periodic (60s) inbound pull in `client.rs` so remote/VPS/mobile discoveries flow back into local `~/.kite/ctx/store.db` losslessly.
     - Mount bearer-token authenticated HTTP Memory REST API (`/api/v1/memory/*`) and Streamable-HTTP MCP (`/mcp/memory`) on `remote/server.rs` reusing `PairedDeviceInfo` auth & scopes so paired VPS nodes act as personal self-hosted cloud memory servers.
- Checks: `cargo check --bins`, `cargo test --bin kite-code -- --test-threads=1 ctx_bridge:: dispatch::mcp:: dispatch::mcp_hub:: remote::`, `npm run verify:ipc`.

### S6 — Agent Contract v14 & Prompt Boundary Alignment (`agent_reconcile.rs`, `agent_mind/memory.rs`, `chat/recipe.rs`, `agent_templates.rs`, TS Catalog)
- Behavior:
  1. Keep clean 3-layer separation (`env_facts` -> `kite-ctx` Project/Personal Memory -> `agent_mind` `MEMORY.md`/`CALIBRATION.md`); include bounded `personal` + `project` pull-first digest in `chat/recipe.rs` and `agent_mind/memory.rs`.
  2. Update relevant bundled templates/skills in `agent_templates.rs` with 100% parity in `agentTemplatesCatalog.ts` & `agentPresets.ts`.
  3. Bump `AGENT_CONTRACT_VERSION` from `13` to `14` in `agent_reconcile.rs` with 3-way reconciliation and Agent Doctor rules (split-brain external memory MCP warning, oversized host rule budget warning, unresolved memory conflict queue hint).
- Checks: `cargo test --bin kite-code -- --test-threads=1 agent_reconcile:: agent_mind:: chat::recipe::`, `npm run verify:agent-contracts`.

### S7 — Calm-UX Desktop UI (`ProjectMemoryTab`, `HarnessSection`, `RemoteTab`, ES/EN i18n) & Desktop CDP E2E
- Behavior:
  1. Upgrade `ProjectMemoryTab.tsx` (`Project | Personal | All` scope switcher, Chronological Timeline drawer, Pending Conflicts/Judgments queue, Multi-Select Consolidate preview+confirm modal, Git Chunk Sync export/import, External SQLite Migration wizard, VPS Sync badge).
  2. Build `HarnessSection.tsx` + `HarnessBackupDrawer.tsx` mounted cleanly inside `BrowserTab.tsx` alongside `ContextEconomySection.tsx` (8-Host status matrix, `always_on` Rule Token-Budget meter, `Preview Plan` diff modal, `Sync All`, `Environment Profile` selector, `Backups & Rollback` drawer, External Memory Cutover card).
  3. Upgrade `RemoteTab.tsx` with Bidirectional Memory Sync telemetry (`Pushed`, `Pulled`, `Pending`, `Conflicts`, `Sync Now`, and copyable VPS Streamable-HTTP MCP snippet).
  4. Maintain 100% `AGENTS.md` §1–§2 semantic tokens, zero emoji labels, and ES/EN i18n parity.
  5. Add Desktop CDP E2E spec `scripts/e2e/specs/unified-memory-harness.e2e.mjs` (`1366x840` & `960x680` PNGs + `--sabotage=overlay`) + `docs/qa/catalog.md` entry, followed by blind dual adversarial Neon (`Model: "pro"`) review.
- Checks: `npx tsc --noEmit`, targeted Vitest suites, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, Desktop CDP E2E + sabotage, dual Neon `APPROVE`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1, item 2, item 4`, route: `delegated parallel (Wave 1A Neon)`) — Schema v8->v9 migration in `store.rs` and modular `project_memory/*` core (resolver + ambiguity guard + auto-create, full CRUD, pending judgments/compare, prompts/passive capture, timeline/sessions, atomic consolidate + merge_projects, full importer, Git chunk sync, bidirectional delta sync) with Rust unit tests.
- [x] **T2** (`S3`, Risk: `item 2, item 3, item 5`, route: `delegated parallel (Wave 1B Neon)`) — Implement `kite-ctx/src/harness/*` (budget-safe `always_on` Memory/ODD/CTX rules, 8-host adapters, declarative planner + rule budget meter, atomic backup & rollback, profiles, reversible external memory cutover, unified read-only doctor) with isolated temp-dir Rust unit tests.
- [x] **T3** (`S2`, Risk: `item 3, item 4`, route: `delegated parallel (Wave 2A Neon)`) — Build standalone `kite-ctx/src/memory_mcp.rs` (JSON-RPC 2.0 stdio + reusable HTTP dispatch) and `kite-cli-core` `kite ctx memory*` + `kite harness*` CLI commands with unit tests.
- [x] **T4** (`S4`, Risk: `item 3, item 4`, route: `delegated parallel (Wave 2B Neon)`) — Wire `kite-ctx` synergies: `loop_guard` FTS5 precedent nudges, `fold_engine`/`env_facts` zero-LLM passive capture & contradiction flagging, KV-cache-safe `SessionStart` + `PreCompact` hooks, and `doctor.rs` integration with unit tests.
- [x] **T5** (`S5`, Risk: `item 2, item 3`, route: `delegated parallel (Wave 2C Neon)`) — Extend `dispatch/mcp.rs` (`kite_memory` full parity + read-only gates), `dispatch/mcp_http.rs` (`/mcp/memory`), `dispatch/mcp_hub.rs` (dedup), and `ctx_bridge.rs` (Memory v2 + Harness IPCs).
- [x] **T6** (`S5`, Risk: `item 1, item 2, item 4`, route: `delegated parallel (Wave 2D Neon)`) — Implement bidirectional incremental Local ↔ VPS delta sync (`remote/memory_sync.rs`, `context_mirror.rs`, `rpc.rs`, `client.rs`) and authenticated VPS HTTP/MCP memory endpoints (`remote/server.rs`) preserving `--no-automations`.
- [x] **T7** (`S6`, Risk: `item 1, item 3`, route: `delegated parallel (Wave 2E Neon)`) — Align 3-layer memory injection (`agent_mind/memory.rs`, `chat/recipe.rs`), update templates/catalog parity, and bump `AGENT_CONTRACT_VERSION` `13 -> 14` with Doctor rules in `agent_reconcile.rs`.
- [x] **T8** (`S1`–`S6`, Risk: `item 3, item 5`, route: `inline coordinator`) — Wire `src-tauri/src/main.rs` (`generate_handler![]`), `src-tauri/src/bin/kite.rs` (`harness` CLI), and run batched Cargo checks & tests across `-p kite-ctx`, `-p kite-cli-core`, `--bin kite-code`, and `--bin kite`.
- [x] **T9** (`S7`, Risk: `item 3`, route: `delegated parallel (Wave 3A/3B/3D Neon)`) — Implement upgraded `ProjectMemoryTab` (scope tabs, timeline, conflict resolver, consolidate, Git sync, migration, VPS sync badge), `HarnessSection` + `HarnessBackupDrawer` in `BrowserTab`, and `RemoteTab` bidirectional sync telemetry + EN/ES i18n + Vitest suites.
- [x] **T10** (`S7`, Risk: `item 6`, route: `inline + independent Neon reviewers`) — Run full static gates (`tsc`, Vitest, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`), author & run Desktop CDP E2E `unified-memory-harness` (`1366x840` & `960x680` + `--sabotage=overlay`), execute blind dual adversarial Neon review (`jd-judge-a` + `jd-judge-b`), fix confirmed findings, and achieve `APPROVE`.

---

## Log

- **L1 (2026-12-15 — Initial Request, Scope Alignment & Full Implementation Approval, verbatim sanitized)**:
  > "Mira, hace un tiempo vengo pensando que podríamos llegar a armar un entorno un poco mejor para la aplicación si es que utilizáramos nuestro propio [memory engine]... Diría que podríamos integrarlo y poder modificar y perfeccionar utilizando con kite-ctx y demás cosas... Analiza detenidamente si realmente nos convendría."
  > "Diría que las reglas always on, no es que sean malas... entregan bastante usabilidad y así los agentes saben que están disponibles y no se las saltean como por ejemplo algunas skills a veces... Lo que quiero es la creación y upgrades muy grande para completar todo lo que comentaba. Básicamente utilizarlo en totalidad, reemplazando [external memory MCP], teniendo el sync bidireccional... poder conectar nuestro propio sistema con otras aplicaciones mediante MCP o plugin, por ejemplo Antigravity, Claude Code o OpenCode, cualquier otro... También la parte de harness manager, poder hacer backups, sincronización, cosas con la nube o nuestra versión remota... primero armemos un plan detallado, luego pasemos a la implementación utilizando muchos subagentes en paralelo con Neon."
  > "Si ya no hay nada más que revisar, me gustaría que comenzaras completamente con toda la implementación total. Sí, apruebo absolutamente todo, quiero que comiences como tal la implementación con muchos subagentes en paralelo."
- **L2 (2026-12-15 — Confirmed Totality)**:
  - Matched (18 surfaces): Project resolution + ambiguity guard + auto-creation on first save, structured observations + versioning + update + suggest_topic_key, `project`/`personal`/`global` scopes, pending conflict judgment (`judge`/`judge_many`/`compare`), lifecycle review + zero-LLM contradiction flagging, atomic preview+fingerprint consolidation + project merge, chronological timeline, prompts + passive capture + zero-LLM fold extractor, session lifecycle + compaction recovery, standalone stdio+HTTP MCP (`kite ctx memory-mcp` + `/mcp/memory`) for 8 external hosts + Kite Desktop dedup, full `kite ctx memory` & `kite harness` CLI, portable Git chunk sync (`.kite/memory/`), bidirectional Local ↔ VPS delta sync + authenticated VPS HTTP/MCP endpoint, token-budgeted `always_on` Memory/ODD/CTX rules, transactional Harness Manager (`Plan -> Atomic Backup -> Apply -> Sync -> Rollback -> Doctor`), lossless external SQLite migration & reversible cutover, `kite-ctx` synergies (`loop_guard` precedent hints + `fold_engine` + `env_facts` + KV-safe `snapshot`), and full Desktop UI + Agent Contract v14.
  - Explicitly deferred (1 surface): Separate terminal TUI binary & standalone external Postgres web server (covered natively by Kite Desktop UI + CLI + paired VPS node).
  - Live local machine cutover (`Wave 5` against real user host configs and legacy external memory database paths) remains gated behind explicit user review of the live `kite harness plan` after Wave 4 `APPROVE`.
- **L3 (2026-12-15 — Waves 1–4 Delivered, Dual Blind Neon Hardening Round & Round 2 `APPROVE`)**:
  - Delivered Waves 1–3 across 10 parallel Gemini 4 Neon subagents (`Wave 1A/1B`, `Wave 2A–2E`, `Wave 3A/3B/3D`) plus Coordinator integration (`main.rs` 22 new IPCs, `bin/kite.rs` `harness` CLI, `dispatch/mcp_http.rs` `/mcp/memory`), followed by 4 parallel Neon hardening workers (`Fix-A1/A2`, `Fix-B1/B2`) resolving all 10 Backend/Security findings and all 7 Visual/UX findings caught in Blind Review Round 1:
    - Hardened `memory_guard.rs` against invisible-Unicode prompt-injection/exfiltration bypass (`strip_invisible_unicode` first); blocked foreign-project/`personal`-scope `sync_id` overwrites and `.kite` parent symlinks in `git_sync.rs`; enforced Places authorization on `merge_projects`, `all_projects`, `list_projects`, `list_conflicts`, `search_prompts`, `doctor`, `session_end`, and `session_finalize` in `dispatch/mcp.rs`; eliminated bidirectional relation/session delta-sync ping-pong & `supersedes` churn in `delta_sync.rs`; blocked self-loop `supersedes` hiding in `relations.rs`; unified VPS `/mcp/memory` directly onto `kite_ctx::handle_memory_mcp_request` (full 24-tool parity + Observe/Steer `-32003` gating); fixed Codex TOML `[[array_of_tables]]` stripping, `deleted_at IS NULL` in `harness/doctor.rs`, unattributed `NULL`-project cutover import, legacy `ctx_bridge` sync triggers & `env_facts/fold.rs` `updated_seq` bumps; replaced uncompiled Tailwind utilities in `HarnessSection`/`HarnessBackupDrawer` with semantic `harness-settings.css` + portaled fixed drawer + `.ui-switch__knob`; added cross-project Timeline support, VPS Sync badge, stale `Consolidate (0)` reset guard, and EN/ES pluralization & translations.
  - **Observed Verification**:
    - Rust `kite-ctx`: full crate `333 passed; 0 failed; 1 ignored`; post-hardening targeted `memory_guard:: project_memory:: harness:: env_facts:: memory_mcp::` -> `51 passed; 0 failed` (`2.01s`).
    - Rust `kite-cli-core`: `32 passed; 0 failed` (`6.50s`).
    - Rust `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (`0` errors).
    - Rust `kite-code` targeted suite (`ctx_bridge::`, `dispatch::mcp_hub::`, `remote::memory_sync::`, `chat::recipe::`, `agent_reconcile::tests::agent_contract_v14`): `41 passed; 0 failed` (`4.35s`); `places_restricted` + `kite_memory`: `4 passed; 0 failed` (`1.37s`).
    - Frontend Vitest (`ProjectMemoryTab`, `ProjectRoadmapPanel`, `projectMemory`, `HarnessSection`, `BrowserTab`, `harness`, `RemoteTab.remoteNodes`, `remote`, `remoteNodeStore`, `i18n`, `AgentTemplatesGallery`): **11 files, 87+ passed; 0 failed**.
    - Frontend build (`npm run build` / `tsc && vite build`): **PASS** (`48.75s`).
    - Static gates: `npx tsc --noEmit` (`0` errors), `npm run verify:ipc` (`695` registered / `696` commands, `0` new broken), `npm run verify:design` (`0` blocking errors; `0` warnings on new Harness files), `npm run verify:agent-contracts` (`26` templates / `17` skills / `5` starters, `0` violations), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`, `432` files, `0` leaks), `TitleBar.tsx` untouched.
    - Desktop CDP E2E: `UNIFIED-MEMORY-HARNESS-01` -> `[PASS] (9068ms)` (`1/1`, `consoleErrors=0, pageErrors=0`, 6 fresh PNGs `01`..`06` at `1366x840` & `960x680`) + `--sabotage=overlay` -> `[SABOTAGE CAUGHT] (3590ms)`.
    - Dual Blind Adversarial Neon Reviewers Round 2: Reviewer A (`thread:737d9774`, Backend/Security/Sync) -> **`VERDICT: APPROVE`**; Reviewer B (`thread:bfe732ea`, UX/Visual PNGs/Harness) -> **`VERDICT: APPROVE`**.
  - Risk: item 1, item 2, item 3, item 4, item 5, item 6 (SQLite v8->v9 migration & lossless conflict versioning, secret/Unicode/Places/symlink security hardening, Agent Contract v14 & 22 new IPCs, bidirectional WAL delta sync, transactional Harness backup/rollback, and real Desktop CDP E2E + sabotage + dual blind Neon `APPROVE`).
- **L4 (2026-12-15 — Wave 5 Live Host Cutover & Live Stdio MCP Verification)**:
  - Fixed proxy-wrapped external memory plugin detection & sibling plugin `hooks.json` archival in `harness/adapters.rs` (`harness::` unit tests: `13 passed; 0 failed`), built optimized `--release --bin kite`, and atomically updated installed CLI shims (preserving `.pre-wave5.bak`).
  - Created full SQLite backup (`store-backup-1797362439917335200.db`, `quick_check: ok`) before live migration.
  - Executed `kite harness migrate-memory --apply --profile balanced --json`: imported `2,719` observations (`0` skipped, `19` secrets redacted, `3,237` verified across `23` projects) and `133` sessions; applied `35` host config actions (`13` created, `14` updated, `8` disabled) under transactional backup `1797362531-0001`.
  - Verified live: `kite harness doctor` (`8/8` hosts wired with `kite-memory` MCP & fail-open hooks, `0` split-brain external memory MCPs, `3,661` active obs, `1` verified backup; non-destructive warning preserved on unmanaged legacy text inside `CLAUDE.md`/`AGENTS.md`); `kite ctx memory doctor --json` (`healthy: true`, `schemaVersion: 9`, FTS5 parity `3664/3664` obs & `321/321` prompts); live stdio JSON-RPC probe against `kite ctx memory-mcp` (`INIT_OK server=kite-memory ver=0.3.0`, `TOOLS_LIST_COUNT=24`, `CURRENT_PROJECT=kite (git_remote)`, `SEARCH_OK isError=False`).
