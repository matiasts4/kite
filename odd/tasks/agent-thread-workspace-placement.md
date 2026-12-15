# Agent Thread Workspace Placement & Explicit Project Registration

Objective: Ensure agent-launched threads resolve to the correct registered Kite workspace (including subdirectories), give agents tools to list registered workspaces and switch a thread's workspace/directory without auto-registering new projects, and clearly surface unregistered working directories in the UI with a 1-click user-confirmed "Add as project" action that adopts matching unassigned threads.
Branch: feat/linux-port-and-remote-nodes. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch_wire::tests:: dispatch::cli:: dispatch::mcp:: workspaces:: chat::threads::`, `npx vitest run`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `npm run verify:design`.
Agent Impact: Extends existing `kite_thread` MCP tool in `src-tauri/src/dispatch/mcp.rs` with two backward-compatible actions (`workspaces` read-only list and `set_workspace` thread workspace switcher) under the existing `"thread"` tool family and updates CLI help in `src-tauri/src/dispatch/cli/docs.rs`. No new MCP tool names, no agent template/skill/policy schema changes, and no `AGENT_CONTRACT_VERSION` bump required; verify with `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Accurate Workspace Resolution on Thread Launch (No Silent Auto-Registration)**:
  - Verbatim:
    > "Podríamos llegar a verificar y corregir esos comportamientos para que eh, se creen donde correspondan y bueno, la gente pueda cambiar. Depende de donde se quiera, o qué se quiera modificar."
    > "A ver, sí, yo creería que no se agregaran proyectos sin mi confirmación."
  - Behavior:
    - `resolve_launch_workspace` in `src-tauri/src/dispatch_wire/server.rs` resolves an explicit `workspace_id` / directory argument in priority order:
      1. Exact registered workspace `id` or case-insensitive `display_name`.
      2. Exact normalized/canonicalized path of a registered workspace.
      3. Deepest enclosing registered workspace when the target path is a strict subdirectory of a registered workspace (assigns `workspaceId = Some(ws_id)` AND preserves `workingDirectory` as the requested subdirectory when not using a worktree).
      4. Valid existing directory on disk that is not registered as a workspace (and is not a plugin config directory): **never** auto-registers it into Kite's workspaces; returns `(None, Some(dir))` so the thread runs in that directory with `workspaceId: null` and `workingDirectory: <dir>`.
    - `kite.thread-launch/v1` response includes `"workingDirectory"`, `"workspaceRegistered"` (`bool`), and when unregistered (`workspaceId == null && workingDirectory != null`), a concise `"workspaceHint"` noting the directory is not a registered Kite project yet and requires explicit user confirmation to add as a project.
  - Checks: Rust unit tests in `dispatch_wire::tests::` covering exact workspace match, subdirectory match inside registered workspace, deepest nested workspace precedence, unregistered valid directory (verifying workspace count does NOT increase), and unchanged default inheritance when `workspace_id` is omitted.

- **S2 — Agent Workspace Discovery & Thread Workspace Switching (`kite_thread` `workspaces` & `set_workspace`)**:
  - Verbatim:
    > "para que eh, se creen donde correspondan y bueno, la gente pueda cambiar. Depende de donde se quiera, o qué se quiera modificar."
  - Behavior:
    - Add `AgentCommand::ThreadWorkspaces` (`kite agent thread workspaces` / `kite_thread(action="workspaces")`) returning registered local Kite workspaces (`id`, `displayName`, `folderPath`, `pinned`, `available`, `isCurrent`) plus `currentWorkspaceId` and `currentWorkingDirectory` (read-only, zero mutation).
    - Add `AgentCommand::ThreadSetWorkspace { thread_id, workspace_id }` (`kite agent thread set-workspace [--thread-id <id>] --workspace-id <id|name|path|none>` / `kite_thread(action="set_workspace", thread_id?, workspace_id)`):
      - Defaults `thread_id` to caller `KITE_ADDRESS` thread when omitted.
      - Never auto-registers a new project into Kite's sidebar.
      - Resolves `"none"`/`"clear"` to clear `workspaceId` & `workingDirectory`; resolves registered workspaces (including subdirectories) via `resolve_launch_workspace` and updates `workspaceId` (plus strict-subdir `workingDirectory`) while invalidating the provider session cleanly; resolves valid unregistered directories to `workspaceId: null` + `workingDirectory: <dir>` + session invalidation; returns an error listing registered workspaces when given an unknown workspace ID/name that is not an existing directory.
      - Emits `chat:thread-updated` (`threadId`, `workspaceId`, `workingDirectory`) so the desktop UI refreshes live.
    - Keep all existing `kite_thread` actions (`list`, `search`, `read`, `launch`, `transfer`, `pull_back`, `watch`, `unwatch`) and CLI flags backward-compatible.
  - Checks: Rust unit tests in `dispatch::cli`, `dispatch::mcp`, and `dispatch_wire::tests` verifying CLI parsing, MCP schema + argv forwarding, workspace listing, switching to registered workspace, switching to subdirectory, switching to unregistered directory without auto-registration, clearing workspace, and rejecting unknown nonexistent values.

