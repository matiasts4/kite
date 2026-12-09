# Agent UX — Mutable Suggestions & Work Item Answer Chips

Objective: Allow autonomous agents to update, resolve, or delete their own proactive suggestions via `kite_agent_suggest` and typed IPC without polluting user `dismissed_titles`, while refreshing the UI live via `kite:agent-suggestions-changed`; and replace raw `[Work Item Answered]` user transcript bubbles with a compact, localized (ES/EN) synthetic event chip backed by structured `workItemAnswer` metadata while keeping the full LLM resume context intact.
Branch: `kite/subagent-6d159a60`.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_suggestions::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_items::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::mcp::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat::runtime::`, `npx vitest run src/components/views/agents/AgentSuggestionsPanel.test.tsx src/components/views/agents/AgentProactiveBriefing.test.tsx src/components/views/chat/ChatItemRow.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:gate -- --tier large --rebuild-rust --spec topbar-popovers --spec agents-routines`.
Does not change protected zones (`TitleBar.tsx` mode switcher), `browser_cdp.rs`, `browser.rs`, `BrowserView.tsx`, `views/browser/*`, `RightDock.tsx`, `src-tauri/src/remote/*`, or `defaultMode: fullAccess`.

## Specs

- **S1 — Mutable, Resolvable & Deletable Agent Suggestions**:
  - Verbatim:
    > "Agregar `updated_at_unix_ms` en `AgentSuggestion` e implementar `update`, `resolve` y `delete` en `agent_suggestions.rs` + schema/handler `kite_agent_suggest` (`mcp.rs`) + docs (`docs.rs`) **sin** agregar el título a `dismissed_titles` (manteniendo `dismiss` intacto para rechazos del usuario). Emitir `kite:agent-suggestions-changed` para refrescar la UI en vivo."
  - Behavior:
    - `AgentSuggestion` persists optional `updated_at_unix_ms: Option<i64>` (`#[serde(default)]`, serialized camelCase `updatedAtUnixMs`), preserving backward compatibility with existing `suggestions.json` records.
    - `agent_suggestions.rs` implements `update_agent_suggestion_at`, `resolve_agent_suggestion_at`, and `delete_agent_suggestion_at` (plus Tauri commands `update_agent_suggestion`, `resolve_agent_suggestion`, `delete_agent_suggestion` registered in `src-tauri/src/main.rs`):
      - `update`: edits any supplied fields (`title`, `why`, `ask`, `link`), sets `updated_at_unix_ms = Some(now)`, preserves `created_at_unix_ms`, never appends to `dismissed_titles`, emits `kite:agent-suggestions-changed`.
      - `resolve`: sets `status = "resolved"`, `decided_at_unix_ms = Some(now)`, `updated_at_unix_ms = Some(now)`, never appends to `dismissed_titles`, emits `kite:agent-suggestions-changed`.
      - `delete`: removes the suggestion from `store.suggestions` cleanly without appending to `dismissed_titles`, emits `kite:agent-suggestions-changed`.
      - `dismiss`: remains strictly intact for user rejections and continues suppressing the dismissed title in `dismissed_titles`.
    - `kite_agent_suggest` MCP tool schema & handler (`src-tauri/src/dispatch/mcp.rs`) and docs (`src-tauri/src/dispatch/cli/docs.rs`) expose `action = list | create | update | resolve | delete | dismiss`.
    - `src/lib/ipc/agentSuggestions.ts` adds `'resolved'` status, `updatedAtUnixMs`, and typed `updateAgentSuggestion`, `resolveAgentSuggestion`, `deleteAgentSuggestion` helpers.
    - `AgentSuggestionsPanel.tsx` and `AgentProactiveBriefing.tsx` reflect live updates/resolutions/deletions on `kite:agent-suggestions-changed`, sort by latest activity (`updatedAtUnixMs ?? createdAtUnixMs`), and display localized updated timestamps cleanly.
  - Checks: Rust tests in `agent_suggestions::` and `dispatch::mcp::`; Vitest tests in `AgentSuggestionsPanel.test.tsx`, `AgentProactiveBriefing.test.tsx`, `i18n.test.ts`; `npm run verify:ipc`.

- **S2 — Clean Localized Synthetic Event Chip for `[Work Item Answered]`**:
  - Verbatim:
    > "Cambiar `answer_agent_work_item_at` para reanudar con `start_turn_with_display_prompt` + metadata estructurada (`workItemAnswer: { itemId, title, decisionLabel }`) de modo que el LLM siga recibiendo el contexto completo de `build_answer_resume_prompt(&item)` por detrás, pero `ChatItemRow.tsx` renderice un chip/evento compacto y localizado (ES/EN) sin mostrar el texto crudo `[Work Item Answered] ...` como burbuja del usuario y sin controles de editar/rewind en ese evento sintético."
  - Behavior:
    - `src-tauri/src/chat/runtime/turn.rs` supports attaching structured metadata (`workItemAnswer: { itemId, title, decisionLabel }`) onto the persisted `user` chat item via `start_turn_with_display_prompt_and_meta` while forwarding the full provider prompt to the LLM and deduplicating it cleanly in `build_conversation_context`.
    - `src-tauri/src/agent_items.rs` resolves the human-readable `decisionLabel` (matching `selected_option_id` against `options[].label`, falling back to `answer` then `selected_option_id`), builds concise display text and structured `workItemAnswer` metadata, and resumes the linked thread with `start_turn_with_display_prompt_and_meta` so the LLM still receives the full `build_answer_resume_prompt(&item)`.
    - `ChatItem` (`src/types/index.ts`) and session recovery (`src/lib/session/recovery.ts`) preserve `workItemAnswer?: { itemId: string; title: string; decisionLabel: string } | null`.
    - `ChatItemRow.tsx` renders both structured `item.workItemAnswer` items AND legacy `[Work Item Answered] ...` raw user items as a compact, localized (ES/EN via `chatViewCore.ts`) synthetic event chip (`data-testid="chat-work-item-answer-chip"`) without a user bubble and without Edit/Rewind controls.
    - `AgentChatShell.tsx` suppresses `onEditUserMessage` for synthetic work-item-answer items cleanly and renders them without breaking transcript grouping.
  - Checks: Rust tests in `agent_items::` and `chat::runtime::`; Vitest tests in `ChatItemRow.test.tsx` and `i18n.test.ts`; `agents-routines` CDP E2E at `1366x840` & `960x680`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 1 (additive updated_at_unix_ms in suggestions.json) & item 3 (IPC/MCP/turn contracts)`, route: `subagent`): Implement `updated_at_unix_ms`, `update`/`resolve`/`delete` in `agent_suggestions.rs`, register Tauri commands in `main.rs`, update `kite_agent_suggest` schema/handler (`mcp.rs`) & docs (`docs.rs`), add structured `workItemAnswer` support in `turn.rs`, update `answer_agent_work_item_at` in `agent_items.rs`, and write RED->GREEN Rust tests.
- [x] **T2** (`S1`, `S2`, Risk: `item 3 (shared ChatItem & agentSuggestions IPC types)`, route: `subagent`): Update `src/lib/ipc/agentSuggestions.ts`, `AgentSuggestionsPanel.tsx`, `AgentProactiveBriefing.tsx`, `src/types/index.ts`, `src/lib/session/recovery.ts`, `ChatItemRow.tsx`, `chatItemHelpers.ts`, `chat-core.css`, `AgentChatShell.tsx`, and ES/EN i18n messages (`agentControlPanel.ts`, `chatViewCore.ts`), with RED->GREEN Vitest tests.
- [x] **T3** (`S1`, `S2`, Risk: `none`): Run static checks (`tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`), Rust & Vitest suites, Tier 3 `verify:gate -- --tier large --rebuild-rust --spec topbar-popovers --spec agents-routines`, and Independent Visual Verifier (`1366x840` & `960x680`).

## Log

- **L1 (2026-12-08)**:
  > "ODD 2 — `odd/tasks/agent-ux-mutable-suggestions-and-workitem-chips.md` (crear antes de editar código): 1. Propuestas actualizables y eliminables por el propio agente ... 2. Chip limpio y localizado para `[Work Item Answered]` en el chat ..."
- **L2 (2026-12-08)**: Verified & closed `[x]`:
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (0 errors, including `bin/kite.rs` stubs).
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_suggestions::` (5 passed), `agent_items::` (11 passed), `start_turn_with_display_prompt_and_meta` (1 passed), `--bin kite mcp::` (31 passed).
  - `npx vitest run src/components/views/agents/AgentSuggestionsPanel.test.tsx src/components/views/agents/AgentProactiveBriefing.test.tsx src/components/views/chat/ChatItemRow.test.tsx src/lib/i18n/i18n.test.ts`: 4 files / 53 tests passed.
  - `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`: ALL PASS (0 reference leaks).
  - Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec topbar-popovers --spec agents-routines` (`test-results/quality-gate/2026-12-08T22-43-49-472Z/report.json`): **PASS** (2/2 CDP specs passed).
  - Independent Visual Verifier (fresh read-only `sentinel`, 29/29 PNGs at `1366x840` & `960x680` + both `process-logs.txt`): **APPROVE** (0 defects).
  - Final Risk: `Risk: item 1 (persisted suggestions.json additive updated_at_unix_ms field) & item 3 (shared IPC/MCP/ChatItem contracts)`.
