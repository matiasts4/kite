# Agent Reconciliation & Template Upgrade Engine

Objective: Upgrade all built-in agent templates, bundled skills, starters, starter routines, and the frontend catalog to full parity with Kite's progressive-skill / pull-memory / routine-governance architecture; harden missing S1–S6 seams; introduce a non-destructive 3-way Agent Reconciliation Engine with Agent Doctor diagnostics and pre-upgrade backups; enforce ongoing template parity via ODD workflow rules and `verify:agent-contracts`; and produce a signed desktop update (`v0.1.120`).
Branch: feat/agents-platform-v4. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_templates:: agent_reconcile:: agent_mind:: agents:: routines:: estop::`, `npx tsc --noEmit`, `npx vitest run src/components/views/agents/ src/components/views/AgentsView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `npm run verify:quality:test`.
Agent Impact: Upgrades all built-in templates, bundled skills, starters, starter routines, frontend catalog, bumps `AGENT_CONTRACT_VERSION` to `2`, and implements automatic startup + manual reconciliation.
Does not change protected zones (`TitleBar.tsx` mode switcher).
Status: done

## Specs

- **S1 — Context/Memory/Skill Hardening Fixes**:
  - Verbatim:
    > "O básicamente hacer una revisión si es que amerita. Modificar esto mismo anterior."
  - Behavior:
    1. Update broken template unit test in `src-tauri/src/agent_templates.rs` (`install_agent_template_loads_bundled_skills_into_mind_and_compiled_instructions`) to assert progressive skill disclosure (`kite_skill` index entry) instead of raw inlined skill bodies.
    2. Persist `memoryWriteApproval` when passed alone in `push_agent_with_options` (`agents.rs`) and propagate `memoryWriteApproval` + `templateId`/`templateVersion` in template install and `export_agent_bundle_at`.
    3. Fix `export_agent_bundle_at` (`agents.rs`) to read nested `skills/{sid}/SKILL.md` (with flat `skills/{sid}.md` fallback) instead of exporting empty skill sources.
    4. Extend `PendingMindWrite` (`agent_mind/pending_writes.rs`) with `target_kind` variants `"brief" | "soul" | "routine" | "config"` (with safe lock ordering and deduplication) so upgrade diffs and Agent Doctor fixes reuse `PendingWritesQueuePanel`.
    5. Add idempotent `purge_legacy_odd_learnings_at` in `agent_mind/learning.rs` to count/purge stale `source_kind == "odd"` entries from `learned.json` while keeping `"prompt"`/`"manual"` entries and `dismissed_keys`.
  - Checks: Targeted `cargo test` in `agents::`, `agent_mind::`, `agent_templates::`.

- **S2 — Full Alignment of Built-In Templates, Bundled Skills, Starters & Starter Routines**:
  - Verbatim:
    > "me gustaría hacer una revisión completa de los agentes que tenemos, tanto los templates como los instalados en la versión instalable, claramente, de escritorio. Bueno, me gustaría ver qué hay que hacer, reajustes, configuraciones, actualizaciones, básicamente, estos agentes."
  - Behavior:
    1. Version `BundledSkillSpec`, `SuggestedRoutineSpec`, `AgentTemplateSpec`, and `Starter` (`version: 2`, `AGENT_TEMPLATE_CATALOG_VERSION: 2`).
    2. Shorten all 17 `BUNDLED_SKILLS` and 5 `STARTERS` `description` strings (struct fields and YAML frontmatter) to `<= 80` chars; fix `clean-room-sanitizer-check` so `kite_ctx::scan_skill_source` returns zero redactions/warnings.
    3. Wire `write_bundled_skills_at` and `install_agent_starter_at` through `install_managed_skill_at` (`origin: "template" | "starter"`, `created_at`, `baseline_sha256`, `skill_guard`, initial `skill_ledger` snapshot).
    4. Upgrade all 25 templates & 26 suggested routines: remove duplicated hardcoded `## Autonomy` sections from `brief`s, add explicit `"memory"` and `"routine"` `tool_policies`, adopt pull-only `kite_memory(action="search_project")`, `kite_skill`, `/learn`, and `kite_routine` KV notepad (`notepad_get`/`notepad_set`), add `missedRunPolicy` (`catch_up_once` vs `skip`) and `script_only` schema support, replace Kite-coupled `"odd/ROADMAP.md"`/`"SharedContext"`/`"kite_thread launch"` strings, and update `ensure_starter_routine_for_posture` (`routines.rs`) to be repo-agnostic with `missedRunPolicy`, `search_project`, and KV notepad hints.
  - Checks: New `agent_templates::` contract unit tests verifying `<= 80`-char descriptions, zero `skill_guard` redactions/warnings, zero hardcoded `## Autonomy` in briefs, and `"memory"`/`"routine"` policies across all 25 templates.

