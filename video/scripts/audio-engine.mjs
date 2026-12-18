import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const VIDEO_ROOT = path.resolve(__dirname, '..');
export const AUDIO_DIR = path.join(VIDEO_ROOT, 'public', 'audio');
export const SFX_DIR = path.join(AUDIO_DIR, 'sfx');

const COMPOSITOR_DIR = path.join(
  VIDEO_ROOT,
  'node_modules',
  '@remotion',
  'compositor-win32-x64-msvc',
);
export const FFMPEG_EXE = path.join(COMPOSITOR_DIR, 'ffmpeg.exe');
export const FFPROBE_EXE = path.join(COMPOSITOR_DIR, 'ffprobe.exe');

export const SAMPLE_RATE = 48000;
export const TWO_PI = Math.PI * 2;

// ============================================================================
// Core Math, PRNG, Filters & Warm Studio FDN Reverb
// ============================================================================

export function clamp(x, min, max) {
  return x < min ? min : x > max ? max : x;
}

export function smoothstep(edge0, edge1, x) {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function cosineFade(edge0, edge1, x) {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

export function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

export function createBiquad(type, freqHz, q = 0.707, gainDb = 0) {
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
  } else if (type === 'lowshelf') {
    const sqA = Math.sqrt(A);
    const twoSqAAlpha = 2 * sqA * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqAAlpha;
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

export function createPinkNoise(seed) {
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

export function createFdnReverb(feedback = 0.80, dampCoeff = 0.54) {
  const hpfL = createBiquad('highpass', 210, 0.707);
  const hpfR = createBiquad('highpass', 210, 0.707);
  const preDelayLen = Math.round(SAMPLE_RATE * 0.026);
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
// Rich Organic Studio Instruments (Felt Piano, Juno Strings, Muted Bass,
// Lyrical Acoustic/Marimba Pluck, Soft Brushed Percussion)
// ============================================================================

/**
 * Multi-harmonic warm felt piano with soft felt-hammer transient, gentle string
 * chorus detuning, velocity-scaled warmth, and natural pedal resonance.
 */
export function renderFeltPianoNote(outL, outR, {
  hz,
  startSec,
  durationSec,
  amp = 0.20,
  pan = 0.5,
  warmth = 0.68,
  attackSec = 0.018,
  decayRate = 0.78,
  detuneCents = 3.8,
}) {
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + durationSec) * SAMPLE_RATE));
  if (endIdx <= startIdx) return;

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
  const velBright = clamp(0.45 + amp * 2.2, 0.45, 1.05) * warmth;

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const rel = cosineFade(durationSec - 0.38, durationSec, t);
    const atk = cosineFade(0, attackSec, t);
    const env = atk * (0.82 * Math.exp(-t * decayRate) + 0.18 * Math.exp(-t * decayRate * 0.35)) * (1 - rel);

    p1 += inc1;
    p2 += inc2;
    p3 += inc3;
    if (p1 >= TWO_PI) p1 -= TWO_PI;
    if (p2 >= TWO_PI) p2 -= TWO_PI;
    if (p3 >= TWO_PI) p3 -= TWO_PI;

    const fund = Math.sin(p1) * 0.62 + (Math.sin(p2) + Math.sin(p3)) * 0.19;
    const h2 = Math.sin(p1 * 2.0) * 0.24 * Math.exp(-t * 2.0) * velBright;
    const h3 = Math.sin(p1 * 3.0) * 0.08 * Math.exp(-t * 3.8) * velBright;
    const feltThump = Math.sin(p1 * 0.5) * 0.05 * Math.exp(-t * 18.0);

    const sig = (fund + h2 + h3 + feltThump) * env * amp;
    outL[i] += sig * gainL;
    outR[i] += sig * gainR;
  }
}

/**
 * Lush stereo analog Juno/string warmth pad with -18 dB/oct gentle warmth LP
 * and subtle stereo chorus movement (zero harsh upper-mid buzz).
 */
export function renderJunoStringPad(outL, outR, {
  freqs,
  startSec,
  durationSec,
  amp = 0.09,
  fadeInSec = 1.1,
  fadeOutSec = 1.4,
  lfoHz = 0.17,
  cutoffHz = 1850,
}) {
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + durationSec) * SAMPLE_RATE));
  if (endIdx <= startIdx) return;

  // Cascaded biquad + 1-pole for -18 dB/oct warm rolloff
  const lpL1 = createBiquad('lowpass', cutoffHz, 0.68);
  const lpR1 = createBiquad('lowpass', cutoffHz, 0.68);
  const lpCoeff = clamp((TWO_PI * cutoffHz) / SAMPLE_RATE, 0.02, 0.45);
  let lpL2 = 0;
  let lpR2 = 0;

  const voices = freqs.map((hz, idx) => ({
    incL: (TWO_PI * hz * Math.pow(2, -4.8 / 1200)) / SAMPLE_RATE,
    incR: (TWO_PI * hz * Math.pow(2, 4.8 / 1200)) / SAMPLE_RATE,
    pL: (idx * 0.89) % TWO_PI,
    pR: (idx * 1.41) % TWO_PI,
    weight: 1 / Math.sqrt(freqs.length),
  }));

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const atk = cosineFade(0, fadeInSec, t);
    const rel = 1 - cosineFade(durationSec - fadeOutSec, durationSec, t);
    const breath = 0.86 + 0.14 * Math.sin(TWO_PI * lfoHz * t);
    const env = atk * rel * breath * amp;

    let sumL = 0;
    let sumR = 0;
    for (const v of voices) {
      v.pL += v.incL;
      v.pR += v.incR;
      if (v.pL >= TWO_PI) v.pL -= TWO_PI;
      if (v.pR >= TWO_PI) v.pR -= TWO_PI;
      // Warm analog string blend: fundamental + gentle 2nd + soft 3rd
      const sL = Math.sin(v.pL) * 0.78 + Math.sin(v.pL * 2) * 0.16 + Math.sin(v.pL * 3) * 0.06;
      const sR = Math.sin(v.pR) * 0.78 + Math.sin(v.pR * 2) * 0.16 + Math.sin(v.pR * 3) * 0.06;
      sumL += sL * v.weight;
      sumR += sR * v.weight;
    }

    const fL = lpL1(sumL);
    const fR = lpR1(sumR);
    lpL2 += (fL - lpL2) * lpCoeff;
    lpR2 += (fR - lpR2) * lpCoeff;

    outL[i] += lpL2 * env;
    outR[i] += lpR2 * env;
  }
}

