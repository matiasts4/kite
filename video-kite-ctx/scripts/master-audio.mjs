#!/usr/bin/env node
/**
 * Synthesizes and 2-pass `loudnorm`-masters a calm, refined minimal dark-ambient
 * stereo musical bed (`48 kHz`, `48.0s`) specifically calibrated for the `kite-ctx`
 * terminal & thread simulation film so music supports the visuals softly without
 * overpowering subtle keyboard typing and mechanical Foley cues.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(VIDEO_ROOT, 'assets', 'audio');
const RAW_WAV = path.join(AUDIO_DIR, 'ambient-bed-v2.raw.wav');
const FINAL_WAV = path.join(AUDIO_DIR, 'ambient-bed-v2.wav');

const ffmpegBin = require('ffmpeg-static');
const SAMPLE_RATE = 48000;
const DURATION_SEC = 48.0;
const TOTAL_SAMPLES = Math.floor(SAMPLE_RATE * DURATION_SEC);
const TWO_PI = Math.PI * 2;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// Gentle D minor 9 -> Bb maj7 -> F maj7 -> C add9 harmonic progression (4-second warm swells)
const CHORDS = [
  [73.42, 146.83, 220.0, 261.63, 329.63], // Dm9
  [58.27, 116.54, 174.61, 220.0, 293.66], // Bbmaj7
  [87.31, 174.61, 220.0, 261.63, 329.63], // Fmaj7
  [65.41, 130.81, 196.0, 246.94, 293.66], // Cmaj9
];

function writeWav16Stereo(filePath, left, right) {
  const numFrames = left.length;
  const dataBytes = numFrames * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numFrames; i += 1) {
    const l = Math.round(clamp(left[i], -0.98, 0.98) * 32767);
    const r = Math.round(clamp(right[i], -0.98, 0.98) * 32767);
    buf.writeInt16LE(l, 44 + i * 4);
    buf.writeInt16LE(r, 44 + i * 4 + 2);
  }
  fs.writeFileSync(filePath, buf);
}

function synthesizeAmbientBed() {
  const left = new Float32Array(TOTAL_SAMPLES);
  const right = new Float32Array(TOTAL_SAMPLES);

  // One-pole low-pass state for silky warm pad texture
  let lpL = 0;
  let lpR = 0;
  const lpAlpha = 0.095; // gentle warmth, no harsh upper-mid buzz

  // Subtle clock pulse at 105 BPM (quarter note = 0.5714s)
  const beatSec = 60 / 105;

  for (let i = 0; i < TOTAL_SAMPLES; i += 1) {
    const t = i / SAMPLE_RATE;

    // Master envelope: smooth 1.8s fade in, gentle dynamic dip during split-race detail,
    // calm lift on benchmark reveal, silky 3.2s fade out to pure silence
    const fadeIn = smoothstep(0.0, 1.8, t);
    const fadeOut = 1.0 - smoothstep(44.6, 47.7, t);
    const actLift =
      0.86 +
      0.14 * smoothstep(17.5, 19.5, t) * (1 - 0.12 * smoothstep(32.0, 33.5, t)) +
      0.1 * smoothstep(33.0, 35.0, t) * (1 - smoothstep(41.5, 43.0, t));
    const env = fadeIn * fadeOut * actLift;

    // Crossfaded chord index every 6.0s
    const chordDur = 6.0;
    const pos = t / chordDur;
    const idxA = Math.floor(pos) % CHORDS.length;
    const idxB = (idxA + 1) % CHORDS.length;
    const frac = pos - Math.floor(pos);
    const xfade = smoothstep(0.84, 1.0, frac);

    let padL = 0;
    let padR = 0;
    for (let v = 0; v < 5; v += 1) {
      const fA = CHORDS[idxA][v];
      const fB = CHORDS[idxB][v];
      const weight = v === 0 ? 0.22 : v === 1 ? 0.16 : 0.11;
      // Gentle stereo detune (+/- 0.28 Hz) for wide cinematic studio air
      const det = (v - 2) * 0.14;
      const sA_L = Math.sin(TWO_PI * (fA - det) * t) + 0.18 * Math.sin(TWO_PI * (fA * 2) * t);
      const sA_R = Math.sin(TWO_PI * (fA + det) * t) + 0.18 * Math.sin(TWO_PI * (fA * 2) * t);
      const sB_L = Math.sin(TWO_PI * (fB - det) * t) + 0.18 * Math.sin(TWO_PI * (fB * 2) * t);
      const sB_R = Math.sin(TWO_PI * (fB + det) * t) + 0.18 * Math.sin(TWO_PI * (fB * 2) * t);
      padL += weight * ((1 - xfade) * sA_L + xfade * sB_L);
      padR += weight * ((1 - xfade) * sA_R + xfade * sB_R);
    }

    // Slow breathing LFO (0.12 Hz)
    const breath = 0.84 + 0.16 * Math.sin(TWO_PI * 0.12 * t);
    padL *= breath;
    padR *= breath;

    // Soft plucked harmonic pulse on gentle half-bar ticks (audible after Act 2 setup at 10.5s)
    const pulseGate = smoothstep(10.0, 12.0, t) * (1.0 - smoothstep(42.5, 44.5, t));
    const beatPhase = (t % (beatSec * 2)) / (beatSec * 2);
    const pluckEnv = Math.exp(-beatPhase * 16.0) * pulseGate * 0.09;
    const pluckFreq = CHORDS[idxA][3];
    const pluck = Math.sin(TWO_PI * pluckFreq * t) * pluckEnv;

    const rawL = (padL + pluck * 0.9) * env * 0.32;
    const rawR = (padR + pluck * 1.1) * env * 0.32;

    lpL += lpAlpha * (rawL - lpL);
    lpR += lpAlpha * (rawR - lpR);
    left[i] = lpL;
    right[i] = lpR;
  }

  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  writeWav16Stereo(RAW_WAV, left, right);
}

function twoPassLoudnorm() {
  // Target a calm, refined background bed (-24.5 LUFS, TP -4.0 dBTP)
  const target = 'I=-24.5:TP=-4.0:LRA=7.0';
  const pass1 = spawnSync(
    ffmpegBin,
    [
      '-hide_banner',
      '-i',
      RAW_WAV,
      '-af',
      `highpass=f=38,lowpass=f=4200,loudnorm=${target}:print_format=json`,
      '-f',
      'null',
      process.platform === 'win32' ? 'NUL' : '/dev/null',
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  const stderr = pass1.stderr || '';
  const jsonMatch = stderr.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error(`loudnorm pass-1 failed to parse JSON:\n${stderr}`);
  }
  const m = JSON.parse(jsonMatch[0]);

  const tmpFinal = path.join(AUDIO_DIR, 'ambient-bed-v2.tmp.wav');
  const pass2 = spawnSync(
    ffmpegBin,
    [
      '-y',
      '-hide_banner',
      '-i',
      RAW_WAV,
      '-af',
      `highpass=f=38,lowpass=f=4200,loudnorm=${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      tmpFinal,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  if (pass2.status !== 0) {
    throw new Error(`loudnorm pass-2 failed:\n${pass2.stderr}`);
  }
  fs.renameSync(tmpFinal, FINAL_WAV);
  fs.rmSync(RAW_WAV, { force: true });

  // Verify final mastered bed loudness
  const verify = spawnSync(
    ffmpegBin,
    ['-hide_banner', '-i', FINAL_WAV, '-af', 'loudnorm=I=-24.5:TP=-4.0:LRA=7.0:print_format=json', '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null'],
    { encoding: 'utf8', windowsHide: true },
  );
  const vMatch = (verify.stderr || '').match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  const vm = vMatch ? JSON.parse(vMatch[0]) : {};
  console.log(
    `Mastered calm ambient bed -> ${FINAL_WAV} (LUFS=${vm.input_i}, TP=${vm.input_tp} dBTP, LRA=${vm.input_lra})`,
  );
}

synthesizeAmbientBed();
twoPassLoudnorm();
