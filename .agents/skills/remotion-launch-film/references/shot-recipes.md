# Remotion 4 Shot-Recipe Cards & Visual QA Reference

Adapted clean-room shot recipes for Kite Code's warm-obsidian Remotion 4 launch films (`60fps`, zero CSS `blur()`, zero SVG turbulence, `<=1` `<OffthreadVideo>` decoder per frame).

## 1. Camera & Framing Recipes (Pick Distinct Grammar per Scene)

| Recipe ID | Motion Grammar | Parameters (60fps, `2520x1574` HiDPI) | Best For |
|---|---|---|---|
| `single-hero-kinetic-reveal` | Single hero emerges with atmospheric overhead key-light sweep, optical eye ignition, crisp wordmark reveal, and `>=1.2s` hold (`R1`/`Q5`). | Arc `>=180–256f`, optical drift `1.00 -> 1.02`, zero competing clutter. | Cold Open brand hook (`Scene01`). |
| `establishing-to-2.5d-focus-glide` | Hold wide `1.0x` cleanly past 1-char typing + send, then glide smoothly into a gentle 2.5D architectural tilt focusing the active result pane. | `zoom: 1.00 -> 1.34`, `rotY: 0 -> -2.2deg`, `rotX: 0 -> 1.2deg`, `persp: 1600px`, return to `1.0 / 0deg` before `outBridge`. | Rich Thread + Show Canvas (`Scene02`). |
| `directed-rightdock-push-in` | Hold `1.0x` during typing + send, then execute a clean rectilinear push-in locking tightly on RightDock action without clipping sidebars mid-word. | `zoom: 1.00 -> 1.44`, `focusX: 1.0`, `focusY: 0.04`, symmetric S-curve `easeCinematic`. | Agentic Browser QA (`Scene03`). |
| `two-stage-spatial-pan` | Glide left onto expanded sidebar tree (`focusX: 0.0`), hold for legibility, then pan continuously right onto inspector (`focusX: 1.0`) before pulling wide. | Left `1.32x` -> Right `1.36x` -> Wide `1.00x`, zero abrupt cuts. | Subagents Expanded (`Scene04`). |
| `oblique-2.5d-lift-card-deal` | Hardware housing enters at subtle machined tilt (`rotX: 9deg, rotY: -3.5deg`), snaps level on Beat 3 detent, deals medallions with accelerating stagger (`R2`). | Detent spring `{420, 28, 0.72}`, clipped `108deg` sheen (`Q4`). | Swarm Bridge (`Scene05`). |
| `kinetic-rightdock-hero-push` | Brief `1.0x` anchor on trigger card, then decisive `1.50x` RightDock lock with subtle oblique entry settling flat as tabs switch on musical bars. | `zoom: 1.00 -> 1.50`, `rotY: -3.2deg -> 0deg`, `focusX: 1.0`. | KiteSwarm La Manada (`Scene06`). |
| `spotlight-hero-stage-phase-shift` | Centered hardware orb capsule cycling real frame-accurate PixelFX sprite + depth-layered back/front phase auras across Voice states (`Listening -> Surge -> Speaking`). | `imageRendering: 'pixelated'`, deterministic `Math.floor(frame * fps / 60) % frames`, zero CSS animation. | Argos Voice & Character Packs (`Scene07`). |
| `layered-depth-deck-lock` | Distinct horizontal parallax rails sliding 3 specialist cards into concentric locked slots (`Q9`) on Beat 3 — visually unrelated to centered expanding boxes. | Multi-speed parallax `0.6x / 1.0x / 1.35x`, locked terminal slot coordinates. | Agents Bridge (`Scene08`). |
| `hub-to-approval-focus` | Wide `1.0x` across Hub browsing + organic typing, then directed `1.38x` push onto live agent run + `Needs You` Control Panel approval card. | Hold `1.0x` strictly past send cue, then `1.38x` (`focusX: 1.0`). | Agents Hub & Work Items (`Scene09`). |
| `kinetic-detent-snap-macro` | Protected `Code | Thread` 4.5x stadium pill with anticipation dip (`0.975x`), exact `MODE_PILL_SPRING`, directional sheen, and stage key-light shift. | Snap on exact Beat 3, `108deg` sheen clipped to pill radius. | Signature Mode Switch (`Scene10`). |
| `terminal-to-diffs-choreography` | Hold `1.0x` through real CLI typing + Enter, glide onto terminal output (`1.22x`, `focusX: 0.0`), then pan to Diffs (`1.30x`, `focusX: 1.0`), ending wide `1.0x`. | Zero resting cursor over code lines; clean email-free header. | Real `agy.exe` + Diffs (`Scene11`). |
| `launch-ensemble-peak-finale` | Symmetrical 8×2 Ecosystem Matrix + Local/Remote Nodes capability rail -> in-place morph into `512px` Argos squircle + crisp value prop holding `>=1.5s` before `32f` obsidian fade. | Balanced `8+8` rows, chime on Bar Beat 1, `0.0` opacity on last frame. | Unified Closing (`Scene12`). |

## 2. 2.5D Crisp-Text Math (`Q2`)

- Always gate `zoom <= Math.min(1.55, sourceW / stageW)` so every output pixel samples `>= 1.0x` native HiDPI capture pixels.
- Apply subtle 2.5D perspective (`perspective: 1600px`, `|rotX| <= 4deg`, `|rotY| <= 4deg` on real UI scenes; `<= 10deg` on vector/hero hardware bridges) strictly around the stage center, returning smoothly to `0deg` and `zoom: 1.0` before `outBridgeFrames`.
- Never stack `filter: blur()` or `backdrop-filter` on scaled 3D layers inside Remotion.

## 3. Visual QA Gate Checklist (`P1`)

Verify every rendered still and extracted MP4 spot frame for:
1. Zero clipped text, zero half-cut sidebar rows during focal zooms, zero raw markdown artifacts (`**` mid-stream).
2. Composer 100% visible and unclipped throughout every prompt typing + send window (`zoom === 1.0`).
3. Zero transient DirectComposition tiling on embedded Browser frames; zero accidental cursor hovering over code diffs.
4. Symmetrical alignment on Ecosystem grids and balanced margins (`>= 50%` breathing room inside logo tiles).
5. Pure warm-obsidian `#090a0c` landing on final frame with zero ghost opacity.
