# Files Fast Link Resolution, Non-Blocking Preview & Header Polish

Objective: Eliminate multi-second stalls when opening external Markdown documents and linked images in Files by fixing absolute-path resolution and making Files IPC commands async off the main thread, eliminate tab-restore and markdown-scroll bottlenecks, align the left/right Files header geometry, guarantee filename visibility, and place prominent Back/Forward navigation arrows inside the file viewer header.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code files::`, `npx vitest run src/components/views/files`, `npm run verify:gate -- --tier large --spec code-diffs --rebuild-rust`.
Agent Impact: none — does not alter agent MCP tools, `agent_mind/` prompt compilation, policies, routines, ESTOP, or core agent skills.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Instant External & Workspace File Link Resolution + Async Off-Main-Thread Files I/O**:
  - Verbatim:
    > "Quiero que revises un problema que estoy teniendo actualmente, con respecto a la carga de, eh, algunos documentos. Por ejemplo, en esta conversación que adjunto el nombre. Video Game Market Research And Strategy, Si tuvo un sector de carga, le previo del archivo .md. ¿Cargó muy lento o tarda muchos segundos? También las imágenes que hay en ese archivo, quiero decir, hay links y cargaran, cargaban demasiado lento cada imagen cuando la apretaba."
  - Behavior:
    - `resolve_link` in `src-tauri/src/files.rs` resolves absolute OS paths directly via a single `canonicalize()` check and workspace root ownership comparison (`starts_with`) before any tree search: matching workspace files/dirs attach to their owning workspace, external files resolve immediately without walking any workspace tree, non-existent absolute paths fail fast without walking workspaces, and external directories outside registered workspaces remain rejected.
    - Non-absolute relative/bare lookups skip re-scanning `direct_workspace_id` in Attempt 2, use `entry.file_type()` instead of redundant `is_dir()`/`is_file()` stat calls, use bounded BFS (`FIND_ENTRY_MAX_VISITED`, `FIND_ENTRY_MAX_DEPTH`), and skip heavy/generated directories (`.git`, `.kite`, `.cargo`, `.codegraph`, `node_modules`, `target`, `dist`, `build`, `coverage`, `.next`, `.turbo`, `.nuxt`, `__pycache__`, `.venv`, `venv`, `out`, `.cache`, `test-results`, `.parcel-cache`) unless explicitly targeted by a path segment.
    - Disk-I/O Tauri commands in `src-tauri/src/files.rs` (`resolve_file_link`, `read_files_text`, `read_files_preview`, `read_files_media_info`, `list_files_directory`, `list_workspace_entries`, `ensure_files_resource`, `save_files_text`, `create_files_entry`, `rename_files_entry`, `delete_files_entry`) run asynchronously via `tauri::async_runtime::spawn_blocking` so filesystem operations never block the WebView2 UI thread.
    - Move `#[cfg(test)]` tests from `src-tauri/src/files.rs` into `src-tauri/src/files_tests.rs` to stay cleanly below `max-file-lines`.
  - Checks: Rust unit & latency regression tests in `src-tauri/src/files_tests.rs` (`cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code files::`) and `npm run verify:ipc`.

- **S2 — Non-Blocking Tab Restore, Fast Already-Open Switching & Smooth Markdown Preview**:
  - Verbatim:
    > "Si tuvo un sector de carga, le previo del archivo .md. ¿Cargó muy lento o tarda muchos segundos? También las imágenes que hay en ese archivo, quiero decir, hay links y cargaran, cargaban demasiado lento cada imagen cuando la apretaba."
  - Behavior:
    - `openCandidate` in `FilesView.tsx` fast-paths exact already-open files in the current workspace without an extra `resolve_file_link` IPC roundtrip and guards concurrent opens with a monotonic request sequence ref so rapid clicks never let stale slower responses overwrite the latest selection.
    - `useFilesTabsPersistence.ts` restores `activeRelativePath` first (unless another file was already activated on mount), and restores remaining persisted background tabs in bounded parallel batches with `{ recordHistory: false, activate: false }` so mount-time tab restoration neither blocks the active document nor pollutes Back/Forward navigation history.
    - `CodeEditorPane.tsx` renders a subtle top loading indicator bar while `loadingContent` is true.
    - `MarkdownPreviewPane.tsx` memoizes rendered markdown blocks (`useMemo`) and throttles scroll progress/heading tracking via `requestAnimationFrame` so scrolling does not re-parse inline tokens or re-tokenize code blocks on every scroll frame.
  - Checks: Vitest regression tests in `FilesView.folderNav.test.tsx`, `useFilesTabsPersistence.test.tsx`, `CodeEditorPane.test.tsx`, and `MarkdownPreviewPane.test.tsx`.

