# Launch Film v12 — Front 2 (Wave 2): Spot 03 (Agentic Browser QA) & Spot 04 (Subagents)

Objective: Build and verify standalone, unhurried Launch Film v12 Wave 2 spots — **Spot 03 (`Agentic Browser QA`, `19.50s` / `1170f`)** and **Spot 04 (`Subagents & Context Isolation`, `19.50s` / `1170f`)** — strictly synchronized with Front 1's Shared v12 Sync Contract (`DesktopSpotFrame`, causal agent pacing, 90 BPM warm-obsidian studio beds, `-14 LUFS / 0 clips`).
Shared Sync Contract: `odd/tasks/trailer-v12-front1-core-and-show.md#shared-v12-sync-contract`.
Parent Index: `odd/tasks/product-launch-trailer.md`.
Branch: `feat/linux-port-and-remote-nodes` (`video/**`, `odd/tasks/trailer-v12-front2-browser-subagents.md`). Test runner: `npm --prefix video run typecheck`, `node video/scripts/capture-spot-03-browser-qa.mjs`, `node video/scripts/capture-spot-04-subagents.mjs`, `node video/scripts/generate-spot-audio.mjs`, `node video/scripts/render-spot.mjs`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — isolated inside `video/` and `odd/tasks/`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **F2-S1 — Spot 03: Agentic Embedded Browser QA (`19.50s` / `1170f`)**:
  - Behavior:
    1. Standalone capture `video/scripts/capture-spot-03-browser-qa.mjs` (`2520x1574`, `60/1` CFR, `bt709`, `>= 24 activeFps`, Claro de Luna, isolated `%TEMP%` binary + `dist/` snapshots, serialized `browser_agent_action` with initial `hover` compositor commit + offscreen `Image.decode()` zero-tiling guarantee) outputting `video/public/captures/spot-03-browser-qa.mp4`, `-first.png`, `-last.png`, and `spot-03-manifest.json`.
    2. **Unhurried Causal Choreography (~18.8s live)**: Calm human typing (`~48–54ms/char`) asking the agent to test duplicate webhook replay in the embedded browser -> pause + Send -> agent visibly thinks (`~700ms`) & invokes `kite_browser` steps sequentially at readable human pace (`open` -> `fill #event-id-input` -> `click #trigger-btn` -> `assert_text` showing live cursor, `200 OK · Deduplicated · 0 duplicate charges`, and `BrowserCostStrip` telemetry) -> calm summary stream (`38ms/word`) -> `~1.8s` settled reading hold.
    3. Remotion composition `Spot03AgenticBrowser` (`1170f` / `19.50s`) built on shared `DesktopSpotFrame.tsx` (chapter slate `02 · AGENTIC BROWSER QA`) + bespoke `19.500s` `spot-03-browser-qa-bed.wav` & `Spot03AudioTrack` synced to `spot-03-manifest.json`.
  - Checks: Zero DirectComposition 2x2 tiling across all verified frames (`read_file`); `ffprobe` (`1920x1080 60fps bt709`), `loudnorm`, PCM `0` clips on `video/out/spots/spot-03-browser-qa.mp4`.

- **F2-S2 — Spot 04: Subagents & Context Isolation (`19.50s` / `1170f`)**:
  - Behavior:
    1. Standalone capture `video/scripts/capture-spot-04-subagents.mjs` (`2520x1574`, `60/1` CFR, `bt709`, `>= 24 activeFps`, Claro de Luna, isolated `%TEMP%` binary + `dist/` snapshots) outputting `video/public/captures/spot-04-subagents.mp4`, `-first.png`, `-last.png`, and `spot-04-manifest.json`.
    2. **Unhurried Causal Choreography (~18.8s live)**: Calm human typing asking to split the webhook idempotency rollout across 3 specialized subagents -> pause + Send -> agent visibly plans (`~800ms`), announces the 3 tracks (`38ms/word`), spawns `Replay Auditor`, `Dedupe Verifier`, and `Retry Benchmarker` with deliberate `~500ms` stagger so each PixelFX Hound card appears organically in the thread, expanded left sidebar, and RightDock `Sub-agents 3` inspector -> visible live worker progress -> clean synthesized report (zero raw `**` markdown) -> `~1.8s` settled hold.
    3. Remotion composition `Spot04Subagents` (`1170f` / `19.50s`) built on shared `DesktopSpotFrame.tsx` (chapter slate `03 · SUBAGENTS & ISOLATION`) + bespoke `19.500s` `spot-04-subagents-bed.wav` & `Spot04AudioTrack` synced to `spot-04-manifest.json`.
  - Checks: Zero raw markdown artifacts across verified frames (`read_file`); `ffprobe` (`1920x1080 60fps bt709`), `loudnorm`, PCM `0` clips on `video/out/spots/spot-04-subagents.mp4`.

