# Context Detox, Unified Memory & Closed-Loop Iterative Skill Learning

Objective: Eliminate raw ODD push-bloat and duplicated guardrails from agent/routine prompts by moving the ODD corpus to pull-only FTS5 retrieval in `kite-ctx`, enforce formal prompt-cache boundaries + progressive skill disclosure + memory security/write-approval, add an iterative `kite_skill` procedural system (`skill_ledger` + `skill_guard` + `/learn`), run a closed-loop post-turn trajectory distillation & background review worker + idle curator, harden proactivity (`ESTOP`, routine KV notepad, missed-run catch-up, quota hold, `script_only`, rolling compaction + pinning + `/btw`), and surface full observability and governance across Kite Desktop and Kite Mobile.
Status: done
Module: agents-and-orchestration
Branch: feat/agents-platform-v4
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_mind::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 routines::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_suggestions::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::mcp::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::`, `npx tsc --noEmit`, `npx vitest run src/components/views/agents/ src/components/views/AgentsView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

- **S1 — Prompt Detox, Pull-Only ODD Index, Progressive Skill Disclosure, Prompt Cache Boundary & Memory Security**:
  - Verbatim:
    > "Okey, excepto, una de las cosas que noté en las últimas iteraciones en los agentes, es que a veces se inyectaban las rutinas. Eh, lo que sería como contexto. Sobre los ODDs, por ejemplo. Cosas que yo dije en esos ODDs y bueno, se les inyectaba muchísima información solamente en el prompt, cosa que está totalmente incorrecta. Y son cosas que tenemos que llegar a corregir porque en ese entonces, o sea, porque al al hacer eso no está aprendiendo sino que está, estamos inyectando muchísima basura en el prompt. Cosa que al final es consumo innecesario. Y que podemos optimizar claramente."
  - Behavior:
    1. Stop re-injecting `render_learned_guardrails_section_for_routine` inside `compile_routine_prompt_with_root_at` (`routines.rs`) and replace inline `render_linked_skills_block` bodies with compact 1-line index references (honoring `always_inline: true` opt-in capped at 1,500 chars).
    2. Strip the inline `extract_odd_taste_profile` (open tasks, dislikes, preferences), 50 `dismissed_titles`, and duplicate pending lists from `build_look_around_instruction_suffix_with_workspace_at` (`agent_suggestions.rs`), keeping server-side deduplication inside `kite_agent_suggest` / `extract_suggestions_from_output_at`.
    3. Keep `sync_odd_corpus_to_project_memory_at` indexing `odd/tasks/*.md` into `kite-ctx` `ProjectMemoryStore` (throttled and pull-only), stop pushing raw ODD quotes into `## Learned Preferences & Guardrails` and verbose `odd_state` into `## Shared Project Memory`, and expose only compact pinned/confirmed items + a count pointer to `kite_memory(search)`.
    4. Switch `instruction_document` (`agent_mind/memory.rs`) to Progressive Skill Disclosure (1-line skill index with `id`, `name`, `description <= 80 chars`, `context_mode`, `uses`, `locked`) unless `always_inline: true` is set.
    5. Split `compile_snapshot_instructions_with_turn_context_at` into `CompiledAgentEnvelope { stable_prefix, volatile_suffix, footprint }` separated by `<!-- KITE_PROMPT_CACHE_BOUNDARY -->`, placing `Recent Connected Conversations`, `Pending Suggestions Hygiene`, `Turn Memory Sync Notices`, `Mid-Session Skill Index Delta`, and `First-Run Rules` strictly in `volatile_suffix`, while scanning `stable_prefix` with `kite_ctx::kv_aligner::scan_volatile_tokens`.
    6. Wrap rendered `MEMORY.md`/`USER.md`/`Shared Project Memory` in `<memory-context>` XML fences with fence-tag stripping, apply `redact_sensitive_memory_text` + invisible-Unicode/injection scanning across all memory write paths (`write_agent_memory_at_with_budget`, `write_agent_memory_topic_at`, `kite_memory`), and add an optional `pending-writes.json` (`write_approval`) staging queue.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_mind::`, `routines::`, `agent_suggestions::`.

- **S2 — Iterative Skill Engine (`kite-ctx` Ledger + Guard, Enriched Meta, `kite_skill` MCP Tool & `/learn`)**:
  - Verbatim:
    > "Y claro, esta parte de las skills es algo que también tenemos que abarcar. ... aprende más que nada utilizando y refinando las skills. Básicamente es un proceso iterativo en que cada vez que ejecuta, tal vez corrija algo de las skills o las mejore. Entonces, son cosas que también tenemos que llegar a implementar, optimizar y corregir."
  - Behavior:
    1. Add `skill_ledger.rs` (content-addressed SHA-256 blobs + append-only JSONL + atomic fail-closed `rollback_entry`) and `skill_guard.rs` (deterministic static security + authoring linter including `<= 80` char description guidance, slug validation, secret/exfil/injection detection, and diff-based patch scanning) to `kite-ctx`.
    2. Extend `SkillMeta` in `agent_mind/skills.rs` with backwards-compatible fields (`origin`, `state`, `locked`, `pinned`, `always_inline`, `views`, `patches`, `friction_count`, `last_patched_at`, `created_at`, `related_skills`) and package-aware ops (`view`, `create`, `patch`, `archive` to `.archive/`, `restore`). Enforce hybrid autonomy: `origin == "agent"` unlocked skills mutate directly with ledger+guard; `origin == "user"` or `locked == true` stage into `pending-writes.json`.
    3. Add `kite_skill` MCP tool (`list`, `view`, `create`, `patch`, `archive`, `history`, `rollback`) in `dispatch/mcp.rs`, track per-thread viewed skills for turn review, emit mid-session `## Skill Index Delta` into `volatile_suffix`, and register `/learn` slash command support.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `agent_mind::`, `dispatch::mcp::`.