/**
 * Expressive deep warm sub-bass + soft muted bass guitar movement.
 */
export function renderWarmBass(outL, outR, {
  hz,
  startSec,
  durationSec,
  amp = 0.24,
  attackSec = 0.05,
  releaseSec = 0.45,
  pluckAmount = 0.28,
}) {
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + durationSec) * SAMPLE_RATE));
  if (endIdx <= startIdx) return;

  let phase = 0;
  const inc = (TWO_PI * hz) / SAMPLE_RATE;

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const atk = cosineFade(0, attackSec, t);
    const rel = 1 - cosineFade(durationSec - releaseSec, durationSec, t);
    const decay = 0.66 + 0.34 * Math.exp(-t * 0.75);
    const env = atk * rel * decay;

    phase += inc;
    if (phase >= TWO_PI) phase -= TWO_PI;

    const h2 = Math.sin(phase * 2.0) * (0.14 + pluckAmount * 0.22 * Math.exp(-t * 5.2));
    const h3 = Math.sin(phase * 3.0) * pluckAmount * 0.08 * Math.exp(-t * 9.0);
    const sig = (Math.sin(phase) * 0.86 + h2 + h3) * env * amp;
    outL[i] += sig * 0.707;
    outR[i] += sig * 0.707;
  }
}

