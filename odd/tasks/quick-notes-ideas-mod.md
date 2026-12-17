# Quick Notes & Ideas Inbox Mod (Desktop, Agents & Mobile)

Objective: Ship an opt-in installable Mod (`quick-notes`) that lives in Kite's `titlebar.pill` slot (alongside system resource and quota badges) and RightDock/Sidebar, backed by a structured Rust store and Remote RPC so Desktop, Kite Mobile, and proactive agents (Evolution Architect, Argos) share one live idea-capture inbox with hybrid visibility (passive sweep/brief visibility + 1-click immediate agent dispatch) and full lifecycle tracking (`open -> investigating -> suggested -> done`).
Branch: `feat/linux-port-and-remote-nodes` (`kite`), `feat/desktop-visual-parity` (`kite-mobile`).
Status: completed.
Module: `quick-notes-mod`.
Scope Tier: `Tier 3 (New Installable Mod + Rust Store/IPC/RPC + Agent MCP/Prompt/Template Contract + Mobile UI)`.
Risk: item 2 (Remote RPC scope enforcement `Observe`/`Steer` and MCP read-only/family permissions), item 3 (new Tauri IPC commands, Remote `notes.*` RPC methods, MCP `kite_notes` schema, `AGENT_CONTRACT_VERSION` bump `16 -> 17`, Mod catalog manifest & offline sync), item 4 (concurrent store writes across Desktop, Mobile, and agent MCP guarded by mutex + atomic temp-rename), item 6 (cross-surface Rust/TS/Mobile tests, static gates, catalog sync, and visual inspection).
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 quick_notes:: dispatch::mcp:: agent_templates:: agent_reconcile::`, `npx tsc --noEmit`, `npx vitest run src/components/mods/widgets/QuickNotesMod.test.tsx src/components/mods/TitleBarModPills.test.tsx src/lib/mods/`, `npm --prefix ../kite-mobile test`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: adds `kite_notes` MCP tool (under `"tasks"` family with read-only `list`/`get` guard), injects compact volatile `## Quick Notes & Ideas Inbox` prompt section in `agent_mind/memory.rs` strictly when the `quick-notes` mod is installed and matching open/investigating notes exist, updates `evolution-architect` (`v9`) and `argos` (`v8`) templates in `src-tauri/src/agent_templates.rs` + `src/components/views/agents/agentTemplatesCatalog.ts`, bumps `AGENT_CONTRACT_VERSION` from `16` to `17` in `src-tauri/src/agent_reconcile.rs`, and verifies via `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Structured Quick Notes Store, Tauri IPC & Remote RPC (`src-tauri/src/quick_notes/`)**:
  - Verbatim:
    > "Es básicamente una parte como de notas rápidas que también podemos implementar en la aplicación móvil. Que su principal foco es recordar o colocar en alguna parte específica cosas rápidas que se me ocurran para implementar luego, por ejemplo mejorar toda la parte de la interfaz del componente de los mensajes en cola... almacenar en alguna parte todas las ideas o pendientes... A ver, realmente diría que lo mejor que podríamos hacer sería un mod, porque creo que no quiero sobrecargar de base con tantas cosas y funcionalidades, sino que quiero que sean opcionales."
  - Behavior:
    - Persist structured notes atomically at `<roaming_app_dir>/quick-notes.json` (max 200 items, mutex-guarded atomic write+rename, test-injectable `*_at(root)` functions).
    - Each `QuickNoteItem` carries `id`, `title`, `text`, optional `workspaceId`, optional `targetAgent` (`"evolution-architect" | "argos" | agentId`), `status` (`"open" | "investigating" | "suggested" | "done" | "archived"`), `source` (`"desktop" | "mobile" | "voice" | "agent"`), `linkedSuggestionId`, `linkedAgentId`, `linkedCampaignId`, `linkedThreadId`, `agentFeedback`, `createdAtUnixMs`, and `updatedAtUnixMs`.
    - Detect mod activation via `is_quick_notes_mod_installed_in(roaming_dir)` checking installed mods for `id == "quick-notes"`.
    - Expose Tauri IPC commands (`list_quick_notes`, `create_quick_note`, `update_quick_note`, `delete_quick_note`, `dispatch_quick_note`) and Remote RPC methods (`notes.status`, `notes.list` under `Observe`; `notes.create`, `notes.update`, `notes.delete`, `notes.dispatch` under `Steer`), reporting `modInstalled` so Mobile hides the feature cleanly when the mod is not installed.
    - Dispatching a note (`dispatch_quick_note` / `notes.dispatch`) resolves the target agent (defaulting to requested target, `evolution-architect`, or `argos`), creates/reuses an agent chat turn via `start_agent_chat_turn` instructing the agent to research the idea and link back its resulting suggestion/campaign via `kite_notes`, marks the note `investigating` with `linkedAgentId`/`linkedThreadId`, or returns an explicit `dispatched: false` + `reason` when no matching agent profile is installed.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 quick_notes::`

- **S2 — Hybrid Agent Visibility, `kite_notes` MCP Tool, Voice Capture & Contract Parity (`dispatch/mcp`, `agent_mind`, `agent_templates`, `agent_reconcile`)**:
  - Verbatim:
    > "Eso lo puedo decir yo o escribirlo en esta parte como de notas. Luego eso tal vez será como enviado a un agente para que lo investigue y luego me lo dé como sugerencia tal vez, o devolución... La idea también sería que los agentes pudieran verlas. Por ejemplo, el agente de Evolution o Argos. Para que luego me las den como sugerencias en sus respectivas partes o paneles."
    > "Eh, diría que la opción recomendada, acepta lo que quiero."
  - Behavior:
    - Register MCP tool `kite_notes` (`list`, `get`, `create`, `update`, `delete`) under the `"tasks"` tool family in `dispatch/mcp/permissions/policy.rs` (`list`/`get` read-only safe; mutating actions respect role/permission policy).
    - Inject a bounded volatile prompt section `## Quick Notes & Ideas Inbox` (<= 6 items, <= 900 chars) in `agent_mind/memory.rs` ONLY when the `quick-notes` mod is installed AND open/investigating notes match the agent (`target_agent` is `None` or matches the agent's id/template). Zero prompt overhead when the mod is not installed or the inbox is empty.
    - Update `evolution-architect` (`v9`) and `argos` (`v8`) templates in `src-tauri/src/agent_templates.rs` and mirror in `src/components/views/agents/agentTemplatesCatalog.ts`:
      - Evolution Architect checks open `kite_notes` alongside Project Memory & `ROADMAP.md`, investigates relevant ideas, emits Suggestions/Campaigns, and links them back via `kite_notes(action="update", status="suggested", linked_suggestion_id=...)`.
      - Argos can capture voice/chat quick notes via `kite_notes(action="create", source="voice")` and surface pending quick notes in briefs/suggestions.
    - Bump `AGENT_CONTRACT_VERSION` from `16` to `17` in `src-tauri/src/agent_reconcile.rs` and keep all template/reconcile unit tests and `verify:agent-contracts` green.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::mcp:: agent_templates:: agent_reconcile::`, `npm run verify:agent-contracts`

- **S3 — Desktop Installable Mod `quick-notes` (`template-packs/mods/quick-notes`, `TitleBarModPills`, `QuickNotesMod`)**:
  - Verbatim:
    > "Podría ser como un componente que esté en la parte superior donde está por ejemplo el monitor de recursos, el de las cuotas. Que esté en la parte superior como dije. Y se pueda ir agregando y eliminando."
  - Behavior:
    - Author Schema v3 installable Mod pack `template-packs/mods/quick-notes/mod.json` (`id: "quick-notes"`, `iconName: "notebook-pen"`, `allowedSlots: ["titlebar.pill", "right-dock", "sidebar", "bottom-drawer"]`, `defaultSlots: ["titlebar.pill", "right-dock"]`, overlay popup + Command Palette open command) plus WebP gallery previews synced into the offline bundle.
    - Add `quick-notes` summary pill in `TitleBarModPills.tsx` displaying localized label (`Ideas` / `Notas`), live open count, status tone (`accent`/`warn`/`neutral`), and lazy store hydration only when the mod is active in `titlebar.pill`.
    - Build `QuickNotesMod.tsx` + `quickNotesStore.ts` + `quick-notes-mod.css` + `quickNotesMod.ts` (EN/ES):
      - Popover (`titlebar.pill`) & RightDock & Sidebar views using Kite visual tokens (zero arbitrary radii/heights, zero silent IPC catch).
      - 1-line quick-capture input (Enter to add), target agent selector (`Auto / Evolution / Argos`), workspace scope filter (`Workspace / Global`), status tabs (`Open / Active / Suggested / Done`), inline edit, delete, mark done, 1-click **"Send to Evolution"** / **"Send to Argos"** dispatch, and agent feedback / linked suggestion badge.
  - Checks: `npx vitest run src/components/mods/widgets/QuickNotesMod.test.tsx src/components/mods/TitleBarModPills.test.tsx src/lib/mods/`, `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`

- **S4 — Kite Mobile Quick Notes Modal & Host-Gated Sync (`../kite-mobile`)**:
  - Verbatim:
    > "Una parte como de notas rápidas que también podemos implementar en la aplicación móvil... vamos con la opción recomendada"
  - Behavior:
    - Add `src/state/quickNotesStore.ts` (Zustand store consuming `notes.status`, `notes.list`, `notes.create`, `notes.update`, `notes.delete`, `notes.dispatch`, gracefully handling `method_not_found` and `modInstalled: false`).
    - Add `src/components/notes/QuickNotesModal.tsx` with quick-capture input, target selector (`Auto / Evolution / Argos`), workspace filter toggle, status filters, 1-tap dispatch to agent, mark done, and delete.
    - Mount a compact header icon button with live open badge in `app/(tabs)/index.tsx` alongside the Quotas button, rendered ONLY when the connected host reports `modInstalled === true`.
  - Checks: `npm --prefix ../kite-mobile test`, `npm --prefix ../kite-mobile run typecheck`

## Tasks

- [x] **T1** (`S1`, Risk: `item 2, 3, 4`, route: `inline`): Build `src-tauri/src/quick_notes/` (`mod.rs`, `store.rs`, `dispatch.rs`, `commands.rs`, `rpc.rs`, `prompt.rs`, `mcp.rs`, `tests.rs`) and wire Tauri IPC in `main.rs` + Remote RPC delegation in `remote/rpc.rs` (preserving file-line ratchets).
- [x] **T2** (`S2`, Risk: `item 2, 3`, route: `inline`): Wire `kite_notes` MCP tool & permissions, inject gated passive `Quick Notes` prompt block in `agent_mind/memory.rs`, update `evolution-architect` (`v9`) + `argos` (`v8`) templates & frontend catalog parity, and bump `AGENT_CONTRACT_VERSION` to `17`.
- [x] **T3** (`S3`, Risk: `item 3`, route: `inline`): Create `template-packs/mods/quick-notes/mod.json`, gallery previews, `src/lib/ipc/quickNotes.ts`, `quickNotesStore.ts`, `QuickNotesMod.tsx`, `quick-notes-mod.css`, EN/ES i18n, `TitleBarModPills.tsx` summary pill, and `QuickNotesMod.test.tsx`.
- [x] **T4** (`S4`, Risk: `item 3`, route: `inline`): Implement `kite-mobile` `quickNotesStore.ts`, `QuickNotesModal.tsx`, host-gated header entry in `app/(tabs)/index.tsx`, and Vitest coverage.
- [x] **T5** (`S1-S4`, Risk: `item 6`, route: `inline`): Run full Rust/TS/Vitest/Mobile tests, catalog/bundle sync, `verify:ipc`, `verify:design`, `verify:agent-contracts`, sanitizer audit, pre-review `simplify-code` pass, and close ODD with verified evidence.

## Log

- **L1 (2026-12-16)**:
  > "Mira. Últimamente estaba pensando en un nuevo mall o, no lo sé, nuevas features tal vez que podríamos llegar a implementar en la aplicación. Es básicamente un. Una parte como de notas rápidas que también podemos implementar en la aplicación móvil. Que bueno, su principal foco es. Acotar, o bueno no. Recordar. O eh, colocar en alguna parte específica. Cosas rápidas que se me ocurran para implementar luego, por ejemplo. Mejorar toda la parte de la interfaz de el componente de los mensajes en cola, un ejemplo. Eso yo se lo puedo decir rápidamente a alguna gente o dejarlo, o sea, no, perdón, eso lo puedo decir yo o escribirlo en la esta parte como de notas. Luego eso tal vez será como enviado a un agente para que lo investigue y lo bueno, luego me lo dé como sugerencia tal vez, o devolución. Pero claro, la idea sería como poder almacenar en alguna parte todas las eh, o pendientes. Algo similar a eso. Podría ser como un componente que esté en la parte superior donde está por ejemplo el monitor de recursos, el de las cuotas. Eh, que esté en la parte superior como dije. Y se pueda ir agregando y eliminando. La idea también, bueno, sería que los agentes pudieran verlas. Por ejemplo, la gente de Evolution o Argos. Para que luego me las den como sugerencias. En sus respectivas partes o paneles."
- **L2 (2026-12-16 — Grill Round 1, Installable Mod)**:
  > "A ver, realmente diría que lo mejor que podríamos hacer sería un mod, porque creo que no quiero sobrecargar de base con tantas cosas y funcionalidades, sino que quiero que sean opcionales. Por ende, un mod me parece correcto."
- **L3 (2026-12-16 — Grill Round 2, Hybrid Agent Consumption)**:
  > "Eh, diría que la opción recomendadas, eh acepta lo que quiero."
- **L4 (2026-12-16 — Grill Round 3 & Execution Authorization, Full E2E Scope)**:
  > "Me, vamos con la opción recomendada, ya, bueno, quiero que comiences como tal con la implementación, ve con las opciones recomendadas simplemente."
- **L5 (2026-12-16 — Verified Implementation & Closeout)**:
  - Implemented `S1`–`S4` (`T1`–`T5`) end-to-end across `kite` and `../kite-mobile`.
  - Observed passing checks:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (both `kite` CLI and `kite-code` compile cleanly; standalone `kite` CLI serves real `kite_notes` MCP CRUD).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 quick_notes:: dispatch::mcp::tests::tool_definitions agent_reconcile::tests::reconcile_v11_auto_aligns agent_reconcile::tests::reconcile_v11_migrates_evolution_architect agent_templates::tests::consolidated_team_includes_argos`: PASS (`8/8`).
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`: PASS (`41/41`).
    - `npx tsc --noEmit` & `npm run build:vite`: PASS (`0` TS errors, production Vite bundle built).
    - `npx vitest run src/components/mods/widgets/QuickNotesMod.test.tsx src/components/mods/TitleBarModPills.test.tsx src/lib/mods/modSchema.test.ts src/lib/mods/modIntentAndRenderer.test.ts`: PASS (`4/4` files, `26/26` tests).
    - `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews` & `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`: PASS (`quick-notes v1.0.0`, 5 distinct WebP previews inspected visually).
    - `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`: PASS (`0` errors, `0` leaks, `26` templates in full Rust/TS parity).
    - `npm --prefix ../kite-mobile test` (`45/45` files, `381/381` tests) & `npm --prefix ../kite-mobile run typecheck` (`0` errors): PASS.
  - Inline `simplify-code` pass: decoupled `quick_notes/mcp.rs` from `crate::dispatch` so `kite` CLI binary executes real `kite_notes` CRUD without stubs; gated Tauri event bridge on `__TAURI_INTERNALS__`; all legacy baseline file-line ratchets respected (`main.rs: 1524`, `rpc.rs: 3967`, `memory.rs: 4037`, `agent_templates.rs: 4628`, `agent_reconcile.rs: 7634`, `agentTemplatesCatalog.ts: 2181`).