- **S3 — Explicit User-Confirmed Project Registration (`add_workspace_by_path`) & Unassigned Thread Adoption**:
  - Verbatim:
    > "A ver, sí, yo creería que no se agregaran proyectos sin mi confirmación."
    > "a que se abran donde correspondan, en las carpetas que correspondan."
  - Behavior:
    - Add `register_workspace_folder` helper in `src-tauri/src/workspaces.rs` shared by `add_workspace` (OS folder picker) and new Tauri IPC `add_workspace_by_path` (invoked only from explicit user click in the UI — never called automatically or by agents).
    - Validate that the path is an existing directory and not a plugin config directory, register via `remember_workspace`, and adopt existing non-archived unassigned threads (`workspaceId == null`) whose `workingDirectory` equals or lies inside that newly registered folder (plus their unassigned child subagent threads). Clear `workingDirectory` on exact-root adoption (preserving worktrees and strict subdirectories), re-index, persist, and emit `chat:thread-updated`.
    - Include `"workingDirectory"` in `crate::chat::threads::summary_of` (`src-tauri/src/chat/threads.rs`) and add `workingDirectory?: string | null` / `worktreePath?: string | null` on frontend `ChatThread` and `ChatThreadSummary`.
    - Register `add_workspace_by_path` in `src-tauri/src/main.rs` (`generate_handler![]`) and add typed `addWorkspaceByPath(path)` in `src/lib/ipc/core.ts`.
  - Checks: Rust unit tests in `workspaces::` and `chat::threads::` verifying `add_workspace_by_path` validation, plugin-dir rejection, unassigned thread + child adoption, and `summary_of` exposing `workingDirectory`; `npm run verify:ipc` PASS.

- **S4 — Clear Unregistered Folder Display & 1-Click "Add as Project" UI**:
  - Verbatim:
    > "Pero este triad que creó, lo creó como localmente, o lo creó... ¡Ah, no! Lo creó en aparte. No lo creó en la misma carpeta."
    > "A ver, sí, yo creería que no se agregaran proyectos sin mi confirmación."
  - Behavior:
    - Add pure helper `src/lib/workspacePathLabel.ts` (`folderBasenameFromPath`) handling Windows and POSIX separators and trailing slashes.
    - **Thread Header & Composer (`SingleThreadPane.tsx`, `SingleThreadHeader.tsx`, `ComposerContextStrip.tsx`, `ChatComposer.tsx`)**:
      - When `workspaceId` is null and `thread.workingDirectory` (or `thread.worktreePath`) is set, show the real folder basename (e.g. `kite-mobile`) instead of `"No folder"` / `"Local"`, with a tooltip showing the full path and unregistered-project status.
      - Inside the project/workspace picker menu in both header and composer, surface an explicit user action **"+ Add `<folder>` as project"** (EN) / **"+ Agregar `<folder>` como proyecto"** (ES) that calls `addWorkspaceByPath(dir)` and refreshes workspaces and threads (`kite:workspaces-changed` + `kite:threads-changed`).
    - **Sidebar (`ThreadRoster.tsx`)**:
      - For unassigned threads (`workspaceId == null`) with `workingDirectory` set, render the folder basename in the thread metadata tag (`chat-thread-row__workspace-tag`) with the full path in the title/tooltip, and add an explicit **"Add `<folder>` as project"** item in the thread context menu.
    - **Global Event Sync (`useAppGlobalEvents.ts`)**:
      - Handle `chat:thread-updated` (refresh threads) and `kite:workspaces-changed` (refresh bootstrap workspaces + threads).
    - Full EN/ES i18n parity in `chatComposerTools.ts` and `sidebarNavigation.ts`.
  - Checks: Vitest unit & component tests for `workspacePathLabel`, `SingleThreadPane` (unregistered `workingDirectory` label + explicit Add as Project button click invoking `add_workspace_by_path`), and `ThreadRoster` (unassigned folder tag + context menu Add as Project action).

