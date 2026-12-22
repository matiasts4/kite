# Pro Code Editor, Markdown Surface, and Diff Review Modules

Objective: Deliver standalone, clean-room Pro code highlighting, Markdown rendering, multi-line diff review modeling, CSV/TSV inspection, and image diff viewer modules for Kite Code using only already-installed dependencies and Kite semantic design tokens.
Branch: feat/linux-port-and-remote-nodes. Test runner: `npx vitest run src/lib/diffReview/ src/components/editor-pro/`.
Agent Impact: none — standalone frontend modules and review formatting helpers with no changes to MCP tools, `agent_mind/`, policies, routines, ESTOP, or bundled skills.
Does not change protected zones (full-height 3-column shell chrome, `<WindowCaptionOverlay />`, and bottom `<StatusBar />`). Does not modify `package.json`, `App.tsx`, or any currently mounted view.

## Specs

- **S1 — Multi-line diff review model (`src/lib/diffReview/diffReviewModel.ts`)**:
  - Verbatim:
    > "multi-line drag range `startLine..endLine` comments, pasted/dropped image attachments, `resolved` state, line-remap across unified hunks/edits, AI-vs-human line attribution metadata, and batch \"Send review to agent\" structured markdown generator"
  - Behavior:
    - Normalized `startLine..endLine` ranges (swapping reversed drag bounds, clamping `>= 1`), single-line compatibility with `DiffLineComment` from `src/components/views/diffs/DiffInlineComments.ts`.
    - Attachment validation and metadata for pasted/dropped images (`data:` URL or local path/object URL, MIME allowlist, size metadata, alt/filename).
    - Toggleable `resolved` state with optional `resolvedAtMs` and `resolvedBy`, plus unresolved filtering for batch review dispatch.
    - Pure unified-hunk line-remap helper shifting or marking outdated comments when lines are inserted, deleted, or modified before/within/after a comment range.
    - AI-vs-human attribution metadata (`authorKind: 'ai' | 'human'`, optional `agentId` / `threadId` / `label`) tracked per comment and per line range.
    - Deterministic batch structured Markdown generator grouping unresolved (or all, when opted in) comments by file path, sorted by range, embedding line previews, attribution tags, image references, and agent-ready instructions.
  - Checks: `npx vitest run src/lib/diffReview/diffReviewModel.test.ts`

- **S2 — Highlights-backed code highlighter (`src/components/editor-pro/ShikiCodeHighlighter.ts`)**:
  - Verbatim:
    > "real language-aware highlighter built on Kite's installed `@pierre/highlights` / Shiki engine replacing hand-rolled regex highlighting: extension/filename -> language detection for 30+ languages incl. TS/TSX/JS/Rust/Python/JSON/YAML/TOML/CSS/HTML/SQL/Shell/Markdown/Go/C++, dark/light theme sync, LRU cache, graceful fallback"
  - Behavior:
    - Uses Kite's installed `@pierre/highlights` WASM engine and theme modules allowed in `vite.config.ts` (`pierre-dark` / `pierre-light` default sync with dark/light mode, plus supported overrides).
    - Maps 30+ file extensions, special filenames (`Dockerfile`, `Makefile`, `Cargo.toml`, `Justfile`, `.env`, etc.), and fence info tags to valid `@pierre/highlights` `Lang` identifiers.
    - Bounded LRU cache keyed by `(theme, lang, codeHash/content)` with hit/miss/eviction tracking and explicit reset helper.
    - Graceful plain-text fallback when WASM initialization is unavailable, still pending, or encounters an unsupported language or oversized input (`tokenizeMaxLineLength` guard).
  - Checks: `npx vitest run src/components/editor-pro/ShikiCodeHighlighter.test.ts`

