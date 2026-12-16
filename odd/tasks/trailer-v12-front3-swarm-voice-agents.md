# Launch Film v12 — Front 3 (Wave 3): Spot 05 (Swarm), Spot 06 (Argos Voice) & Spot 07 (Agents Hub)

Objective: Build and verify standalone, unhurried Launch Film v12 Wave 3 spots — **Spot 05 (`KiteSwarm La Manada`)**, **Spot 06 (`Argos Voice & Character Packs v1.2`)**, and **Spot 07 (`Autonomous Agents & Campaigns`)** — pairing the unified `EditorialStageCard` bridges with uncropped `DesktopSpotFrame` captures and synchronized 90 BPM studio audio.
Shared Sync Contract: `odd/tasks/trailer-v12-front1-core-and-show.md#shared-v12-sync-contract`.
Parent Index: `odd/tasks/product-launch-trailer.md`.
Branch: `feat/linux-port-and-remote-nodes` (`video/**`, `odd/tasks/trailer-v12-front3-swarm-voice-agents.md`).
Agent Impact: none — isolated inside `video/` and `odd/tasks/`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **F3-S1 — Spot 05: KiteSwarm `La Manada` (`SwarmBridgeHero` + Unhurried Desktop Capture)**:
  - Behavior: Weighted `EditorialStageCard` `SwarmBridgeHero` intro (`240f` / `4.00s`) transitioning smoothly into an unhurried `v0.1.136` `/kite-swarm` capture (`Overview` -> `Pack Field` -> `Constellation`, real cross-provider `@mention` handoffs, `DesktopSpotFrame` `16:10` uncropped bezel) + bespoke mastered studio bed.
- **F3-S2 — Spot 06: Argos Voice & Character Packs v1.2.0 (`420f` / `7.00s`)**:
  - Behavior: Standalone unhurried `7.00s` showcase built on `EditorialStageCard` `ArgosVoiceStage` giving each Voice Mode phase (`Listening` -> `Surge / Cast` -> `Speaking`) `~2.3s` of calm breathing room with real bundled PixelFX v1.2.0 sprites & depth-layered phase auras + bespoke `7.00s` studio bed.
- **F3-S3 — Spot 07: Autonomous Agents & Campaigns (`AgentsBridgeHero` + Unhurried Agents Hub Capture)**:
  - Behavior: Weighted `EditorialStageCard` `AgentsBridgeHero` intro (`240f` / `4.00s`) transitioning into an unhurried `v0.1.136` `Project Guardian` Release Gate Audit + populated Control Panel Work Items (`DesktopSpotFrame` uncropped bezel) + bespoke mastered studio bed.

## Tasks

- [x] **F3-T1** (`F3-S1`–`F3-S3`, Risk: `none`, route: `delegated`): Capture unhurried high-FPS `1.25x` (`1800x1124`) `spot-05-swarm.mp4` (`86.15 activeFps`) and `spot-07-agents.mp4` (`85.17 activeFps`) (`60/1` CFR, `bt709`, rAF typing `2.57–2.59s`, causal pacing, zero dead stalls).
- [x] **F3-T2** (`F3-S1`–`F3-S3`, Risk: `none`, route: `delegated`): Build standalone compositions `Spot05SwarmLaManada` (`1560f` / `26.00s`), `Spot06ArgosVoicePacks` (`420f` / `7.00s`), and `Spot07AgentsCampaigns` (`1290f` / `21.50s`) on `EditorialStageCard` + `BridgeToDesktopSpot` + `DesktopSpotFrame`, plus cross-wave harmonic `90 BPM` D major / B minor mastered studio audio beds (`-14.00 LUFS`, `0` clips).
- [x] **F3-T3** (`F3-S1`–`F3-S3`, Risk: `none`, route: `inline`): Render, verify (`ffprobe`/`loudnorm`/24-bit PCM 0-clip/`read_file` visual QA/sanitizer), and publish unified Wave 3 review board (`Spots 01–07`) in RightDock `Show` for builder approval.

## Log