- **S5 — Verification & Quality Gates**:
  - Behavior: All targeted Rust tests, `cargo check --bins`, Vitest suites, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check` pass cleanly without disturbing dirty sibling-thread edits.
  - Checks: Exact command outputs recorded in `## Log`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared resolve_launch_workspace helper)`, route: `inline`): Upgrade `resolve_launch_workspace` in `src-tauri/src/dispatch_wire/server.rs` for subdirectory matching, preserve strict-subdir `workingDirectory`, return `workingDirectory`/`workspaceRegistered`/`workspaceHint` on `ThreadLaunch`, and add RED->GREEN Rust tests.
- [x] **T2** (`S2`, Risk: `item 3 (shared kite_thread CLI/MCP schema & dispatch)`, route: `inline`): Add `workspaces` and `set_workspace` actions to `AgentCommand`, CLI parser/docs, MCP `kite_thread`, and `dispatch_wire/server.rs` (never auto-registering projects), with RED->GREEN Rust tests.
- [x] **T3** (`S3`, Risk: `item 3 (new IPC add_workspace_by_path & thread summary contract)`, route: `inline`): Implement `register_workspace_folder`, `adopt_unassigned_threads_for_workspace`, `add_workspace_by_path` IPC + registration in `main.rs`, expose `workingDirectory` in `chat::threads::summary_of`, and add `addWorkspaceByPath` in `src/lib/ipc/core.ts` with Rust tests.
- [x] **T4** (`S4`, Risk: `none`, route: `inline`): Add `workspacePathLabel.ts`, update `SingleThreadPane.tsx`, `SingleThreadHeader.tsx`, `ComposerContextStrip.tsx`, `ChatComposer.tsx`, `ThreadRoster.tsx`, `useAppGlobalEvents.ts`, and EN/ES i18n to display real unregistered folder names and explicit 1-click "Add as project" confirmation, with Vitest tests.
- [x] **T5** (`S5`, Risk: `item 3 (shared contracts verified via gates & regression tests)`, route: `inline`): Run batched Rust checks/tests, Vitest suites, `tsc --noEmit`, `verify:ipc`, `verify:agent-contracts`, `verify:design`, `audit-references.mjs --check`, and finalize ODD log + Engram mirror.

## Log

- **L1 (2026-12-14)**:
  > "Recientemente le pedía argos. Nuestro agente. Que, bueno, delegara cierta tarea. Lanzando un thread o algo similar. Bueno, pasa que se lo hizo. Pero este triad que creó, lo creó como localmente, o lo creó... ¡Ah, no! Lo creó en aparte. No lo creó en la misma carpeta. Cosa bueno que creo es algo un poco erróneo, claramente. Podríamos llegar a verificar y corregir esos comportamientos para que eh, se creen donde correspondan y bueno, la gente pueda cambiar. Depende de donde se quiera, o qué se quiera modificar. Eh Y bueno, ¿a qué me refiero prácticamente? Eh, bueno, a que se abran donde correspondan, en las carpetas que correspondan. Aunque me gustaría saber si es que lo hizo porque Kitemobile lo tenemos en un directorio aparte, no lo tenemos creado como proyecto. Me interesa saber eso principalmente."
- **L2 (2026-12-14)**: Confirmed forensics on thread `7faaa153-a99f-4f90-85b2-cbb3cf8ff3c2` ("Fix Mobile Bugs Inkite-Mobile"): Argos launched it with `C:\Users\PC\Desktop\Proyectos\kite-mobile`, which executed in `kite-mobile` via `workingDirectory`, but `resolve_launch_workspace` returned `workspaceId: None` because `kite-mobile` is not a registered Kite workspace. Consequently `ThreadRoster` placed it in Other threads and `SingleThreadPane` displayed `"Local"`. User confirmed product rule:
  > "A ver, sí, yo creería que no se agregaran proyectos sin mi confirmación."