/**
 * Lyrical warm mid-register plucked acoustic / marimba voice for breathing
 * call-and-response melodic phrases (never mechanical/robotic!).
 */
export function renderAcousticPluck(outL, outR, {
  hz,
  startSec,
  durationSec = 1.6,
  amp = 0.11,
  pan = 0.5,
  decayRate = 2.1,
}) {
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + durationSec) * SAMPLE_RATE));
  if (endIdx <= startIdx) return;

  let p = 0;
  const inc = (TWO_PI * hz) / SAMPLE_RATE;
  const gainL = Math.cos(pan * Math.PI * 0.5);
  const gainR = Math.sin(pan * Math.PI * 0.5);

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const atk = cosineFade(0, 0.011, t);
    const rel = 1 - cosineFade(durationSec - 0.18, durationSec, t);
    const env = atk * Math.exp(-t * decayRate) * (1 - rel);

    p += inc;
    if (p >= TWO_PI) p -= TWO_PI;

    // Warm marimba/nylon blend: strong fundamental + woody 2nd + soft 4th bloom
    const sig =
      (Math.sin(p) * 0.76 +
        Math.sin(p * 2.0) * 0.18 * Math.exp(-t * 4.5) +
        Math.sin(p * 4.0) * 0.05 * Math.exp(-t * 14.0)) *
      env *
      amp;
    outL[i] += sig * gainL;
    outR[i] += sig * gainR;
  }
}

/**
 * Soft damped acoustic kick for energetic showcase beats only.
 */
export function renderBrushedKick(outL, outR, { startSec, amp = 0.16 }) {
  const dur = 0.28;
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + dur) * SAMPLE_RATE));
  let phase = 0;
  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const freq = 42 + 46 * Math.exp(-t * 32);
    phase += (TWO_PI * freq) / SAMPLE_RATE;
    const env = cosineFade(0, 0.006, t) * Math.exp(-t * 11.5) * (1 - cosineFade(dur - 0.05, dur, t));
    const sig = Math.sin(phase) * env * amp;
    outL[i] += sig * 0.707;
    outR[i] += sig * 0.707;
  }
}

/**
 * Gentle brushed shaker/rim texture for energetic showcase pockets.
 */
export function renderBrushedShaker(outL, outR, { startSec, amp = 0.032, pan = 0.56, seed = 404 }) {
  const dur = 0.085;
  const startIdx = Math.max(0, Math.round(startSec * SAMPLE_RATE));
  const endIdx = Math.min(outL.length, Math.round((startSec + dur) * SAMPLE_RATE));
  const nextNoise = createPinkNoise(seed);
  const bp = createBiquad('bandpass', 3800, 1.1);
  const gainL = Math.cos(pan * Math.PI * 0.5);
  const gainR = Math.sin(pan * Math.PI * 0.5);

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const ns = nextNoise();
    const env = cosineFade(0, 0.014, t) * Math.exp(-t * 34) * (1 - cosineFade(dur - 0.02, dur, t));
    const sig = bp(ns.pink) * env * amp;
    outL[i] += sig * gainL;
    outR[i] += sig * gainR;
  }
}

/**
 * Helper to place both dry + reverb send Felt Piano notes cleanly with humanization.
 */
export function createPianoPlayer(dryL, dryR, sendL, sendR, rng) {
  return (hz, startSec, durSec, amp, pan, warmth = 0.70, decayRate = 0.78) => {
    const t0 = Math.max(0.015, startSec + rng() * 0.008);
    const velJitter = 1 + rng() * 0.06;
    const finalAmp = amp * velJitter;
    renderFeltPianoNote(dryL, dryR, {
      hz,
      startSec: t0,
      durationSec: durSec,
      amp: finalAmp,
      pan,
      warmth,
      attackSec: 0.018,
      decayRate,
    });
    renderFeltPianoNote(sendL, sendR, {
      hz,
      startSec: t0,
      durationSec: durSec,
      amp: finalAmp * 0.85,
      pan,
      warmth: warmth * 0.78,
      attackSec: 0.024,
      decayRate: decayRate * 1.04,
    });
  };
}

