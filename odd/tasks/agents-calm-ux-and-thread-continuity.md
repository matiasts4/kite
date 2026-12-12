# Agents Calm UX Overhaul & Cross-Thread Continuity

Objective: Replace the crowded horizontal conversation tab rail in Agents with an Option A single `44px` unified header + Chat Switcher (isolating routine runs from manual conversations), unify the duplicated `Inspector`/`Control Panel` and inline Briefing into a single calm `Inbox` panel closed by default, clean up Group Rooms / 4-tab Edit / Create with AI / Sidebar hover & header clutter, add compact cross-thread continuity + reactive-watch awareness to `agent_mind`, close the 5 reactive watch / RightDock bugs, verify via Tier 3 Desktop CDP E2E + Visual QA, and ship local updater release `v0.1.119`.
Status: in_progress
Module: agents-and-orchestration
Branch: `feat/agents-platform-v4`
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_mind::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 background_tasks::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::policy::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::runtime::pipeline::`, `npx tsc --noEmit`, `npx vitest run`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`.

---

## Specs

- **S1 — Cross-Thread Agent Continuity & Reactive Watch Reliability**:
  - Verbatim:
    > "Recuerdo que hicimos cosas, por ejemplo, que. Los agentes pudieran como, sincronizar o estar viendo lo que sería, o esperar también, los threads que lanzan ellos mismos."
    > "la idea de los agentes es que vayan aprendiendo, que tengan contexto de las cosas que hicimos anteriormente. No hay por qué como recordar todo, sino que eh... se le puede como tener el historial conectado."
  - Behavior:
    1. In `src-tauri/src/agent_mind/memory.rs`, add `render_recent_agent_conversations_from_threads` + `render_recent_agent_conversations_section` injecting a compact `## Recent Connected Conversations` digest (up to 5 recent non-routine, non-archived direct chats for the agent with cleaned 1-line 140-char summaries, capped `<= 1000` chars) and a concise 2-line `## Reactive Background Tasks & Watches` runtime note into `compile_snapshot_instructions_with_turn_context_at`.
    2. In `src-tauri/src/background_tasks/mod.rs`:
       - Fix `evaluate_wakeup_at` `on_all` barrier so `waiting` siblings are treated as still open alongside `running` siblings.
       - Fix `register_watch_with_presence_at` fast-settle race so already-settled/waiting targets immediately invoke `evaluate_wakeups_for_row`.
       - Track `task_ids` on `WakeupNotice`, revert `last_notified_status = NULL` (`revert_notified_status_at`) whenever `svc.send` or `guard_online` fails (e.g. owner `Blocked`), and invoke `flush_pending_owner_wakeups_at` from `on_thread_state_changed_at` when an owner unblocks to `idle`/`running`.
    3. Hook `crate::background_tasks::on_thread_state_changed` on approval resolution in `src-tauri/src/chat/runtime/pipeline.rs` and on turn start (`status = "running"`) in `src-tauri/src/chat/runtime/turn.rs`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_mind:: background_tasks:: dispatch::policy:: chat::runtime::pipeline::`.

- **S2 — Option A Calm Single-Bar Header & Chat Switcher (Routine Separation)**:
  - Verbatim:
    > "tenemos como una complejidad en cuanto a la cantidad de conversaciones se van acumulando arriba... a la larga después nos iremos como perdiendo en las cosas que realmente importan desde los agentes."
    > "la rutina y esas cosas que están en segundo plano no afectan, eso me parece perfecto. Okey, también me parece correcto eso de que lo del título del chat. Y poder desplegar y ver. Chat anterior y sus conversaciones... probemos con la opción A, la recomendada."
  - Behavior:
    1. Remove the horizontal tab rail (`_rail_33zx5_27`) from `AgentChatShell.tsx` and introduce `AgentChatSwitcher.tsx`: trigger (`data-testid="agent-chat-switcher-trigger"`) in a single `44px` `.agent-pane__header--unified` showing active chat title, running/waiting/error dot, chevron, and green unread dot (`data-testid="agent-switcher-has-unread"`) if any unselected manual chat is unread.
    2. Portaled popover (`data-testid="agent-chat-switcher-popover"`) shows search (when `tabs.length > 4`), manual chats (`!tab.routineId`) with unread dot (`data-testid="agent-tab-unread-dot-${tab.id}"`), relative time, inline rename & archive, a collapsible `Routine runs (N)` secondary section (collapsed unless a routine thread is active), and footer actions (`+ New`, `Archived chats`).
    3. Header right groups `[Working (only if > 0)]`, `[Inbox (count/dot)]`, `[Edit]`, and `[...]` overflow (`Open in Thread`, `Archived chats`, `Auto`). `ChatView.tsx` selects the latest non-routine manual chat by default when opening an agent.
  - Checks: `AgentChatShell.test.tsx`, `AgentsView.test.tsx`, `npm run verify:design`.

- **S3 — Single Unified Inbox (Zero Duplication) & Calm Chrome**:
  - Behavior:
    1. Unify `Inspector` / `Control Panel` labels to `Inbox` / `Bandeja` (`agentShellHub.ts`, `agentControlPanel.ts`), keeping `data-testid="agent-inspector-approval-count"` and `data-testid="agent-control-panel"`.
    2. Default side Inbox to closed (`saved === 'true'`), auto-opening when toggled via an attention badge.
    3. Hide `AgentProactiveBriefing` completely (`return null`) while `inspectorVisible` is `true`, and keep Briefing collapsed by default on active non-draft conversations.
    4. Remove `Powered by {engine}` subtitle, hide `0 working` pill when idle, and strip internal `v{item.version}` metadata from `AgentItemsPanel.tsx`.
  - Checks: `AgentControlPanel.test.tsx`, `AgentProactiveBriefing.test.tsx`, `AgentItemsPanel.test.tsx`.

- **S4 — Clean Group Rooms, 4-Tab Edit & Unified Create Flow**:
  - Behavior:
    1. Render `Group Rooms` (`viewMode === 'groups'`) with its own dedicated 1-bar header (`Group Rooms` + `Back to agent`), unmounting single-agent header and single-agent `agent-face-tabs`.
    2. Consolidate Edit tabs from 8 down to 4 (`General`, `Memory`, `Skills`, `Automation` containing `Playbooks` / `Audit` switcher + `Routines` trigger), redirecting legacy `items`/`suggestions` views to `chats` + open Inbox.
    3. Remove single-tab `role="tablist"` wrapper in `AgentSkillsTab.tsx`.
    4. Expose `Templates | Create with AI | Custom` cleanly at top level in `AgentCreatePane.tsx`, and align empty-state buttons in `AgentsView.tsx` (`Browse Templates` -> Templates; `New Agent` -> Create with AI).
  - Checks: `AgentsView.test.tsx`, `AgentSkillsTab.test.tsx`.

- **S5 — Sidebar, `BackgroundTasksPill`, `App.tsx` & `RightDock` Fixes**:
  - Behavior:
    1. Fix `.sidebar-agent-row:hover .sidebar-agent-row__needs-you` (`sidebar-agents-band.css`) so the `Needs you` button stays visible and clickable under mouse hover without overlapping Pin/Settings buttons.
    2. Simplify `SidebarAgentsBand.tsx` header to `Manage` + `New Agent` (removing duplicate `Campaigns` and redundant header `Rooms` icons while keeping `Group Rooms` directly accessible in the sidebar sublist even when empty).
    3. In `src/App.tsx`, `handleSelectAgent` always resets `setAgentViewMode('chats')`.
    4. In `BackgroundTasksPill.tsx` + `useAppGlobalEvents.ts`, clicking Open on a `teammate` task routes to Agents Mode (`mode: 'agent'`) with `agentId` + `selectedAgentThreadId`; expanding preview for a running process triggers immediate refresh + 2s interval refresh while open & running.
    5. Eagerly initialize `sessionThreadActivity` subscription in `src/components/RightDock.tsx` at module top level so pre-dock `kite:session-thread-touched` events are never dropped.
  - Checks: `BackgroundTasksPill.test.tsx`, `useAppGlobalEvents.test.ts`, `verify:ipc`, `verify:design`.

- **S6 — Tier 3 Verification & Local Updater Release `v0.1.119`**:
  - Verbatim:
    > "cuando termines eso me gustaría que generaras la actualización para pasar a una nueva versión y probar absolutamente todas las cosas que tenemos."
  - Behavior:
    1. Pass all targeted Rust tests, `tsc --noEmit`, Vitest suites, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, `TitleBar.tsx` diff empty, Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`, and Independent Read-Only Visual QA Verifier (`1366x840` & `960x680` PNGs).
    2. Package and publish signed local updater release `v0.1.119` via `node scripts/release.mjs patch --skip-tests ...` and verify `http://127.0.0.1:9101/studio/latest.json`.

