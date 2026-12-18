import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AUDIO_DIR,
  SAMPLE_RATE,
  SFX_DIR,
  applyStudioBus,
  createPianoPlayer,
  encodeWavStereo16,
  encodeWavStereo24,
  makeRng,
  masterWithFfmpegLoudnorm,
  measurePeakFrame,
  renderAcousticPluck,
  renderBrushedKick,
  renderBrushedShaker,
  renderJunoStringPad,
  renderWarmBass,
  synthClickSoft,
  synthClosingResolveWarm,
  synthHarmonicBloom,
  synthKeySoft,
  synthMobileSyncChime,
  synthSoftBreathSwell,
  synthWarmDetent,
  verifyMasteredWav,
} from './audio-engine.mjs';

const BEAT_SEC = 60 / 90; // 90 BPM -> 0.6666667s

// ============================================================================
// D Major / B Minor 90-BPM Harmonic Palette
// ============================================================================

const CHORDS = {
  Dmaj9: { bass: 73.42, pad: [146.83, 220.0, 277.18, 329.63, 369.99], notes: [220.0, 293.66, 369.99, 493.88, 659.25], motif: [587.33, 659.25, 739.99, 587.33] },
  Dadd9: { bass: 73.42, pad: [146.83, 220.0, 293.66, 329.63, 369.99], notes: [220.0, 293.66, 369.99, 587.33, 659.25], motif: [587.33, 440.0, 659.25, 587.33] },
  Bm9: { bass: 61.74, pad: [123.47, 220.0, 293.66, 369.99], notes: [246.94, 293.66, 369.99, 440.0, 554.37], motif: [554.37, 493.88, 440.0, 587.33] },
  Gmaj9: { bass: 98.0, pad: [196.0, 246.94, 293.66, 369.99, 440.0], notes: [196.0, 293.66, 369.99, 440.0, 659.25], motif: [587.33, 659.25, 493.88, 440.0] },
  Asus4: { bass: 55.0, pad: [110.0, 220.0, 293.66, 329.63], notes: [220.0, 293.66, 329.63, 493.88, 554.37], motif: [493.88, 554.37, 440.0, 659.25] },
  Aadd9: { bass: 55.0, pad: [110.0, 220.0, 277.18, 329.63], notes: [220.0, 329.63, 493.88, 554.37, 659.25], motif: [554.37, 659.25, 493.88, 440.0] },
  Fsm7: { bass: 92.5, pad: [185.0, 220.0, 277.18, 329.63], notes: [185.0, 277.18, 329.63, 440.0, 554.37], motif: [440.0, 554.37, 659.25, 493.88] },
  Em9: { bass: 82.41, pad: [164.81, 246.94, 293.66, 369.99], notes: [164.81, 246.94, 392.0, 369.99, 587.33], motif: [493.88, 587.33, 659.25, 493.88] },
};

/**
 * Shared 90-BPM expressive section arranger: renders crossfaded Juno string pad,
 * warm bass movement, felt-piano chord voicings, optional breathing acoustic
 * call-and-response motif, and optional soft brushed percussion.
 */
