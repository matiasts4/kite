# Launch Film v12 — Front 4 (Wave 4 & Master): Spot 08 (Code/Diffs), Spot 09 (Closing) & Master Assembly

Objective: Build and verify standalone Launch Film v12 **Spot 08 (`Mode Switch + Code Mode & Live Diffs`)** and **Spot 09 (`Unified Closing`)**, then assemble the complete approved spots (`Spot 01`–`Spot 09`) into the final master `video/out/kite-trailer-1080p.mp4` with unified transitions, continuous mastered audio, and full release QA.
Shared Sync Contract: `odd/tasks/trailer-v12-front1-core-and-show.md#shared-v12-sync-contract`.
Parent Index: `odd/tasks/product-launch-trailer.md`.
Branch: `feat/linux-port-and-remote-nodes` (`video/**`, `odd/tasks/trailer-v12-front4-code-closing-master.md`).
Agent Impact: none — isolated inside `video/` and `odd/tasks/`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **F4-S1 — Spot 08: Protected `Code | Thread` Mode Switch + Real `agy.exe` Code Mode & Live Diffs**:
  - Behavior: Weighted `ModePillHero` (`240f` / `4.00s`, preserving exact `32px` track / `26px` thumb / `9999px` radius geometry) transitioning smoothly into an unhurried `v0.1.136` real `agy.exe` Code Mode + side-by-side `Diffs` capture (`DesktopSpotFrame` uncropped `16:10` bezel, clean email-free header, cursor parked off code) + bespoke studio audio bed.
- **F4-S2 — Spot 09: Unified Ecosystem & Brand Closing (`480f` / `8.00s`)**:
  - Behavior: Harmonized warm-obsidian closing aligned with `EditorialStageCard` grammar (`8+8` symmetrical Ecosystem Matrix + Local & Remote Nodes rail -> weighted morph into `512px` Argos squircle + `Kite Code` lockup + clean fade-to-zero tail) + bespoke studio closing bed.
- **F4-S3 — Final Launch Film v12 Master Assembly (`video/out/kite-trailer-1080p.mp4`)**:
  - Behavior: Assemble all builder-approved spots (`Spot 01`–`Spot 09`) into `KiteTrailer` with silky S-curve transitions (`<= 1` decoder per frame), continuous 90 BPM mastered studio score + synced Foley (`-14.0 LUFS / <= -1.0 dBTP`, `0` clips), strictly RAM-capped render, full `ffprobe` + `loudnorm` + 24-bit PCM clip scan + spot-frame visual QA + `audit-references.mjs --check`.

## Tasks

- [ ] **F4-T1** (`F4-S1`, `F4-S2`, Risk: `none`, route: `delegated`): Capture unhurried `spot-08-code-diffs.mp4`, build standalone `Spot08CodeModeDiffs` and `Spot09UnifiedClosing` compositions + bespoke mastered audio beds, render, verify, and publish Wave 4 review board in RightDock `Show`.
- [ ] **F4-T2** (`F4-S3`, Risk: `none`, route: `inline`): Once all 9 spots are builder-approved, assemble final `KiteTrailer` master (`video/out/kite-trailer-1080p.mp4`), run full technical + visual + clean-room release verification, and close all Launch Film v12 ODDs.

## Log

- **L1 (2026-12-15)**: Created Front 4 ODD for Wave 4 (`Spots 08–09`) and final v12 master assembly, scheduled after Wave 3 approval.
