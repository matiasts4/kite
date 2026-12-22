import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AUDIO_DIR,
  SAMPLE_RATE,
  TWO_PI,
  clamp,
  cosineFade,
  createBiquad,
  createFdnReverb,
  createPinkNoise,
  encodeWavStereo24,
  masterWithFfmpegLoudnorm,
  verifyMasteredWav,
} from './audio-engine.mjs';

const FPS = 60;
const TOTAL_FRAMES = 1080; // Exact 9 bars @ 120.00 BPM (1 bar = 120f = 2.00s, 1 beat = 30f, 1/8 = 15f)
const DURATION_SEC = TOTAL_FRAMES / FPS; // 18.000s -> Exact 864,000 samples @ 48 kHz!
const NUM_SAMPLES = Math.round(DURATION_SEC * SAMPLE_RATE);

const OUT_WAV = path.join(AUDIO_DIR, 'teaser-01-master.wav');
const TMP_RAW_WAV = path.join(AUDIO_DIR, 'teaser-01-raw.tmp.wav');

const fToSec = (f) => f / FPS;

function addPanned(left, right, idx, mono, pan = 0) {
  if (idx < 0 || idx >= NUM_SAMPLES) return;
  const gL = Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = Math.sin(((pan + 1) * Math.PI) / 4);
  left[idx] += mono * gL;
  right[idx] += mono * gR;
}

/** Band-limited warm analog saw oscillator (first 7 harmonics with gentle rolloff — zero aliasing). */
function warmSaw(phase) {
  return (
    Math.sin(phase) * 0.56 +
    Math.sin(phase * 2) * 0.28 +
    Math.sin(phase * 3) * 0.16 +
    Math.sin(phase * 4) * 0.095 +
    Math.sin(phase * 5) * 0.055 +
    Math.sin(phase * 6) * 0.032 +
    Math.sin(phase * 7) * 0.018
  );
}

/** Punchy modern 120 BPM future-minimal electronic kick (`155 Hz -> 52 Hz` pitch drop, clean sub weight). */
function addElectroKick(left, right, timeSec, amp = 0.52) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.22 * SAMPLE_RATE);
  const noise = createPinkNoise(Math.floor(timeSec * 9973) + 17);
  const lpfClick = createBiquad('lowpass', 2400, 0.85);
  let phase = 0;

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const t = i / SAMPLE_RATE;
    const atk = t < 0.0016 ? t / 0.0016 : 1;
    const freq = 52 + 108 * Math.exp(-t / 0.024);
    phase += (TWO_PI * freq) / SAMPLE_RATE;
    const body = Math.sin(phase) * Math.exp(-t / 0.088);
    const click = lpfClick(noise().white) * Math.exp(-t / 0.003) * 0.22;
    const s = Math.tanh((body + click) * atk * 1.16) * amp;
    left[idx] += s;
    right[idx] += s;
  }
}

/** Crisp 3-tap layered studio electronic clap + tight snare body for backbeats 2 & 4. */
function addStudioClap(left, right, sendL, sendR, timeSec, amp = 0.34, pan = 0) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.19 * SAMPLE_RATE);
  const noise = createPinkNoise(Math.floor(timeSec * 14009) + 53);
  const bpClap = createBiquad('bandpass', 1850, 1.35);
  const hpAir = createBiquad('highpass', 3800, 0.8);

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const t = i / SAMPLE_RATE;
    const w = noise().white;

    const tap1 = t >= 0 && t < 0.012 ? Math.exp(-t / 0.0045) : 0;
    const tap2 = t >= 0.008 && t < 0.022 ? Math.exp(-(t - 0.008) / 0.005) : 0;
    const tap3 = t >= 0.015 ? Math.exp(-(t - 0.015) / 0.042) : 0;
    const envNoise = tap1 * 0.65 + tap2 * 0.72 + tap3 * 0.95;

    const snareBody = Math.sin(TWO_PI * 208 * (1 + 0.14 * Math.exp(-t / 0.01)) * t) * Math.exp(-t / 0.022) * 0.35;
    const s = (bpClap(w) * envNoise * 0.9 + hpAir(w) * tap3 * 0.28 + snareBody) * amp;

    addPanned(left, right, idx, s, pan);
    addPanned(sendL, sendR, idx, s * 0.22, pan);
  }
}