- **S7 — Switcher Persistence, Status Distinction, Routine Summary Parity, Needs-You Card Dimensions & Proposal Hygiene**:
  - Verbatim:
    > "que los agentes puedan ir actualizando o borrando propuestas. Para que, bueno, no se vea, o mantengamos una integridad realmente."
    > "Cuando, bueno, se está comenzando a ejecutar uno y se queda en ejecución, por ejemplo yo la apreto para inspeccionar. Em y luego me paso a otra, básicamente se pierde la que seleccioné. Y simplemente se va como a la primera que aparece en la lista... podríamos agregar un punto distinto a los que estén en ejecución. O agregar el componente que ya utilizamos, que es como de estado... y que también, si es que yo lo aprieto y cambio a otro thread, y luego vuelvo, que pueda mantener eso."
    > "lo que quiere corregir básicamente de esto era, la muestra, porque aquí se ve que en el botón, no se tiene una correcta como eh, dimensiones, entonces tenemos que llegar a corregir eso. Y bueno, también las cosas que tú encontraste también hay que llegar a corregirlas, así que quiero que, quiero que procedas."
- **L5 (2026-12-09 — Verbatim S8 Request & Approval to Include in `v0.1.120`)**:
  > "Otra cosa que también podríamos sumar a esto sería la... correcta bueno, mejorar básicamente la muestra de esta bandeja en su totalidad, la bandeja de la zona derecha. Creo que podríamos agregar cierto diseño a, por ejemplo, los estados, por ejemplo, si la postura es bajo demanda, proactivo o autónomo, mostrar un poco más de diseño, mejorar básicamente eso. Porque creo que se ve muy no lo sé, rígido. ¿Es algo que podríamos llegar a mejorar?"
  > Approved Option 1 (`2026-12-09`): include both the concurrent working-tree `RightDock`/`SwarmOverviewTab`/mode-transition updates and the full 3-tab `Bandeja` redesign (`S8`) in `v0.1.120`, fix the E2E switcher seed, run Tier 3 `verify:gate` + Visual QA Verifier, and publish `v0.1.120` locally.
  - Behavior:
    1. **Rust `routineId` summary parity (`src-tauri/src/chat/threads.rs`)**: `thread_summary()` emits `"routineId": thread.get("routineId").cloned().unwrap_or(Value::Null)` so agent conversation summaries preserve routine ownership and separate reliably under `Routine runs (N)` in `AgentChatSwitcher`.
    2. **Pending proposal integrity hygiene in agent prompts (`src-tauri/src/agent_suggestions.rs`, `src-tauri/src/agent_mind/memory.rs`, `src-tauri/src/routines.rs`)**:
       - `agent_suggestions::render_pending_suggestions_hygiene_section_at(root, agent_id, max_entries)` lists active `pending` suggestion IDs + titles (omitted when zero pending) and instructs the agent to review/maintain them with `kite_agent_suggest` (`update`, `resolve`, `delete` without polluting user `dismissed_titles`; `dismiss` reserved for user rejections).
       - `build_look_around_instruction_suffix_with_workspace_at`, `render_proactive_posture_section` (`## Proactive Initiative Contract`), `compile_snapshot_instructions_with_turn_context_at`, and starter Look-Around routine prompts surface these hygiene rules and active pending IDs.
    3. **Per-agent last-selected thread persistence (`useChatGridPersistence.ts`, `useChatSession.ts`, `ChatView.tsx`, `AgentsView.tsx`, `App.tsx`)**:
       - Persist `AGENT_SELECTED_THREAD_STORAGE_KEY` (`kite.agent.selectedThread.v1`) per agent (`readLastSelectedAgentThread`, `writeLastSelectedAgentThread`, `pickPreferredAgentThread`) with priority `initialThreadId > savedAgentThreadId > firstManualThread > summaries[0]`, allowing inspected running/routine chats to persist across switching agents or switching to Thread mode and back; clear when archived and guard `initChatView` with `switchRequestSeqRef` so in-flight loads never clobber manual selection; sync `selectedAgentThreadId` into `App.tsx` / `RightDock`.
       - Fix `ChatView.tsx` switcher timestamp mapping (`updatedAtUnixMs ?? updatedAt ?? createdAtUnixMs ?? createdAt`) and `pendingApproval`/`pendingUserInput` -> `'waiting'` status.
    4. **Canonical `AgentStatusIndicator` in `AgentChatSwitcher` (`AgentChatSwitcher.tsx`, `agent-surface.css`)**:
       - Render `<AgentStatusIndicator />` (`running`, `waiting`, `failed`) in both switcher rows and trigger button (`hasOtherRunning` indicator when another chat is running), keeping the static green dot strictly for unread idle chats.
    5. **Needs-You Card Dimensions & `Bandeja` Clipping Fix (`AgentItemsPanel.tsx`, `agent-items.css`, `agent-hub.css`)**:
       - Stack `.agent-items__options` cleanly (`flex-direction: column`), replace fixed `height: var(--control-row)` on `.agent-items__option-pill` with flexible `height: auto; min-height: var(--vl-control-md); padding: 7px 10px;` + `.agent-items__option-label` wrapping (`overflow-wrap: anywhere`) and non-shrinking `Recommended` tag, allow `.agent-items__filters` / `.agent-items__filter` and `.agent-control-panel__tabs` / `.agent-control-panel__tab` to shrink/wrap within the `360px` panel with zero horizontal overflow or vertical clipping.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::threads:: agent_suggestions:: agent_mind:: routines::`, Vitest (`AgentChatSwitcher.test.tsx`, `AgentItemsPanel.test.tsx`, `useChatGridPersistence.test.ts`, `AgentsView.test.tsx`), `npx tsc --noEmit`, Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`, Independent Visual QA, and local release `v0.1.120`.

