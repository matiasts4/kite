# Kite Code Launch Film (`video/`)

Isolated Remotion 4 workspace for Kite Code's v11 `87.47s` (`5248` exact frames @ 60fps, 41 musical bars @ 112.5 BPM) launch film in both 16:9 (`1920x1080`) and 9:16 vertical (`1080x1920`) compositions.

## Architecture

- **Authentic Design Language (`src/theme.ts`, `src/config.ts`)**: Mirrors Kite Code's warm-obsidian palette (`#090a0c`, `#0d0f12`, `#5c8fff`, `#E2C086`), `Geist Variable` + `JetBrains Mono` typography, 4-tier radius contract (`4/6/8/12/14/9999px` with concentric `calc(r - 1px)` inner borders), and native motion physics (`cubic-bezier(0.22, 1, 0.36, 1)`, cinematic S-curve `cubic-bezier(0.42, 0, 0.22, 1)`, `{ stiffness: 420, damping: 28, mass: 0.72 }`).
- **Seven Bespoke Components (`src/components/`)**:
  - `ObsidianCanvas.tsx` — clean warm-obsidian matte stage with deterministic beat-breathing overhead studio key-light (`32f` beat @ 112.5 BPM) and optional `accentShift` (`neutral`, `steel`, `gold`, `cyan`; zero CSS blur filters, zero SVG turbulence).
  - `CinemaStage.tsx` — edge-safe full-window desktop stage (`~1556x972` on 16:9) with optional quiet outer-margin `chapterTag` rendered strictly outside the hardware bezel, **32-frame Freeze-Frame Bridge Transitions** (`*-first.png` / `*-last.png` lossless `<Img>` bookends around live `<OffthreadVideo>` so zero dual video decoders ever overlap), and native-pixel-gated HiDPI focal & 2.5D `cameraTrack` (`zoom <= 1.55`, subtle `rotX`/`rotY` perspective tilt, strictly `1.00` / `0deg` during bridges).
  - `ArgosEmblem.tsx` — real `512x512` side-profile Argos sculpture (`brand/argos/argos-hound-profile.png`) with calibrated optical eye ignition for Cold Open, and `512x512` squircle hardware lockup (`brand/kite-icon-512.png`) for the Unified Closing.
  - `SwarmBridgeHero.tsx` — oblique 2.5D machined `/kite-swarm` command housing (`14px` outer / `13px` concentric chassis) entering tilted (`rotX: 9deg, rotY: -3.5deg`) and snapping flat at `f=2112` (Bar 16 Beat 3) into `Swarm`, `/kite-swarm · La Manada`, and accelerating-deal of the 4 official Matte Editorial Pack medallions.
  - `ArgosVoiceStage.tsx` — authentic `v0.1.136` Argos Voice Orb & Character Packs v1.2.0 showcase (`Cozy Spirits`, `Astro Bots`, `Night Owls`) rendering frame-deterministic PixelFX `48x48` character/special strips and depth-layered `64x64` `back`/`front` Phase Auras across `Listening -> Surge · Cast -> Character Packs v1.2`.
  - `AgentsBridgeHero.tsx` — distinct `layered-depth-deck-lock` horizontal parallax rail where 3 tall machined specialist pillars (`Project Guardian`, `Evolution Architect`, `Release Auditor`) glide along staggered tracks (`0.7x / 1.0x / 1.3x`) and snap into aligned slots at `f=3136` (Bar 24 Beat 3).
  - `ModePillHero.tsx` — `4.5x` tactile macro of Kite Code's protected `Code | Thread` stadium pill snapping Thread -> Code at `f=3904` (Bar 30 Beat 3) with exact spring physics, `108deg` sheen sweep, and stage key-light shift.
- **Contiguous 12-Scene Cut (`src/scenes/Scene01ColdOpen.tsx` .. `Scene12UnifiedClosing.tsx`)**:

| # | Scene | Global Frames | Time Range | Duration (Live) | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 01 | `Scene01ColdOpen` | `0..288` | `0.00s - 4.80s` | `288f` (`4.80s`) | `single-hero-kinetic-reveal` — 2.5D Argos rise + `Kite Code` + champagne horizon |
| 02 | `Scene02ComplexThread` | `256..928` | `4.27s - 15.47s` | `672f` (`608f / 10.13s`) | `01 · THREAD` — `1.0x` typing -> 2.5D focus glide (`1.34x`, `rotY: -2.2deg`) |
| 03 | `Scene03AgenticBrowser` | `896..1568` | `14.93s - 26.13s` | `672f` (`608f / 10.13s`) | `02 · BROWSER QA` — `1.0x` typing -> rectilinear push-in (`1.44x`) on RightDock QA |
| 04 | `Scene04SubagentsExpanded` | `1536..2080` | `25.60s - 34.67s` | `544f` (`480f / 8.00s`) | `03 · SUBAGENTS` — two-stage pan Left Sidebar (`1.32x`) -> RightDock (`1.36x`) |
| 05 | `Scene05SwarmBridge` | `2048..2208` | `34.13s - 36.80s` | `160f` (`2.67s`) | `oblique-2.5d-lift-card-deal` (snap `f=2112`) + 4 Pack medallions |
| 06 | `Scene06KiteSwarmPack` | `2176..2848` | `36.27s - 47.47s` | `672f` (`608f / 10.13s`) | `04 · KITESWARM` — kinetic RightDock hero push (`1.50x`, `rotY: -3.2deg -> 0deg`) |
| 07 | `Scene07ArgosVoiceAndPacks` | `2816..3104` | `46.93s - 51.73s` | `288f` (`4.80s`) | Argos Voice Orb (`Listening -> Surge · Cast`) + Character Packs v1.2.0 Phase Auras |
| 08 | `Scene08AgentsBridge` | `3072..3232` | `51.20s - 53.87s` | `160f` (`2.67s`) | `layered-depth-deck-lock` horizontal parallax rail (snap `f=3136`) |
| 09 | `Scene09AgentsExecute` | `3200..3872` | `53.33s - 64.53s` | `672f` (`608f / 10.13s`) | `05 · AGENTS` — Hub/Templates -> `1.38x` push on `Project Guardian` + `Needs You` |
| 10 | `Scene10ModeSwitch` | `3840..4000` | `64.00s - 66.67s` | `160f` (`2.67s`) | `4.5x` `Code \| Thread` stadium pill macro snapping into Code Mode (`f=3904`) |
| 11 | `Scene11RealAgyCode` | `3968..4640` | `66.13s - 77.33s` | `672f` (`608f / 10.13s`) | `06 · CODE` — `1.0x` `agy.exe` -> `1.22x` terminal -> `1.30x` `Diffs` -> `1.0x` split |
| 12 | `Scene12UnifiedClosing` | `4608..5248` | `76.80s - 87.47s` | `640f` (`10.67s`) | Symmetrical `8+8` Ecosystem Matrix + Local/Remote Nodes -> `512px` Argos squircle (`chime` at `f=4992`) + `32f` fade to `0.0` |

  *11 S-curve `32f` (`0.533s` = 1 beat @ 112.5 BPM) transitions overlap adjacent scenes (`5600f - 352f = 5248` exact frames).*
- **48 kHz Score & Frame-Synced SFX (`scripts/generate-audio.mjs`, `src/audioCues.ts`)**: `112.5 BPM` (`1 bar = 2.1333s = 128f`, `1 beat = 0.5333s = 32f`) mastered score bed (`bgm` toggle prop supported on `KiteTrailer` / `KiteTrailerVertical`).

## Commands

Run from `video/`:

```powershell
# 1. Sync official 512px icons, Argos profile + Pack medallions, PixelFX v1.2.0 strips, and 16 curated logos
npm run sync-assets

# 2. Capture 6 live HiDPI desktop clips + Freeze-Frame Bridge PNGs
npm run capture

# 3. Generate 48 kHz mastered v11 score bed + SFX stems
npm run audio

# 4. Typecheck the Remotion project
npm run typecheck

# 5. Preview interactively in Remotion Studio
npm run studio

# 6. Render 16 curated QA stills across all 12 scenes
npm run stills

# 7. Render RAM-capped 1080p 60fps MP4 (and optional 9:16 vertical cut)
npm run render
npm run render:vertical
```
