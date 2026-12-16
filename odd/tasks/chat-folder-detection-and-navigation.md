# Chat Folder Detection, Selection & Files Tree Navigation

Objective: Upgrade Kite Code so folders referenced anywhere in chat (markdown links, inline code, plain text, bold/headings, user messages, attachment chips, and work logs) are detected accurately and open directly in `Files` on single click (respecting text selection), revealing, expanding, scrolling to, and clearly highlighting the folder and its contents inside the project file tree; and allow users to select/mention workspace folders from chat (`@` autocomplete and drag-and-drop from the Files tree).
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 files::tests`, `npx vitest run src/components/views/chat/MarkdownMessage.test.tsx src/components/views/chat/ChatItemRow.test.tsx src/components/views/chat/mentionChip.test.ts src/components/views/chat/ChatComposer.test.tsx src/components/views/files/FilesTreePanel.test.tsx src/components/views/files/FilesView.folderNav.test.tsx`, `npm run verify:gate -- --tier large --rebuild-rust`.
Agent Impact: none — changes affect only chat UI/composer rendering, Files tree navigation, and workspace entry listing IPC; no changes to agent MCP tools, `agent_mind/` prompt compilation, autonomy/tool policies, routines, ESTOP/safety contracts, or core agent skills.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Direct Single-Click Folder & File Detection Across Chat**:
  - Verbatim:
    > "Okay, otra cosa que me gustaría llegar a mejorar y corregir de la aplicación es el tema de seleccionar carpetas y poder acceder a ellas desde el chat. O detectar carpetas y poder acceder a ellas. ¿A qué me refiero con esto? Muchas veces se hace referencia a carpetas como tal. No a archivos, sino que a carpetas, y bueno, se me hace imposible poder abrirlas directamente. Eh, eso es algo que tenemos que upgradear a nuestra ya existente. Posibilidad de seleccionar o visualizar archivos en la parte de files."
    > "opcion 1, continua a implementar"
  - Behavior:
    - Fix workspace context propagation: `ChatItemRow` passes the thread's `workspaceId` prop (falling back to `(item as any).workspaceId`) to `<MarkdownMessage>`, `<ChatWorkGroup>`, and `<ChatWorkEntry>` so relative project folder/file links resolve inside the active project instead of `null`.
    - In `MarkdownMessage`, plain-text paths (`.md-path`) and inline-code paths (`.md-inline-code--path`) open directly in `Files` on single left click (as well as `Ctrl/Cmd + click`), skipping navigation when the user has an active non-empty text selection (`window.getSelection()`).
    - Detect paths recursively inside nested inline markdown (`strong`, `em`, `del`, `h1`–`h4`, `blockquote`), recognize workspace top-level bare folder names in inline code (e.g. `` `src-tauri` ``, `` `scripts` ``, `` `odd` ``) when verified against the workspace folder index, and show a subtle folder icon + `data-path-kind="folder"` cue on detected folder references without altering `.textContent`.
    - Make folder/file paths and expanded folder/file mentions inside user messages clickable, render folder attachment chips in `ChatItemRow` and `ComposerAttachments` with `<FolderIcon>` when `isDirectory` is true, and allow clicking attachment chips to open them in `Files`.
    - In `ChatWorkEntry`, allow opening directory tool targets in `Files` cleanly with the thread's `workspaceId`.
  - Checks: Vitest suites in `MarkdownMessage.test.tsx`, `ChatItemRow.test.tsx`.

- **S2 — Workspace Folder Listing & Resolution in Rust Backend**:
  - Verbatim:
    > "No es que vaya a abrir siempre carpetas que están en otros proyectos, diferentes. Sino que, van a estar asociadas a lo mismo. Al mismo proyecto. Por ende, deberían poder abrirlas sin ningún problema."
  - Behavior:
    - Add `list_workspace_entries` Tauri command in `src-tauri/src/files.rs` (registered in `src-tauri/src/main.rs`) with typed frontend wrapper `listWorkspaceEntries` in `src/lib/ipc/files.ts` and shared short-TTL cache (`src/lib/workspaceEntriesCache.ts`). Returns safe workspace-contained relative `folders` and `files` lists (skipping `.git`, `node_modules`, `target`, `dist`, `build`, `coverage`, and symlinks outside root).
    - Harden `resolve_link` / `locate_candidate_with_root` / `find_entry_in_tree` in `src-tauri/src/files.rs`: prefer directories over files when the candidate ends with `/` or `\`, resolve dot-folders (e.g. `.agents/skills`), workspace root (`.`), and nested folder suffixes accurately, and never leak paths outside the workspace boundary.
  - Checks: Rust unit tests in `src-tauri/src/files.rs` (`files::tests`), `npm run verify:ipc`.

- **S3 — Selecting Folders from Chat (`@` Mentions & Files Tree Drag-and-Drop)**:
  - Verbatim:
    > "el tema de seleccionar carpetas y poder acceder a ellas desde el chat."
  - Behavior:
    - Extend `mentionChip.ts` (`MentionKind` includes `'folder'`, `MentionSources` accepts `folders?: readonly string[]`), `MentionDraftChip.tsx`, and `ChatComposer.tsx` so typing `@` filters and displays workspace folders (with folder icon and trailing `/`) alongside files, threads, models, and agents.
    - Wire `useWorkspaceEntries(activeWsId)` in `SingleThreadPane.tsx` so `<ChatComposer>` receives the active project's real `files` and `folders`.
    - Enable dragging folders (as well as files) from `FilesTreePanel` (`draggable={true}`) into `ChatComposer` with `relativePath` and `kind` in `application/x-kite-files-entry`, inserting a proper folder/file mention chip (fixing the prior bug where dragging a file dropped an opaque entry UUID).
  - Checks: Vitest suites in `mentionChip.test.ts`, `ChatComposer.test.tsx`, `FilesTreePanel.test.tsx`.

- **S4 — Clear Folder Reveal, Expansion & Focus Highlight in `Files` Tree**:
  - Verbatim:
    > "Cuando aprieto una carpeta, quiero que en files me dirija a esa carpeta y me, bueno. En la, hay una parte donde aparecen como todos los archivos y rutas, quiero que se vea ahí claramente."
    > "Creo que lo que describo se parece más a la opción dos, ¿no?"
  - Behavior:
    - Fix stale pending preview replay in `FilesView.tsx`: call `consumePendingFilePreview()` when `OPEN_RIGHT_DOCK_FILE_EVENT` is handled on a mounted `FilesView` so subsequent `openCandidate` re-renders never re-open a stale path.
    - When opening a folder in `FilesView`, ensure `mode === 'files'` and `showTree === true`, expand every ancestor and the target folder itself so its files are immediately visible in the tree, scroll the focused folder row to `block: 'center'`, and style `.files-tree-row--folder-focused` with an unmistakable left accent bar and crisp highlight (clearing stale folder focus when a user opens a file later).
    - Invalidate the workspace entries cache after create/rename/delete mutations in `FilesView`.
  - Checks: Vitest suite in `FilesView.folderNav.test.tsx`, `npm run verify:design`, Desktop CDP E2E + visual inspection.

## Tasks

- [x] **T1** (`S2`, Risk: `item 2 (workspace containment on directory walk & symlink guards), item 3 (new IPC command list_workspace_entries & shared resolve_link)`, route: `inline`): Added `list_workspace_entries` IPC command + registered in `src-tauri/src/main.rs`, hardened directory resolution in `src-tauri/src/files.rs` (trailing-slash directory preference, root-name matching, dot-folders, relative suffix resolution), added Rust unit tests (`files::tests` 16/16 passed), and added typed wrapper + cache (`src/lib/ipc/files.ts`, `src/lib/workspaceEntriesCache.ts`). Verified: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 files::tests` -> 16 passed, 0 failed; `npm run verify:ipc` -> PASS (0 new broken contracts).
- [x] **T2** (`S1`, Risk: `item 3 (shared MarkdownMessage path parser & ChatItemRow workspaceId wiring)`, route: `inline`): Upgraded `MarkdownMessage.tsx` (single-click with active text-selection guard, recursive nested inline/heading/blockquote path detection, verified workspace bare top-level folder detection in inline code, subtle folder icon cue without mutating `.textContent`), fixed `workspaceId` propagation in `ChatItemRow.tsx` / `SingleThreadPane.tsx` / `ChatWorkLog.tsx`, made user message folder/file mentions + paths and folder/file attachment chips clickable with `<FolderIcon>` (`ChatItemRow.tsx`, `ComposerAttachments.tsx`, CSS tokens). Verified: `MarkdownMessage.test.tsx` (7/7), `ChatItemRow.test.tsx` (all passed), `SingleThreadPane.test.tsx` (35/35).
- [x] **T3** (`S3`, Risk: `item 3 (shared mentionChip codec & drop MIME payload)`, route: `inline`): Added `'folder'` mention kind and `folders` source to `mentionChip.ts`, rendered folder/file icons in `MentionDraftChip.tsx` and `ChatComposer.tsx` `@` menu, wired `useWorkspaceEntries` in `SingleThreadPane.tsx`, enabled folder & file dragging with `relativePath` + `kind` in `FilesTreePanel.tsx`. Verified: `mentionChip.test.ts` (9/9), `ChatComposer.test.tsx` (all passed), `FilesTreePanel.test.tsx` (9/9).
- [x] **T4** (`S4`, Risk: `item 4 (pending preview event vs mount race in FilesView)`, route: `inline`): Fixed `consumePendingFilePreview()` stale replay bug in `FilesView.tsx`, center-scrolled and enhanced left-accent focus highlight for revealed folders in `FilesTreePanel.tsx` + `files.css`, cleared stale folder focus on subsequent file open, invalidated workspace entries cache on Files CRUD mutations. Verified: `FilesView.folderNav.test.tsx` (7/7), `RightDock.test.tsx` (32/32), `filePreviewNav.test.ts` (2/2).
- [ ] **T5** (`S1`–`S4`, Risk: `item 2, 3, 4`, route: `inline + delegated verifier`): Completed inline `simplify-code` pass (`createPathHeading` helper in `MarkdownMessage.tsx`, folder-only single-click guard in `ChatWorkLog.tsx`), verified `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 files::tests` (16/16), Vitest (9 files / 201 tests passed), `npx tsc --noEmit` (0 errors), `npm run build` (PASS), `npm run verify:ipc` (PASS, 0 new broken contracts), `verify-design.mjs` on all 18 touched files (0 errors), and `audit-references.mjs --check` (CLEAN). Extended `scripts/e2e/specs/code-diffs.e2e.mjs` with live `list_workspace_entries` IPC and folder `draggable="true"` assertions. **Blocked on Desktop CDP E2E rebuild + Independent Visual Verifier**: unrelated dirty working-tree edit in `src-tauri/crates/kite-exec/Cargo.toml:17` (`Win32_System_Globalization` feature invalid in `windows-sys 0.61`; should be `Win32_Globalization`) currently prevents `cargo build --bin kite-code`. Once resolved, run `node scripts/e2e/run.mjs --spec code-diffs` after rebuilding `kite-code` and run the Independent Visual Verifier on `06c-files-folder-link-reveal-1366x840.png` and `07-files-compact-960x680.png`.

