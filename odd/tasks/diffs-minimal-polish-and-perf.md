# Diffs Minimalist Polish & Optimized Loading

- **Slug**: `diffs-minimal-polish-and-perf`
- **Status**: `completed`
- **Module**: Diffs Viewer (`src/components/views/diffs/`)
- **Scope Tier**: Tier 2 (Scoped Visual & Perf)
- **Risk**: `none` (frontend styling, layout refinement, and bounded client-side prefetch cache only; no backend IPC, schema, or contract changes)
- **Agent Impact**: `none` — diff rendering UI only; no agent tools, prompts, policies, routines, or skills altered.
- **Test runner**: `npx vitest run src/components/views/diffs/DiffsView.test.tsx src/components/views/diffs/diffFileTree.logic.test.ts src/components/views/diffs/DiffsCommitBar.test.tsx`

## Specs

- **S1 (Minimalist File Tree)**: Upgrade `DiffFileTree.tsx` to `24px` row height, `12px` indent per level, subtle rotating chevron, crisp shared `FileTypeIcon` and `FolderIcon`, right-aligned tabular counts on folders, compact tinted status letter (`M`/`A`/`D`/`R`/`?`/`U`) without chunky bordered `15px` pills, and zero ad-hoc inline layout styles.
- **S2 (Refined File Cards & Dropdowns)**: Upgrade `DiffFileCard.tsx` and `DiffsToolbar.tsx` dropdowns (`diffs.css`) with hairline borders, subtle semantic hover/active states, crisp monochrome `FileTypeIcon`, clean single-line card header (`30px`–`32px`), and slimmer dropdown menus (`var(--glass-popover-bg)`, `var(--control-radius)`, crisp alignment).
- **S3 (Optimized Loading & Rendering)**: Add `content-visibility: auto; contain-intrinsic-size: auto 32px;` on `.diff-file-card` for instant scrolling on large change sets, plus a lightweight concurrency-bounded (`<= 2` in flight) stat/diff pre-warmer in `DiffsView.tsx` for the first 6 visible files so `+N -M` stats populate rapidly without IPC storms (reusing the existing LRU-cached `gitService.readWorkspaceFileDiff`).

## Tasks

- [x] **T1 (S1, S2)**: Upgrade `DiffFileTree.tsx`, `DiffFileCard.tsx`, `DiffsToolbar.tsx`, and `diffs.css` with shared `FileTypeIcon`/`FolderIcon`, minimalist `24px` tree rows, refined dropdown menus, and `content-visibility: auto` on diff cards. `Risk: none`.
- [x] **T2 (S3)**: Add concurrency-bounded (`<= 2` in-flight) diff stat pre-warming for the first 6 files in `DiffsView.tsx`, verify with existing and new unit tests. `Risk: none`.

## Log

- **2026-12-19**: User requested upgrading the Diffs view to be more minimalist and professional with finer dropdown menus, cleaner icons, and smoother/faster loading.
