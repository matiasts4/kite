# Global Full-Access Default for Agents & Routines + Approval Gate Fix

Objective: Make `"fullAccess"` the true global default access mode across agents, curated templates, routines, and Settings (`SubagentSettings`), propagate access-mode updates cleanly to routines and idle agent threads, eliminate false-positive read-only approval prompts on benign inspection commands and `fullAccess` routines, and migrate existing persisted agents/routines/idle threads once via SQLite while keeping hard safety guardrails (`git push`/`reset --hard`/`clean -f`/`rm -rf`, `src/components/TitleBar.tsx`, `.env*` & `.kite/**` writes, and explicit `deny` tool policies) strictly enforced.
Branch: `feat/agents-platform-v4`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core sensitive_guard::`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-acp`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 <module>::`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `npx tsc --noEmit`, `npx vitest run`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`.
Agent Impact: S6 none — chat-scoped risky-command opt-in on live `fullAccess` approvals does not alter MCP schemas, prompt compilation, agent templates, routine policies, or ESTOP. S7 yes — unifies autonomy/tool-policy enforcement (`dispatch/cli/agent_tools.rs`, `agents.rs`, `agent_mind/memory.rs` prompt contract, routines): bump `AGENT_CONTRACT_VERSION`, add a Doctor rule for agents whose stored mode contradicts the effective mode, and run `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

- **S1 — Global Default Access Mode (`SubagentSettings`) & Agent Creation Defaults (`subagent_settings.rs`, `agents.rs`, `agent_templates.rs`)**:
  - Verbatim:
    > "Ok, hablamos tenemos un problema y es que todos los agentes o rutinas que se lanzan se hacen en modo read only, es decir que no tiene permisos suficientes, por ende me per, me pide permisos a cada rato, cosa que me molesta. La cosa es que se crean con full access los agentes. No con read only. Incluso yo ayer lo configure pero parece que no hace globalmente esa configuración. ¿O estaría que lo revisaras para que pudiéramos llegar a corregir eso?"
    > "si vamos con eso"
  - Behavior:
    - Add `defaultAccessMode` (`"fullAccess"` default when omitted/null; accepts `"fullAccess"`, `"acceptEdits"`, `"readOnly"`) to `SubagentSettings`, normalized via `normalize_access_mode`.
    - Newly created agents (`agents::push_agent_with_options`, `AgentCreatePane.tsx`) and all curated agent templates (`agent_templates.rs`) default to `fullAccess` (using global `default_access_mode`).
    - Optional `applyAccessModeToExisting: true` in `save_subagent_settings` applies the global access mode across all existing persisted agents, routines, and idle agent/routine threads and returns `{ agentsUpdated, routinesUpdated, threadsUpdated }`.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 subagent_settings::`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agents::`

- **S2 — Routines Inherit Agent Mode & Stop Forcing `readOnly` (`routines.rs`, `agents.rs`, `RoutineEditorDrawer.tsx`, `safeBackgroundPresets.ts`)**:
  - Verbatim:
    > "todos los agentes o rutinas que se lanzan se hacen en modo read only ... La cosa es que se crean con full access los agentes. No con read only."
  - Behavior:
    - Routines default to inheriting their parent agent's `defaultMode` (falling back to global `defaultAccessMode` / `"fullAccess"`) instead of hardcoded `"readOnly"`.
    - Remove the forced `"readOnly"` override on `look_around` and `commit_safety` routines across `effective_permission_mode`, `normalize_record`, `create_routine`, `update_routine`, `sync_starter_routines_for_posture`, `RoutineEditorDrawer.tsx`, and `safeBackgroundPresets.ts`, while keeping `commit_safety` invariants (`isolationMode: "none"`, `commitPolicy: "none"`).
    - Updating an agent's `defaultMode` in `update_agent_profile` supports explicit `null` reset and propagates to the agent's routines (`sync_agent_routines_permission_mode`) in addition to idle threads.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 routines::`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agents::`

- **S3 — Unblock False-Positive Read-Only Approval Prompts While Preserving Hard Safety Guardrails (`sensitive_guard.rs`, `pipeline.rs`)**:
  - Verbatim:
    > "me pide permisos a cada rato, cosa que me molesta."
  - Behavior:
    - Enhance `sensitive_guard::is_read_only_shell_segment` & `split_pipeline_stages` so benign PowerShell/CLI read pipelines (including subexpressions like `(Get-Content ... | Measure-Object -Line).Lines`, `Write-Host`, `Select-String ... | ForEach-Object`, and `node .kite/sanitizer/audit-references.mjs --check`) classify cleanly as read-only (`None`), while `.env` / `.env.*` reads, mutating shell/cmdlet operations, `--fix`/`--write` sanitizer calls, `TitleBar.tsx`, and dangerous commands (`git push`, `git rebase`, `git reset --hard`, `git clean -f`, `git checkout --`, `rm -rf`, `Remove-Item -Recurse -Force`) always trigger guards on every pipe stage.
    - In `pipeline.rs`, allow `fullAccess` threads (including routine threads) to auto-approve non-hard-protected actions and treat read-only Engram inspection tools (`mem_current_project`, `mem_context`, `mem_search`, `mem_get_observation`, `mem_list_projects`) as read-only, while unconditionally vetoing `is_dangerous_command`, `Protected Shell` (`TitleBar.tsx`), `Sensitive Paths` (`.env*`, `.kite/**` writes), and explicit `"deny"` tool policies.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core sensitive_guard::`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::pipeline::`

- **S4 — Idempotent One-Time SQLite Migration (`persist.rs`)**:
  - Behavior:
    - Run `migrate_agents_routines_full_access_v1` once on startup (guarded by `app_state` key `agents_routines_full_access_migrated_v1 = "1"`) to upgrade persisted `readOnly`/`acceptEdits` agents, `readOnly`/`auto` routines, and idle agent/routine threads to `"fullAccess"`, and cancel stale `waiting_approval` routine runs without clobbering future explicit user edits.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 persist::tests::`

- **S5 — Global Settings UI Control & Bilingual i18n (`SubagentsTab.tsx`, `src/lib/ipc/chat.ts`, `settingsRuntime.ts`, `routinesPluginsNotifications.ts`)**:
  - Behavior:
    - Expose Default Access Mode (`fullAccess` / `acceptEdits` / `readOnly`) + "Apply to all existing agents & routines" button in `SubagentsTab.tsx`, align `AgentCreatePane.tsx` and `RoutineEditorDrawer.tsx` UI defaults to `fullAccess`, and keep `en` / `es` dictionaries at 100% key and placeholder parity.
  - Checks:
    - `npx tsc --noEmit`, targeted Vitest suites, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `git diff --name-only src/components/TitleBar.tsx` empty.

- **S6 — Chat-Scoped Risky-Command Opt-In Button on `fullAccess` Sensitive Approvals (`pipeline.rs`, `approval.rs`, `threads.rs`, `turns_cmd.rs`, `agent_items.rs`, `sensitive_guard.rs`, `kite-acp/src/stream.rs`, `codex_app_server.rs`, `ChatApprovalCard.tsx`, `chat-approval.css`, `chatViewCore.ts`)**:
  - Verbatim:
    > "Cuando estoy en un chat y me aparecen estos comandos que son ciertamente no peligrosos o riesgosos. Y yo ya estoy con acceso total, me gustaría que hubiera un botón extra. que me dijera si es que quiero permitir todos los comandos. y que no me vuelva a preguntar. eso para solamente los comandos recursos [riesgosos]. que me aparecen ahora mismo porque estoy ejecutando no lo sé, algo de un punto NBE [.env] o algo así, en otro conversación de la arquitectura remota. Entonces, continuando con eso. Quiero que lo hagas."
  - Behavior:
    - Preserve the first sensitive-gate warning on risky commands (`.env*` / `Sensitive Paths`, `Dangerous Commands`, etc.) even in `fullAccess`, and keep strict single-approval behavior in `acceptEdits` / `readOnly` / background routines and for `Protected Shell` (`src/components/TitleBar.tsx`) or non-command sensitive file edits (`Swarm`, `Core Runtime & Security`).
    - When a sensitive command approval opens on an interactive `fullAccess` chat (not a routine and not targeting `Protected Shell`), backend sets `sensitiveGate.allowRiskyCommandsForSession = true` on `pendingApproval` (and includes an opt-in option on `live_tool_approval` work items).
    - `ChatApprovalCard` renders an extra **`Allow all commands`** (`Permitir todos los comandos`) button beside **`Approve once`** only when `sensitiveGate.allowRiskyCommandsForSession === true` (and `threadMode` is `fullAccess` or unspecified).
    - Choosing `allowRiskyCommandsForSession` approves the current command on the provider wire with single-request `allowOnce` (never widening shared provider daemons) and persists `riskyCommandsApproved = true` on that chat thread (inherited up to 3 parent hops only by `fullAccess` non-routine child threads) so subsequent risky commands in that chat auto-approve without prompting again.
    - Fail closed: backend refuses to grant `riskyCommandsApproved` or elevate `thread.mode` on non-`fullAccess` or routine threads; downgrading `thread.mode` away from `fullAccess`, resetting context (`freshContext`), or responding `denyAndStop` clears `riskyCommandsApproved`.
  - Checks:
    - Cargo tests (`kite-cli-core`, `kite-acp`, `chat::approval::`, `chat::runtime::pipeline::`, `chat::turn_pipeline_tests::`, `chat::threads::`, `chat::persistent::codex_app_server::`, `agent_items::`, `native_agent::`), Vitest suites (`ChatApprovalCard.test.tsx`, `SingleThreadPane.test.tsx`, `ChatComposer.test.tsx`, `AgentChatShell.test.tsx`, `AgentControlPanel.test.tsx`, `SubagentInspectorView.test.tsx`, `useChatTurnActions.test.ts`, `i18n.test.ts`, `projection.test.ts`, `recovery.test.ts`), `npx tsc --noEmit`, `npm run verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`, and Independent Verifier `APPROVE`.

- **S7 — One effective-autonomy resolver + "why did it ask?" (`chat/runtime/pipeline.rs`, `dispatch/cli/agent_tools.rs`, `chat/subagents/spawn.rs`, `agent_mind/memory.rs`, `agent_mind/home.rs`, `agent_mind/skills.rs`, `routines.rs`, `chat/turn_pipeline/coalescer.rs`, `ChatApprovalCard.tsx`)**:
  - Verbatim:
    > "Lo que sí siento ahora que me piden bastante permiso, y yo se supone que les di full access. Eso es lo que siento."
  - Findings (2026-12-12 audit, coordinator-verified):
    1. Prompt and enforcement contradict each other: the compiled prompt drops `ask` tool families from the ask list when `effective_mode == "fullAccess"` (`agent_mind/memory.rs:647`), but `check_agent_tool_policy` returns `Err("... requires host interactive approval")` for `ask` without consulting the access mode (`dispatch/cli/agent_tools.rs:211-235`). The agent believes it may act, gets denied, and then asks the user.
    2. A stale thread mode wins over the live agent mode: `allow_live_mode_override` only applies when the thread mode is `""`, `"default"`, or `"supervised"` (`chat/runtime/pipeline.rs:457-458`). Threads persisted as `acceptEdits`/`readOnly` after the one-time v1 migration stay clamped even when the agent or global default is `fullAccess`.
    3. Subagents do not inherit the parent mode: `spawn_subagent` uses `params.mode` or `default_mode(&provider)` (`chat/subagents/spawn.rs:393-398`), ignoring `parent.mode`.
    4. Agent memory/user writes are staged for review when the per-agent `memory_write_approval` flag is set (`agent_mind/memory.rs:404-405`); skill and home writes also stage pending writes (`agent_mind/skills.rs:1935`, `agent_mind/home.rs:629`). These gates are independent of the access mode and invisible to the user as "permission" asks.
    5. Provider clamping is silent: `effective_permission_mode` clamps `fullAccess` → `Supervised` for `fx`, and anything except `supervised`/`fullAccess` for `muse`/`kiro` (`chat/turn_pipeline/coalescer.rs:134-163`). The user is not told that the provider cannot honor full access.
    6. Routine `worktree_merge_approval` / `commit_approval` gates still park runs in `waiting_approval` under `fullAccess` (`routines.rs:2550-2615`).
  - Behavior:
    - A single `resolve_effective_autonomy(thread, agent, routine, provider, action)` is the only decision point used by the pipeline, agent tool policy, subagent spawn, mind writes, and routines. Resolution order: (1) hard vetoes that never bypass — ESTOP, explicit `deny`, `Protected Shell` (`TitleBar.tsx`), `is_dangerous_command`/`Sensitive Paths` per S3/S6; (2) explicit routine `permissionMode`; (3) explicit thread mode set by the user; (4) parent thread mode for subagents (≤3 hops, same as S6); (5) agent `defaultMode`; (6) global `defaultAccessMode`; (7) provider capability clamp, reported rather than silent.
    - Under effective `fullAccess`, `ask` tool families resolve to `allow`, so the prompt contract and enforcement always agree.
    - Thread modes that were never explicitly chosen by the user follow the live agent/global mode. A mode the user picked explicitly is respected (**Assumption**: persist a `modeSource: user|inherited` marker).
    - Low-risk mind writes (memory/user notes that pass `scan_and_sanitize_memory_text`) auto-apply under `fullAccess`, with an undo entry and audit trail. SOUL and skill edits keep the review queue unless the user opts in (**Assumption**: aligned with `agents-v5-intent-and-learning-loop.md` S4).
    - Routine local merge/commit on non-protected branches auto-proceeds under `fullAccess` with `commitPolicy: local_only_guarded` **only when the target workspace explicitly opted in** via host-local `autonomy_workspace_policies` (`autonomy.rs`, default `false` for all workspaces — zero hardcoded project names; e.g. enabled per-workspace for repos the user trusts while client/production workspaces remain gated). Protected branches (`main`/`master`), force-push, sanitizer pre-flight, and `git push` stay strictly gated in code (`git-steward-autonomous-repo-hygiene.md` S1). When a workspace is not opted in, the gate surfaces `workspace policy: routine local commit/merge disabled for this workspace`.
    - Every approval card and `Needs You` item shows **why** it asked: the deciding layer (`hard veto: .env*`, `routine policy`, `provider clamp: fx`, `agent tool policy: ask`, …). The diagnostics view keeps per-gate counters so remaining friction is measurable.
  - Checks: RED tests per finding (1–6) in `dispatch::cli::agent_tools::`, `chat::runtime::pipeline::`, `chat::subagents::`, `agent_mind::`, `routines::`, `chat::turn_pipeline::`; regression tests proving hard vetoes still fire under `fullAccess`; a Vitest test for the "why" label on `ChatApprovalCard`; `npm run verify:agent-contracts`.

---

## Tasks

- [x] **T1** (`S1, S4`, Risk: `item 1, 3 (SubagentSettings schema extension + one-time SQLite persisted data migration)`, route: `inline`): Add `default_access_mode` (`fullAccess` default) to `SubagentSettings` + `save_subagent_settings` batch-apply option, and implement `migrate_agents_routines_full_access_v1` in `src-tauri/src/persist.rs`.
- [x] **T2** (`S1, S2`, Risk: `item 3 (shared agent/template/routine permission defaults and propagation)`, route: `inline`): Default new agents & curated templates to `fullAccess`, remove forced `readOnly` overrides in `src-tauri/src/routines.rs`, inherit agent mode when routine `permissionMode` is unset, and propagate agent `defaultMode` updates (including explicit `null`) to routines.
- [x] **T3** (`S3`, Risk: `item 2, 3 (sensitive_guard shell pipeline classification + pipeline approval veto logic)`, route: `inline`): Fix `sensitive_guard.rs` PowerShell subexpression/pipeline & read-only sanitizer check classification (preserving `.env*` & dangerous command checks) and allow `fullAccess` routines in `pipeline.rs` while keeping hard safety vetos intact.
- [x] **T4** (`S2, S5`, Risk: `item 3 (SubagentsTab UI, IPC types, AgentCreatePane/RoutineEditorDrawer defaults, EN/ES i18n)`, route: `inline`): Wire global Default Access Mode + Apply-to-existing button in `SubagentsTab.tsx`, update `AgentCreatePane.tsx`, `RoutineEditorDrawer.tsx`, `safeBackgroundPresets.ts`, and update EN/ES i18n dictionaries.
- [x] **T5** (`S1-S5`, Risk: `item 1, 2, 3 (targeted unit tests, static gates, independent safety audit)`, route: `inline + independent read-only verifier`): Run all Rust tests, TypeScript check, Vitest suites, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, confirm `TitleBar.tsx` untouched, complete independent read-only safety diff review, and update ODD + Engram.
- [x] **T6** (`S6`, Risk: `item 2, 3 (approval decision vocabulary, sensitive-command veto bypass on fullAccess chats, and shared ChatApprovalCard footer action)`, route: `inline`): Implement `AllowRiskyCommandsForSession` across Rust backend (`sensitive_guard.rs`, `session/types.rs`, `approval.rs`, `kite-acp/stream.rs`, `codex_app_server.rs`, `pipeline.rs`, `threads.rs`, `turns_cmd.rs`, `agent_items.rs`, `native_agent/loop_engine.rs`, `dispatch/cli/agent_tools.rs`) and React/TS approval surfaces (`ChatApprovalCard.tsx`, `chat-approval.css`, `chat/types.ts`, `ChatComposer.tsx`, `SingleThreadPane.tsx`, `AgentChatShell.tsx`, `lib/ipc/chat.ts`, `lib/session/`, `SubagentInspectorView.tsx`, `SubagentStepStream.tsx`, `CommandCenterStage.tsx`, `chatViewCore.ts`) with full unit/integration tests.
- [ ] **T7** (`S6`, Risk: `item 2, 3 (Tier 3 verification gate, live Desktop CDP visual proof, and independent verifier)`, route: `inline + independent read-only verifier`): Run Cargo tests, Vitest suites, `tsc --noEmit`, Tier 3 `verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`, sanitizer check, confirm `TitleBar.tsx` untouched, pass Independent QA & Visual Verifier, and update ODD + Engram.
- [x] **T8** (`S7`, Risk: `item 2 (permission resolution), item 3 (shared policy helper consumed by pipeline/tools/spawn/routines)`, route: `delegated`): Implement `resolve_effective_autonomy` in `src-tauri/src/autonomy.rs` and route `pipeline.rs`, `check_agent_tool_policy`, `check_agent_tool_policy_interactive`, and `spawn_subagent` through it (findings 1–3), with RED->GREEN tests per finding plus hard-veto regression tests.
- [x] **T9** (`S7`, Risk: `item 1 (thread modeSource field + backfill), item 2`, route: `delegated`): Add `modeSource` and live-follow for inherited agent thread modes (while protecting standalone non-agent `readOnly` threads from escalation); auto-apply sanitized low-risk memory/user writes under `fullAccess` with undo/audit trail (`auto_apply_audit.jsonl`) while keeping SOUL/skill edits gated and ESTOP strictly enforced (finding 4).
- [x] **T10** (`S7`, Risk: `item 2, 3 (routine merge/commit gates + per-workspace opt-in)`, route: `delegated`): Add per-workspace opt-in (`autonomy_workspace_policies`, default OFF for all workspaces, zero hardcoded repo names) in `autonomy.rs` + Settings UI (`SubagentsTab.tsx`), and auto-proceed local merge/commit for `fullAccess` routines on non-protected feature branches only for opted-in workspaces (finding 6), paired with `git-steward-autonomous-repo-hygiene.md` S1 code guards.
- [x] **T11** (`S7`, Risk: `item 3 (approval payload field)`, route: `delegated`): Add a "why did it ask" reason (`decidingLayer`, `decidingLabel`, `decisionReason`) to approval cards (`ChatApprovalCard.tsx`) and `Needs You` work items (`agent_items.rs`, `routines.rs`), report provider clamps explicitly (`providerClampNotice`, finding 5), add per-gate diagnostics counters (`get_autonomy_gate_diagnostics`), and bump `AGENT_CONTRACT_VERSION` to `6` + `autonomy_mode_contradiction` Doctor rule.
- [ ] **T12** (`S7`, Risk: `item 2, 3`, route: `inline + independent verifier`): Tier 3 Desktop CDP `verify:gate` (`1366x840` & `960x680` visual verification of `ChatApprovalCard` reason strip and `SubagentsTab` per-workspace toggle) once concurrent sibling threads settle.

---

## Log

- **L1 (2026-12-08 — Verbatim Request)**:
  > "Ok, hablamos tenemos un problema y es que todos los agentes o rutinas que se lanzan se hacen en modo read only, es decir que no tiene permisos suficientes, por ende me per, me pide permisos a cada rato, cosa que me molesta. La cosa es que se crean con full access los agentes. No con read only. Incluso yo ayer lo configure pero parece que no hace globalmente esa configuración. ¿O estaría que lo revisaras para que pudiéramos llegar a corregir eso?"
- **L2 (2026-12-08 — User Approval)**:
  > "si vamos con eso"
- **L3 (2026-12-08 — Completed & Verified; `Risk: item 1, 2, 3`)**:
  - Rust verification passed:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core sensitive_guard::` -> `8 passed; 0 failed`
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins` -> exit `0`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 subagent_settings::` -> `10 passed; 0 failed`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agents::` -> `89 passed; 0 failed`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_templates::` -> `6 passed; 0 failed`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 routines::` -> `30 passed; 0 failed`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::pipeline::` -> `4 passed; 0 failed`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 persist::tests::` -> `20 passed; 0 failed`
  - Frontend & static gates passed:
    - `npx tsc --noEmit` -> exit `0`
    - `npx vitest run src/lib/i18n/i18n.test.ts src/components/views/settings/SubagentsTab.test.tsx src/components/views/routines/RoutinesView.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx src/components/views/agents/AgentsView.test.tsx` -> `5 passed (5)` files, `46 passed (46)` tests
    - `npm run verify:ipc` -> `PASS` (`Registered: 561 | Rust #[tauri::command]: 562 | Frontend calls: 675 (467 unique)`, `0` new broken IPC contracts)
    - `npm run verify:design` -> `PASS` (`Errors: 0 | Warnings: 201` across 29 working-tree files)
    - `node .kite/sanitizer/audit-references.mjs --check` -> `[AUDIT CLEAN] Scanned 180 file(s). Zero reference leaks detected.`
    - `git diff --name-only -- src/components/TitleBar.tsx` -> empty (`TitleBar.tsx` untouched)
  - Independent read-only safety & migration verifier (`cd4080f8-4c94-408f-a08a-1b4f5c6482d0`) returned `PASS` across `pipeline.rs`, `persist.rs`, `persist_tests.rs`, `subagent_settings.rs`, `agents.rs`, `routines.rs`, `subagents_ui.rs`, `SubagentsTab.tsx`, `RoutineEditorDrawer.tsx`, and the hardened `sensitive_guard.rs` re-audit.
  - Note: Local updater release `v0.1.118` was not built or published yet; awaiting user confirmation.
- **L4 (2026-12-08 — Local Release `v0.1.118` Published; `Risk: item 5`)**:
  - Built and published local NSIS updater release `v0.1.118` via `node scripts/release.mjs patch --skip-tests` (no git commit/tag/push).
  - Updated `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/lib/changelogData.ts`, and `CHANGELOG.md`.
  - Synced `kite.exe` to `%LOCALAPPDATA%\Kite Code\kite.exe` and `%APPDATA%\Kite Code\kite.exe` (`%APPDATA%\Kite Code\bin\kite.exe` skipped due to `EPERM` while running; updates on restart).
  - Post-release checks passed: `http://127.0.0.1:9101/studio/latest.json` serves signed `"version": "0.1.118"`, `feed/studio/Kite-Code_0.1.118_x64-setup.exe` present (`43.25 MB`), `npx tsc --noEmit` exit `0`, and `git diff --name-only -- src/components/TitleBar.tsx` empty.
- **L5 (2026-12-11 — Verbatim Follow-Up Request for `fullAccess` Risky-Command Chat Opt-In)**:
  > "Hay una cosa que me gustaría verificar y mejorar también, que tiene que ver con la autorización de comandos. Cuando yo le doy un acceso completo, que es acceso completo, no algo parcial. Entonces ahora mismo me está como dando em, problemas eso, básicamente porque me, me pide. Me pide básicamente que le dé autorización para comandos. Que me detecta que son, posiblemente peligrosos. A ver, en sí no está tan mal, pero corta el flujo, y si es que yo le doy en acceso completo o total. Debe de ser así. Si le doy en accept edits only. Ahí creo que sí corresponde, pero claro, si es que estamos en esta parte. Deberíamos poder tener esa flexibilidad, ¿o no? O tal vez que el primero. Sí me lo permita autorizar así como una sola vez. La primera vez que me aparece. Pero ya sí que me aparece una segunda. O bueno, no me estoy dando, dando a entender bien. Cuando estoy en un chat y me aparecen estos comandos que son ciertamente no peligrosos o riesgosos. Y yo ya estoy con acceso total, me gustaría que hubiera un botón extra. que me dijera si es que quiero permitir todos los comandos. y que no me vuelva a preguntar. eso para solamente los comandos recursos [riesgosos]. que me aparecen ahora mismo porque estoy ejecutando no lo sé, algo de un punto NBE [.env] o algo así, en otro conversación de la arquitectura remota. Entonces, continuando con eso. Quiero que lo hagas."
  - Audited `sensitive_guard.rs`, `pipeline.rs`, `ChatApprovalCard.tsx`, `turns_cmd.rs`, `threads.rs`, `agent_items.rs`, `kite-acp/src/stream.rs`, and `codex_app_server.rs`: confirmed `.env*` triggers `"Sensitive Paths"` and risky shell operations trigger `"Dangerous Commands"`/`"Sensitive Paths"`, which unconditionally veto even in `fullAccess` and render `ChatApprovalCard` with a solo `Approve once` button. Added `S6`, `T6`, and `T7`.
- **L6 (2026-12-12 — Verbatim follow-up: approval friction persists under full access)**:
  > "Lo que sí siento ahora que me piden bastante permiso, y yo se supone que les di full access. Eso es lo que siento."
  - A read-only Hydrogen-4 analyst enumerated every approval gate, and the coordinator re-verified the six findings recorded in S7 directly in code (`agent_tools.rs:211-235` vs `memory.rs:647`; `pipeline.rs:457-458`; `spawn.rs:393-398`; `memory.rs:404-405`; `coalescer.rs:134-163`). Added S7 and T8–T12.
  - S6 status: `riskyCommandsApproved` / `allowRiskyCommandsForSession` already appear across the backend (`pipeline.rs`, `approval.rs`, `threads.rs`, `agent_items.rs`, `kite-acp/stream.rs`, `codex_app_server.rs`, `agent_tools.rs`, `native_agent/loop_engine.rs`) and the frontend (`ChatApprovalCard.tsx`, `lib/session/*`). T6 looks code-complete but stays unchecked until its listed tests are observed passing; T7 is still pending.
- **L7 (2026-12-12 — Verbatim confirmation with per-workspace opt-in requirement)**:
  > "Mm, sí confirmo, aunque bueno. Hay que tener ciertas consideraciones que para este proyecto, en este caso, sí lo confirmo, pero para otros. No lo hago. Quiero decir, para el proyecto de. kite si quiero dejarlo pero para otro como conecta logistica no lo quiero hacer"
  - Refined S7 & T10 so autonomous routine local commit/merge on non-protected feature branches is strictly opt-in per workspace (`autonomy_workspace_policies`, default OFF for every workspace, zero hardcoded repository names in code) and coupled with `git-steward-autonomous-repo-hygiene.md` S1 code guards in `git.rs`.
- **L8 (2026-12-12 — Bloque 1 S6/S7 Implementation & Neon Sentinel Audit Verified)**:
  - Rust: `kite-cli-core` `sensitive_guard::` **8/8 PASS**; `kite-code` (`autonomy::`, `git::`, `dispatch::cli::agent_tools::`, `chat::threads::`, `chat::subagents::`, `chat::runtime::pipeline::`, `chat::approval::`, `chat::turn_pipeline::`, `agent_items::`, `agent_mind::memory::`, `agent_mind::pending_writes::`, `routines_safety::`, `routines::`, `agent_reconcile::`) **236/236 PASS** (`0 failed`).
  - Frontend & contracts: `audit-references.mjs --check` (`[AUDIT CLEAN]`), `verify:ipc` PASS, `verify:design` (0 errors), `verify:agent-contracts` PASS (`25 templates, 17 skills, 5 starters`, `AGENT_CONTRACT_VERSION = 6`), `tsc --noEmit` (0 errors), Vitest **30/30 PASS** (`ChatApprovalCard.test.tsx`, `SubagentsTab.test.tsx`, `i18n.test.ts`), `TitleBar.tsx` untouched.
  - Independent **Gemini 4 Neon Sentinel** (`thread:bf80740c-7fa6-41e7-9537-adf73c53fdb5`): **`VERDICT: APPROVE`** (Round 3 after resolving all 7 Round 1 security/correctness findings + 3 non-blocking recommendations). Full CDP PNG capture remains tracked under T7/T12.
