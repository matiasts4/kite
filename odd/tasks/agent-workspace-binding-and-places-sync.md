# Agent Workspace Binding, Places Sync, and Routine Alignment

- **Status:** Complete
- **Scope:** Agents Settings (`Places`), Agent Creation (Templates / AI / Custom), Agent Chat drafts & threads, Routines, `agent_mind` workspace isolation, and Agent Doctor startup reconciliation (`AGENT_CONTRACT_VERSION = 3`).
- **Agent Impact:** Bumps `AGENT_CONTRACT_VERSION` from `2` to `3` in `src-tauri/src/agent_reconcile.rs`; adds the `routine_workspace_mismatch` Agent Doctor rule; auto-heals misaligned template-managed workspace packs (`kp-<tpl>-workspace`) and template/starter routines on startup while keeping staged pending writes for custom packs/routines; adds `"workspaceId"` to `ALLOWED_ROUTINE_PATCH_KEYS` in `src-tauri/src/agent_mind/pending_writes.rs`. No removals or breaking changes to `BUNDLED_SKILLS` or `AGENT_TEMPLATES`.
- **Risk:** item 1 (chat thread `workspaceId` / CWD lifecycle and warm provider session invalidation), item 3 (routine runtime CWD / session-open guards and learning workspace bounds), item 4 (startup reconciliation of existing agent configs, knowledge packs, and routines; non-destructive backup preserved). Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).
- **Primary Files:**
  - `src-tauri/src/agents.rs`
  - `src-tauri/src/main.rs`
  - `src-tauri/src/agent_mind/memory.rs`
  - `src-tauri/src/agent_mind/learning.rs`
  - `src-tauri/src/agent_mind/pending_writes.rs`
  - `src-tauri/src/agent_reconcile.rs`
  - `src-tauri/src/routines.rs`
  - `src-tauri/src/chat_commands/threads_cmd.rs`
  - `src-tauri/src/chat/threads.rs`
  - `src/components/views/agents/agentWorkspace.ts`
  - `src/components/views/agents/AgentSettingsTab.tsx`
  - `src/components/views/agents/AgentTemplatesGallery.tsx`
  - `src/components/views/agents/AgentCreatePane.tsx`
  - `src/components/views/agents/AgentsEnvironmentHub.tsx`
  - `src/components/views/agents/AgentChatShell.tsx`
  - `src/components/views/AgentsView.tsx`
  - `src/components/views/chat/hooks/useChatDraftConfig.ts`
  - `src/components/views/chat/useChatSession.ts`
  - `src/components/views/ChatView.tsx`
  - `src/components/views/RoutinesView.tsx`
  - `src/components/views/routines/RoutineCard.tsx`
  - `src/components/views/routines/RoutineEditorDrawer.tsx`

---

## Specs

### S1 — Immediate Cascade When Changing Agent `Places`
- Changing an agent's `place_display_names` via `update_agent_profile` immediately aligns all dependent workspace bindings when the new primary Place resolves to an authorized workspace or root path:
  - Updates misaligned workspace knowledge packs (`pack.id == "kp-<tpl>-workspace"` or `pack.root_path` pointing to another registered workspace) to the new primary Place root/path and reindexes stale entries.
  - Updates misaligned routine `workspaceId` values pointing to another workspace to the newly resolved primary `workspaceId`.
  - Updates non-archived agent threads? No — historical threads preserve their recorded workspace unless switched cleanly via `configure_thread`, while warm non-running provider sessions (`session_manager`) whose binding no longer matches the new primary workspace are invalidated so the next chat starts cleanly.