- **S8 — Bandeja Visual Polish, Tactile Proactive Posture & Clean Markdown Previews**:
  - Verbatim:
    > "Otra cosa que también podríamos sumar a esto sería la... correcta bueno, mejorar básicamente la muestra de esta bandeja en su totalidad, la bandeja de la zona derecha. Creo que podríamos agregar cierto diseño a, por ejemplo, los estados, por ejemplo, si la postura es bajo demanda, proactivo o autónomo, mostrar un poco más de diseño, mejorar básicamente eso. Porque creo que se ve muy no lo sé, rígido. ¿Es algo que podríamos llegar a mejorar?"
  - Behavior:
    1. **Clean Panel Header & Calm Chrome across `AgentControlPanel`, `Items`, `Suggestions`, and `Overview` (`AgentControlPanel.tsx`, `agent-hub.css`, `agent-home.css`, `agent-items.css`, `agent-suggestions.css`)**:
       - Remove the heavy title icon emblem box and nested card-within-card borders/radial color washes/gradient button fills across `Inbox` (`Bandeja`).
       - Use sentence-case section labels without redundant decorative eyebrow icons, hairline separators, and quiet glass elevation tokens (`var(--glass-nested-bg)`, `var(--glass-elevated-bg)`).
    2. **Tactile Proactive Posture Selector (`AgentControlPanel.tsx`, `agent-hub.css`)**:
       - Replace the rigid flat `.agent-settings__choice-row` buttons with `.agent-posture-selector` + 3 tactile `.agent-posture-card` radios (`on_demand` / `Hand`, `proactive` / `Compass`, `autonomous` / `ShieldCheck`) featuring distinct semantic active styling (neutral elevated for On Demand, accent for Proactive, status-running green for Autonomous) paired with a live `.agent-posture-detail` description strip below.
    3. **Clean Markdown Previews (`AgentControlPanel.tsx`)**:
       - Strip inline markdown (`**bold**`, `__bold__`, `*italic*`, `` `code` ``, `[label](url)`, leading list markers) in `SOUL.md` and Identity brief previews (`stripInlineMarkdown` + 3-line CSS clamp on `.agent-overview-card__purpose`).
  - Checks: `AgentControlPanel.test.tsx`, `npx tsc --noEmit`, `npm run verify:design`, Tier 3 `verify:gate`, and Independent Visual QA across both Kite Dark and Aurora Studio glass surfaces.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1, 3, 4 (agent_mind turn prompt context + background_tasks SQLite wakeup & barrier locking)`, route: `delegated (Worker 1)`): Add connected recent conversations digest + reactive watch guidance in `agent_mind/memory.rs`, fix silent dropped wakeups / `on_all` waiting sibling barrier / fast-settle race in `background_tasks/mod.rs`, and hook approval/start state changes in `pipeline.rs` & `turn.rs`. (Implemented and verified across `agent_mind::`, `background_tasks::`, `dispatch::`, `chat::runtime::`, and Tier 3 `verify:gate`.)
- [x] **T2** (`S2, S3, S4`, Risk: `item 3 (AgentsView / ChatView / AgentChatShell surface props + EN/ES i18n)`, route: `delegated (Worker 2)`): Implement `AgentChatSwitcher.tsx` (Option A), single `44px` unified header, closed-by-default Inbox & hidden duplicate Briefing, calm chrome, independent Group Rooms, 4-tab Edit, and Create with AI accessibility, plus tests. (Implemented and verified in Vitest, `AGENTS-ROUTINES-01`, and Visual QA.)
- [x] **T3** (`S5`, Risk: `none (local CSS hover fix, sidebar actions, BackgroundTasksPill routing, RightDock eager import)`, route: `delegated (Worker 3)`): Fix `.sidebar-agent-row__needs-you` hover clickability, simplify `SidebarAgentsBand` header, fix `App.tsx` agent view switch reset, route `teammate` tasks + live running preview in `BackgroundTasksPill`/`useAppGlobalEvents`, and eagerly import `sessionThreadActivity` in `RightDock.tsx`. (Implemented and verified in Vitest, `tsc --noEmit`, and CDP E2E.)
- [x] **T4** (`S6`, Risk: `item 1, 3, 4`, route: `parent + independent visual verifier`): Audit worker diffs, run Rust & frontend test suites, static gates (`tsc`, `verify:ipc`, `verify:design`, sanitizer, `TitleBar.tsx` empty), Tier 3 `verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`, and Independent Visual QA Verifier. (Passed 9/9 gate stages in `test-results/quality-gate/2026-12-09T16-29-46-377Z/report.json` and Visual QA `APPROVE` across 38/38 PNGs.)
- [x] **T5** (`S6`, Risk: `item 5 (local updater build & feed publication)`, route: `parent`): Build, sign, and publish local updater release `v0.1.119` via `scripts/release.mjs` and verify `http://127.0.0.1:9101/studio/latest.json` + `tsc --noEmit`. (Published local signed `0.1.119` feed & installer `feed/studio/Kite-Code_0.1.119_x64-setup.exe`.)
- [ ] **T6** (`S7`, Risk: `item 3 (shared thread summary payload & agent turn/look-around prompt sections)`, route: `inline`): Emit `routineId` in `chat/threads.rs` `thread_summary()` and inject active pending suggestion IDs + `update`/`resolve`/`delete` integrity hygiene rules in `agent_suggestions.rs`, `agent_mind/memory.rs`, and `routines.rs`, with focused Rust tests.
- [ ] **T7** (`S7`, Risk: `item 3 (AgentsView / ChatView / App agent thread selection & Inbox card layout)`, route: `inline`): Persist per-agent selected thread IDs across agent & thread switches, replace static running dots with `<AgentStatusIndicator />` in `AgentChatSwitcher`, fix `updatedAtUnixMs` timestamps, and fix `.agent-items__option-pill` + `Bandeja` filter/tab wrapping & dimensions, with Vitest & CDP E2E coverage.
- [ ] **T8** (`S7`, Risk: `item 5 (Tier 3 verification gate, Visual QA & local updater release v0.1.120)`, route: `parent + independent visual verifier`): Run focused Rust/Vitest/tsc checks, Tier 3 `verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout`, Independent Visual QA Verifier, and publish local updater release `v0.1.120`.
- [ ] **T9** (`S8`, Risk: `none (visual CSS/JSX polish inside AgentControlPanel, Items, Suggestions, Overview + markdown preview stripping)`, route: `inline`): Redesign the right-hand `Bandeja` (`AgentControlPanel.tsx`, `agent-hub.css`, `agent-home.css`, `agent-items.css`, `agent-suggestions.css`) with tactile Proactive Posture cards + detail bar, de-boxed hairline card hierarchy, clean tabs/items/suggestions surfaces without radial washes, and markdown-stripped `SOUL.md` / brief previews, with Vitest & CDP E2E coverage.

