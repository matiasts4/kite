# kite-ctx Launch Film (HyperFrames v2)

Deterministic 1920x1080 @ 30fps (`48.0s`) HTML/CSS/GSAP launch video built with [HyperFrames](https://github.com/heygen-com/hyperframes) using modular nested sub-compositions (`compositions/act1-*.html` through `act5-*.html`), simulated live terminal and coding-agent thread flows, a soft 2-pass `loudnorm`-mastered ambient musical bed (`-24.5 LUFS` source, gentle `~-27.8 LUFS` final mix), restrained mechanical Foley, and real release benchmark telemetry hydrated directly from [`scripts/benchmarks/kite-ctx-compare/results/latest.json`](../scripts/benchmarks/kite-ctx-compare/results/latest.json).

## Modular Act Structure (`48.0s`)

| Act | Time | Composition | Live Demonstration |
| :--- | :--- | :--- | :--- |
| 1 | `0.0s – 10.5s` | `compositions/act1-pain.html` | Live unoptimized Claude Code thread + scrolling raw stdout terminal, context saturation surge, KV-cache drop, and compaction alert |
| 2 | `10.5s – 18.0s` | `compositions/act2-switch.html` | Standalone terminal typing `kite-ctx setup --mode optimal` and streaming Tier 1 Plugins, Tier 2 Hooks, and Tier 3 Core MCP wiring |
| 3 | `18.0s – 32.5s` | `compositions/act3-split-race.html` | Split-screen live race (**Vanilla** vs **+ kite-ctx**) with top VS scoreboard, live `<<ccr:HASH>>` lossless FTS5 drawer expansion, read dedup (`33 tok`), 1/N batch search, and `SmartCrusher` |
| 4 | `32.5s – 41.5s` | `compositions/act4-proof.html` | Release benchmark telemetry inspector hydrated from 5-trial A/B runs (`-99.8%` to `-68.3%`), 4-workload replay (`-89.5%`, `$87.54 -> $9.17`), and honest `v0.2` wire-proxy roadmap |
| 5 | `41.5s – 48.0s` | `compositions/act5-outro.html` | Live standalone install terminal (`install.sh` + `kite-ctx setup` + `bench-replay`), multi-channel install cards, Kite lockup, and clean fade to studio ground |

## Reproducible Pipeline

```bash
cd video-kite-ctx
npm run sync-data   # Sync benchmark-data.js, offline Geist/JetBrains Mono fonts, logos, and Foley WAVs
npm run audio       # Synthesize & 2-pass loudnorm master assets/audio/ambient-bed-v2.wav
npm run lint        # Static HyperFrames timeline & media contract validation
npm run check       # Headless layout, contrast, and motion audit
npm run stills      # Render 8 keyframe PNGs + contact sheet into out/stills/
npm run render      # Encode out/kite-ctx-launch.mp4 + ffprobe + loudnorm + 24-bit PCM zero-clip scan + spot frames
```
