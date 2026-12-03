# Kite Code Launch Trailer (`video/`)

Isolated Remotion 4 video workspace for Kite Code's product launch trailer (`1920x1080` @ 60fps + `1080x1920` vertical social cut).

## Architecture

- **Real Native Desktop Captures**: `scripts/capture-desktop.mjs` launches an isolated Kite Code Tauri + WebView2 desktop instance over Playwright CDP (`scripts/e2e/launch-desktop.mjs`) with seeded workspace diffs and scripted swarm runs — zero impact on local developer state or credentials.
- **Official Brand Assets**: `scripts/sync-assets.mjs` mirrors Kite's official monogram (`kite-symbol.svg`), agent/plugin logos, and dark wallpapers into `public/brand/`.
- **Procedural Soundscape**: `scripts/generate-audio.mjs` synthesizes a royalty-free stereo WAV score (`public/audio/trailer-score.wav`) synced to scene transitions, mode switcher clicks, terminal keystrokes, and the finale reveal.
- **Dual Compositions**:
  - `KiteTrailer` — `1920x1080` (16:9, 60fps, ~37.3s)
  - `KiteTrailerVertical` — `1080x1920` (9:16, 60fps, ~37.3s)

## Commands

Run from `video/`:

```powershell
# 1. Re-capture fresh 1440x900 native Tauri desktop views over CDP
npm run capture

# 2. Sync brand assets & regenerate procedural soundscape
npm run sync-assets
npm run audio

# 3. Preview interactively in Remotion Studio
npm run studio

# 4. Render 6 key still frames for visual QA
npm run bundle
npm run stills

# 5. Render final 1080p 60fps MP4 (and optional 9:16 vertical cut)
npm run render
npm run render:vertical
```
