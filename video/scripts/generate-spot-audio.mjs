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

const COMPOSITOR_DIR = path.join(
  VIDEO_ROOT,
  'node_modules',
  '@remotion',
  'compositor-win32-x64-msvc',
);
const FFMPEG_EXE = path.join(COMPOSITOR_DIR, 'ffmpeg.exe');
const FFPROBE_EXE = path.join(COMPOSITOR_DIR, 'ffprobe.exe');

const SAMPLE_RATE = 48000;
const TWO_PI = Math.PI * 2;

const SPOT_01_OUT = path.join(AUDIO_DIR, 'spot-01-cold-open-bed.wav');
const SPOT_02_OUT = path.join(AUDIO_DIR, 'spot-02-thread-show-bed.wav');
const SPOT_03_OUT = path.join(AUDIO_DIR, 'spot-03-browser-qa-bed.wav');
const SPOT_04_OUT = path.join(AUDIO_DIR, 'spot-04-subagents-bed.wav');
const SPOT_05_OUT = path.join(AUDIO_DIR, 'spot-05-swarm-bed.wav');
const SPOT_06_OUT = path.join(AUDIO_DIR, 'spot-06-argos-voice-bed.wav');
const SPOT_07_OUT = path.join(AUDIO_DIR, 'spot-07-agents-bed.wav');

// ============================================================================
// Core Math, PRNG, Filters & Warm Studio FDN Reverb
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
  } else if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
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

function createFdnReverb(feedback = 0.78, dampCoeff = 0.56) {
  const hpfL = createBiquad('highpass', 220, 0.707);
  const hpfR = createBiquad('highpass', 220, 0.707);
  const preDelayLen = Math.round(SAMPLE_RATE * 0.028);
  const preBufL = new Float32Array(preDelayLen);
  const preBufR = new Float32Array(preDelayLen);
  let preIdx = 0;

  const baseLens = [1453, 1697, 1931, 2203, 2521, 2857, 3217, 3671];
  const lfoRates = [0.21, 0.29, 0.34, 0.41, 0.47, 0.53, 0.31, 0.44];
  const lfoDepths = [2.4, 2.1, 2.8, 2.0, 2.9, 2.5, 2.3, 2.7];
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

// ============================================================================
// Warm Studio Instrument Primitives (Rhodes / Felt Piano / Sub / Air Pad)
// ============================================================================

/**
 * Multi-detuned warm Rhodes/felt-piano style electric-piano note with soft
 * hammer/tine attack, gentle harmonic decay, and stereo width.
 */
function renderRhodesNote(outL, outR, {
  hz,
  startSec,
  durationSec,
  amp = 0.22,
  pan = 0.5,
  warmth = 0.72,
  attackSec = 0.014,
  decayRate = 0.95,
  detuneCents = 4.2,
}) {
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + durationSec) * SAMPLE_RATE));
  const ratioA = Math.pow(2, -detuneCents / 1200);
  const ratioB = Math.pow(2, detuneCents / 1200);

  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  const inc1 = (TWO_PI * hz) / SAMPLE_RATE;
  const inc2 = (TWO_PI * hz * ratioA) / SAMPLE_RATE;
  const inc3 = (TWO_PI * hz * ratioB) / SAMPLE_RATE;

  const gainL = Math.cos(pan * Math.PI * 0.5);
  const gainR = Math.sin(pan * Math.PI * 0.5);

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const rel = smoothstep(durationSec - 0.32, durationSec, t);
    const atk = smoothstep(0, attackSec, t);
    const env = atk * Math.exp(-t * decayRate) * (1 - rel);

    p1 += inc1;
    p2 += inc2;
    p3 += inc3;
    if (p1 >= TWO_PI) p1 -= TWO_PI;
    if (p2 >= TWO_PI) p2 -= TWO_PI;
    if (p3 >= TWO_PI) p3 -= TWO_PI;

    // Warm fundamental + subtle detuned chorus + soft tine 2nd/3rd/4th partials
    const fund = Math.sin(p1) * 0.58 + (Math.sin(p2) + Math.sin(p3)) * 0.21;
    const h2 = Math.sin(p1 * 2.0) * 0.22 * Math.exp(-t * 2.2) * warmth;
    const h3 = Math.sin(p1 * 3.0) * 0.08 * Math.exp(-t * 4.4) * warmth;
    const tine = Math.sin(p1 * 4.0) * 0.035 * Math.exp(-t * 9.5) * warmth;

    const sig = (fund + h2 + h3 + tine) * env * amp;
    outL[i] += sig * gainL;
    outR[i] += sig * gainR;
  }
}

/**
 * Rich low-passed sub bass voice (pure fundamental + gentle 2nd harmonic).
 */
function renderWarmSub(outL, outR, {
  hz,
  startSec,
  durationSec,
  amp = 0.26,
  attackSec = 0.06,
  releaseSec = 0.45,
}) {
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + durationSec) * SAMPLE_RATE));
  let phase = 0;
  const inc = (TWO_PI * hz) / SAMPLE_RATE;

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const atk = smoothstep(0, attackSec, t);
    const rel = 1 - smoothstep(durationSec - releaseSec, durationSec, t);
    const decay = 0.68 + 0.32 * Math.exp(-t * 0.55);
    const env = atk * rel * decay;

    phase += inc;
    if (phase >= TWO_PI) phase -= TWO_PI;

    const sig = (Math.sin(phase) * 0.88 + Math.sin(phase * 2.0) * 0.12) * env * amp;
    outL[i] += sig * 0.707;
    outR[i] += sig * 0.707;
  }
}

/**
 * Soft stereo air/pad bloom with gentle organic detuning and LFO breathing.
 */
function renderAirPadChord(outL, outR, {
  freqs,
  startSec,
  durationSec,
  amp = 0.08,
  fadeInSec = 0.9,
  fadeOutSec = 1.1,
  lfoHz = 0.18,
}) {
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + durationSec) * SAMPLE_RATE));
  const voices = freqs.map((hz, idx) => ({
    incL: (TWO_PI * hz * Math.pow(2, -3.5 / 1200)) / SAMPLE_RATE,
    incR: (TWO_PI * hz * Math.pow(2, 3.5 / 1200)) / SAMPLE_RATE,
    pL: (idx * 0.73) % TWO_PI,
    pR: (idx * 1.19) % TWO_PI,
    weight: 1 / Math.sqrt(freqs.length),
  }));

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const atk = smoothstep(0, fadeInSec, t);
    const rel = 1 - smoothstep(durationSec - fadeOutSec, durationSec, t);
    const breath = 0.88 + 0.12 * Math.sin(TWO_PI * lfoHz * t);
    const env = atk * rel * breath * amp;

    let sumL = 0;
    let sumR = 0;
    for (const v of voices) {
      v.pL += v.incL;
      v.pR += v.incR;
      if (v.pL >= TWO_PI) v.pL -= TWO_PI;
      if (v.pR >= TWO_PI) v.pR -= TWO_PI;
      sumL += (Math.sin(v.pL) * 0.86 + Math.sin(v.pL * 2) * 0.14) * v.weight;
      sumR += (Math.sin(v.pR) * 0.86 + Math.sin(v.pR * 2) * 0.14) * v.weight;
    }

    outL[i] += sumL * env;
    outR[i] += sumR * env;
  }
}

/**
 * Shared studio finishing chain: low-end tightening, warm low-mid polish,
 * air roll-off, FDN studio room reverb, soft saturation, and exact tail fade.
 */
function applyStudioBus(dryL, dryR, reverbSendL, reverbSendR, {
  reverbFeedback = 0.78,
  reverbDamp = 0.52,
  wetMix = 0.36,
  fadeOutStartSec,
  durationSec,
}) {
  const numSamples = dryL.length;
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);

  const rev = createFdnReverb(reverbFeedback, reverbDamp);
  const hpL = createBiquad('highpass', 28, 0.707);
  const hpR = createBiquad('highpass', 28, 0.707);
  const warmL = createBiquad('lowshelf', 190, 0.707, 1.5);
  const warmR = createBiquad('lowshelf', 190, 0.707, 1.5);
  const lpL = createBiquad('lowpass', 9500, 0.707);
  const lpR = createBiquad('lowpass', 9500, 0.707);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / SAMPLE_RATE;
    const r = rev(reverbSendL[i], reverbSendR[i]);

    const mixL = lpL(warmL(hpL(dryL[i] + r.l * wetMix)));
    const mixR = lpR(warmR(hpR(dryR[i] + r.r * wetMix)));

    // Gentle soft-knee tape warmth
    const satL = Math.tanh(mixL * 0.95);
    const satR = Math.tanh(mixR * 0.95);

    const fadeIn = smoothstep(0, 0.04, t);
    const fadeOut = 1 - smoothstep(fadeOutStartSec, durationSec, t);
    const env = fadeIn * fadeOut;

    outL[i] = satL * env;
    outR[i] = satR * env;
  }

  return { outL, outR };
}

