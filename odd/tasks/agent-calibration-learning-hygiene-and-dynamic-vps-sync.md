# Agent Calibration Rubric, Learning Hygiene & Dynamic N-Agent VPS Sync

- **Slug**: `agent-calibration-learning-hygiene-and-dynamic-vps-sync`
- **Status**: `In Progress`
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Scope Tier**: `Tier 3 (Agent Mind Compilation, Autonomous Learning Loop, Evolution Debate Rubric, Git Steward Handoff, Dynamic Cross-Host Mirroring & Contract v12)`
- **Agent Impact**: Adds global + per-agent Builder Taste & Calibration Rubric (`CALIBRATION.md`) into `src-tauri/src/agent_mind/` prompt compilation (`CompiledAgentEnvelope`) and `Evolution Architect` Scout/Judge prompts (`src-tauri/src/agent_campaigns/debate.rs`); hardens autonomous learning (`learning.rs`, `review_loop.rs`, `memory.rs`, `consolidation.rs`) to block ephemeral voice filler, recursive prompt echoes, cross-workspace leakage, and internal-thread `Learning Review` storms; updates bundled templates (`argos` v5->v6, `evolution-architect` v6->v7, `git-steward` vNext, `spec-keeper` vNext, `product-owner` vNext) in `src-tauri/src/agent_templates.rs` with full frontend parity in `src/components/views/agents/agentTemplatesCatalog.ts` and `agentPresets.ts`; adds opt-in end-of-feature `Git Steward` thread handoff in `src-tauri/src/chat/runtime/settle.rs`; upgrades `src-tauri/src/remote/context_mirror.rs` (`schemaVersion: 2`) to dynamically auto-sync all `N` registered agents (profiles, `SOUL.md`, `CALIBRATION.md`, `MEMORY.md`, topics, `learned.json`, `dismissedTitles`) from Local Desktop to paired remote nodes while preserving `--no-automations`; bumps `AGENT_CONTRACT_VERSION` from `11` to `12` in `src-tauri/src/agent_reconcile.rs` with 3-way reconciliation and Doctor rules; verified by `npm run verify:agent-contracts`.
- **Risk**: `item 1 (persisted agent memory/learned migration & contract v12 reconciliation), item 2 (cross-host sanitization & --no-automations isolation), item 3 (shared agent_mind prompt compilation, context_mirror RPC v2 & template parity)`
- Does not modify protected zones (`src/components/TitleBar.tsx` mode switcher).

---

## Specs

### S1 — Builder Taste & Per-Agent Calibration Rubric + Rebalanced Evolution Debate
- Verbatim:
  > "La idea es que no sean tan técnicos algunas sugerencias, eso está bastante bien."
  > "Está entre la opción uno y dos... upgrades macro de producto/UX y capacidades nuevas... y la opción híbrida también es buena... a veces unas reestructuraciones... si modificamos algo y eso tiene que llevar a modificar otra cosa, también requiere como un refactor."
  > "Esos son archivos que tenemos que llegar a corregir y modularizar, entonces son patrones que podemos llegar a corregir autónomamente o mediante sugerencias. Pero claro, tienen que tener cierto contexto y mejor capacidad de abarcamiento. Por ejemplo, si hay muchos archivos y solamente se está considerando uno que pase 3000 líneas, y siendo que sean varios que pasen las 3000, habría que hacer como una revisión más específica."