## Log

- **L1 (2026-12-15)**:
  > "Okay, otra cosa que me gustaría llegar a mejorar y corregir de la aplicación es el tema de seleccionar carpetas y poder acceder a ellas desde el chat. O detectar carpetas y poder acceder a ellas. ¿A qué me refiero con esto? Muchas veces se hace referencia a carpetas como tal. No a archivos, sino que a carpetas, y bueno, se me hace imposible poder abrirlas directamente. Eh, eso es algo que tenemos que upgradear a nuestra ya existente. Posibilidad de seleccionar o visualizar archivos en la parte de files."
- **L2 (2026-12-15)**:
  > "Cuando aprieto una carpeta, quiero que en files me dirija a esa carpeta y me, bueno. En la, hay una parte donde aparecen como todos los archivos y rutas, quiero que se vea ahí claramente. No es que vaya a abrir siempre carpetas que están en otros proyectos, diferentes. Sino que, van a estar asociadas a lo mismo. Al mismo proyecto. Por ende, deberían poder abrirlas sin ningún problema. Creo que lo que describo se parece más a la opción dos, ¿no?"
- **L3 (2026-12-15)**:
  > "opcion 1, continua a implementar"
- **L4 (2026-12-15 — Implementation & Verification Log)**:
  - Completed `T1`–`T4` (Rust `list_workspace_entries` + hardened `resolve_link`, direct single-click chat folder/file detection with selection guard, `workspaceId` propagation fix in `ChatItemRow`/`ChatWorkLog`/`SingleThreadPane`, user bubble path/mention links & clickable folder attachment chips, `@` folder mentions + Files tree folder/file drag-and-drop with `relativePath` + `kind`, and `FilesView` `consumePendingFilePreview()` fix + center-scrolled left-accent folder highlight).
  - Verified: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 files::tests` (16/16), Vitest across 9 files (201/201 passed), `npx tsc --noEmit` (0 errors), `npm run build` (PASS), `npm run verify:ipc` (PASS), `verify-design.mjs` (0 errors on all 18 files), `node .kite/sanitizer/audit-references.mjs --check` (CLEAN).
  - Pending in `T5`: Desktop CDP E2E (`CODE-DIFFS-01`) + Independent Visual Verifier blocked externally by unrelated dirty edit in `src-tauri/crates/kite-exec/Cargo.toml:17` (`Win32_System_Globalization` feature conflict in `windows-sys 0.61`).
