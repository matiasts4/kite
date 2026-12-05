# Files View Media Support, Unified Header & Explorer Polish

Objective: Upgrade the Files view with a single-row unified header, native HTTP Range streaming for video and audio, polished image inspection (zoom/fit/checkerboard/metadata), tree quick filter + folders-first sorting, open-file tab switching, and safe file CRUD operations.
Branch: `feat/agents-platform-v4`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml files::`, `npx vitest run src/components/views/files`, `npm run verify:gate -- --rebuild-rust`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Unified Single-Row File Header & Open-Files Switcher**:
  - Verbatim:
    > "Me gustaría mejorar un poco visualmente cómo se ve toda la parte de de a punto en la captura, que sería esto de donde me dice el nombre del archivo, las líneas. Ciertos botones. Como reveal, open o delete. Eso debería ser una sola fila, no dos. Por tanto hay que corregir eso."
  - Behavior:
    - Merge breadcrumbs (`FilesBreadcrumbs`) and editor/viewer actions (`CodeEditorPane` toolbar) into a single unified header row (`.files-editor-header`) with zero duplicated filename rows, visible whether the tree is expanded or collapsed.
    - Left side renders clickable breadcrumb path segments, modified dot when dirty, compact inline metadata badge (lines for text, format/dimensions/duration/size for media), and tab close (`×`) button.
    - Right side renders an open-files switcher pill (`N open`) when more than one tab is open (allowing switching/closing any open tab without adding a second header row), contextual mode controls (Markdown Rendered/Source/Outline; Image zoom/fit/checkerboard), plus `Copy path`, `Reveal`, `Open`, `Edit` (text files only), and `Delete` (with inline confirmation).
    - All interactive buttons obey Kite's design tokens (`--vl-control-sm` 26px height, `--control-radius` 8px, zero static inline style props, zero hardcoded hex colors).
    - Footer status bar displays accurate media/image/PDF metadata instead of `1 line · <file>`.
  - Checks: Vitest assertions in `CodeEditorPane.test.tsx`, `npm run verify:design`, and CDP layout verification at `1366x840` and `960x680`.

- **S2 — Native Video & Audio Streaming (`kite-media` Protocol)**:
  - Verbatim:
    > "Quiero darle soporte a poder ver videos. A imágenes que tenemos. Eh archivos que tenemos, pero claro, videos aún no."
    > "Okey, perfecto, esos mejores me gustan bastante. Lo de reproductor de audio."
  - Behavior:
    - Register asynchronous Tauri custom URI scheme `kite-media` serving authorized workspace/linked files strictly by `(resourceId, entryId)` with `GET`, `HEAD`, `OPTIONS`, and HTTP byte-range (`206 Partial Content`, `Accept-Ranges: bytes`, `Content-Range`, `416`) support.
    - Add `read_files_media_info` IPC command returning `{ kind, mime, byteSize, displayName, resourceId, entryId }` for video (`.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`, `.mkv`, `.avi`), audio (`.mp3`, `.wav`, `.ogg`, `.opus`, `.m4a`, `.aac`, `.flac`), images, and PDFs.
    - Render video files in a styled native HTML5 `<video controls playsInline preload="metadata">` player with live resolution/duration/size telemetry and a clean codec-error fallback offering `Reveal` and `Open in Default App`.
    - Render audio files in a dedicated audio player card with native `<audio controls preload="metadata">`, filename/path, duration/size metadata, and decode-error fallback.
  - Checks: Rust unit tests for `parse_byte_range`, `handle_media_protocol_request`, and `read_media_info`; Vitest tests for `MediaPreviewPane` video/audio rendering and error fallback.

- **S3 — Polished Image Viewer**:
  - Verbatim:
    > "Pulido del visor de imágenes, está bastante bien."
  - Behavior:
    - Render images with zoom controls (`-`, percentage/reset `100%`, `+`, `Fit`), checkerboard transparency toggle, natural resolution (`W×H`) and file size display, and smooth scrolling when zoomed beyond viewport bounds.
    - Use `kite-media` streaming URL in Tauri runtime with `read_files_preview` base64 fallback when needed.
  - Checks: Vitest tests covering zoom transitions, fit mode, checkerboard toggle, and metadata readout.

- **S4 — Safe Workspace File Operations (`New File`, `New Folder`, `Rename`, `Delete`, `Copy Path`)**:
  - Verbatim:
    > "Ciertos botones. Como reveal, open o delete."
    > "Okey, me gustó bastante todo, así que quiero que continuemos con todo eso."
  - Behavior:
    - Add Rust IPC commands `create_files_entry`, `rename_files_entry`, and `delete_files_entry` in `src-tauri/src/files.rs` (registered in `src-tauri/src/main.rs`) enforcing workspace-root containment, `display_name_ok`, duplicate rejection, and workspace-root protection against rename/delete.
    - Expose `New file` and `New folder` controls in the tree panel header, full context menu actions (`New File`, `New Folder`, `Rename`, `Delete`, `Copy Relative Path`, `Reveal`, `Open with Default App`), inline create/rename inputs, and inline confirmation before deleting from either the tree or the file header.
    - Synchronize open tabs, active selection, and tree state immediately after create, rename, or delete.
  - Checks: Rust tests for create/rename/delete + security guards; Vitest tests for inline create/rename, delete confirmation, and tab sync; `npm run verify:ipc`.

- **S5 — Tree Quick Filter & Folders-First Sorting**:
  - Verbatim:
    > "Okey, me gustó bastante todo, así que quiero que continuemos con todo eso. La idea sería implementarlo en su localidad. Que quede todo bien limpio y demás."
  - Behavior:
    - Sort directory listings in `list_files` with directories before files, both case-insensitive alphabetical.
    - Add a compact filter input at the top of `FilesTreePanel` that filters loaded tree entries while keeping matching ancestor folders visible, with a clear button and empty-filter feedback.
  - Checks: Rust sorting test in `files.rs`; Vitest filter/sorting tests in `FilesTreePanel.test.tsx`.

## Tasks

- [x] **T1** (`S2`, `S4`, `S5`, Risk: `item 1 (file delete/rename filesystem mutations), item 2 (custom media protocol access boundary), item 3 (new IPC commands)`, route: `inline`): Implemented `kite-media` async HTTP Range streaming protocol (`GET`/`HEAD`/`OPTIONS`, `206 Partial Content`, `416`, `415` non-media guard), `read_files_media_info`, `create_files_entry`, `rename_files_entry`, `delete_files_entry`, folders-first alphabetical sorting in `list_files`, and `byteSize` in `resolve_file_link` across `src-tauri/src/files.rs` and `src-tauri/src/main.rs`. Verified: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code files::tests` -> 12 passed, 0 failed.
- [x] **T2** (`S1`, `S2`, `S3`, Risk: `none`, route: `inline`): Added typed IPC wrappers & `buildMediaProtocolUrl` (`src/lib/ipc/files.ts`, `src/types/index.ts`), `MediaPreviewPane.tsx` (video player + codec fallback, audio player, image zoom/fit/checkerboard/dimensions, PDF), unified single-row header + open-tabs switcher + inline delete confirmation + accurate status bar in `CodeEditorPane.tsx`, `FilesBreadcrumbs.tsx`, `FileIcons.tsx`, and token-compliant styles in `files.css`. Verified: `npx tsc --noEmit` (0 errors), `npm run verify:ipc` (PASS, 0 broken contracts), `verify-design.mjs` on touched files (0 errors, 0 new warnings).
- [x] **T3** (`S1`, `S4`, `S5`, Risk: `none`, route: `inline`): Added quick filter bar, client-side folders-first sorting, inline new file/folder & rename inputs, delete confirmation, and full CRUD/media wiring in `FilesTreePanel.tsx` and `FilesView.tsx`, removing the redundant stacked breadcrumb row.
- [x] **T4** (`S1`–`S5`, Risk: `none`, route: `inline`): Added `MediaPreviewPane.test.tsx`, `CodeEditorPane.test.tsx`, expanded `FilesTreePanel.test.tsx`, updated `gate.config.json` `code-and-diffs` area mapping, and extended `scripts/e2e/specs/code-diffs.e2e.mjs` with live Files single-row header, image zoom/checkerboard, WebM video Range `206`, WAV audio, and compact `960x680` checks. Verified: `npx vitest run src/components/views/files src/components/RightDock.test.tsx src/lib/filePreviewNav.test.ts` -> 6 files / 38 passed, 0 failed.
- [x] **T5** (`S1`–`S5`, Risk: `item 1, 2, 3`, route: `delegated verifier`): Ran Tier 3 gate (`node scripts/quality/verify-gate.mjs --tier large --spec code-diffs --files ...` -> `test-results/quality-gate/2026-12-03T20-31-24-908Z/report.json`, `VERDICT: PASS` across all 8 stages: `ipc`, `design`, `sanitizer`, `quality-tests`, `tsc`, `vitest`, `cargo:--bin kite-code files::` 12/12, `e2e` `CODE-DIFFS-01` 1/1 with 0 console/page errors). Independent QA & Visual Verifier (`thread:86aa234a-c54a-4d8b-b4c0-26570eea1bf6`) audited Round 1 (`REJECT` — caught stale `kite-media` URL after file/folder rename and narrow docked footer squeezing) -> fixed via `rebindOpenFileTabAfterRename` + unit test + `@container files-status` -> Round 2 **`APPROVE`** across S1–S5 and all 11 PNGs (`1366x840` + `960x680`). Note: working tree had 727 pre-existing uncommitted `feat/agents-platform-v4` changes including shared hunks in `src-tauri/src/main.rs` and `src/types/index.ts`, so changes remain cleanly unstaged in working tree without mixing unrelated branch commits.

