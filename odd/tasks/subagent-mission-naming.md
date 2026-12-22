# Subagent Mission-Based Naming & Functional Role Labels

- **Slug**: `subagent-mission-naming`
- **Status**: `completed`
- **Module**: Dispatch MCP/CLI, ACP Subagent Metadata, Subagent Spawn & Lifecycle, Chat & Inspector Subagent UI (`src-tauri/crates/kite-acp/`, `src-tauri/src/dispatch/`, `src-tauri/src/dispatch_wire/`, `src-tauri/src/chat/subagents/`, `src/lib/subagentIdentity/`, `src/components/views/chat/`, `src/components/views/subagents/`, `src/components/app/AppWorkbenchAdapter.tsx`)
- **Scope Tier**: Tier 3 (Public MCP/CLI schema addition, Rust/TS `SubagentRun` & `SubagentMeta` contract extension, multi-view subagent UI update, agent instruction & contract bump)
- **Risk**: `item 1 (persisted SubagentRun/SubagentMeta backward compatibility with existing threads lacking title), item 3 (MCP kite_subagent_run / kite_swarm schemas, CLI --title flag, Rust<->TS JSON contracts), item 6 (multi-surface UI consistency across chat cards, RightDock overview/inspector, Center Workbench sheet/tabs, and Swarm roster)`
- **Agent Impact**: Adds optional `title` and `titles` parameters to `kite_subagent_run` (and `title` to `kite_swarm` members) in `src-tauri/src/dispatch/mcp/schemas/core.rs`, updates `kite-dispatch` manual and thread rules in `src-tauri/src/dispatch/cli/docs.rs` (`< 2048` bytes) to instruct agents to pass concise mission titles alongside `--role <slug>`, and bumps `AGENT_CONTRACT_VERSION` (`18 -> 19`) in `src-tauri/src/agent_reconcile.rs`. Existing role profiles, permissions, autonomy policies, bundled skills, and templates remain backward-compatible; verified via `npm run verify:agent-contracts`.
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-acp`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::cli:: dispatch::mcp:: chat::subagents::`, `npx vitest run src/lib/subagentIdentity/ src/components/views/chat/SubagentActivityCard.test.tsx src/components/views/chat/subagents/SubagentWorkbenchSurface.test.tsx src/components/views/subagents/SubagentInspectorView.test.tsx src/components/views/subagents/SwarmBoardInspector.test.tsx src/components/app/AppWorkbenchAdapter.test.tsx`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Non-Goals

- Does NOT replace or break the 16 built-in role slugs (`tracker`, `hunter`, `sentinel`, `scout`, `watcher`, `frontend`, `backend`, `debugger`, `refactorer`, `tester`, `docs`, `researcher`, `architect`, `analyst`, `security`, `perf`) or custom `.kite/agents/*.md` roles for permissions, read-only MCP subsets, model-tier routing, or daemon tiers.
- Does NOT remove Pack character avatars (`Alpha`, `Tracker`, `Hunter`, `Sentinel`, `Scout`, `Watcher`) or `@handle` mention routing from Swarm (`La Manada`) surfaces.
- Does NOT introduce LLM/network calls on the spawn hot path to generate subagent titles (fallback derivation MUST be 100% deterministic, local, and instantaneous).
- Does NOT alter protected shell chrome (`36px` top band, `<WindowCaptionOverlay />`, `26px` `<StatusBar />`).

---

## Specs

- **S1 — Separate Mission Title from Execution Role Profile**:
  - Verbatim (sanitized):
    > "en sí no quiero como cambiar en gran parte lo que se hace con los roles, sino que quiero cambiar los nombres simplemente o algo por cómo se les está llamando. Para que quede mejor porque si se lanzan, no lo sé, cinco agentes que tienen el mismo nombre, choca un poco con las tareas que realmente se están realizando... que en su nombre tengan algo relacionado con su función... llamarlos por lo que van a hacer."
  - Behavior:
    1. `kite_subagent_run` accepts optional `title` (string, concise 2–6 word mission name for a single run) and `titles` (string array aligned with `tasks[]` for parallel batch runs); CLI `kite dispatch run --via thread` accepts repeatable `--title "<label>"`. `kite_swarm` `action='add'` and `members[]` accept optional `title` (keeping `name` as the `@mention` roster handle).
    2. `SubagentMeta`, `SubagentRun`, `SwarmMember`, and child thread JSON (`subagentTitle`) carry optional `title?: string | null` while keeping `role` strictly as the execution profile / slug (never mutating `role` with `#1`/`#2` suffixes when a role profile is active).
    3. When `title` is omitted on single or parallel batch runs, Kite deterministically derives a concise mission title locally from each individual task prompt (stripping role preambles, markdown/code noise, and ES/EN filler words, capped cleanly ~48 chars) and disambiguates duplicate identical tasks (`"Label #1"`, `"Label #2"`), so launching 5 parallel workers with the same role profile NEVER produces 5 identical `"hunter"` labels.

- **S2 — Functional Role Labels & Backward-Compatible Presentation**:
  - Behavior:
    1. Provide one shared frontend helper (`src/lib/subagentIdentity/subagentRoleLabels.ts`) that formats visible profile chips with clear functional names (`tracker -> Explorer`, `hunter -> Implementer`, `sentinel -> Reviewer`, `scout -> UI QA`, `watcher -> Monitor`, plus clean title-cased names for `frontend`, `backend`, `debugger`, `refactorer`, `tester`, `docs`, `researcher`, `architect`, `analyst`, `security`, `perf`, `browser`, `android`, `reviewer`) while preserving underlying slug matching and Swarm Pack visuals.
    2. `formatSubagentDisplayTitle(run, locale)` resolves primary display titles in priority order: explicit `run.title` -> free-form non-slug `run.role` -> concise mission title derived from `run.prompt` -> `@swarmMemberName` -> functional role label -> localized `"Subagent"` fallback. Historical/persisted runs lacking `run.title` immediately display meaningful task-based names + functional role chips without requiring DB migration.
    3. Suppress redundant role chips whenever the formatted functional role label matches the primary display title (case-insensitive).