---

## Log

- **L1 (2026-12-09 — Verbatim Request)**:
  > "La idea es esa, continuar corrigiendo y mejorando. Luego verificar si que las cosas que hicimos funcionaron, por ejemplo, para la parte de agents. Recuerdo que hicimos cosas, por ejemplo, que. Los agentes pudieran como, sincronizar o estar viendo lo que sería, o esperar también, los threads que lanzan ellos mismos... Me gustarían propuestas claras, que exploraras, que me comentaras qué podemos llegar a hacer."
- **L2 (2026-12-09 — Verbatim Approval)**:
  > "Okey, a ver, de los patrones que pudimos detectar están como bastante buenos. Quiero decir, la rutina y esas cosas que están en segundo plano no afectan, eso me parece perfecto. Okey, también me parece correcto eso de que lo del título del chat. Y poder desplegar y ver. Chat anterior y sus conversaciones. Pero claro, la idea de los agentes es que vayan aprendiendo, que tengan contexto de las cosas que hicimos anteriormente. No hay por qué como recordar todo, sino que eh... se le puede como tener el historial conectado. Entonces, siguiendo como esa línea creo que, bueno, la opción uno está bien. Lo del acordeón en la sidebar diría que con el tiempo nos va a molestar porque, bueno, si se tienen varios agentes serían muchos. Muchos por cada agente, entonces probemos con la opción A, la recomendada.Y bueno, como tenemos cosas atrasadas, cuando termines eso me gustaría que generaras la actualización para pasar a una nueva versión y probar absolutamente todas las cosas que tenemos."