// ============================================================================
// Spot 1 (6.00s / 360f): Cold Open — Unhurried Editorial Warmth
// ============================================================================

function synthesizeSpot01ColdOpen() {
  const durationSec = 6.0;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261201);

  // 0.00-1.20s: Spacious warm low-end breath / subtle atmospheric bloom
  renderAirPadChord(dryL, dryR, {
    freqs: [146.83, 220.0, 293.66, 369.99], // D3, A3, D4, F#4
    startSec: 0.02,
    durationSec: 5.55,
    amp: 0.11,
    fadeInSec: 1.15,
    fadeOutSec: 1.55,
    lfoHz: 0.16,
  });

  renderWarmSub(dryL, dryR, {
    hz: 73.42, // D2
    startSec: 0.15,
    durationSec: 5.2,
    amp: 0.24,
    attackSec: 0.85,
    releaseSec: 1.4,
  });

  // 1.20-4.60s: Calm, resonant Dmaj9 -> Aadd9 editorial studio chord arrival (~88 BPM feel)
  const chord1 = [
    { hz: 220.0, offset: 0.0, pan: 0.42, amp: 0.20 },   // A3
    { hz: 293.66, offset: 0.09, pan: 0.56, amp: 0.22 }, // D4
    { hz: 369.99, offset: 0.19, pan: 0.38, amp: 0.21 }, // F#4
    { hz: 493.88, offset: 0.29, pan: 0.62, amp: 0.18 }, // B4
    { hz: 659.25, offset: 0.41, pan: 0.48, amp: 0.16 }, // E5
  ];

  for (const note of chord1) {
    const jitter = rng() * 0.008;
    const t0 = 1.20 + note.offset + jitter;
    renderRhodesNote(dryL, dryR, {
      hz: note.hz,
      startSec: t0,
      durationSec: 3.9 - note.offset,
      amp: note.amp,
      pan: note.pan,
      warmth: 0.74,
      attackSec: 0.018,
      decayRate: 0.72,
    });
    renderRhodesNote(sendL, sendR, {
      hz: note.hz,
      startSec: t0,
      durationSec: 3.4 - note.offset,
      amp: note.amp * 0.9,
      pan: note.pan,
      warmth: 0.58,
      attackSec: 0.022,
      decayRate: 0.82,
    });
  }

  // Gentle resolving upper-register echo around 2.65s (wordmark settle)
  const resolveTouch = [
    { hz: 554.37, offset: 0.0, pan: 0.44, amp: 0.13 },  // C#5
    { hz: 659.25, offset: 0.24, pan: 0.58, amp: 0.14 }, // E5
  ];
  for (const note of resolveTouch) {
    const t0 = 2.68 + note.offset;
    renderRhodesNote(dryL, dryR, {
      hz: note.hz,
      startSec: t0,
      durationSec: 2.75 - note.offset,
      amp: note.amp,
      pan: note.pan,
      warmth: 0.68,
      attackSec: 0.02,
      decayRate: 0.88,
    });
    renderRhodesNote(sendL, sendR, {
      hz: note.hz,
      startSec: t0,
      durationSec: 2.6 - note.offset,
      amp: note.amp,
      pan: note.pan,
      warmth: 0.5,
      attackSec: 0.025,
      decayRate: 0.95,
    });
  }

  // Add subtle pad send for lush studio tail into 4.60-6.00s decay
  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.32;
    sendR[i] += dryR[i] * 0.32;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.80,
    reverbDamp: 0.54,
    wetMix: 0.38,
    fadeOutStartSec: 5.75,
    durationSec,
  });
}

/**
 * Helper to place both dry + reverb send Rhodes notes cleanly with subtle human jitter.
 */
function createRhodesPlayer(dryL, dryR, sendL, sendR, rng) {
  return (hz, startSec, durSec, amp, pan, warmth = 0.72, decayRate = 0.85) => {
    const t0 = Math.max(0.02, startSec + rng() * 0.007);
    renderRhodesNote(dryL, dryR, {
      hz,
      startSec: t0,
      durationSec: durSec,
      amp,
      pan,
      warmth,
      attackSec: 0.016,
      decayRate,
    });
    renderRhodesNote(sendL, sendR, {
      hz,
      startSec: t0,
      durationSec: durSec,
      amp: amp * 0.85,
      pan,
      warmth: warmth * 0.8,
      attackSec: 0.02,
      decayRate: decayRate * 1.05,
    });
  };
}

// ============================================================================
// Spot 2 (22.00s / 1320f): Thread + Causal Pre-Show + Interactive Show — 90 BPM
// ============================================================================