- **S3 — Pro Markdown surface (`src/components/editor-pro/ProMarkdownSurface.tsx`)**:
  - Verbatim:
    > "real `react-markdown` + `remark-gfm` renderer with Shiki fenced code blocks, GitHub alerts `[!NOTE|TIP|IMPORTANT|WARNING|CAUTION]`, inline local image resolver callback, Edit / Split / Preview mode toggle, and floating \"Add to chat\" action when user selects text"
  - Behavior:
    - Renders Markdown via `react-markdown` + `remark-gfm` (tables, task lists, strikethrough, autolinks).
    - Routes fenced code blocks through `ShikiCodeHighlighter` with language header and copy button.
    - Parses and styles GitHub-style blockquote alerts (`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) with semantic CSS tokens.
    - Resolves relative/local image URLs via `resolveImageSrc` callback while leaving absolute HTTP(S)/data URIs intact.
    - Provides accessible `Edit` / `Split` / `Preview` segmented toggle (`aria-pressed`), controlled or uncontrolled editing (`value`/`defaultValue`, `onChange`).
    - Shows a floating `"Add to chat"` action button when the user selects non-empty text inside the surface and forwards `{ text, sourcePath, mode }` to `onAddToChat`.
  - Checks: `npx vitest run src/components/editor-pro/ProMarkdownSurface.test.tsx`

- **S4 — Rich CSV/TSV table viewer and image diff viewer (`CsvTableViewer.tsx`, `ImageDiffViewer.tsx`, `pro-editor.css`)**:
  - Verbatim:
    > "RFC-4180 CSV/TSV parser + sortable/filterable virtual-friendly table viewer" and "side-by-side, interactive swipe slider, and onion-skin opacity diff viewer for image files"
  - Behavior:
    - `CsvTableViewer`: RFC-4180 compliant CSV/TSV parser (quoted fields, escaped `""`, embedded commas/tabs/newlines, CRLF/LF, ragged rows, auto-delimiter detection), case-insensitive filter input, numeric/lexicographic ascending/descending column sort, and bounded windowed rendering (`maxVisibleRows` / scroll-offset slicing) for large files.
    - `ImageDiffViewer`: accessible mode switcher (`Side-by-side`, `Swipe`, `Onion skin`), interactive range slider for swipe clip reveal (0–100%), interactive opacity slider for onion-skin overlay (0–100%), natural/label metadata, and missing/deleted image states.
    - `pro-editor.css`: semantic Kite radius (`--vl-radius-xs|sm|md|lg`, `--control-radius`, `--card-radius`, `--pill-radius`), control height (`--vl-control-sm|md`), and color custom properties only; zero ad-hoc hex colors and zero arbitrary pixel radii.
  - Checks: `npx vitest run src/components/editor-pro/RichViewers.test.tsx`

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `inline`): Author clean-room ODD-4 specification in `odd/tasks/pro-code-editor-markdown-and-diff-review.md`.
- [x] **T2** (`S1`, Risk: `none`, route: `inline`): Implement `src/lib/diffReview/diffReviewModel.ts` and `src/lib/diffReview/diffReviewModel.test.ts`.
- [x] **T3** (`S2`, Risk: `none`, route: `inline`): Implement `src/components/editor-pro/ShikiCodeHighlighter.ts` and `src/components/editor-pro/ShikiCodeHighlighter.test.ts`.
- [x] **T4** (`S3`, Risk: `none`, route: `inline`): Implement `src/components/editor-pro/ProMarkdownSurface.tsx` and `src/components/editor-pro/ProMarkdownSurface.test.tsx`.
- [x] **T5** (`S4`, Risk: `none`, route: `inline`): Implement `src/components/editor-pro/CsvTableViewer.tsx`, `src/components/editor-pro/ImageDiffViewer.tsx`, `src/components/editor-pro/pro-editor.css`, and `src/components/editor-pro/RichViewers.test.tsx`, then verify all suites pass.
- [x] **T6** (`S2`, Risk: `none`, route: `swarm`): Wire `ShikiCodeHighlighter` (`highlightCode` / `highlightCodeSync` / `detectHighlightLanguage`) into `src/components/views/files/VirtualizedCodeViewer.tsx` with dynamic `data-theme` appearance sync and oversized-file window highlighting. *(Coordinator batched test/typecheck verification pending Wave B close.)*
- [x] **T7** (`S3`, Risk: `none`, route: `swarm`): Upgrade `src/components/views/files/MarkdownPreviewPane.tsx` to wrap `ProMarkdownSurface` with Edit/Split/Preview, Shiki fences, GitHub alerts, optional `onChange`/`onAddToChat`/`resolveImageSrc`, and semantic outline tokens. *(Coordinator batched test/typecheck verification pending Wave B close.)*
- [x] **T8** (`S4`, Risk: `none`, route: `swarm`): Wire `CsvTableViewer` (for `.csv`/`.tsv` with `textContent`) and `ImageDiffViewer` (optional `compareBeforeSrc` + re-exports) into `src/components/views/files/MediaPreviewPane.tsx` preserving all existing previews. *(Coordinator batched test/typecheck verification pending Wave B close.)*
- [x] **T9** (`S1`, Risk: `none`, route: `swarm`): Integrate and re-export `diffReviewModel` capabilities (multi-line ranges, image attachments, `resolved` state, `remapCommentsAcrossEdits`, AI/human attribution, and batch agent review formatting/dispatch) inside `src/components/views/diffs/DiffInlineComments.ts` while preserving all existing signatures. *(Coordinator batched test/typecheck verification pending Wave B close.)*

## Log

- **L1 (2026-12-18)**:
  > "Build the clean-room ODD-4 specification and standalone Pro Code/Markdown/Diff/Rich Viewer modules for Kite Code (`odd/tasks/pro-code-editor-markdown-and-diff-review.md`, `src/lib/diffReview/`, `src/components/editor-pro/`)."
- **L2 (2026-12-18)**: Verified `npx vitest run src/lib/diffReview/ src/components/editor-pro/` -> `Test Files 4 passed (4), Tests 19 passed (19)` with zero warnings; all 11 files `<= 450` lines; zero ad-hoc hex colors, `rgb()/rgba()`, or arbitrary pixel radii detected. Full `tsc --noEmit` and `verify:gate` deferred to coordinator per worker scope.
- **L3 (2026-12-18, Wave B Live Integration)**: Wired `ShikiCodeHighlighter`, `ProMarkdownSurface`, `CsvTableViewer`, `ImageDiffViewer`, and `diffReviewModel` into live viewers (`VirtualizedCodeViewer.tsx`, `MarkdownPreviewPane.tsx`, `MediaPreviewPane.tsx`, `DiffInlineComments.ts`) with full prop/export backward compatibility. No tests/tsc/cargo run inside worker per coordinator Wave B policy; flagged unowned test files (`VirtualizedCodeViewer.test.tsx`, `MarkdownPreviewPane.test.tsx`) whose legacy regex/`syntax.ts` assertions need updating alongside Wave B verification.