/** Silky stereo electronic micro-hat pulse for crisp 120 BPM groove propulsion. */
function addSilkHat(left, right, sendL, sendR, timeSec, { amp = 0.095, pan = 0.18, decaySec = 0.022 } = {}) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.11 * SAMPLE_RATE);
  const noise = createPinkNoise(Math.floor(timeSec * 17911) + 13);
  const hp = createBiquad('highpass', 7600, 0.85);
  const bp = createBiquad('bandpass', 10800, 1.4);

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const t = i / SAMPLE_RATE;
    const atk = t < 0.0012 ? t / 0.0012 : 1;
    const env = atk * Math.exp(-t / decaySec);
    const w = noise().white;
    const s = (hp(w) * 0.62 + bp(w) * 0.45) * env * amp;
    addPanned(left, right, idx, s, pan);
    addPanned(sendL, sendR, idx, s * 0.08, pan);
  }
}

/** Signature Kite Code Air-Glide Crossover Whoosh — silky band-swept stereo wind pass. */
function addKiteAirGlide(left, right, sendL, sendR, timeSec, {
  durationSec = 0.26,
  amp = 0.15,
  panStart = -0.55,
  panEnd = 0.55,
  freqPeak = 2400,
} = {}) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(durationSec * SAMPLE_RATE);
  const noise = createPinkNoise(Math.floor(timeSec * 12347) + 91);
  let lp = 0;
  let hp = 0;

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const p = i / Math.max(1, len - 1);
    const bell = Math.sin(Math.PI * p);
    const env = bell * bell;
    const cutoff = 380 + env * freqPeak;
    const alphaLp = clamp((TWO_PI * cutoff) / (TWO_PI * cutoff + SAMPLE_RATE), 0.003, 0.45);
    const alphaHp = clamp((TWO_PI * 240) / (TWO_PI * 240 + SAMPLE_RATE), 0.002, 0.2);

    const pink = noise().pink;
    lp += alphaLp * (pink - lp);
    hp += alphaHp * (lp - hp);
    const band = lp - hp;

    const pan = panStart + (panEnd - panStart) * p;
    const s = band * env * amp;
    addPanned(left, right, idx, s, pan);
    addPanned(sendL, sendR, idx, s * 0.34, pan);
  }
}

/** Warm analog-style envelope-swept polyphonic chord stab / pad (Juno / Rhodes warmth, wide stereo). */
function addWarmAnalogChord(left, right, sendL, sendR, timeSec, freqs, {
  durationSec = 0.48,
  amp = 0.22,
  cutoffStart = 2100,
  cutoffEnd = 340,
  decaySec = 0.25,
  reverbSend = 0.34,
} = {}) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(durationSec * SAMPLE_RATE);
  const voiceCount = freqs.length;
  const phasesL = new Float64Array(voiceCount);
  const phasesR = new Float64Array(voiceCount);

  let lpL = 0;
  let lpR = 0;
  let lpL2 = 0;
  let lpR2 = 0;

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const t = i / SAMPLE_RATE;
    const atk = t < 0.009 ? t / 0.009 : 1;
    const rel = t > durationSec - 0.065 ? cosineFade(durationSec, durationSec - 0.065, t) : 1;
    const ampEnv = atk * rel * (0.30 + 0.70 * Math.exp(-t / decaySec));

    const cutoff = cutoffEnd + (cutoffStart - cutoffEnd) * Math.exp(-t / 0.16);
    const alpha = clamp((TWO_PI * cutoff) / (TWO_PI * cutoff + SAMPLE_RATE), 0.002, 0.65);

    let sumL = 0;
    let sumR = 0;
    for (let v = 0; v < voiceCount; v += 1) {
      const f = freqs[v];
      phasesL[v] += (TWO_PI * f * 0.9978) / SAMPLE_RATE;
      phasesR[v] += (TWO_PI * f * 1.0022) / SAMPLE_RATE;
      sumL += warmSaw(phasesL[v]) * 0.65 + Math.sin(phasesL[v]) * 0.35;
      sumR += warmSaw(phasesR[v]) * 0.65 + Math.sin(phasesR[v]) * 0.35;
    }

    const norm = 1 / Math.sqrt(voiceCount);
    lpL += alpha * (sumL * norm - lpL);
    lpL2 += alpha * (lpL - lpL2);
    lpR += alpha * (sumR * norm - lpR);
    lpR2 += alpha * (lpR - lpR2);

    const outL = lpL2 * ampEnv * amp;
    const outR = lpR2 * ampEnv * amp;

    left[idx] += outL;
    right[idx] += outR;
    sendL[idx] += outL * reverbSend;
    sendR[idx] += outR * reverbSend;
  }
}