- **S3 — Frontend Catalog & Presets Parity**:
  - Verbatim:
    > "reajustes, configuraciones, actualizaciones, básicamente, estos agentes"
  - Behavior:
    1. Extend `AgentProfile` (`src/types/index.ts`) with optional `templateId`, `templateVersion`, `reconciledContractVersion`, and extend `SuggestedRoutineSummary` / `AgentTemplateCatalogItem` (`src/lib/ipc/agentTemplates.ts`) with `missedRunPolicy`, `scriptCommand`, `'script_only'`, `version`, `defaultModel`, `memoryWriteApproval`.
    2. Align all 25 entries in `FALLBACK_AGENT_TEMPLATES` and all 17 entries in `SKILL_MAP` (`src/components/views/agents/agentTemplatesCatalog.ts`) to 100% parity with Rust (`proactivePosture`, `defaultModel`, `memoryBudget`, `reflectionMode`, `memoryWriteApproval`, `toolPolicies`, `knowledgePackGlobs`, `brief`, `soulTemplate`, routine `permissionMode`, `missedRunPolicy`, and cadences).
    3. Remove Kite-coupled copy from `SPECIALIST_AGENT_PRESETS` and derive `RECOMMENDED_SPECIALIST_TEMPLATES` directly from `FALLBACK_AGENT_TEMPLATES` (`src/components/views/agents/agentPresets.ts`).
  - Checks: `npx tsc --noEmit`, Vitest in `src/components/views/agents/`, and `npm run verify:agent-contracts`.

- **S4 — Non-Destructive Agent Reconciliation Engine, Agent Doctor, Startup Hook & Desktop UI**:
  - Verbatim:
    > "También me gustaría proponer un sistema de actualización para esto, porque bueno cada vez estamos haciendo y extrayendo más, eh, reglas, más, más pasos a los flujos. Estos a veces requieren actualización de estos agentes."
  - Behavior:
    1. Add `template_id`, `template_version`, `reconciled_contract_version` columns to SQLite `agents` + `AgentProfile` (`persist.rs`) and mirror them in `agent.json` (`home.rs`), plus `baseline_hashes` in `mind_hashes.json`.
    2. Implement `src-tauri/src/agent_reconcile.rs` (`AGENT_CONTRACT_VERSION = 2`) with pre-reconcile backup snapshot (`backups/pre-reconcile-c2-YYYY-MM-DD/`), template provenance inference, automatic legacy ODD learning purge, safe 3-way updates (untouched skills with ledger snapshot, untouched SOUL/brief, missing safe `tool_policies` / `missedRunPolicy`, disk `AGENTS.md`/`CLAUDE.md`/`README.md` recompilation), staged proposals in `pending-writes.json` (`origin: "template_upgrade"`) whenever user edits/customs differ, optional orphan dir/routine cleanup, and **Agent Doctor** diagnostics (`knowledge_pack_root_mismatch`, `brief_policy_contradiction`, `legacy_odd_learning_bloat`, `stale_skill_description`, `stale_routine_contract`, `orphaned_agent_dir`, `orphaned_routine`).
    3. Wire `reconcile_on_startup_if_needed()` into `src-tauri/src/main.rs` on app/contract version bump, register `inspect_agent_reconciliation` and `run_agent_reconciliation` Tauri commands, add `AgentReconcileBanner` in `AgentsEnvironmentHub`, and update `PendingWritesQueuePanel` to render and approve `"brief" | "soul" | "routine" | "config"` proposals.
    4. Fully localize `PendingWritesQueuePanel` and `AgentReconcileBanner` via Kite i18n (`agentGovernanceMessages` + `governanceFormat.ts`) so all user-facing framing (headers, buttons, origins, target kinds, relative ages, Doctor codes/messages, and reconciliation summaries/reasons — including already-persisted English `pending-writes.json` entries) renders in the active app locale (`es`/`en`) while keeping technical diff/JSON payloads verbatim; refine compact Bandeja presentation with auto-hide when empty, scannable metadata rows, right-aligned card actions, and collapsible horizontal-scroll diffs (`white-space: pre`) by default.
  - Checks: `agent_reconcile::` unit tests covering backup, idempotency, 3-way auto-apply vs staged review, Doctor detection + fixes, and `AgentReconcileBanner` / `PendingWritesQueuePanel` / `i18n` Vitest specs (EN + ES).

