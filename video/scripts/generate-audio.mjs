import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(VIDEO_ROOT, 'public', 'audio');
const SFX_DIR = path.join(AUDIO_DIR, 'sfx');
const BED_OUT_PATH = path.join(AUDIO_DIR, 'v10-score-bed.wav');
const CUSTOM_BED_PATH = path.join(AUDIO_DIR, 'custom-bed.wav');
const LEGACY_BED_PATHS = [
  path.join(AUDIO_DIR, 'v9-score-bed.wav'),
  path.join(AUDIO_DIR, 'v8-score-bed.wav'),
  path.join(AUDIO_DIR, 'v7-score-bed.wav'),
  path.join(AUDIO_DIR, 'v6-score-bed.wav'),
  path.join(AUDIO_DIR, 'v5-score-bed.wav'),
  path.join(AUDIO_DIR, 'trailer-score.wav'),
];

const COMPOSITOR_DIR = path.join(
  VIDEO_ROOT,
  'node_modules',
  '@remotion',
  'compositor-win32-x64-msvc',
);
const FFMPEG_EXE = path.join(COMPOSITOR_DIR, 'ffmpeg.exe');

const SAMPLE_RATE = 48000;
const BPM = 100;
const BEAT_SEC = 60 / BPM; // 0.600s (36 exact frames @ 60fps)
const BAR_SEC = BEAT_SEC * 4; // 2.400s (144 exact frames @ 60fps)
const TOTAL_BARS = 42; // 100.80s (6048 exact frames @ 60fps)
const DURATION_SEC = 101.2; // 42 bars + 0.40s safety tail
const NUM_SAMPLES = Math.floor(SAMPLE_RATE * DURATION_SEC);
const TWO_PI = Math.PI * 2;

// ============================================================================
// Core Math, PRNG, Band-Limited Oscillators & Zero-Allocation Studio Filters
// ============================================================================

function clamp(x, min, max) {
  return x < min ? min : x > max ? max : x;
}

function smoothstep(edge0, edge1, x) {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

function polyBlep(t, dt) {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/**
 * Unconditionally stable Cytomic Topology-Preserving Transform (TPT) SVF.
 */
function createCytomicSvf() {
  let ic1eq = 0;
  let ic2eq = 0;
  let lastFc = -1;
  let lastQ = -1;
  let k = 0;
  let a1 = 0;
  let a2 = 0;
  let a3 = 0;

  function updateCoeffs(cutoffHz, q) {
    const fc = clamp(cutoffHz, 20, SAMPLE_RATE * 0.46);
    if (Math.abs(fc - lastFc) > 0.25 || q !== lastQ) {
      lastFc = fc;
      lastQ = q;
      const g = Math.tan((Math.PI * fc) / SAMPLE_RATE);
      k = 1 / Math.max(0.35, q);
      a1 = 1 / (1 + g * (g + k));
      a2 = g * a1;
      a3 = g * a2;
    }
  }

  return {
    lp(input, cutoffHz, q = 0.707) {
      updateCoeffs(cutoffHz, q);
      const v3 = input - ic2eq;
      const v1 = a1 * ic1eq + a2 * v3;
      const v2 = ic2eq + a2 * ic1eq + a3 * v3;
      ic1eq = 2 * v1 - ic1eq;
      ic2eq = 2 * v2 - ic2eq;
      return v2;
    },
    bp(input, cutoffHz, q = 0.707) {
      updateCoeffs(cutoffHz, q);
      const v3 = input - ic2eq;
      const v1 = a1 * ic1eq + a2 * v3;
      const v2 = ic2eq + a2 * ic1eq + a3 * v3;
      ic1eq = 2 * v1 - ic1eq;
      ic2eq = 2 * v2 - ic2eq;
      return v1;
    },
    hp(input, cutoffHz, q = 0.707) {
      updateCoeffs(cutoffHz, q);
      const v3 = input - ic2eq;
      const v1 = a1 * ic1eq + a2 * v3;
      const v2 = ic2eq + a2 * ic1eq + a3 * v3;
      ic1eq = 2 * v1 - ic1eq;
      ic2eq = 2 * v2 - ic2eq;
      return input - k * v1 - v2;
    },
  };
}

/**
 * Static 2nd-order Audio EQ Cookbook biquad filter (direct form II transposed).
 */
function createBiquad(type, freqHz, q = 0.707, gainDb = 0) {
  const fc = clamp(freqHz, 15, SAMPLE_RATE * 0.48);
  const w0 = (TWO_PI * fc) / SAMPLE_RATE;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.1, q));
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'lowpass') {
    b0 = (1 - cosW0) * 0.5;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosW0) * 0.5;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'bandpass') {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const sqA = Math.sqrt(A);
    const twoSqAAlpha = 2 * sqA * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqAAlpha;
  } else if (type === 'highshelf') {
    const sqA = Math.sqrt(A);
    const twoSqAAlpha = 2 * sqA * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqAAlpha;
  }

  const nb0 = b0 / a0;
  const nb1 = b1 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  let z1 = 0;
  let z2 = 0;
  return (x) => {
    const y = nb0 * x + z1;
    z1 = nb1 * x - na1 * y + z2;
    z2 = nb2 * x - na2 * y;
    return y;
  };
}

/**
 * 8-channel modulated Walsh-Hadamard FDN reverb with 260 Hz wet HPF & warm damping.
 */
function createFdnReverb(feedback = 0.76, dampCoeff = 0.54) {
  const hpfL = createBiquad('highpass', 260, 0.707);
  const hpfR = createBiquad('highpass', 260, 0.707);
  const preDelayLen = Math.round(SAMPLE_RATE * 0.022);
  const preBufL = new Float32Array(preDelayLen);
  const preBufR = new Float32Array(preDelayLen);
  let preIdx = 0;

  const baseLens = [1399, 1601, 1847, 2111, 2417, 2749, 3109, 3557];
  const lfoRates = [0.27, 0.35, 0.41, 0.49, 0.55, 0.63, 0.39, 0.51];
  const lfoDepths = [2.8, 2.4, 3.1, 2.2, 3.3, 2.7, 2.6, 3.0];
  const inSigns = new Float64Array([1, 1, -1, 1, 1, -1, -1, -1]);

  const lines = baseLens.map((len, idx) => ({
    buf: new Float32Array(len + 16),
    size: len + 16,
    baseLen: len,
    wIdx: 0,
    damp: 0,
    lfoPhase: (idx / 8) * TWO_PI,
    lfoInc: (TWO_PI * lfoRates[idx]) / SAMPLE_RATE,
    lfoDepth: lfoDepths[idx],
  }));

  const tap = new Float64Array(8);
  const m = new Float64Array(8);
  const hadamardFb = (1 / Math.sqrt(8)) * feedback;
  const out = { l: 0, r: 0 };

  return (inL, inR) => {
    const cleanL = hpfL(inL);
    const cleanR = hpfR(inR);

    const pL = preBufL[preIdx];
    const pR = preBufR[preIdx];
    preBufL[preIdx] = cleanL;
    preBufR[preIdx] = cleanR;
    preIdx += 1;
    if (preIdx >= preDelayLen) preIdx = 0;

    for (let c = 0; c < 8; c += 1) {
      const line = lines[c];
      line.lfoPhase += line.lfoInc;
      if (line.lfoPhase >= TWO_PI) line.lfoPhase -= TWO_PI;

      const modDelay = line.baseLen - 6 - Math.sin(line.lfoPhase) * line.lfoDepth;
      let readPos = line.wIdx - modDelay;
      if (readPos < 0) readPos += line.size;
      const i0 = readPos | 0;
      const i1 = i0 + 1 < line.size ? i0 + 1 : 0;
      const frac = readPos - i0;
      const raw = line.buf[i0] + (line.buf[i1] - line.buf[i0]) * frac;

      line.damp = raw * dampCoeff + line.damp * (1 - dampCoeff);
      tap[c] = line.damp;
      m[c] = line.damp;
    }

    for (let step = 1; step < 8; step <<= 1) {
      const stride = step << 1;
      for (let i = 0; i < 8; i += stride) {
        for (let j = 0; j < step; j += 1) {
          const a = m[i + j];
          const b = m[i + j + step];
          m[i + j] = a + b;
          m[i + j + step] = a - b;
        }
      }
    }

    for (let c = 0; c < 8; c += 1) {
      const line = lines[c];
      const drive = ((c & 1) === 0 ? pL : pR) * inSigns[c] * 0.42;
      line.buf[line.wIdx] = drive + m[c] * hadamardFb;
      line.wIdx += 1;
      if (line.wIdx >= line.size) line.wIdx = 0;
    }

    out.l = (tap[0] + tap[2] - tap[4] - tap[6]) * 0.34;
    out.r = (tap[1] - tap[3] + tap[5] - tap[7]) * 0.34;
    return out;
  };
}

/**
 * Tempo-locked dotted-eighth ping-pong delay (0.450s @ 100 BPM) with warm LPF feedback.
 */
function createPingPongDelay(delaySec = BEAT_SEC * 0.75, feedback = 0.3) {
  const len = Math.max(64, Math.round(SAMPLE_RATE * delaySec));
  const bufL = new Float32Array(len);
  const bufR = new Float32Array(len);
  const hpfL = createBiquad('highpass', 300, 0.707);
  const hpfR = createBiquad('highpass', 300, 0.707);
  const lpfL = createBiquad('lowpass', 3600, 0.707);
  const lpfR = createBiquad('lowpass', 3600, 0.707);
  const out = { l: 0, r: 0 };
  let idx = 0;

  return (inL, inR) => {
    const outL = bufL[idx];
    const outR = bufR[idx];
    bufL[idx] = inL + lpfL(hpfL(outR)) * feedback;
    bufR[idx] = inR + lpfR(hpfR(outL)) * feedback;
    idx += 1;
    if (idx >= len) idx = 0;
    out.l = outL;
    out.r = outR;
    return out;
  };
}

/**
 * Zero-allocation Paul Kellet 6-pole pink + white noise generator.
 */
function createPinkNoise(seed) {
  const rng = makeRng(seed);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  const state = { white: 0, pink: 0 };
  return () => {
    const white = rng();
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    state.white = white;
    state.pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;
    return state;
  };
}

// ============================================================================
// WAV Encoding & Bundled FFmpeg 2-Pass Linear Loudnorm Mastering
// ============================================================================

