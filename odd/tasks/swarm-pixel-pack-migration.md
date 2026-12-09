# ODD Tasks: Swarm Pixel Pack Migration

- **Feature**: `swarm-pixel-pack-migration`
- **Owner / Area**: `orchestration-and-subagents`, `ui-primitives` (`Tier 3`)
- **Risk**: `Risk: item 3 (shared Swarm character primitives in src/components/ui/PackCharacterAvatar.tsx & SwarmMentionsConstellation.tsx consumed across 11 Swarm/Chat/Sidebar views)`

## Specs

- **S1 — Replace Swarm Pack characters with Pixel Pack across all surfaces**:
  > "el pixel pack. Sí, quiero reemplazar lo que actualmente utilizamos por las imágenes o la manada básicamente. Sus personificaciones, quiero reemplazarlas por esos pixel, pixel parts. Packs, eh considerando los diferentes estados y las diferentes partes en las que se encuentran."
  - Replace all PNG bust avatars, fullbody pose PNGs, and articulated `<PackRigCanvas>` canvas loops inside Swarm character primitives (`PackCharacterAvatar`, `PackPoseFigure`) and `SwarmMentionsConstellation` with crisp-edge **Pixel Pack** sprites (`24x24` front-facing `pack` Breed Detail default; `18x18` `arcade` preset also supported programmatically).
  - Cover all 6 Kite Pack archetypes + Coordinator distinction (`coordinator`/`alpha`, `tracker`, `hunter`, `sentinel`, `scout`/`arctic`, `watcher`).
  - Keep existing `public/assets/pack/` files and Theme Hero Figures untouched in this slice for safe rollback; asset removal belongs to a dedicated post-approval cleanup slice.

- **S2 — Full 6-state live expression fidelity**:
  - Render distinct pixel-art facial expressions and status micro-badges across all 6 Swarm member states:
    1. `working`: glowing breed-colored twin eyes + subtle compositor-only motion (paused when minimized or under `prefers-reduced-motion: reduce`).
    2. `waiting` (`waiting_on`, `parked`, `unborn`): calm resting eyes + subtle standby cue.
    3. `needs_you`: wide alert eyes + high-contrast `!` pixel cue.
    4. `done`: happy `^ ^` eyes + emerald completion cue.
    5. `issue` (`error`, `failed`, `alert`, `failureKind`, `isStalled`): `x x` fault eyes + crimson fault cue.
    6. `retired` (`killed`): dimmed desaturated pixel silhouette.
  - Preserve full state fidelity through `SwarmOverviewTab` (`memberPoseState`) and `SwarmPackTerritoryMap` (`packIdentityProps`) without collapsing `done` into `waiting` or `needs_you` into `issue`.
  - Keep front-facing pixel figures unmirrored in `SwarmPackTerritoryMap` so `!` / `✓` / `✕` cues always read upright.

- **S3 — Zero-PNG, O(1)-DOM performance & Kite design-gate compliance**:
  - `PackCharacterAvatar` and `SwarmMentionsConstellation` render lazily cached self-contained `data:image/svg+xml` Pixel Pack URIs inside a single `<img>` / `<image>` node (`image-rendering: pixelated; image-rendering: crisp-edges;`), avoiding DOM bloat on long feeds and eliminating PNG fetches during GIF export.
  - `PackPoseFigure` renders inline crisp-edge `<svg shapeRendering="crispEdges">` standing on a dark glossy holographic spotlight pedestal (`0` `PackRigCanvas` mounts, `0` rAF loops, `0` `drawImage()` calls, `0` PNG requests).
  - All SVG `<defs>` IDs are sanitized (`[a-zA-Z0-9_-]`) for React 19 `useId()` safety.
  - Zero hardcoded hex colors in modified CSS (breed/coat palettes live in TypeScript), zero arbitrary pixel `border-radius`, zero `transform-box: fill-box` SVG child animations, and compositor-only (`transform`/`opacity`) infinite animations paused on `html[data-window-state='minimized']`.

- **S4 — Backwards-compatible contracts & Tier 3 verification**:
  - Preserve all existing public exports and `data-testid` / `data-pack-*` attributes consumed by existing Swarm views and tests (`pack-character-avatar`, `pack-pose-figure`, `pack-archetype-pill`, `data-pack-archetype`, `data-pack-state`, `data-pack-pose`, `data-pack-variant`, `data-pack-gait`) while adding `data-pack-render="pixel"` and `data-pack-pixel-state`.
  - Pass targeted Vitest suites, `npm run verify:gate` (IPC, design lint, sanitizer, `tsc`, Desktop CDP E2E `orchestration` + `ui-kit`), and an independent Tier 3 read-only visual Verifier audit of captured PNGs (`1366x840` + `960x680` + Swarm captures).