function renderSection(dryL, dryR, sendL, sendR, playPiano, rng, sec) {
  const {
    startSec,
    durSec,
    chord,
    padAmp = 0.085,
    bassAmp = 0.21,
    pianoAmp = 0.145,
    warmth = 0.68,
    sparse = false,
    groove = false,
    motif = false,
    fadeIn = 0.85,
    fadeOut = 1.05,
    bassPluck = 0.22,
  } = sec;

  renderJunoStringPad(dryL, dryR, {
    freqs: chord.pad,
    startSec: Math.max(0, startSec - 0.22),
    durationSec: durSec + 0.45,
    amp: padAmp,
    fadeInSec: fadeIn,
    fadeOutSec: fadeOut,
    lfoHz: 0.16,
    cutoffHz: groove ? 2050 : 1750,
  });

  renderWarmBass(dryL, dryR, {
    hz: chord.bass,
    startSec,
    durationSec: durSec * 0.96,
    amp: bassAmp,
    attackSec: sparse ? 0.28 : 0.12,
    releaseSec: Math.min(0.95, durSec * 0.32),
    pluckAmount: bassPluck,
  });

  // Gentle bass fifth movement mid-section when duration allows
  if (durSec >= 2.6 && !sparse) {
    const mid = startSec + durSec * 0.52;
    renderWarmBass(dryL, dryR, {
      hz: chord.bass * 1.498,
      startSec: mid,
      durationSec: durSec * 0.44,
      amp: bassAmp * 0.72,
      attackSec: 0.08,
      releaseSec: 0.42,
      pluckAmount: bassPluck + 0.08,
    });
  }

  // Expressive rolled felt-piano chord voicing
  const pans = [0.38, 0.54, 0.44, 0.62, 0.48];
  const noteCount = sparse ? Math.min(3, chord.notes.length) : chord.notes.length;
  for (let idx = 0; idx < noteCount; idx += 1) {
    const offset = idx * (sparse ? 0.18 : 0.095);
    if (offset >= durSec * 0.65) break;
    playPiano(
      chord.notes[idx],
      startSec + offset,
      Math.max(1.2, durSec - offset * 0.7),
      pianoAmp * (1 - idx * 0.06),
      pans[idx % pans.length],
      warmth,
      sparse ? 0.78 : 0.72,
    );
  }

  // Call-and-response lyrical acoustic/marimba phrase (never robotic arp)
  if (motif && durSec >= 2.2) {
    const phraseOffsets = [0.48, 1.15, 1.88];
    for (let m = 0; m < phraseOffsets.length; m += 1) {
      const tNote = startSec + phraseOffsets[m];
      if (tNote + 0.6 > startSec + durSec) break;
      const hz = chord.motif[m % chord.motif.length];
      const amp = 0.075 * (1 - m * 0.12);
      const pan = m % 2 === 0 ? 0.38 : 0.62;
      renderAcousticPluck(dryL, dryR, { hz, startSec: tNote, durationSec: 1.5, amp, pan, decayRate: 2.0 });
      renderAcousticPluck(sendL, sendR, { hz, startSec: tNote, durationSec: 1.5, amp: amp * 0.75, pan, decayRate: 2.1 });
    }
  }

  // Soft brushed percussion only during energetic showcase beats
  if (groove) {
    const beatStep = BEAT_SEC;
    let b = 0;
    while (b * beatStep + 0.35 < durSec) {
      const bt = startSec + b * beatStep;
      if (b % 2 === 0) {
        renderBrushedKick(dryL, dryR, { startSec: bt, amp: 0.13 });
      }
      renderBrushedShaker(dryL, dryR, {
        startSec: bt + beatStep * 0.5,
        amp: 0.024,
        pan: b % 2 === 0 ? 0.58 : 0.42,
        seed: 700 + Math.round(bt * 100),
      });
      b += 1;
    }
  }
}

function finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec = 1.2, fadeOutSec = 1.5, reverbFeedback = 0.80, wetMix = 0.36 } = {}) {
  for (let i = 0; i < dryL.length; i += 1) {
    sendL[i] += dryL[i] * 0.30;
    sendR[i] += dryR[i] * 0.30;
  }
  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback,
    reverbDamp: 0.54,
    wetMix,
    fadeInSec,
    fadeOutStartSec: Math.max(fadeInSec + 0.2, durationSec - fadeOutSec),
    durationSec,
  });
}

function createSpotBuffers(durationSec, seed) {
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(seed);
  const playPiano = createPianoPlayer(dryL, dryR, sendL, sendR, rng);
  return { n, dryL, dryR, sendL, sendR, rng, playPiano };
}

// ============================================================================
// Spot Beds 01 .. 10 (90 BPM D Major / B Minor Emotional Studio Score)
// ============================================================================

function synthesizeSpot01ColdOpen() {
  const durationSec = 6.0;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261301);
  renderSection(dryL, dryR, sendL, sendR, playPiano, rng, {
    startSec: 0.10, durSec: 3.1, chord: CHORDS.Dmaj9, padAmp: 0.095, bassAmp: 0.22, pianoAmp: 0.16, sparse: true, fadeIn: 1.25, fadeOut: 1.4,
  });
  renderSection(dryL, dryR, sendL, sendR, playPiano, rng, {
    startSec: 2.75, durSec: 2.9, chord: CHORDS.Aadd9, padAmp: 0.09, bassAmp: 0.18, pianoAmp: 0.13, sparse: true, motif: true, fadeIn: 0.9, fadeOut: 1.6,
  });
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.5, wetMix: 0.38 });
}