- **S3 — Consistent UI Display Across Every Subagent Surface**:
  - Behavior:
    1. Chat timeline rows (`SubagentActivityCard.tsx`), RightDock overview cards (`SubagentRunCard.tsx`), RightDock inspector header (`SubagentInspectorHeader.tsx`), Center Workbench subagent sheet/switcher (`SubagentSheetHeader.tsx`, `SubagentWorkbenchSurface.tsx`, `subagentSheetHelpers.ts`), and Center Workbench tab titles (`AppWorkbenchAdapter.tsx`) all display the mission title as primary heading and the functional role badge as secondary metadata.
    2. Swarm roster (`SwarmRosterTab.tsx`) preserves `@handle` mentions and Pack avatars while preferring `member.title` (falling back to clean brief headline) and functional role labels where role metadata is shown.

- **S4 — Agent Instructions & Contract Parity**:
  - Behavior:
    1. Update `src-tauri/src/dispatch/mcp/schemas/core.rs` and `src-tauri/src/dispatch/cli/docs.rs` (`compose_manual_with` & `compose_thread_rules_markdown_with`, keeping compact thread rules `< 2048` bytes) to document `title` / `titles` (`--title`) and instruct orchestrators to provide concise task-oriented titles alongside `--role <slug>`.
    2. Bump `AGENT_CONTRACT_VERSION` in `src-tauri/src/agent_reconcile.rs` (`18 -> 19`) and verify `npm run verify:agent-contracts` passes cleanly.

---

## Tasks

- [x] **T1 (S1, S4)**: Add `title` field to `SubagentMeta` (`src-tauri/crates/kite-acp/src/types/descriptors.rs` & `meta.rs`) and add deterministic mission-title derivation helper (`src-tauri/src/chat/subagents/title.rs`) + `title` support across `SubagentRun`, `SwarmMember`, `ChildSubagentSpawnParams`, `spawn.rs`, `record.rs`, and `lifecycle.rs` (including batch `tasks[]` per-task title derivation without mutating `role` slugs). Add Rust unit tests in `kite-acp` and `chat::subagents::`. `Risk: item 1, item 3`.
- [x] **T2 (S1, S4)**: Wire `title` / `titles` in MCP (`src-tauri/src/dispatch/mcp/schemas/core.rs`, `handlers/subagents.rs`, `handlers/swarm.rs`), CLI `--title` (`parse_run.rs`, `types.rs`, `execute.rs`, `parse_cmd.rs`), dispatch policy/port/wire (`policy/types.rs`, `policy/ops/run.rs`, `port.rs`, `dispatch_wire/protocol.rs`, `dispatch_wire/swarm.rs`), update `docs.rs` (`< 2048` bytes), and bump `AGENT_CONTRACT_VERSION` (`18 -> 19`) in `agent_reconcile.rs`. Add Rust unit tests in `dispatch::cli::` and `dispatch::mcp::`. `Risk: item 3`.
- [x] **T3 (S2, S3)**: Add `src/lib/subagentIdentity/subagentRoleLabels.ts` + unit tests, extend TS `SubagentRun` / `ChatItemSubagentMeta` / `SwarmMember` (`src/types/index.ts`), and wire mission-title primary display + functional role chip across `SubagentActivityCard.tsx`, `SubagentRunCard.tsx`, `SubagentInspectorHeader.tsx`, `SubagentSheetHeader.tsx`, `subagentInspectorHelpers.ts`, `subagentSheetHelpers.ts`, `SubagentWorkbenchSurface.tsx`, `AppWorkbenchAdapter.tsx`, and `SwarmRosterTab.tsx`. Add/update Vitest suites. `Risk: item 3, item 6`.
- [x] **T4 (S1–S4)**: Full verification & closeout: `cargo test -p kite-acp`, `cargo check --bins`, targeted `cargo test --bin kite-code`, `npx tsc --noEmit`, targeted Vitest suites, `verify:ipc`, `verify:design`, `verify:agent-contracts`, sanitizer, ODD & memory sync. `Risk: item 6`.

---

## Log

- **2026-12-21**: User requested replacing generic Pack codename labels (`Hunter`, `Sentinel`, etc.) shown for spawned subagents with clear task/function-oriented names so launching multiple subagents (e.g. 5 parallel workers) distinguishes what each one is actually doing without overhauling the underlying role system. Aligned on Option 1 (separate mission `title`/`titles` with deterministic task-derived fallback + functional role labels on secondary chips while preserving internal role slugs, permissions, routing, and Swarm Pack visuals).
- **2026-12-21 (Closeout)**: Completed T1–T4 end-to-end. Verified: `cargo test -p kite-acp` (22/22 PASS), `cargo check --bins` (exit 0), `kite-code` unit suites (`chat::subagents::{title,spawn,record,lifecycle}::` + `dispatch::cli::` + `dispatch::mcp::` 82/82 PASS; `chat::subagents::tests::` 53/53 PASS [52/52 + `heavy_parent` 1/1 isolated]; `chat::swarm::tests::` 31/31 PASS; `dispatch::policy::tests::` 27/27 PASS), `npx tsc --noEmit` (exit 0), Vitest 7/7 files / 106/106 tests PASS, `verify:design` PASS (0 errors / 12 files), `verify:ipc` PASS (752 registered), `verify:agent-contracts` PASS (`AGENT_CONTRACT_VERSION = 19`), sanitizer `[AUDIT CLEAN]` (1,034 files).