- **S3 — Closed-Loop Trajectory Distillation, Background Review Worker & Idle Curator**:
  - Verbatim:
    > "Considera que también nosotros tenemos un sistema bastante grande llamado kit SDX. Y bueno, ahí podemos ampliarlo, utilizar mejormente la memoria. Em bueno, muchísimas cosas realmente."
    > "Okay, sí me parecen correctas tus consideraciones, entonces quiero que continúes con la recomendación. Me parece que debemos continuar arduamente, luego al final ya haremos un un análisis de cómo utilizar. ¿Cuál es el comportamiento? ¿Qué es lo que aprende? ¿Qué no? De distintos tipos de cosas."
  - Behavior:
    1. Add `trajectory_distiller.rs` in `kite-ctx` using `crusher` to compress tool outputs while preserving `<tool_call>`/`<tool_result>` pairs, error recoveries, loaded skill IDs, and user correction hints into a `<= 6,000`-char `DistilledEpisode`.
    2. Add `skill_curator.rs` in `kite-ctx` with `.curator_state.json` first-run grace (`interval_hours`), deterministic lifecycle (`active -> stale -> archived`) skipping `pinned`/`locked`/routine-referenced/`uses == 0` under `stale_after_days`, `dry_run` preview, and opt-in consolidation prep.
    3. Add `agent_mind/review_loop.rs` with dual-counter `ReviewSignals` (`tool_iters_since_skill_review`, `turns_since_memory_review`, immediate trigger on `skill_used_with_friction`), coalescing `ReviewIdleQueue`, and async headless background execution using configured fast subagent model + strict tool whitelist `["kite_skill", "kite_memory"]` hooked into `chat/runtime/settle.rs`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `agent_mind::`.

