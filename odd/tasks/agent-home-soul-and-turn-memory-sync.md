# Agent Home (`SOUL.md`, `MEMORY.md`, `memory/<topic>.md`) & Turn Memory Sync

Status: completed
Objective: Give every Kite Code agent an inspectable, file-backed workspace home (`SOUL.md`, `MEMORY.md`, `memory/<topic>.md`, `agent.json`, generated `AGENTS.md` + `CLAUDE.md`) with deterministic SHA-256 turn-to-turn diff sync, explicit fact forgetting, and a structured first-run onboarding contract.
Branch: `feat/agents-platform-v4`. Do not commit on `main`.
Delivery strategy: Wave 1 delegated subagent (`B1`) on disjoint `agent_mind` + `agentHome` surface, followed by parent `main.rs` / `dispatch/mcp.rs` / `ipc/index.ts` wiring and full Rust + Vitest + Tier 3 CDP E2E verification.
Constraints: Maintain clean-room product terminology; keep backwards-compatible sync with legacy `memory.txt`; validate topic slugs strictly to block path traversal (`..` / absolute paths) and cap at 100 topic files (20KB each).
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_mind`, `node ./node_modules/vitest/vitest.mjs run src/components/views/agents/AgentMemoryTab.test.tsx`.

---

## Specs

### S1 — File-Backed Agent Home (`SOUL.md`, `MEMORY.md`, `memory/<topic>.md`, `agent.json`)
- **Verbatim**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **Behavior**:
  1. Under `<agents_root>/<agent_id>/`, manage editable `SOUL.md`, `MEMORY.md` (kept transparently synchronized with legacy `memory.txt` so existing agents retain every entry), `memory/<topic>.md` topic files, `agent.json` profile snapshot, and generated `AGENTS.md` + `CLAUDE.md` (`@AGENTS.md` pointer header + compiled instruction bundle).
  2. Enforce strict path validation on topic slugs (lowercase alphanumeric/hyphen/underscore, max 100 topic files, max 20KB per file), rejecting any parent traversal or absolute path.
  3. Provide typed IPC commands `load_agent_soul`, `write_agent_soul`, `list_agent_memory_topics`, `read_agent_memory_topic`, `write_agent_memory_topic`, `delete_agent_memory_topic` with optimistic/safe persistence.
- **Checks**: Rust tests for home initialization, legacy `memory.txt` bidirectional sync, and topic cap/size/traversal guards.

### S2 — Deterministic Turn Delta Sync, `forget --fact`, & First-Run Rules
- **Behavior**:
  1. Persist SHA-256 hashes per home file (`mind_hashes.json`) and expose `compute_agent_mind_turn_delta` (`compute_agent_mind_turn_delta_at`) returning minimal line-level diffs whenever `SOUL.md`, `MEMORY.md`, or `memory/*.md` changed externally between turns.
  2. Provide `forget_agent_memory_fact` (`forget_memory_fact_at`) removing matching memory lines across `MEMORY.md` and `memory/*.md`, syncing `memory.txt` + `AGENTS.md`, and returning removed line counts/matches.
  3. Compile `SOUL.md`, `memory/*.md` topic index/excerpts, active turn-delta notices, and first-run onboarding guidance (`FIRST_RUN_RULES` when completed turn count is 0) into `compile_snapshot_instructions_with_context_at`.
  4. Expose `forget_fact`, `write_topic`, and `list_topics` actions on MCP `kite_memory`.
- **Checks**: Rust unit tests in `agent_mind/tests.rs` verifying hash delta computation, fact forgetting across `MEMORY.md` + topics, and first-run rules injection.

### S3 — Agent Memory & Home UI (`AgentMemoryTab.tsx`)
- **Behavior**:
  1. Extend `AgentMemoryTab.tsx` with structured sections/tabs for `Soul (SOUL.md)`, `Core Memory (MEMORY.md)`, `Topics (memory/*.md)` (create/edit/delete), and an inline `Forget Fact` action using design-token styling in `agent-home.css` (zero hardcoded hex colors, zero static inline style props).
- **Checks**: `AgentMemoryTab.test.tsx` tests covering Soul editing, topic CRUD, and Forget Fact IPC flows.

---

## Tasks

- [x] **T1** (`S1, S2`, Risk: `item 1 (persisted agent home markdown format alongside legacy memory.txt)`, Route: `delegated (Wave 1 subagent B1)`): Implemented `src-tauri/src/agent_mind/home.rs`, integrated into `mod.rs`, `memory.rs`, `service.rs`, wired turn-settled SHA-256 snapshot recording in `chat/runtime/settle.rs`, and verified with `cargo test agent_mind settle::tests` (included in `97/97` pass).
- [x] **T2** (`S3`, Risk: `none`, Route: `delegated (Wave 1 subagent B1)`): Created `src/lib/ipc/agentHome.ts` and `src/components/views/agents/agent-home.css`, extended `src/components/views/agents/types.ts`, updated `AgentMemoryTab.tsx`, and verified `AgentMemoryTab.test.tsx` + `tsc --noEmit` (`0` errors).
- [x] **T3** (`S1, S2`, Risk: `item 3 (new IPC commands & MCP memory actions)`, Route: `inline (parent shared integration)`): Registered all 8 commands in `src-tauri/src/main.rs`, extended `kite_memory` in `src-tauri/src/dispatch/mcp.rs`, re-exported in `src/lib/ipc/index.ts`, and passed consolidated Tier 3 `verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a`, `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`).

---

## Log

- **L1 (2026-11-28 — User Authorization)**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **L2 (2026-11-28 — Hardening & Unit/Static Reconciliation)**:
  - Reconciled with `odd/tasks/agents-v4-fixes-and-live-control.md` (`T4` Turn Memory Sync snapshot in `settle.rs`, `T5` live `kite:agent-turn-settled` bridge). All Cargo (`97/97`), Vitest (`100/100`), `tsc`, `verify:ipc`, `verify:design`, and sanitizer checks passed; `T3` remains open strictly for live Desktop CDP `verify:gate`.
- **L3 (2026-12-08 — Consolidated Tier 3 Gate PASS & Independent Visual Verifier Closeout on `T3`)**:
  - Verified live via consolidated Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`, `consoleErrors=0, pageErrors=0`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a` & `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`). Closed `T3 [x]` and marked `Status: completed`.
  - **Risk:** `Risk: none (consolidated Tier 3 verification gate closeout)`.
