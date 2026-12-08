# Categorized Agent Templates Gallery, Bundled Skills & In-Chat Offer Cards

Status: completed
Objective: Upgrade agent creation from a flat preset list into a rich categorized templates gallery (19 repo-agnostic curated specialists across 6 categories, including `ship-guard`, `discovery-architect`, and `project-guardian`), complete with 13 portable bundled starter `SKILL.md` skills, disabled starter routines, interactive `Comes with` parts selection, anti-bias compiled agent instructions, and inline chat offer cards.
Branch: `feat/agents-platform-v4`. Do not commit on `main`.
Delivery strategy: Wave 1 delegated subagent (`B2`) on isolated `agent_templates` + gallery/offer UI files, followed by parent wiring in `main.rs`, `agents.rs`, `AgentChatShell.tsx`, and `ipc/index.ts`.
Constraints: Preserve existing curated template IDs (`ship-guard`, `discovery-architect`) and CLI/IPC backwards compatibility; enforce design tokens (4-tier radii, 3-tier heights, zero hex colors, zero static inline style props); zero external reference names.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_templates agents`, `node ./node_modules/vitest/vitest.mjs run src/components/views/agents/AgentTemplatesGallery.test.tsx`.

---

## Specs

### S1 — Rich Categorized Catalog (`19` Repo-Agnostic Templates, `6` Categories, `13` Portable Bundled Skills)
- **Verbatim**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
  > "Vamos al bloque cuatro y tal vez, inclusive la creación de un de nuevos. Agentes en la parte de templates."
  > "Okey, no, continuemos simplemente con el Project Guardian. Eh y bueno, las otras cosas que habían comentado tú con el bloque cuatro, entonces solamente ese nuevo template."
- **Behavior**:
  1. Implement `src-tauri/src/agent_templates.rs` providing **19 repo-agnostic specialized templates** distributed across **6 categories**: `coding` (including `project-guardian`), `releases` (including `ship-guard`), `support`, `planning` (including `discovery-architect`), `ops`, and `personal`.
  2. Each template defines identity contract fields (`watches`, `does`, `reports`), `brief`, `soulTemplate`, `bundledSkills` (drawn from a 13-skill reusable portable starter library written to `<agents_root>/<agent_id>/skills/<id>/SKILL.md`), `suggestedRoutines` (seeded with `enabled: false`), `suggestedEvents`, two `examplePrompts`, optional `needsSetup` hint, autonomy defaults (`defaultMode`, `memoryBudget`, `reflectionMode`, `maxTurnsPerRun`, `maxDurationSecs`), `linkedSkillRefs`, `toolPolicies`, and `knowledgePackGlobs`.
  3. Expose Tauri commands `list_agent_template_catalog` and `install_agent_template_with_parts` (writing selected bundled skills, `SOUL.md`, disabled starter routines, autonomy config, and knowledge packs).
- **Checks**: Rust tests verifying all 6 categories are populated, all 19 templates have valid portable skills/routines without repository-specific hardcoding, backwards compatibility and readiness `>= 85` for `ship-guard` and `discovery-architect`, and selective parts installation including `project-guardian`.

### S2 — Searchable Gallery UI & `Comes with` Parts Picker (`AgentCreatePane.tsx`)
- **Behavior**:
  1. Build `AgentTemplatesGallery.tsx` with search input, `All` + 6 category filter chips, keyboard navigation (`ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`/`Enter`), detail preview (`Watches`, `Does`, `Reports`, `Examples`, `Comes with`), and `Blank Agent` escape hatch.
  2. Build `AgentTemplatePartsPicker.tsx` allowing users to toggle individual bundled skills and disabled starter routines on/off before installing the template.
  3. Integrate gallery mode seamlessly inside `AgentCreatePane.tsx` without removing custom creation or AI draft.
- **Checks**: `AgentTemplatesGallery.test.tsx` covering category filtering, keyword search, keyboard selection, parts toggling, and installation invocation.

### S3 — Inline Agent Offer Cards (`AgentOfferCard.tsx`)
- **Behavior**:
  1. Provide `parseAgentOfferBlocks(markdown)` and `<AgentOfferCard />` to parse structured `:::agent-offer { ... }:::` or fenced `kite-agent-offer` blocks in assistant responses and let the user confirm creation, customize via template/profile inputs, or dismiss the offer cleanly inside `AgentChatShell.tsx`.
- **Checks**: Unit tests in `AgentTemplatesGallery.test.tsx` verifying offer block parsing and creation actions.

### S4 — Anti-Bias Instruction Invariant, Repo-Agnostic Templates & `Project Guardian`
- **Verbatim**:
  > "Porque bueno, quiero crear agentes que me sirvan en los flujos, entiendan las, el contexto general. Y que no estén como sesgados, en cuanto a la cantidad de skills o herramientas que tengan a su disposición. Por esto quiero que me ayudes a configurar los que existen actualmente, en cuanto a los templates también."
  > "Okey, no, continuemos simplemente con el Project Guardian. Eh y bueno, las otras cosas que habían comentado tú con el bloque cuatro, entonces solamente ese nuevo template."
- **Behavior**:
  1. Emit an explicit anti-bias `Operating Context Rule` inside `instruction_document` (`src-tauri/src/agent_mind/memory.rs`) so every compiled agent `AGENTS.md` treats learned/linked skills as focus accelerators rather than a closed ceiling and uses active workspace conventions, global/workspace skills, MCP servers, and tools whenever relevant.
  2. Decouple all 18 existing templates and 12 bundled skills in `src-tauri/src/agent_templates.rs`, `src/components/views/agents/agentTemplatesCatalog.ts`, and `src/components/views/agents/agentPresets.ts` from single-repository hardcoding (`.kite/sanitizer`, `verify:ipc`, `verify:design`, `src-tauri`-only paths, Kite-only CSS token literals) so every template adapts to the active workspace's real stack and scripts while preserving existing template IDs and readiness `>= 85`.
  3. Add the reusable **`project-guardian`** (`Project Guardian`, category `coding`) template and **`project-guardian-audit`** bundled skill combining domain-invariant review with repository hygiene auditing for any project.
- **Checks**: Rust unit tests (`agent_mind`, `agent_templates`, `agents`), Vitest (`AgentTemplatesGallery.test.tsx`), `tsc --noEmit`, `verify:gate`, and clean-room sanitizer check.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (curated template catalog delegation from agents.rs)`, Route: `delegated (Wave 1 subagent B2)`): Created `src-tauri/src/agent_templates.rs` with 18 categorized templates, 12 enriched bundled `SKILL.md` definitions, dual-format skill loading in `agent_mind/skills.rs` & `memory.rs`, disabled routine seeding, and Rust unit tests (`agent_templates` + `agent_mind` passed in `97/97` Cargo run).
- [x] **T2** (`S2, S3`, Risk: `none`, Route: `delegated (Wave 1 subagent B2)`): Created `src/lib/ipc/agentTemplates.ts`, `agentTemplatesCatalog.ts`, `AgentTemplatesGallery.tsx`, `AgentTemplatePartsPicker.tsx`, `AgentOfferCard.tsx`, `agent-templates.css`, unified `AgentCreatePane.tsx`, and verified `AgentTemplatesGallery.test.tsx` (`4/4`) + `AgentAuditAndEval.test.tsx` (`4/4`).
- [x] **T3** (`S1, S3`, Risk: `item 3`, Route: `inline (parent shared integration)`): Registered commands in `src-tauri/src/main.rs`, delegated curated template helpers in `src-tauri/src/agents.rs`, re-exported in `src/lib/ipc/index.ts`, rendered `AgentOfferCard` in `AgentChatShell.tsx`, and passed consolidated Tier 3 `verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`) + Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a`, `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`).
- [x] **T4** (`S1, S4`, Risk: `item 3 (shared instruction compiler in agent_mind/memory.rs and curated template catalog contract across Rust + frontend)`, Route: `inline`): Added anti-bias `Operating Context Rule` in `src-tauri/src/agent_mind/memory.rs`, decoupled all 18 existing templates and 12 bundled skills from Kite-only hardcoding, added `project-guardian` template + `project-guardian-audit` bundled skill (19 templates, 13 bundled skills), synchronized `agentTemplatesCatalog.ts` and `agentPresets.ts`, and passed consolidated Tier 3 `verify:gate` (`VERDICT: PASS`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`APPROVE`, incl. `01f-agents-hub-templates-1366x840.png` & `04b-agents-hub-compact-960x680.png`).

---

## Log

- **L1 (2026-11-28 — User Authorization)**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **L2 (2026-11-28 — Hardening & Unit/Static Reconciliation)**:
  - Reconciled with `odd/tasks/agents-v4-fixes-and-live-control.md` (`T2` dual-format `SKILL.md` support, enriched bundled skills, 18/18 `linked_skill_refs`, unified `AgentCreatePane`). All unit/Cargo/static checks passed; `T3` remains open strictly for live Desktop CDP `verify:gate`.
- **L3 (2026-12-03 — User Requirement Update: Anti-Bias, Repo-Agnostic Templates & `Project Guardian`)**:
  > "Vamos al bloque cuatro y tal vez, inclusive la creación de un de nuevos. Agentes en la parte de templates."
  > "Okey, no, continuemos simplemente con el Project Guardian. Eh y bueno, las otras cosas que habían comentado tú con el bloque cuatro, entonces solamente ese nuevo template. O agente. Ya instalado, no lo sé, como quieras. Diría que como template, tal vez no nos sirva el de kite . Sino que simplemente habría que instalarlo. Bueno, porque básicamente quedaría raro, el hecho de eh, que esté como en los templates, un agente que esté especializado en nuestro. Proyecto, quedaría raro."
- **L4 (2026-12-03 — T4 Implementation & Automated Checks Observed)**:
  - Implemented `Operating Context Rule` in `src-tauri/src/agent_mind/memory.rs`, decoupled all 18 templates and 12 bundled skills, added `project-guardian` + `project-guardian-audit` (`19` templates, `13` bundled skills), and synced `agentTemplatesCatalog.ts`, `agentPresets.ts`, and tests.
  - Observed passing: Cargo `78/78` (`agent_templates`, `agent_mind`, `agents::tests`), Vitest `18/18` files / `100/100` tests (`views/agents`, `views/routines`, `AgentRoster.test.tsx`), `scripts/quality/quality.test.mjs` `19/19`, `tsc --noEmit` (`0`), `verify:ipc` (`0`), `verify:design` (`0`), sanitizer `[AUDIT CLEAN]` (`752` files), and Rust-vs-Frontend `19/19` template + `13/13` skill parity check.
  - Pending to close `T3`/`T4` `[x]`: live Tier 3 Desktop CDP `verify:gate` (`--rebuild-rust`) + Independent Verifier review (`kite_subagent_run` MCP timed out during session).
- **L5 (2026-12-08 — Consolidated Tier 3 Gate PASS & Independent Visual Verifier Closeout on `T3`/`T4`)**:
  - Verified live via consolidated Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`, `consoleErrors=0, pageErrors=0`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a` `18/18` PNGs incl. `01f-agents-hub-templates-1366x840.png` & `04b-agents-hub-compact-960x680.png`, `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `20/20` PNGs — both `APPROVE`). Closed `T3 [x]`, `T4 [x]`, and marked `Status: completed`.
  - **Risk:** `Risk: none (consolidated Tier 3 verification gate closeout)`.
