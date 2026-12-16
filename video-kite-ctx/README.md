# kite-ctx HyperFrames Launch Film

Deterministic HTML/CSS/GSAP motion-graphics launch video for standalone `kite-ctx`, rendered with **HyperFrames** (`1920x1080 @ 30fps`, H.264 CRF 16 + AAC stereo audio).

Every metric displayed on screen is hydrated directly from the real verified release benchmark JSON (`scripts/benchmarks/kite-ctx-compare/results/latest.json`) — zero fabricated numbers.

## Workflow

```bash
# 1. Refresh real release benchmarks (5 alternating A/B trials)
node scripts/benchmarks/kite-ctx-compare/run.mjs --trials 5

# 2. Sync offline fonts, logos, audio cues, and latest benchmark JSON
npm --prefix video-kite-ctx run sync-data

# 3. Preview interactively in HyperFrames Studio
npm --prefix video-kite-ctx run preview

# 4. Capture 6 keyframe stills + contact sheet for visual review
npm --prefix video-kite-ctx run stills

# 5. Render deterministic 1080p MP4 + extract post-render spot frames
npm --prefix video-kite-ctx run render
```

## Scenes (45.0s)

1. **00.0s – 07.5s · The Context Tax**: Live token saturation drain across repeated file reads, verbose shell logs, raw JSON payloads, and multi-turn searches.
2. **07.5s – 16.0s · Host-Optimal Delivery**: One 13.7 MB zero-Tauri Rust binary wired with lowest token overhead per host (Tier 1 Native Plugins -> Tier 2 Lifecycle Hooks -> Tier 3 Compact MCP).
3. **16.0s – 25.0s · Engine Components**: Shell filters + lossless Auto-CCR (`<<ccr:HASH>>`), `1/N` batch tools & read dedup, MCP proxy + 60m quiet-window tool pruning, zero-LLM env facts & adaptive loop guard.
4. **25.0s – 34.0s · Real Release Benchmarks**: Animated before/after bars and 4-workload deterministic replay (`-89.5%` effective tokens & USD, `residual === 0`).
5. **34.0s – 40.0s · Honest Comparison**: Architectural matrix vs single-purpose categories including the transparent v0.2 wire-proxy roadmap.
6. **40.0s – 45.0s · Install in One Command**: Multi-channel installation (`install.sh`, `install.ps1`, Homebrew, npm, Claude Plugin) and `kite-ctx setup`.
