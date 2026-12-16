---
name: ffmpeg-media-pipeline
description: "Trigger: ffmpeg, ffprobe, loudnorm, audio mastering, PCM clip scan, spot frames, video verification, AAC priming. Execute contract-driven local FFmpeg probing, mastering, clip checks, and visual frame extraction."
license: Apache-2.0
metadata:
  author: "matiasts4"
  version: "1.0"
---

## Activation Contract

Load whenever probing video/audio streams, encoding desktop captures, mastering WAV/AAC audio beds, checking loudness/clipping, measuring AAC priming offset, or extracting MP4 spot frames for visual QA.

## Hard Rules

- **Probe First, Never Guess**: Always inspect real stream geometry, codec, fps (CFR vs VFR), color space (`bt709`), pixel format (`yuv420p`), duration, and audio layout via `ffprobe -v error -show_format -show_streams -of json` before cutting, muxing, or reporting results.
- **Zero Windows Console Popups**: Every Node `execFile`/`spawn` invocation of `ffmpeg.exe`/`ffprobe.exe` MUST pass `windowsHide: true` and use bundled `video/node_modules/@remotion/compositor-win32-x64-msvc/{ffmpeg,ffprobe}.exe` when present.
- **Protect Originals**: Never overwrite source recordings in place; write derived outputs to temporary files and atomically rename (`tmp -> final`) only after exit code `0`.
- **Two-Pass Measured Linear `loudnorm`**: Master stereo 48 kHz beds via 2-pass EBU R128 `loudnorm` (`pass 1: print_format=json`, `pass 2: linear=true` with measured `I/TP/LRA/thresh/offset`) targeting `-14.0 LUFS` and `TP <= -1.0 dBTP` (or `-1.8 dBTP` on bed before SFX mixing so the final mux stays `<= -1.0 dBTP`).
- **Full PCM Zero-Clip Verification**: After final MP4 render, decode the complete audio track to 24-bit PCM WAV (`-vn -c:a pcm_s24le`) and scan 100% of samples to verify `0` clipped samples (`|sample| < 0.999`) alongside final `loudnorm` measurement.
- **Visual `Look:` Verification**: After any render or visual edit, extract key MP4 spot frames (`-ss <t> -frames:v 1`) covering transitions, mid-typing beats, focal zooms, and final fade-to-zero frame, and inspect every PNG via `read_file`.

## Decision Gates

| Need | Action |
|---|---|
| Capture encoding for Remotion `<OffthreadVideo>` | Encode CFR `60/1`, `yuv420p`, `bt709`, short keyframe interval `-g 30 -bf 0` for instant frame-accurate seeking. |
| Mastering musical bed WAV | Run 2-pass linear `loudnorm` (`I=-14.0:TP=-1.6:LRA=8.5`), then verify tail silence and band RMS balance. |
| Checking final MP4 audio sync | Measure AAC priming offset via cross-correlation or verify beat-aligned cue transients; compensate in `audioCues.ts`. |
| Verifying final MP4 delivery | Run `ffprobe` JSON + `loudnorm` pass-1 + 24-bit PCM full clip scan + extract and visually read spot frames. |

## Execution Steps

1. Resolve bundled `ffmpeg.exe` and `ffprobe.exe`; run `ffprobe` JSON on inputs to capture exact dimensions, frame counts, fps, and color tags.
2. Encode or process media using explicit color metadata (`-colorspace bt709 -color_primaries bt709 -color_trc bt709`) and `windowsHide: true`.
3. Master audio tracks via 2-pass linear `loudnorm` and verify `0` clipped samples on decoded 24-bit PCM.
4. Extract PNG spot frames from the final MP4 at critical timestamps (open, typing, zooms, transitions, tail) and visually inspect each via `read_file`.
5. Report exact measured numbers (`duration`, `nb_frames`, `widthxheight`, `fps`, `pix_fmt/color_space`, `LUFS`, `dBTP`, `LRA`, `clipped_samples`, and inspected frame list).

## Output Contract

Return exact `ffprobe` stream specs, `loudnorm` metrics (`input_i`, `input_tp`, `input_lra`), full PCM peak & clipped sample count (`0`), and the verified `Look:` PNG paths.

## References

- `video/scripts/generate-audio.mjs` — Bundled 2-pass `loudnorm` mastering helper.
- `video/scripts/render-video.mjs` — RAM-capped Remotion 4 `bt709` MP4 render script.