function synthesizeSpot02ThreadShow() {
  const durationSec = 22.0;
  const k = durationSec / 24.0;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261202);
  const rawRhodes = createRhodesPlayer(dryL, dryR, sendL, sendR, rng);
  const playRhodes = (hz, startSec, durSec, amp, pan, warmth = 0.72, decayRate = 0.85) =>
    rawRhodes(hz, startSec * k, durSec * k, amp, pan, warmth, decayRate / Math.sqrt(k));
  const scaledPad = (opts) =>
    renderAirPadChord(dryL, dryR, { ...opts, startSec: opts.startSec * k, durationSec: opts.durationSec * k });
  const scaledSub = (opts) =>
    renderWarmSub(dryL, dryR, { ...opts, startSec: opts.startSec * k, durationSec: opts.durationSec * k });

  // 0.00-5.20s (scaled to 28.0s): Intimate warm minimal Dmaj9 pocket leaving wide space for calm typing
  scaledPad({
    freqs: [146.83, 220.0, 277.18, 329.63], // Dmaj9 pad
    startSec: 0.04,
    durationSec: 5.4,
    amp: 0.085,
    fadeInSec: 0.85,
    fadeOutSec: 1.2,
    lfoHz: 0.15,
  });

  scaledSub({
    hz: 73.42, // D2
    startSec: 0.12,
    durationSec: 5.05,
    amp: 0.22,
    attackSec: 0.35,
    releaseSec: 0.75,
  });

  playRhodes(220.0, 0.20, 3.6, 0.15, 0.44, 0.65, 0.78);  // A3
  playRhodes(329.63, 0.45, 3.4, 0.13, 0.56, 0.62, 0.80); // E4
  playRhodes(293.66, 2.00, 2.6, 0.14, 0.46, 0.66, 0.82); // D4
  playRhodes(369.99, 2.35, 2.4, 0.12, 0.54, 0.62, 0.85); // F#4
  playRhodes(220.0, 3.85, 2.0, 0.12, 0.42, 0.64, 0.86);  // A3 gentle anchor

  // 5.20-9.80s (scaled): Thoughtful inquisitive Bm9 -> Aadd9 pulse (agent reads runtime.ts & router.ts)
  scaledPad({
    freqs: [123.47, 220.0, 293.66, 369.99], // Bm9 pad
    startSec: 5.05,
    durationSec: 2.75,
    amp: 0.09,
    fadeInSec: 0.65,
    fadeOutSec: 0.9,
    lfoHz: 0.16,
  });

  scaledSub({
    hz: 61.74, // B1
    startSec: 5.20,
    durationSec: 2.35,
    amp: 0.22,
    attackSec: 0.24,
    releaseSec: 0.65,
  });

  playRhodes(246.94, 5.22, 2.4, 0.15, 0.40, 0.70, 0.80); // B3
  playRhodes(293.66, 5.36, 2.3, 0.15, 0.52, 0.72, 0.80); // D4
  playRhodes(369.99, 5.52, 2.2, 0.14, 0.60, 0.74, 0.82); // F#4
  playRhodes(554.37, 5.85, 2.0, 0.11, 0.38, 0.78, 0.88); // C#5 inquisitive
  playRhodes(440.0, 6.65, 1.6, 0.11, 0.55, 0.70, 0.90);  // A4

  scaledPad({
    freqs: [110.0, 220.0, 277.18, 329.63], // Aadd9 pad
    startSec: 7.35,
    durationSec: 2.75,
    amp: 0.09,
    fadeInSec: 0.65,
    fadeOutSec: 0.9,
    lfoHz: 0.15,
  });

  scaledSub({
    hz: 55.0, // A1
    startSec: 7.50,
    durationSec: 2.35,
    amp: 0.22,
    attackSec: 0.22,
    releaseSec: 0.65,
  });

  playRhodes(220.0, 7.52, 2.4, 0.15, 0.43, 0.70, 0.80);  // A3
  playRhodes(329.63, 7.68, 2.3, 0.14, 0.56, 0.72, 0.82); // E4
  playRhodes(493.88, 7.86, 2.1, 0.13, 0.46, 0.74, 0.84); // B4
  playRhodes(554.37, 8.25, 1.9, 0.11, 0.60, 0.78, 0.88); // C#5
  playRhodes(659.25, 8.95, 1.5, 0.10, 0.44, 0.75, 0.92); // E5

  // 9.80-15.00s (scaled): Warm harmonic lift (Gmaj9 -> Em9) as kite_show opens living blueprint
  scaledPad({
    freqs: [196.0, 246.94, 293.66, 369.99, 440.0], // Gmaj9
    startSec: 9.65,
    durationSec: 3.0,
    amp: 0.10,
    fadeInSec: 0.7,
    fadeOutSec: 1.0,
    lfoHz: 0.17,
  });

  scaledSub({
    hz: 98.0, // G2
    startSec: 9.80,
    durationSec: 2.65,
    amp: 0.21,
    attackSec: 0.22,
    releaseSec: 0.7,
  });

  playRhodes(196.0, 9.82, 2.7, 0.16, 0.42, 0.72, 0.78);  // G3
  playRhodes(293.66, 9.96, 2.6, 0.15, 0.55, 0.74, 0.78); // D4
  playRhodes(369.99, 10.12, 2.5, 0.14, 0.46, 0.76, 0.80); // F#4
  playRhodes(440.0, 10.28, 2.4, 0.13, 0.60, 0.76, 0.82);  // A4
  playRhodes(659.25, 10.65, 2.2, 0.11, 0.38, 0.82, 0.88); // E5 shimmer
  playRhodes(587.33, 11.55, 1.8, 0.11, 0.56, 0.74, 0.90); // D5

  scaledPad({
    freqs: [164.81, 246.94, 293.66, 369.99], // Em9
    startSec: 12.25,
    durationSec: 3.0,
    amp: 0.095,
    fadeInSec: 0.7,
    fadeOutSec: 1.0,
    lfoHz: 0.14,
  });

  scaledSub({
    hz: 82.41, // E2
    startSec: 12.40,
    durationSec: 2.65,
    amp: 0.22,
    attackSec: 0.24,
    releaseSec: 0.7,
  });

  playRhodes(164.81, 12.42, 2.6, 0.15, 0.44, 0.68, 0.80); // E3
  playRhodes(246.94, 12.58, 2.5, 0.14, 0.54, 0.70, 0.80); // B3
  playRhodes(392.0, 12.74, 2.4, 0.13, 0.46, 0.72, 0.82);  // G4
  playRhodes(369.99, 13.15, 2.2, 0.12, 0.58, 0.72, 0.86); // F#4
  playRhodes(587.33, 14.05, 1.8, 0.10, 0.48, 0.70, 0.90); // D5 gentle breath

  // 15.00-22.60s (scaled): Warm resolving Dmaj9(13) swell as Option 1 clicked, runtime.ts edited, blueprint -> 60%
  scaledPad({
    freqs: [146.83, 220.0, 277.18, 369.99, 493.88], // Dmaj9(13)
    startSec: 14.90,
    durationSec: 7.45,
    amp: 0.115,
    fadeInSec: 0.85,
    fadeOutSec: 2.25,
    lfoHz: 0.18,
  });

  scaledSub({
    hz: 73.42, // D2
    startSec: 15.05,
    durationSec: 6.95,
    amp: 0.25,
    attackSec: 0.25,
    releaseSec: 1.8,
  });

  const swellChord = [
    { hz: 220.0, offset: 0.0, pan: 0.40, amp: 0.18 },   // A3
    { hz: 293.66, offset: 0.08, pan: 0.54, amp: 0.19 }, // D4
    { hz: 369.99, offset: 0.16, pan: 0.44, amp: 0.18 }, // F#4
    { hz: 493.88, offset: 0.25, pan: 0.60, amp: 0.16 }, // B4
    { hz: 659.25, offset: 0.35, pan: 0.48, amp: 0.15 }, // E5
  ];
  for (const note of swellChord) {
    playRhodes(note.hz, 15.10 + note.offset, 5.6 - note.offset, note.amp, note.pan, 0.76, 0.65);
  }

  // Gentle resolving cadence as agent edits src/runtime.ts & blueprint advances to 60%
  playRhodes(554.37, 18.20, 3.2, 0.12, 0.45, 0.68, 0.85); // C#5
  playRhodes(587.33, 18.85, 3.0, 0.13, 0.55, 0.70, 0.88); // D5
  playRhodes(440.0, 19.60, 2.6, 0.11, 0.48, 0.66, 0.92);  // A4

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.28;
    sendR[i] += dryR[i] * 0.28;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.79,
    reverbDamp: 0.53,
    wetMix: 0.36,
    fadeOutStartSec: durationSec - 0.35,
    durationSec,
  });
}

// ============================================================================
// Spot 3 (19.50s / 1170f): Agentic Browser QA — 90 BPM Studio Bed
// ============================================================================

