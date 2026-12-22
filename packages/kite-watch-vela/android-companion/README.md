# Android Companion Bridge Kit (`M2425W1`)

Drop-in bridge modules connecting `KiteWatch.rpk` (Xiaomi Watch S4, `466x466`, HyperOS 2 / Xiaomi Vela) to `../kite-mobile` (Android) and Kite's `kite-remote/v1` gateway.

## Contents

| File | Purpose |
| :--- | :--- |
| `src/watchBridgeController.mjs` | Pure ES module translating `watch.digest` -> `KWC1` deltas, dispatching `voice.dictate`, `voice.call.start`, idempotent `approval.decide` (`POST /api/v1/approvals/:id/decide`), `estop.activate` (`system.estop.activate`), and `ping` -> `pong`. |
| `src/voiceScoStateMachine.mjs` | Pure ES module managing Android BT HFP/SCO 16 kHz mono PCM16 lifecycles for `Hablar` and `Llamar` with guaranteed SCO release on error or BT disconnect. |
| `android/KiteWatchInterconnectModule.kt` | Kotlin NativeModule for `@system.interconnect` broker delivery with a `WatchTransportAdapter` seam for future RFCOMM SPP V2 fallback. |
| `android/KiteWatchVoiceAudioModule.kt` | Kotlin NativeModule implementing `MODE_IN_COMMUNICATION`, `TYPE_BLUETOOTH_SCO`, 16 kHz mono PCM16 `AudioRecord`, and `androidx.core:core-telecom` detection. |
| `android/KiteWatchCallRedirectionService.kt` | Optional zero-sideload Favorite Contact fallback (`*54831` Call, `*54832` Dictate). |
| `plugins/withKiteWatchBridge.js` | Expo Config Plugin registering `BLUETOOTH_CONNECT`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `MANAGE_OWN_CALLS`, and `KiteWatchCallRedirectionService`. |

## Integration into `../kite-mobile`

1. Copy or alias `src/watchBridgeController.mjs` and `src/voiceScoStateMachine.mjs` into `../kite-mobile`.
2. Copy the Kotlin files under `android/app/src/main/java/com/kite/mobile/watch/` and register `KiteWatchInterconnectModule` and `KiteWatchVoiceAudioModule` in your React Native `ReactPackage`.
3. Add `./plugins/withKiteWatchBridge` to `app.config.js` plugins and rebuild Android dev client.
4. Ensure `KiteWatch.rpk` and the Android APK share the same `package` signing identity for `@system.interconnect`.

## T1 Hardware Smoke-Probe Runbook (`M2425W1`)

1. Build bundles:
   ```bash
   npm --prefix packages/kite-watch-vela run build:rpk
   ```
   Verify `dist/kite-watch-s4-smoke.rpk` and `dist/kite-watch-s4.rpk` are both `< 512000` bytes.
2. Sideload `dist/kite-watch-s4-smoke.rpk` onto the Xiaomi Watch S4 (`M2425W1`) with the matching keystore signature.
3. Open **Kite S4 Probe** on the watch and verify:
   - One Pack sprite renders cleanly inside the circular bezel safe zone (`>= 53px` physical inset).
   - `Link:` shows `connected` (or `interconnect_unavailable` diagnostic if firmware blocks `@system.interconnect`).
4. Tap **Ping** and confirm `Pong RTT:` displays a numeric value in ms.
5. Decision gate:
   - **Pass (`Pong` received):** Proceed with full `dist/kite-watch-s4.rpk` roster, voice, and approval flows.
   - **Blocked (`interconnect_unavailable`):** Pivot the `WatchTransportAdapter` implementation to direct Bluetooth RFCOMM SPP V2 + `AuthKey`.
   - **Sideload blocked:** Enable `KiteWatchCallRedirectionService` and configure Favorite Contacts `*54831` (`Llamar`) and `*54832` (`Hablar`).