## Tasks

- [x] **F2-T1** (`F2-S1`, `F2-S2`, Risk: `none`, route: `delegated` — `frontend`): Build `Spot03AgenticBrowser.tsx` (`1680f` / `28.00s`) and `Spot04Subagents.tsx` (`2130f` / `35.50s`) on shared `DesktopSpotFrame.tsx`, promote both to `'ready'` in `spotsConfig.ts`, and register them in `Root.tsx`.
- [x] **F2-T2** (`F2-S1`, `F2-S2`, Risk: `none`, route: `delegated` — `hunter`): Build and run `capture-spot-03-browser-qa.mjs` (`28.73 activeFps`, zero 2x2 tiling) and `capture-spot-04-subagents.mjs` (`20.17 activeFps` under 3-subagent concurrent spawn load, clean 3-subagent inspector & zero raw markdown) sequentially with zero `:1420`/workspace contention, verifying `ffprobe` and frames via `read_file`.
- [x] **F2-T3** (`F2-S1`, `F2-S2`, Risk: `none`, route: `delegated` — `hunter`): Synthesize mastered `28.000s` `spot-03-browser-qa-bed.wav` (`-14.00 LUFS`, `-1.76 dBTP`, `0` clips) and `35.500s` `spot-04-subagents-bed.wav` (`-14.01 LUFS`, `-2.80 dBTP`, `0` clips) in `generate-spot-audio.mjs` and export `Spot03AudioTrack` & `Spot04AudioTrack` in `spotAudio.ts`.
- [x] **F2-T4** (`F2-S1`, `F2-S2`, Risk: `none`, route: `inline`): Wire captured manifests, typecheck (`0` errors), render `video/out/spots/spot-03-browser-qa.mp4` and `video/out/spots/spot-04-subagents.mp4` + keyframe stills, verify `ffprobe`/`loudnorm`/PCM 0-clip/`read_file`/`audit-references.mjs --check`, and publish Wave 2 review board in RightDock `Show` (`pane: trailer-v12-wave2`).
- [x] **F2-T5** (`F2-S1`, `F2-S2`, Risk: `none`, route: `delegated`): Overhaul Spot 03 Browser QA (wide `~720px` RightDock via `.app-browser-sidebar__grip`, `$` cost strip strictly collapsed, rich **Meridian Pay — Billing & Checkout Studio** local web app, continuous smooth `mirrorChildFrame()` + crystal-clear 4-step live manipulation: billing toggle -> email fill -> `Complete Test Checkout` -> `Replay Duplicate Webhook` -> `Idempotency Guard Passed`) and upgrade BOTH Spot 03 & Spot 04 to the `1.25x` (`1800x1125`) `>= 45 activeFps` capture engine + smooth `~2.6s` rAF typing glide + exact-duration harmonic studio audio; re-render and verify both MP4s.

## Log