function encodeWavStereo16(left, right, sampleRate, seed = 9001) {
  const numFrames = left.length;
  const dataSize = numFrames * 4;
  const buf = Buffer.alloc(44 + dataSize);
  const rng = makeRng(seed);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    if (left[i] === 0 && right[i] === 0) {
      buf.writeInt16LE(0, offset);
      buf.writeInt16LE(0, offset + 2);
    } else {
      const ditherL = (rng() - rng()) * (0.5 / 32768);
      const ditherR = (rng() - rng()) * (0.5 / 32768);
      const l = clamp(left[i] + ditherL, -1, 1);
      const r = clamp(right[i] + ditherR, -1, 1);
      buf.writeInt16LE(Math.round(l * 32767), offset);
      buf.writeInt16LE(Math.round(r * 32767), offset + 2);
    }
    offset += 4;
  }
  return buf;
}

function encodeWavStereo24(left, right, sampleRate) {
  const numFrames = left.length;
  const dataSize = numFrames * 6;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 6, 28);
  buf.writeUInt16LE(6, 32);
  buf.writeUInt16LE(24, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    const l = Math.round(clamp(left[i], -1, 1) * 8388607);
    const r = Math.round(clamp(right[i], -1, 1) * 8388607);
    buf[offset] = l & 0xff;
    buf[offset + 1] = (l >> 8) & 0xff;
    buf[offset + 2] = (l >> 16) & 0xff;
    buf[offset + 3] = r & 0xff;
    buf[offset + 4] = (r >> 8) & 0xff;
    buf[offset + 5] = (r >> 16) & 0xff;
    offset += 6;
  }
  return buf;
}