function synthesizeSpot02ThreadShow() {
  const durationSec = 22.0;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261302);
  const sections = [
    { startSec: 0.05, durSec: 4.8, chord: CHORDS.Dmaj9, sparse: true, padAmp: 0.08, pianoAmp: 0.13, bassAmp: 0.20 },
    { startSec: 4.75, durSec: 2.4, chord: CHORDS.Bm9, padAmp: 0.085, pianoAmp: 0.135, motif: true },
    { startSec: 7.05, durSec: 2.4, chord: CHORDS.Aadd9, padAmp: 0.085, pianoAmp: 0.135 },
    { startSec: 9.35, durSec: 2.7, chord: CHORDS.Gmaj9, padAmp: 0.095, pianoAmp: 0.15, groove: true, motif: true },
    { startSec: 11.95, durSec: 2.7, chord: CHORDS.Em9, padAmp: 0.09, pianoAmp: 0.14, groove: true },
    { startSec: 14.55, durSec: 6.9, chord: CHORDS.Dmaj9, padAmp: 0.105, pianoAmp: 0.16, motif: true, fadeOut: 2.0 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.7 });
}

function synthesizeSpot03BrowserQa() {
  const durationSec = 19.5;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261303);
  const sections = [
    { startSec: 0.05, durSec: 4.9, chord: CHORDS.Fsm7, sparse: true, padAmp: 0.08, pianoAmp: 0.13, bassAmp: 0.20 },
    { startSec: 4.90, durSec: 3.0, chord: CHORDS.Bm9, padAmp: 0.09, pianoAmp: 0.145, groove: true, motif: true },
    { startSec: 7.80, durSec: 3.0, chord: CHORDS.Gmaj9, padAmp: 0.095, pianoAmp: 0.15, groove: true },
    { startSec: 10.70, durSec: 2.9, chord: CHORDS.Asus4, padAmp: 0.09, pianoAmp: 0.145, groove: true, motif: true },
    { startSec: 13.50, durSec: 5.5, chord: CHORDS.Dmaj9, padAmp: 0.105, pianoAmp: 0.16, motif: true, fadeOut: 1.8 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.6 });
}

function synthesizeSpot04Subagents() {
  const durationSec = 20.5;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261304);
  const sections = [
    { startSec: 0.05, durSec: 5.0, chord: CHORDS.Dmaj9, sparse: true, padAmp: 0.08, pianoAmp: 0.13 },
    { startSec: 4.95, durSec: 3.0, chord: CHORDS.Gmaj9, padAmp: 0.09, pianoAmp: 0.145, groove: true, motif: true },
    { startSec: 7.85, durSec: 3.0, chord: CHORDS.Aadd9, padAmp: 0.09, pianoAmp: 0.145, groove: true },
    { startSec: 10.75, durSec: 2.9, chord: CHORDS.Bm9, padAmp: 0.095, pianoAmp: 0.15, groove: true, motif: true },
    { startSec: 13.55, durSec: 6.4, chord: CHORDS.Dmaj9, padAmp: 0.105, pianoAmp: 0.16, motif: true, fadeOut: 1.9 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.6 });
}

function synthesizeSpot05Swarm() {
  const durationSec = 26.0;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261305);
  const sections = [
    { startSec: 0.05, durSec: 3.5, chord: CHORDS.Dmaj9, sparse: true, padAmp: 0.085, pianoAmp: 0.14 },
    { startSec: 3.50, durSec: 4.0, chord: CHORDS.Bm9, sparse: true, padAmp: 0.08, pianoAmp: 0.125 },
    { startSec: 7.45, durSec: 4.0, chord: CHORDS.Em9, padAmp: 0.095, pianoAmp: 0.15, groove: true, motif: true },
    { startSec: 11.40, durSec: 4.0, chord: CHORDS.Gmaj9, padAmp: 0.10, pianoAmp: 0.155, groove: true },
    { startSec: 15.35, durSec: 3.2, chord: CHORDS.Aadd9, padAmp: 0.10, pianoAmp: 0.155, groove: true, motif: true },
    { startSec: 18.45, durSec: 3.1, chord: CHORDS.Bm9, padAmp: 0.10, pianoAmp: 0.155, groove: true },
    { startSec: 21.45, durSec: 4.2, chord: CHORDS.Dadd9, padAmp: 0.11, pianoAmp: 0.16, motif: true, fadeOut: 1.7 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.6 });
}

function synthesizeSpot06ArgosVoice() {
  const durationSec = 7.0;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261306);
  const sections = [
    { startSec: 0.05, durSec: 2.3, chord: CHORDS.Bm9, sparse: true, padAmp: 0.095, pianoAmp: 0.14 },
    { startSec: 2.25, durSec: 2.4, chord: CHORDS.Gmaj9, padAmp: 0.10, pianoAmp: 0.15, motif: true },
    { startSec: 4.55, durSec: 2.2, chord: CHORDS.Dadd9, padAmp: 0.105, pianoAmp: 0.16, fadeOut: 1.4 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.0, fadeOutSec: 1.35 });
}

