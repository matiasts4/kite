# Launch Film v15 — Agile Linear-Style Overhaul (`78.00s` / `4680f`)

- **Slug:** `launch-film-v15-linear-overhaul`
- **Status:** `in_progress`
- **Module:** `video/src/`, `video/scripts/`, `video/public/captures/`, `video/public/audio/`
- **Scope Tier:** `Tier 2` (standalone promotional Remotion 4 launch film inside `video/`; zero edits to `src/`, `src-tauri/`, `KiteTeaser01`, or protected desktop zones)
- **Risk:** `none` (additive/isolated media overhaul under `video/`; zero schema, security, IPC, concurrency, host config, or app runtime changes)
- **Agent Impact:** `none — standalone promotional video composition in video/`
- **Test runner:** `npm --prefix video run typecheck`, `node video/scripts/generate-audio.mjs`, `npm --prefix video run stills`, `npm --prefix video run render`, `ffprobe` / `loudnorm` / 24-bit PCM clip scan, visual PNG/MP4 inspection via `read_file`, and `node .kite/sanitizer/audit-references.mjs --check`

## Specs

- **S1 — Agile Linear-Style `78.00s` (`4,680f` @ `60fps`) Master Timeline (`39` Bars @ `120.00 BPM`)**:
  - Verbatim:
    > "Sí, la verdad es que quiero seguir esa línea de un estilo más, ágil, profesional. Tipo linear. Eh tal vez podríamos mejorar bastante lo que serían los componentes que se muestran. Con los componentes me refiero a las cosas que creamos, para el video como tal. Y que no pertenecen tan, en sí a la aplicación, eso es a lo que me refiero. Y bueno, creo que los podríamos mejorar bastante. Entonces, quiero que pasemos y bueno, actualicemos todo básicamente. Cada, cada recorte por así decirlo. y si podemos pasar a reducir el tiempo"
  - Behavior: Reduce `KiteTrailer` from `127.10s` (`7,626f`, `90 BPM`) to an agile, beat-locked **`78.00s` (`4,680` exact frames @ `60fps`, `39` bars @ `120.00 BPM`, `-38.6%` tighter)** with `TRANSITION_FRAMES = BRIDGE_FRAMES = 30f` (`0.50s` = 1 beat) and all `8` transitions landing on exact bar downbeats (`T1..T8` @ `240, 840, 1440, 2160, 2520, 3120, 3720, 4200`), strict `<= 1` `<OffthreadVideo>` decoder per frame (`0` during transitions), and zero edits to `KiteTeaser01`:
    1. `Scene01ColdOpen` (`270f` / `4.50s`, global `0..270`, `T1 @ 240` Bar 2)
    2. `Spot03AgenticBrowser` (`630f` / `10.50s`, global `240..870`, `T2 @ 840` Bar 7) — `01 · AGENTIC BROWSER`
    3. `Spot04Subagents` (`630f` / `10.50s`, global `840..1470`, `T3 @ 1440` Bar 12) — `02 · SUBAGENTS`
    4. `Spot05SwarmLaManada` (`750f` / `12.50s`, global `1440..2190`, `T4 @ 2160` Bar 18) — `03 · KITESWARM`
    5. `Spot06ArgosVoicePacks` (`390f` / `6.50s`, global `2160..2550`, `T5 @ 2520` Bar 21) — `04 · ARGOS VOICE`
    6. `Spot07AgentsCampaigns` (`630f` / `10.50s`, global `2520..3150`, `T6 @ 3120` Bar 26) — `05 · AUTONOMOUS AGENTS`
    7. `Spot09CodeModeDiffs` (`630f` / `10.50s`, global `3120..3750`, `T7 @ 3720` Bar 31) — `06 · WORKBENCH & DIFFS`
    8. `Spot08KiteMobile` (`510f` / `8.50s`, global `3720..4230`, `T8 @ 4200` Bar 35) — `07 · KITE MOBILE V2`
    9. `Spot10UnifiedClosing` (`480f` / `8.00s`, global `4200..4680`, Bar 39) — `08 · OPEN ECOSYSTEM`