async function masterWithFfmpegLoudnorm(
  inputPath,
  outputPath,
  { targetI = -14.0, targetTp = -1.8, targetLra = 9.5, trimSec = null } = {},
) {
  if (!fsSync.existsSync(FFMPEG_EXE)) {
    throw new Error(`Bundled ffmpeg.exe not found at ${FFMPEG_EXE}`);
  }

  const trimFilter = trimSec
    ? `atrim=0:${trimSec.toFixed(3)},asetpts=PTS-STARTPTS,aresample=${SAMPLE_RATE},aformat=channel_layouts=stereo,`
    : `aresample=${SAMPLE_RATE},aformat=channel_layouts=stereo,`;

  const { stderr: pass1Stderr } = await execFileAsync(
    FFMPEG_EXE,
    [
      '-hide_banner',
      '-y',
      '-i',
      inputPath,
      '-af',
      `${trimFilter}loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}:print_format=json`,
      '-f',
      'null',
      '-',
    ],
    { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );

  const jsonMatch = pass1Stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!jsonMatch) {
    throw new Error(`Failed to parse FFmpeg loudnorm pass-1 JSON:\n${pass1Stderr.slice(-600)}`);
  }
  const m = JSON.parse(jsonMatch[0]);

  const loudnormPass2 = [
    `I=${targetI}`,
    `TP=${targetTp}`,
    `LRA=${targetLra}`,
    `measured_I=${m.input_i}`,
    `measured_TP=${m.input_tp}`,
    `measured_LRA=${m.input_lra}`,
    `measured_thresh=${m.input_thresh}`,
    `offset=${m.target_offset}`,
    'linear=true',
    'print_format=json',
  ].join(':');

  const { stderr: pass2Stderr } = await execFileAsync(
    FFMPEG_EXE,
    [
      '-hide_banner',
      '-y',
      '-i',
      inputPath,
      '-af',
      `${trimFilter}loudnorm=${loudnormPass2}`,
      '-ar',
      String(SAMPLE_RATE),
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      outputPath,
    ],
    { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );

  const outMatch = pass2Stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  return outMatch ? JSON.parse(outMatch[0]) : m;
}

// ============================================================================
// Pure Diatonic D Natural Minor / F Major Harmonic Dictionary (Zero Clashes)
// ============================================================================

const CHORD_PALETTE = {
  Dm9: {
    name: 'Dm9',
    bassHz: 73.42, // D2
    voicing: [174.61, 220.0, 261.63, 329.63, 587.33], // F3, A3, C4, E4, D5 (open, bass-free)
    pulse: [587.33, 698.46, 880.0, 1046.5, 880.0, 698.46, 659.25, 880.0], // D5-F5-A5-C6 acoustic shimmer
  },
  Bbmaj7add9: {
    name: 'Bbmaj7(add9)',
    bassHz: 58.27, // Bb1
    voicing: [146.83, 220.0, 261.63, 349.23, 587.33], // D3, A3, C4, F4, D5
    pulse: [466.16, 587.33, 698.46, 880.0, 698.46, 587.33, 523.25, 698.46],
  },
  Cadd9: {
    name: 'Cadd9',
    bassHz: 65.41, // C2
    voicing: [164.81, 220.0, 293.66, 392.0, 523.25], // E3, A3, D4, G4, C5
    pulse: [523.25, 659.25, 783.99, 880.0, 783.99, 659.25, 587.33, 783.99],
  },
  Fmaj9: {
    name: 'Fmaj9',
    bassHz: 87.31, // F2
    voicing: [174.61, 220.0, 329.63, 392.0, 523.25], // F3, A3, E4, G4, C5
    pulse: [523.25, 659.25, 783.99, 1046.5, 880.0, 783.99, 659.25, 880.0],
  },
  Gm9: {
    name: 'Gm9',
    bassHz: 98.0, // G2
    voicing: [196.0, 233.08, 349.23, 440.0, 587.33], // G3, Bb3, F4, A4, D5
    pulse: [587.33, 698.46, 783.99, 932.33, 783.99, 698.46, 587.33, 783.99],
  },
  Am7_11: {
    name: 'Am7(11)',
    bassHz: 55.0, // A1
    voicing: [164.81, 196.0, 261.63, 293.66, 440.0], // E3, G3, C4, D4, A4
    pulse: [440.0, 523.25, 659.25, 783.99, 659.25, 587.33, 523.25, 659.25],
  },
  Dsus2: {
    name: 'Dsus2',
    bassHz: 73.42, // D2
    voicing: [146.83, 220.0, 329.63, 440.0, 587.33], // D3, A3, E4, A4, D5
    pulse: [587.33, 659.25, 880.0, 659.25, 587.33, 659.25, 880.0, 1174.66],
  },
  Gsus2: {
    name: 'Gsus2',
    bassHz: 98.0, // G2
    voicing: [146.83, 196.0, 293.66, 392.0, 587.33], // D3, G3, D4, G4, D5
    pulse: [587.33, 783.99, 880.0, 783.99, 587.33, 783.99, 880.0, 1046.5],
  },
  Dadd9: {
    name: 'Dadd9',
    bassHz: 73.42, // D2
    voicing: [146.83, 220.0, 329.63, 440.0, 587.33], // D3, A3, E4, A4, D5
    pulse: [587.33, 880.0, 659.25, 880.0, 587.33, 880.0, 659.25, 880.0],
  },
};

function barSeg(startBar, endBar, chord, { velScale, pianoBeats, isBridge = false, decay = 1.65 } = {}) {
  const start = startBar * BAR_SEC;
  const end = endBar * BAR_SEC;
  const pianoStrikes = (pianoBeats ?? []).map((b) => start + b * BEAT_SEC);
  return {
    startBar,
    endBar,
    start,
    end,
    ...chord,
    velScale,
    pianoStrikes,
    isBridge,
    decay,
  };
}

// ============================================================================
// Locked 42-Bar / 100 BPM Musical Timeline (101.2s, Every Cut on Exact Bar Beat 1)
// ============================================================================

const CHORD_SEGMENTS = [
  // Bar 0 (0.00-2.40s): Scene01ColdOpen — Warm atmospheric wake-up
  barSeg(0, 1, CHORD_PALETTE.Dm9, { velScale: 0.44, pianoBeats: [0, 2], decay: 1.9 }),

  // Bars 1-7 (2.40-16.80s, 6 bars): Scene02ComplexThread (01 · THREAD) — Exact Bar 1 drop!
  barSeg(1, 3, CHORD_PALETTE.Bbmaj7add9, { velScale: 0.68, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(3, 5, CHORD_PALETTE.Cadd9, { velScale: 0.72, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(5, 7, CHORD_PALETTE.Am7_11, { velScale: 0.74, pianoBeats: [0, 2.5, 4, 6.5] }),

  // Bars 7-13 (16.80-31.20s, 6 bars): Scene03AgenticBrowser (02 · BROWSER QA)
  barSeg(7, 9, CHORD_PALETTE.Dm9, { velScale: 0.78, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(9, 11, CHORD_PALETTE.Bbmaj7add9, { velScale: 0.8, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(11, 13, CHORD_PALETTE.Cadd9, { velScale: 0.82, pianoBeats: [0, 2.5, 4, 6.5] }),

  // Bars 13-18 (31.20-43.20s, 5 bars): Scene04SubagentsExpanded (03 · SUBAGENTS)
  barSeg(13, 15, CHORD_PALETTE.Fmaj9, { velScale: 0.85, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(15, 17, CHORD_PALETTE.Cadd9, { velScale: 0.87, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(17, 18, CHORD_PALETTE.Am7_11, { velScale: 0.88, pianoBeats: [0, 2.5] }),

  // Bar 18 (43.20-45.60s, 1 bar): Scene05SwarmBridge — Breath 1 (detent @ 44.40s / Beat 3)
  barSeg(18, 19, CHORD_PALETTE.Dsus2, { velScale: 0.48, pianoBeats: [0], isBridge: true, decay: 2.2 }),

  // Bars 19-25 (45.60-60.00s, 6 bars): Scene06KiteSwarmPack (04 · KITESWARM) — HERO CLIMAX LIFT!
  barSeg(19, 21, CHORD_PALETTE.Bbmaj7add9, { velScale: 1.02, pianoBeats: [0, 1.5, 2.5, 4, 5.5, 6.5] }),
  barSeg(21, 23, CHORD_PALETTE.Cadd9, { velScale: 1.05, pianoBeats: [0, 1.5, 2.5, 4, 5.5, 6.5] }),
  barSeg(23, 25, CHORD_PALETTE.Dm9, { velScale: 1.07, pianoBeats: [0, 1.5, 2.5, 4, 5.5, 6.5] }),

  // Bar 25 (60.00-62.40s, 1 bar): Scene07AgentsBridge — Breath 2 (detent @ 61.20s / Beat 3)
  barSeg(25, 26, CHORD_PALETTE.Gsus2, { velScale: 0.48, pianoBeats: [0], isBridge: true, decay: 2.2 }),

  // Bars 26-31 (62.40-74.40s, 5 bars): Scene08AgentsExecute (05 · AGENTS)
  barSeg(26, 28, CHORD_PALETTE.Gm9, { velScale: 0.86, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(28, 30, CHORD_PALETTE.Fmaj9, { velScale: 0.86, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(30, 31, CHORD_PALETTE.Am7_11, { velScale: 0.84, pianoBeats: [0, 2.5] }),

  // Bar 31 (74.40-76.80s, 1 bar): Scene09ModeSwitch — Breath 3 (detent @ 75.60s / Beat 3)
  barSeg(31, 32, CHORD_PALETTE.Dsus2, { velScale: 0.48, pianoBeats: [0], isBridge: true, decay: 2.2 }),

  // Bars 32-38 (76.80-91.20s, 6 bars): Scene10RealAgyCode (06 · CODE)
  barSeg(32, 34, CHORD_PALETTE.Dm9, { velScale: 0.84, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(34, 36, CHORD_PALETTE.Fmaj9, { velScale: 0.85, pianoBeats: [0, 2.5, 4, 6.5] }),
  barSeg(36, 38, CHORD_PALETTE.Gm9, { velScale: 0.84, pianoBeats: [0, 2.5, 4, 6.5] }),

  // Bars 38-42+ (91.20-101.20s, 4 bars + tail): Scene11UnifiedClosing — Warm resolution @ Bar 40 (96.00s)
  barSeg(38, 39, CHORD_PALETTE.Bbmaj7add9, { velScale: 0.56, pianoBeats: [0, 2], decay: 2.1 }),
  barSeg(39, 40, CHORD_PALETTE.Cadd9, { velScale: 0.5, pianoBeats: [0, 2], decay: 2.2 }),
  barSeg(40, TOTAL_BARS + 0.25, CHORD_PALETTE.Dadd9, { velScale: 0.46, pianoBeats: [0], decay: 3.6 }),
];

// Cohesive Mid-Register Lyrical Kite Motif (293.66-523.25 Hz, strictly 100 BPM quantized)
function mNote(bar, beatInBar, hz, beatsDur, vel) {
  return {
    t: bar * BAR_SEC + beatInBar * BEAT_SEC,
    hz,
    dur: beatsDur * BEAT_SEC,
    vel,
  };
}

const MELODY_NOTES = [
  // Cold Open (Bar 0): gentle clear motif call (A5-F5-E5 warm flute/bell register)
  mNote(0, 0.5, 880.0, 1.5, 0.36), // A5
  mNote(0, 1.5, 698.46, 1.5, 0.34), // F5
  mNote(0, 2.5, 659.25, 2.0, 0.36), // E5

  // Scene 03 Browser QA (Bars 7-12): uplifting variation + answering signature motif
  mNote(7, 1.0, 698.46, 1.5, 0.52), // F5
  mNote(7, 2.5, 880.0, 1.75, 0.56), // A5
  mNote(8, 0.0, 783.99, 1.5, 0.52), // G5
  mNote(8, 1.5, 659.25, 2.0, 0.48), // E5

  mNote(11, 1.0, 880.0, 1.5, 0.54), // A5
  mNote(11, 2.5, 783.99, 1.5, 0.52), // G5
  mNote(12, 0.0, 659.25, 1.5, 0.52), // E5 (pure Cadd9 chord tone, zero avoid-note rub)
  mNote(12, 1.5, 587.33, 2.25, 0.48), // D5

  // Scene 06 La Manada Hero Climax (Bars 19-24): soaring lyrical theme (F5-C6 sweet singing register)
  mNote(19, 1.0, 698.46, 1.5, 0.68), // F5
  mNote(19, 2.0, 880.0, 1.75, 0.72), // A5
  mNote(19, 3.5, 1046.5, 1.75, 0.74), // C6
  mNote(20, 1.0, 880.0, 1.5, 0.7), // A5
  mNote(20, 2.0, 783.99, 2.0, 0.68), // G5

  mNote(21, 1.0, 659.25, 1.5, 0.7), // E5
  mNote(21, 2.0, 783.99, 1.75, 0.74), // G5
  mNote(21, 3.5, 880.0, 1.75, 0.76), // A5
  mNote(22, 1.0, 783.99, 1.5, 0.72), // G5
  mNote(22, 2.0, 659.25, 2.0, 0.68), // E5

  mNote(23, 1.0, 880.0, 1.5, 0.76), // A5
  mNote(23, 2.0, 783.99, 1.5, 0.72), // G5
  mNote(23, 3.0, 698.46, 1.75, 0.72), // F5
  mNote(24, 0.5, 659.25, 1.5, 0.68), // E5
  mNote(24, 1.5, 587.33, 2.25, 0.66), // D5

  // Scene 10 Code Mode (Bars 32-37): poised uplifting theme
  mNote(32, 1.0, 698.46, 1.5, 0.58), // F5
  mNote(32, 2.5, 880.0, 1.75, 0.6), // A5
  mNote(33, 0.0, 783.99, 1.5, 0.58), // G5
  mNote(33, 1.5, 659.25, 2.0, 0.54), // E5

  mNote(36, 1.0, 880.0, 1.5, 0.58), // A5
  mNote(36, 2.0, 783.99, 1.5, 0.56), // G5
  mNote(36, 3.5, 698.46, 1.75, 0.54), // F5
  mNote(37, 1.0, 587.33, 2.25, 0.52), // D5 (pure 5th over Gm9, zero E/F rub)

  // Scene 11 Unified Closing (Bars 38-41): luminous farewell + Bar 40 resolution
  mNote(38, 1.0, 698.46, 1.75, 0.46), // F5
  mNote(38, 3.0, 880.0, 1.75, 0.46), // A5
  mNote(39, 1.0, 783.99, 2.0, 0.44), // G5
  mNote(40, 0.0, 659.25, 4.5, 0.46), // E5 (warm 9th over Dadd9)
  mNote(40, 0.5, 880.0, 4.2, 0.42), // A5
];

function buildPianoEvents() {
  const events = [];
  for (const seg of CHORD_SEGMENTS) {
    for (const st of seg.pianoStrikes) {
      events.push({
        t: st,
        freqs: seg.voicing,
        vel: seg.velScale,
        decay: seg.decay,
      });
    }
  }
  return events;
}

function getSegmentIndexAt(t) {
  for (let i = 0; i < CHORD_SEGMENTS.length; i += 1) {
    if (t >= CHORD_SEGMENTS[i].start && t < CHORD_SEGMENTS[i].end) return i;
  }
  return CHORD_SEGMENTS.length - 1;
}

function synthesizeScoreBedBuffers() {
  const dryL = new Float32Array(NUM_SAMPLES);
  const dryR = new Float32Array(NUM_SAMPLES);
  const revSendL = new Float32Array(NUM_SAMPLES);
  const revSendR = new Float32Array(NUM_SAMPLES);
  const delSendL = new Float32Array(NUM_SAMPLES);
  const delSendR = new Float32Array(NUM_SAMPLES);

  const nextNoise = createPinkNoise(20261206);
  const rngHuman = makeRng(707070);

  // Dedicated per-voice Cytomic SVF instances
  const svfPadL = createCytomicSvf();
  const svfPadR = createCytomicSvf();
  const svfBass1 = createCytomicSvf();
  const svfBass2 = createCytomicSvf();
  const svfKickClick = createCytomicSvf();
  const svfShakerHp = createCytomicSvf();
  const svfShakerBp = createCytomicSvf();
  const svfRimBody = createCytomicSvf();
  const svfRimWarm = createCytomicSvf();
  const svfPulseLpL = createCytomicSvf();
  const svfPulseLpR = createCytomicSvf();
  const svfMelLpL = createCytomicSvf();
  const svfMelLpR = createCytomicSvf();
  const svfRiserL = createCytomicSvf();
  const svfRiserR = createCytomicSvf();

  // Dual-layer A/B crossfaded warm analog pad (ZERO pitch-slide swoops!)
  const numPadVoices = 5;
  const padBankA = {
    freqs: new Float64Array(CHORD_SEGMENTS[0].voicing),
    phasesL: new Float64Array(numPadVoices),
    phasesR: new Float64Array(numPadVoices),
  };
  const padBankB = {
    freqs: new Float64Array(CHORD_SEGMENTS[0].voicing),
    phasesL: new Float64Array(numPadVoices),
    phasesR: new Float64Array(numPadVoices),
  };
  let activePadBank = 0; // 0 => bankA active, 1 => bankB active
  let padXfade = 1.0;
  const padXfadeInc = 1 / (0.45 * SAMPLE_RATE); // 0.45s equal-power crossfade
  let lastSegIdx = 0;
  let chorusLfoPhase = 0;
  const chorusLfoInc = (TWO_PI * 0.22) / SAMPLE_RATE;

  // Deep mono sub + muted analog pluck bass
  let bassPhase = 0;
  let bassSubPhase = 0;
  let bassFreqSmooth = CHORD_SEGMENTS[0].bassHz;
  let bassTargetHz = CHORD_SEGMENTS[0].bassHz;
  let bassEnv = 0;
  let lastBassStep = -1;
  const bassSmoothCoeff = 1 - Math.exp(-1 / (0.008 * SAMPLE_RATE)); // fast 8ms clickless step
  const bassDecayCoeff = Math.exp(-1 / (0.19 * SAMPLE_RATE));

  // Round punchy studio kick (50 Hz fundamental, soft 1600 Hz felt beater)
  let kickActive = false;
  let kickAge = 0;
  let kickPhase = 0;
  let kickVel = 0;
  let kickDuckEnv = 0;
  const kickAttackCoeff = 1 - Math.exp(-1 / (0.003 * SAMPLE_RATE));
  const kickReleaseCoeff = 1 - Math.exp(-1 / (0.16 * SAMPLE_RATE));

  // Warm Felt Piano
  const pianoEvents = buildPianoEvents();
  let nextPianoIdx = 0;
  const activePianoNotes = [];

  // Spacious Muted-Nylon / Marimba Pulse (strictly 8th-note grid, NEVER jumps step size!)
  const PULSE_REST_PATTERN = [1.0, 0, 0.7, 0.85, 0, 0.65, 0.9, 0];
  const activePlucks = [];
  let lastPulseStep = -1;

  // Lyrical Mid-Register Kite Motif
  let nextMelIdx = 0;
  const activeMel = [];

  // Organic brushed shaker & wooden rim
  let lastShakerStep = -1;
  let lastKickStep = -1;
  let lastRimStep = -1;
  let shakerAge = 1;
  let shakerVel = 0;
  let shakerPan = 0.5;
  let shakerDecay = 42;
  const shakerHumanVels = Array.from({ length: 16 }, (_, idx) => {
    const pattern = [0.42, 0.22, 0.82, 0.3, 0.46, 0.22, 0.88, 0.34, 0.44, 0.24, 0.8, 0.32, 0.5, 0.26, 0.92, 0.38];
    return pattern[idx] * (0.94 + rngHuman() * 0.06);
  });

  let rimAge = 1;
  let rimVel = 0;
  let rimPhaseA = 0;
  let rimPhaseB = 0;

  let swellPhaseA = 0;
  let swellPhaseB = 0;

  const eighthDur = BEAT_SEC * 0.5; // 0.300s
  const sixteenthDur = BEAT_SEC * 0.25; // 0.150s

  // Exact bridge timing anchors @ 100 BPM
  const bridge1Start = 18 * BAR_SEC; // 43.20s
  const bridge1End = 19 * BAR_SEC; // 45.60s
  const bridge1Detent = bridge1Start + 2 * BEAT_SEC; // 44.40s (Beat 3)

  const bridge2Start = 25 * BAR_SEC; // 60.00s
  const bridge2End = 26 * BAR_SEC; // 62.40s
  const bridge2Detent = bridge2Start + 2 * BEAT_SEC; // 61.20s (Beat 3)

  const bridge3Start = 31 * BAR_SEC; // 74.40s
  const bridge3End = 32 * BAR_SEC; // 76.80s
  const bridge3Detent = bridge3Start + 2 * BEAT_SEC; // 75.60s (Beat 3)

  const climaxStart = 19 * BAR_SEC; // 45.60s
  const climaxEnd = 25 * BAR_SEC; // 60.00s
  const closingStart = 38 * BAR_SEC; // 91.20s
  const resolveStart = 40 * BAR_SEC; // 96.00s

  for (let i = 0; i < NUM_SAMPLES; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const white = ns.white;
    const pink = ns.pink;

    const masterIn = smoothstep(0.0, 0.08, t);
    const masterOut = 1 - smoothstep(98.2, 100.45, t);
    const masterEnv = masterIn * masterOut;

    const segIdx = getSegmentIndexAt(t);
    const chord = CHORD_SEGMENTS[segIdx];

    if (segIdx !== lastSegIdx) {
      lastSegIdx = segIdx;
      activePadBank = 1 - activePadBank;
      padXfade = 0.0;
      const incoming = activePadBank === 0 ? padBankA : padBankB;
      for (let v = 0; v < numPadVoices; v += 1) {
        incoming.freqs[v] = chord.voicing[v];
      }
    }
    if (padXfade < 1.0) {
      padXfade = Math.min(1.0, padXfade + padXfadeInc);
    }

    // Smooth musical bridge breaths (NO dead-cliff drops — warm pad stays lush & breathes!)
    const bridge1Env =
      t >= bridge1Start && t <= bridge1End
        ? smoothstep(bridge1Start, bridge1Start + 0.06, t) * (1 - smoothstep(bridge1End - 0.06, bridge1End, t))
        : 0;
    const bridge2Env =
      t >= bridge2Start && t <= bridge2End
        ? smoothstep(bridge2Start, bridge2Start + 0.06, t) * (1 - smoothstep(bridge2End - 0.06, bridge2End, t))
        : 0;
    const bridge3Env =
      t >= bridge3Start && t <= bridge3End
        ? smoothstep(bridge3Start, bridge3Start + 0.06, t) * (1 - smoothstep(bridge3End - 0.06, bridge3End, t))
        : 0;
    const inBridge = Math.max(bridge1Env, bridge2Env, bridge3Env);

    // Section energy envelopes (strictly bar-aligned)
    const grooveRise = smoothstep(BAR_SEC - 0.04, BAR_SEC + 0.04, t); // Bar 1 (2.40s)
    const grooveExit = 1 - smoothstep(closingStart - 0.08, closingStart + 0.12, t); // Bar 38 (91.20s)
    const browserDrive =
      t >= 7 * BAR_SEC && t <= 13 * BAR_SEC
        ? smoothstep(7 * BAR_SEC, 7 * BAR_SEC + 0.2, t) * (1 - smoothstep(13 * BAR_SEC - 0.2, 13 * BAR_SEC, t))
        : 0;
    const subagentsDrive =
      t >= 13 * BAR_SEC && t <= 18 * BAR_SEC
        ? smoothstep(13 * BAR_SEC, 13 * BAR_SEC + 0.2, t) * (1 - smoothstep(18 * BAR_SEC - 0.2, 18 * BAR_SEC, t))
        : 0;
    const climaxLift =
      t >= climaxStart && t <= climaxEnd
        ? smoothstep(climaxStart, climaxStart + 0.12, t) * (1 - smoothstep(climaxEnd - 0.2, climaxEnd, t))
        : 0;
    const agentsDrive =
      t >= 26 * BAR_SEC && t <= 31 * BAR_SEC
        ? smoothstep(26 * BAR_SEC, 26 * BAR_SEC + 0.2, t) * (1 - smoothstep(31 * BAR_SEC - 0.2, 31 * BAR_SEC, t))
        : 0;
    const codeDrive =
      t >= 32 * BAR_SEC && t <= 38 * BAR_SEC
        ? smoothstep(32 * BAR_SEC, 32 * BAR_SEC + 0.2, t) * (1 - smoothstep(38 * BAR_SEC - 0.2, 38 * BAR_SEC, t))
        : 0;

    // Gentle breath curve inside bridges: retains 66-82% pad body & swells gracefully on beats 3-4
    const bridgeSwellLift =
      (t >= bridge1Detent && t <= bridge1End ? smoothstep(bridge1Detent, bridge1End, t) : 0) +
      (t >= bridge2Detent && t <= bridge2End ? smoothstep(bridge2Detent, bridge2End, t) : 0) +
      (t >= bridge3Detent && t <= bridge3End ? smoothstep(bridge3Detent, bridge3End, t) : 0);

    const macroEnergy =
      (0.42 +
        0.24 * grooveRise +
        0.08 * browserDrive +
        0.13 * subagentsDrive +
        0.28 * climaxLift +
        0.14 * agentsDrive +
        0.14 * codeDrive -
        0.34 * smoothstep(closingStart, resolveStart + 2.0, t)) *
      (1 - 0.16 * inBridge + 0.18 * bridgeSwellLift);

    const grooveActive = grooveRise * grooveExit * (1 - inBridge);

    // Warm Analog Pad cutoff breathes openly with silky presence (980-2350 Hz)
    const padCutoff = clamp(
      1020 +
        420 * grooveRise +
        180 * browserDrive +
        240 * subagentsDrive +
        680 * climaxLift +
        240 * agentsDrive +
        260 * codeDrive -
        220 * inBridge +
        380 * bridgeSwellLift -
        360 * smoothstep(closingStart, resolveStart + 2.0, t),
      980,
      2350,
    );

    const sixteenthIdx = Math.floor((t + 1e-7) / sixteenthDur);
    const barSixteenth = sixteenthIdx & 15;
    const eighthIdx = Math.floor((t + 1e-7) / eighthDur);
    const barEighth = eighthIdx & 7;

    // ------------------------------------------------------------------------
    // 1. Round Studio Kick (50 Hz fundamental, soft 1600 Hz felt beater)
    // ------------------------------------------------------------------------
    const isFourOnFloor = climaxLift > 0.4;
    const isKickStep = isFourOnFloor
      ? barSixteenth === 0 || barSixteenth === 4 || barSixteenth === 8 || barSixteenth === 12
      : barSixteenth === 0 ||
        barSixteenth === 8 ||
        (barSixteenth === 6 && (browserDrive > 0.3 || subagentsDrive > 0.3 || agentsDrive > 0.3 || codeDrive > 0.3));

    const manadaImpactPocket = t >= climaxStart - 0.03 && t < climaxStart + 0.11;

    if (sixteenthIdx !== lastKickStep) {
      lastKickStep = sixteenthIdx;
      if (isKickStep && !manadaImpactPocket && !chord.isBridge && grooveActive > 0.25 && t >= BAR_SEC && t < closingStart) {
        kickActive = true;
        kickAge = 0;
        kickPhase = 0;
        const accent = barSixteenth === 0 || barSixteenth === 8 ? 1.0 : barSixteenth === 6 ? 0.62 : 0.84;
        kickVel = accent * grooveActive * (0.72 + 0.28 * climaxLift + 0.1 * agentsDrive + 0.1 * codeDrive);
      }
    }

    let kickOut = 0;
    let kickDuckTarget = 0;
    if (kickActive) {
      kickAge += 1 / SAMPLE_RATE;
      if (kickAge > 0.26) {
        kickActive = false;
      } else {
        const instFreq = 50 + 88 * Math.exp(-kickAge * 48);
        kickPhase += (TWO_PI * instFreq) / SAMPLE_RATE;
        if (kickPhase >= TWO_PI) kickPhase -= TWO_PI;

        const bodyEnv = Math.exp(-kickAge * 15.5) * smoothstep(0, 0.0022, kickAge);
        const body = Math.sin(kickPhase) + 0.14 * Math.sin(kickPhase * 2);

        const clickEnv = Math.exp(-kickAge * 260) * smoothstep(0, 0.0006, kickAge);
        const beater = svfKickClick.bp(pink, 1600, 1.1) * clickEnv * 0.28;

        kickOut = (body * bodyEnv * 0.21 + beater * 1.15) * kickVel;
        kickDuckTarget = bodyEnv * kickVel;
      }
    }

    const duckCoeff = kickDuckTarget > kickDuckEnv ? kickAttackCoeff : kickReleaseCoeff;
    kickDuckEnv += (kickDuckTarget - kickDuckEnv) * duckCoeff;
    const sidechainGain = 1 - clamp(kickDuckEnv * 0.26, 0, 0.3);

    // ------------------------------------------------------------------------
    // 2. Soft Brushed Shaker (Filtered Pink Noise 3.5-8.5 kHz, ZERO metallic sines)
    //    + Warm Wooden Rim on Beats 2 & 4
    // ------------------------------------------------------------------------
    if (sixteenthIdx !== lastShakerStep) {
      lastShakerStep = sixteenthIdx;
      if (!chord.isBridge && grooveActive > 0.25 && t >= BAR_SEC && t < closingStart) {
        shakerAge = 0;
        shakerVel =
          shakerHumanVels[barSixteenth] *
          grooveActive *
          (0.56 + 0.1 * browserDrive + 0.14 * subagentsDrive + 0.34 * climaxLift + 0.14 * agentsDrive + 0.16 * codeDrive);
        shakerPan = (barSixteenth & 1) === 0 ? 0.44 : 0.56;
        shakerDecay = (barSixteenth & 3) === 2 ? 36 : 72;
      }
    }

    let shakerL = 0;
    let shakerR = 0;
    if (shakerAge < 0.095) {
      shakerAge += 1 / SAMPLE_RATE;
      const sEnv = Math.exp(-shakerAge * shakerDecay) * smoothstep(0, 0.0012, shakerAge);
      const brushed = svfShakerHp.hp(white * 0.65 + pink * 0.35, 5200, 0.75);
      const shakerSig = brushed * sEnv * 0.22 * shakerVel;
      shakerL = shakerSig * shakerPan;
      shakerR = shakerSig * (1 - shakerPan);
    }

    if (sixteenthIdx !== lastRimStep) {
      lastRimStep = sixteenthIdx;
      if ((barSixteenth === 4 || barSixteenth === 12) && !chord.isBridge && grooveActive > 0.25 && t >= 7 * BAR_SEC && t < closingStart) {
        rimAge = 0;
        rimVel = grooveActive * (barSixteenth === 12 ? 0.94 : 0.76) * (0.76 + 0.28 * climaxLift + 0.1 * codeDrive);
        rimPhaseA = 0;
        rimPhaseB = 0;
      }
    }

    let rimOut = 0;
    if (rimAge < 0.11) {
      rimAge += 1 / SAMPLE_RATE;
      rimPhaseA += (TWO_PI * 460) / SAMPLE_RATE;
      rimPhaseB += (TWO_PI * 1180) / SAMPLE_RATE;
      const rBodyEnv = Math.exp(-rimAge * 84) * smoothstep(0, 0.0008, rimAge);
      const rWarmEnv = Math.exp(-rimAge * 52) * smoothstep(0, 0.0006, rimAge);
      const wood = (Math.sin(rimPhaseA) * 0.42 + Math.sin(rimPhaseB) * 0.48) * rBodyEnv;
      const warmN = svfRimBody.bp(pink * 0.6 + white * 0.4, 1850, 1.15) * rBodyEnv * 0.65;
      const airN = svfRimWarm.bp(white, 4600, 0.85) * rWarmEnv * 0.44;
      rimOut = (wood * 0.32 + warmN + airN) * 0.28 * rimVel;
    }

    // ------------------------------------------------------------------------
    // 3. Deep Round Mono Sub + Muted Analog Pluck Bass (100 BPM Pocket)
    // ------------------------------------------------------------------------
    if (sixteenthIdx !== lastBassStep) {
      lastBassStep = sixteenthIdx;
      let gAmt = 0;
      let noteRatio = 1.0;
      if (climaxLift > 0.4) {
        // Steady driving octave-fifth pocket in La Manada
        const pattern = [1.0, 0, 0, 0, 0.65, 0, 0.78, 0, 0.92, 0, 0.72, 0, 0.68, 0, 0.8, 0];
        gAmt = pattern[barSixteenth];
        if (barSixteenth === 10) noteRatio = 1.5; // Diatonic fifth
        else if (barSixteenth === 14) noteRatio = 2.0; // Octave lift
      } else {
        // Relaxed locked syncopated pocket [0, 6, 10, 14]
        const pattern = [1.0, 0, 0, 0, 0, 0, 0.78, 0, 0, 0, 0.86, 0, 0, 0, 0.72, 0];
        gAmt = pattern[barSixteenth];
      }

      if (gAmt > 0 && !manadaImpactPocket && !chord.isBridge && grooveActive > 0.25 && t >= BAR_SEC && t < closingStart) {
        bassTargetHz = chord.bassHz * noteRatio;
        bassEnv = Math.max(bassEnv, gAmt * grooveActive * (0.72 + 0.28 * climaxLift + 0.1 * codeDrive));
      }
    }
    bassEnv *= bassDecayCoeff;

    bassFreqSmooth += (bassTargetHz - bassFreqSmooth) * bassSmoothCoeff;
    const bassDt = bassFreqSmooth / SAMPLE_RATE;
    bassPhase += bassDt;
    if (bassPhase >= 1) bassPhase -= 1;
    bassSubPhase += (TWO_PI * bassFreqSmooth) / SAMPLE_RATE;
    if (bassSubPhase >= TWO_PI) bassSubPhase -= TWO_PI;

    const bassSaw = 2 * bassPhase - 1 - polyBlep(bassPhase, bassDt);
    const bassCutoff = clamp(260 + bassEnv * (160 + 60 * climaxLift), 260, 480);
    const bassPluck = svfBass2.lp(svfBass1.lp(bassSaw, bassCutoff, 0.85), bassCutoff * 1.15, 0.75);

    const openSubEnv =
      smoothstep(0.1, 0.8, t) * (1 - smoothstep(1.9, 2.38, t)) * 0.2 +
      smoothstep(resolveStart, resolveStart + 0.6, t) * (1 - smoothstep(98.0, 100.2, t)) * 0.22;

    const bassMono =
      (Math.sin(bassSubPhase) * (0.105 * bassEnv + 0.085 * openSubEnv) + bassPluck * 0.135 * bassEnv) *
      (0.78 + 0.22 * sidechainGain);

    // ------------------------------------------------------------------------
    // 4. Crossfaded Dual-Layer Warm Analog Pad (Zero Pitch-Slide Swoops!)
    // ------------------------------------------------------------------------
    chorusLfoPhase += chorusLfoInc;
    if (chorusLfoPhase >= TWO_PI) chorusLfoPhase -= TWO_PI;

    const fadeAngle = padXfade * Math.PI * 0.5;
    const bankAGain = activePadBank === 0 ? Math.sin(fadeAngle) : Math.cos(fadeAngle);
    const bankBGain = activePadBank === 1 ? Math.sin(fadeAngle) : Math.cos(fadeAngle);

    let padL = 0;
    let padR = 0;

    for (let v = 0; v < numPadVoices; v += 1) {
      const chorusMod = 1 + 0.35 * Math.sin(chorusLfoPhase + v * 0.9);
      const detune = ((v & 1) === 0 ? 1 : -1) * 0.0012 * chorusMod;
      const vGain = v === 0 ? 0.056 : v <= 2 ? 0.068 : 0.074;
      const pan = 0.5 + (v / (numPadVoices - 1) - 0.5) * 0.28;

      // Bank A
      if (bankAGain > 0.001) {
        const fA = padBankA.freqs[v];
        const dtAL = (fA * (1 + detune)) / SAMPLE_RATE;
        const dtAR = (fA * (1 - detune)) / SAMPLE_RATE;
        padBankA.phasesL[v] += dtAL;
        if (padBankA.phasesL[v] >= 1) padBankA.phasesL[v] -= 1;
        padBankA.phasesR[v] += dtAR;
        if (padBankA.phasesR[v] >= 1) padBankA.phasesR[v] -= 1;

        const pAL = padBankA.phasesL[v];
        const pAR = padBankA.phasesR[v];
        const triAL = pAL < 0.5 ? 4 * pAL - 1 : 3 - 4 * pAL;
        const triAR = pAR < 0.5 ? 4 * pAR - 1 : 3 - 4 * pAR;
        const sawAL = 2 * pAL - 1 - polyBlep(pAL, dtAL);
        const sawAR = 2 * pAR - 1 - polyBlep(pAR, dtAR);
        const sigAL = triAL * 0.65 + sawAL * 0.35;
        const sigAR = triAR * 0.65 + sawAR * 0.35;

        padL += sigAL * vGain * bankAGain * (1 - pan);
        padR += sigAR * vGain * bankAGain * pan;
      }

      // Bank B
      if (bankBGain > 0.001) {
        const fB = padBankB.freqs[v];
        const dtBL = (fB * (1 + detune)) / SAMPLE_RATE;
        const dtBR = (fB * (1 - detune)) / SAMPLE_RATE;
        padBankB.phasesL[v] += dtBL;
        if (padBankB.phasesL[v] >= 1) padBankB.phasesL[v] -= 1;
        padBankB.phasesR[v] += dtBR;
        if (padBankB.phasesR[v] >= 1) padBankB.phasesR[v] -= 1;

        const pBL = padBankB.phasesL[v];
        const pBR = padBankB.phasesR[v];
        const triBL = pBL < 0.5 ? 4 * pBL - 1 : 3 - 4 * pBL;
        const triBR = pBR < 0.5 ? 4 * pBR - 1 : 3 - 4 * pBR;
        const sawBL = 2 * pBL - 1 - polyBlep(pBL, dtBL);
        const sawBR = 2 * pBR - 1 - polyBlep(pBR, dtBR);
        const sigBL = triBL * 0.65 + sawBL * 0.35;
        const sigBR = triBR * 0.65 + sawBR * 0.35;

        padL += sigBL * vGain * bankBGain * (1 - pan);
        padR += sigBR * vGain * bankBGain * pan;
      }
    }

    const padGain = macroEnergy * sidechainGain * 0.78 * (1 - 0.35 * smoothstep(resolveStart + 0.8, 100.0, t));
    const padFiltL = svfPadL.lp(padL, padCutoff, 0.65) * padGain;
    const padFiltR = svfPadR.lp(padR, padCutoff, 0.65) * padGain;

    // ------------------------------------------------------------------------
    // 5. Warm Felt Piano (Pure Additive Harmonics + Soft 16ms Felt Hammer Thump)
    // ------------------------------------------------------------------------
    while (nextPianoIdx < pianoEvents.length && t >= pianoEvents[nextPianoIdx].t) {
      const ev = pianoEvents[nextPianoIdx];
      nextPianoIdx += 1;
      for (let idx = 0; idx < ev.freqs.length; idx += 1) {
        activePianoNotes.push({
          age: -idx * 0.011, // Delicate 11ms human chord roll
          hz: ev.freqs[idx],
          vel: ev.vel,
          decay: ev.decay,
          phase: 0,
          pan: 0.5 + (idx / Math.max(1, ev.freqs.length - 1) - 0.5) * 0.32,
          weight: idx === 0 ? 0.68 : idx <= 2 ? 0.92 : 0.98,
          lp: createCytomicSvf(),
          thumpLp: createCytomicSvf(),
        });
      }
    }

    let pianoL = 0;
    let pianoR = 0;
    for (let n = activePianoNotes.length - 1; n >= 0; n -= 1) {
      const note = activePianoNotes[n];
      note.age += 1 / SAMPLE_RATE;
      if (note.age < 0) continue;
      if (note.age > note.decay * 3.8) {
        activePianoNotes.splice(n, 1);
        continue;
      }

      note.phase += (TWO_PI * note.hz) / SAMPLE_RATE;
      if (note.phase >= TWO_PI) note.phase -= TWO_PI;

      const env = smoothstep(0, 0.0045, note.age) * Math.exp(-note.age / note.decay);
      const harm =
        Math.sin(note.phase) +
        Math.sin(note.phase * 2.0) * 0.42 * Math.exp(-note.age * 2.3) +
        Math.sin(note.phase * 3.0) * 0.22 * Math.exp(-note.age * 4.2) +
        Math.sin(note.phase * 4.0) * 0.11 * Math.exp(-note.age * 6.8) +
        Math.sin(note.phase * 5.0) * 0.055 * Math.exp(-note.age * 9.5) +
        Math.sin(note.phase * 6.0) * 0.028 * Math.exp(-note.age * 13.0) +
        Math.sin(note.phase * 7.0) * 0.014 * Math.exp(-note.age * 16.5);

      const hammerEnv = note.age < 0.02 ? smoothstep(0, 0.001, note.age) * Math.exp(-note.age * 240) : 0;
      const hammerThump = note.thumpLp.bp(pink * 0.6 + white * 0.4, 2100, 0.9) * hammerEnv * 0.22;

      const cutoffHz = clamp(4200 + note.vel * 2000, 4200, 6200);
      const voiceSig = note.lp.lp(harm * env + hammerThump, cutoffHz, 0.65) * note.vel * note.weight * 0.17;
      pianoL += voiceSig * (1 - note.pan);
      pianoR += voiceSig * note.pan;
    }

    // ------------------------------------------------------------------------
    // 6. Spacious Muted-Nylon / Marimba Pulse (Strictly 8th-Note Grid w/ Rests!)
    // ------------------------------------------------------------------------
    const pulseWindow =
      (t >= BAR_SEC && t < 7 * BAR_SEC ? smoothstep(BAR_SEC, BAR_SEC + 0.18, t) * 0.62 : 0) +
      (t >= 7 * BAR_SEC && t < 13 * BAR_SEC ? 0.76 : 0) +
      (t >= 13 * BAR_SEC && t < 18 * BAR_SEC ? 0.84 : 0) +
      (t >= climaxStart && t < climaxEnd ? 1.0 : 0) +
      (t >= 26 * BAR_SEC && t < 31 * BAR_SEC ? 0.84 : 0) +
      (t >= 32 * BAR_SEC && t < closingStart ? 0.82 * (1 - smoothstep(closingStart - 0.5, closingStart, t)) : 0);

    if (eighthIdx !== lastPulseStep) {
      lastPulseStep = eighthIdx;
      const stepVel = PULSE_REST_PATTERN[barEighth];
      if (stepVel > 0 && pulseWindow > 0.05 && !chord.isBridge && inBridge < 0.2) {
        const noteHz = chord.pulse[barEighth % chord.pulse.length];
        activePlucks.push({
          age: 0,
          hz: noteHz,
          phase: 0,
          vel: stepVel * pulseWindow,
          pan: (barEighth & 1) === 0 ? 0.38 : 0.62,
        });
      }
    }

    let pluckL = 0;
    let pluckR = 0;
    for (let p = activePlucks.length - 1; p >= 0; p -= 1) {
      const pl = activePlucks[p];
      pl.age += 1 / SAMPLE_RATE;
      if (pl.age > 0.65) {
        activePlucks.splice(p, 1);
        continue;
      }
      pl.phase += (TWO_PI * pl.hz) / SAMPLE_RATE;
      const env = smoothstep(0, 0.002, pl.age) * Math.exp(-pl.age / 0.21);
      const sig =
        (Math.sin(pl.phase) +
          Math.sin(pl.phase * 2.0) * 0.42 * Math.exp(-pl.age * 7.5) +
          Math.sin(pl.phase * 3.0) * 0.24 * Math.exp(-pl.age * 12.0) +
          Math.sin(pl.phase * 4.0) * 0.12 * Math.exp(-pl.age * 18.0) +
          Math.sin(pl.phase * 5.0) * 0.06 * Math.exp(-pl.age * 24.0)) *
        env *
        pl.vel *
        0.185;
      pluckL += sig * (1 - pl.pan);
      pluckR += sig * pl.pan;
    }
    const pulseCutoff = 5400 + 1400 * climaxLift;
    const pulseFiltL = svfPulseLpL.lp(pluckL, pulseCutoff, 0.65);
    const pulseFiltR = svfPulseLpR.lp(pluckR, pulseCutoff, 0.65);

    // ------------------------------------------------------------------------
    // 7. Cohesive Mid-Register Lyrical Kite Motif (Felt-Bell / Flute Lead)
    // ------------------------------------------------------------------------
    while (nextMelIdx < MELODY_NOTES.length && t >= MELODY_NOTES[nextMelIdx].t) {
      const mn = MELODY_NOTES[nextMelIdx];
      nextMelIdx += 1;
      activeMel.push({
        age: 0,
        dur: mn.dur,
        hz: mn.hz,
        vel: mn.vel,
        phase: 0,
        vibPhase: 0,
        pan: (nextMelIdx & 1) === 0 ? 0.44 : 0.56,
      });
    }

    let melL = 0;
    let melR = 0;
    for (let m = activeMel.length - 1; m >= 0; m -= 1) {
      const mn = activeMel[m];
      mn.age += 1 / SAMPLE_RATE;
      if (mn.age > mn.dur * 2.4) {
        activeMel.splice(m, 1);
        continue;
      }
      mn.vibPhase += (TWO_PI * 4.8) / SAMPLE_RATE;
      if (mn.vibPhase >= TWO_PI) mn.vibPhase -= TWO_PI;
      const vibDepth = 0.0022 * smoothstep(0.14, 0.42, mn.age);
      const instHz = mn.hz * (1 + Math.sin(mn.vibPhase) * vibDepth);
      mn.phase += (TWO_PI * instHz) / SAMPLE_RATE;
      if (mn.phase >= TWO_PI) mn.phase -= TWO_PI;

      const env = smoothstep(0, 0.022, mn.age) * Math.exp(-mn.age / (mn.dur * 0.66));
      const breath = mn.age < 0.055 ? smoothstep(0, 0.01, mn.age) * Math.exp(-mn.age * 46) * (pink * 0.6 + white * 0.4) * 0.08 : 0;
      const tone =
        (Math.sin(mn.phase) +
          Math.sin(mn.phase * 2.0) * 0.3 * Math.exp(-mn.age * 2.0) +
          Math.sin(mn.phase * 3.0) * 0.12 * Math.exp(-mn.age * 3.8) +
          Math.sin(mn.phase * 4.0) * 0.045 * Math.exp(-mn.age * 6.0)) *
          env +
        breath;
      const sig = tone * mn.vel * 0.175;
      melL += sig * (1 - mn.pan);
      melR += sig * mn.pan;
    }
    const melFiltL = svfMelLpL.lp(melL, 4400, 0.65);
    const melFiltR = svfMelLpR.lp(melR, 4400, 0.65);

    // ------------------------------------------------------------------------
    // 8. Silky 2-Beat Bridge Breath Swells (44.40-45.60s, 61.20-62.40s, 75.60-76.80s)
    // ------------------------------------------------------------------------
    let riserL = 0;
    let riserR = 0;
    const bridges = [
      { start: bridge1Detent, end: bridge1End, fA: 293.66, fB: 440.0, gain: 0.095 },
      { start: bridge2Detent, end: bridge2End, fA: 196.0, fB: 293.66, gain: 0.095 },
      { start: bridge3Detent, end: bridge3End, fA: 293.66, fB: 440.0, gain: 0.105 },
    ];
    for (let b = 0; b < bridges.length; b += 1) {
      const br = bridges[b];
      if (t >= br.start && t <= br.end) {
        const p = clamp((t - br.start) / (br.end - br.start), 0, 1);
        const rEnv = p * p * (1 - smoothstep(br.end - 0.1, br.end, t));
        const fc = 420 + p * p * 2200;
        riserL += svfRiserL.bp(pink, fc, 1.15) * rEnv * 0.16;
        riserR += svfRiserR.bp(pink, fc * 1.03, 1.15) * rEnv * 0.16;

        swellPhaseA += (TWO_PI * br.fA) / SAMPLE_RATE;
        swellPhaseB += (TWO_PI * br.fB) / SAMPLE_RATE;
        if (swellPhaseA >= TWO_PI) swellPhaseA -= TWO_PI;
        if (swellPhaseB >= TWO_PI) swellPhaseB -= TWO_PI;
        const harmSwell = (Math.sin(swellPhaseA) * 0.55 + Math.sin(swellPhaseB) * 0.45) * rEnv * br.gain;
        riserL += harmSwell * 0.96;
        riserR += harmSwell * 1.04;
      }
    }

    dryL[i] =
      (kickOut +
        bassMono +
        shakerL +
        rimOut * 0.97 +
        padFiltL +
        pianoL * (0.84 + 0.16 * sidechainGain) +
        pulseFiltL +
        melFiltL +
        riserL) *
      masterEnv;

    dryR[i] =
      (kickOut +
        bassMono +
        shakerR +
        rimOut * 1.03 +
        padFiltR +
        pianoR * (0.84 + 0.16 * sidechainGain) +
        pulseFiltR +
        melFiltR +
        riserR) *
      masterEnv;

    delSendL[i] = (pulseFiltL * 0.65 + melFiltL * 0.45 + pianoL * 0.16) * masterEnv;
    delSendR[i] = (pulseFiltR * 0.65 + melFiltR * 0.45 + pianoR * 0.16) * masterEnv;

    revSendL[i] =
      (padFiltL * 0.36 +
        pianoL * 0.48 +
        melFiltL * 0.62 +
        pulseFiltL * 0.32 +
        rimOut * 0.24 +
        shakerL * 0.14 +
        riserL * 0.55) *
      masterEnv;

    revSendR[i] =
      (padFiltR * 0.36 +
        pianoR * 0.48 +
        melFiltR * 0.62 +
        pulseFiltR * 0.32 +
        rimOut * 0.24 +
        shakerR * 0.14 +
        riserR * 0.55) *
      masterEnv;
  }

  // ==========================================================================
  // Mix Return + Warm Balanced Studio Mastering Bus (Mono <135 Hz)
  // ==========================================================================
  const reverb = createFdnReverb(0.75, 0.72);
  const delay = createPingPongDelay(BEAT_SEC * 0.75, 0.32);

  const hpfSubL = createBiquad('highpass', 30, 0.707);
  const hpfSubR = createBiquad('highpass', 30, 0.707);
  const lowWarmL = createBiquad('lowshelf', 135, 0.707, -2.4);
  const lowWarmR = createBiquad('lowshelf', 135, 0.707, -2.4);
  const mudCleanL = createBiquad('peaking', 280, 0.85, -3.4);
  const mudCleanR = createBiquad('peaking', 280, 0.85, -3.4);
  const silkyPresL = createBiquad('peaking', 2800, 0.65, 2.6);
  const silkyPresR = createBiquad('peaking', 2800, 0.65, 2.6);
  const silkyAirL = createBiquad('highshelf', 7400, 0.65, 2.2);
  const silkyAirR = createBiquad('highshelf', 7400, 0.65, 2.2);
  const safetyLpL = createBiquad('lowpass', 14500, 0.707);
  const safetyLpR = createBiquad('lowpass', 14500, 0.707);

  // 4th-order cascaded bass monoizer @ 135 Hz
  const monoLpL1 = createBiquad('lowpass', 135, 0.707);
  const monoLpL2 = createBiquad('lowpass', 135, 0.707);
  const monoLpR1 = createBiquad('lowpass', 135, 0.707);
  const monoLpR2 = createBiquad('lowpass', 135, 0.707);

  const outL = new Float32Array(NUM_SAMPLES);
  const outR = new Float32Array(NUM_SAMPLES);

  let compEnv = 0;
  const compAtk = 1 - Math.exp(-1 / (0.018 * SAMPLE_RATE));
  const compRel = 1 - Math.exp(-1 / (0.22 * SAMPLE_RATE));

  for (let i = 0; i < NUM_SAMPLES; i += 1) {
    const t = i / SAMPLE_RATE;
    if (t >= 100.6) {
      outL[i] = 0;
      outR[i] = 0;
      continue;
    }

    const del = delay(delSendL[i], delSendR[i]);
    const rev = reverb(revSendL[i] + del.l * 0.28, revSendR[i] + del.r * 0.28);

    let l = dryL[i] + del.l * 0.36 + rev.l * 0.4;
    let r = dryR[i] + del.r * 0.36 + rev.r * 0.4;

    l = safetyLpL(silkyAirL(silkyPresL(mudCleanL(lowWarmL(hpfSubL(l))))));
    r = safetyLpR(silkyAirR(silkyPresR(mudCleanR(lowWarmR(hpfSubR(r))))));

    const lLow = monoLpL2(monoLpL1(l));
    const rLow = monoLpR2(monoLpR1(r));
    const monoLow = (lLow + rLow) * 0.5;
    const lHi = l - lLow;
    const rHi = r - rLow;
    const midHi = (lHi + rHi) * 0.5;
    const sideHi = (lHi - rHi) * 0.5 * 0.76;

    l = monoLow + midHi + sideHi;
    r = monoLow + midHi - sideHi;

    const det = Math.max(Math.abs(l), Math.abs(r));
    compEnv += (det - compEnv) * (det > compEnv ? compAtk : compRel);
    const thresh = 0.44;
    let gain = 1;
    if (compEnv > thresh) {
      const overDb = 20 * Math.log10(compEnv / thresh);
      gain = Math.pow(10, -(overDb * 0.5) / 20); // Soft 2:1 bus glue
    }

    const busOut = 1 - smoothstep(98.6, 100.55, t);
    outL[i] = (Math.tanh(l * gain * 1.05) / 1.05) * busOut;
    outR[i] = (Math.tanh(r * gain * 1.05) / 1.05) * busOut;
  }

  return { outL, outR };
}

// ============================================================================
// 48 kHz Studio SFX Bank Synthesis
// ============================================================================

function normalizePeakStereo(left, right, targetLinear) {
  let peak = 1e-6;
  for (let i = 0; i < left.length; i += 1) {
    const p = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (p > peak) peak = p;
  }
  const g = targetLinear / peak;
  for (let i = 0; i < left.length; i += 1) {
    left[i] *= g;
    right[i] *= g;
  }
}

function synthSubImpact() {
  const dur = 1.45;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(101);
  const svfAirL = createCytomicSvf();
  const svfAirR = createCytomicSvf();
  const rev = createFdnReverb(0.6, 0.5);

  let subPhase = 0;
  let punchPhase = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();

    const subFreq = 38 + 56 * Math.exp(-t * 9.5);
    subPhase += (TWO_PI * subFreq) / SAMPLE_RATE;
    const subEnv = smoothstep(0, 0.005, t) * Math.exp(-t * 3.1);
    const sub = Math.tanh((Math.sin(subPhase) + 0.16 * Math.sin(subPhase * 2)) * 1.25) * subEnv * 0.7;

    const pFreq = 72 + 95 * Math.exp(-t * 62);
    punchPhase += (TWO_PI * pFreq) / SAMPLE_RATE;
    const pEnv = smoothstep(0, 0.0012, t) * Math.exp(-t * 36);
    const punch = Math.sin(punchPhase) * pEnv * 0.42;

    const airEnv = smoothstep(0, 0.015, t) * Math.exp(-t * 4.8);
    const aL = svfAirL.bp(ns.pink * 0.88 + ns.white * 0.12, 580 + 920 * Math.exp(-t * 6), 0.95) * airEnv * 0.24;
    const aR = svfAirR.bp(ns.pink * 0.86 + ns.white * 0.14, 610 + 920 * Math.exp(-t * 6), 0.95) * airEnv * 0.24;
    const r = rev(aL + punch * 0.2, aR + punch * 0.2);

    const fadeEnd = 1 - smoothstep(dur - 0.18, dur, t);
    L[i] = (sub + punch + aL + r.l * 0.42) * fadeEnd;
    R[i] = (sub + punch + aR + r.r * 0.42) * fadeEnd;
  }

  normalizePeakStereo(L, R, 0.68);
  return { L, R };
}

/**
 * Silky warm 0.58s air-wipe synced to 36f (0.60s) Freeze-Frame Bridge transitions.
 */
function synthAirWipe() {
  const dur = 0.58;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(202);
  const svfBandL = createCytomicSvf();
  const svfBandR = createCytomicSvf();
  const svfAir = createCytomicSvf();

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const u = t / dur;
    const env = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.8)), 1.75);
    const fc = 360 + 1620 * Math.sin(Math.PI * Math.pow(u, 0.72));
    const bL = svfBandL.bp(ns.pink * 0.92 + ns.white * 0.08, fc, 1.15);
    const bR = svfBandR.bp(ns.pink * 0.9 + ns.white * 0.1, fc * 1.05, 1.15);
    const sheen = svfAir.bp(ns.pink, 3600, 0.8) * 0.14;

    const pan = 0.42 + 0.16 * u;
    L[i] = (bL * (1 - pan) + sheen * 0.5) * env;
    R[i] = (bR * pan + sheen * 0.5) * env;
  }

  normalizePeakStereo(L, R, 0.32);
  return { L, R };
}

/**
 * Crisp tactile dual-transient mechanical detent for bridge & pill snaps.
 */
function synthPillDetent() {
  const dur = 0.28;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(303);
  const svfTickA = createCytomicSvf();
  const svfTickB = createCytomicSvf();
  const rev = createFdnReverb(0.34, 0.62);

  const modesA = [
    { hz: 1180, decay: 260, amp: 0.5, phase: 0 },
    { hz: 2440, decay: 340, amp: 0.38, phase: 0 },
    { hz: 4120, decay: 490, amp: 0.2, phase: 0 },
  ];
  const modesB = [
    { hz: 390, decay: 135, amp: 0.52, phase: 0 },
    { hz: 1480, decay: 250, amp: 0.4, phase: 0 },
    { hz: 2980, decay: 410, amp: 0.24, phase: 0 },
  ];
  let weightPhase = 0;

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();

    let hitA = 0;
    if (t < 0.045) {
      const impEnv = Math.exp(-t * 1400);
      const airTick = svfTickA.bp(ns.pink, 4600, 1.0) * Math.exp(-t * 900) * 0.52;
      let modal = 0;
      for (const m of modesA) {
        m.phase += (TWO_PI * m.hz) / SAMPLE_RATE;
        modal += Math.sin(m.phase) * Math.exp(-t * m.decay) * m.amp;
      }
      hitA = (modal * smoothstep(0, 0.00025, t) + airTick + ns.pink * impEnv * 0.42) * 0.92;
    }

    let hitB = 0;
    const tb = t - 0.016;
    if (tb >= 0 && tb < 0.11) {
      const wFreq = 90 + 50 * Math.exp(-tb * 105);
      weightPhase += (TWO_PI * wFreq) / SAMPLE_RATE;
      const weight = Math.sin(weightPhase) * Math.exp(-tb * 52) * smoothstep(0, 0.0005, tb) * 0.4;

      let modal = 0;
      for (const m of modesB) {
        m.phase += (TWO_PI * m.hz) / SAMPLE_RATE;
        modal += Math.sin(m.phase) * Math.exp(-tb * m.decay) * m.amp;
      }
      const snapAir = svfTickB.bp(ns.pink, 3600, 1.1) * Math.exp(-tb * 680) * 0.46;
      hitB = (weight + modal * smoothstep(0, 0.0003, tb) + snapAir) * 1.0;
    }

    const dry = hitA + hitB;
    const r = rev(dry * 0.42, dry * 0.42);
    const fadeEnd = 1 - smoothstep(dur - 0.04, dur, t);

    L[i] = (hitA * 1.04 + hitB * 0.96 + r.l * 0.2) * fadeEnd;
    R[i] = (hitA * 0.96 + hitB * 1.04 + r.r * 0.2) * fadeEnd;
  }

  normalizePeakStereo(L, R, 0.72);
  return { L, R };
}

/**
 * Soft ceramic/wood UI micro-click.
 */
function synthUiClick(variantIndex) {
  const dur = 0.095;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(400 + variantIndex * 37);
  const svfAir = createCytomicSvf();
  const svfBody = createCytomicSvf();

  const pitchScale = [0.95, 1.0, 1.05][variantIndex % 3];
  const modes = [
    { hz: 310 * pitchScale, decay: 195, amp: 0.34, phase: 0 },
    { hz: 980 * pitchScale, decay: 295, amp: 0.44, phase: 0 },
    { hz: 2050 * pitchScale, decay: 385, amp: 0.26, phase: 0 },
    { hz: 3680 * pitchScale, decay: 540, amp: 0.12, phase: 0 },
  ];

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const atk = smoothstep(0, 0.00025, t);

    let modal = 0;
    for (const m of modes) {
      m.phase += (TWO_PI * m.hz) / SAMPLE_RATE;
      modal += Math.sin(m.phase) * Math.exp(-t * m.decay) * m.amp;
    }

    const impAir = svfAir.bp(ns.pink, 4600 * pitchScale, 1.0) * Math.exp(-t * 1100) * 0.45;
    const impBody = svfBody.bp(ns.pink, 860 * pitchScale, 1.3) * Math.exp(-t * 460) * 0.4;
    const sig = (modal * atk + impAir + impBody) * (1 - smoothstep(dur - 0.015, dur, t));

    const pan = [0.47, 0.5, 0.53][variantIndex % 3];
    L[i] = sig * (1 - pan) * 2;
    R[i] = sig * pan * 2;
  }

  normalizePeakStereo(L, R, 0.32);
  return { L, R };
}

/**
 * Warm damped mechanical keycap thock.
 */
function synthKeyThock(variantIndex) {
  const dur = 0.105;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(500 + variantIndex * 53);
  const svfThock = createCytomicSvf();
  const svfLeaf = createCytomicSvf();
  const lpOut = createBiquad('lowpass', 3200, 0.707);

  const pitchScale = [0.92, 0.98, 1.04, 1.09][variantIndex % 4];
  const upstrokeAt = [0.025, 0.028, 0.024, 0.031][variantIndex % 4];
  let bodyPhase = 0;
  let cavityPhase = 0;

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();

    const bodyHz = (160 + 88 * Math.exp(-t * 190)) * pitchScale;
    bodyPhase += (TWO_PI * bodyHz) / SAMPLE_RATE;
    cavityPhase += (TWO_PI * 540 * pitchScale) / SAMPLE_RATE;

    const thump = Math.sin(bodyPhase) * Math.exp(-t * 125) * smoothstep(0, 0.0004, t) * 0.56;
    const cavity = Math.sin(cavityPhase) * Math.exp(-t * 240) * smoothstep(0, 0.0003, t) * 0.3;
    const thockNoise = svfThock.bp(ns.pink, 580 * pitchScale, 1.35) * Math.exp(-t * 280) * 0.65;
    const leafTick = svfLeaf.bp(ns.pink, 2400 * pitchScale, 1.15) * Math.exp(-t * 820) * 0.25;

    let upstroke = 0;
    const tu = t - upstrokeAt;
    if (tu >= 0 && tu < 0.018) {
      upstroke = ns.pink * Math.exp(-tu * 460) * 0.12;
    }

    const raw = lpOut(thump + cavity + thockNoise + leafTick + upstroke);
    const sig = raw * (1 - smoothstep(dur - 0.014, dur, t));

    const pan = [0.46, 0.49, 0.52, 0.54][variantIndex % 4];
    L[i] = sig * (1 - pan) * 2;
    R[i] = sig * pan * 2;
  }

  normalizePeakStereo(L, R, 0.27);
  return { L, R };
}

/**
 * Pure warm harmonic closing resolve chime (Dadd9: D4-A4-D5-E5-A5, ZERO 3:1 FM).
 */
function synthChimeResolve() {
  const dur = 3.8;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rev = createFdnReverb(0.78, 0.52);
  const lpOutL = createBiquad('lowpass', 2600, 0.707);
  const lpOutR = createBiquad('lowpass', 2600, 0.707);

  const notes = [
    { hz: 293.66, delay: 0.0, amp: 0.34, decay: 1.75, pan: 0.44, phase: 0 }, // D4
    { hz: 440.0, delay: 0.055, amp: 0.34, decay: 1.65, pan: 0.56, phase: 0 }, // A4
    { hz: 587.33, delay: 0.11, amp: 0.28, decay: 1.5, pan: 0.4, phase: 0 }, // D5
    { hz: 659.25, delay: 0.17, amp: 0.26, decay: 1.4, pan: 0.6, phase: 0 }, // E5
    { hz: 880.0, delay: 0.23, amp: 0.15, decay: 1.2, pan: 0.5, phase: 0 }, // A5
  ];

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    let dL = 0;
    let dR = 0;

    for (const note of notes) {
      const nt = t - note.delay;
      if (nt < 0) continue;
      note.phase += (TWO_PI * note.hz) / SAMPLE_RATE;
      if (note.phase >= TWO_PI) note.phase -= TWO_PI;
      const env = smoothstep(0, 0.018, nt) * Math.exp(-nt / note.decay);
      const sig =
        (Math.sin(note.phase) +
          Math.sin(note.phase * 2.0) * 0.24 * Math.exp(-nt * 2.8) +
          Math.sin(note.phase * 3.0) * 0.08 * Math.exp(-nt * 5.5)) *
        env *
        note.amp;
      dL += sig * (1 - note.pan);
      dR += sig * note.pan;
    }

    const r = rev(dL * 0.8, dR * 0.8);
    const fadeEnd = 1 - smoothstep(dur - 0.5, dur, t);
    L[i] = lpOutL(dL * 0.65 + r.l * 0.62) * fadeEnd;
    R[i] = lpOutR(dR * 0.65 + r.r * 0.62) * fadeEnd;
  }

  normalizePeakStereo(L, R, 0.4);
  return { L, R };
}

// ============================================================================
// Main Build Pipeline
// ============================================================================

async function writeSfxWav(filename, { L, R }, seed) {
  const fullPath = path.join(SFX_DIR, filename);
  const wav = encodeWavStereo16(L, R, SAMPLE_RATE, seed);
  await fs.writeFile(fullPath, wav);
  return { filename, bytes: wav.length, durationSec: (L.length / SAMPLE_RATE).toFixed(3) };
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(AUDIO_DIR, { recursive: true });
  await fs.mkdir(SFX_DIR, { recursive: true });

  for (const legacyPath of LEGACY_BED_PATHS) {
    await fs.rm(legacyPath, { force: true }).catch(() => {});
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kite-audio-v10-'));
  try {
    let sourceBedPath;
    let usingCustomBed = false;

    if (fsSync.existsSync(CUSTOM_BED_PATH)) {
      usingCustomBed = true;
      sourceBedPath = CUSTOM_BED_PATH;
      console.log(`[audio] Found custom override bed at ${CUSTOM_BED_PATH}; mastering to 48 kHz -14.0 LUFS...`);
    } else {
      console.log(
        `[audio] Synthesizing ${DURATION_SEC.toFixed(1)}s 48 kHz ${BPM}-BPM stereo v10 musical score bed (${TOTAL_BARS} bars)...`,
      );
      const { outL, outR } = synthesizeScoreBedBuffers();
      sourceBedPath = path.join(tmpDir, 'raw-score-24bit.wav');
      await fs.writeFile(sourceBedPath, encodeWavStereo24(outL, outR, SAMPLE_RATE));
    }

    const loudStats = await masterWithFfmpegLoudnorm(sourceBedPath, BED_OUT_PATH, {
      targetI: -14.0,
      targetTp: -1.8,
      targetLra: 9.5,
      trimSec: usingCustomBed ? DURATION_SEC : null,
    });

    console.log(
      `[audio] Mastered ${path.basename(BED_OUT_PATH)} (${usingCustomBed ? 'custom-bed' : 'procedural DSP'}) -> I=${loudStats.output_i} LUFS, TP=${loudStats.output_tp} dBTP, LRA=${loudStats.output_lra} LU`,
    );

    const sfxSpecs = [
      ['sub-impact.wav', synthSubImpact(), 1101],
      ['air-wipe.wav', synthAirWipe(), 1102],
      ['pill-detent.wav', synthPillDetent(), 1103],
      ['click-1.wav', synthUiClick(0), 1104],
      ['click-2.wav', synthUiClick(1), 1105],
      ['click-3.wav', synthUiClick(2), 1106],
      ['key-1.wav', synthKeyThock(0), 1107],
      ['key-2.wav', synthKeyThock(1), 1108],
      ['key-3.wav', synthKeyThock(2), 1109],
      ['key-4.wav', synthKeyThock(3), 1110],
      ['chime-resolve.wav', synthChimeResolve(), 1111],
    ];

    const written = [];
    for (const [name, buffers, seed] of sfxSpecs) {
      written.push(await writeSfxWav(name, buffers, seed));
    }

    console.log(
      `[audio] Generated ${written.length} 48 kHz SFX stems under ${SFX_DIR} in ${((Date.now() - t0) / 1000).toFixed(2)}s:`,
    );
    for (const item of written) {
      console.log(`  - ${item.filename} (${item.durationSec}s, ${(item.bytes / 1024).toFixed(1)} KB)`);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[audio] Generation failed:', err);
  process.exit(1);
});