- **S5 — ODD Discipline Documentation & Mechanical Contract Gate (`verify:agent-contracts`)**:
  - Verbatim:
    > "No sé si podemos instruccionar tal vez. O dejar en documentación algún DDD. Que se requiere ir actualizando los agentes, instrucciones, skills. Configuraciones básicamente para que no queden atrasados en cuanto a las implementaciones."
  - Behavior:
    1. Add `Agent Surface Impact & Reconciliation` rule in `AGENTS.md` §4 and `.agents/skills/odd-workflow/SKILL.md` + `references/odd-template.md`.
    2. Add `scripts/quality/verify-agent-contracts.mjs` (`npm run verify:agent-contracts`), wired into `scripts/quality/verify-gate.mjs` and covered by `scripts/quality/quality.test.mjs`, enforcing skill `<= 80`-char limits, sanitizer safety, no duplicated `## Autonomy` in template briefs, explicit `"memory"`/`"routine"` policies, strict Rust<->TS catalog parity, and contract-bump diff reminders.
  - Checks: `npm run verify:agent-contracts` and `npm run verify:quality:test`.

- **S6 — Safe Simulation Against Desktop Install Snapshot**:
  - Verbatim:
    > "si hagamoslo, conitnua completamente y genera la actualizacion"
  - Behavior: Verify reconciliation against a strictly isolated temporary copy of installed agent state (`agents/` + `kite.sqlite` snapshot) without ever modifying live `%APPDATA%\Kite Code`, confirming backup creation, ODD purge, template inference, `AGENTS.md` compaction, and Doctor findings on real agent configurations.
  - Checks: Isolated test / verification harness output and cleanup confirmation.

- **S7 — Full Verification & Signed Desktop Update Build (`v0.1.120`)**:
  - Verbatim:
    > "genera la actualizacion"
  - Behavior: Pass all targeted Cargo tests, `tsc`, Vitest, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `verify:quality:test`, and `node .kite/sanitizer/audit-references.mjs --check`, then build the signed update via `node scripts/release.mjs patch --fast --skip-tests ...` into `releases/v0.1.120/` and local updater feed without killing the active user process.
  - Checks: Release script exit 0, verified installer + `.sig` + `latest.json` + post-changelog clean-room `[AUDIT CLEAN]`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 + item 3`, route: `delegated parallel` — Worker A): Harden S1–S6 seams (`memoryWriteApproval` creation/export persistence, `SKILL.md` export path, `PendingMindWrite` extended targets, `STARTERS` <=80 + `install_managed_skill_at`, `purge_legacy_odd_learnings_at`, repo-agnostic starter routine) and add provenance schema fields (`persist.rs`, `agents.rs`, `home.rs`, `skills.rs`, `pending_writes.rs`, `types.rs`, `starters.rs`, `learning.rs`, `routines.rs`). Verified via `cargo check --bins` + targeted Rust tests (`192 passed; 0 failed` across modules + `managed_skill_tests` green).
- [x] **T2** (`S2`, Risk: `item 3`, route: `delegated parallel` — Worker B): Upgrade all 25 Rust `AGENT_TEMPLATES`, 17 `BUNDLED_SKILLS` (<=80 descriptions, clean-room `clean-room-sanitizer-check`), and 27 `SuggestedRoutineSpec` (`missedRunPolicy`, `script_only`, `kite_routine` notepad, `kite_skill`, pull-only `kite_memory`) and fix broken S1 template test (`agent_templates.rs`). Verified via `agent_templates::` (`7 passed; 0 failed`).
- [x] **T3** (`S3`, Risk: `item 3`, route: `delegated parallel` — Worker C): Sync frontend catalog (`agentTemplatesCatalog.ts`, `agentTemplates.ts`, `agentPresets.ts`, `src/types/index.ts`) to 100% parity with Rust. Verified via `verify:agent-contracts` + `AgentTemplatesGallery.test.tsx`.
- [x] **T4** (`S5`, Risk: `item 3`, route: `delegated parallel` — Worker D): Document `Agent Surface Impact` discipline in `AGENTS.md` and `odd-workflow`, and implement `scripts/quality/verify-agent-contracts.mjs` + `verify-gate.mjs` integration + `quality.test.mjs` tests (`37/37` passed).
- [x] **T5** (`S4`, Risk: `item 1 + item 3`, route: `delegated parallel` — Workers E & F): Implement `src-tauri/src/agent_reconcile.rs` + startup hook + IPC in `main.rs` (Worker E), and Desktop `AgentReconcileBanner` + extended `PendingWritesQueuePanel` + tests (Worker F). Verified via `agent_reconcile::` (`3 passed; 0 failed`) + Vitest UI specs + `verify:ipc` + `verify:design`.
- [x] **T6** (`S6`, Risk: `item 1`, route: `inline`): Execute isolated dry-run verification against temporary snapshot of installed desktop agents (`agentsChecked: 5`, `oddEntriesPurged: 800`, `autoAppliedCount: 26`, `stagedCount: 15`, `orphansFound: 5`, Evolution Architect `AGENTS.md` `35,359B -> 16,066B`, Doctor `knowledge_pack_root_mismatch` + `brief_policy_contradiction` caught cleanly, temp dir removed) and run full Rust + Frontend + Quality + Sanitizer verification suite.
- [x] **T7** (`S7`, Risk: `item 5`, route: `inline`): Generate signed desktop update (`v0.1.120`) via `scripts/release.mjs`, confirm release/feed artifacts (`releases/v0.1.120/Kite-Code_0.1.120_x64-setup.exe`, `.sig`, `studio-latest.json`, `feed/studio/latest.json` live at `http://127.0.0.1:9101`) and post-changelog `[AUDIT CLEAN]` (373 files, `verify:agent-contracts` 25/17/5 PASS), and close ODD.
- [x] **T8** (`S4`, Risk: `none`, route: `inline`): Localize (`es`/`en`) and visually polish `PendingWritesQueuePanel` (compact Bandeja + full Memory tab) and `AgentReconcileBanner` via `src/lib/i18n/messages/agentGovernance.ts` + `src/components/views/agents/sections/governanceFormat.ts`, keeping technical diff/JSON payloads intact while translating all external headings, actions, origins, summaries, reasons, and Doctor findings; collapse diffs by default in compact mode with clean horizontal scroll (`white-space: pre`, `.gov-diff--structured`), avoid redundant IPC reloads on locale switch (`tRef`), and hide empty compact card with zero ghost spacing in `AgentControlPanel.tsx`. Verified via `npx vitest run src/components/views/agents src/lib/i18n/i18n.test.ts` (`25/25` files, `193/193` tests), `npx tsc --noEmit` (`0` errors), `npx vite build` (`PASS`), `npm run verify:gate -- --tier scoped --spec agents-routines --files ...` (`VERDICT: PASS` — `ipc`, `design` 0 errors/0 warnings, `sanitizer` `[AUDIT CLEAN]`, `tsc`, `vitest`, `e2e` `1/1 PASS`, `consoleErrors=0, pageErrors=0`), and inline inspection of `01a-agent-approvals-populated-1366x840.png` and `01g-agents-hub-environment-1366x840.png`.