function synthesizeSpot03BrowserQa() {
  const durationSec = 19.5;
  const k = durationSec / 19.5;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261203);
  const rawRhodes = createRhodesPlayer(dryL, dryR, sendL, sendR, rng);
  const playRhodes = (hz, startSec, durSec, amp, pan, warmth = 0.72, decayRate = 0.85) =>
    rawRhodes(hz, startSec * k, durSec * k, amp, pan, warmth, decayRate / Math.sqrt(k));
  const scaledPad = (opts) =>
    renderAirPadChord(dryL, dryR, { ...opts, startSec: opts.startSec * k, durationSec: opts.durationSec * k });
  const scaledSub = (opts) =>
    renderWarmSub(dryL, dryR, { ...opts, startSec: opts.startSec * k, durationSec: opts.durationSec * k });

  // 0.00-5.00s (scaled): Calm open typing pocket (F#m9 / Dmaj9 warm space)
  scaledPad({
    freqs: [146.83, 220.0, 277.18, 369.99], // Dmaj9 / F#m9
    startSec: 0.04,
    durationSec: 5.2,
    amp: 0.085,
    fadeInSec: 0.8,
    fadeOutSec: 1.2,
    lfoHz: 0.15,
  });

  scaledSub({
    hz: 73.42, // D2
    startSec: 0.12,
    durationSec: 4.85,
    amp: 0.21,
    attackSec: 0.32,
    releaseSec: 0.7,
  });

  playRhodes(185.0, 0.22, 3.4, 0.14, 0.44, 0.64, 0.80);  // F#3
  playRhodes(277.18, 0.50, 3.2, 0.13, 0.56, 0.62, 0.82); // C#4
  playRhodes(329.63, 2.05, 2.5, 0.13, 0.46, 0.65, 0.84); // E4
  playRhodes(440.0, 2.45, 2.3, 0.12, 0.54, 0.64, 0.86);  // A4

  // 5.00-13.50s (scaled): Subtle tactile forward motion (Bm9 -> Gmaj9 -> Asus4) with glassy accents
  scaledPad({
    freqs: [123.47, 220.0, 293.66, 369.99], // Bm9
    startSec: 4.85,
    durationSec: 3.15,
    amp: 0.095,
    fadeInSec: 0.65,
    fadeOutSec: 0.95,
    lfoHz: 0.16,
  });

  scaledSub({
    hz: 61.74, // B1
    startSec: 5.00,
    durationSec: 2.85,
    amp: 0.22,
    attackSec: 0.24,
    releaseSec: 0.7,
  });

  playRhodes(246.94, 5.05, 2.6, 0.15, 0.40, 0.70, 0.80); // B3
  playRhodes(293.66, 5.22, 2.5, 0.15, 0.52, 0.72, 0.80); // D4
  playRhodes(440.0, 5.40, 2.4, 0.14, 0.60, 0.74, 0.82);  // A4
  playRhodes(739.99, 5.75, 2.1, 0.09, 0.36, 0.85, 0.95); // F#5 glassy upper accent
  playRhodes(659.25, 6.45, 1.8, 0.10, 0.62, 0.82, 0.92); // E5

  scaledPad({
    freqs: [196.0, 246.94, 293.66, 369.99], // Gmaj9
    startSec: 7.65,
    durationSec: 3.2,
    amp: 0.10,
    fadeInSec: 0.65,
    fadeOutSec: 0.95,
    lfoHz: 0.17,
  });

  scaledSub({
    hz: 98.0, // G2
    startSec: 7.80,
    durationSec: 2.85,
    amp: 0.21,
    attackSec: 0.22,
    releaseSec: 0.7,
  });

  playRhodes(196.0, 7.85, 2.6, 0.16, 0.42, 0.72, 0.78);  // G3
  playRhodes(293.66, 8.02, 2.5, 0.15, 0.55, 0.74, 0.80); // D4
  playRhodes(369.99, 8.20, 2.4, 0.14, 0.46, 0.76, 0.82); // F#4
  playRhodes(880.0, 8.60, 1.9, 0.08, 0.64, 0.86, 1.00);  // A5 delicate glassy accent
  playRhodes(587.33, 9.35, 1.8, 0.11, 0.38, 0.76, 0.90); // D5

  scaledPad({
    freqs: [110.0, 220.0, 293.66, 329.63], // Asus4
    startSec: 10.50,
    durationSec: 3.15,
    amp: 0.095,
    fadeInSec: 0.65,
    fadeOutSec: 0.95,
    lfoHz: 0.15,
  });

  scaledSub({
    hz: 55.0, // A1
    startSec: 10.65,
    durationSec: 2.85,
    amp: 0.22,
    attackSec: 0.22,
    releaseSec: 0.7,
  });

  playRhodes(220.0, 10.70, 2.6, 0.15, 0.44, 0.70, 0.80); // A3
  playRhodes(293.66, 10.88, 2.5, 0.14, 0.56, 0.72, 0.82); // D4
  playRhodes(329.63, 11.06, 2.4, 0.14, 0.46, 0.74, 0.84); // E4
  playRhodes(493.88, 11.50, 2.1, 0.11, 0.60, 0.78, 0.88); // B4
  playRhodes(554.37, 12.25, 1.8, 0.11, 0.42, 0.76, 0.90); // C#5

  // 13.50-18.20s (scaled): Crisp warm verification resolution (Dmaj9 bloom on 200 OK · Deduplicated)
  scaledPad({
    freqs: [146.83, 220.0, 277.18, 369.99, 659.25], // Dmaj9 bloom
    startSec: 13.40,
    durationSec: 4.75,
    amp: 0.11,
    fadeInSec: 0.65,
    fadeOutSec: 1.65,
    lfoHz: 0.18,
  });

  scaledSub({
    hz: 73.42, // D2
    startSec: 13.52,
    durationSec: 4.35,
    amp: 0.24,
    attackSec: 0.22,
    releaseSec: 1.35,
  });

  const resolveChord = [
    { hz: 220.0, offset: 0.0, pan: 0.40, amp: 0.17 },   // A3
    { hz: 293.66, offset: 0.07, pan: 0.54, amp: 0.18 }, // D4
    { hz: 369.99, offset: 0.14, pan: 0.44, amp: 0.17 }, // F#4
    { hz: 554.37, offset: 0.22, pan: 0.60, amp: 0.14 }, // C#5
    { hz: 659.25, offset: 0.30, pan: 0.48, amp: 0.13 }, // E5
  ];
  for (const note of resolveChord) {
    playRhodes(note.hz, 13.55 + note.offset, 3.8 - note.offset, note.amp, note.pan, 0.76, 0.72);
  }
  playRhodes(739.99, 15.20, 2.3, 0.09, 0.52, 0.80, 0.95); // F#5 crisp resolution

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.28;
    sendR[i] += dryR[i] * 0.28;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.78,
    reverbDamp: 0.54,
    wetMix: 0.35,
    fadeOutStartSec: durationSec - 0.35,
    durationSec,
  });
}

// ============================================================================
// Spot 4 (20.50s / 1230f): Subagents & Context Isolation — 90 BPM Studio Bed
// ============================================================================

function synthesizeSpot04Subagents() {
  const durationSec = 20.5;
  const k = durationSec / 19.5;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261204);
  const rawRhodes = createRhodesPlayer(dryL, dryR, sendL, sendR, rng);
  const playRhodes = (hz, startSec, durSec, amp, pan, warmth = 0.72, decayRate = 0.85) =>
    rawRhodes(hz, startSec * k, durSec * k, amp, pan, warmth, decayRate / Math.sqrt(k));
  const scaledPad = (opts) =>
    renderAirPadChord(dryL, dryR, { ...opts, startSec: opts.startSec * k, durationSec: opts.durationSec * k });
  const scaledSub = (opts) =>
    renderWarmSub(dryL, dryR, { ...opts, startSec: opts.startSec * k, durationSec: opts.durationSec * k });

  // 0.00-5.00s (scaled): Intimate calm planning underscore (Dmaj9)
  scaledPad({
    freqs: [146.83, 220.0, 277.18, 329.63], // Dmaj9
    startSec: 0.04,
    durationSec: 5.2,
    amp: 0.085,
    fadeInSec: 0.8,
    fadeOutSec: 1.2,
    lfoHz: 0.15,
  });

  scaledSub({
    hz: 73.42, // D2
    startSec: 0.12,
    durationSec: 4.85,
    amp: 0.22,
    attackSec: 0.32,
    releaseSec: 0.7,
  });

  playRhodes(293.66, 0.25, 3.4, 0.14, 0.50, 0.65, 0.80); // D4
  playRhodes(220.0, 0.55, 3.2, 0.14, 0.44, 0.64, 0.82);  // A3
  playRhodes(329.63, 2.10, 2.5, 0.13, 0.56, 0.66, 0.84); // E4
  playRhodes(369.99, 2.50, 2.3, 0.12, 0.48, 0.64, 0.86); // F#4

  // 5.00-13.50s (scaled): Gentle 3-voice braided stereo Rhodes interplay (L=0.22 / C=0.50 / R=0.78)
  scaledPad({
    freqs: [196.0, 246.94, 293.66, 369.99], // Gmaj9
    startSec: 4.85,
    durationSec: 3.2,
    amp: 0.095,
    fadeInSec: 0.65,
    fadeOutSec: 0.95,
    lfoHz: 0.16,
  });

  scaledSub({
    hz: 98.0, // G2
    startSec: 5.00,
    durationSec: 2.85,
    amp: 0.21,
    attackSec: 0.22,
    releaseSec: 0.7,
  });

  playRhodes(196.0, 5.05, 2.4, 0.14, 0.22, 0.70, 0.82);  // Left: G3
  playRhodes(293.66, 5.45, 2.2, 0.14, 0.50, 0.72, 0.84); // Center: D4
  playRhodes(369.99, 5.85, 2.1, 0.13, 0.78, 0.74, 0.84); // Right: F#4
  playRhodes(440.0, 6.35, 1.9, 0.12, 0.24, 0.74, 0.86);  // Left: A4
  playRhodes(493.88, 6.80, 1.8, 0.12, 0.50, 0.75, 0.88); // Center: B4
  playRhodes(587.33, 7.25, 1.7, 0.11, 0.76, 0.76, 0.90); // Right: D5

  scaledPad({
    freqs: [110.0, 220.0, 277.18, 329.63], // Aadd9
    startSec: 7.70,
    durationSec: 3.2,
    amp: 0.095,
    fadeInSec: 0.65,
    fadeOutSec: 0.95,
    lfoHz: 0.17,
  });

  scaledSub({
    hz: 55.0, // A1
    startSec: 7.85,
    durationSec: 2.85,
    amp: 0.22,
    attackSec: 0.22,
    releaseSec: 0.7,
  });

  playRhodes(220.0, 7.90, 2.4, 0.14, 0.22, 0.70, 0.82);  // Left: A3
  playRhodes(329.63, 8.30, 2.2, 0.14, 0.50, 0.72, 0.84); // Center: E4
  playRhodes(554.37, 8.70, 2.1, 0.12, 0.78, 0.76, 0.86); // Right: C#5
  playRhodes(493.88, 9.20, 1.9, 0.12, 0.24, 0.74, 0.88); // Left: B4
  playRhodes(659.25, 9.65, 1.8, 0.11, 0.50, 0.78, 0.90); // Center: E5
  playRhodes(440.0, 10.10, 1.7, 0.11, 0.76, 0.72, 0.90); // Right: A4

  scaledPad({
    freqs: [123.47, 220.0, 293.66, 369.99], // Bm9
    startSec: 10.55,
    durationSec: 3.15,
    amp: 0.10,
    fadeInSec: 0.65,
    fadeOutSec: 0.95,
    lfoHz: 0.15,
  });

  scaledSub({
    hz: 61.74, // B1
    startSec: 10.70,
    durationSec: 2.85,
    amp: 0.22,
    attackSec: 0.22,
    releaseSec: 0.7,
  });

  playRhodes(246.94, 10.75, 2.3, 0.14, 0.22, 0.70, 0.82); // Left: B3
  playRhodes(369.99, 11.15, 2.2, 0.13, 0.50, 0.74, 0.84); // Center: F#4
  playRhodes(587.33, 11.55, 2.0, 0.12, 0.78, 0.76, 0.86); // Right: D5
  playRhodes(440.0, 12.05, 1.8, 0.12, 0.26, 0.72, 0.88);  // Left: A4
  playRhodes(554.37, 12.50, 1.7, 0.11, 0.50, 0.76, 0.90); // Center: C#5
  playRhodes(659.25, 12.95, 1.6, 0.10, 0.74, 0.78, 0.92); // Right: E5

  // 13.50-18.20s (scaled): Unified harmonic convergence (Dmaj9(13)) into one green report
  scaledPad({
    freqs: [146.83, 220.0, 277.18, 369.99, 493.88], // Dmaj9(13)
    startSec: 13.40,
    durationSec: 4.75,
    amp: 0.115,
    fadeInSec: 0.65,
    fadeOutSec: 1.65,
    lfoHz: 0.18,
  });

  scaledSub({
    hz: 73.42, // D2
    startSec: 13.52,
    durationSec: 4.35,
    amp: 0.25,
    attackSec: 0.22,
    releaseSec: 1.35,
  });

  const convergeChord = [
    { hz: 220.0, offset: 0.0, pan: 0.40, amp: 0.17 },   // A3
    { hz: 293.66, offset: 0.07, pan: 0.54, amp: 0.18 }, // D4
    { hz: 369.99, offset: 0.14, pan: 0.44, amp: 0.17 }, // F#4
    { hz: 493.88, offset: 0.22, pan: 0.60, amp: 0.15 }, // B4
    { hz: 659.25, offset: 0.30, pan: 0.48, amp: 0.14 }, // E5
  ];
  for (const note of convergeChord) {
    playRhodes(note.hz, 13.55 + note.offset, 3.8 - note.offset, note.amp, note.pan, 0.76, 0.68);
  }
  playRhodes(554.37, 15.15, 2.3, 0.11, 0.46, 0.70, 0.88); // C#5
  playRhodes(587.33, 15.70, 2.2, 0.12, 0.54, 0.72, 0.90); // D5

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.28;
    sendR[i] += dryR[i] * 0.28;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.78,
    reverbDamp: 0.54,
    wetMix: 0.35,
    fadeOutStartSec: durationSec - 0.35,
    durationSec,
  });
}