- **S3 — Aligned Files Header Proportions, Prominent File Back/Forward Arrows & Uncluttered Action Controls**:
  - Verbatim:
    > "Creo que también de esa parte de, la parte de files o de archivos. Podemos mejorar bastantes partes como los tamaños. de la parte superior, adjunto una captura de cuáles me refiero. Bueno, básicamente me gustaría mejorar esos. Me gustaría agregar flechitas para retroceder o avanzar, por si ejemplo, si es que estaba viendo un archivo. Poder retroceder o avanzar, como dije. En esa parte, todo eso para la parte de Files"
    > "vamos con lo recomendado"
  - Behavior:
    - Align `.files-tree-header` (left search header) and `.files-editor-toolbar` / `.files-editor-header` (right file viewer header) to identical height (`36px`, `box-sizing: border-box`) with consistent `var(--vl-control-sm, 26px)` controls and `.files-segmented` sized at `26px` total outer height (`height: 100%` inner buttons) so nothing touches or overflows header borders.
    - Move Back (`<`) and Forward (`>`) history controls into the leading edge of `.files-header-left` (rendered in both active-file and empty-state headers with clear contrast, active/disabled states, and target-file tooltips) and remove the low-contrast duplicate chevrons from `FilesToolbar.tsx`.
    - Guarantee readable active filename visibility: in `FilesBreadcrumbs` inline mode, collapse deep/external ancestor paths cleanly (`… / parent / filename`) and give the active filename priority so it is never crushed to `0px` or scrolled out of view; hide `.files-header-meta` gracefully before the filename clips.
    - Keep primary mode controls inline (`Rendered | Source`, `Outline`, `Edit`) and render secondary utility actions (`Copy relative path`, `Reveal`, `Open`, `Delete`) as clean borderless `26px` ghost icon buttons separated by a subtle divider, collapsing cleanly into `···` on narrow widths.
    - Preserve all token contracts (`AGENTS.md` §1–§2: zero arbitrary radii, zero forbidden control heights, zero static inline style props, zero hardcoded hex colors in `files.css`).
  - Checks: Vitest assertions in `CodeEditorPane.test.tsx` and `FilesView.folderNav.test.tsx`, `npm run verify:design`, and live Desktop CDP assertions + screenshots in `scripts/e2e/specs/code-diffs.e2e.mjs` at `1366x840` and `960x680`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 2 (external path resolution boundary), item 3 (files IPC commands async), item 4 (spawn_blocking concurrency)`, route: `inline`): Extract `src-tauri/src/files_tests.rs`, add RED regression tests proving absolute external `.md`/image resolution skips workspace tree walks (even with hidden `.gemini` segments and a heavy `.kite` directory), non-existent absolute paths fail fast, external dirs stay rejected, and relative BFS skips heavy dirs; implement fast absolute-path resolution, duplicate-workspace skip, bounded BFS `find_entry_in_tree`, and `async` `spawn_blocking` commands in `src-tauri/src/files.rs`; verify GREEN via `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code files::`.
- [x] **T2** (`S2`, Risk: `item 4 (concurrent file open ordering & background tab restore)`, route: `inline`): Add RED Vitest tests for already-open tab fast-path, rapid-click race guard, active-first non-blocking tab restore without history pollution, loading indicator bar, and memoized `MarkdownPreviewPane` scroll behavior; implement in `FilesView.tsx`, `useFilesTabsPersistence.ts`, `CodeEditorPane.tsx`, and `MarkdownPreviewPane.tsx`; verify GREEN.
- [x] **T3** (`S3`, Risk: `none`, route: `inline`): Align `.files-tree-header` & `.files-editor-header` height (`36px`), fix `.files-segmented` (`26px` outer), move prominent Back/Forward arrows into `CodeEditorPane` `.files-header-left` (removing duplicates from `FilesToolbar.tsx`), collapse deep/external inline paths in `FilesBreadcrumbs.tsx`, restyle utility actions (`Copy`, `Reveal`, `Open`, `Delete`) as borderless compact icon controls with divider and narrow overflow menu, and update Vitest + `scripts/e2e/specs/code-diffs.e2e.mjs`.
- [x] **T4** (`S1`–`S3`, Risk: `item 2, 3, 4`, route: `delegated verifier`): Run `simplify-code` pre-review cleanup, execute Tier 3 gate (`npm run verify:gate -- --tier large --spec code-diffs --rebuild-rust`), run fresh Independent QA & Visual Verifier subagent audit over `1366x840` + `960x680` screenshots, and close out ODD + memory.

## Log

- **L1 (2026-12-17)**:
  > "Quiero que revises un problema que estoy teniendo actualmente, con respecto a la carga de, eh, algunos documentos. Por ejemplo, en esta conversación que adjunto el nombre. Video Game Market Research And Strategy, Si tuvo un sector de carga, le previo del archivo .md. ¿Cargó muy lento o tarda muchos segundos? También las imágenes que hay en ese archivo, quiero decir, hay links y cargaran, cargaban demasiado lento cada imagen cuando la apretaba. Creo que también de esa parte de, la parte de files o de archivos. Podemos mejorar bastantes partes como los tamaños. de la parte superior, adjunto una captura de cuáles me refiero. Bueno, básicamente me gustaría mejorar esos. Me gustaría agregar flechitas para retroceder o avanzar, por si ejemplo, si es que estaba viendo un archivo. Poder retroceder o avanzar, como dije. En esa parte, todo eso para la parte de Files"
- **L2 (2026-12-17)**:
  > "vamos con lo recomendado"
  - Approved Option 1: instant absolute-path resolution + async off-main-thread Files IPC + frontend tab-restore/scroll fixes + aligned 36px left/right Files header with prominent Back/Forward arrows in `.files-header-left`, guaranteed filename visibility (collapsed deep/external breadcrumbs), inline primary controls (`Rendered | Source`, `Outline`, `Edit`), and clean borderless utility icon buttons (`Copy`, `Reveal`, `Open`, `Delete`).
- **L3 (2026-12-18) — Verified Closeout**:
  - Rust unit & regression tests: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 files::` -> **19 passed, 0 failed** (0.12s).
  - TypeScript: `npx tsc --noEmit` -> **0 errors**.
  - Vitest: `npx vitest run src/components/views/files src/components/RightDock.test.tsx src/components/dock/BottomDrawerHost.test.tsx src/lib/filePreviewNav.test.ts` -> **10 files, 85 passed, 0 failed**.
  - Quality gates: `npm run verify:ipc` -> **PASS** (0 new broken contracts); `node scripts/quality/verify-design.mjs --files <18 touched files>` -> **PASS** (0 blocking errors); `node .kite/sanitizer/audit-references.mjs --check` -> **AUDIT CLEAN**.
  - Desktop CDP E2E (`CODE-DIFFS-01`, using freshly built `target/debug/deps/kite_code.exe` because the active dev session locked `target/debug/kite-code.exe`): **1/1 passed, 0 failed** (`test-results/e2e/2026-12-18T00-26-51-084Z/CODE-DIFFS-01`, `consoleErrors=0, pageErrors=0`).
  - Independent QA & Visual Verifier (`scout`, `thread:66733aca-028f-4a27-8aaa-e30240338cf6`) audited `process-logs.txt` and all 15 `1366x840` + `960x680` screenshots -> **`APPROVE`**.