## Tasks

- [x] **T1** (`S1, S2, S3`, Risk: `none`, route: `inline`): Created pure Pixel Pack sprite engine `src/lib/pack/packPixelPack.ts` (`24x24` front-facing Breed Detail + `18x18` Arcade presets, 6 archetypes + coordinator crest, 6 states with uniform emerald `#34f5a8` `done` badge, TS coat/eye/pedestal color tables for zero hardcoded CSS hex, lazy `data:image/svg+xml` sprite URI cache) and added `PackPixelState` & `resolvePackPixelState` to `src/lib/packCharacters.ts` while preserving all existing exports.
- [x] **T2** (`S1, S2, S3, S4`, Risk: `item 3 (shared Swarm UI primitives)`, route: `inline`): Upgraded `src/components/ui/PackCharacterAvatar.tsx` & `src/components/ui/pack-characters.css` so `PackCharacterAvatar` renders O(1)-DOM cached SVG data-URI Pixel Pack medallions and `PackPoseFigure` renders inline crisp-edge SVG Pixel Pack wolves on a glossy spotlight pedestal with sanitized `kite-pack-*` `<defs>` IDs, zero `PackRigCanvas`/PNG mounts, and compositor-only (`transform`/`opacity`) animations paused on `html[data-window-state='minimized']` and `prefers-reduced-motion: reduce`.
- [x] **T3** (`S1, S2, S3`, Risk: `item 3 (Swarm view consumers)`, route: `inline`): Upgraded `SwarmMentionsConstellation.tsx`, `swarm-constellation.css`, `SwarmPackTerritoryMap.tsx`, `swarm-pack-territory.css`, `SwarmOverviewTab.tsx`, and `SwarmRosterTab.tsx` for full 6-state fidelity (including `done`, `needs_you`, `issue`, `failureKind`, and `killed` precedence), cached constellation SVG sprites compatible with `swarmGifExport.ts`, sanitized `useId()` IDs, and upright unmirrored front-facing territory tokens.
- [x] **T4** (`S1..S4`, Risk: `none`, route: `inline`): Added RED->GREEN unit and regression tests (`src/lib/pack/packPixelPack.test.ts` + updated `packCharacters.test.ts`, `PackCharacterAvatar.test.tsx`, `SwarmPackTerritoryMap.test.tsx`): 9/9 Vitest suites (`84/84` tests) PASS proving 6-state expressions, zero PNG/canvas usage, cache reuse, unmirrored badges, and GIF export compatibility.
- [x] **T5** (`S4`, Risk: `item 3 (Tier 3 quality gate & independent visual verification)`, route: `inline` + `delegated verifier`): Verified `verify:ipc` PASS (0 new broken contracts), `verify:design` PASS (0 errors, 0 warnings on Slice 2A files), `audit-references.mjs --check` PASS, `npx tsc --noEmit` PASS, `npm run build:vite` PASS, Desktop CDP E2E `ORCH-E2E-01` & `UI-KIT-01` `2/2` PASS (`consoleErrors=0, pageErrors=0`), and Independent Tier 3 Visual & QA Verifier (`gemini-4-neon` xhigh, read-only) verdict **`APPROVE`** across all 8 captured PNGs (`1366x840`, `960x680`, and Swarm Territory/Overview/Board/Constellation/Roster); applied all 3 minor Verifier polishes and re-verified green. (Note: `verify:gate` wrapper was replaced by explicit equivalent per-stage checks + `orchestration`/`ui-kit` CDP E2E because the branch holds 23 unrelated uncommitted WIP files including `src-tauri/`.)

## Log

- **L1 (2026-12-09)**:
  > "Ver qué cosas son las que pasamos, por ejemplo el pixel pack. Sí, quiero reemplazar lo que actualmente utilizamos por las imágenes o la manada básicamente. Sus personificaciones, quiero reemplazarlas por esos pixel, pixel parts. Packs, eh considerando los diferentes estados y las diferentes partes en las que se encuentran."
  > "si pasemos a eso ocmpletamente"
  - Approved Tier 3 Proposer Slice Contract for Slice 2A (`Breed Detail 24px` clean default across all 11 Swarm character surfaces; `public/assets/pack/` and Theme Hero Figures preserved until visual sign-off; unrelated pre-existing WIP files on `feat/agents-platform-v4` untouched).