- Behavior:
  - Create `src-tauri/src/agent_mind/calibration.rs` managing a global shared `<agents_root>/CALIBRATION.md` and optional per-agent `<agents_root>/<agent_id>/CALIBRATION.md` (sanitized, bounded `<= 1,600` chars per layer, atomic writes, triggers debounced VPS mirror sync).
  - Inject a `## Builder Taste & Calibration` section into `CompiledAgentEnvelope` (`stable_prefix` in `src-tauri/src/agent_mind/memory.rs`) whenever global or per-agent calibration content exists, tracked cleanly in `PromptFootprint`.
  - Expose Tauri IPC commands (`get_agent_calibration`, `save_agent_calibration`) and register them in `src-tauri/src/main.rs` + `src/lib/ipc/` + `kite_memory` calibration topic/action access so both UI and Argos can inspect/update calibration cleanly.
  - Inject the compiled calibration rubric into `Evolution Architect`'s `build_scout_prompt`, `build_judge_a_prompt`, and `build_judge_prompt` (`src-tauri/src/agent_campaigns/debate.rs`):
    - **Hybrid macro bar**: accept (a) macro product/UX/visual upgrades adapted with Kite's own identity (clean-room, zero external product references) and (b) **holistic, multi-file systemic refactors** (e.g., auditing all oversized monoliths in a domain/pattern before proposing a coherent modularization wave — rejecting tunnel-vision single-file cleanups when sibling monoliths exist).
    - **Card-face non-technical rule**: suggestion & proposal titles and summaries must use plain, outcome-focused language; code paths and technical details stay inside `technicalDetails`/`ask`.
    - **Rebalanced Blind Judge B (`skeptic_blast_radius`)**: evaluate real contract safety, protected-zone integrity, and **holistic scope completeness** (flagging narrow single-file refactors that miss sibling files sharing the same pattern), rather than penalizing bold macro UX/architectural waves for touching multiple files.

### S2 — Role & Routine Realignment (Contract v12 + Rust/TS Parity)
- Verbatim:
  > "Con respecto a las rutinas, me gustaría que dejáramos esas, las recomendadas" (Solo Morning + Evening Brief de Argos activos; el resto 0 rutinas por reloj/commit).
  > "Para el git steward... bajo demanda o también que Argos lo lance... a veces es útil que se autolance al terminar un thread o algo así, pero no es necesario que esté haciendo siempre las validaciones o rutinas."
  > "En cuanto a la parte tres de Spec Keeper y Product Owner... vamos con lo recomendado" (100% silenciosos en fondo, 0 sugerencias sueltas; Argos los convoca bajo demanda para ODDs clean-room, saneamiento de referencias o prioridades de roadmap).
- Behavior:
  - Update bundled templates in `src-tauri/src/agent_templates.rs` with 100% parity in `src/components/views/agents/agentTemplatesCatalog.ts` and `src/components/views/agents/agentPresets.ts`:
    - `argos` (v5 -> v6): keep only `argos-morning-brief` and `argos-evening-brief` enabled by default; set `argos-heartbeat` default `enabled: false` so 15-minute polling stops burning quota.
    - `evolution-architect` (v6 -> v7): align purpose/never-list/first-task to the hybrid macro product/UX + holistic systemic refactor rubric, non-technical card summaries, and clean-room visual adaptation.
    - `git-steward` (bump version): shift from `on_git_commit` continuous audits to on-demand + end-of-feature thread handoff (`ship-guard-commit-safety` default `enabled: false`).
    - `spec-keeper` (bump version): silent consultive specialist (`proactive_posture: "on_demand"`, `odd-drift-audit` default `enabled: false`, zero unsolicited background suggestion spam).
    - `product-owner` (bump version): silent consultive specialist (`proactive_posture: "on_demand"`, zero unsolicited background suggestion spam).
  - Bump `AGENT_CONTRACT_VERSION` from `11` to `12` in `src-tauri/src/agent_reconcile.rs`:
    - Add non-destructive 3-way reconciliation & Doctor findings to disable unmodified legacy `argos-heartbeat`, `ship-guard-commit-safety`, and `odd-drift-audit` routines (`disabledReason: "calibration_v12_noise_cleanup"`), and align unmodified `spec-keeper` / `product-owner` posture to `on_demand` while preserving explicit user overrides.
    - Add Doctor rule & cleanup pass invoking S3's memory/learning purifier to strip legacy ephemeral voice filler, recursive prompt echoes, and cross-workspace leaks.