- **S2 — Linear-Grade Redesign of All Bespoke Remotion Video Components**:
  - Elevate every video-only Remotion component from repetitive boxed cards into architectural, Linear-inspired machined obsidian glass compositions (zero CSS `blur()`, zero `backdrop-filter`, zero SVG `feTurbulence`, strictly frame-pure `useCurrentFrame()`):
    - `Scene01ColdOpen`: Architectural drafting hairline grid -> bare Royal Cobalt Kite mark + side-profile Argos optical wake -> crisp `Geist` display lockup + `"Autonomous Engineering Workspace"` + platform micro-rail.
    - `DesktopSpotFrame`: Move chapter label strictly OUTSIDE the hardware bezel into a sleek Linear top-left micro-header + live progress hairline (zero overlap on sidebar icons) + native-HiDPI-gated focal `cameraTrack` push-ins & subtle 2.5D glides.
    - `SwarmBridgeHero`: 2.5D Orchestration Topology Stage with mission-titled worker graph (`OAuth Session Relay`, `Retry Backoff Queue`, `Token Rotation Audit`, `Checkout Layout QA` — zero literal `@tracker` names), native 60fps Studio 3D CLOVER-POD bots + Anime Legends specialist badge, and live SVG routing pulses.
    - `ArgosVoiceStage`: Real frosted-obsidian `VoiceTeleprompterDock` + `VoiceCallBar` + 3-layer multi-harmonic `VoiceWaveRibbonSvg` + word-by-word karaoke cursor -> smooth 2.5D reveal into **Bot Studio & Living Cast Gallery** (60fps Studio 3D materials `CLOVER-POD`, `Plush Fleece`, `Liquid Chrome`, `Jewel Crystal`, `Bubbly Jelly` + Anime Legends & PixelFX Phase Auras).
    - `AgentsBridgeHero`: Layered Depth Autonomy Timeline & `kite-ctx` context-compression rail (`-72% tokens`) with native 60fps Studio 3D portraits and autonomy badges (`Balanced`, `Auto`, `Checkpoints`).
    - `WorkbenchBridgeHero` (NEW — replaces retired `ModePillHero` in `Spot09`): 2.5D Unified Center Workbench & Splits choreographer animating a full-height `y=0` window splitting cleanly into Thread + Terminal + Diffs with a KiteSpace isolated worktree pill and bottom `26px` `StatusBar`.
    - `KiteMobileStage`: Upgrade from v0.6.9 to **Kite Mobile `v0.7.3` Liquid Glass V2-A** (`TeaserMobileThreadsView` + `TeaserMobileDetailView` with `ApprovalHeroCard`, `LiveRunStripCard`, unified 5-tab capsule) paired with floating 2.5D Desktop sync panel, animated `38ms` packet trajectory arc, and native 60fps Studio 3D `Blueberry Pop` reacting `alert -> happy`.
    - `Spot10UnifiedClosing`: Spatial Architecture Matrix (16 verified Agent & MCP Tool tiles + specular light sweep + `KiteSpace · kite-ctx v1.0 · Multi-Host VPS · Liquid Glass Mobile` capability strip + Hybrid 60fps Studio 3D + Anime Legends + PixelFX Cast) -> silky morph into standalone Kite mark + `Kite Code` lockup -> pure `#090a0c` fade-to-zero.

- **S3 — Fresh `v0.1.157` Desktop CDP Captures Across All 5 Desktop Cuts**:
  - Update desktop capture scripts for `v0.1.157` full-height `y=0` 3-column shell chrome, `26px` bottom `StatusBar`, and Unified Center Workbench splits (eliminating retired `40px` `TitleBar` and `Code | Thread` toggle).
  - Sequentially capture all 5 tight, action-packed clips (`spot-03-browser-qa`, `spot-04-subagents`, `spot-05-swarm`, `spot-07-agents`, and NEW `spot-09-workbench`) at `1.25x` HiDPI (`1800x1126`, `60/1` CFR, `yuv420p/bt709`, `-g 30 -bf 0`, `lunar-eclipse` Claro de Luna translucency) with `7.9s–9.9s` live action budgets, lossless `*-first.png`/`*-last.png` Freeze-Frame Bridges, and atomic manifests.