## Log

- **L1 (2026-12-09)**:
  > "Ok, perfecto. Ahora me gustaría hacer una revisión completa de los agentes que tenemos, tanto los templates como los instalados en la versión instalable, claramente, de escritorio. Bueno, me gustaría ver qué hay que hacer, reajustes, configuraciones, actualizaciones, básicamente, estos agentes. También me gustaría proponer un sistema de actualización para esto, porque bueno cada vez estamos haciendo y extrayendo más, eh, reglas, más, más pasos a los flujos. Estos a veces requieren actualización de estos agentes. Y claro, siempre tenemos que estarlo haciendo manualmente. No sé si podemos instruccionar tal vez. O dejar en documentación algún DDD. Que se requiere ir actualizando los agentes, instrucciones, skills. Configuraciones básicamente para que no queden atrasados en cuanto a las implementaciones. O básicamente hacer una revisión si es que amerita. Modificar esto mismo anterior."
- **L2 (2026-12-09)**:
  > "si hagamoslo, conitnua completamente y genera la actualizacion"
- **L3 (2026-12-11 — Follow-up UX & Spanish Localization Polish on Pending Writes & Reconcile Banner)**:
  > "actualmente aparecen estas cosas en agents, que son ? tienen formato raro estan en ingles y bueno tenemos que mejorarlo claramente, osea el contenido en si no es que no deba estar en ingles es lo del titulo o descriocion de afuera lo que tienen que estar en espanol"
  > "si claro mejoremos y corrijamos completamente"
  - Implemented `T8`: added `agentGovernanceMessages` (`es`/`en`, 100% i18n parity tested) and `governanceFormat.ts` to localize both fresh and already-persisted `pending-writes.json` / `agent_reconcile.rs` summaries, reasons, origins, target kinds, relative ages, and Doctor findings while preserving technical diff/JSON payloads verbatim. Redesigned `PendingWritesQueuePanel` (`compact` collapses diffs behind `+N/-M` toggle, hides completely when empty with zero ghost padding in `AgentControlPanel.tsx`, replaces 4-badge clutter with clean eyebrow + right-aligned actions + horizontal-scroll tinted diff lines) and localized `AgentReconcileBanner`.
  - Tier-2 Scoped Gate `VERDICT: PASS` (`test-results/quality-gate/2026-12-12T00-42-09-964Z/report.json`), `25/25` agents+i18n test files (`193/193`), `tsc` 0 errors, `vite build` PASS, `design` 0 errors / 0 warnings, `e2e` `AGENTS-ROUTINES-01` `1/1 PASS` (`consoleErrors=0, pageErrors=0`), inline PNG review clean. `Risk: none`.