/** Smooth rolling analog Moog-style bass note with gentle sidechain-style attack. */
function addMoogBass(left, right, timeSec, freqHz, { durationSec = 0.45, amp = 0.27, duckKick = false } = {}) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(durationSec * SAMPLE_RATE);
  const lpf = createBiquad('lowpass', 240, 0.85);
  let phase = 0;

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const t = i / SAMPLE_RATE;
    const atkTime = duckKick ? 0.032 : 0.010;
    const atk = t < atkTime ? t / atkTime : 1;
    const rel = t > durationSec - 0.045 ? cosineFade(durationSec, durationSec - 0.045, t) : 1;
    const env = atk * rel * (0.45 + 0.55 * Math.exp(-t / 0.34));

    phase += (TWO_PI * freqHz) / SAMPLE_RATE;
    const raw = Math.sin(phase) * 0.72 + Math.sin(phase * 2) * 0.24 + Math.sin(phase * 3) * 0.10;
    const s = Math.tanh(lpf(raw) * 1.15) * env * amp;
    left[idx] += s;
    right[idx] += s;
  }
}

/** Warm muted analog filtered synth pluck (strictly warm low-mid fundamental — zero toy-like chimes). */
function addWarmSynthPluck(left, right, sendL, sendR, timeSec, freqHz, {
  amp = 0.145,
  pan = 0,
  decaySec = 0.10,
  cutoffHz = 1100,
} = {}) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.32 * SAMPLE_RATE);
  let lp = 0;

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const t = i / SAMPLE_RATE;
    const atk = t < 0.003 ? t / 0.003 : 1;
    const env = Math.exp(-t / decaySec);
    const dynCut = 260 + cutoffHz * Math.exp(-t / 0.07);
    const alpha = clamp((TWO_PI * dynCut) / (TWO_PI * dynCut + SAMPLE_RATE), 0.003, 0.45);

    const raw = Math.sin(TWO_PI * freqHz * t) * 0.65 + warmSaw(TWO_PI * freqHz * t) * 0.35;
    lp += alpha * (raw - lp);

    const s = atk * amp * env * lp;
    addPanned(left, right, idx, s, pan);
    addPanned(sendL, sendR, idx, s * 0.24, pan);
  }
}

/** Subtle resonant filter lift leading into the `945..960f` musical breath. */
function addHarmonicLiftSweep(left, right, sendL, sendR, startSec, endSec, amp = 0.14) {
  const start = Math.floor(startSec * SAMPLE_RATE);
  const end = Math.floor(endSec * SAMPLE_RATE);
  const total = Math.max(1, end - start);
  const noise = createPinkNoise(1080120);
  let lp = 0;

  for (let i = 0; i < total; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const p = i / total;
    const cutoff = 480 + p * p * 4200;
    const alpha = clamp((TWO_PI * cutoff) / (TWO_PI * cutoff + SAMPLE_RATE), 0.005, 0.5);
    lp += alpha * (noise().pink - lp);
    const env = p * p * (1 - Math.max(0, (p - 0.94) / 0.06));
    const s = lp * env * amp;
    left[idx] += s;
    right[idx] += s;
    sendL[idx] += s * 0.35;
    sendR[idx] += s * 0.35;
  }
}

/** Soft studio tactile keycap click / UI confirmation snap (tactile, zero melodic bleeps). */
function addSoftKeyTap(left, right, sendL, sendR, timeSec, variant = 0, pan = 0, ampScale = 1.0) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.036 * SAMPLE_RATE);
  const noise = createPinkNoise(Math.floor(timeSec * 8191) + variant * 37 + 19);
  const bp = createBiquad('bandpass', 2400 + variant * 260, 2.1);

  for (let i = 0; i < len; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.0055);
    const body = Math.sin(TWO_PI * (260 + variant * 18) * t) * Math.exp(-t / 0.008) * 0.22;
    const s = (bp(noise().white) * env * 0.88 + body) * 0.115 * ampScale;
    addPanned(left, right, start + i, s, pan);
    addPanned(sendL, sendR, start + i, s * 0.12, pan);
  }
}

function addUiDetentClick(left, right, sendL, sendR, timeSec, pan = 0.14) {
  addSoftKeyTap(left, right, sendL, sendR, timeSec, 1, pan, 1.35);
  addSoftKeyTap(left, right, sendL, sendR, timeSec + 0.022, 2, pan, 1.15);
}

