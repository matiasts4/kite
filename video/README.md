# Kite Code Launch Film (`video/`)

Isolated Remotion 4 workspace for Kite Code's v10 `100.80s` (`6048` exact frames @ 60fps, 42 musical bars @ 100 BPM) launch film in both 16:9 (`1920x1080`) and 9:16 vertical (`1080x1920`) compositions.

## Architecture

- **Authentic Design Language (`src/theme.ts`, `src/config.ts`)**: Mirrors Kite Code's warm-obsidian palette (`#090a0c`, `#0d0f12`, `#5c8fff`, `#E2C086`), `Geist Variable` + `JetBrains Mono` typography, 4-tier radius contract (`4/6/8/12/14/9999px` with concentric `calc(r - 1px)` inner borders), and native motion physics (`cubic-bezier(0.22, 1, 0.36, 1)`, cinematic S-curve `cubic-bezier(0.42, 0, 0.22, 1)`, `{ stiffness: 420, damping: 28, mass: 0.72 }`).
- **Six Bespoke Components (`src/components/`)**:
  - `ObsidianCanvas.tsx` — clean warm-obsidian matte stage with restrained radial vignette (`neutral`, `steel`, and `gold` studio key lights; zero CSS blur filters, zero SVG turbulence).
  - `CinemaStage.tsx` — edge-safe full-window desktop stage (`~1556x972` on 16:9) with optional quiet outer-margin `chapterTag` rendered strictly outside the hardware bezel, **36-frame Freeze-Frame Bridge Transitions** (`*-first.png` / `*-last.png` lossless `<Img>` bookends around live `<OffthreadVideo>` so zero dual video decoders ever overlap), and native-pixel-gated HiDPI focal `cameraTrack` (`zoom <= 1.28`, strictly `1.00` during bridges).
  - `ArgosEmblem.tsx` — real `512x512` side-profile Argos sculpture (`brand/argos/argos-hound-profile.png`) with calibrated optical eye ignition for Cold Open, and `512x512` squircle hardware lockup (`brand/kite-icon-512.png`) for the Unified Closing.
  - `SwarmBridgeHero.tsx` — machined warm-obsidian `/kite-swarm` command housing (`14px` outer / `13px` concentric chassis, `#E2C086` champagne-gold & `#4ade80` emerald accents) that springs open at `f=2664` (`44.40s`, Bar 18 Beat 3) into `Swarm`, `/kite-swarm · La Manada`, and fans out the 4 official Matte Editorial Pack medallions (`Alpha`, `Tracker`, `Hunter`, `Sentinel`).
  - `AgentsBridgeHero.tsx` — cool focus-blue (`#5c8fff`) & emerald (`#4ade80`) machined hardware panel (`14px` outer / `13px` concentric chassis) that opens from `AGENTS · AUTONOMOUS SPECIALISTS` at `f=3672` (`61.20s`, Bar 25 Beat 3) into `Agents`, `Specialists · Work Items · Live Runs`, and 3 concentric specialist role cards (`Project Guardian`, `PR Diff Reviewer`, `Release Auditor`).
  - `ModePillHero.tsx` — `4.5x` tactile macro of Kite Code's protected `Code | Thread` stadium pill snapping Thread -> Code after `1.20s` (`f=4536` / `75.60s`, Bar 31 Beat 3) with exact spring physics and `108deg` sheen sweep.
- **Contiguous Thread-First -> Browser QA -> Swarm -> Agents -> Code Mode 11-Scene Cut (`src/scenes/Scene01ColdOpen.tsx` .. `Scene11UnifiedClosing.tsx`)**:

| # | Scene | Global Frames | Time Range | Duration (Live) | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 01 | `Scene01ColdOpen` | `0..180` | `0.00s - 3.00s` | `180f` (`3.00s`) | Side-profile Argos sculpture + `Kite Code` on pure obsidian |
| 02 | `Scene02ComplexThread` | `144..1044` | `2.40s - 17.40s` | `900f` (`828f / 13.80s`) | `01 · THREAD` — Extended multi-turn ACP engineering thread + Interactive Show Canvas in `RightDock` |
| 03 | `Scene03AgenticBrowser` | `1008..1908` | `16.80s - 31.80s` | `900f` (`828f / 13.80s`) | `02 · BROWSER QA` — Agent testing a real local web app inside Kite's RightDock Browser + `BrowserCostStrip` |
| 04 | `Scene04SubagentsExpanded` | `1872..2628` | `31.20s - 43.80s` | `756f` (`684f / 11.40s`) | `03 · SUBAGENTS` — Parallel subagents expanded live in left sidebar + `RightDock` inspector |
| 05 | `Scene05SwarmBridge` | `2592..2772` | `43.20s - 46.20s` | `180f` (`3.00s`) | Tactile `/kite-swarm` hardware ignition bridge (snap `f=2664`) + 4 Pack medallions |
| 06 | `Scene06KiteSwarmPack` | `2736..3636` | `45.60s - 60.60s` | `900f` (`828f / 13.80s`) | `04 · KITESWARM` — `/kite-swarm` card -> La Manada (`Overview` -> `Pack Field Open/Hex` -> `Constellation`) |
| 07 | `Scene07AgentsBridge` | `3600..3780` | `60.00s - 63.00s` | `180f` (`3.00s`) | Tactile Specialists hardware bridge (snap `f=3672`) (`Project Guardian`, `PR Diff Reviewer`, `Release Auditor`) |
| 08 | `Scene08AgentsExecute` | `3744..4500` | `62.40s - 75.00s` | `756f` (`684f / 11.40s`) | `05 · AGENTS` — Agents Templates -> `Project Guardian` with populated Control Panel Work Items |
| 09 | `Scene09ModeSwitch` | `4464..4644` | `74.40s - 77.40s` | `180f` (`3.00s`) | `4.5x` `Code \| Thread` stadium pill macro snapping into Act II Code Mode (`f=4536`) |
| 10 | `Scene10RealAgyCode` | `4608..5508` | `76.80s - 91.80s` | `900f` (`828f / 13.80s`) | `06 · CODE` — Real `agy.exe` Antigravity CLI engineering review paired side-by-side with Code Mode `Diffs` |
| 11 | `Scene11UnifiedClosing` | `5472..6048` | `91.20s - 100.80s` | `576f` (`9.60s`) | Single continuous warm-obsidian morph from `OPEN ECOSYSTEM` 14-logo chassis into `512px` Argos squircle (`chime` at `96.00s`) + `36f` fade to `0.0` |

  *10 S-curve `36f` (`0.60s` = 1 beat @ 100 BPM) transitions overlap adjacent scenes (`6408f - 360f = 6048` exact frames).*
- **48 kHz Score & Frame-Synced SFX (`scripts/generate-audio.mjs`, `src/audioCues.ts`)**: `100 BPM` (`1 bar = 2.400s = 144f`, `1 beat = 0.600s = 36f`) mastered score bed aligned to `T1` (`2.40s`), isolating `SwarmBridge` (`f=2664`), `AgentsBridge` (`f=3672`), `ModeSwitch` (`f=4536`), and `Closing` (`chime` at `f=5760` / `96.00s`).
- **Real Native HiDPI Captures (`scripts/capture-desktop.mjs`, `scripts/sync-assets.mjs`)**: Isolated Tauri + WebView2 captures at `>= 1.75x` HiDPI over Claro de Luna translucent glass (`lunar-eclipse`, `31%` dim, `5px` blur), extracting exact `*-first.png` & `*-last.png` Freeze-Frame Bridge bookends across all 6 live clips.

## Commands

Run from `video/`:

```powershell
# 1. Sync official 512px icons, Argos profile + Pack medallions, Claro de Luna wallpaper, and 14 curated logos
npm run sync-assets

# 2. Capture 6 live HiDPI desktop clips + Freeze-Frame Bridge PNGs
npm run capture

# 3. Generate 48 kHz mastered v10 score bed + SFX stems
npm run audio

# 4. Typecheck the Remotion project
npm run typecheck

# 5. Preview interactively in Remotion Studio
npm run studio

# 6. Render 14 curated QA stills across all 11 scenes
npm run stills

# 7. Render RAM-capped 1080p 60fps MP4 (and optional 9:16 vertical cut)
npm run render
npm run render:vertical
```