/**
 * Shared studio finishing chain: low-end tightening, warm low-mid polish,
 * air roll-off, FDN studio room reverb, soft saturation, and silky cosine fades.
 */
export function applyStudioBus(dryL, dryR, reverbSendL, reverbSendR, {
  reverbFeedback = 0.80,
  reverbDamp = 0.54,
  wetMix = 0.36,
  fadeInSec = 1.2,
  fadeOutStartSec,
  durationSec,
}) {
  const numSamples = dryL.length;
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);

  const rev = createFdnReverb(reverbFeedback, reverbDamp);
  const hpL = createBiquad('highpass', 28, 0.707);
  const hpR = createBiquad('highpass', 28, 0.707);
  const warmL = createBiquad('lowshelf', 180, 0.707, 1.5);
  const warmR = createBiquad('lowshelf', 180, 0.707, 1.5);
  const lpL = createBiquad('lowpass', 8800, 0.707);
  const lpR = createBiquad('lowpass', 8800, 0.707);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / SAMPLE_RATE;
    const r = rev(reverbSendL[i], reverbSendR[i]);

    const mixL = lpL(warmL(hpL(dryL[i] + r.l * wetMix)));
    const mixR = lpR(warmR(hpR(dryR[i] + r.r * wetMix)));

    const satL = Math.tanh(mixL * 0.94);
    const satR = Math.tanh(mixR * 0.94);

    const fadeIn = cosineFade(0, fadeInSec, t);
    const fadeOut = 1 - cosineFade(fadeOutStartSec, durationSec, t);
    const env = fadeIn * fadeOut;

    outL[i] = satL * env;
    outR[i] = satR * env;
  }

  return { outL, outR };
}

// ============================================================================
// Soft-Envelope Organic SFX Synthesizers (Zero Harsh/Robotic Transients)
// ============================================================================

export function normalizePeakStereo(L, R, targetPeak = 0.5) {
  let maxVal = 0;
  for (let i = 0; i < L.length; i += 1) {
    const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    if (a > maxVal) maxVal = a;
  }
  if (maxVal > 1e-8) {
    const g = targetPeak / maxVal;
    for (let i = 0; i < L.length; i += 1) {
      L[i] *= g;
      R[i] *= g;
    }
  }
}

/**
 * 1.40s velvety low-passed warm air/pad swell with 520ms cosine fade-in
 * and 680ms natural tail decay for chapter crossfades/dissolves.
 */
export function synthSoftBreathSwell() {
  const dur = 1.40;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(2027);
  const lpL1 = createBiquad('lowpass', 1100, 0.707);
  const lpR1 = createBiquad('lowpass', 1150, 0.707);
  const lpL2 = createBiquad('lowpass', 1400, 0.707);
  const lpR2 = createBiquad('lowpass', 1450, 0.707);
  const rev = createFdnReverb(0.76, 0.58);

  const padFreqs = [146.83, 220.0, 293.66]; // D3, A3, D4 warm breath
  const phasesL = padFreqs.map(() => 0);
  const phasesR = padFreqs.map(() => 0.4);

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const fadeIn = cosineFade(0, 0.52, t);
    const fadeOut = 1 - cosineFade(dur - 0.68, dur, t);
    const env = fadeIn * fadeOut;

    let padL = 0;
    let padR = 0;
    for (let v = 0; v < padFreqs.length; v += 1) {
      phasesL[v] += (TWO_PI * padFreqs[v] * 0.998) / SAMPLE_RATE;
      phasesR[v] += (TWO_PI * padFreqs[v] * 1.002) / SAMPLE_RATE;
      padL += Math.sin(phasesL[v]) * 0.25;
      padR += Math.sin(phasesR[v]) * 0.25;
    }

    const airL = lpL2(lpL1(ns.pink)) * 0.55;
    const airR = lpR2(lpR1(ns.pink)) * 0.55;
    const dryL = (airL + padL * 0.45) * env;
    const dryR = (airR + padR * 0.45) * env;
    const r = rev(dryL * 0.5, dryR * 0.5);

    const tailClamp = 1 - cosineFade(dur - 0.14, dur, t);
    L[i] = (dryL * 0.72 + r.l * 0.42) * tailClamp;
    R[i] = (dryR * 0.72 + r.r * 0.42) * tailClamp;
  }

  normalizePeakStereo(L, R, 0.34);
  return { L, R };
}