/** Wide, uplifting Kite Code signature studio resolve chord (`Dm9`) with clean sub settle. */
function addKiteResolveFinale(left, right, sendL, sendR, timeSec) {
  const start = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(1.75 * SAMPLE_RATE);
  const voices = [146.83, 220.0, 261.63, 329.63, 349.23, 440.0]; // D3, A3, C4, E4, F4, A4 (Dm9)
  const phasesL = new Float64Array(voices.length);
  const phasesR = new Float64Array(voices.length);
  let phaseSub = 0;
  let lpL = 0;
  let lpR = 0;

  for (let i = 0; i < len; i += 1) {
    const idx = start + i;
    if (idx >= NUM_SAMPLES) break;
    const t = i / SAMPLE_RATE;

    const atk = t < 0.008 ? t / 0.008 : 1;
    const tailFade = t > 1.32 ? cosineFade(1.72, 1.32, t) : 1;

    const subHz = 73.42 + 48 * Math.exp(-t / 0.042);
    phaseSub += (TWO_PI * subHz) / SAMPLE_RATE;
    const sub = Math.sin(phaseSub) * Math.exp(-t / 0.72) * 0.56;

    const cutoff = 620 + 1900 * (1 - Math.exp(-t / 0.14)) * Math.exp(-t / 1.15);
    const alpha = clamp((TWO_PI * cutoff) / (TWO_PI * cutoff + SAMPLE_RATE), 0.004, 0.5);

    let sumL = 0;
    let sumR = 0;
    for (let v = 0; v < voices.length; v += 1) {
      const f = voices[v];
      phasesL[v] += (TWO_PI * f * 0.9972) / SAMPLE_RATE;
      phasesR[v] += (TWO_PI * f * 1.0028) / SAMPLE_RATE;
      sumL += warmSaw(phasesL[v]) * 0.62 + Math.sin(phasesL[v]) * 0.38;
      sumR += warmSaw(phasesR[v]) * 0.62 + Math.sin(phasesR[v]) * 0.38;
    }

    const norm = 1 / Math.sqrt(voices.length);
    lpL += alpha * (sumL * norm - lpL);
    lpR += alpha * (sumR * norm - lpR);

    const padEnv = Math.exp(-t / 1.15);
    const outL = Math.tanh((sub + lpL * padEnv * 0.44) * atk * tailFade * 1.1) * 0.72;
    const outR = Math.tanh((sub + lpR * padEnv * 0.44) * atk * tailFade * 1.1) * 0.72;

    left[idx] += outL;
    right[idx] += outR;
    sendL[idx] += lpL * padEnv * tailFade * 0.38;
    sendR[idx] += lpR * padEnv * tailFade * 0.38;
  }

  addWarmSynthPluck(left, right, sendL, sendR, timeSec, 293.66, { amp: 0.15, pan: -0.18, decaySec: 0.38, cutoffHz: 900 });
  addWarmSynthPluck(left, right, sendL, sendR, timeSec, 440.0, { amp: 0.12, pan: 0.18, decaySec: 0.44, cutoffHz: 1100 });
}

