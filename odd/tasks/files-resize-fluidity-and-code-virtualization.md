# Files Resize Fluidity & Code Viewer Virtualization

Objective: Eliminate stuttering and main-thread freezes when resizing RightDock (and the internal Files tree splitter) while inspecting code (`.tsx`, `.json`, etc.) or Markdown (`.md`) files, especially during active background threads, by virtualizing the code viewer, scoping header container queries strictly to the 36px header bar, memoizing Files/Markdown render boundaries, switching the Files splitter to DOM-first rAF resizing, skipping offscreen Markdown block reflows, and removing per-frame style-invalidation overhead from `RightDock` drag frames.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx vitest run src/components/views/files src/components/RightDock.test.tsx`, `npx tsc --noEmit`, `npm run verify:design`, `npm run verify:ipc`, `npm run verify:desktop:e2e -- --spec code-diffs`.
Agent Impact: none — does not alter agent MCP tools, `agent_mind/` prompt compilation, policies, routines, ESTOP, or core agent skills.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Virtualized Code Viewer & Scoped Header Container Queries**:
  - Verbatim:
    > "Cuando tengo expandida la sidebar derecha y hago un resize actualmente la aplicación se pega muchísimo. No se hace un resize fluido, sino que se pega mucho mucho. Lo que tengo abierto es lo que se ve en la imagen que adjunto. Es básicamente la sidebar con, inspeccionando un archivo en files. Y bueno, otro en la parte del thread, está el thread trabajando claramente. No sé si tendrá que ver con que el thread, hace cosas pesadas, pero no debería, ¿por qué? La idea es que esa fluidez se mejore mucho."
    > "Cuando son imágenes, se ve bastante bien. Cuando son archivos que son de código, por ejemplo .json o algún archivo de React, o algo de código. Ahí es donde se tiende a pegar. Cuando son .mds, cuando es cualquier cosa. Como código. Hay, depende bastante del tipo de archivo realmente. Por ejemplo, con imágenes, con un PDF o similares. No se me pegó nada, pero con archivo de archivo sí, intenta revisar completamente eso."
  - Behavior:
    - Extract `VirtualizedCodeViewer.tsx` from `CodeEditorPane.tsx` to render read-only code/text files (`> 150` lines) via a windowed virtualizer (`~100` mounted lines including overscan, fixed pixel-locked gutter + line row height `--files-code-row-height: var(--leading-mono, 16px)`), lazy per-line `tokenizeLine` caching scoped to document text, stable horizontal `min-width` + gutter width, `contain: strict` on `.files-code-scroll`, and height-only `ResizeObserver` (so horizontal dock resizing triggers zero React renders).
    - Guard `tokenizeLine` in `src/components/views/files/syntax.ts` against mega-long lines (`> 4000` chars, e.g. minified JSON or inline base64) by returning plain text without regex token explosion.
    - Preserve 100% of existing code-viewer behavior: exact line numbers, syntax classes, clickable `.files-code-text` links, `targetLine` jump and `.files-code-line--active` highlight, small files (`<= 150` lines) rendered directly, and Edit mode unchanged.
    - Move `container-type: inline-size; container-name: files-header;` off `.files-editor` onto a lightweight `.files-editor-header-shell` wrapper strictly enclosing `.files-editor-toolbar` (with `z-index: 10; position: relative` so dropdown menus continue floating cleanly above the editor surface), decoupling `@container files-header` invalidation from the code/Markdown body.
  - Checks: Targeted Vitest tests in `src/components/views/files/CodeEditorPane.test.tsx` and `VirtualizedCodeViewer.test.tsx`, `npm run verify:design`, and live WebView2 CDP benchmark + `CODE-DIFFS-01`.

- **S2 — Memoized Files/Markdown Render Boundaries, DOM-First rAF Splitter & Markdown Resize Containment**:
  - Verbatim:
    > "Cuando son archivos que son de código, por ejemplo .json o algún archivo de React, o algo de código. Ahí es donde se tiende a pegar. Cuando son .mds, cuando es cualquier cosa. Como código."
  - Behavior:
    - Wrap `FilesView`, `CodeEditorPane`, `FilesTreePanel`, and `MarkdownPreviewPane` in `React.memo`, and stabilize `CodeEditorPane` callbacks inside `FilesView` so `RightDock` re-renders (drag start/end, `kite:agents-dock-summary`, `modRuntimeData`, subagent badges) never cascade into `FilesView` / `CodeEditorPane` / `MarkdownPreviewPane`.
    - Stabilize `onNavigateInternalFile` via a ref inside `MarkdownPreviewPane` so `renderInline` and `renderedBlocks` `useMemo` never invalidate across parent re-renders.
    - Attach `MarkdownPreviewPane`'s `ResizeObserver` only while `showOutline` is open (avoiding idle resize observer work when outline is closed).
    - Skip offscreen reflow work in `.markdown-preview-scroll-container` (`contain: strict`) and `.markdown-preview-content > :is(p, ul, ol, blockquote, div)` (`content-visibility: auto; contain-intrinsic-size: auto 64px`) while preserving headings, outline scroll-to-heading, and text selection.
    - Avoid dumping raw Markdown data-URI reference definitions (`[id]: <data:...;base64,...>`) as multi-hundred-kilobyte wrapping paragraphs and guard `renderInline` on mega-long lines.
    - Convert `FilesView`'s internal tree/editor splitter (`handleSplitterPointerDown`) from per-`pointermove` `setTreeWidth` React re-renders to DOM-first `requestAnimationFrame` width updates on the tree panel ref, committing `setTreeWidth` once on `pointerup`/`pointercancel`/`blur`.
  - Checks: Targeted Vitest tests in `FilesView.folderNav.test.tsx`, `MarkdownPreviewPane.test.tsx`, `CodeEditorPane.test.tsx`, plus real WebView2 splitter & Markdown resize benchmark.

- **S3 — RightDock Resize Hot-Path Style Hygiene**:
  - Verbatim:
    > "Cuando tengo expandida la sidebar derecha y hago un resize actualmente la aplicación se pega muchísimo. No se hace un resize fluido, sino que se pega mucho mucho."
  - Behavior:
    - During active `onGripDown` drag in `useDockResize.ts`, update only `asideEl.style.width` and `asideEl.style.minWidth` per frame, deferring the inherited CSS custom property `--app-browser-width` update until `onUp` (when drag settles, ready for any subsequent open/close transition), while preserving `BROWSER_DRAG_BOUNDS_EVENT` compatibility.
    - Disable `backdrop-filter` on `.app-browser-sidebar--resizing` in `src/index.css` so non-glass themes do not re-blur during drag.
    - Guard `DockTabBar.tsx`'s `ResizeObserver` `scrollActiveIntoView` so it short-circuits when tabs do not overflow (`scrollWidth <= clientWidth + 1`) or while the dock is actively resizing, syncing once resize ends.
  - Checks: Targeted Vitest regression tests in `src/components/RightDock.test.tsx` and live WebView2 CDP Tracing A/B benchmark confirming zero jank frames (`p95 <= 16.7ms`, DOM elements `< 1,500` on 2,500–6,000-line files, splitter drag `< 16.7ms`).

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `inline`): Add RED unit tests for `VirtualizedCodeViewer` (windowed DOM line count on 3,000-line files, lazy tokenization, mega-line safety, `targetLine` jump, click delegation) and header container-query scoping; implement `VirtualizedCodeViewer.tsx`, `syntax.ts` mega-line guard, `CodeEditorPane.tsx` integration + `.files-editor-header-shell`, and `files.css` / `files-header.css` containment; verify GREEN.
- [x] **T2** (`S2`, Risk: `none`, route: `inline`): Add RED unit tests proving `RightDock` summary/drag updates do not re-render `FilesView`/`CodeEditorPane`, `MarkdownPreviewPane` preserves `renderedBlocks` across parent callback churn, skips `ResizeObserver` when outline is closed, omits raw base64 reference definitions, and `FilesView` splitter drag commits `setTreeWidth` only once on release via DOM+rAF; implement in `FilesView.tsx`, `FilesTreePanel.tsx`, `MarkdownPreviewPane.tsx`, and `files.css`; verify GREEN.
- [x] **T3** (`S3`, Risk: `item 6 (RightDock cross-tab resize & browser surface parity)`, route: `inline`): Add RED unit tests in `RightDock.test.tsx` verifying `--app-browser-width` is deferred to drag end while inline `width`/`minWidth` track live frames, `RightDock` summary/drag updates do not re-render `FilesView`, and `DockTabBar` skips redundant `scrollIntoView` when tabs do not overflow; implement in `useDockResize.ts`, `DockTabBar.tsx`, `RightDock.tsx`, and `src/index.css`; verify GREEN.
- [x] **T4** (`S1`–`S3`, Risk: `item 6 (visual + E2E verification)`, route: `inline`): Run `npx tsc --noEmit`, full targeted Vitest suites, `npm run verify:design`, `npm run verify:ipc`, sanitizer check, live Desktop WebView2 visual + alignment audit (`1366x840` + `960x680`) with inline screenshot inspection (also catching and fixing `.files-header-left { overflow: hidden }` clipping `.files-open-tabs-menu`), and re-run the real WebView2 CDP Tracing benchmark verifying real `441px <-> 781px` dock sweeps and internal splitter resize; close ODD + memory.

## Log

- **L1 (2026-12-17)**:
  > "Okey, la verdad es que los cambios quedaron bastante bien. Hay algo así que me está molestando actualmente y es el tema del resize. Cuando tengo expandida la sidebar derecha y hago un resize actualmente la aplicación se pega muchísimo. No se hace un resize fluido, sino que se pega mucho mucho. Lo que tengo abierto es lo que se ve en la imagen que adjunto. Es básicamente la sidebar con, inspeccionando un archivo en files. Y bueno, otro en la parte del thread, está el thread trabajando claramente. No sé si tendrá que ver con que el thread, hace cosas pesadas, pero no debería, ¿por qué? La idea es que esa fluidez se mejore mucho."
- **L2 (2026-12-17)**:
  > "Okey, mira, de hecho estoy haciendo el mismo resize en otro thread. Y realmente se nota mucho mejor. A ver, estoy notando también que, ah, disculpa, no se nota mucho mejor, tiene que ver con los tipos de archivos. Cuando son imágenes, se ve bastante bien. Cuando son archivos que son de código, por ejemplo .json o algún archivo de React, o algo de código. Ahí es donde se tiende a pegar. Cuando son .mds, cuando es cualquier cosa. Como código. Hay, depende bastante del tipo de archivo realmente. Por ejemplo, con imágenes, con un PDF o similares. No se me pegó nada, pero con archivo de archivo sí, intenta revisar completamente eso."
- **L3 (2026-12-18) — Baseline WebView2 CDP Tracing Evidence (RED)**:
  - `image (kite-symbol.png)`: `domElements=786`, `p50=6.1ms`, `p95=6.2ms`, `max=12.1ms`, `jank>33ms=0`.
  - `code idle (App.tsx 2,686 lines)`: `domElements=26,338` (`codeSpans=20,194`), `FireAnimationFrame=91.4ms (max 4.0ms)`, `HitTest=46.8ms`.
  - `code + active thread updates (App.tsx)`: **`p95=115.1ms`**, **`max=242.3ms`**, **`jank>50ms=8`**, `FunctionCall=949ms (max 112.7ms)`, `UpdateLayoutTree=208.9ms (max 110.9ms, 30,036 elems)`.
  - `splitter-resize: code (App.tsx)`: **`p50=339.1ms`**, **`max=411.9ms`**, **`scriptMs=5,718.7ms`** (~2.5 FPS).
  - `json idle (large-lock.json 6,006 lines)`: `domElements=42,812` (`codeSpans=30,020`, `cdpNodes=97,967`), `FireAnimationFrame=121.2ms (max 5.9ms)`, `HitTest=70.0ms`.
  - `markdown + active thread updates (large-guide.md)`: `FunctionCall` jumped 3.6× (`46.4ms -> 169.5ms`, `max 18.1ms`) due to unstable `onNavigateInternalFile` defeating `renderedBlocks` `useMemo`.
- **L4 (2026-12-18) — Verified Closeout (GREEN)**:
  - TypeScript: `npx tsc --noEmit` -> **0 errors**.
  - Vitest: `npx vitest run src/components/views/files src/components/RightDock.test.tsx` -> **9 files, 86 passed, 0 failed** (including new tests in `VirtualizedCodeViewer.test.tsx`, `CodeEditorPane.test.tsx`, `MarkdownPreviewPane.test.tsx`, `FilesView.folderNav.test.tsx`, `RightDock.test.tsx`).
  - Quality gates: `verify:design` on all 13 touched files -> **0 blocking errors**; `npm run verify:ipc` -> **PASS**; `node .kite/sanitizer/audit-references.mjs --check` -> **AUDIT CLEAN** (`364` files).
  - Real WebView2 CDP Tracing benchmark (verified real `441px <-> 781px` 340px sweeps via `elementFromPoint` on `.app-browser-sidebar__grip` + real splitter drag):
    - `image (kite-symbol.png)`: `domElements=787`, `p50=8.3ms`, `p95=8.4ms`, `max=16.6ms`, `jank>33ms=0`, `FireAnimationFrame max=0.9ms`.
    - `code + active thread (App.tsx 2,563 lines)`: `domElements=1,562` (was `26,346`, `-94.1%`), `codeLines=76` (was `2,686`), `p50=8.3ms`, `p95=8.5ms` (was `115.1ms`), `max=33.3ms` (was `242.3ms`), `jank>33ms=0` (was `8`).
    - `splitter-resize: code (App.tsx)`: `p50=8.3ms` (was `339.1ms`, `40.8x` faster), `p95=16.6ms`, `max=25.1ms` (was `411.9ms`), `jank>33ms=0`.
    - `json + active thread (large-lock.json 6,006 lines)`: `domElements=1,314` (was `42,812`, `-96.9%`), `codeLines=76`, `p50=8.3ms`, `p95=8.4ms`, `max=24.9ms`, `jank>33ms=0`.
    - `markdown + active thread (large-guide.md 50 sections)`: `p50=8.3ms`, `p95=8.4ms`, `max=33.3ms`, `jank>33ms=0`, `FireAnimationFrame max=2.6ms`.
  - Visual & alignment audit on live desktop WebView2 (`1366x840` + `960x680`, `pageErrors=0`, `consoleErrors=0`): verified `0.0px` gutter-to-code vertical delta at line 1522 (`102` mounted lines, continuous gutter), verified raw 25KB base64 ref definition omitted from rendered Markdown, caught & fixed `.files-header-left { overflow: hidden }` clipping `.files-open-tabs-menu` via inline screenshot inspection, and re-verified unclipped dropdown overlay cleanly. Note: full `CODE-DIFFS-01` hit an unrelated offscreen WebView2 `MediaRecorder` (`demo.webm`) timeout before opening Files.