- Path matching recognizes canonical Windows paths, raw directory paths, workspace IDs, and workspace display names uniformly (case-insensitive on Windows, stripping any verbatim `\\?\` prefix).

### S2 — Explicit Workspace Selection During Agent Creation
- Creating an agent from Templates (`AgentTemplatesGallery`), AI generator, or Custom form (`AgentCreatePane` / `AgentsEnvironmentHub`) exposes a clear Project / Workspace selector defaulted sensibly rather than silently binding exclusively to `last_opened_at_unix_ms`.
- Template installation continues to pass `workspacePath` and `extraPlaces` through `install_agent_template`, and AI/Custom creation sends explicit `placeDisplayNames` so knowledge packs and starter routines bind to the intended repository from first creation.

### S3 — Draft, Thread, and Chat Surface Workspace Inheritance
- `AgentsView` computes `effectiveAgentWorkspaceId` by resolving the active agent's primary Place first (`resolveAgentDefaultWorkspaceId`), falling back to the Code-mode workspace only when Places are empty or unresolved.
- Agent chats created without an explicit `workspaceId` fall back in `create_agent_chat` to `resolve_agent_default_workspace_id`, inheriting the agent's primary Place.
- Draft chats (`activeThread === null`) allow selecting or switching `workspaceId` via `ChatDraftConfig` and forward it through `materializeEphemeralDraft` / `handleStartThreadFromHome` and `AgentChatShell` / `ChatView`.
- Switching `workspaceId` on an existing thread via `configure_thread` clears non-worktree `workingDirectory`, clears `providerSessionId`, and invalidates any warm provider session in `session_manager`.
- Switching between agents in chat resets `draftConfig` so one agent's stale draft workspace never leaks into another agent.

### S4 — Strict `agent_mind` Isolation and Learning Bounds
- `resolve_agent_workspace_roots` and `resolve_agent_bound_workspace_ids` treat explicit `Places` as authoritative: when `place_display_names` resolves to one or more directories/workspaces, legacy threads from unrelated workspaces do NOT widen context or learning aggregation.
- Legacy thread-derived fallback runs only when explicit `Places` are empty or yield no resolvable directories, and excludes archived threads.
- `resolve_authorized_places` recognizes registered workspace paths in addition to display names, IDs, and direct filesystem directories.

### S5 — Routine Workspace Alignment, Runtime Guards, and UI Editing
- `resolve_routine_cwd_for_agent` rejects routine `workspace` directories outside explicit `place_roots` when `Places` are configured.
- `launch_routine_chat_turn` validates CWD and clamps `effective_thread_ws` before creating or executing a routine thread.
- `trigger_session_open_routines_with` skips routines whose resolved target workspace lies outside the owning agent's explicit `Places`.
- `RoutineCard`, `RoutineEditorDrawer`, and `RoutinesView` display each routine's bound project badge and let users inspect or edit its `workspaceId`.
- `ALLOWED_ROUTINE_PATCH_KEYS` allows `"workspaceId"` for agent Doctor / pending-write routine alignment.

### S6 — Agent Settings UX and Startup Auto-Heal (`AGENT_CONTRACT_VERSION = 3`)
- `AgentSettingsTab` adds a native OS folder picker button (`pick_agent_place_folder`), highlights the Primary Place (first entry used as default chat/routine/pack project), warns inline when a Place string fails to resolve to a registered workspace or directory on disk, and refreshes `agent_mind` + dispatches `kite:routines-changed` upon saving Places.
- `agent_reconcile.rs` bumps `AGENT_CONTRACT_VERSION` to `3`, auto-heals `knowledge_pack_root_mismatch` for `kp-<tpl>-workspace` packs and adds `routine_workspace_mismatch` (auto-healing template/starter routines while staging pending writes for custom user packs/routines).

---

## Tasks

- [x] **T1 (Rust Core Sync & IPC):** Add path normalization, `resolve_agent_place_roots_only`, `sync_agent_workspace_dependents` (knowledge packs + reindex, routines, idle warm session invalidation), `pick_agent_place_folder`, IPC registration in `main.rs`, and unit tests in `src-tauri/src/agents.rs`.
- [x] **T2 (Agent Mind Isolation & Routines Guard):** Isolate `resolve_agent_workspace_roots` and `resolve_agent_bound_workspace_ids` to explicit Places, add canonical workspace path resolution in `resolve_authorized_places`, guard `resolve_routine_cwd_for_agent` / `launch_routine_chat_turn` / `trigger_session_open_routines_with` against out-of-place workspaces, update `create_agent_chat` fallback and `configure_thread` cleanup, and add Rust unit tests.
- [x] **T3 (Agent Doctor v3 & Pending Writes):** Add `"workspaceId"` to `ALLOWED_ROUTINE_PATCH_KEYS`, bump `AGENT_CONTRACT_VERSION = 3`, auto-heal template-managed `kp-<tpl>-workspace` packs, add `routine_workspace_mismatch` rule (auto-heal template/starter, stage custom), and add reconciliation tests.
- [x] **T4 (Frontend Draft, Thread & AgentsView Wiring):** Add `agentWorkspace.ts`, extend `useChatDraftConfig` and `useChatSession` (agent draft reset + home draft forwarding), forward `draftWorkspaceId` in `ChatView` and `AgentChatShell`, and wire Places save refresh + `effectiveAgentWorkspaceId` in `AgentsView`.
- [x] **T5 (Frontend Creation, Places UX & Routines UI):** Add workspace selector to `AgentTemplatesGallery`, `AgentCreatePane`, and `AgentsEnvironmentHub`; add Browse Folder, Primary tag, and Unresolved Place warning to `AgentSettingsTab` (+ CSS tokens); display and edit routine `workspaceId` across `AppMainStage`, `RoutinesView`, `RoutineCard`, and `RoutineEditorDrawer` (+ EN/ES i18n).
- [x] **T6 (Tests, Quality Gates & Tier 3 Verification):** Add Rust & Vitest coverage, run `cargo check --bins`, targeted `cargo test`, `npx tsc --noEmit`, `npx vitest run`, `verify:ipc`, `verify:design`, `verify:agent-contracts -- --diff`, sanitizer audit, and Tier 3 CDP gate (`verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`) with visual screenshot inspection.

---

## Log

- **L1:** User reported that **Evolution Architect** initially became associated with `crm-conecta` instead of `kite`, and after changing its configured project/folder in Agent settings, it did not switch cleanly and remained bound to the prior project:
  > "Tengo ciertas dudas sobre el funcionamiento real de las configuraciones de cada uno de los agents, ya que no está todo correctamente. Básicamente a lo que me refiero es hay una parte de seleccionar como la carpeta, directorio o proyecto que quieres utilizar para estos agents. Y bueno en este caso yo seleccioné una carpeta, pero no está funcionando. Quiero decir, quedó como asociado a otro proyecto inicialmente y se quedó con eso. No cambió más, entonces tenemos que llegar a corregir eso. Me refiero, por ejemplo, el el Evolution Architect. ¿Se creó para CRM Conecta? Y bueno. Ese no era el proyecto principal donde lo quería utilizar, sino que era Kite. Luego yo lo cambié y no se ha cambiado. Tenemos que revisar toda esa parte de lógica, ya que estuvimos trabajando bastante. En los agents últimamente."
  Root-cause audit identified: (1) creation fallback binding purely to `last_opened_at_unix_ms`, (2) `update_agent_profile` saving `place_display_names` without cascading updates to Knowledge Packs, Routines, or warm chat sessions, (3) `agent_mind` widening workspace roots/learning from prior threads even when explicit Places existed, (4) `create_agent_chat` / `AgentsView` / draft config leaking active Code-mode workspace IDs or losing draft switches, (5) `configure_thread` retaining stale `workingDirectory`/`providerSessionId` across workspace changes, and (6) `routines.rs` & `agent_reconcile.rs` missing out-of-place runtime guards and template-managed auto-heal.
- **L2:** Completed `S1–S6` / `T1–T6` with Tier 3 verification and Independent Visual Verifier sign-off:
  - **Rust Unit Tests (`0` failed):** `agents::` (`94 passed`), `agent_mind` (`54 passed`), `agent_reconcile::` (`4 passed; 1 ignored`), `routines` (`48 passed`), `chat_commands::tests::` (`18 passed`), `chat::threads::` (`25 passed`), `agent_playbooks` (`4 passed`), `local_autopilot` (`9 passed`), plus `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code` clean.
  - **Frontend & Static Gates (`0` failed):** Vitest `src/components/views/agents` + `src/components/views/routines` + `src/components/sidebar/AgentRoster.test.tsx` (`PASS`, `140.5s` inside final gate; individual edited/related/chat suites all `0` failed including `agentWorkspace.test.ts` 5, `AgentSettingsTab.test.tsx` 18, `AgentTemplatesGallery.test.tsx` 9, `AgentsEnvironmentHub.test.tsx` 8, `AgentsView.test.tsx` 15, `useChatDraftConfig.test.ts` 16, `RoutinesView.test.tsx` 11), `npx tsc --noEmit` (`PASS`, `2.6s`), `verify:ipc` (`PASS`, `715ms`), `verify:design` (`PASS`, `319ms`), `verify:agent-contracts -- --diff` (`PASS`, 27-file gate run `2026-12-10T19-27-37-790Z`), and `node .kite/sanitizer/audit-references.mjs --check` (`PASS`, `1.2s`).
  - **Tier 3 `verify:gate` & Visual Sign-Off:** Prior full 27-file gate (`test-results/quality-gate/2026-12-10T19-06-56-143Z/report.json`) returned `VERDICT: PASS` (including `cargo:kite-code` `43.9s` + `rust-debug-build` `0.7s` with zero Rust changes afterward). Final post-visual-polish 20-file gate (`test-results/quality-gate/2026-12-10T20-41-33-851Z/report.json`) returned `VERDICT: PASS` with Desktop CDP `e2e` `AGENTS-ROUTINES-01` (`1/1 passed`, `23` PNGs across `1366x840` & `960x680`, `consoleErrors=0`, `pageErrors=0`). Visual remediations landed across `RoutineCard.tsx:399-421` (split padded container from unpadded line-clamp box), `RoutineEditorDrawer.tsx:985-989` (wrapped `routine-form__note` hint eliminating horizontal overflow), `AgentSettingsTab.tsx:974-981` (`Refresh score` `secondary-button action-button--row`), `agent-templates.css:368-370` (`minmax(180px, 1fr)`), and `scripts/e2e/specs/agents-routines.e2e.mjs` (Places/Templates/Drawer visual coverage). Independent Visual Verifier audited all 23 PNGs and returned `Verdict: APPROVE` with zero defects. Protected `src/components/TitleBar.tsx` remained unmodified.
  - **Dirty-Branch & Concurrent-Session Disclosures:** Fixed pre-existing branch issues outside feature scope (`src-tauri/src/agent_campaigns/{mod.rs,runner.rs}`, `src-tauri/src/dispatch/cli/parse_cmd.rs`, `AgentTemplatesGallery.test.tsx:566-569` synced to concurrent `v3`/`v4` catalog bumps, `AgentsView.test.tsx:385-408` lazy-tab `findBy*`, `scripts/e2e/fake-driver/driver.mjs` ACP `sessionId` forwarding, and `scripts/e2e/specs/agents-routines.e2e.mjs` routine switch / `"Approved place names"` selectors). Left untouched: pre-existing `UI-LAYOUT-01` step `06` hover-pill overlap (`src/components/sidebar/sidebar-pro.css` / `ThreadRoster.tsx`) and concurrent-session `src-tauri/src/background_tasks/{mod.rs,tests.rs}` causing an unrelated order-dependent failure in `background_tasks::tests::list_tasks_excludes_subagents_and_supports_unwatch_and_clear_completed` when matched by bare `agents` substring (`passes alone in 0.12s`).
