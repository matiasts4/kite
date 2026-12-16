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
const BED_OUT_PATH = path.join(AUDIO_DIR, 'v11-score-bed.wav');
const CUSTOM_BED_PATH = path.join(AUDIO_DIR, 'custom-bed.wav');
const LEGACY_BED_PATHS = [
  path.join(AUDIO_DIR, 'v10-score-bed.wav'),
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
const BPM = 112.5;
const BEAT_SEC = 60 / BPM; // 0.5333333333s (32 exact frames @ 60fps)
const BAR_SEC = BEAT_SEC * 4; // 2.1333333333s (128 exact frames @ 60fps)
const TOTAL_BARS = 41; // 87.4667s (5248 exact frames @ 60fps)
const DURATION_SEC = 88.0; // 41 bars + 0.533s clean silence tail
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
 * Physical-modeled Karplus-Strong plucked string voice with exact RT60 damping
 * and warm woody body excitation.
 */
function createKarplusPluck(hz, decaySec, brightness, vel, pan, rng) {
  const exactDelay = clamp(SAMPLE_RATE / hz - 0.5, 16, SAMPLE_RATE * 0.05);
  const intDelay = Math.floor(exactDelay);
  const frac = exactDelay - intDelay;
  const size = intDelay + 3;
  const buf = new Float32Array(size);

  // Warm woody excitation: low-passed noise + subtle fundamental impulse
  let lpState = 0;
  const excCoeff = clamp(0.28 + brightness * 0.48, 0.2, 0.85);
  for (let i = 0; i < size; i += 1) {
    const n = rng();
    lpState += (n - lpState) * excCoeff;
    const fund = Math.sin((TWO_PI * i) / exactDelay) * 0.28;
    buf[i] = lpState * 0.78 + fund;
  }

  // Pitch-compensated damping factor for consistent musical decay
  const loopGain = clamp(Math.pow(0.0015, 1 / Math.max(12, decaySec * hz)), 0.96, 0.9965);
  const blend = clamp(0.32 + brightness * 0.18, 0.2, 0.5);
  let idx = 0;
  let prev = 0;
  let age = 0;

  return {
    pan,
    vel,
    maxAge: decaySec * 1.35,
    isDone() {
      return age > this.maxAge;
    },
    step() {
      age += 1 / SAMPLE_RATE;
      const r0 = (idx - intDelay + size) % size;
      const r1 = (r0 - 1 + size) % size;
      const delayed = buf[r0] * (1 - frac) + buf[r1] * frac;
      const filtered = (delayed * (1 - blend) + prev * blend) * loopGain;
      prev = delayed;
      buf[idx] = filtered;
      idx = (idx + 1) % size;
      const env = smoothstep(0, 0.0012, age) * (1 - smoothstep(this.maxAge - 0.04, this.maxAge, age));
      return delayed * env * vel;
    },
  };
}

/**
 * 8-channel modulated Walsh-Hadamard FDN reverb with 240 Hz wet HPF & warm damping.
 */
function createFdnReverb(feedback = 0.78, dampCoeff = 0.56) {
  const hpfL = createBiquad('highpass', 240, 0.707);
  const hpfR = createBiquad('highpass', 240, 0.707);
  const preDelayLen = Math.round(SAMPLE_RATE * 0.024);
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
 * Tempo-locked dotted-eighth ping-pong delay (0.400s @ 112.5 BPM) with warm LPF feedback.
 */
function createPingPongDelay(delaySec = BEAT_SEC * 0.75, feedback = 0.34) {
  const len = Math.max(64, Math.round(SAMPLE_RATE * delaySec));
  const bufL = new Float32Array(len);
  const bufR = new Float32Array(len);
  const hpfL = createBiquad('highpass', 280, 0.707);
  const hpfR = createBiquad('highpass', 280, 0.707);
  const lpfL = createBiquad('lowpass', 3900, 0.707);
  const lpfR = createBiquad('lowpass', 3900, 0.707);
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
// WAV Encoding, Diagnostics & Bundled FFmpeg 2-Pass Linear Loudnorm Mastering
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

function decodeWavStereo16(buf) {
  let pos = 12;
  let dataOffset = 44;
  let dataSize = buf.length - 44;
  while (pos + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', pos, pos + 4);
    const chunkSize = buf.readUInt32LE(pos + 4);
    if (chunkId === 'data') {
      dataOffset = pos + 8;
      dataSize = Math.min(chunkSize, buf.length - dataOffset);
      break;
    }
    pos += 8 + chunkSize + (chunkSize & 1);
  }
  const numFrames = Math.floor(dataSize / 4);
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);
  let offset = dataOffset;
  for (let i = 0; i < numFrames; i += 1) {
    left[i] = buf.readInt16LE(offset) / 32768;
    right[i] = buf.readInt16LE(offset + 2) / 32768;
    offset += 4;
  }
  return { left, right };
}

function measureBandRmsAndTail(left, right) {
  const bands = [
    { name: 'Sub (20-110 Hz)', lo: 20, hi: 110 },
    { name: 'LowMid (110-400 Hz)', lo: 110, hi: 400 },
    { name: 'Mid (400-2500 Hz)', lo: 400, hi: 2500 },
    { name: 'Presence (2.5-6 kHz)', lo: 2500, hi: 6000 },
    { name: 'Air (6-16 kHz)', lo: 6000, hi: 16000 },
  ].map((b) => ({
    ...b,
    hpL: createBiquad('highpass', b.lo, 0.707),
    lpL: createBiquad('lowpass', b.hi, 0.707),
    hpR: createBiquad('highpass', b.lo, 0.707),
    lpR: createBiquad('lowpass', b.hi, 0.707),
    sumSq: 0,
  }));

  let clipped = 0;
  let peak = 0;
  let tailSumSq = 0;
  const tailStartIdx = Math.floor(87.2 * SAMPLE_RATE);
  let tailCount = 0;

  for (let i = 0; i < left.length; i += 1) {
    const l = left[i];
    const r = right[i];
    const absMax = Math.max(Math.abs(l), Math.abs(r));
    if (absMax > peak) peak = absMax;
    if (absMax >= 0.999) clipped += 1;

    if (i >= tailStartIdx) {
      tailSumSq += (l * l + r * r) * 0.5;
      tailCount += 1;
    }

    for (let b = 0; b < bands.length; b += 1) {
      const band = bands[b];
      const bl = band.lpL(band.hpL(l));
      const br = band.lpR(band.hpR(r));
      band.sumSq += (bl * bl + br * br) * 0.5;
    }
  }

  const bandResults = bands.map((b) => {
    const rms = Math.sqrt(b.sumSq / Math.max(1, left.length));
    const db = rms > 1e-10 ? 20 * Math.log10(rms) : -120;
    return { name: b.name, db: db.toFixed(2) };
  });

  const tailRms = Math.sqrt(tailSumSq / Math.max(1, tailCount));
  const tailDb = tailRms > 1e-10 ? `${(20 * Math.log10(tailRms)).toFixed(2)} dBFS` : '-inf dBFS';
  const peakDb = peak > 1e-10 ? `${(20 * Math.log10(peak)).toFixed(2)} dBFS` : '-inf dBFS';

  return { bandResults, tailDb, peakDb, clipped };
}

function measurePeakFrame(left, right) {
  let maxVal = 0;
  let maxIdx = 0;
  for (let i = 0; i < left.length; i += 1) {
    const v = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (v > maxVal) {
      maxVal = v;
      maxIdx = i;
    }
  }
  return ((maxIdx / SAMPLE_RATE) * 60).toFixed(2);
}

async function masterWithFfmpegLoudnorm(
  inputPath,
  outputPath,
  { targetI = -14.0, targetTp = -1.6, targetLra = 8.0, trimSec = null } = {},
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
  const outStats = outMatch ? JSON.parse(outMatch[0]) : m;
  return { pass1: m, pass2: outStats };
}

// ============================================================================
// Pure Diatonic D Dorian / D Natural Minor Harmonic Dictionary (Zero Clashes)
// ============================================================================

const CHORD_PALETTE = {
  Dm9: {
    name: 'Dm9',
    bassHz: 73.42, // D2
    voicing: [174.61, 220.0, 261.63, 329.63, 587.33], // F3, A3, C4, E4, D5
    arp: [293.66, 440.0, 523.25, 659.25, 587.33, 440.0, 659.25, 880.0],
  },
  Bbmaj7add9: {
    name: 'Bbmaj7(add9)',
    bassHz: 58.27, // Bb1
    voicing: [146.83, 220.0, 261.63, 349.23, 587.33], // D3, A3, C4, F4, D5
    arp: [293.66, 349.23, 440.0, 587.33, 523.25, 440.0, 587.33, 698.46],
  },
  Cadd9: {
    name: 'Cadd9',
    bassHz: 65.41, // C2
    voicing: [164.81, 220.0, 293.66, 392.0, 523.25], // E3, A3, D4, G4, C5
    arp: [261.63, 392.0, 440.0, 587.33, 523.25, 392.0, 587.33, 783.99],
  },
  Fmaj9: {
    name: 'Fmaj9',
    bassHz: 87.31, // F2
    voicing: [174.61, 220.0, 329.63, 392.0, 523.25], // F3, A3, E4, G4, C5
    arp: [349.23, 440.0, 523.25, 659.25, 783.99, 659.25, 523.25, 880.0],
  },
  Gm9: {
    name: 'Gm9',
    bassHz: 98.0, // G2
    voicing: [196.0, 233.08, 349.23, 440.0, 587.33], // G3, Bb3, F4, A4, D5
    arp: [293.66, 392.0, 466.16, 587.33, 698.46, 587.33, 466.16, 783.99],
  },
  Am7_11: {
    name: 'Am7(11)',
    bassHz: 55.0, // A1
    voicing: [164.81, 196.0, 261.63, 293.66, 440.0], // E3, G3, C4, D4, A4
    arp: [220.0, 329.63, 392.0, 523.25, 587.33, 523.25, 392.0, 659.25],
  },
  Dsus2: {
    name: 'Dsus2',
    bassHz: 73.42, // D2
    voicing: [146.83, 220.0, 329.63, 440.0, 587.33], // D3, A3, E4, A4, D5
    arp: [293.66, 440.0, 659.25, 880.0, 659.25, 440.0, 587.33, 880.0],
  },
  Gsus2: {
    name: 'Gsus2',
    bassHz: 98.0, // G2
    voicing: [146.83, 196.0, 293.66, 392.0, 587.33], // D3, G3, D4, G4, D5
    arp: [293.66, 392.0, 587.33, 783.99, 587.33, 392.0, 587.33, 880.0],
  },
  Dadd9: {
    name: 'Dadd9',
    bassHz: 73.42, // D2
    voicing: [146.83, 220.0, 329.63, 440.0, 587.33], // D3, A3, E4, A4, D5
    arp: [293.66, 440.0, 659.25, 880.0, 587.33, 440.0, 659.25, 880.0],
  },
};

function barSeg(startBar, endBar, chord, { velScale, rhodesBeats, isBridge = false, decay = 1.6 } = {}) {
  const start = startBar * BAR_SEC;
  const end = endBar * BAR_SEC;
  const rhodesStrikes = (rhodesBeats ?? []).map((b) => start + b * BEAT_SEC);
  return {
    startBar,
    endBar,
    start,
    end,
    ...chord,
    velScale,
    rhodesStrikes,
    isBridge,
    decay,
  };
}

// ============================================================================
// Locked 41-Bar / 112.5 BPM Musical Timeline (88.00s, Exact Bar Beat 1 Cuts)
// ============================================================================

const CHORD_SEGMENTS = [
  // Bar 0-2 (0.000-4.267s, 2 bars): Scene01ColdOpen — Dark obsidian swell + Bar 2 drop
  barSeg(0, 2, CHORD_PALETTE.Dm9, { velScale: 0.48, rhodesBeats: [0, 4], decay: 2.0 }),

  // Bar 2-7 (4.267-14.933s, 5 bars): Scene02ComplexThread (01 · THREAD)
  barSeg(2, 4, CHORD_PALETTE.Bbmaj7add9, { velScale: 0.74, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(4, 6, CHORD_PALETTE.Cadd9, { velScale: 0.78, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(6, 7, CHORD_PALETTE.Am7_11, { velScale: 0.8, rhodesBeats: [0, 2.5] }),

  // Bar 7-12 (14.933-25.600s, 5 bars): Scene03AgenticBrowser (02 · BROWSER QA)
  barSeg(7, 9, CHORD_PALETTE.Dm9, { velScale: 0.84, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(9, 11, CHORD_PALETTE.Bbmaj7add9, { velScale: 0.86, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(11, 12, CHORD_PALETTE.Cadd9, { velScale: 0.88, rhodesBeats: [0, 2.5] }),

  // Bar 12-16 (25.600-34.133s, 4 bars): Scene04SubagentsExpanded (03 · SUBAGENTS)
  barSeg(12, 14, CHORD_PALETTE.Fmaj9, { velScale: 0.9, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(14, 15, CHORD_PALETTE.Cadd9, { velScale: 0.92, rhodesBeats: [0, 2.5] }),
  barSeg(15, 16, CHORD_PALETTE.Am7_11, { velScale: 0.94, rhodesBeats: [0, 2.5] }),

  // Bar 16-17 (34.133-36.267s, 1 bar): Scene05SwarmBridge — Breath 1 (detent f=2112 / Beat 3)
  barSeg(16, 17, CHORD_PALETTE.Dsus2, { velScale: 0.52, rhodesBeats: [0], isBridge: true, decay: 2.1 }),

  // Bar 17-22 (36.267-46.933s, 5 bars): Scene06KiteSwarmPack (04 · KITESWARM) — HERO CLIMAX LIFT!
  barSeg(17, 19, CHORD_PALETTE.Bbmaj7add9, { velScale: 1.05, rhodesBeats: [0, 1.5, 2.5, 4, 5.5, 6.5] }),
  barSeg(19, 21, CHORD_PALETTE.Cadd9, { velScale: 1.08, rhodesBeats: [0, 1.5, 2.5, 4, 5.5, 6.5] }),
  barSeg(21, 22, CHORD_PALETTE.Dm9, { velScale: 1.1, rhodesBeats: [0, 1.5, 2.5] }),

  // Bar 22-24 (46.933-51.200s, 2 bars): Scene07ArgosVoiceAndPacks — Lush electro-groove
  barSeg(22, 23, CHORD_PALETTE.Fmaj9, { velScale: 0.92, rhodesBeats: [0, 2.0], decay: 1.9 }),
  barSeg(23, 24, CHORD_PALETTE.Gm9, { velScale: 0.94, rhodesBeats: [0, 2.0], decay: 1.9 }),

  // Bar 24-25 (51.200-53.333s, 1 bar): Scene08AgentsBridge — Breath 2 (detent f=3136 / Beat 3)
  barSeg(24, 25, CHORD_PALETTE.Gsus2, { velScale: 0.52, rhodesBeats: [0], isBridge: true, decay: 2.1 }),

  // Bar 25-30 (53.333-64.000s, 5 bars): Scene09AgentsExecute (05 · AGENTS HUB)
  barSeg(25, 27, CHORD_PALETTE.Gm9, { velScale: 0.92, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(27, 29, CHORD_PALETTE.Fmaj9, { velScale: 0.92, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(29, 30, CHORD_PALETTE.Am7_11, { velScale: 0.9, rhodesBeats: [0, 2.5] }),

  // Bar 30-31 (64.000-66.133s, 1 bar): Scene10ModeSwitch — Breath 3 (detent f=3904 / Beat 3)
  barSeg(30, 31, CHORD_PALETTE.Dsus2, { velScale: 0.52, rhodesBeats: [0], isBridge: true, decay: 2.1 }),

  // Bar 31-36 (66.133-76.800s, 5 bars): Scene11RealAgyCode (06 · CODE)
  barSeg(31, 33, CHORD_PALETTE.Dm9, { velScale: 0.9, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(33, 35, CHORD_PALETTE.Fmaj9, { velScale: 0.92, rhodesBeats: [0, 2.5, 4, 6.5] }),
  barSeg(35, 36, CHORD_PALETTE.Gm9, { velScale: 0.9, rhodesBeats: [0, 2.5] }),

  // Bar 36-41+ (76.800-88.000s, 5 bars + tail): Scene12UnifiedClosing — Dadd9 resolve @ Bar 39 (83.200s)
  barSeg(36, 37, CHORD_PALETTE.Bbmaj7add9, { velScale: 0.62, rhodesBeats: [0, 2], decay: 2.0 }),
  barSeg(37, 39, CHORD_PALETTE.Cadd9, { velScale: 0.56, rhodesBeats: [0, 2.5, 4, 6.5], decay: 2.1 }),
  barSeg(39, TOTAL_BARS + 0.5, CHORD_PALETTE.Dadd9, { velScale: 0.52, rhodesBeats: [0], decay: 3.4 }),
];

function mNote(bar, beatInBar, hz, beatsDur, vel) {
  return {
    t: bar * BAR_SEC + beatInBar * BEAT_SEC,
    hz,
    dur: beatsDur * BEAT_SEC,
    vel,
  };
}

// Soaring progressive electronic top motif (quantized to 112.5 BPM)
const MELODY_NOTES = [
  // Cold Open (Bar 0-1): atmospheric call
  mNote(0, 1.0, 880.0, 1.5, 0.34), // A5
  mNote(0, 2.5, 698.46, 1.5, 0.32), // F5
  mNote(1, 0.0, 659.25, 2.0, 0.36), // E5

  // Scene 03 Browser QA (Bars 7-11)
  mNote(7, 1.0, 698.46, 1.5, 0.52),
  mNote(7, 2.5, 880.0, 1.75, 0.56),
  mNote(8, 0.0, 783.99, 1.5, 0.52),
  mNote(8, 1.5, 659.25, 2.0, 0.48),
  mNote(11, 1.0, 880.0, 1.5, 0.54),
  mNote(11, 2.5, 783.99, 1.5, 0.52),

  // Scene 06 La Manada Hero Climax (Bars 17-21): soaring top motif
  mNote(17, 1.0, 698.46, 1.5, 0.72), // F5
  mNote(17, 2.0, 880.0, 1.75, 0.76), // A5
  mNote(17, 3.5, 1046.5, 1.75, 0.78), // C6
  mNote(18, 1.0, 880.0, 1.5, 0.74), // A5
  mNote(18, 2.0, 783.99, 2.0, 0.7), // G5

  mNote(19, 1.0, 659.25, 1.5, 0.72), // E5
  mNote(19, 2.0, 783.99, 1.75, 0.76), // G5
  mNote(19, 3.5, 880.0, 1.75, 0.78), // A5
  mNote(20, 1.0, 783.99, 1.5, 0.74), // G5
  mNote(20, 2.0, 659.25, 2.0, 0.7), // E5

  mNote(21, 0.5, 880.0, 1.5, 0.78), // A5
  mNote(21, 2.0, 783.99, 1.5, 0.74), // G5
  mNote(21, 3.0, 698.46, 1.25, 0.72), // F5

  // Scene 07 Argos Voice & Packs (Bars 22-23): crystalline shimmer
  mNote(22, 0.0, 1046.5, 2.0, 0.62), // C6
  mNote(22, 2.0, 880.0, 2.0, 0.6), // A5
  mNote(23, 0.0, 783.99, 2.0, 0.6), // G5
  mNote(23, 2.0, 587.33, 2.0, 0.58), // D5

  // Scene 11 Code Mode (Bars 31-35)
  mNote(31, 1.0, 698.46, 1.5, 0.58),
  mNote(31, 2.5, 880.0, 1.75, 0.62),
  mNote(32, 0.0, 783.99, 1.5, 0.58),
  mNote(32, 1.5, 659.25, 2.0, 0.54),
  mNote(34, 1.0, 880.0, 1.5, 0.58),
  mNote(34, 2.5, 783.99, 1.5, 0.56),
  mNote(35, 1.0, 587.33, 2.25, 0.54),

  // Scene 12 Unified Closing (Bars 36-40): luminous Bar 39 resolution
  mNote(36, 1.0, 698.46, 1.75, 0.48),
  mNote(37, 1.0, 880.0, 1.75, 0.48),
  mNote(38, 1.0, 783.99, 2.0, 0.44),
  mNote(39, 0.0, 659.25, 4.2, 0.48), // E5 (9th over Dadd9)
  mNote(39, 0.5, 880.0, 3.8, 0.44), // A5
];

function buildRhodesEvents() {
  const events = [];
  for (const seg of CHORD_SEGMENTS) {
    for (const st of seg.rhodesStrikes) {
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

  const nextNoise = createPinkNoise(20261214);
  const rngHuman = makeRng(707071);
  const rngPluck = makeRng(884422);

  // Dedicated per-voice Cytomic SVFs
  const svfPadL = createCytomicSvf();
  const svfPadR = createCytomicSvf();
  const svfBass1 = createCytomicSvf();
  const svfBass2 = createCytomicSvf();
  const svfKickClick = createCytomicSvf();
  const svfHatHp = createCytomicSvf();
  const svfClapBp = createCytomicSvf();
  const svfClapAir = createCytomicSvf();
  const svfTomLp = createCytomicSvf();
  const svfPluckLpL = createCytomicSvf();
  const svfPluckLpR = createCytomicSvf();
  const svfMelLpL = createCytomicSvf();
  const svfMelLpR = createCytomicSvf();
  const svfRiserL = createCytomicSvf();
  const svfRiserR = createCytomicSvf();

  // 3-voice Unison Dual-Bank Crossfaded Warm Analog Polysynth
  const numPadVoices = 5;
  const padBankA = {
    freqs: new Float64Array(CHORD_SEGMENTS[0].voicing),
    phasesC: new Float64Array(numPadVoices),
    phasesL: new Float64Array(numPadVoices),
    phasesR: new Float64Array(numPadVoices),
  };
  const padBankB = {
    freqs: new Float64Array(CHORD_SEGMENTS[0].voicing),
    phasesC: new Float64Array(numPadVoices),
    phasesL: new Float64Array(numPadVoices),
    phasesR: new Float64Array(numPadVoices),
  };
  let activePadBank = 0;
  let padXfade = 1.0;
  const padXfadeInc = 1 / (0.4 * SAMPLE_RATE);
  let lastSegIdx = 0;
  let chorusLfoPhase = 0;
  const chorusLfoInc = (TWO_PI * 0.24) / SAMPLE_RATE;

  // Driving Rolling Analog Bassline (Mono sub <110 Hz + resonant mid-bass)
  let bassPhase = 0;
  let bassPulsePhase = 0;
  let bassSubPhase = 0;
  let bassFreqSmooth = CHORD_SEGMENTS[0].bassHz;
  let bassTargetHz = CHORD_SEGMENTS[0].bassHz;
  let bassEnv = 0;
  let lastBassStep = -1;
  const bassSmoothCoeff = 1 - Math.exp(-1 / (0.006 * SAMPLE_RATE));
  const bassDecayCoeff = Math.exp(-1 / (0.165 * SAMPLE_RATE));

  // Punchy Studio Kick (155 Hz -> 47 Hz, analog saturation, 2.2 kHz leather click)
  let kickActive = false;
  let kickAge = 0;
  let kickPhase = 0;
  let kickVel = 0;
  let kickDuckEnv = 0;
  const kickAttackCoeff = 1 - Math.exp(-1 / (0.0025 * SAMPLE_RATE));
  const kickReleaseCoeff = 1 - Math.exp(-1 / (0.145 * SAMPLE_RATE));

  // Expressive Tremolo Rhodes Keys
  const rhodesEvents = buildRhodesEvents();
  let nextRhodesIdx = 0;
  const activeRhodesNotes = [];
  let tremPhase = 0;
  const tremInc = (TWO_PI * 4.2) / SAMPLE_RATE;

  // Physical-Modeled Karplus-Strong Plucked Arp
  const ARP_REST_PATTERN = [1.0, 0.48, 0.82, 0.56, 0.92, 0, 0.78, 0.58, 1.0, 0.45, 0.86, 0, 0.72, 0.52, 0.9, 0.44];
  const activePlucks = [];
  let lastArpStep = -1;

  // Progressive Top Motif
  let nextMelIdx = 0;
  const activeMel = [];

  // Multi-Tap Studio Clap/Snare, Humanized Hats & Pre-Drop Tom Fills
  let lastHatStep = -1;
  let lastKickStep = -1;
  let lastClapStep = -1;
  let lastFillStep = -1;

  let hatAge = 1;
  let hatVel = 0;
  let hatPan = 0.5;
  let hatDecay = 64;
  const hatHumanVels = Array.from({ length: 16 }, (_, idx) => {
    const pattern = [0.46, 0.24, 0.88, 0.34, 0.5, 0.26, 0.92, 0.38, 0.48, 0.26, 0.86, 0.36, 0.54, 0.28, 0.95, 0.42];
    return pattern[idx] * (0.94 + rngHuman() * 0.06);
  });

  let clapAge = 1;
  let clapVel = 0;
  let clapBodyPhase = 0;

  let tomActive = false;
  let tomAge = 0;
  let tomPhase = 0;
  let tomStartHz = 180;
  let tomEndHz = 92;
  let tomVel = 0;

  let swellPhaseA = 0;
  let swellPhaseB = 0;

  const sixteenthDur = BEAT_SEC * 0.25; // 0.1333s (8 exact frames @ 60fps)

  // Exact v11 timing anchors @ 112.5 BPM
  const dropBar2 = 2 * BAR_SEC; // 4.267s
  const browserStart = 7 * BAR_SEC; // 14.933s
  const subagentsStart = 12 * BAR_SEC; // 25.600s

  const bridge1Start = 16 * BAR_SEC; // 34.133s
  const bridge1End = 17 * BAR_SEC; // 36.267s
  const bridge1Detent = bridge1Start + 2 * BEAT_SEC; // 35.200s (Beat 3)

  const climaxStart = 17 * BAR_SEC; // 36.267s
  const climaxEnd = 22 * BAR_SEC; // 46.933s

  const argosStart = 22 * BAR_SEC; // 46.933s
  const argosEnd = 24 * BAR_SEC; // 51.200s

  const bridge2Start = 24 * BAR_SEC; // 51.200s
  const bridge2End = 25 * BAR_SEC; // 53.333s
  const bridge2Detent = bridge2Start + 2 * BEAT_SEC; // 52.267s (Beat 3)

  const agentsEnd = 30 * BAR_SEC; // 64.000s

  const bridge3Start = 30 * BAR_SEC; // 64.000s
  const bridge3End = 31 * BAR_SEC; // 66.133s
  const bridge3Detent = bridge3Start + 2 * BEAT_SEC; // 65.067s (Beat 3)

  const closingStart = 36 * BAR_SEC; // 76.800s
  const resolveStart = 39 * BAR_SEC; // 83.200s

  for (let i = 0; i < NUM_SAMPLES; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const white = ns.white;
    const pink = ns.pink;

    const masterIn = smoothstep(0.0, 0.06, t);
    const masterOut = 1 - smoothstep(85.2, 87.15, t);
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

    const bridge1Env =
      t >= bridge1Start && t <= bridge1End
        ? smoothstep(bridge1Start, bridge1Start + 0.05, t) * (1 - smoothstep(bridge1End - 0.05, bridge1End, t))
        : 0;
    const bridge2Env =
      t >= bridge2Start && t <= bridge2End
        ? smoothstep(bridge2Start, bridge2Start + 0.05, t) * (1 - smoothstep(bridge2End - 0.05, bridge2End, t))
        : 0;
    const bridge3Env =
      t >= bridge3Start && t <= bridge3End
        ? smoothstep(bridge3Start, bridge3Start + 0.05, t) * (1 - smoothstep(bridge3End - 0.05, bridge3End, t))
        : 0;
    const inBridge = Math.max(bridge1Env, bridge2Env, bridge3Env);

    // Section energy envelopes
    const grooveRise = smoothstep(dropBar2 - 0.03, dropBar2 + 0.03, t);
    const grooveExit = 1 - smoothstep(closingStart - 0.06, closingStart + 0.1, t);
    const browserDrive =
      t >= browserStart && t <= subagentsStart
        ? smoothstep(browserStart, browserStart + 0.18, t) * (1 - smoothstep(subagentsStart - 0.18, subagentsStart, t))
        : 0;
    const subagentsDrive =
      t >= subagentsStart && t <= bridge1Start
        ? smoothstep(subagentsStart, subagentsStart + 0.18, t) * (1 - smoothstep(bridge1Start - 0.18, bridge1Start, t))
        : 0;
    const climaxLift =
      t >= climaxStart && t <= climaxEnd
        ? smoothstep(climaxStart, climaxStart + 0.1, t) * (1 - smoothstep(climaxEnd - 0.18, climaxEnd, t))
        : 0;
    const argosDrive =
      t >= argosStart && t <= argosEnd
        ? smoothstep(argosStart, argosStart + 0.16, t) * (1 - smoothstep(argosEnd - 0.16, argosEnd, t))
        : 0;
    const agentsDrive =
      t >= bridge2End && t <= agentsEnd
        ? smoothstep(bridge2End, bridge2End + 0.18, t) * (1 - smoothstep(agentsEnd - 0.18, agentsEnd, t))
        : 0;
    const codeDrive =
      t >= bridge3End && t <= closingStart
        ? smoothstep(bridge3End, bridge3End + 0.18, t) * (1 - smoothstep(closingStart - 0.18, closingStart, t))
        : 0;

    const bridgeSwellLift =
      (t >= bridge1Detent && t <= bridge1End ? smoothstep(bridge1Detent, bridge1End, t) : 0) +
      (t >= bridge2Detent && t <= bridge2End ? smoothstep(bridge2Detent, bridge2End, t) : 0) +
      (t >= bridge3Detent && t <= bridge3End ? smoothstep(bridge3Detent, bridge3End, t) : 0);

    const macroEnergy =
      (0.45 +
        0.25 * grooveRise +
        0.09 * browserDrive +
        0.14 * subagentsDrive +
        0.28 * climaxLift +
        0.14 * argosDrive +
        0.15 * agentsDrive +
        0.15 * codeDrive -
        0.34 * smoothstep(closingStart, resolveStart + 1.8, t)) *
      (1 - 0.18 * inBridge + 0.2 * bridgeSwellLift);

    const grooveActive = grooveRise * grooveExit * (1 - inBridge);

    // Dynamic SVF pad cutoff sweep
    const padCutoff = clamp(
      980 +
        480 * grooveRise +
        200 * browserDrive +
        280 * subagentsDrive +
        760 * climaxLift +
        320 * argosDrive +
        260 * agentsDrive +
        280 * codeDrive -
        240 * inBridge +
        440 * bridgeSwellLift -
        360 * smoothstep(closingStart, resolveStart + 1.8, t),
      920,
      2650,
    );

    const sixteenthIdx = Math.floor((t + 1e-7) / sixteenthDur);
    const barSixteenth = sixteenthIdx & 15;

    // ------------------------------------------------------------------------
    // 1. Punchy Studio Kick (155 -> 47 Hz, analog saturation, 2.2 kHz transient)
    // ------------------------------------------------------------------------
    const isFourOnFloor = climaxLift > 0.35 || argosDrive > 0.35 || agentsDrive > 0.35 || codeDrive > 0.35;
    const isKickStep = isFourOnFloor
      ? barSixteenth === 0 || barSixteenth === 4 || barSixteenth === 8 || barSixteenth === 12
      : barSixteenth === 0 || barSixteenth === 6 || barSixteenth === 8 || barSixteenth === 12;

    const manadaImpactPocket = t >= climaxStart - 0.025 && t < climaxStart + 0.09;

    if (sixteenthIdx !== lastKickStep) {
      lastKickStep = sixteenthIdx;
      if (isKickStep && !manadaImpactPocket && !chord.isBridge && grooveActive > 0.25 && t >= dropBar2 && t < closingStart) {
        kickActive = true;
        kickAge = 0;
        kickPhase = 0;
        const accent = barSixteenth === 0 || barSixteenth === 8 ? 1.0 : barSixteenth === 6 ? 0.65 : 0.88;
        kickVel = accent * grooveActive * (0.76 + 0.28 * climaxLift + 0.1 * agentsDrive + 0.1 * codeDrive);
      }
    }

    let kickOut = 0;
    let kickDuckTarget = 0;
    if (kickActive) {
      kickAge += 1 / SAMPLE_RATE;
      if (kickAge > 0.25) {
        kickActive = false;
      } else {
        const instFreq = 47 + 108 * Math.exp(-kickAge * 52);
        kickPhase += (TWO_PI * instFreq) / SAMPLE_RATE;
        if (kickPhase >= TWO_PI) kickPhase -= TWO_PI;

        const bodyEnv = Math.exp(-kickAge * 16.0) * smoothstep(0, 0.0018, kickAge);
        const body = Math.tanh((Math.sin(kickPhase) + 0.18 * Math.sin(kickPhase * 2)) * 1.32);

        const clickEnv = Math.exp(-kickAge * 290) * smoothstep(0, 0.0005, kickAge);
        const beater = svfKickClick.bp(pink * 0.7 + white * 0.3, 2200, 1.1) * clickEnv * 0.34;

        kickOut = (body * bodyEnv * 0.23 + beater) * kickVel;
        kickDuckTarget = bodyEnv * kickVel;
      }
    }

    const duckCoeff = kickDuckTarget > kickDuckEnv ? kickAttackCoeff : kickReleaseCoeff;
    kickDuckEnv += (kickDuckTarget - kickDuckEnv) * duckCoeff;
    const sidechainGain = 1 - clamp(kickDuckEnv * 0.33, 0, 0.35);

    // ------------------------------------------------------------------------
    // 2. Multi-Tap Studio Clap/Snare + Humanized 16th Hats + Pre-Drop Fills
    // ------------------------------------------------------------------------
    if (sixteenthIdx !== lastHatStep) {
      lastHatStep = sixteenthIdx;
      if (!chord.isBridge && grooveActive > 0.25 && t >= dropBar2 && t < closingStart) {
        hatAge = 0;
        hatVel =
          hatHumanVels[barSixteenth] *
          grooveActive *
          (0.6 + 0.1 * browserDrive + 0.14 * subagentsDrive + 0.34 * climaxLift + 0.16 * argosDrive + 0.16 * agentsDrive + 0.18 * codeDrive);
        hatPan = (barSixteenth & 1) === 0 ? 0.43 : 0.57;
        // Off-beat 16th (step 2, 6, 10, 14) gets open-hat air lift
        hatDecay = (barSixteenth & 3) === 2 ? 29 : 76;
      }
    }

    let hatL = 0;
    let hatR = 0;
    if (hatAge < 0.11) {
      hatAge += 1 / SAMPLE_RATE;
      const sEnv = Math.exp(-hatAge * hatDecay) * smoothstep(0, 0.0009, hatAge);
      const brushed = svfHatHp.hp(white * 0.68 + pink * 0.32, 6200, 0.78);
      const hatSig = brushed * sEnv * 0.22 * hatVel;
      hatL = hatSig * hatPan;
      hatR = hatSig * (1 - hatPan);
    }

    if (sixteenthIdx !== lastClapStep) {
      lastClapStep = sixteenthIdx;
      if ((barSixteenth === 4 || barSixteenth === 12) && !chord.isBridge && grooveActive > 0.25 && t >= dropBar2 + 2 * BAR_SEC && t < closingStart) {
        clapAge = 0;
        clapVel = grooveActive * (barSixteenth === 12 ? 0.96 : 0.8) * (0.78 + 0.28 * climaxLift + 0.12 * codeDrive);
        clapBodyPhase = 0;
      }
    }

    let clapL = 0;
    let clapR = 0;
    if (clapAge < 0.16) {
      clapAge += 1 / SAMPLE_RATE;
      clapBodyPhase += (TWO_PI * 210) / SAMPLE_RATE;
      const bodyEnv = Math.exp(-clapAge * 58) * smoothstep(0, 0.0007, clapAge);
      const body = Math.sin(clapBodyPhase) * bodyEnv * 0.24;

      // Multi-tap micro-flammed stereo studio clap (0ms, +8ms, +17ms)
      const tap0 = Math.exp(-clapAge * 145) * smoothstep(0, 0.0005, clapAge);
      const tap1 = clapAge >= 0.008 ? Math.exp(-(clapAge - 0.008) * 145) * 0.82 : 0;
      const tap2 = clapAge >= 0.017 ? Math.exp(-(clapAge - 0.017) * 52) * 0.95 : 0;
      const clapEnv = tap0 + tap1 + tap2;

      const midNoise = svfClapBp.bp(white * 0.55 + pink * 0.45, 1950, 0.95) * clapEnv * 0.52;
      const airNoise = svfClapAir.bp(white, 5400, 0.85) * clapEnv * 0.34;
      const sig = (body + midNoise + airNoise) * 0.29 * clapVel;
      clapL = sig * 0.96;
      clapR = sig * 1.04;
    }

    // Tasteful 2-beat percussive tom/snare transition fills before Bar 2, Bar 17, Bar 31 drops
    const inPreDropFill =
      (t >= 1.5 * BAR_SEC && t < 2 * BAR_SEC) ||
      (t >= 16.5 * BAR_SEC && t < 17 * BAR_SEC) ||
      (t >= 30.5 * BAR_SEC && t < 31 * BAR_SEC);

    if (sixteenthIdx !== lastFillStep) {
      lastFillStep = sixteenthIdx;
      if (inPreDropFill && (barSixteenth === 8 || barSixteenth === 10 || barSixteenth === 12 || barSixteenth === 14 || barSixteenth === 15)) {
        tomActive = true;
        tomAge = 0;
        tomPhase = 0;
        const stepInFill = barSixteenth - 8;
        tomStartHz = 240 - stepInFill * 12;
        tomEndHz = 108 - stepInFill * 5;
        tomVel = 0.55 + stepInFill * 0.06;
      }
    }

    let tomOut = 0;
    if (tomActive) {
      tomAge += 1 / SAMPLE_RATE;
      if (tomAge > 0.14) {
        tomActive = false;
      } else {
        const tHz = tomEndHz + (tomStartHz - tomEndHz) * Math.exp(-tomAge * 42);
        tomPhase += (TWO_PI * tHz) / SAMPLE_RATE;
        const tEnv = Math.exp(-tomAge * 24) * smoothstep(0, 0.001, tomAge);
        const tSnap = svfTomLp.lp(pink, 1400, 0.8) * Math.exp(-tomAge * 160) * 0.25;
        tomOut = (Math.sin(tomPhase) * tEnv * 0.16 + tSnap) * tomVel;
      }
    }

    // ------------------------------------------------------------------------
    // 3. Driving Rolling Analog Bassline (Mono sub <110 Hz + resonant mid-bass)
    // ------------------------------------------------------------------------
    if (sixteenthIdx !== lastBassStep) {
      lastBassStep = sixteenthIdx;
      let gAmt = 0;
      let noteRatio = 1.0;
      if (climaxLift > 0.35) {
        // Driving progressive 16th/8th octave-fifth pocket in La Manada
        const pattern = [1.0, 0, 0.52, 0, 0.72, 0, 0.84, 0, 0.94, 0, 0.78, 0.48, 0.72, 0, 0.86, 0];
        gAmt = pattern[barSixteenth];
        if (barSixteenth === 10 || barSixteenth === 11) noteRatio = 1.5;
        else if (barSixteenth === 14 || barSixteenth === 2) noteRatio = 2.0;
      } else {
        // Confident rolling electronic pocket
        const pattern = [1.0, 0, 0, 0.48, 0, 0, 0.82, 0, 0.88, 0, 0.84, 0, 0, 0, 0.76, 0];
        gAmt = pattern[barSixteenth];
        if (barSixteenth === 14) noteRatio = 1.5;
      }

      if (gAmt > 0 && !manadaImpactPocket && !chord.isBridge && grooveActive > 0.25 && t >= dropBar2 && t < closingStart) {
        bassTargetHz = chord.bassHz * noteRatio;
        bassEnv = Math.max(bassEnv, gAmt * grooveActive * (0.76 + 0.26 * climaxLift + 0.12 * codeDrive));
      }
    }
    bassEnv *= bassDecayCoeff;

    bassFreqSmooth += (bassTargetHz - bassFreqSmooth) * bassSmoothCoeff;
    const bassDt = bassFreqSmooth / SAMPLE_RATE;
    bassPhase += bassDt;
    if (bassPhase >= 1) bassPhase -= 1;
    bassPulsePhase += bassDt;
    if (bassPulsePhase >= 1) bassPulsePhase -= 1;
    bassSubPhase += (TWO_PI * bassFreqSmooth) / SAMPLE_RATE;
    if (bassSubPhase >= TWO_PI) bassSubPhase -= TWO_PI;

    const bassSaw = 2 * bassPhase - 1 - polyBlep(bassPhase, bassDt);
    const bassPulse = (bassPulsePhase < 0.38 ? 1 : -1) - polyBlep(bassPulsePhase, bassDt) + polyBlep((bassPulsePhase - 0.38 + 1) % 1, bassDt);
    const bassCutoff = clamp(290 + bassEnv * (220 + 95 * climaxLift), 280, 620);
    const bassMid = svfBass2.lp(svfBass1.lp(bassSaw * 0.65 + bassPulse * 0.35, bassCutoff, 0.95), bassCutoff * 1.15, 0.75);

    const openSubEnv =
      smoothstep(0.08, 0.7, t) * (1 - smoothstep(3.6, 4.24, t)) * 0.24 +
      smoothstep(resolveStart, resolveStart + 0.5, t) * (1 - smoothstep(85.0, 87.0, t)) * 0.22;

    const bassMono =
      (Math.sin(bassSubPhase) * (0.115 * bassEnv + 0.09 * openSubEnv) + bassMid * 0.15 * bassEnv) *
      (0.72 + 0.28 * sidechainGain);

    // ------------------------------------------------------------------------
    // 4. 3-Voice Unison Warm Analog Polysynth (Crossfaded Dual-Bank + Tape Sat)
    // ------------------------------------------------------------------------
    chorusLfoPhase += chorusLfoInc;
    if (chorusLfoPhase >= TWO_PI) chorusLfoPhase -= TWO_PI;

    const fadeAngle = padXfade * Math.PI * 0.5;
    const bankAGain = activePadBank === 0 ? Math.sin(fadeAngle) : Math.cos(fadeAngle);
    const bankBGain = activePadBank === 1 ? Math.sin(fadeAngle) : Math.cos(fadeAngle);

    let padL = 0;
    let padR = 0;

    for (let v = 0; v < numPadVoices; v += 1) {
      const chorusMod = 1 + 0.38 * Math.sin(chorusLfoPhase + v * 0.9);
      const detune = 0.0024 * chorusMod;
      const vGain = v === 0 ? 0.052 : v <= 2 ? 0.064 : 0.07;
      const pan = 0.5 + (v / (numPadVoices - 1) - 0.5) * 0.32;

      if (bankAGain > 0.001) {
        const fA = padBankA.freqs[v];
        const dtAC = fA / SAMPLE_RATE;
        const dtAL = (fA * (1 + detune)) / SAMPLE_RATE;
        const dtAR = (fA * (1 - detune)) / SAMPLE_RATE;

        padBankA.phasesC[v] = (padBankA.phasesC[v] + dtAC) % 1;
        padBankA.phasesL[v] = (padBankA.phasesL[v] + dtAL) % 1;
        padBankA.phasesR[v] = (padBankA.phasesR[v] + dtAR) % 1;

        const pC = padBankA.phasesC[v];
        const pL = padBankA.phasesL[v];
        const pR = padBankA.phasesR[v];

        const triC = pC < 0.5 ? 4 * pC - 1 : 3 - 4 * pC;
        const sawL = 2 * pL - 1 - polyBlep(pL, dtAL);
        const sawR = 2 * pR - 1 - polyBlep(pR, dtAR);

        const sigL = Math.tanh((triC * 0.45 + sawL * 0.55) * 1.15);
        const sigR = Math.tanh((triC * 0.45 + sawR * 0.55) * 1.15);

        padL += sigL * vGain * bankAGain * (1 - pan);
        padR += sigR * vGain * bankAGain * pan;
      }

      if (bankBGain > 0.001) {
        const fB = padBankB.freqs[v];
        const dtBC = fB / SAMPLE_RATE;
        const dtBL = (fB * (1 + detune)) / SAMPLE_RATE;
        const dtBR = (fB * (1 - detune)) / SAMPLE_RATE;

        padBankB.phasesC[v] = (padBankB.phasesC[v] + dtBC) % 1;
        padBankB.phasesL[v] = (padBankB.phasesL[v] + dtBL) % 1;
        padBankB.phasesR[v] = (padBankB.phasesR[v] + dtBR) % 1;

        const pC = padBankB.phasesC[v];
        const pL = padBankB.phasesL[v];
        const pR = padBankB.phasesR[v];

        const triC = pC < 0.5 ? 4 * pC - 1 : 3 - 4 * pC;
        const sawL = 2 * pL - 1 - polyBlep(pL, dtBL);
        const sawR = 2 * pR - 1 - polyBlep(pR, dtBR);

        const sigL = Math.tanh((triC * 0.45 + sawL * 0.55) * 1.15);
        const sigR = Math.tanh((triC * 0.45 + sawR * 0.55) * 1.15);

        padL += sigL * vGain * bankBGain * (1 - pan);
        padR += sigR * vGain * bankBGain * pan;
      }
    }

    const padGain = macroEnergy * sidechainGain * 0.82 * (1 - 0.35 * smoothstep(resolveStart + 0.8, 86.8, t));
    const padFiltL = svfPadL.lp(padL, padCutoff, 0.68) * padGain;
    const padFiltR = svfPadR.lp(padR, padCutoff, 0.68) * padGain;

    // ------------------------------------------------------------------------
    // 5. Expressive Tremolo Rhodes Keys (Warm Tine Attack + Stereo Tremolo)
    // ------------------------------------------------------------------------
    tremPhase += tremInc;
    if (tremPhase >= TWO_PI) tremPhase -= TWO_PI;
    const tremL = 0.86 + 0.14 * Math.sin(tremPhase);
    const tremR = 0.86 - 0.14 * Math.sin(tremPhase);

    while (nextRhodesIdx < rhodesEvents.length && t >= rhodesEvents[nextRhodesIdx].t) {
      const ev = rhodesEvents[nextRhodesIdx];
      nextRhodesIdx += 1;
      for (let idx = 0; idx < ev.freqs.length; idx += 1) {
        activeRhodesNotes.push({
          age: -idx * 0.009,
          hz: ev.freqs[idx],
          vel: ev.vel,
          decay: ev.decay,
          phase: 0,
          pan: 0.5 + (idx / Math.max(1, ev.freqs.length - 1) - 0.5) * 0.36,
          weight: idx === 0 ? 0.65 : idx <= 2 ? 0.92 : 0.98,
          lp: createCytomicSvf(),
        });
      }
    }

    let rhodesL = 0;
    let rhodesR = 0;
    for (let n = activeRhodesNotes.length - 1; n >= 0; n -= 1) {
      const note = activeRhodesNotes[n];
      note.age += 1 / SAMPLE_RATE;
      if (note.age < 0) continue;
      if (note.age > note.decay * 3.4) {
        activeRhodesNotes.splice(n, 1);
        continue;
      }

      note.phase += (TWO_PI * note.hz) / SAMPLE_RATE;
      if (note.phase >= TWO_PI) note.phase -= TWO_PI;

      const env = smoothstep(0, 0.003, note.age) * Math.exp(-note.age / note.decay);
      // Warm Rhodes tine + body
      const tine = Math.sin(note.phase * 4.0) * 0.18 * Math.exp(-note.age * 16.0);
      const body =
        Math.sin(note.phase) +
        Math.sin(note.phase * 2.0) * 0.34 * Math.exp(-note.age * 2.6) +
        Math.sin(note.phase * 3.0) * 0.14 * Math.exp(-note.age * 5.0);

      const cutoffHz = clamp(3400 + note.vel * 1800, 3400, 5400);
      const voiceSig = note.lp.lp((body + tine) * env, cutoffHz, 0.65) * note.vel * note.weight * 0.16;
      rhodesL += voiceSig * (1 - note.pan) * tremL;
      rhodesR += voiceSig * note.pan * tremR;
    }

    // ------------------------------------------------------------------------
    // 6. Physical-Modeled Karplus-Strong Plucked Arp (Syncopated 16th Groove)
    // ------------------------------------------------------------------------
    const arpWindow =
      (t >= dropBar2 && t < browserStart ? smoothstep(dropBar2, dropBar2 + 0.14, t) * 0.72 : 0) +
      (t >= browserStart && t < subagentsStart ? 0.82 : 0) +
      (t >= subagentsStart && t < bridge1Start ? 0.9 : 0) +
      (t >= climaxStart && t < climaxEnd ? 1.0 : 0) +
      (t >= argosStart && t < argosEnd ? 0.88 : 0) +
      (t >= bridge2End && t < agentsEnd ? 0.88 : 0) +
      (t >= bridge3End && t < closingStart ? 0.86 * (1 - smoothstep(closingStart - 0.4, closingStart, t)) : 0);

    if (sixteenthIdx !== lastArpStep) {
      lastArpStep = sixteenthIdx;
      const stepVel = ARP_REST_PATTERN[barSixteenth];
      if (stepVel > 0 && arpWindow > 0.05 && !chord.isBridge && inBridge < 0.2) {
        const noteHz = chord.arp[barSixteenth % chord.arp.length];
        const pan = 0.34 + ((barSixteenth % 4) / 3) * 0.32;
        const bright = clamp(0.45 + 0.35 * climaxLift + 0.15 * argosDrive, 0.35, 0.85);
        activePlucks.push(createKarplusPluck(noteHz, 0.42 + 0.16 * climaxLift, bright, stepVel * arpWindow * 0.18, pan, rngPluck));
      }
    }

    let pluckL = 0;
    let pluckR = 0;
    for (let p = activePlucks.length - 1; p >= 0; p -= 1) {
      const pl = activePlucks[p];
      if (pl.isDone()) {
        activePlucks.splice(p, 1);
        continue;
      }
      const s = pl.step();
      pluckL += s * (1 - pl.pan);
      pluckR += s * pl.pan;
    }
    const pulseCutoff = 5600 + 1800 * climaxLift;
    const pluckFiltL = svfPluckLpL.lp(pluckL, pulseCutoff, 0.65);
    const pluckFiltR = svfPluckLpR.lp(pluckR, pulseCutoff, 0.65);

    // ------------------------------------------------------------------------
    // 7. Progressive Top Motif (Warm Expressive Synth Lead)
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
      if (mn.age > mn.dur * 2.2) {
        activeMel.splice(m, 1);
        continue;
      }
      mn.vibPhase += (TWO_PI * 5.0) / SAMPLE_RATE;
      if (mn.vibPhase >= TWO_PI) mn.vibPhase -= TWO_PI;
      const vibDepth = 0.0024 * smoothstep(0.12, 0.36, mn.age);
      const instHz = mn.hz * (1 + Math.sin(mn.vibPhase) * vibDepth);
      mn.phase += (TWO_PI * instHz) / SAMPLE_RATE;
      if (mn.phase >= TWO_PI) mn.phase -= TWO_PI;

      const env = smoothstep(0, 0.018, mn.age) * Math.exp(-mn.age / (mn.dur * 0.65));
      const breath = mn.age < 0.05 ? smoothstep(0, 0.008, mn.age) * Math.exp(-mn.age * 48) * (pink * 0.6 + white * 0.4) * 0.08 : 0;
      const tone =
        (Math.sin(mn.phase) +
          Math.sin(mn.phase * 2.0) * 0.32 * Math.exp(-mn.age * 2.1) +
          Math.sin(mn.phase * 3.0) * 0.13 * Math.exp(-mn.age * 3.9) +
          Math.sin(mn.phase * 4.0) * 0.05 * Math.exp(-mn.age * 6.2)) *
          env +
        breath;
      const sig = tone * mn.vel * 0.17;
      melL += sig * (1 - mn.pan);
      melR += sig * mn.pan;
    }
    const melFiltL = svfMelLpL.lp(melL, 4800, 0.65);
    const melFiltR = svfMelLpR.lp(melR, 4800, 0.65);

    // ------------------------------------------------------------------------
    // 8. Integrated Riser -> Impact -> Sparkle Phrases (Last 2 Beats Before Drops)
    // ------------------------------------------------------------------------
    let riserL = 0;
    let riserR = 0;
    const risers = [
      { start: 1.0 * BAR_SEC, end: dropBar2, fA: 293.66, fB: 440.0, gain: 0.09 },
      { start: bridge1Detent, end: bridge1End, fA: 293.66, fB: 440.0, gain: 0.11 },
      { start: bridge2Detent, end: bridge2End, fA: 196.0, fB: 293.66, gain: 0.11 },
      { start: bridge3Detent, end: bridge3End, fA: 293.66, fB: 440.0, gain: 0.115 },
    ];
    for (let b = 0; b < risers.length; b += 1) {
      const br = risers[b];
      if (t >= br.start && t <= br.end) {
        const p = clamp((t - br.start) / (br.end - br.start), 0, 1);
        const rEnv = p * p * (1 - smoothstep(br.end - 0.07, br.end, t));
        const fc = 460 + p * p * 2600;
        riserL += svfRiserL.bp(pink, fc, 1.2) * rEnv * 0.18;
        riserR += svfRiserR.bp(pink, fc * 1.03, 1.2) * rEnv * 0.18;

        swellPhaseA += (TWO_PI * br.fA * (1 + 0.06 * p)) / SAMPLE_RATE;
        swellPhaseB += (TWO_PI * br.fB * (1 + 0.06 * p)) / SAMPLE_RATE;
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
        hatL +
        clapL +
        tomOut * 0.95 +
        padFiltL +
        rhodesL * (0.8 + 0.2 * sidechainGain) +
        pluckFiltL +
        melFiltL +
        riserL) *
      masterEnv;

    dryR[i] =
      (kickOut +
        bassMono +
        hatR +
        clapR +
        tomOut * 1.05 +
        padFiltR +
        rhodesR * (0.8 + 0.2 * sidechainGain) +
        pluckFiltR +
        melFiltR +
        riserR) *
      masterEnv;

    delSendL[i] = (pluckFiltL * 0.72 + melFiltL * 0.48 + rhodesL * 0.18) * masterEnv;
    delSendR[i] = (pluckFiltR * 0.72 + melFiltR * 0.48 + rhodesR * 0.18) * masterEnv;

    revSendL[i] =
      (padFiltL * 0.36 +
        rhodesL * 0.48 +
        melFiltL * 0.64 +
        pluckFiltL * 0.34 +
        clapL * 0.26 +
        hatL * 0.14 +
        riserL * 0.58) *
      masterEnv;

    revSendR[i] =
      (padFiltR * 0.36 +
        rhodesR * 0.48 +
        melFiltR * 0.64 +
        pluckFiltR * 0.34 +
        clapR * 0.26 +
        hatR * 0.14 +
        riserR * 0.58) *
      masterEnv;
  }

  // ==========================================================================
  // Mix Return + Warm Balanced Studio Mastering Bus (Mono <110 Hz)
  // ==========================================================================
  const reverb = createFdnReverb(0.76, 0.7);
  const delay = createPingPongDelay(BEAT_SEC * 0.75, 0.34);

  const hpfSubL = createBiquad('highpass', 30, 0.707);
  const hpfSubR = createBiquad('highpass', 30, 0.707);
  const lowWarmL = createBiquad('lowshelf', 110, 0.707, -1.6);
  const lowWarmR = createBiquad('lowshelf', 110, 0.707, -1.6);
  const mudCleanL = createBiquad('peaking', 270, 0.85, -3.2);
  const mudCleanR = createBiquad('peaking', 270, 0.85, -3.2);
  const silkyPresL = createBiquad('peaking', 2800, 0.65, 2.2);
  const silkyPresR = createBiquad('peaking', 2800, 0.65, 2.2);
  const silkyAirL = createBiquad('highshelf', 7600, 0.65, 2.0);
  const silkyAirR = createBiquad('highshelf', 7600, 0.65, 2.0);
  const safetyLpL = createBiquad('lowpass', 15500, 0.707);
  const safetyLpR = createBiquad('lowpass', 15500, 0.707);

  // 4th-order cascaded bass monoizer @ 110 Hz
  const monoLpL1 = createBiquad('lowpass', 110, 0.707);
  const monoLpL2 = createBiquad('lowpass', 110, 0.707);
  const monoLpR1 = createBiquad('lowpass', 110, 0.707);
  const monoLpR2 = createBiquad('lowpass', 110, 0.707);

  const outL = new Float32Array(NUM_SAMPLES);
  const outR = new Float32Array(NUM_SAMPLES);

  let compEnv = 0;
  const compAtk = 1 - Math.exp(-1 / (0.015 * SAMPLE_RATE));
  const compRel = 1 - Math.exp(-1 / (0.19 * SAMPLE_RATE));

  for (let i = 0; i < NUM_SAMPLES; i += 1) {
    const t = i / SAMPLE_RATE;
    if (t >= 87.2) {
      outL[i] = 0;
      outR[i] = 0;
      continue;
    }

    const del = delay(delSendL[i], delSendR[i]);
    const rev = reverb(revSendL[i] + del.l * 0.28, revSendR[i] + del.r * 0.28);

    let l = dryL[i] + del.l * 0.38 + rev.l * 0.4;
    let r = dryR[i] + del.r * 0.38 + rev.r * 0.4;

    l = safetyLpL(silkyAirL(silkyPresL(mudCleanL(lowWarmL(hpfSubL(l))))));
    r = safetyLpR(silkyAirR(silkyPresR(mudCleanR(lowWarmR(hpfSubR(r))))));

    const lLow = monoLpL2(monoLpL1(l));
    const rLow = monoLpR2(monoLpR1(r));
    const monoLow = (lLow + rLow) * 0.5;
    const lHi = l - lLow;
    const rHi = r - rLow;
    const midHi = (lHi + rHi) * 0.5;
    const sideHi = (lHi - rHi) * 0.5 * 0.8;

    l = monoLow + midHi + sideHi;
    r = monoLow + midHi - sideHi;

    const det = Math.max(Math.abs(l), Math.abs(r));
    compEnv += (det - compEnv) * (det > compEnv ? compAtk : compRel);
    const thresh = 0.42;
    let gain = 1;
    if (compEnv > thresh) {
      const overDb = 20 * Math.log10(compEnv / thresh);
      gain = Math.pow(10, -(overDb * 0.5) / 20);
    }

    const busOut = 1 - smoothstep(85.4, 87.15, t);
    outL[i] = (Math.tanh(l * gain * 1.08) / 1.08) * busOut;
    outR[i] = (Math.tanh(r * gain * 1.08) / 1.08) * busOut;
  }

  return { outL, outR };
}

// ============================================================================
// 48 kHz Mechanical & Cinematic SFX Bank Synthesis (Zero Game Beeps)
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

    const subFreq = 36 + 62 * Math.exp(-t * 10.0);
    subPhase += (TWO_PI * subFreq) / SAMPLE_RATE;
    const subEnv = smoothstep(0, 0.004, t) * Math.exp(-t * 3.1);
    const sub = Math.tanh((Math.sin(subPhase) + 0.18 * Math.sin(subPhase * 2)) * 1.28) * subEnv * 0.72;

    const pFreq = 72 + 95 * Math.exp(-t * 64);
    punchPhase += (TWO_PI * pFreq) / SAMPLE_RATE;
    const pEnv = smoothstep(0, 0.001, t) * Math.exp(-t * 38);
    const punch = Math.sin(punchPhase) * pEnv * 0.42;

    const airEnv = smoothstep(0, 0.014, t) * Math.exp(-t * 5.0);
    const aL = svfAirL.bp(ns.pink * 0.88 + ns.white * 0.12, 560 + 920 * Math.exp(-t * 6), 0.95) * airEnv * 0.24;
    const aR = svfAirR.bp(ns.pink * 0.86 + ns.white * 0.14, 590 + 920 * Math.exp(-t * 6), 0.95) * airEnv * 0.24;
    const r = rev(aL + punch * 0.2, aR + punch * 0.2);

    const fadeEnd = 1 - smoothstep(dur - 0.18, dur, t);
    L[i] = (sub + punch + aL + r.l * 0.42) * fadeEnd;
    R[i] = (sub + punch + aR + r.r * 0.42) * fadeEnd;
  }

  normalizePeakStereo(L, R, 0.7);
  return { L, R };
}

/**
 * Silky 32f (0.533s) directional silk whoosh synced to 32f Freeze-Frame Bridges.
 */
function synthAirWipe() {
  const dur = 0.533;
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
    const env = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.78)), 1.75);
    const fc = 380 + 1780 * Math.sin(Math.PI * Math.pow(u, 0.72));
    const bL = svfBandL.bp(ns.pink * 0.9 + ns.white * 0.1, fc, 1.15);
    const bR = svfBandR.bp(ns.pink * 0.88 + ns.white * 0.12, fc * 1.05, 1.15);
    const sheen = svfAir.bp(ns.pink, 3800, 0.8) * 0.14;

    const pan = 0.4 + 0.2 * u;
    L[i] = (bL * (1 - pan) + sheen * 0.5) * env;
    R[i] = (bR * pan + sheen * 0.5) * env;
  }

  normalizePeakStereo(L, R, 0.34);
  return { L, R };
}

/**
 * Machined anodized hardware switch click + crisp tactile sub thump.
 */
function synthPillDetent() {
  const dur = 0.26;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(303);
  const svfTickA = createCytomicSvf();
  const svfTickB = createCytomicSvf();
  const rev = createFdnReverb(0.32, 0.62);

  const modesA = [
    { hz: 1320, decay: 290, amp: 0.48, phase: 0 },
    { hz: 2740, decay: 380, amp: 0.36, phase: 0 },
    { hz: 4520, decay: 520, amp: 0.2, phase: 0 },
  ];
  const modesB = [
    { hz: 420, decay: 145, amp: 0.52, phase: 0 },
    { hz: 1580, decay: 270, amp: 0.4, phase: 0 },
    { hz: 3180, decay: 440, amp: 0.24, phase: 0 },
  ];
  let weightPhase = 0;

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();

    let hitA = 0;
    if (t < 0.04) {
      const impEnv = Math.exp(-t * 1500);
      const airTick = svfTickA.bp(ns.pink, 4800, 1.0) * Math.exp(-t * 950) * 0.54;
      let modal = 0;
      for (const m of modesA) {
        m.phase += (TWO_PI * m.hz) / SAMPLE_RATE;
        modal += Math.sin(m.phase) * Math.exp(-t * m.decay) * m.amp;
      }
      hitA = (modal * smoothstep(0, 0.0002, t) + airTick + ns.pink * impEnv * 0.42) * 0.92;
    }

    let hitB = 0;
    const tb = t - 0.015;
    if (tb >= 0 && tb < 0.1) {
      const wFreq = 88 + 54 * Math.exp(-tb * 110);
      weightPhase += (TWO_PI * wFreq) / SAMPLE_RATE;
      const weight = Math.sin(weightPhase) * Math.exp(-tb * 54) * smoothstep(0, 0.0004, tb) * 0.44;

      let modal = 0;
      for (const m of modesB) {
        m.phase += (TWO_PI * m.hz) / SAMPLE_RATE;
        modal += Math.sin(m.phase) * Math.exp(-tb * m.decay) * m.amp;
      }
      const snapAir = svfTickB.bp(ns.pink, 3800, 1.1) * Math.exp(-tb * 700) * 0.46;
      hitB = (weight + modal * smoothstep(0, 0.00025, tb) + snapAir) * 1.0;
    }

    const dry = hitA + hitB;
    const r = rev(dry * 0.4, dry * 0.4);
    const fadeEnd = 1 - smoothstep(dur - 0.04, dur, t);

    L[i] = (hitA * 1.04 + hitB * 0.96 + r.l * 0.2) * fadeEnd;
    R[i] = (hitA * 0.96 + hitB * 1.04 + r.r * 0.2) * fadeEnd;
  }

  normalizePeakStereo(L, R, 0.74);
  return { L, R };
}

/**
 * Warm crystalline harmonic surge pulse for Argos Voice Orb phase shifts.
 */
function synthOrbWake() {
  const dur = 0.85;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(777);
  const svfShimmerL = createCytomicSvf();
  const svfShimmerR = createCytomicSvf();
  const rev = createFdnReverb(0.74, 0.56);

  // Open D-F-A-E crystalline harmonic pad cluster
  const partials = [
    { hz: 293.66, amp: 0.34, pan: 0.45, phase: 0 },
    { hz: 440.0, amp: 0.32, pan: 0.55, phase: 0 },
    { hz: 587.33, amp: 0.26, pan: 0.4, phase: 0 },
    { hz: 659.25, amp: 0.22, pan: 0.6, phase: 0 },
    { hz: 880.0, amp: 0.14, pan: 0.5, phase: 0 },
  ];

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const env = smoothstep(0, 0.045, t) * Math.exp(-t * 3.8);

    let dL = 0;
    let dR = 0;
    for (const p of partials) {
      p.phase += (TWO_PI * p.hz) / SAMPLE_RATE;
      const s = Math.sin(p.phase) * p.amp * env;
      dL += s * (1 - p.pan);
      dR += s * p.pan;
    }

    const airEnv = smoothstep(0, 0.03, t) * Math.exp(-t * 6.5);
    const airL = svfShimmerL.bp(ns.pink, 1400 + 1800 * (t / dur), 1.1) * airEnv * 0.14;
    const airR = svfShimmerR.bp(ns.pink, 1460 + 1800 * (t / dur), 1.1) * airEnv * 0.14;

    const r = rev(dL * 0.65 + airL, dR * 0.65 + airR);
    const fadeEnd = 1 - smoothstep(dur - 0.12, dur, t);

    L[i] = (dL * 0.72 + airL + r.l * 0.55) * fadeEnd;
    R[i] = (dR * 0.72 + airR + r.r * 0.55) * fadeEnd;
  }

  normalizePeakStereo(L, R, 0.48);
  return { L, R };
}

/**
 * Crisp physical mouse micro-switch click (zero game bleeps).
 */
function synthUiClick(variantIndex) {
  const dur = 0.075;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(400 + variantIndex * 41);
  const svfSnap = createCytomicSvf();
  const svfBody = createCytomicSvf();

  const pitchScale = [0.94, 1.0, 1.07][variantIndex % 3];
  const modes = [
    { hz: 420 * pitchScale, decay: 240, amp: 0.28, phase: 0 },
    { hz: 1480 * pitchScale, decay: 380, amp: 0.36, phase: 0 },
    { hz: 3250 * pitchScale, decay: 560, amp: 0.22, phase: 0 },
  ];

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const atk = smoothstep(0, 0.0002, t);

    let modal = 0;
    for (const m of modes) {
      m.phase += (TWO_PI * m.hz) / SAMPLE_RATE;
      modal += Math.sin(m.phase) * Math.exp(-t * m.decay) * m.amp;
    }

    const snapAir = svfSnap.bp(ns.white * 0.6 + ns.pink * 0.4, 5200 * pitchScale, 1.1) * Math.exp(-t * 1200) * 0.52;
    const body = svfBody.bp(ns.pink, 960 * pitchScale, 1.35) * Math.exp(-t * 520) * 0.38;
    const sig = (modal * atk * 0.65 + snapAir + body) * (1 - smoothstep(dur - 0.012, dur, t));

    const pan = [0.47, 0.5, 0.53][variantIndex % 3];
    L[i] = sig * (1 - pan) * 2;
    R[i] = sig * pan * 2;
  }

  normalizePeakStereo(L, R, 0.34);
  return { L, R };
}

/**
 * Realistic damped mechanical keyswitch sound (tactile transient + low cavity thock).
 */
function synthKeyThock(variantIndex) {
  const dur = 0.095;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(500 + variantIndex * 59);
  const svfThock = createCytomicSvf();
  const svfLeaf = createCytomicSvf();
  const lpOut = createBiquad('lowpass', 3000, 0.707);

  const pitchScale = [0.91, 0.97, 1.03, 1.09][variantIndex % 4];
  const upstrokeAt = [0.024, 0.027, 0.023, 0.029][variantIndex % 4];
  let bodyPhase = 0;
  let cavityPhase = 0;

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();

    const bodyHz = (155 + 92 * Math.exp(-t * 210)) * pitchScale;
    bodyPhase += (TWO_PI * bodyHz) / SAMPLE_RATE;
    cavityPhase += (TWO_PI * 520 * pitchScale) / SAMPLE_RATE;

    const thump = Math.sin(bodyPhase) * Math.exp(-t * 140) * smoothstep(0, 0.00035, t) * 0.56;
    const cavity = Math.sin(cavityPhase) * Math.exp(-t * 260) * smoothstep(0, 0.00025, t) * 0.26;
    const thockNoise = svfThock.bp(ns.pink, 540 * pitchScale, 1.4) * Math.exp(-t * 300) * 0.68;
    const leafTick = svfLeaf.bp(ns.pink, 2450 * pitchScale, 1.2) * Math.exp(-t * 880) * 0.28;

    let upstroke = 0;
    const tu = t - upstrokeAt;
    if (tu >= 0 && tu < 0.016) {
      upstroke = ns.pink * Math.exp(-tu * 480) * 0.11;
    }

    const raw = lpOut(thump + cavity + thockNoise + leafTick + upstroke);
    const sig = raw * (1 - smoothstep(dur - 0.014, dur, t));

    const pan = [0.46, 0.49, 0.52, 0.54][variantIndex % 4];
    L[i] = sig * (1 - pan) * 2;
    R[i] = sig * pan * 2;
  }

  normalizePeakStereo(L, R, 0.28);
  return { L, R };
}

/**
 * Lush open Dadd9 shimmering harmonic resolve for Bar 39 Beat 1 (f=4992).
 */
function synthChimeResolve() {
  const dur = 3.8;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rev = createFdnReverb(0.8, 0.54);
  const lpOutL = createBiquad('lowpass', 2800, 0.707);
  const lpOutR = createBiquad('lowpass', 2800, 0.707);

  const notes = [
    { hz: 293.66, delay: 0.0, amp: 0.34, decay: 1.8, pan: 0.44, phase: 0 }, // D4
    { hz: 440.0, delay: 0.05, amp: 0.34, decay: 1.7, pan: 0.56, phase: 0 }, // A4
    { hz: 587.33, delay: 0.1, amp: 0.28, decay: 1.55, pan: 0.4, phase: 0 }, // D5
    { hz: 659.25, delay: 0.16, amp: 0.26, decay: 1.45, pan: 0.6, phase: 0 }, // E5
    { hz: 880.0, delay: 0.22, amp: 0.16, decay: 1.25, pan: 0.5, phase: 0 }, // A5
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
      const env = smoothstep(0, 0.016, nt) * Math.exp(-nt / note.decay);
      const sig =
        (Math.sin(note.phase) +
          Math.sin(note.phase * 2.0) * 0.24 * Math.exp(-nt * 2.8) +
          Math.sin(note.phase * 3.0) * 0.08 * Math.exp(-nt * 5.5)) *
        env *
        note.amp;
      dL += sig * (1 - note.pan);
      dR += sig * note.pan;
    }

    const r = rev(dL * 0.82, dR * 0.82);
    const fadeEnd = 1 - smoothstep(dur - 0.5, dur, t);
    L[i] = lpOutL(dL * 0.65 + r.l * 0.64) * fadeEnd;
    R[i] = lpOutR(dR * 0.65 + r.r * 0.64) * fadeEnd;
  }

  normalizePeakStereo(L, R, 0.42);
  return { L, R };
}

// ============================================================================
// Main Build Pipeline
// ============================================================================

async function writeSfxWav(filename, { L, R }, seed) {
  const fullPath = path.join(SFX_DIR, filename);
  const wav = encodeWavStereo16(L, R, SAMPLE_RATE, seed);
  await fs.writeFile(fullPath, wav);
  const peakFrame = measurePeakFrame(L, R);
  return { filename, bytes: wav.length, durationSec: (L.length / SAMPLE_RATE).toFixed(3), peakFrame };
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(AUDIO_DIR, { recursive: true });
  await fs.mkdir(SFX_DIR, { recursive: true });

  for (const legacyPath of LEGACY_BED_PATHS) {
    await fs.rm(legacyPath, { force: true }).catch(() => {});
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kite-audio-v11-'));
  try {
    let sourceBedPath;
    let usingCustomBed = false;

    if (fsSync.existsSync(CUSTOM_BED_PATH)) {
      usingCustomBed = true;
      sourceBedPath = CUSTOM_BED_PATH;
      console.log(`[audio] Found custom override bed at ${CUSTOM_BED_PATH}; mastering to 48 kHz -14.0 LUFS...`);
    } else {
      console.log(
        `[audio] Synthesizing ${DURATION_SEC.toFixed(2)}s 48 kHz ${BPM}-BPM stereo v11 musical score bed (${TOTAL_BARS} bars)...`,
      );
      const { outL, outR } = synthesizeScoreBedBuffers();
      sourceBedPath = path.join(tmpDir, 'raw-score-24bit.wav');
      await fs.writeFile(sourceBedPath, encodeWavStereo24(outL, outR, SAMPLE_RATE));
    }

    const { pass1, pass2 } = await masterWithFfmpegLoudnorm(sourceBedPath, BED_OUT_PATH, {
      targetI: -14.0,
      targetTp: -1.6,
      targetLra: 8.0,
      trimSec: usingCustomBed ? DURATION_SEC : null,
    });

    console.log(
      `[audio] Mastered ${path.basename(BED_OUT_PATH)} (${usingCustomBed ? 'custom-bed' : 'procedural DSP'})`,
    );
    console.log(
      `  Pass-1 Input : input_i=${pass1.input_i} LUFS, input_tp=${pass1.input_tp} dBTP, input_lra=${pass1.input_lra} LU`,
    );
    console.log(
      `  Pass-2 Output: output_i=${pass2.output_i} LUFS, output_tp=${pass2.output_tp} dBTP, output_lra=${pass2.output_lra} LU`,
    );

    const masteredBuf = await fs.readFile(BED_OUT_PATH);
    const { left: mL, right: mR } = decodeWavStereo16(masteredBuf);
    const { bandResults, tailDb, peakDb, clipped } = measureBandRmsAndTail(mL, mR);
    console.log(`  Verification : samplePeak=${peakDb}, clippedSamples=${clipped}, tailRMS(87.2-88.0s)=${tailDb}`);
    console.log('  Band RMS     :');
    for (const br of bandResults) {
      console.log(`    - ${br.name.padEnd(22)} ${br.db} dBFS`);
    }
    if (clipped > 0) {
      throw new Error(`Clipped samples detected in mastered bed: ${clipped}`);
    }

    const sfxSpecs = [
      ['sub-impact.wav', synthSubImpact(), 1101],
      ['air-wipe.wav', synthAirWipe(), 1102],
      ['pill-detent.wav', synthPillDetent(), 1103],
      ['orb-wake.wav', synthOrbWake(), 1104],
      ['click-1.wav', synthUiClick(0), 1105],
      ['click-2.wav', synthUiClick(1), 1106],
      ['click-3.wav', synthUiClick(2), 1107],
      ['key-1.wav', synthKeyThock(0), 1108],
      ['key-2.wav', synthKeyThock(1), 1109],
      ['key-3.wav', synthKeyThock(2), 1110],
      ['key-4.wav', synthKeyThock(3), 1111],
      ['chime-resolve.wav', synthChimeResolve(), 1112],
    ];

    const written = [];
    for (const [name, buffers, seed] of sfxSpecs) {
      written.push(await writeSfxWav(name, buffers, seed));
    }

    console.log(
      `[audio] Generated ${written.length} 48 kHz SFX stems under ${SFX_DIR} in ${((Date.now() - t0) / 1000).toFixed(2)}s:`,
    );
    for (const item of written) {
      console.log(`  - ${item.filename.padEnd(18)} ${item.durationSec}s  peakF=${item.peakFrame}  (${(item.bytes / 1024).toFixed(1)} KB)`);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[audio] Generation failed:', err);
  process.exit(1);
});
