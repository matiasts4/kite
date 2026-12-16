---
name: remotion-launch-film
description: "Trigger: remotion, launch film, product trailer, video/src, shot recipe, camera choreography, render stills, render video. Build and QA deterministic Remotion 4 launch films for Kite Code with shotcraft camera recipes, beat-locked pacing, and RAM-capped rendering."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load whenever creating, editing, storyboarding, or visually verifying Kite Code promotional films inside `video/`.

## Hard Rules

- **Deterministic frame-pure rendering**: Drive every animation from `useCurrentFrame()`, `useVideoConfig()`, `interpolate()`, and `spring()`. Never use CSS `transition`/`animation`, `Math.random()`, or `Date.now()`. Isolate `useCurrentFrame()` to leaf components where practical.
- **Native Visual Identity**: Inherit Kite Code's warm-obsidian glass & `Geist Variable` / `JetBrains Mono` tokens (`video/src/theme.ts`, 4-tier radii with concentric `calc(r - 1px)` hairlines). Zero cyber-navy/neon-cyan tropes, zero HUD grids, zero CSS `blur()`, zero `backdrop-filter`, zero SVG `feTurbulence` / `feGaussianBlur`.
- **Single-Decoder Safety (`<=1` `<OffthreadVideo>` per frame)**: Wrap every desktop video scene in lossless opening/closing `<Img>` Freeze-Frame Bridges (`BRIDGE_FRAMES >= TRANSITION_FRAMES`) so `0` video decoders run during transitions.
- **Authentic Captures First (`Q1`/`Q2`)**: Real product screens MUST come from isolated HiDPI (`>= 1.75x`, `2520x1574`) desktop captures. Keep focal zoom strictly `<= nativePixelHeadroom` (`sourceW / stageW`, up to `1.55x` on `2520px` captures); apply layout-scale resolution discipline whenever tilting in 2.5D so text stays crisp.
- **Zero Static-Window Monotony (`P4`/`Q5`/`Q6`)**: Never repeat the same camera grammar across consecutive scenes. Hold wide `1.0x` strictly past prompt typing + send, then execute purposeful shot-size transitions (`1.30x–1.52x` directed push-ins, left-to-right spatial pans, or subtle `2–4°` 2.5D perspective glides) that frame active panels without half-clipping sidebars.
- **Anti-Slide-Deck & Rhythm Restraint (`R1–R4`/`Q4`)**: Brand wordmarks hold `>= 1.0s`; opener action arcs span `>= 3.0s`; batch entrances accelerate with nonlinear stagger and settle `>= 0.5s`; max `2` text levels on non-UI beats; whole-frame camera slams capped at `<= 3` per film (spaced `>= 16` beats); specular sheens strictly clipped inside concentric border radii (`overflow: hidden`).
- **Beat-Locked Audio & AAC Priming Compensation (`S1–S5`)**: Align every cut to exact bar downbeats (integer frames/beat at 60fps). Compensate AAC priming offset (`from = targetPeakF - peakLagF - outputOffsetF`) centrally in `video/src/audioCues.ts`. Never use game-style bleep/bloop synths; pair mechanical Foley with studio-mastered musical beds and expose a `bgm` composition prop.
- **RAM-Capped Render & Visual QA (`P1`)**: Render with `--image-format=png --codec=h264 --crf=15 --pixel-format=yuv420p --color-space=bt709 --concurrency=2 --offthreadvideo-cache-size-in-bytes=268435456 --media-cache-size-in-bytes=134217728 --offthreadvideo-video-threads=2`. Visually inspect EVERY curated still and post-render MP4 spot frame via `read_file` before closing.

## Decision Gates

| Situation | Action |
|---|---|
| Editing real desktop UI scenes | Capture native HiDPI clips (`capture-desktop.mjs`), never mock full screens by hand. |
| Choosing camera choreography | Pick a distinct shot recipe per scene from `references/shot-recipes.md`. |
| Adding specular light/sheen | Limit to one hero sweep per beat, clipped inside `overflow: hidden` concentric radius. |
| Checking timing after timeline edit | Re-align all bar downbeats, `audioCues.ts`, `generate-audio.mjs`, and `render-stills.mjs`. |
| Inspecting `>2` preview stills in long sessions | Delegate bulk still triage to a read-only verifier subagent or inspect every final still via `read_file`. |

## Execution Steps

1. Audit current stills, capture manifest, and scene timeline; select one distinct shot recipe per scene from `references/shot-recipes.md`.
2. Sync verified brand/PixelFX assets (`sync-assets.mjs`) and capture HiDPI clips + Freeze-Frame Bridges (`capture-desktop.mjs`).
3. Author/update Remotion scenes, `CinemaStage` 2.5D camera tracks, `config.ts`, `KiteTrailer.tsx`, and `audioCues.ts` (with AAC priming compensation).
4. Generate/master 48 kHz soundtrack + Foley SFX via `ffmpeg-media-pipeline` (`-14.0 LUFS / -1.0 dBTP`, `0` clips).
5. Run `npm --prefix video run typecheck`, render and visually verify all curated stills (`npm --prefix video run stills`), run RAM-capped MP4 render (`npm --prefix video run render`), verify media specs + spot frames + clean-room audit.

## Output Contract

Report: modified `video/` files, exact timeline math (frames, fps, BPM, bars), `typecheck` result, visual QA findings across all stills and MP4 spot frames, `ffprobe`/`loudnorm`/PCM clip metrics, and `audit-references.mjs --check` status.

## References

- [references/shot-recipes.md](references/shot-recipes.md) — Adapted Remotion 4 shot-recipe cards, 2.5D camera math, and visual QA checklist.