/**
 * 1.60s warm Dmaj9/Bm9 shimmer pad bloom for major scene transitions.
 */
export function synthHarmonicBloom() {
  const dur = 1.60;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rev = createFdnReverb(0.80, 0.56);
  const lpL = createBiquad('lowpass', 2400, 0.707);
  const lpR = createBiquad('lowpass', 2400, 0.707);

  const voices = [
    { hz: 220.0, pan: 0.42, amp: 0.32, p: 0 },   // A3
    { hz: 293.66, pan: 0.55, amp: 0.34, p: 0.3 }, // D4
    { hz: 369.99, pan: 0.38, amp: 0.28, p: 0.7 }, // F#4
    { hz: 493.88, pan: 0.62, amp: 0.24, p: 1.1 }, // B4
    { hz: 554.37, pan: 0.48, amp: 0.20, p: 1.6 }, // C#5
  ];

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = cosineFade(0, 0.38, t) * (1 - cosineFade(0.55, dur, t));
    let dL = 0;
    let dR = 0;
    for (const v of voices) {
      v.p += (TWO_PI * v.hz) / SAMPLE_RATE;
      const s = (Math.sin(v.p) * 0.85 + Math.sin(v.p * 2) * 0.15) * v.amp * env;
      dL += s * (1 - v.pan);
      dR += s * v.pan;
    }
    const r = rev(dL * 0.65, dR * 0.65);
    const tailClamp = 1 - cosineFade(dur - 0.18, dur, t);
    L[i] = lpL(dL * 0.68 + r.l * 0.48) * tailClamp;
    R[i] = lpR(dR * 0.68 + r.r * 0.48) * tailClamp;
  }

  normalizePeakStereo(L, R, 0.38);
  return { L, R };
}

/**
 * 0.42s damped low-mid acoustic mahogany/felt detent (soft 12ms attack,
 * warm 180Hz body, zero harsh metallic click).
 */
export function synthWarmDetent() {
  const dur = 0.42;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(3030);
  const lpL = createBiquad('lowpass', 1450, 0.707);
  const lpR = createBiquad('lowpass', 1450, 0.707);
  const rev = createFdnReverb(0.45, 0.64);

  let bodyPhase = 0;
  let woodPhase = 0;

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const atk = cosineFade(0, 0.012, t);
    const bodyHz = 180 - 45 * (1 - Math.exp(-t * 24));
    bodyPhase += (TWO_PI * bodyHz) / SAMPLE_RATE;
    woodPhase += (TWO_PI * 340) / SAMPLE_RATE;

    const body = Math.sin(bodyPhase) * Math.exp(-t * 16.5) * 0.72;
    const wood = Math.sin(woodPhase) * Math.exp(-t * 28.0) * 0.24;
    const felt = ns.pink * Math.exp(-t * 42.0) * 0.16;

    const dry = (body + wood + felt) * atk;
    const r = rev(dry * 0.35, dry * 0.35);
    const tailClamp = 1 - cosineFade(dur - 0.06, dur, t);
    L[i] = lpL(dry * 0.85 + r.l * 0.25) * tailClamp;
    R[i] = lpR(dry * 0.85 + r.r * 0.25) * tailClamp;
  }

  normalizePeakStereo(L, R, 0.42);
  return { L, R };
}

/**
 * 0.14s subtle velocity-varied warm low-passed damped keystroke murmur.
 */