- **L3 (2026-12-14 — T1–T5 Implemented & Verified)**:
  - **Backend (`T1–T3`)**:
    - `src-tauri/src/dispatch_wire/server.rs`: upgraded `resolve_launch_workspace` (`resolve_launch_workspace_detail`) with exact + deepest strict-subdirectory matching (path-boundary safe so `kite-mobile` never false-matches `kite`), explicit unmatched error reporting listing registered projects, `workingDirectory` + `workspaceRegistered` + `workspaceHint` in `kite.thread-launch/v1`, plus `ThreadWorkspaces` (`kite.thread-workspaces/v1`) and `ThreadSetWorkspace` (`kite.thread-workspace-updated/v1` with session reset + `chat:thread-updated` event, never auto-registering projects).
    - `src-tauri/src/dispatch/cli/{types.rs,parse_cmd.rs,docs.rs}` & `src-tauri/src/dispatch/mcp.rs`: added `workspaces` and `set_workspace` (`set-workspace`) to `kite_thread` and `kite agent thread`.
    - `src-tauri/src/workspaces.rs`, `src-tauri/src/main.rs`, `src-tauri/src/chat/threads.rs`: added `register_workspace_folder`, `adopt_unassigned_threads_for_workspace` (adopts unassigned matching root/subdir threads and their unassigned child subagents without touching already-assigned or sibling-prefix threads), explicit user-only Tauri IPC `add_workspace_by_path`, and exposed `workingDirectory`/`worktreePath` in `summary_of`.
  - **Frontend (`T4`)**:
    - Added `src/lib/workspacePathLabel.ts` + `src/lib/workspacePathLabel.test.ts` and `addWorkspaceByPath` in `src/lib/ipc/core.ts`.
    - Updated `SingleThreadPane.tsx`, `SingleThreadHeader.tsx`, `ChatComposer.tsx`, `ComposerContextStrip.tsx`, `ThreadRoster.tsx`, `useAppGlobalEvents.ts`, `useChatSession.ts`, `src/types/index.ts`, `src/components/sidebar/types.ts`, and EN/ES i18n (`chatViewCore.ts`, `chatComposerTools.ts`, `sidebarNavigation.ts`) to display real unregistered folder names instead of `"Local"`/`"No folder"` and expose explicit 1-click `"Add \"<folder>\" as project"` actions.
  - **Observed Verification (`T5`)**:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 parses_thread_workspaces kite_thread_workspaces thread_launch_and_set_workspace thread_launch_parses_and_creates_top_level_thread add_workspace_by_path summary_of_exposes_working_directory`: PASS (`6 passed; 0 failed`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 thread_launch resolve_request_workspace_path kite_thread_ workspaces::tests::`: PASS (`17 passed; 0 failed`).
    - `cargo check --manifest-path src-tauri/Cargo.toml --bin kite`: PASS (`Finished in 12.12s`, 0 errors).
    - `npx vitest run src/lib/workspacePathLabel.test.ts src/components/views/chat/SingleThreadPane.test.tsx src/components/sidebar/ThreadRoster.test.tsx src/components/app/useAppGlobalEvents.test.ts`: PASS (`4 files, 96 passed; 0 failed`).
    - `npx tsc --noEmit`: PASS (`ok`).
    - `npm run build:vite`: PASS (`45.3s`).
    - `npm run verify:ipc`: PASS (`Zero new broken IPC contracts detected`).
    - `npm run verify:agent-contracts`: PASS (`Rust: 26 templates, 17 skills, 5 starters | TS: 26 templates, 17 skills`).
    - `npm run verify:design`: PASS (0 errors; 0 warnings in owned files).
    - `node .kite/sanitizer/audit-references.mjs --check`: PASS.
    - Desktop CDP E2E (`verify:desktop:e2e`): skipped for now (live Desktop instance currently running prior binary; ready whenever builder rebuilds/restarts Desktop).
  - **Risk**: `item 3 (shared kite_thread CLI/MCP contract, resolve_launch_workspace, and workspace registration helper — verified by 17 sibling Rust regression tests, 96 Vitest tests, cargo check --bin kite, verify:ipc, and verify:agent-contracts)`.