### S3 — Clean Autonomous Learning Loop (`learning.rs`, `review_loop.rs`, `consolidation.rs`, `memory.rs`)
- Verbatim:
  > "Con respecto al loop de aprendizaje autónomo y memoria. Me gustaría que hicieras lo recomendado." (Purgar basura actual, apagar Learning Review en rutinas/subagentes, filtrar frases efímeras de voz y sumar consolidación automática).
- Behavior:
  - **Voice/ephemeral filler & prompt-echo filter (`src-tauri/src/agent_mind/learning.rs`)**:
    - Reject prompt-echo / system-injected prefixes (`- [Preference · thread:`, `- [Constraint · thread:`, `- [Dislike · thread:`, `Do NOT repeat these previously dismissed`, `[Agent Mind Update]`, `--- Agent Instructions`).
    - Reject ephemeral turn directives and conversational filler in Spanish/English (`"quiero que me ayudes"`, `"quiero que continúes"`, `"quiero que hagas"`, `"quiero que armes"`, `"quiero que pases"`, `"vamos con lo recomendado"`, `"entonces, bueno"`, `"eh, básicamente"`, `"por el momento"`, etc.) unless the clause states a durable cross-session rule/convention/dislike.
    - Add workspace-scoped filtering when loading/formatting `learned.json` guardrails (`format_learned_guardrails_section_for_workspace_at`) so learnings stamped with another `workspaceId` never bleed into an unrelated repository.
    - Provide `purge_noisy_learnings_and_memory_at(root, agent_id, active_workspace_id)` to remove recursive echo chains, ephemeral voice filler, and cross-workspace leaks deterministically.
  - **Align memory write cap with display cap & wire nightly consolidation (`memory.rs`, `consolidation.rs`)**:
    - Cap post-turn auto-reflection writes to `PROMPT_MEMORY_DISPLAY_BUDGET` (`2200` chars) rather than `2800`/`4000` so `MEMORY.md` never overshoots `100%`.
    - Call `consolidate_agent_memory_at` lazily when `should_run_nightly_consolidation_at` is true (triggered non-blocking during post-turn settle or agent maintenance) so `MEMORY.md` deduplicates and archives overflow into `memory/<topic>.md` automatically.
  - **Eliminate `Learning Review` LLM storms (`review_loop.rs`, `chat/runtime/settle.rs`)**:
    - Skip `maybe_enqueue_post_turn_review` completely for automated/internal threads: routine runs (`routine_id.is_some()`), campaign stages (`campaign_id.is_some()` / `campaign_stage.is_some()`), subagent/swarm workers, side-chats (`side_chat == Some(true)`), and `on_demand`/silent consultive agents without direct user turns.
    - Enforce a minimum per-agent cooldown (`REVIEW_MIN_COOLDOWN_MS = 30 * 60 * 1000`, 30 minutes) between automatic `Learning Review` runs so active chats cannot spawn back-to-back review LLM threads every few minutes.

### S4 — Git Steward End-of-Feature Thread Handoff
- Verbatim:
  > "Para el git steward... a veces es útil que se autolance al terminar un thread o algo así, pero no es necesario que esté haciendo siempre las validaciones o rutinas... A ver si podemos probar qué tal queda utilizando el recomendado que propones para el git steward."
- Behavior:
  - Add a deterministic, bounded `maybe_trigger_git_steward_feature_handoff` hook in `src-tauri/src/chat/runtime/settle.rs` (backed by a pure helper testable without spawning live processes):
    - Eligible **ONLY** when: (a) a top-level interactive thread (not subagent, not routine, not campaign, not `Git Steward` itself) settles `ok && !stopped`, (b) the thread is linked to an ODD (`odd_path.is_some()`) OR touched an `odd/tasks/*.md` / substantive verified multi-file implementation (`>= 3` changed code files with verified build/test tool activity in the turn), and (c) the thread has not already triggered a Git Steward handoff within a cooldown window (`15m` or same `HEAD` + status fingerprint).
    - Dispatches a single read-only / commit-slice preparation handoff to `Git Steward` (`sanitize + hygiene checks + Conventional Commit slice plan, stopping strictly before git push`) routed cleanly without polling or noise on short chats/explorations.
    - Exposes a clean toggle (`gitStewardThreadHandoff`, default `true` in agent/autonomy config) so the builder can turn it off with 1 click if undesired.