function synthesizeSpot07Agents() {
  const durationSec = 21.5;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261307);
  const sections = [
    { startSec: 0.05, durSec: 3.5, chord: CHORDS.Dmaj9, sparse: true, padAmp: 0.085, pianoAmp: 0.14 },
    { startSec: 3.50, durSec: 3.8, chord: CHORDS.Fsm7, sparse: true, padAmp: 0.08, pianoAmp: 0.13 },
    { startSec: 7.25, durSec: 3.8, chord: CHORDS.Bm9, sparse: true, padAmp: 0.08, pianoAmp: 0.12 },
    { startSec: 10.95, durSec: 3.4, chord: CHORDS.Gmaj9, padAmp: 0.095, pianoAmp: 0.15, groove: true, motif: true },
    { startSec: 14.25, durSec: 3.3, chord: CHORDS.Asus4, padAmp: 0.10, pianoAmp: 0.155, groove: true },
    { startSec: 17.45, durSec: 3.8, chord: CHORDS.Dmaj9, padAmp: 0.11, pianoAmp: 0.16, motif: true, fadeOut: 1.7 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.6 });
}

function synthesizeSpot08Mobile() {
  const durationSec = 10.0;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261308);
  // Warm intimate felt piano + gentle sync bloom + soft tail fade (zero percussion)
  const sections = [
    { startSec: 0.08, durSec: 3.4, chord: CHORDS.Dmaj9, sparse: true, padAmp: 0.09, pianoAmp: 0.15, bassAmp: 0.19, fadeIn: 1.2 },
    { startSec: 3.35, durSec: 3.2, chord: CHORDS.Gmaj9, padAmp: 0.095, pianoAmp: 0.155, bassAmp: 0.20, motif: true },
    { startSec: 6.40, durSec: 3.2, chord: CHORDS.Dadd9, sparse: true, padAmp: 0.095, pianoAmp: 0.145, bassAmp: 0.18, fadeOut: 1.8 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.25, fadeOutSec: 1.75, wetMix: 0.38 });
}

function synthesizeSpot09CodeDiffs() {
  const durationSec = 19.0;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261309);
  // 0-4s calm Mode Switch breath into warm focused Code Mode groove + smooth tail
  const sections = [
    { startSec: 0.05, durSec: 4.0, chord: CHORDS.Dmaj9, sparse: true, padAmp: 0.085, pianoAmp: 0.13, bassAmp: 0.19, fadeIn: 1.2 },
    { startSec: 4.00, durSec: 3.6, chord: CHORDS.Bm9, padAmp: 0.095, pianoAmp: 0.15, groove: true, motif: true },
    { startSec: 7.50, durSec: 3.6, chord: CHORDS.Fsm7, padAmp: 0.095, pianoAmp: 0.15, groove: true },
    { startSec: 11.00, durSec: 3.6, chord: CHORDS.Gmaj9, padAmp: 0.10, pianoAmp: 0.155, groove: true, motif: true },
    { startSec: 14.50, durSec: 4.1, chord: CHORDS.Dadd9, padAmp: 0.10, pianoAmp: 0.15, motif: true, fadeOut: 1.8 },
  ];
  for (const s of sections) renderSection(dryL, dryR, sendL, sendR, playPiano, rng, s);
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.7 });
}

function synthesizeSpot10Closing() {
  const durationSec = 9.0;
  const { dryL, dryR, sendL, sendR, rng, playPiano } = createSpotBuffers(durationSec, 20261310);
  // Rich ensemble warmth resolving at t=4.8s into lush Dadd9 bloom fading smoothly to digital silence <= -75 dBFS over final 1.5s
  renderSection(dryL, dryR, sendL, sendR, playPiano, rng, {
    startSec: 0.08, durSec: 2.5, chord: CHORDS.Gmaj9, padAmp: 0.095, pianoAmp: 0.15, bassAmp: 0.20, fadeIn: 1.2,
  });
  renderSection(dryL, dryR, sendL, sendR, playPiano, rng, {
    startSec: 2.45, durSec: 2.5, chord: CHORDS.Asus4, padAmp: 0.095, pianoAmp: 0.15, bassAmp: 0.20, motif: true,
  });
  renderSection(dryL, dryR, sendL, sendR, playPiano, rng, {
    startSec: 4.80, durSec: 3.6, chord: CHORDS.Dadd9, padAmp: 0.11, pianoAmp: 0.165, bassAmp: 0.22, sparse: true, fadeOut: 1.8,
  });
  return finalizeSpotBed(dryL, dryR, sendL, sendR, durationSec, { fadeInSec: 1.2, fadeOutSec: 1.65, wetMix: 0.40 });
}