- **L3 (2026-12-09 — Completed, Verified & Published `v0.1.119`)**:
  - Backend (`T1`): Connected recent conversations digest + reactive background watch guidance in `src-tauri/src/agent_mind/memory.rs`; `on_all` waiting sibling barrier, fast-settle race, `WakeupNotice` `task_ids` / `revert_notified_status_at` delivery safety, and `flush_pending_owner_wakeups_at` unblocking in `src-tauri/src/background_tasks/mod.rs`; approval/turn-start `on_thread_state_changed` hooks + restored hard protection for `"Core Runtime & Security"` and `"Swarm"` in `src-tauri/src/chat/runtime/pipeline.rs` and `turn.rs`.
  - Frontend & Shell (`T2`, `T3`): Option A unified `44px` header + `AgentChatSwitcher.tsx` separating manual chats from routine runs; Inbox closed by default (`AgentProactiveBriefing` hidden when Inbox open); Group Rooms decoupled from Edit; 4-tab Edit (`General`/`Memory`/`Skills`/`Automation`); top-level `Create with AI`; clickable `.sidebar-agent-row__needs-you` on hover; simplified `SidebarAgentsBand` header; `App.tsx` view-switch reset; `teammate` routing + live running preview in `BackgroundTasksPill`/`useAppGlobalEvents`; eager `sessionThreadActivity` import in `RightDock.tsx`; updated unit tests + `scripts/e2e/specs/agents-routines.e2e.mjs` + `--test-threads=1` alignment in `scripts/quality/verify-gate.mjs` and `scripts/quality/quality.test.mjs`.
  - Verification (`T4`): Tier 3 gate `npm run verify:gate -- --tier large --rebuild-rust --spec agents-routines --spec ui-layout` returned `VERDICT: PASS` (9/9 stages: `ipc`, `design`, `sanitizer`, `quality-tests` 31/31, `tsc`, `vitest`, `cargo:kite-code`, `rust-debug-build`, `e2e` 2/2 `AGENTS-ROUTINES-01` & `UI-LAYOUT-01` with `consoleErrors=0, pageErrors=0`) in `test-results/quality-gate/2026-12-09T16-29-46-377Z/report.json`; Independent Visual QA Verifier returned `VERDICT: APPROVE` across all 38/38 screenshots (`TitleBar.tsx` untouched; minor pre-existing Sileo 12s toast corner overlap noted in `01a2-agent-approval-detail-1366x840.png`).
  - Release (`T5`): `node scripts/release.mjs patch --skip-tests` exited `0`, updated manifests & changelogs, and published signed local updater `v0.1.119` at `http://127.0.0.1:9101/studio/latest.json` (`feed/studio/Kite-Code_0.1.119_x64-setup.exe`, `45.68 MB`); post-release `npx tsc --noEmit` exit `0`, `node .kite/sanitizer/audit-references.mjs --check` clean (206 files), `git diff --name-only -- src/components/TitleBar.tsx` empty. `Risk: item 3, 4, 5`.