### S5 — Dynamic Full-Roster (`N`-Agent) Local → VPS Auto-Sync (`schemaVersion: 2`)
- Verbatim:
  > "Con respecto a la sincronización local y VPS. Diría que la opción recomendada de autosincronizar va correcto. Es lo que espero. Aunque tienes que considerar que si en el futuro sumamos más agentes no van a ser solo cinco. Tienen que como autoadaptarse a la cantidad de agentes que estemos agregando o no."
- Behavior:
  - Upgrade `ArgosContextMirrorPayload` in `src-tauri/src/remote/context_mirror.rs` to `schemaVersion: 2` (100% backward-compatible deserialization with `schemaVersion: 1` via `#[serde(default)]`):
    - Add `sharedCalibrationMd: String` (`<agents_root>/CALIBRATION.md`, sanitized, capped `<= 4 KiB`).
    - Add `agentSnapshots: Vec<MirroredAgentContext>` dynamically populated by iterating **ALL** registered agents (`list_agents_snapshot()` — works identically for 1, 5, 10, or N agents with zero hardcoded agent count or ID list!).
    - Each `MirroredAgentContext` carries sanitized: `agentId`, `name`, `purpose`, `engine`, `model`, `autonomySummary`, `proactivePosture`, `enabledSkillIds`, `soulMd`, `calibrationMd`, `memoryMd`, bounded `topics` (`memory/<topic>.md`), active workspace-tagged `learned` entries, and `dismissedTitles`.
    - Raise total wire cap cleanly from `256 KiB` -> `512 KiB` with deterministic per-agent soft budgets so adding more agents scales safely without truncation crashes or secret/local-path leaks (never exporting `items.json`, `pending-writes.json`, tokens, or home paths).
  - **Receiving VPS Node (`context_mirror.push` in `src-tauri/src/remote/context_mirror.rs` & `rpc.rs`)**:
    - Dynamically persist mirrored roster overlay (`mirror-roster.json`, `mirror-calibration.md`, per-agent `mirror-soul.md`, `mirror-calibration.md`, `mirror-memory.md`, `mirror-learned.json`, `mirror-topics/*.md`, and merged `dismissedTitles`) and reconcile mirrored agent metadata/profiles dynamically (creating/updating mirrored agents and pruning locally-deleted mirror-managed agents) while **strictly preserving `--no-automations` / `KITE_DISABLE_AUTOMATIONS=1`**.
    - Extend prompt injection (`format_agent_primary_context_block_at`) so **ANY** agent session on the VPS (not only Argos) receives its mirrored `CALIBRATION.md`, `MEMORY.md`, `learned` guardrails, and global `USER.md`/`CALIBRATION.md`.
    - Report `syncedAgentCount` in `context_mirror.status` and surface it cleanly in `RemoteTab.tsx`.
  - **Automatic Debounced Propagation (`client.rs` & mutation call sites)**:
    - Invoke `schedule_context_mirror_sync_debounced()` on agent create/update/delete (`agents.rs`), agent reconciliation (`agent_reconcile.rs`), calibration writes (`calibration.rs`), `SOUL.md`/`MEMORY.md`/topic writes (`home.rs`/`memory.rs`), learning updates (`learning.rs`), and suggestion dismissals (`agent_suggestions.rs`), in addition to on-connect sync.

---

## Tasks