// ============================================================================
// Spot 5 (26.00s / 1560f): Kite Swarm — La Manada 4-Wolf Pack — 90 BPM
// ============================================================================

function synthesizeSpot05Swarm() {
  const durationSec = 26.0;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261205);
  const playRhodes = createRhodesPlayer(dryL, dryR, sendL, sendR, rng);

  // 0.00-3.50s (SwarmBridgeHero intro): Dmaj9 -> Bm9 bloom with 1.60s detent accent
  renderAirPadChord(dryL, dryR, {
    freqs: [146.83, 220.0, 277.18, 329.63], // Dmaj9
    startSec: 0.02,
    durationSec: 2.0,
    amp: 0.09,
    fadeInSec: 0.45,
    fadeOutSec: 0.75,
    lfoHz: 0.16,
  });

  renderWarmSub(dryL, dryR, {
    hz: 73.42, // D2
    startSec: 0.06,
    durationSec: 1.55,
    amp: 0.22,
    attackSec: 0.2,
    releaseSec: 0.35,
  });

  playRhodes(220.0, 0.12, 1.8, 0.15, 0.42, 0.70, 0.82);  // A3
  playRhodes(293.66, 0.24, 1.7, 0.16, 0.56, 0.72, 0.82); // D4
  playRhodes(369.99, 0.38, 1.6, 0.14, 0.46, 0.74, 0.84); // F#4
  playRhodes(659.25, 0.65, 1.4, 0.11, 0.58, 0.76, 0.88); // E5

  // 1.60s snapFrame=96 rhythmic Bm9 detent accent & swell into 3.50s cross-dissolve
  renderAirPadChord(dryL, dryR, {
    freqs: [123.47, 220.0, 293.66, 369.99], // Bm9
    startSec: 1.55,
    durationSec: 2.15,
    amp: 0.10,
    fadeInSec: 0.35,
    fadeOutSec: 0.7,
    lfoHz: 0.18,
  });

  renderWarmSub(dryL, dryR, {
    hz: 61.74, // B1
    startSec: 1.60,
    durationSec: 1.95,
    amp: 0.23,
    attackSec: 0.08,
    releaseSec: 0.45,
  });

  playRhodes(246.94, 1.60, 1.9, 0.16, 0.40, 0.76, 0.80); // B3 detent accent
  playRhodes(369.99, 1.62, 1.8, 0.15, 0.60, 0.78, 0.82); // F#4
  playRhodes(554.37, 1.68, 1.7, 0.12, 0.48, 0.80, 0.86); // C#5
  playRhodes(659.25, 2.55, 1.3, 0.11, 0.54, 0.76, 0.88); // E5 swell

  // 3.50-7.50s (Desktop typing /kite-swarm): Intimate open Dmaj9/Bm9 pocket
  renderAirPadChord(dryL, dryR, {
    freqs: [146.83, 220.0, 277.18, 369.99], // Dmaj9
    startSec: 3.45,
    durationSec: 4.15,
    amp: 0.08,
    fadeInSec: 0.55,
    fadeOutSec: 0.9,
    lfoHz: 0.15,
  });

  renderWarmSub(dryL, dryR, {
    hz: 73.42, // D2
    startSec: 3.55,
    durationSec: 3.9,
    amp: 0.20,
    attackSec: 0.25,
    releaseSec: 0.6,
  });

  playRhodes(293.66, 3.62, 2.6, 0.13, 0.46, 0.64, 0.82); // D4
  playRhodes(329.63, 4.15, 2.2, 0.12, 0.54, 0.62, 0.84); // E4
  playRhodes(246.94, 5.55, 2.0, 0.12, 0.44, 0.64, 0.86); // B3
  playRhodes(440.0, 6.45, 1.6, 0.11, 0.56, 0.64, 0.88);  // A4

  // 7.50-21.50s (La Manada 4-wolf pack): 4-voice wide stereo Rhodes (0.18 / 0.38 / 0.62 / 0.82)
  // Phase A: 7.50-11.50s — Em9
  renderAirPadChord(dryL, dryR, {
    freqs: [164.81, 246.94, 293.66, 369.99], // Em9
    startSec: 7.40,
    durationSec: 4.25,
    amp: 0.095,
    fadeInSec: 0.6,
    fadeOutSec: 0.9,
    lfoHz: 0.17,
  });
  renderWarmSub(dryL, dryR, {
    hz: 82.41, // E2
    startSec: 7.50,
    durationSec: 3.95,
    amp: 0.22,
    attackSec: 0.18,
    releaseSec: 0.55,
  });
  playRhodes(164.81, 7.55, 2.6, 0.14, 0.18, 0.72, 0.80); // Voice 1: E3
  playRhodes(246.94, 7.95, 2.4, 0.14, 0.38, 0.74, 0.82); // Voice 2: B3
  playRhodes(392.0, 8.35, 2.2, 0.13, 0.62, 0.76, 0.84);  // Voice 3: G4
  playRhodes(587.33, 8.75, 2.1, 0.12, 0.82, 0.78, 0.86); // Voice 4: D5
  playRhodes(440.0, 9.55, 1.9, 0.12, 0.22, 0.74, 0.86);  // Voice 1: A4
  playRhodes(493.88, 10.10, 1.7, 0.12, 0.62, 0.76, 0.88); // Voice 3: B4
  playRhodes(739.99, 11.45, 1.8, 0.10, 0.80, 0.84, 0.94); // Crystalline accent (~11.5s switch)

  // Phase B: 11.50-15.50s — Gmaj9
  renderAirPadChord(dryL, dryR, {
    freqs: [196.0, 246.94, 293.66, 369.99], // Gmaj9
    startSec: 11.40,
    durationSec: 4.25,
    amp: 0.10,
    fadeInSec: 0.6,
    fadeOutSec: 0.9,
    lfoHz: 0.18,
  });
  renderWarmSub(dryL, dryR, {
    hz: 98.0, // G2
    startSec: 11.50,
    durationSec: 3.95,
    amp: 0.22,
    attackSec: 0.18,
    releaseSec: 0.55,
  });
  playRhodes(196.0, 11.55, 2.6, 0.15, 0.18, 0.72, 0.80); // Voice 1: G3
  playRhodes(293.66, 11.95, 2.4, 0.14, 0.38, 0.74, 0.82); // Voice 2: D4
  playRhodes(369.99, 12.35, 2.2, 0.14, 0.62, 0.76, 0.84); // Voice 3: F#4
  playRhodes(659.25, 12.75, 2.1, 0.12, 0.82, 0.78, 0.86); // Voice 4: E5
  playRhodes(440.0, 13.55, 1.9, 0.12, 0.38, 0.74, 0.88);  // Voice 2: A4
  playRhodes(587.33, 14.15, 1.7, 0.12, 0.82, 0.76, 0.88); // Voice 4: D5
  playRhodes(880.0, 15.45, 1.8, 0.09, 0.20, 0.86, 0.96);  // Crystalline accent (~15.5s switch)

  // Phase C: 15.50-18.50s — Aadd9
  renderAirPadChord(dryL, dryR, {
    freqs: [110.0, 220.0, 277.18, 329.63], // Aadd9
    startSec: 15.40,
    durationSec: 3.3,
    amp: 0.10,
    fadeInSec: 0.5,
    fadeOutSec: 0.8,
    lfoHz: 0.18,
  });
  renderWarmSub(dryL, dryR, {
    hz: 55.0, // A1
    startSec: 15.50,
    durationSec: 2.95,
    amp: 0.22,
    attackSec: 0.18,
    releaseSec: 0.5,
  });
  playRhodes(220.0, 15.55, 2.3, 0.14, 0.18, 0.72, 0.82); // Voice 1: A3
  playRhodes(329.63, 15.90, 2.1, 0.14, 0.38, 0.74, 0.84); // Voice 2: E4
  playRhodes(493.88, 16.25, 2.0, 0.13, 0.62, 0.76, 0.86); // Voice 3: B4
  playRhodes(554.37, 16.60, 1.9, 0.12, 0.82, 0.78, 0.88); // Voice 4: C#5
  playRhodes(659.25, 17.30, 1.6, 0.11, 0.38, 0.78, 0.90); // Voice 2: E5
  playRhodes(739.99, 18.45, 1.7, 0.10, 0.62, 0.84, 0.95); // Crystalline accent (~18.5s switch)

  // Phase D: 18.50-21.50s — Bm9
  renderAirPadChord(dryL, dryR, {
    freqs: [123.47, 220.0, 293.66, 369.99], // Bm9
    startSec: 18.40,
    durationSec: 3.3,
    amp: 0.105,
    fadeInSec: 0.5,
    fadeOutSec: 0.85,
    lfoHz: 0.17,
  });
  renderWarmSub(dryL, dryR, {
    hz: 61.74, // B1
    startSec: 18.50,
    durationSec: 2.95,
    amp: 0.23,
    attackSec: 0.18,
    releaseSec: 0.5,
  });
  playRhodes(246.94, 18.55, 2.3, 0.15, 0.18, 0.72, 0.82); // Voice 1: B3
  playRhodes(369.99, 18.90, 2.1, 0.14, 0.38, 0.74, 0.84); // Voice 2: F#4
  playRhodes(440.0, 19.25, 2.0, 0.13, 0.62, 0.76, 0.86);  // Voice 3: A4
  playRhodes(587.33, 19.60, 1.9, 0.12, 0.82, 0.78, 0.88); // Voice 4: D5
  playRhodes(554.37, 20.30, 1.6, 0.12, 0.38, 0.76, 0.90); // Voice 2: C#5
  playRhodes(880.0, 21.28, 1.7, 0.10, 0.78, 0.86, 0.96);  // Crystalline accent (~21.3s switch)

  // 21.50-26.00s: Warm resonant Dmaj9(13) hold resolving smoothly
  renderAirPadChord(dryL, dryR, {
    freqs: [146.83, 220.0, 277.18, 369.99, 493.88], // Dmaj9(13)
    startSec: 21.40,
    durationSec: 4.45,
    amp: 0.115,
    fadeInSec: 0.65,
    fadeOutSec: 1.55,
    lfoHz: 0.18,
  });
  renderWarmSub(dryL, dryR, {
    hz: 73.42, // D2
    startSec: 21.50,
    durationSec: 4.15,
    amp: 0.25,
    attackSec: 0.2,
    releaseSec: 1.25,
  });

  const swarmResolve = [
    { hz: 220.0, offset: 0.0, pan: 0.38, amp: 0.17 },   // A3
    { hz: 293.66, offset: 0.08, pan: 0.52, amp: 0.18 }, // D4
    { hz: 369.99, offset: 0.16, pan: 0.44, amp: 0.17 }, // F#4
    { hz: 493.88, offset: 0.25, pan: 0.62, amp: 0.15 }, // B4
    { hz: 659.25, offset: 0.34, pan: 0.50, amp: 0.14 }, // E5
  ];
  for (const note of swarmResolve) {
    playRhodes(note.hz, 21.55 + note.offset, 3.9 - note.offset, note.amp, note.pan, 0.76, 0.68);
  }
  playRhodes(554.37, 23.15, 2.3, 0.11, 0.44, 0.70, 0.88); // C#5
  playRhodes(587.33, 23.80, 1.9, 0.12, 0.54, 0.72, 0.90); // D5

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.28;
    sendR[i] += dryR[i] * 0.28;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.79,
    reverbDamp: 0.53,
    wetMix: 0.36,
    fadeOutStartSec: 25.65,
    durationSec,
  });
}