- **S4 — Agile `120 BPM` Studio Score (`v15-master-score.wav`) & Media QA**:
  - Upgrade `video/scripts/generate-audio.mjs` to `120.00 BPM` (`78.00s`, `39` bars, `48 kHz` stereo, 2-pass linear FFmpeg `loudnorm` `-14.0 LUFS / <= -1.5 dBTP`, `0` clipped samples, `-inf dBFS` tail) and realign `video/src/audioCues.ts` with AAC priming compensation (`S5`).
  - Visually verify all `16/16` curated v15 stills + post-render MP4 spot frames via `read_file`, verify `ffprobe` / `loudnorm` / full 24-bit PCM zero-clip scan, and pass `node .kite/sanitizer/audit-references.mjs --check`.

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `inline`): Lock v15 `78.00s` (`4680f`, `39` bars @ `120 BPM`, `30f` transitions) single source of truth in `video/src/config.ts` and `video/src/spotsConfig.ts`.
- [ ] **T2** (`S2`, Risk: `none`, route: `delegated` — swarm `components-alpha`): Redesign `theme.ts` (Linear tokens), `DesktopSpotFrame.tsx` (outer-margin Linear header + HiDPI focal camera track), `BridgeToDesktopSpot.tsx`, `Scene01ColdOpen.tsx`, `SwarmBridgeHero.tsx` (mission-titled 60fps Studio 3D topology), `AgentsBridgeHero.tsx` (depth autonomy + `kite-ctx`), and author `WorkbenchBridgeHero.tsx`.
- [ ] **T3** (`S2`, Risk: `none`, route: `delegated` — swarm `components-beta`): Redesign `ArgosVoiceStage.tsx` (real frosted `VoiceTeleprompterDock` + `VoiceWaveRibbonSvg` -> 60fps Studio 3D & PixelFX Living Cast), `KiteMobileStage.tsx` (Kite Mobile `v0.7.3` Liquid Glass V2-A + Desktop sync + 60fps Studio 3D `Blueberry Pop`), and `Spot10UnifiedClosing.tsx` (Linear 16-mark matrix + hybrid 3D/Anime cast + closing lockup).
- [ ] **T4** (`S4`, Risk: `none`, route: `delegated` — swarm `audio-v15`): Upgrade `video/scripts/generate-audio.mjs` (`120 BPM`, `78.00s` `v15-master-score.wav`, `-14.0 LUFS / <= -1.5 dBTP`, `0` clips) and realign `video/src/audioCues.ts` with AAC priming compensation.
- [ ] **T5** (`S3`, Risk: `none`, route: `delegated` — swarm `capture-runner`): Update capture scripts to `v0.1.157` full-height shell + Workbench selectors and sequentially re-capture all 5 tight desktop clips (`spot-03`, `spot-04`, `spot-05`, `spot-07`, `spot-09-workbench`) with lossless Freeze-Frame Bridges and atomic manifests.
- [ ] **T6** (`S1`, `S2`, `S3`, Risk: `none`, route: `inline`): Wire `KiteTrailer.tsx`, `Spot03..Spot09` scenes (with distinct shotcraft `cameraTrack`s and fresh `v0.1.157` manifests), and `render-stills.mjs` (`16` curated v15 stills); pass `npm --prefix video run typecheck`.
- [ ] **T7** (`S2`, `S3`, `S4`, Risk: `none`, route: `inline`): Render & visually inspect all `16/16` curated v15 stills via `read_file` and resolve any visual, framing, contrast, or motion polish issues.
- [ ] **T8** (`S4`, Risk: `none`, route: `inline`): Execute RAM-capped 1080p60 render (`video/out/kite-trailer-1080p.mp4`), verify `ffprobe` (`4680f / 78.00s`, `bt709`), `loudnorm`, 24-bit PCM zero-clip scan, extracted MP4 spot frames, and `node .kite/sanitizer/audit-references.mjs --check`; close ODD + Kite Unified Memory.

## Log

- **L1 (2026-12-26 — Launch Film v15 Initiation)**:
  > "Sí, la verdad es que quiero seguir esa línea de un estilo más, ágil, profesional. Tipo linear. Eh tal vez podríamos mejorar bastante lo que serían los componentes que se muestran. Con los componentes me refiero a las cosas que creamos, para el video como tal. Y que no pertenecen tan, en sí a la aplicación, eso es a lo que me refiero. Y bueno, creo que los podríamos mejorar bastante. Entonces, quiero que pasemos y bueno, actualicemos todo básicamente. Cada, cada recorte por así decirlo. y si podemos pasar a reducir el tiempo"
  - Locked `78.00s` (`4,680f`, `39` exact bars @ `120 BPM`, `30f` beat-locked dissolves) in `video/src/config.ts` and `video/src/spotsConfig.ts` (`T1`). Preparing 4-worker parallel Wave 1 via KiteSwarm (`components-alpha`, `components-beta`, `audio-v15`, `capture-runner`).