- **S4 — Resilient Proactivity, Global `ESTOP`, Rolling Compaction, Message Pinning & `/btw`**:
  - Behavior:
    1. Add persistent global `ESTOP` (`estop_active`, `estop_reason`, `estop_activated_at_unix_ms`) checked in `routines::tick_due_routines_at`, `chat/runtime/spawn.rs`, and `agent_groups.rs`, with IPC `get_estop_status`, `activate_estop`, `resume_estop`.
    2. Add per-routine KV notepad (`16 KB`/key, `64 KB`/routine) via `kite_routine`, `missedRunPolicy` (`skip` | `catch_up_once` with grace window), `quotaHoldUntilMs` on 429/quota exhaustion, and `script_only` zero-token routine execution with conditional agent escalation.
    3. Upgrade `plan_thread_window` (`chat/runtime/turn.rs`) to preserve `pinned: true` items and fold `dropped_items` into a cached rolling summary while respecting `KvAligner::evaluate_net_cost`; add `pin_thread_item` and `/btw` (`ask_thread_side_question`) read-only ephemeral query IPC.
  - Checks: `routines::`, `chat::runtime::`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`.

- **S5 — Desktop Observability & Governance UI (`AgentsView`, `AgentMemoryTab`, `AgentSkillsTab`, `ChatView`)**:
  - Behavior:
    1. Add Prompt Footprint Meter inside `AgentMemoryTab.tsx` backed by `get_agent_prompt_footprint`.
    2. Add Skill Evolution badges (`origin`, `state`, `locked`, `pinned`, `alwaysInline`, `uses`/`patches`, guard status), lock/pin/inline toggles, Ledger Diff/Rollback drawer, Archived restore, and `Run Curator (Dry Run)` inside `AgentSkillsTab.tsx`.
    3. Surface `pending-writes.json` approval cards (Approve/Reject & batch actions) in `AgentControlPanel.tsx` / `AgentMemoryTab.tsx`, and mount `GlobalEstopControl` inside the Automation/Governance tab (`playbooks` | `audit`) with 2-step arming (`confirmBeforeActivate`), rendering `bannerOnly` (`null` when inactive) across `chats` and other agent tabs (preserving protected `TitleBar.tsx` mode switcher).
    4. Add `'graph'` (`/journey`) interactive SVG subview in `AgentMemoryTab.tsx` linking skills, `ProjectMemoryStore` observations/relations, `SOUL.md`, and threads, plus `/btw` & `/learn` composer command support and message pin button in `ChatView`.
  - Checks: `npx tsc --noEmit`, `npx vitest run src/components/views/agents/ src/components/views/AgentsView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`.

- **S6 — Mobile RPC & `kite-mobile` Parity**:
  - Behavior:
    1. Expose `routine.list|run|toggle`, `agent.skills.list|toggle|set_flags|rollback`, `agent.pending_writes.list|approve|reject`, and `system.estop.status|activate|resume` in `src-tauri/src/remote/rpc.rs` + events in `events.rs`.
    2. Update `kite-mobile` (`src/wire/protocol.ts`, `src/state/kiteStore.ts`, `src/notifications/rules.ts`, `app/(tabs)/agents.tsx`) with Zod schemas, notification handling, Routines drawer, Pending Learning Approvals cards, and `E-STOP` toggle/banner.
  - Checks: `remote::`, `kite-mobile` `npx tsc --noEmit` & `npx vitest run`.

---

## Tasks

- [x] **T1 (S1)**: Prompt Detox, Pull-Only ODD Index, Progressive Skill Disclosure, `PromptCacheBoundary` & Memory Security — Route: `inline`
- [x] **T2 (S2)**: `kite-ctx` `skill_ledger` + `skill_guard`, Enriched `SkillMeta`, `kite_skill` MCP Tool & `/learn` — Route: `inline` + coordinator wiring
- [x] **T3 (S3)**: `kite-ctx` `trajectory_distiller` + `skill_curator`, `ReviewSignals` & Async Background Review Worker — Route: `delegated` (parallel workers + coordinator wiring)
- [x] **T4 (S4)**: Global `ESTOP`, Routine KV Notepad / Catch-up / Quota-Hold / `script_only`, Rolling Compaction, Pinning & `/btw` — Route: `delegated` (parallel workers + coordinator wiring)
- [x] **T5 (S5)**: Desktop Governance UI (Footprint Meter, Skill Ledger/Rollback, Pending Writes, Graph View, `E-STOP`, `/btw` & `/learn`) — Route: `delegated` (parallel workers + coordinator wiring)
- [x] **T6 (S6)**: Mobile RPC (`remote/rpc.rs` + `events.rs`) & `kite-mobile` Parity — Route: `delegated` (parallel worker + coordinator wiring)
- [x] **T7 (S5)**: Scoped `GlobalEstopControl` placement & 2-step arming confirmation (`GlobalEstopControl.tsx`, `AgentsView.tsx`, `governance.css`) — Route: `inline`

---

## Log

- **L1 (2026-12-09)**:
  > "Okey, excepto, una de las cosas que noté en las últimas iteraciones en los agentes, es que a veces se inyectaban las rutinas. Eh, lo que sería como contexto. Sobre los ODDs, por ejemplo. Cosas que yo dije en esos ODDs y bueno, se les inyectaba muchísima información solamente en el prompt, cosa que está totalmente incorrecta. Y son cosas que tenemos que llegar a corregir porque en ese entonces, o sea, porque al al hacer eso no está aprendiendo sino que está, estamos inyectando muchísima basura en el prompt. Cosa que al final es consumo innecesario. Y que podemos optimizar claramente. Entonces, bueno, considerando varias de las cosas que me comentaste, me gustaría comenzar y armar un plan. de implementación. Y claro, esta parte de las skills es algo que también tenemos que abarcar. ... Básicamente es un proceso iterativo en que cada vez que ejecuta, tal vez corrija algo de las skills o las mejore. Entonces, son cosas que también tenemos que llegar a implementar, optimizar y corregir. ... Considera que también nosotros tenemos un sistema bastante grande llamado kit SDX. Y bueno, ahí podemos ampliarlo, utilizar mejormente la memoria. ... Okay, sí me parecen correctas tus consideraciones, entonces quiero que continúes con la recomendación. Me parece que debemos continuar arduamente, luego al final ya haremos un un análisis de cómo utilizar. ¿Cuál es el comportamiento? ¿Qué es lo que aprende? ¿Qué no? De distintos tipos de cosas."
  - Clean-room policy: Zero external product names anywhere in ODD, code, comments, UI, or tests.
  - Behavioral baseline confirmed: Hybrid skill autonomy (`origin=agent` autonomous with `skill_guard` + `skill_ledger` rollback; `origin=user` or `locked=true` staged for approval), ODD corpus 100% pull-only via `kite-ctx` FTS5, Progressive Skill Disclosure by default (`always_inline` opt-in), async background review worker with strict `[kite_skill, kite_memory]` whitelist.
- **L2 (2026-12-09 — Verification Closeout)**:
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: exit 0 (`kite` & `kite-code`).
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`: `184 passed; 0 failed; 1 ignored`.
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_mind:: dispatch::mcp:: routines:: estop:: chat::runtime:: chat::runtime_tests:: chat_commands:: remote:: agent_groups::`: `326 passed; 0 failed; 1 ignored` (`1419 filtered out`).
  - Desktop frontend (`npx tsc --noEmit`, `npx vitest run` -> `24 files / 265 tests passed`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`): exit 0 (`[PASS] Zero new broken IPC contracts detected`, `Errors: 0` on `verify:design`, zero reference leaks).
  - Mobile (`c:\Users\PC\Desktop\Proyectos\kite-mobile`): `npx tsc --noEmit` exit 0, `npx vitest run` `31 files / 287 tests passed`.
  - Live Desktop CDP E2E (`npm run verify:desktop:e2e`) and manual interactive QA remain pending confirmation.
- **L3 (2026-12-09)**:
  > "Em me aparecen algunas advertencias de global emergency stop active no sé a qué se deben esto aparece en cada uno de los agents cosa rara la verdad es algo que también tenemos que llegar a corregir"
  - Scoped `GlobalEstopControl` in `AgentsView.tsx`: moved the trigger bar to the Automation/Governance tab (`playbooks` | `audit`) with `confirmBeforeActivate` 2-step arming (`E-STOP` -> `Confirm E-STOP` / `Cancel`), and switched all other agent views to `bannerOnly` (renders `null` when inactive, zero border chrome when normal, and `Global Emergency Stop Active` + 1-click `Resume` only while active).