- [x] **T1 (Live Hygiene & ODD — Track 0)**: Clean obsolete pending housekeeping suggestions on Spec Keeper / Product Owner / Git Steward, purge legacy voice-filler & cross-workspace leaks from live agent memories, seed the calibrated global & per-agent Builder Taste profile, and commit/record this ODD. (`Risk: none`)
- [x] **T2 (Backend — S1)**: Implement `src-tauri/src/agent_mind/calibration.rs`, inject `## Builder Taste & Calibration` into `CompiledAgentEnvelope` (`memory.rs`), wire `get_agent_calibration` / `save_agent_calibration` IPCs (`agents.rs` + `main.rs`), and upgrade `Evolution Architect` Scout + Blind Judges (`agent_campaigns/debate.rs`) with hybrid macro + holistic multi-file refactor rubric and non-technical card-face guidance + unit tests. (`Risk: item 3`)
- [x] **T3 (Backend — S3)**: Harden `learning.rs` (ephemeral voice-filler filter, prompt-echo blocker, workspace-scoped guardrail filtering, `purge_noisy_learnings_and_memory_at`), align write budget with `PROMPT_MEMORY_DISPLAY_BUDGET` (`2200`) and wire `consolidation.rs` into production (`memory.rs`), and gate `review_loop.rs` / `settle.rs` against internal threads + 30-min cooldown + unit tests. (`Risk: item 1, item 3`)
- [x] **T4 (Backend & Frontend Parity — S2)**: Update bundled templates (`argos` v6, `evolution-architect` v7, `git-steward` v5, `spec-keeper` v5, `product-owner` v7) in `src-tauri/src/agent_templates.rs`, `src/components/views/agents/agentTemplatesCatalog.ts`, and `agentPresets.ts`; bump `AGENT_CONTRACT_VERSION` `11 -> 12` in `src-tauri/src/agent_reconcile.rs` with 3-way reconciliation & Doctor rules + tests (`npm run verify:agent-contracts`). (`Risk: item 1, item 3`)
- [x] **T5 (Backend — S4)**: Implement gated `Git Steward` end-of-feature thread handoff in `src-tauri/src/chat/runtime/settle.rs` (ODD/multi-file feature eligibility, fingerprint cooldown, read-only/slice-prep dispatch stopping before `git push`, `gitStewardThreadHandoff` toggle) + deterministic unit tests. (`Risk: item 3`)
- [x] **T6 (Backend & Frontend — S5)**: Upgrade `src-tauri/src/remote/context_mirror.rs`, `rpc.rs`, `client.rs`, and mutation hooks to `schemaVersion: 2` dynamic `N`-agent full-roster auto-sync (profiles, `SOUL.md`, `CALIBRATION.md`, `MEMORY.md`, topics, `learned.json`, `dismissedTitles`, preserving `--no-automations`), extend VPS prompt injection to all agents, and expose calibration editor + `syncedAgentCount` indicator in `src/lib/ipc/` & `RemoteTab.tsx` / `AgentMemoryTab.tsx` + Vitest & Rust tests. (`Risk: item 2, item 3`)
- [ ] **T7 (Verification & Gate)**: Run batched Rust unit tests (`cargo test --bin kite-code -- --test-threads=1 ...`) once concurrent sibling thread finishes in-flight edits to `crates/kite-ctx` (`replay_bench`) and `crates/kite-native-agent` (`NativeMessage.reasoning`), then complete Tier 3 Desktop CDP visual gate + VPS binary rollout upon commit/push approval. (`Risk: none`)

---

## Log