- **L1 (2026-12-15)**: Created Front 3 ODD for Wave 3 (`Spots 05–07`), scheduled after Wave 2 approval.
- **L2 (2026-12-15 — Verification Evidence, `F3-T1`–`F3-T3`)**:
  - High-FPS `1.25x` (`1800x1124`) + `rAF` typing captures (`60/1` CFR, `yuv420p/bt709`):
    - `spot-05-swarm.mp4`: Eliminated 25s worker-exit wait so live tour begins immediately once all 4 wolves populate (`Overview` -> `Pack Field Open` -> `Hex` -> `Orbital Mentions` hover `@hunter`) -> `22.37s` (`liveSec: 21.96s`), **`86.15 activeFps`**, typing `0.802s -> 3.368s` (**`2.57s`**), `swarmOpenedSec: 7.215s`, zero duplicate text.
    - `spot-07-agents.mp4`: Seeded `Project Guardian` pre-reload (`Needs you 1`, zero `"Needs setup"` banner) -> `17.80s` (`liveSec: 17.50s`), **`85.17 activeFps`**, `guardianOpenedSec: 2.534s`, typing `4.489s -> 7.076s` (**`2.59s`**), populated Release Gate Audit + Inbox `Approve schema v2` card.
  - Remotion & cross-wave `90 BPM` D major / B minor audio (`generate-spot-audio.mjs` + `spotAudio.ts`):
    - `spot-05-swarm-bed.wav` (`26.000s`, `-14.00 LUFS`, `-1.92 dBTP`, `0` clips, `-76.61 dBFS` tail)
    - `spot-06-argos-voice-bed.wav` (`7.000s`, `-14.00 LUFS`, `-2.87 dBTP`, `0` clips, `-76.82 dBFS` tail)
    - `spot-07-agents-bed.wav` (`21.500s`, `-14.00 LUFS`, `-2.47 dBTP`, `0` clips, `-79.36 dBFS` tail)
    - `npm --prefix video run typecheck`: **PASS** (`0` errors).
  - Final rendered standalone MP4s (`ffprobe` + `loudnorm -vn` + 24-bit WAV PCM clip scan):
    - `video/out/spots/spot-05-swarm.mp4`: `11.20 MB`, `1920x1080 60/1 yuv420p bt709`, `26.005s`, `aac 48000Hz 2ch`, **`-15.49 LUFS`**, **`-3.89 dBTP`**, **`0` clips** (`2,496,512` PCM samples). Visually verified `Spot05SwarmLaManada-f120.png` & `-f1320.png` via `read_file`.
    - `video/out/spots/spot-06-argos-voice.mp4`: `2.26 MB`, `1920x1080 60/1 yuv420p bt709`, `7.019s`, `aac 48000Hz 2ch`, **`-15.10 LUFS`**, **`-3.90 dBTP`**, **`0` clips** (`673,792` PCM samples). Visually verified all 3 phases (`Spot06ArgosVoicePacks-f80.png` Listening, `-f200.png` Surge/Cast, `-f340.png` Character Packs v1.2) via `read_file`.
    - `video/out/spots/spot-07-agents.mp4`: `10.33 MB`, `1920x1080 60/1 yuv420p bt709`, `21.504s`, `aac 48000Hz 2ch`, **`-15.49 LUFS`**, **`-3.63 dBTP`**, **`0` clips** (`2,064,384` PCM samples). Visually verified `Spot07AgentsCampaigns-f120.png` & `-f1080.png` via `read_file`.
  - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`808` files clean). Published unified Wave 3 (`Spots 01–07`) review board in RightDock `Show` (`pane: trailer-v12-wave3`). Risk: none.
- **L3 (2026-12-15 — La Manada PixelFX Icon Parity Fix)**:
  > "Okey, la verdad es que la mayoría me gustaron. Em Hay unos, por ejemplo, La Manada, hay que actualizar sus íconos. En los componentes que creaste, bueno, básicamente porque se supone que los habíamos cambiado. O bueno, ¿los cambiamos realmente? Entonces tiene que tener como relación entre lo que se muestra con lo que realmente se está utilizando detrás."
  - Verified directly in `src/lib/pixelfx/kiteCharactersManifest.generated.ts`, `src/lib/pixelfx/kitePixelFxManifest.generated.ts`, and `src/components/AgentAvatar.tsx`: real Kite Code Swarm (`La Manada`) now uses animated `48x48` 8-frame PixelFX v2 sprite strips (`public/assets/pixelfx/chars/{coordinator,tracker,hunter,sentinel,arctic}-working.png`) + `64x64` depth-layered auras (`pack-working/idle-{back,front}.png`), while `SwarmBridgeHero.tsx` was still rendering legacy painted busts (`argos-pack-*.png`).
  - Updated `video/scripts/sync-assets.mjs` (`35` synced PixelFX strips), `video/src/config.ts` (`SWARM_PACK_MEDALLIONS` -> all 5 live Pack archetypes `Alpha`, `Tracker`, `Hunter`, `Sentinel`, `Scout`), and `video/src/components/SwarmBridgeHero.tsx` (`PackPixelStrip` animated 8fps sprites + depth-layered back/front auras matching `ArgosVoiceStage` and the live desktop Swarm board 1:1).
  - Re-verified `npm --prefix video run typecheck` (`0` errors), visually verified `design-system-bridges.png` & `Spot05SwarmLaManada-f160.png` via `read_file`, re-rendered `video/out/spots/spot-05-swarm.mp4` (`11.29 MB`, `1920x1080 60/1 yuv420p bt709`, `26.005s`, `-15.49 LUFS`, `-3.89 dBTP`, `0` clips across `2,496,512` PCM samples), and verified `node .kite/sanitizer/audit-references.mjs --check` (`840` files clean). Updated `Show` (`trailer-v12-wave3`). Risk: none.