// ============================================================================
// Spot 6 (7.00s / 420f): Argos Voice — Intimate 3-Phase Acoustic Shift — 90 BPM
// ============================================================================

function synthesizeSpot06ArgosVoice() {
  const durationSec = 7.0;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261206);
  const playRhodes = createRhodesPlayer(dryL, dryR, sendL, sendR, rng);

  // 0.00-2.27s (Phase 1 · Listening): Spacious Bm9 air pad + B1 sub + F#5/A4 shimmer
  renderAirPadChord(dryL, dryR, {
    freqs: [123.47, 220.0, 293.66, 369.99], // Bm9
    startSec: 0.02,
    durationSec: 2.5,
    amp: 0.105,
    fadeInSec: 0.55,
    fadeOutSec: 0.75,
    lfoHz: 0.16,
  });
  renderWarmSub(dryL, dryR, {
    hz: 61.74, // B1
    startSec: 0.08,
    durationSec: 2.25,
    amp: 0.23,
    attackSec: 0.28,
    releaseSec: 0.5,
  });
  playRhodes(246.94, 0.22, 2.1, 0.14, 0.44, 0.68, 0.82); // B3
  playRhodes(440.0, 0.52, 1.9, 0.13, 0.56, 0.72, 0.85);  // A4
  playRhodes(739.99, 0.88, 1.8, 0.11, 0.40, 0.82, 0.90); // F#5 shimmer
  playRhodes(440.0, 1.48, 1.4, 0.10, 0.60, 0.74, 0.92);  // A4 echo

  // 2.27-4.60s (Phase 2 · Surge / Cast): Warm lift to Gmaj9(#11) ascending tine bloom
  renderAirPadChord(dryL, dryR, {
    freqs: [196.0, 246.94, 293.66, 369.99, 554.37], // Gmaj9(#11)
    startSec: 2.20,
    durationSec: 2.65,
    amp: 0.11,
    fadeInSec: 0.45,
    fadeOutSec: 0.75,
    lfoHz: 0.18,
  });
  renderWarmSub(dryL, dryR, {
    hz: 98.0, // G2
    startSec: 2.27,
    durationSec: 2.35,
    amp: 0.22,
    attackSec: 0.16,
    releaseSec: 0.5,
  });
  const phase2Arp = [
    { hz: 196.0, offset: 0.0, pan: 0.36, amp: 0.15 },  // G3
    { hz: 293.66, offset: 0.14, pan: 0.46, amp: 0.16 }, // D4
    { hz: 369.99, offset: 0.28, pan: 0.54, amp: 0.15 }, // F#4
    { hz: 554.37, offset: 0.42, pan: 0.64, amp: 0.14 }, // C#5
    { hz: 659.25, offset: 0.56, pan: 0.50, amp: 0.13 }, // E5
  ];
  for (const note of phase2Arp) {
    playRhodes(note.hz, 2.27 + note.offset, 2.3 - note.offset, note.amp, note.pan, 0.78, 0.76);
  }
  playRhodes(554.37, 3.65, 1.4, 0.11, 0.42, 0.76, 0.88); // C#5 luminous echo

  // 4.60-7.00s (Phase 3 · Speaking · Character Packs v1.2): Golden Aadd9 -> Dmaj9(13) resolution
  renderAirPadChord(dryL, dryR, {
    freqs: [146.83, 220.0, 277.18, 369.99, 493.88], // Dmaj9(13)
    startSec: 4.55,
    durationSec: 1.90,
    amp: 0.115,
    fadeInSec: 0.35,
    fadeOutSec: 1.05,
    lfoHz: 0.18,
  });
  renderWarmSub(dryL, dryR, {
    hz: 55.0, // A1 pickup
    startSec: 4.60,
    durationSec: 0.58,
    amp: 0.21,
    attackSec: 0.08,
    releaseSec: 0.22,
  });
  renderWarmSub(dryL, dryR, {
    hz: 73.42, // D2 resolution
    startSec: 5.05,
    durationSec: 1.35,
    amp: 0.24,
    attackSec: 0.14,
    releaseSec: 0.75,
  });

  // Aadd9 pickup into Dmaj9(13) editorial resolution
  playRhodes(220.0, 4.60, 1.35, 0.15, 0.42, 0.74, 0.95);  // A3
  playRhodes(329.63, 4.72, 1.30, 0.14, 0.56, 0.76, 0.96); // E4
  playRhodes(554.37, 4.84, 1.25, 0.13, 0.48, 0.78, 0.98); // C#5
  playRhodes(293.66, 5.05, 1.35, 0.17, 0.46, 0.76, 1.02); // D4
  playRhodes(369.99, 5.15, 1.25, 0.16, 0.54, 0.78, 1.05); // F#4
  playRhodes(493.88, 5.26, 1.15, 0.15, 0.40, 0.78, 1.08); // B4
  playRhodes(659.25, 5.38, 1.05, 0.14, 0.60, 0.80, 1.12); // E5

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.26;
    sendR[i] += dryR[i] * 0.26;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.75,
    reverbDamp: 0.54,
    wetMix: 0.35,
    fadeOutStartSec: 6.72,
    durationSec,
  });
}