- **L1 (2026-12-14 — 3-Round Builder Calibration Completed)**:
  - Conducted 4-subagent diagnostic audit across internal `.kite/tasks/` (27 docs), routine/learning threads, live agent memories, and Local ↔ VPS sync (`v0.1.135`), followed by 3 interactive calibration rounds with the builder.
  - Locked decisions:
    1. **Evolution Architect**: hybrid macro product/UX upgrades (clean-room adapted with Kite's visual identity, non-technical card summaries) + holistic systemic refactors (auditing all sibling monoliths/patterns before proposing a wave, never isolated single-file tunnel vision).
    2. **Git Steward**: zero `on_git_commit` or hourly background routines; on-demand + gated end-of-feature thread handoff (sanitizer + hygiene + Conventional Commit slices, stopping before `git push`).
    3. **Spec Keeper & Product Owner**: 100% silent in background (zero unsolicited suggestions/routines); consultive specialists invoked on demand for clean-room ODD drafting, reference sanitization, and roadmap/WIP judgement.
    4. **Routines & Learning**: only `Argos Morning Brief` and `Argos Evening Brief` active by default; purge voice-filler & cross-workspace pollution, disable `Learning Review` on internal threads + add cooldown, enforce 2200 write cap + wire automatic consolidation.
    5. **Local ↔ VPS Auto-Sync**: dynamically auto-sync ALL `N` registered agents (never hardcoded to 5) on connect and edits while keeping `--no-automations` on VPS.
  - Builder approved immediate full execution ("Quiero que continúes con lo recomendado, que arranquemos con todo").
- **L2 (2026-12-14 — T1–T6 Implemented & Static/Frontend/Compile Verified)**:
  - **Live Hygiene (T1)**: Deleted 8 obsolete pending housekeeping suggestions across Spec Keeper (5), Product Owner (2), and Git Steward (1) without polluting `dismissedTitles`; scrubbed 39 noisy voice-filler / 4-level recursive prompt-echo lines from live Argos & Product Owner `MEMORY.md`; pinned the calibrated Builder Profile in shared Project Memory (`pm_bf24c9d389b38bc21525ed3b`) and updated Argos `MEMORY.md`.
  - **Code & Contracts (T2–T6)**: Implemented `agent_mind/calibration.rs`, `PromptFootprint.calibration_chars`, rebalanced `agent_campaigns/debate.rs`, hardened `learning.rs`/`review_loop.rs`/`consolidation.rs`/`memory.rs`, bumped templates (`argos` v6, `evolution-architect` v7, `git-steward` v5, `spec-keeper` v5, `product-owner` v7) + `AGENT_CONTRACT_VERSION = 12` in `agent_reconcile.rs`, added gated end-of-feature `Git Steward` handoff in `settle.rs` + `gitStewardThreadHandoff` in `agents.rs`, upgraded `remote/context_mirror.rs` (`schemaVersion: 2`, `512 KiB`, dynamic `N`-agent full-roster auto-sync preserving `--no-automations`), and added `AgentCalibrationSection.tsx` + `syncedAgentCount` in `RemoteTab.tsx` with EN/ES i18n parity.
  - **Observed Verification**:
    - `npm run verify:agent-contracts`: **PASS** (`Rust: 26 templates, 17 skills, 5 starters | TS: 26 templates, 17 skills | 0 violations`).
    - `npm run verify:ipc`: **PASS** (`Registered: 667 | 0 new broken IPC contracts`; fixed `invokeFlatCommand` in `src/lib/ipc/agentHome.ts`).
    - `npm run verify:design`: **PASS** (`Errors: 0` across 870 working-tree files; zero unhidden Rust/Node subprocess calls).
    - `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (`609 file(s), 0 reference leaks`).
    - `npx tsc --noEmit`: **PASS** (`0` errors across repository).
    - `npx vitest run src/lib/ipc/remote.test.ts src/lib/remote/remoteNodeStore.test.ts src/components/views/settings/RemoteTab.remoteNodes.test.tsx src/components/views/agents/sections/AgentCalibrationSection.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx`: **PASS** (`5 passed (5)`, `40 passed (40)`).
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (`exit code 0`, finished dev profile cleanly).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 ...`: **BLOCKED BY CONCURRENT SIBLING WIP** in untouched workspace crates (`crates/kite-cli-core/src/ctx_cli.rs:4134` missing `kite_ctx::replay_bench` export & `crates/kite-native-agent/src/compaction.rs:177` missing `NativeMessage.reasoning` field from active sibling thread `dd03c6b2`). Re-run batched Rust unit tests in `T7` once sibling thread settles.