async function main() {
  await fs.mkdir(AUDIO_DIR, { recursive: true });

  const left = new Float32Array(NUM_SAMPLES);
  const right = new Float32Array(NUM_SAMPLES);
  const sendL = new Float32Array(NUM_SAMPLES);
  const sendR = new Float32Array(NUM_SAMPLES);

  // Harmonic Voicings in D Minor 9
  const CHORD_DM9 = [146.83, 220.0, 261.63, 329.63, 349.23];    // D3 A3 C4 E4 F4
  const CHORD_BBMAJ9 = [116.54, 174.61, 220.0, 261.63, 293.66]; // Bb2 F3 A3 C4 D4
  const CHORD_GM9 = [196.0, 233.08, 293.66, 349.23, 440.0];     // G3 Bb3 D4 F4 A4
  const CHORD_AM7 = [110.0, 164.81, 196.0, 261.63, 329.63];     // A2 E3 G3 C4 E4
  const CHORD_C9 = [130.81, 196.0, 233.08, 293.66, 329.63];     // C3 G3 Bb3 D4 E4

  // ==========================================================================
  // BAR 1 (`0..120f`, 0.00–2.00s) — GEAR 1 ELECTRIC KINETIC OPENER
  // ==========================================================================
  const openerMotif = [146.83, 174.61, 220.0, 196.0, 146.83, 220.0, 261.63, 220.0];
  for (let step = 0; step < 8; step += 1) {
    const f = step * 15;
    const progress = step / 7;
    addWarmSynthPluck(left, right, sendL, sendR, fToSec(f), openerMotif[step], {
      amp: 0.16 + progress * 0.06,
      pan: step % 2 === 0 ? -0.2 : 0.2,
      decaySec: 0.09,
      cutoffHz: 700 + progress * 1150,
    });
    if (step % 2 === 1) {
      addSilkHat(left, right, sendL, sendR, fToSec(f), { amp: 0.09, pan: step % 4 === 1 ? 0.24 : -0.24, decaySec: 0.020 });
    }
  }

  addElectroKick(left, right, fToSec(0), 0.46);
  addWarmAnalogChord(left, right, sendL, sendR, fToSec(0), CHORD_DM9, { durationSec: 0.48, amp: 0.18, cutoffStart: 1050, cutoffEnd: 280 });
  addMoogBass(left, right, fToSec(0), 73.42, { durationSec: 0.48, amp: 0.22, duckKick: true });

  addStudioClap(left, right, sendL, sendR, fToSec(30), 0.29, 0.05);
  addElectroKick(left, right, fToSec(45), 0.36);
  addElectroKick(left, right, fToSec(60), 0.48);
  addWarmAnalogChord(left, right, sendL, sendR, fToSec(60), CHORD_BBMAJ9, { durationSec: 0.48, amp: 0.21, cutoffStart: 1650, cutoffEnd: 340 });
  addMoogBass(left, right, fToSec(60), 58.27, { durationSec: 0.48, amp: 0.25, duckKick: true });

  addStudioClap(left, right, sendL, sendR, fToSec(90), 0.34, -0.05);
  addWarmAnalogChord(left, right, sendL, sendR, fToSec(90), CHORD_C9, { durationSec: 0.45, amp: 0.21, cutoffStart: 2050, cutoffEnd: 380 });
  addElectroKick(left, right, fToSec(105), 0.38);

  // ==========================================================================
  // BARS 2–8 (`120..945f`, 2.00–15.75s) — DECELERATING FEATURE GROOVE
  //   - Bar 2 (`120..240f`): Full kinetic 16th groove (Specialists + Any model)
  //   - Bars 3–5 (`240..600f`): Refined studio feature groove (Routing, Diff/Ship, Voice, Swarm, Browser)
  //   - Bars 6–7 (`600..840f`): Spacious warm chord pocket over 2.50s Kite Mobile Spotlight (`660..810f`),
  //     then groove kicks back in cleanly at `810f` for Flagship Exploded Bento!
  //   - Bar 8 (`840..945f`): Momentum rebuild across Bento & 35-Hero Wave -> exhale @ `945f`!
  // ==========================================================================
  const barPlan = [
    // Bar 2 (`120..240f`): Gear 1.5 — Anime Specialists + `Any model.`
    {
      startF: 120,
      mode: 'kinetic',
      chords: [
        { offset: 0, notes: CHORD_DM9, root: 73.42, cut: 2250 },
        { offset: 22.5, notes: CHORD_DM9, root: 73.42, cut: 1650, short: true },
        { offset: 60, notes: CHORD_BBMAJ9, root: 58.27, cut: 2350 },
        { offset: 90, notes: CHORD_C9, root: 65.41, cut: 2450 },
      ],
      arpNotes: [293.66, 261.63, 220.0, 261.63],
    },
    // Bar 3 (`240..360f`): Gear 2 — Kite Routing Hub (`240..300f`) + `Spot & ship.` start (`300..`)
    {
      startF: 240,
      mode: 'feature',
      chords: [
        { offset: 0, notes: CHORD_GM9, root: 49.0, cut: 2150 },
        { offset: 60, notes: CHORD_AM7, root: 55.0, cut: 2300 },
        { offset: 90, notes: CHORD_C9, root: 65.41, cut: 2350 },
      ],
      arpNotes: [220.0, 293.66, 329.63, 293.66],
    },
    // Bar 4 (`360..480f`): `Spot & ship.` commit (`362f`) + `Just say it.` Argos Voice (`390..480f`)
    {
      startF: 360,
      mode: 'feature',
      chords: [
        { offset: 0, notes: CHORD_DM9, root: 73.42, cut: 2200 },
        { offset: 30, notes: CHORD_BBMAJ9, root: 58.27, cut: 2350 },
        { offset: 90, notes: CHORD_AM7, root: 55.0, cut: 2400 },
      ],
      arpNotes: [293.66, 329.63, 261.63, 220.0],
    },
    // Bar 5 (`480..600f`): `Your swarm.` (`480..570f`) + `Built-in browser.` (`570..`)
    {
      startF: 480,
      mode: 'feature',
      chords: [
        { offset: 0, notes: CHORD_GM9, root: 49.0, cut: 2250 },
        { offset: 60, notes: CHORD_BBMAJ9, root: 58.27, cut: 2350 },
        { offset: 90, notes: CHORD_C9, root: 65.41, cut: 2500 },
      ],
      arpNotes: [261.63, 293.66, 349.23, 329.63],
    },
    // Bar 6 (`600..720f`): Browser drag (`600..660f`) -> SPACIOUS KITE MOBILE SPOTLIGHT (`660..810f`)
    {
      startF: 600,
      mode: 'mobile_enter',
      chords: [
        { offset: 0, notes: CHORD_AM7, root: 55.0, cut: 2200 },
        { offset: 60, notes: CHORD_DM9, root: 73.42, cut: 1950, longPad: true },
      ],
      arpNotes: [293.66, 261.63, 220.0, 293.66],
    },
    // Bar 7 (`720..840f`): Mobile `Thread Detail` (`720..810f`, approve @ `762f`) -> Bento kicks back in @ `810f`!
    {
      startF: 720,
      mode: 'mobile_out',
      chords: [
        { offset: 0, notes: CHORD_BBMAJ9, root: 58.27, cut: 1900, longPad: true },
        { offset: 60, notes: CHORD_GM9, root: 49.0, cut: 2100 },
        { offset: 90, notes: CHORD_C9, root: 65.41, cut: 2650 },
      ],
      arpNotes: [261.63, 293.66, 329.63, 349.23],
    },
    // Bar 8 (`840..945f`): Bento (`..900f`) + 35-Hero Living Anime Wave (`900..945f`, stops cleanly @ `945f`)
    {
      startF: 840,
      mode: 'pre_breath',
      chords: [
        { offset: 0, notes: CHORD_BBMAJ9, root: 58.27, cut: 2650 },
        { offset: 22.5, notes: CHORD_BBMAJ9, root: 58.27, cut: 2050, short: true },
        { offset: 60, notes: CHORD_C9, root: 65.41, cut: 2850 },
        { offset: 90, notes: CHORD_DM9, root: 73.42, cut: 3150, short: true },
      ],
      arpNotes: [261.63, 293.66, 329.63, 440.0],
    },
  ];

  for (let b = 0; b < barPlan.length; b += 1) {
    const bar = barPlan[b];
    const f0 = bar.startF;
    const isPreBreath = bar.mode === 'pre_breath';
    const isMobilePocket = bar.mode === 'mobile_enter' || bar.mode === 'mobile_out';

    // Kick pattern adapts smoothly by gear!
    addElectroKick(left, right, fToSec(f0 + 0), isMobilePocket ? 0.44 : 0.52);
    if (bar.mode === 'kinetic' || isPreBreath) {
      addElectroKick(left, right, fToSec(f0 + 22.5), 0.34);
      addElectroKick(left, right, fToSec(f0 + 45), 0.42);
    } else if (bar.mode === 'feature') {
      addElectroKick(left, right, fToSec(f0 + 45), 0.38);
    }
    addElectroKick(left, right, fToSec(f0 + 60), isMobilePocket ? 0.44 : 0.52);
    if (bar.mode === 'mobile_out') {
      // Momentum kick right as Bento flies in at `810f` (`720 + 90`)
      addElectroKick(left, right, fToSec(f0 + 90), 0.48);
      addElectroKick(left, right, fToSec(f0 + 105), 0.36);
    } else if (!isPreBreath && !isMobilePocket) {
      addElectroKick(left, right, fToSec(f0 + 105), 0.36);
    }

    // Studio claps on Beats 2 (`+30f`) & 4 (`+90f`) — softer during Mobile pocket for intimacy
    const clapAmp = isMobilePocket ? 0.25 : 0.35;
    addStudioClap(left, right, sendL, sendR, fToSec(f0 + 30), clapAmp, -0.05);
    addStudioClap(left, right, sendL, sendR, fToSec(f0 + 90), bar.mode === 'mobile_out' ? 0.36 : clapAmp + 0.02, 0.05);

    // Stereo silk hats: full 16ths in kinetic/pre_breath, relaxed 8ths in feature & mobile pockets!
    const maxSteps = isPreBreath ? 14 : 16;
    for (let s = 0; s < maxSteps; s += 1) {
      const sf = f0 + s * 7.5;
      if (s % 4 === 0) continue;
      const isOffbeatEighth = s % 4 === 2;
      const inMobileWindow = sf >= 660 && sf < 810;
      if ((inMobileWindow || bar.mode === 'feature') && !isOffbeatEighth) continue;
      addSilkHat(left, right, sendL, sendR, fToSec(sf), {
        amp: inMobileWindow ? 0.072 : isOffbeatEighth ? 0.104 : 0.062,
        pan: s % 2 === 0 ? 0.24 : -0.24,
        decaySec: isOffbeatEighth ? 0.036 : 0.015,
      });
    }

    for (const ch of bar.chords) {
      const dur = ch.longPad ? 0.96 : ch.short ? 0.24 : 0.56;
      addWarmAnalogChord(left, right, sendL, sendR, fToSec(f0 + ch.offset), ch.notes, {
        durationSec: dur,
        amp: ch.longPad ? 0.24 : ch.short ? 0.16 : 0.22,
        cutoffStart: ch.cut,
        cutoffEnd: 340,
        decaySec: ch.longPad ? 0.58 : ch.short ? 0.13 : 0.28,
        reverbSend: ch.longPad ? 0.44 : 0.34,
      });
      if (!ch.short) {
        addMoogBass(left, right, fToSec(f0 + ch.offset), ch.root, {
          durationSec: ch.longPad ? 0.94 : ch.offset === 90 ? 0.44 : 0.56,
          amp: ch.longPad ? 0.25 : 0.27,
          duckKick: true,
        });
      }
    }

    const qCount = isPreBreath ? 3 : 4;
    for (let q = 0; q < qCount; q += 1) {
      const af = f0 + q * 30 + 15;
      const inMobileWindow = af >= 660 && af < 810;
      if (inMobileWindow && q % 2 === 1) continue;
      addWarmSynthPluck(left, right, sendL, sendR, fToSec(af), bar.arpNotes[q], {
        amp: inMobileWindow ? 0.10 : 0.125,
        pan: q % 2 === 0 ? -0.28 : 0.28,
        decaySec: inMobileWindow ? 0.16 : 0.10,
        cutoffHz: 1120 + b * 110,
      });
    }
  }

  // ==========================================================================
  // SIGNATURE KITE AIR-GLIDE CROSSOVERS & TACTILE UI / MOBILE DETENTS
  // ==========================================================================
  addKiteAirGlide(left, right, sendL, sendR, fToSec(28), { durationSec: 0.26, amp: 0.17, panStart: -0.4, panEnd: 0.72, freqPeak: 2600 });   // Kite launch up-right
  addKiteAirGlide(left, right, sendL, sendR, fToSec(60), { durationSec: 0.32, amp: 0.14, panStart: -0.65, panEnd: 0.65, freqPeak: 2100 });  // 3D Flying Thread Card
  addKiteAirGlide(left, right, sendL, sendR, fToSec(238), { durationSec: 0.26, amp: 0.15, panStart: -0.7, panEnd: 0.1, freqPeak: 2300 });   // Kite swoop into Routing Hub
  addKiteAirGlide(left, right, sendL, sendR, fToSec(290), { durationSec: 0.24, amp: 0.16, panStart: 0.0, panEnd: 0.75, freqPeak: 2500 });   // Kite bank out right
  addKiteAirGlide(left, right, sendL, sendR, fToSec(328), { durationSec: 0.28, amp: 0.15, panStart: 0.65, panEnd: -0.35, freqPeak: 2200 }); // Patch panel crossing Diff
  addKiteAirGlide(left, right, sendL, sendR, fToSec(388), { durationSec: 0.26, amp: 0.13, panStart: -0.5, panEnd: 0.3, freqPeak: 1950 });   // Argos Voice glide
  addKiteAirGlide(left, right, sendL, sendR, fToSec(478), { durationSec: 0.30, amp: 0.13, panStart: -0.55, panEnd: 0.55, freqPeak: 2000 }); // Swarm parallax lanes
  addKiteAirGlide(left, right, sendL, sendR, fToSec(568), { durationSec: 0.26, amp: 0.13, panStart: -0.45, panEnd: 0.25, freqPeak: 2100 }); // Browser glide in
  addKiteAirGlide(left, right, sendL, sendR, fToSec(658), { durationSec: 0.34, amp: 0.17, panStart: 0.68, panEnd: -0.25, freqPeak: 2350 }); // Kite Mobile Hero phone swoop-up!
  addKiteAirGlide(left, right, sendL, sendR, fToSec(706), { durationSec: 0.22, amp: 0.12, panStart: 0.55, panEnd: -0.1, freqPeak: 1900 });  // Mobile Expo Router `slide_from_right`
  addKiteAirGlide(left, right, sendL, sendR, fToSec(808), { durationSec: 0.28, amp: 0.15, panStart: -0.5, panEnd: 0.5, freqPeak: 2450 });   // Flagship Exploded Bento fly-in

  // Tactile mechanical UI & Kite Mobile clicks synchronized to exact interaction frames
  addUiDetentClick(left, right, sendL, sendR, fToSec(362), 0.22);  // `Apply & Commit` click
  addUiDetentClick(left, right, sendL, sendR, fToSec(600), -0.04); // Browser corner handle grab
  addSoftKeyTap(left, right, sendL, sendR, fToSec(632), 2, 0.04, 1.15); // Browser live resize confirm
  addSoftKeyTap(left, right, sendL, sendR, fToSec(702), 0, 0.32, 1.25); // Mobile `Threads` row 1 tap!
  addUiDetentClick(left, right, sendL, sendR, fToSec(762), 0.34);  // Mobile `✓ Allow` approval tap!
  // Warm low-passed sync confirmation dyad right on Mobile -> Desktop 38ms relay return (`765f`)
  addWarmSynthPluck(left, right, sendL, sendR, fToSec(765), 293.66, { amp: 0.13, pan: 0.28, decaySec: 0.22, cutoffHz: 920 });
  addWarmSynthPluck(left, right, sendL, sendR, fToSec(771), 440.0, { amp: 0.11, pan: -0.28, decaySec: 0.26, cutoffHz: 980 });

  // Tight rising pre-breath build across the 35-Hero Living Wave (`900..944f`)
  addStudioClap(left, right, sendL, sendR, fToSec(922.5), 0.24, -0.18);
  addStudioClap(left, right, sendL, sendR, fToSec(930), 0.30, 0.18);
  addStudioClap(left, right, sendL, sendR, fToSec(937.5), 0.35, 0);
  addHarmonicLiftSweep(left, right, sendL, sendR, fToSec(890), fToSec(944), 0.15);

  // Studio plate glue for Bars 1–8 (exhales naturally into `945..960f` breath)
  const reverbGroove = createFdnReverb(0.76, 0.56);
  const breathEndIdx = Math.floor(fToSec(959.5) * SAMPLE_RATE);
  for (let i = 0; i < breathEndIdx; i += 1) {
    const wet = reverbGroove(sendL[i], sendR[i]);
    left[i] += wet.l * 0.32;
    right[i] += wet.r * 0.32;
  }

  // Smooth musical exhale across the half-beat breath (`945..959.5f`)
  const breathStart = Math.floor(fToSec(945) * SAMPLE_RATE);
  for (let i = breathStart; i < breathEndIdx; i += 1) {
    const p = (i - breathStart) / Math.max(1, breathEndIdx - breathStart);
    const g = (1 - p) * (1 - p) * 0.35;
    left[i] *= g;
    right[i] *= g;
  }

  // ==========================================================================
  // BAR 9 (`960..1080f`, 16.00–18.00s) — TIGHT 2.00s KITE FLIGHT FINALE
  // ==========================================================================
  const finSendL = new Float32Array(NUM_SAMPLES);
  const finSendR = new Float32Array(NUM_SAMPLES);

  addKiteAirGlide(left, right, finSendL, finSendR, fToSec(954), { durationSec: 0.22, amp: 0.18, panStart: -0.75, panEnd: -0.15, freqPeak: 2800 });
  addKiteResolveFinale(left, right, finSendL, finSendR, fToSec(960));

  // Soft studio keycap taps for "Kite Code" (`964..986f`, skipping space at index 4)
  for (let c = 0; c < 9; c += 1) {
    if (c === 4) continue;
    const f = 964 + c * 2.5;
    addSoftKeyTap(left, right, finSendL, finSendR, fToSec(f), c % 3, -0.06 + c * 0.015, 1.0);
  }

  const reverbFinale = createFdnReverb(0.82, 0.52);
  const finStartIdx = Math.floor(fToSec(954) * SAMPLE_RATE);
  for (let i = finStartIdx; i < NUM_SAMPLES; i += 1) {
    const wet = reverbFinale(finSendL[i], finSendR[i]);
    left[i] += wet.l * 0.42;
    right[i] += wet.r * 0.42;
  }

  // Clean cosine fade to digital zero over `17.62s -> 17.86s` (guarantees `-inf dBFS` tail)
  const fadeStart = Math.floor(17.62 * SAMPLE_RATE);
  const fadeEnd = Math.floor(17.86 * SAMPLE_RATE);
  for (let i = fadeStart; i < NUM_SAMPLES; i += 1) {
    const g = i >= fadeEnd ? 0 : cosineFade(fadeEnd, fadeStart, i);
    left[i] = clamp(left[i] * g, -0.98, 0.98);
    right[i] = clamp(right[i] * g, -0.98, 0.98);
  }

  const rawBuf = encodeWavStereo24(left, right, SAMPLE_RATE);
  await fs.writeFile(TMP_RAW_WAV, rawBuf);

  const pass1 = await masterWithFfmpegLoudnorm(TMP_RAW_WAV, OUT_WAV, {
    targetI: -14.0,
    targetTp: -1.4,
    targetLra: 9.0,
    trimSec: DURATION_SEC,
  });
  await fs.unlink(TMP_RAW_WAV).catch(() => {});

  const metrics = await verifyMasteredWav(OUT_WAV, DURATION_SEC, {
    tailWindowSec: 0.12,
    maxTailDb: -70.0,
  });
  console.log('Teaser 01 v5 audio mastered:', JSON.stringify({ pass1InputI: pass1.input_i, ...metrics }, null, 2));
}

main().catch((err) => {
  console.error('generate-teaser-audio failed:', err);
  process.exit(1);
});