// ============================================================================
// Spot 7 (21.50s / 1290f): Autonomous Agents & Release Gate — 90 BPM
// ============================================================================

function synthesizeSpot07Agents() {
  const durationSec = 21.5;
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261207);
  const playRhodes = createRhodesPlayer(dryL, dryR, sendL, sendR, rng);

  // 0.00-3.50s (AgentsBridgeHero intro): Picks up Spot 06 Dmaj9(13) baton + 1.60s accent
  renderAirPadChord(dryL, dryR, {
    freqs: [146.83, 220.0, 277.18, 369.99, 493.88], // Dmaj9(13)
    startSec: 0.02,
    durationSec: 3.65,
    amp: 0.095,
    fadeInSec: 0.45,
    fadeOutSec: 0.85,
    lfoHz: 0.16,
  });
  renderWarmSub(dryL, dryR, {
    hz: 73.42, // D2
    startSec: 0.06,
    durationSec: 3.4,
    amp: 0.23,
    attackSec: 0.18,
    releaseSec: 0.55,
  });
  playRhodes(220.0, 0.12, 2.2, 0.15, 0.44, 0.72, 0.80);  // A3
  playRhodes(293.66, 0.24, 2.1, 0.16, 0.54, 0.74, 0.80); // D4
  playRhodes(493.88, 0.40, 1.9, 0.14, 0.46, 0.76, 0.82); // B4
  // 1.60s snapFrame=96 subtle rhythmic accent
  playRhodes(369.99, 1.60, 1.9, 0.16, 0.40, 0.76, 0.80); // F#4
  playRhodes(554.37, 1.63, 1.8, 0.14, 0.60, 0.78, 0.84); // C#5
  playRhodes(659.25, 2.35, 1.4, 0.12, 0.50, 0.74, 0.88); // E5

  // 3.50-11.00s (Project Guardian + typing 7.8s-10.4s): Clean open F#m9 -> Bm9 underscore
  renderAirPadChord(dryL, dryR, {
    freqs: [185.0, 220.0, 277.18, 329.63], // F#m9
    startSec: 3.45,
    durationSec: 3.95,
    amp: 0.085,
    fadeInSec: 0.55,
    fadeOutSec: 0.85,
    lfoHz: 0.15,
  });
  renderWarmSub(dryL, dryR, {
    hz: 92.50, // F#2
    startSec: 3.55,
    durationSec: 3.65,
    amp: 0.21,
    attackSec: 0.22,
    releaseSec: 0.55,
  });
  playRhodes(185.0, 3.60, 2.4, 0.14, 0.42, 0.68, 0.80);  // F#3
  playRhodes(277.18, 3.85, 2.3, 0.14, 0.56, 0.70, 0.82); // C#4
  playRhodes(329.63, 4.95, 2.1, 0.13, 0.46, 0.68, 0.84); // E4
  playRhodes(440.0, 5.75, 1.9, 0.12, 0.54, 0.68, 0.86);  // A4

  renderAirPadChord(dryL, dryR, {
    freqs: [123.47, 220.0, 293.66, 369.99], // Bm9
    startSec: 7.20,
    durationSec: 3.95,
    amp: 0.08,
    fadeInSec: 0.6,
    fadeOutSec: 0.85,
    lfoHz: 0.15,
  });
  renderWarmSub(dryL, dryR, {
    hz: 61.74, // B1
    startSec: 7.30,
    durationSec: 3.65,
    amp: 0.20,
    attackSec: 0.22,
    releaseSec: 0.6,
  });
  // Sparse Rhodes so 7.8s-10.4s typing breathes cleanly
  playRhodes(246.94, 7.35, 2.5, 0.13, 0.44, 0.64, 0.82); // B3
  playRhodes(369.99, 8.95, 2.1, 0.11, 0.56, 0.64, 0.86); // F#4

  // 11.00-17.50s (Release Gate Audit + Approve schema v2): Confident Gmaj9 -> Asus4 lift
  renderAirPadChord(dryL, dryR, {
    freqs: [196.0, 246.94, 293.66, 369.99], // Gmaj9
    startSec: 10.90,
    durationSec: 3.55,
    amp: 0.10,
    fadeInSec: 0.55,
    fadeOutSec: 0.85,
    lfoHz: 0.17,
  });
  renderWarmSub(dryL, dryR, {
    hz: 98.0, // G2
    startSec: 11.00,
    durationSec: 3.25,
    amp: 0.22,
    attackSec: 0.18,
    releaseSec: 0.55,
  });
  playRhodes(196.0, 11.05, 2.6, 0.16, 0.40, 0.72, 0.78); // G3
  playRhodes(293.66, 11.25, 2.5, 0.15, 0.54, 0.74, 0.80); // D4
  playRhodes(369.99, 11.48, 2.4, 0.14, 0.46, 0.76, 0.82); // F#4
  playRhodes(659.25, 12.10, 2.0, 0.12, 0.60, 0.80, 0.88); // E5
  playRhodes(587.33, 13.05, 1.8, 0.12, 0.42, 0.76, 0.90); // D5

  renderAirPadChord(dryL, dryR, {
    freqs: [110.0, 220.0, 293.66, 329.63], // Asus4
    startSec: 14.20,
    durationSec: 3.45,
    amp: 0.105,
    fadeInSec: 0.55,
    fadeOutSec: 0.85,
    lfoHz: 0.18,
  });
  renderWarmSub(dryL, dryR, {
    hz: 55.0, // A1
    startSec: 14.30,
    durationSec: 3.15,
    amp: 0.23,
    attackSec: 0.18,
    releaseSec: 0.55,
  });
  playRhodes(220.0, 14.35, 2.5, 0.16, 0.42, 0.72, 0.80); // A3
  playRhodes(293.66, 14.55, 2.4, 0.15, 0.56, 0.74, 0.82); // D4
  playRhodes(329.63, 14.78, 2.3, 0.14, 0.46, 0.76, 0.84); // E4
  playRhodes(493.88, 15.40, 2.0, 0.12, 0.60, 0.78, 0.88); // B4
  playRhodes(554.37, 16.25, 1.7, 0.12, 0.44, 0.78, 0.90); // C#5

  // 17.50-21.50s: Poised, confident Dmaj9 resolution ready for Wave 4
  renderAirPadChord(dryL, dryR, {
    freqs: [146.83, 220.0, 277.18, 369.99, 493.88], // Dmaj9
    startSec: 17.40,
    durationSec: 3.65,
    amp: 0.115,
    fadeInSec: 0.6,
    fadeOutSec: 1.55,
    lfoHz: 0.18,
  });
  renderWarmSub(dryL, dryR, {
    hz: 73.42, // D2
    startSec: 17.50,
    durationSec: 3.45,
    amp: 0.25,
    attackSec: 0.18,
    releaseSec: 1.25,
  });

  const agentsResolve = [
    { hz: 220.0, offset: 0.0, pan: 0.40, amp: 0.17 },   // A3
    { hz: 293.66, offset: 0.07, pan: 0.54, amp: 0.18 }, // D4
    { hz: 369.99, offset: 0.15, pan: 0.44, amp: 0.17 }, // F#4
    { hz: 554.37, offset: 0.23, pan: 0.60, amp: 0.15 }, // C#5
    { hz: 659.25, offset: 0.32, pan: 0.48, amp: 0.14 }, // E5
  ];
  for (const note of agentsResolve) {
    playRhodes(note.hz, 17.55 + note.offset, 3.35 - note.offset, note.amp, note.pan, 0.76, 0.78);
  }
  playRhodes(739.99, 19.05, 1.9, 0.10, 0.52, 0.80, 0.98); // F#5 poised resolution

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.28;
    sendR[i] += dryR[i] * 0.28;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.79,
    reverbDamp: 0.53,
    wetMix: 0.36,
    fadeOutStartSec: 21.15,
    durationSec,
  });
}

