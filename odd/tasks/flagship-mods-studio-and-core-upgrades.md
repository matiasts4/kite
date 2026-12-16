# Flagship Studio Mods Wave 2, Living KiteVerse & High-ROI Core Upgrades (Phase 4)

Objective: Complete the gallery transformation with Wave 2 domain-native Mods (`Interactive Docs & Guided Tour`, `Usage Insights & Cache Radar`, `Database Explorer`, `Services & Process Hub`, and rebuilt living `KiteVerse Studio + 72px Ambient Strip`), retire remaining low-ROI filler mods (`focus-timer`, `prompt-deck`, `scratchpad`), and ship high-ROI Core Kite upgrades (Zero-LLM Auto-Title, Back/Forward navigation history, Click-to-Focus OS notifications, Session Revive/Fork, Global OmniSearch, and 36fps gRPC Android streaming).
Branch: feat/linux-port-and-remote-nodes.
Status: planned (depends on `odd/tasks/unified-extension-platform-v3.md`).
Module: mods-gallery-wave-2-and-core.
Scope Tier: Tier 3.
Risk: item 2 (local DB query safety & read-only toggle, session revive process hygiene), item 3 (core IPC/navigation contracts & mod retirement), item 5 (Android gRPC stream & background process cleanup), item 6 (Tier 3 gate & live previews).
Test runner: `npm run verify:gate`, `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`.
Agent Impact: none — targets user-facing developer instruments, visual observatory, and workspace navigation/streaming UX without changing agent MCP schemas, prompt compilation, autonomy policies, routines, ESTOP, or core agent skills.

## Specs

- **S1 — Interactive Docs & Guided Code Tour (`interactive-docs`, replaces `scratchpad`)**: Floating `ModOverlayHost` (`Cmd+Shift+M`) & dock formatted Markdown/Mermaid/Math viewer with **double-click inline block editing** (agent-conflict protected) + agent-driven highlights/notes + **stop-by-stop Guided Code Tour** of branch/PR/commit diffs.
- **S2 — Usage Insights & Cache Radar (`usage-insights`, upgrades `context-radar`)**: 53-week local token activity heatmap, 26-week stacked model chart, pace-ticked quota bars, model cost/delta leaderboard, and compact `titlebar.pill` with prompt-cache expiry (`exp.`) + 1-click `Clear + Recap`.
- **S3 — Database Explorer (`database-explorer`) & Services Process Hub (`services-hub`, merges `scripts-runner` + `local-ports-watcher`)**: Auto-discovered local SQLite/Postgres/DuckDB schema/table/query grid + `mprocs`-style live service runner (start/stop/restart/inline logs/exit codes/ports with hover-only actions).
- **S4 — Living KiteVerse Studio + 72px Ambient Companion Strip (`kite-verse` v3)**: Full visual rebuild into a tiled pixel engineering studio (desks, monitors, server rack LEDs, **Coordinators at desks with Subagents as interns on stools graduating on completion**, 7-slot escalation states `working|blocked|waiting|done|idle|snooze|urge`, search dimming to 14%) plus optional **72px ambient bottom strip** with walking/sleeping PixelFX sprites and collision-free priority nameplates.
- **S5 — High-ROI Core Kite Upgrades & Filler Retirement**: Retire `focus-timer` and `prompt-deck` (fold quick macros into native composer); ship Core **Zero-LLM Auto-Title**, **Back/Forward Navigation History (`Alt+←/→`)**, **Click-to-Focus OS Notifications**, **Session Crash Revive & Conversation Fork**, **Cross-Workspace OmniSearch (`Ctrl+Shift+F`)**, and **36fps gRPC `EmulatorController/streamScreenshot`** in `kite-android` Device Hub.

## Tasks

- [ ] **T1** (`S1`, Risk: `item 3`): Build `Interactive Docs & Guided Code Tour` mod over `ModOverlayHost`.
- [ ] **T2** (`S2`, Risk: `item 3`): Build `Usage Insights & Cache Radar` dashboard & `titlebar.pill` prompt-cache countdown.
- [ ] **T3** (`S3`, Risk: `item 2 & 3`): Build `Database Explorer` (read-only safe default + Rust SQLite/Postgres probe) and unified `Services & Process Hub`.
- [ ] **T4** (`S4`, Risk: `item 3`): Rebuild living `KiteVerse Studio` + 72px `Ambient Companion Strip`.
- [ ] **T5** (`S5`, Risk: `item 3 & 5`): Land Core Kite upgrades (Auto-Title, Back/Forward, Click-to-Focus OS alerts, Session Revive/Fork, OmniSearch, 36fps gRPC Android stream) and retire filler mods cleanly.
- [ ] **T6** (`S1-S5`, Risk: `item 6`): Full preview regeneration, offline catalog sync, Tier 3 gate, and Sentinel audit.

## Log

- **L1 (2026-12-16 — Queued as Phase 4 of 4-ODD Platform Restructuring Program)**: Created clean-room Phase 4 ODD queued behind Phase 1 foundation.