- **L4 (2026-12-09 — Follow-Up Feedback & Approval)**:
  > "Okey, recuerda que también, bueno, tenemos que ir aterrizando cosas, o no sé si ya lo hicimos. Por ejemplo, que los agentes puedan ir actualizando o borrando propuestas. Para que, bueno, no se vea, o mantengamos una integridad realmente."
  > "Cuando, bueno, se está comenzando a ejecutar uno y se queda en ejecución, por ejemplo yo la apreto para inspeccionar. Em y luego me paso a otra, básicamente se pierde la que seleccioné. Y simplemente se va como a la primera que aparece en la lista... podríamos agregar un punto distinto a los que estén en ejecución. O agregar el componente que ya utilizamos, que es como de estado... y que también, si es que yo lo aprieto y cambio a otro thread, y luego vuelvo, que pueda mantener eso."
  > "lo que quiere corregir básicamente de esto era, la muestra, porque aquí se ve que en el botón, no se tiene una correcta como eh, dimensiones, entonces tenemos que llegar a corregir eso. Y bueno, también las cosas que tú encontraste también hay que llegar a corregirlas, así que quiero que, quiero que procedas."
- **L5 (2026-12-09 — Verbatim S8 Request & Approval to Include in `v0.1.120`)**:
  > "Otra cosa que también podríamos sumar a esto sería la... correcta bueno, mejorar básicamente la muestra de esta bandeja en su totalidad, la bandeja de la zona derecha. Creo que podríamos agregar cierto diseño a, por ejemplo, los estados, por ejemplo, si la postura es bajo demanda, proactivo o autónomo, mostrar un poco más de diseño, mejorar básicamente eso. Porque creo que se ve muy no lo sé, rígido. ¿Es algo que podríamos llegar a mejorar?"
  > Approved Option 1 (`2026-12-09`): include both the concurrent working-tree `RightDock`/`SwarmOverviewTab`/mode-transition updates and the full 3-tab `Bandeja` redesign (`S8`) in `v0.1.120`, fix the E2E switcher seed, run Tier 3 `verify:gate` + Visual QA Verifier, and publish `v0.1.120` locally.