export function synthKeySoft(variantIndex) {
  const dur = 0.14;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(5050 + variantIndex * 73);
  const lpOut = createBiquad('lowpass', 1550, 0.707);

  const pitchScale = [0.92, 0.98, 1.04, 1.09][variantIndex % 4];
  let bodyPhase = 0;

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const atk = cosineFade(0, 0.006, t);
    const bodyHz = 145 * pitchScale;
    bodyPhase += (TWO_PI * bodyHz) / SAMPLE_RATE;

    const thump = Math.sin(bodyPhase) * Math.exp(-t * 58) * 0.56;
    const murmur = ns.pink * Math.exp(-t * 95) * 0.34;
    const sig = lpOut((thump + murmur) * atk) * (1 - cosineFade(dur - 0.025, dur, t));

    const pan = [0.46, 0.49, 0.52, 0.54][variantIndex % 4];
    L[i] = sig * (1 - pan) * 2;
    R[i] = sig * pan * 2;
  }

  normalizePeakStereo(L, R, 0.22);
  return { L, R };
}

/**
 * 0.16s soft rounded tactile UI touch (< 1.8 kHz warm low-pass).
 */
export function synthClickSoft(variantIndex) {
  const dur = 0.16;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const nextNoise = createPinkNoise(6060 + variantIndex * 53);
  const lpOut = createBiquad('lowpass', 1700, 0.707);

  const pitchScale = [0.95, 1.04][variantIndex % 2];
  let bodyPhase = 0;
  let overPhase = 0;

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    const ns = nextNoise();
    const atk = cosineFade(0, 0.007, t);
    bodyPhase += (TWO_PI * 210 * pitchScale) / SAMPLE_RATE;
    overPhase += (TWO_PI * 460 * pitchScale) / SAMPLE_RATE;

    const body = Math.sin(bodyPhase) * Math.exp(-t * 48) * 0.65;
    const over = Math.sin(overPhase) * Math.exp(-t * 72) * 0.22;
    const brush = ns.pink * Math.exp(-t * 90) * 0.18;
    const sig = lpOut((body + over + brush) * atk) * (1 - cosineFade(dur - 0.03, dur, t));

    const pan = variantIndex % 2 === 0 ? 0.48 : 0.52;
    L[i] = sig * (1 - pan) * 2;
    R[i] = sig * pan * 2;
  }

  normalizePeakStereo(L, R, 0.26);
  return { L, R };
}

/**
 * 1.20s warm muted celesta/marimba harmonic fifth (D5 -> A5) fading out smoothly.
 */
export function synthMobileSyncChime() {
  const dur = 1.20;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rev = createFdnReverb(0.72, 0.58);
  const lpL = createBiquad('lowpass', 2600, 0.707);
  const lpR = createBiquad('lowpass', 2600, 0.707);

  const notes = [
    { hz: 587.33, delay: 0.0, pan: 0.44, amp: 0.42, p: 0 }, // D5
    { hz: 880.0, delay: 0.16, pan: 0.56, amp: 0.36, p: 0 }, // A5
  ];

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    let dL = 0;
    let dR = 0;
    for (const note of notes) {
      const nt = t - note.delay;
      if (nt < 0) continue;
      note.p += (TWO_PI * note.hz) / SAMPLE_RATE;
      const env = cosineFade(0, 0.014, nt) * Math.exp(-nt * 2.8);
      const s = (Math.sin(note.p) * 0.85 + Math.sin(note.p * 2) * 0.15 * Math.exp(-nt * 6)) * env * note.amp;
      dL += s * (1 - note.pan);
      dR += s * note.pan;
    }
    const r = rev(dL * 0.65, dR * 0.65);
    const tailClamp = 1 - cosineFade(dur - 0.25, dur, t);
    L[i] = lpL(dL * 0.70 + r.l * 0.45) * tailClamp;
    R[i] = lpR(dR * 0.70 + r.r * 0.45) * tailClamp;
  }

  normalizePeakStereo(L, R, 0.36);
  return { L, R };
}