// ============================================================================
// Pipeline Runner
// ============================================================================

async function buildSpotBed(tmpDir, name, synthFn, filename, expectedDurationSec, verifyOpts = {}) {
  const outPath = path.join(AUDIO_DIR, filename);
  const { outL, outR } = synthFn();
  const rawPath = path.join(tmpDir, `${name}-raw-24bit.wav`);
  await fs.writeFile(rawPath, encodeWavStereo24(outL, outR, SAMPLE_RATE));

  await masterWithFfmpegLoudnorm(rawPath, outPath, {
    targetI: -14.0,
    targetTp: -1.5,
    targetLra: 9.0,
  });

  const report = await verifyMasteredWav(outPath, expectedDurationSec, verifyOpts);
  console.log(
    `[spot-audio] ${report.file}: duration=${report.durationSec}s (${report.sampleRate}Hz ${report.channels}ch) | LUFS=${report.lufs} | TP=${report.tp} dBTP | LRA=${report.lra} | samplePeak=${report.samplePeak} | clipped=${report.clippedSamples} | tailRMS=${report.tailRms}`,
  );
  return report;
}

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
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kite-spot-audio-'));

  try {
    await buildSpotBed(tmpDir, 'spot-01', synthesizeSpot01ColdOpen, 'spot-01-cold-open-bed.wav', 6.0);
    await buildSpotBed(tmpDir, 'spot-02', synthesizeSpot02ThreadShow, 'spot-02-thread-show-bed.wav', 22.0);
    await buildSpotBed(tmpDir, 'spot-03', synthesizeSpot03BrowserQa, 'spot-03-browser-qa-bed.wav', 19.5);
    await buildSpotBed(tmpDir, 'spot-04', synthesizeSpot04Subagents, 'spot-04-subagents-bed.wav', 20.5);
    await buildSpotBed(tmpDir, 'spot-05', synthesizeSpot05Swarm, 'spot-05-swarm-bed.wav', 26.0);
    await buildSpotBed(tmpDir, 'spot-06', synthesizeSpot06ArgosVoice, 'spot-06-argos-voice-bed.wav', 7.0);
    await buildSpotBed(tmpDir, 'spot-07', synthesizeSpot07Agents, 'spot-07-agents-bed.wav', 21.5);
    await buildSpotBed(tmpDir, 'spot-08', synthesizeSpot08Mobile, 'spot-08-mobile-bed.wav', 10.0);
    await buildSpotBed(tmpDir, 'spot-09', synthesizeSpot09CodeDiffs, 'spot-09-code-diffs-bed.wav', 19.0);
    await buildSpotBed(tmpDir, 'spot-10', synthesizeSpot10Closing, 'spot-10-closing-bed.wav', 9.0, {
      tailWindowSec: 0.25,
      maxTailDb: -75.0,
    });

    const sfxSpecs = [
      ['soft-breath-swell.wav', synthSoftBreathSwell(), 1201],
      ['harmonic-bloom.wav', synthHarmonicBloom(), 1202],
      ['warm-detent.wav', synthWarmDetent(), 1203],
      ['key-soft-1.wav', synthKeySoft(0), 1204],
      ['key-soft-2.wav', synthKeySoft(1), 1205],
      ['key-soft-3.wav', synthKeySoft(2), 1206],
      ['key-soft-4.wav', synthKeySoft(3), 1207],
      ['click-soft-1.wav', synthClickSoft(0), 1208],
      ['click-soft-2.wav', synthClickSoft(1), 1209],
      ['mobile-sync-chime.wav', synthMobileSyncChime(), 1210],
      ['closing-resolve-warm.wav', synthClosingResolveWarm(), 1211],
    ];

    const written = [];
    for (const [name, buffers, seed] of sfxSpecs) {
      written.push(await writeSfxWav(name, buffers, seed));
    }

    console.log(`[spot-audio] Generated ${written.length} organic soft-envelope SFX stems under ${SFX_DIR}:`);
    for (const item of written) {
      console.log(`  - ${item.filename.padEnd(26)} ${item.durationSec}s  peakF=${item.peakFrame}  (${(item.bytes / 1024).toFixed(1)} KB)`);
    }
    console.log(`[spot-audio] Done in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[spot-audio] Failed:', err);
  process.exit(1);
});