// ============================================================================
// WAV Encoding, 2-Pass Linear Loudnorm & Post-Master Verification
// ============================================================================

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

async function masterWithFfmpegLoudnorm(inputPath, outputPath, {
  targetI = -14.0,
  targetTp = -1.5,
  targetLra = 9.0,
} = {}) {
  if (!fsSync.existsSync(FFMPEG_EXE)) {
    throw new Error(`Bundled ffmpeg.exe not found at ${FFMPEG_EXE}`);
  }

  const filterPrefix = `aresample=${SAMPLE_RATE},aformat=channel_layouts=stereo,`;

  const { stderr: pass1Stderr } = await execFileAsync(
    FFMPEG_EXE,
    [
      '-hide_banner',
      '-y',
      '-i',
      inputPath,
      '-af',
      `${filterPrefix}loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}:print_format=json`,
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

  const tmpOutPath = `${outputPath}.tmp.wav`;
  await execFileAsync(
    FFMPEG_EXE,
    [
      '-hide_banner',
      '-y',
      '-i',
      inputPath,
      '-af',
      `${filterPrefix}loudnorm=${loudnormPass2}`,
      '-ar',
      String(SAMPLE_RATE),
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      tmpOutPath,
    ],
    { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );

  await fs.rename(tmpOutPath, outputPath);
  return m;
}

async function verifyMasteredWav(wavPath, expectedDurationSec) {
  if (!fsSync.existsSync(FFPROBE_EXE)) {
    throw new Error(`Bundled ffprobe.exe not found at ${FFPROBE_EXE}`);
  }

  const { stdout: probeStdout } = await execFileAsync(
    FFPROBE_EXE,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', wavPath],
    { maxBuffer: 8 * 1024 * 1024, windowsHide: true },
  );
  const probe = JSON.parse(probeStdout);
  const stream = probe.streams?.[0] ?? {};
  const durationSec = Number(probe.format?.duration ?? stream.duration ?? 0);

  const { stderr: measureStderr } = await execFileAsync(
    FFMPEG_EXE,
    [
      '-hide_banner',
      '-y',
      '-i',
      wavPath,
      '-af',
      'loudnorm=I=-14.0:TP=-1.5:LRA=9.0:print_format=json',
      '-f',
      'null',
      '-',
    ],
    { maxBuffer: 8 * 1024 * 1024, windowsHide: true },
  );
  const jsonMatch = measureStderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  const loud = jsonMatch ? JSON.parse(jsonMatch[0]) : {};

  const buf = await fs.readFile(wavPath);
  const { left, right } = decodeWavStereo16(buf);
  let clipped = 0;
  let peak = 0;
  for (let i = 0; i < left.length; i += 1) {
    const absMax = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (absMax > peak) peak = absMax;
    if (absMax >= 0.999) clipped += 1;
  }

  const tailSamples = Math.floor(0.2 * SAMPLE_RATE);
  let tailSumSq = 0;
  for (let i = Math.max(0, left.length - tailSamples); i < left.length; i += 1) {
    tailSumSq += (left[i] * left[i] + right[i] * right[i]) * 0.5;
  }
  const tailRms = Math.sqrt(tailSumSq / Math.max(1, tailSamples));
  const tailDb = tailRms > 1e-10 ? `${(20 * Math.log10(tailRms)).toFixed(2)} dBFS` : '-inf dBFS';
  const peakDb = peak > 1e-10 ? `${(20 * Math.log10(peak)).toFixed(2)} dBFS` : '-inf dBFS';

  if (Math.abs(durationSec - expectedDurationSec) > 0.02) {
    throw new Error(`Duration mismatch for ${path.basename(wavPath)}: got ${durationSec}s, expected ${expectedDurationSec}s`);
  }
  if (clipped > 0) {
    throw new Error(`Clipped samples detected in ${path.basename(wavPath)}: ${clipped}`);
  }
  const tailDbNum = tailRms > 1e-10 ? 20 * Math.log10(tailRms) : -Infinity;
  if (tailDbNum > -70.0) {
    throw new Error(`Tail RMS too loud for ${path.basename(wavPath)}: ${tailDbNum.toFixed(2)} dBFS (expected <= -70.0 dBFS)`);
  }

  return {
    file: path.basename(wavPath),
    durationSec: durationSec.toFixed(3),
    sampleRate: stream.sample_rate,
    channels: stream.channels,
    lufs: loud.input_i,
    tp: loud.input_tp,
    lra: loud.input_lra,
    samplePeak: peakDb,
    clippedSamples: clipped,
    tailRms: tailDb,
  };
}

async function buildSpotBed(tmpDir, name, synthFn, outPath, expectedDurationSec) {
  const { outL, outR } = synthFn();
  const rawPath = path.join(tmpDir, `${name}-raw-24bit.wav`);
  await fs.writeFile(rawPath, encodeWavStereo24(outL, outR, SAMPLE_RATE));

  await masterWithFfmpegLoudnorm(rawPath, outPath, {
    targetI: -14.0,
    targetTp: -1.5,
    targetLra: 9.0,
  });

  const report = await verifyMasteredWav(outPath, expectedDurationSec);
  console.log(
    `[spot-audio] ${report.file}: duration=${report.durationSec}s (${report.sampleRate}Hz ${report.channels}ch) | LUFS=${report.lufs} | TP=${report.tp} dBTP | LRA=${report.lra} | samplePeak=${report.samplePeak} | clipped=${report.clippedSamples} | tailRMS=${report.tailRms}`,
  );
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(AUDIO_DIR, { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kite-spot-audio-'));

  try {
    await buildSpotBed(tmpDir, 'spot-01', synthesizeSpot01ColdOpen, SPOT_01_OUT, 6.0);
    await buildSpotBed(tmpDir, 'spot-02', synthesizeSpot02ThreadShow, SPOT_02_OUT, 22.0);
    await buildSpotBed(tmpDir, 'spot-03', synthesizeSpot03BrowserQa, SPOT_03_OUT, 19.5);
    await buildSpotBed(tmpDir, 'spot-04', synthesizeSpot04Subagents, SPOT_04_OUT, 20.5);
    await buildSpotBed(tmpDir, 'spot-05', synthesizeSpot05Swarm, SPOT_05_OUT, 26.0);
    await buildSpotBed(tmpDir, 'spot-06', synthesizeSpot06ArgosVoice, SPOT_06_OUT, 7.0);
    await buildSpotBed(tmpDir, 'spot-07', synthesizeSpot07Agents, SPOT_07_OUT, 21.5);
    console.log(`[spot-audio] Done in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[spot-audio] Failed:', err);
  process.exit(1);
});