/**
 * 3.20s lush Dadd9 felt-piano + low-passed cello-pad bloom decaying smoothly to silence.
 */
export function synthClosingResolveWarm() {
  const dur = 3.20;
  const n = Math.floor(SAMPLE_RATE * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rev = createFdnReverb(0.82, 0.54);
  const lpL = createBiquad('lowpass', 2400, 0.707);
  const lpR = createBiquad('lowpass', 2400, 0.707);

  const notes = [
    { hz: 146.83, delay: 0.0, amp: 0.28, decay: 1.6, pan: 0.45, p: 0 }, // D3 cello pad
    { hz: 220.0, delay: 0.04, amp: 0.30, decay: 1.5, pan: 0.55, p: 0 }, // A3
    { hz: 293.66, delay: 0.08, amp: 0.32, decay: 1.4, pan: 0.42, p: 0 }, // D4
    { hz: 329.63, delay: 0.14, amp: 0.26, decay: 1.35, pan: 0.58, p: 0 }, // E4
    { hz: 369.99, delay: 0.20, amp: 0.24, decay: 1.3, pan: 0.46, p: 0 }, // F#4
    { hz: 587.33, delay: 0.28, amp: 0.18, decay: 1.15, pan: 0.52, p: 0 }, // D5
  ];

  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    let dL = 0;
    let dR = 0;
    for (const note of notes) {
      const nt = t - note.delay;
      if (nt < 0) continue;
      note.p += (TWO_PI * note.hz) / SAMPLE_RATE;
      const env = cosineFade(0, 0.024, nt) * Math.exp(-nt / note.decay);
      const s =
        (Math.sin(note.p) * 0.82 +
          Math.sin(note.p * 2.0) * 0.14 * Math.exp(-nt * 2.5) +
          Math.sin(note.p * 3.0) * 0.04 * Math.exp(-nt * 5.0)) *
        env *
        note.amp;
      dL += s * (1 - note.pan);
      dR += s * note.pan;
    }

    const r = rev(dL * 0.78, dR * 0.78);
    const tailClamp = 1 - cosineFade(dur - 0.65, dur, t);
    L[i] = lpL(dL * 0.68 + r.l * 0.52) * tailClamp;
    R[i] = lpR(dR * 0.68 + r.r * 0.52) * tailClamp;
  }

  normalizePeakStereo(L, R, 0.40);
  return { L, R };
}

// ============================================================================
// WAV Encoding, 2-Pass Linear Loudnorm & Post-Master Verification
// ============================================================================

export function encodeWavStereo16(left, right, sampleRate, seed = 9001) {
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
    if (Math.abs(left[i]) < 1e-7 && Math.abs(right[i]) < 1e-7) {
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

export function encodeWavStereo24(left, right, sampleRate) {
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

export function decodeWavStereo16(buf) {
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

export function measurePeakFrame(left, right) {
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

export async function masterWithFfmpegLoudnorm(inputPath, outputPath, {
  targetI = -14.0,
  targetTp = -1.6,
  targetLra = 9.0,
  trimSec = null,
} = {}) {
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

  const tmpOutPath = `${outputPath}.tmp.wav`;
  await execFileAsync(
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
      tmpOutPath,
    ],
    { maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );

  await fs.rename(tmpOutPath, outputPath);
  return m;
}

export async function verifyMasteredWav(wavPath, expectedDurationSec, { tailWindowSec = 0.2, maxTailDb = -70.0 } = {}) {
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
      'loudnorm=I=-14.0:TP=-1.6:LRA=9.0:print_format=json',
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

  const tailSamples = Math.floor(tailWindowSec * SAMPLE_RATE);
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
  if (tailDbNum > maxTailDb) {
    throw new Error(`Tail RMS too loud for ${path.basename(wavPath)}: ${tailDbNum.toFixed(2)} dBFS (expected <= ${maxTailDb} dBFS)`);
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