## Log

- **L1 (2026-12-03)**:
  > "Mira, quiero que me ponemos toda la parte de files, básicamente porque tenemos ciertas cosas que no están correctamente buenas. Quiero darle soporte a poder ver videos. A imágenes que tenemos. Eh archivos que tenemos, pero claro, videos aún no. Me gustaría mejorar un poco visualmente cómo se ve toda la parte de de a punto en la captura, que sería esto de donde me dice el nombre del archivo, las líneas. Ciertos botones. Como reveal, open o delete. Eso debería ser una sola fila, no dos. Por tanto hay que corregir eso. Em, como dije, poder ver videos. Esas cosas serían por ahora, también puedes proponerme mejoras, porque claro. No se me ocurre todo de una. Me gustaría que, que me propusieras mejoras."
- **L2 (2026-12-03)**:
  > "Okey, perfecto, esos mejores me gustan bastante. Lo de reproductor de audio. Pulido del visor de imágenes, está bastante bien. Okey, me gustó bastante todo, así que quiero que continuemos con todo eso. La idea sería implementarlo en su localidad. Que quede todo bien limpio y demás."
- **L3 (2026-12-03 — Verification Closeout)**:
  - Tier 3 gate `PASS` (`test-results/quality-gate/2026-12-03T20-31-24-908Z/report.json`): `ipc`, `design`, `sanitizer`, `quality-tests`, `tsc`, `vitest` (39/39 in files + RightDock + filePreviewNav), `cargo test --bin kite-code files::` (12/12), `CODE-DIFFS-01` Desktop CDP E2E (1/1, HTTP `206` live video/audio streaming + image zoom/checkerboard + single-row header at `1366x840` and `960x680`).
  - Independent Visual Verifier Round 2: **`APPROVE`** (0 defects; Round 1 defects fixed and verified).
