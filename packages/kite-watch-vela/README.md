# `@kite/watch-vela`

Standalone Xiaomi Watch S4 (`M2425W1`, `466x466` round AMOLED, HyperOS 2 / Xiaomi Vela, `designWidth: 233`) QuickApp companion package and drop-in Android bridge kit for Kite.

## Commands

```bash
# Copy Pack sprites from ../../public/assets/pixelfx/chars/ + generate spriteManifest.js
npm --prefix packages/kite-watch-vela run pack:sprites

# Build full (.rpk) and minimal T1 smoke-probe (.rpk) + build-manifest.json
npm --prefix packages/kite-watch-vela run build:rpk

# Build only the minimal T1 smoke-probe .rpk
npm --prefix packages/kite-watch-vela run build:smoke

# Run built-in Node test suite (zero external dependencies)
npm --prefix packages/kite-watch-vela test
```

## Outputs

- `dist/kite-watch-s4.rpk`: Full QuickApp (`pages/index`, `pages/approvals`, `pages/voice`, `pages/smoke`, `KWC1` protocol, store, and packed Pack sprites).
- `dist/kite-watch-s4-smoke.rpk`: Minimal T1 hardware smoke probe launching directly into `pages/smoke` with 1 Pack sprite and `Ping`/`Pong`.
- `dist/build-manifest.json`: Version, SHA-256 checksums, exact byte sizes, and sprite counts.

Both `.rpk` bundles enforce a hard `< 512000` byte (500 KB) ceiling.