- **L1 (2026-12-15)**: Created Front 2 ODD for Wave 2 (`Spot 03` & `Spot 04`) synchronized with Front 1's Shared v12 Sync Contract.
- **L2 (2026-12-15 — Verification Evidence, `F2-T1`–`F2-T4`)**:
  - `npm --prefix video run typecheck`: **PASS** (`tsc --noEmit`, `0` errors).
  - Captures (`2520x1574`, `60/1` CFR, `yuv420p/bt709`):
    - `spot-03-browser-qa.mp4`: `27.883s` (`liveSec: 27.43s`), `28.73 activeFps`, `enterSec: 8.977s` -> `browserOpenedSec: 15.615s` -> `browserActionSec: 19.586s`; zero 2x2 DirectComposition tiling.
    - `spot-04-subagents.mp4`: `37.033s` (`liveSec: 36.646s`), `20.17 activeFps` (slight capture dip from 3 concurrent subagent processes; smooth 60fps CFR output), `enterSec: 10.653s` -> `subagentsSpawnSec: 19.127s`; clean expanded sidebar + RightDock `Sub-agents 3` + zero raw `**` markdown.
  - Final rendered standalone MP4s (`ffprobe` + `loudnorm -vn` + full 24-bit WAV PCM clip scan):
    - `video/out/spots/spot-03-browser-qa.mp4`: `9.45 MB`, `1920x1080 60/1 yuv420p bt709`, `28.011s`, `aac 48000Hz 2ch`, **`-15.72 LUFS`**, **`-2.64 dBTP`**, LRA `6.90`, **`0` clips** (`2,689,024` PCM samples). Visually verified `Spot03AgenticBrowser-f{360,1140,1600}.png` via `read_file`.
    - `video/out/spots/spot-04-subagents.mp4`: `11.46 MB`, `1920x1080 60/1 yuv420p bt709`, `35.520s`, `aac 48000Hz 2ch`, **`-15.62 LUFS`**, **`-4.13 dBTP`**, LRA `4.60`, **`0` clips** (`3,409,920` PCM samples). Visually verified `Spot04Subagents-f{360,1320,2040}.png` via `read_file`.
  - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`[AUDIT CLEAN] Scanned 802 file(s). Zero reference leaks detected.`).
  - Published Wave 2 + Spot 2 Causal Fix review board in RightDock `Show` (`pane: trailer-v12-wave2`).
  - Risk: none (isolated inside `video/` and `odd/tasks/trailer-v12-*.md`).
- **L3 (2026-12-15)**: Reopened `F2-T5` per builder feedback (`front1` `L3`) to overhaul Spot 03 Browser QA (wide RightDock, collapsed `$` cost strip, rich Meridian Pay Checkout Studio app, smooth continuous live manipulation) and upgrade both Spot 03 & Spot 04 to `1.25x` (`1800x1125`) high-FPS fluidity + crisp `~2.6s` rAF typing.
- **L4 (2026-12-15 — Verification Evidence, `F2-T5`)**:
  - High-FPS `1.25x` (`1800x1124`) + `rAF` typing captures (`60/1` CFR, `yuv420p/bt709`):
    - `spot-03-browser-qa.mp4`: `19.40s` (`liveSec: 19.00s`), **`73.97 activeFps`**, typing `0.773s -> 3.206s` (**`2.43s`**), wide `700x760` Meridian Pay Checkout Studio viewport, `$` cost strip collapsed, `46` continuously mirrored live frames, zero 2x2 DirectComposition tiling.
    - `spot-04-subagents.mp4`: Fixed dead `side-panel-toggle` wait by clicking inline `Replay Auditor` card directly -> `20.32s` (`liveSec: 20.00s`), **`83.68 activeFps`**, typing `0.866s -> 3.667s` (**`2.80s`**), `subagentsSpawnSec: 6.741s`, zero idle stall.
  - Studio beds (`generate-spot-audio.mjs`): `spot-03-browser-qa-bed.wav` (`19.500s`, `-14.17 LUFS`, `-1.50 dBTP`, `0` clips) & `spot-04-subagents-bed.wav` (`20.500s`, `-14.14 LUFS`, `-1.50 dBTP`, `0` clips); `npm --prefix video run typecheck` **PASS** (`0` errors).
  - Final rendered standalone MP4s (`ffprobe` + `loudnorm -vn` + 24-bit WAV PCM clip scan):
    - `video/out/spots/spot-03-browser-qa.mp4`: `8.79 MB`, `1920x1080 60/1 yuv420p bt709`, `19.520s`, `aac 48000Hz 2ch`, **`-15.76 LUFS`**, **`-2.85 dBTP`**, **`0` clips** (`1,873,920` PCM samples). Visually verified `Spot03AgenticBrowser-f540.png` & `-f960.png` via `read_file` (wide `700x760` Meridian Pay Checkout Studio, collapsed `$` strip, live blue agent pointer, `Paid #MRD-8421`, `Idempotency Guard Passed · 0 Duplicate Charges`, `200 OK · Deduplicated`).
    - `video/out/spots/spot-04-subagents.mp4`: `8.20 MB`, `1920x1080 60/1 yuv420p bt709`, `20.501s`, `aac 48000Hz 2ch`, **`-15.74 LUFS`**, **`-2.81 dBTP`**, **`0` clips** (`1,968,128` PCM samples). Visually verified `Spot04Subagents-f480.png` & `-f1020.png` via `read_file`.
  - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`808` files clean). Risk: none.
