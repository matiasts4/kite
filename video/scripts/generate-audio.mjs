import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AUDIO_DIR,
  SAMPLE_RATE,
  applyStudioBus,
  createPianoPlayer,
  encodeWavStereo24,
  makeRng,
  masterWithFfmpegLoudnorm,
  renderAcousticPluck,
  renderBrushedKick,
  renderBrushedShaker,
  renderJunoStringPad,
  renderWarmBass,
  verifyMasteredWav,
} from './audio-engine.mjs';

// Agile Linear Launch Film v15: exact 120.00 BPM (`1 beat = 0.500s`, `1 bar = 2.000s`, `39` exact bars = `78.000s`)
const BPM = 120;
const BEAT_SEC = 60 / BPM; // 0.500s
const BAR_SEC = BEAT_SEC * 4; // 2.000s

const DEFAULT_V15_ACTS = [
  { startSec: 0.0, endSec: 4.0, mood: 'calm' },       // Bars 0..2:   Cold Open (0..240)
  { startSec: 4.0, endSec: 14.0, mood: 'groove' },    // Bars 2..7:   Ch 01 Threads & Subagents (240..840)
  { startSec: 14.0, endSec: 16.0, mood: 'intimate' }, // Bar 7:       SwarmBridge pocket (840..960)
  { startSec: 16.0, endSec: 26.0, mood: 'climax' },   // Bars 8..13:  Ch 02 KiteSwarm La Manada (960..1560)
  { startSec: 26.0, endSec: 36.0, mood: 'groove' },   // Bars 13..18: Ch 03 Agentic Browser (1560..2160)
  { startSec: 36.0, endSec: 42.0, mood: 'intimate' }, // Bars 18..21: Ch 04 Argos Voice & Living Cast (2160..2520)
  { startSec: 42.0, endSec: 44.0, mood: 'calm' },     // Bar 21:      AgentsBridge lift (2520..2640)
  { startSec: 44.0, endSec: 52.0, mood: 'groove' },   // Bars 22..26: Ch 05 Autonomous Agents (2640..3120)
  { startSec: 52.0, endSec: 54.0, mood: 'intimate' }, // Bar 26:      WorkbenchBridge pocket (3120..3240)
  { startSec: 54.0, endSec: 62.0, mood: 'groove' },   // Bars 27..31: Ch 06 Unified Workbench & Diffs (3240..3720)
  { startSec: 62.0, endSec: 70.0, mood: 'intimate' }, // Bars 31..35: Ch 07 Kite Mobile V2 (3720..4200)
  { startSec: 70.0, endSec: 78.0, mood: 'closing' },  // Bars 35..39: Ch 08 Open Ecosystem & Closing (4200..4680)
];

const PROGRESSION = [
  { bass: 73.42, pad: [146.83, 220.0, 277.18, 329.63, 369.99], notes: [220.0, 293.66, 369.99, 493.88, 659.25], motif: [587.33, 659.25, 739.99, 587.33] }, // Dmaj9
  { bass: 61.74, pad: [123.47, 220.0, 293.66, 369.99], notes: [246.94, 293.66, 369.99, 440.0, 554.37], motif: [554.37, 493.88, 440.0, 587.33] },         // Bm9
  { bass: 98.0, pad: [196.0, 246.94, 293.66, 369.99, 440.0], notes: [196.0, 293.66, 369.99, 440.0, 659.25], motif: [587.33, 659.25, 493.88, 440.0] },    // Gmaj9
  { bass: 55.0, pad: [110.0, 220.0, 293.66, 329.63], notes: [220.0, 293.66, 329.63, 493.88, 554.37], motif: [493.88, 554.37, 440.0, 659.25] },          // Asus4
  { bass: 55.0, pad: [110.0, 220.0, 277.18, 329.63], notes: [220.0, 329.63, 493.88, 554.37, 659.25], motif: [554.37, 659.25, 493.88, 440.0] },          // Aadd9
  { bass: 92.5, pad: [185.0, 220.0, 277.18, 329.63], notes: [185.0, 277.18, 329.63, 440.0, 554.37], motif: [440.0, 554.37, 659.25, 493.88] },           // F#m7
  { bass: 98.0, pad: [196.0, 246.94, 293.66, 369.99, 440.0], notes: [196.0, 293.66, 369.99, 440.0, 659.25], motif: [587.33, 659.25, 493.88, 440.0] },    // Gmaj9
  { bass: 73.42, pad: [146.83, 220.0, 293.66, 329.63, 369.99], notes: [220.0, 293.66, 369.99, 587.33, 659.25], motif: [587.33, 440.0, 659.25, 587.33] }, // Dadd9
];

function classifyMood(t, acts) {
  for (const act of acts) {
    if (t >= act.startSec && t < act.endSec) {
      return act.mood ?? 'groove';
    }
  }
  return 'closing';
}

/**
 * Synthesizes an agile, bar-locked 120-BPM Linear-style studio score (`78.000s`, `39` exact bars).
 */
export function synthesizeMasterScoreBuffers({
  totalDurationSec = 78.0,
  actTransitionsSec = DEFAULT_V15_ACTS,
} = {}) {
  const n = Math.floor(SAMPLE_RATE * totalDurationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261500);
  const playPiano = createPianoPlayer(dryL, dryR, sendL, sendR, rng);

  const usableEnd = Math.max(BAR_SEC, totalDurationSec - 1.35);
  let barIdx = 0;
  let t = 0.0;

  while (t < usableEnd) {
    const segDur = Math.min(BAR_SEC, usableEnd - t);
    if (segDur < 0.75) break;

    const mood = classifyMood(t + segDur * 0.5, actTransitionsSec);
    // Exact Bar 37 (`t = 74.00s`) locks into open warm Dadd9 resolve chord
    const isFinalResolve = t >= totalDurationSec - 4.1;
    const chord = isFinalResolve
      ? PROGRESSION[PROGRESSION.length - 1]
      : PROGRESSION[barIdx % PROGRESSION.length];

    const isCalm = mood === 'calm' || mood === 'intimate' || mood === 'closing';
    const isClimax = mood === 'climax';
    const padAmp = isClimax ? 0.105 : isCalm ? 0.090 : 0.094;
    const pianoAmp = isClimax ? 0.165 : isCalm ? 0.145 : 0.155;
    const bassAmp = isClimax ? 0.25 : isCalm ? 0.19 : 0.23;

    renderJunoStringPad(dryL, dryR, {
      freqs: chord.pad,
      startSec: Math.max(0, t - 0.25),
      durationSec: segDur + 0.55,
      amp: padAmp,
      fadeInSec: 0.65,
      fadeOutSec: 0.85,
      lfoHz: 0.18,
      cutoffHz: isClimax ? 2300 : isCalm ? 1750 : 2050,
    });

    renderWarmBass(dryL, dryR, {
      hz: chord.bass,
      startSec: t,
      durationSec: segDur * 0.96,
      amp: bassAmp,
      attackSec: isCalm ? 0.16 : 0.07,
      releaseSec: Math.min(0.65, segDur * 0.32),
      pluckAmount: isCalm ? 0.18 : 0.34,
    });

    if (segDur >= 1.6 && !isFinalResolve) {
      renderWarmBass(dryL, dryR, {
        hz: chord.bass * 1.498,
        startSec: t + BEAT_SEC * 2,
        durationSec: BEAT_SEC * 1.85,
        amp: bassAmp * 0.76,
        attackSec: 0.06,
        releaseSec: 0.34,
        pluckAmount: 0.30,
      });
    }

    const pans = [0.38, 0.56, 0.43, 0.62, 0.50];
    const noteCount = isCalm ? 4 : chord.notes.length;
    for (let idx = 0; idx < noteCount; idx += 1) {
      const offset = idx * (isCalm ? 0.105 : 0.075);
      if (offset >= segDur * 0.65) break;
      playPiano(
        chord.notes[idx],
        t + offset,
        Math.max(1.1, segDur - offset * 0.5),
        pianoAmp * (1 - idx * 0.055),
        pans[idx % pans.length],
        isClimax ? 0.80 : 0.72,
        isFinalResolve ? 0.64 : 0.76,
      );
    }

    // Agile Karplus-Strong acoustic-electric pluck motif on active groove & climax bars
    if ((mood === 'groove' || mood === 'climax') && !isFinalResolve && segDur >= 1.8) {
      const offsets = isClimax ? [0.25, 0.75, 1.25, 1.625] : [0.50, 1.00, 1.50];
      for (let m = 0; m < offsets.length; m += 1) {
        const mt = t + offsets[m];
        if (mt + 0.35 > usableEnd) break;
        const hz = chord.motif[(m + barIdx) % chord.motif.length];
        const amp = (isClimax ? 0.088 : 0.068) * (1 - m * 0.09);
        const pan = m % 2 === 0 ? 0.36 : 0.64;
        renderAcousticPluck(dryL, dryR, { hz, startSec: mt, durationSec: 1.25, amp, pan, decayRate: 2.3 });
        renderAcousticPluck(sendL, sendR, { hz, startSec: mt, durationSec: 1.25, amp: amp * 0.70, pan, decayRate: 2.3 });
      }
    }

    // Crisp Linear-style minimal brushed percussion during groove & climax acts
    if ((mood === 'groove' || mood === 'climax') && !isFinalResolve) {
      for (let b = 0; b < 4; b += 1) {
        const bt = t + b * BEAT_SEC;
        if (bt + 0.25 >= usableEnd) break;
        if (isClimax || b % 2 === 0) {
          renderBrushedKick(dryL, dryR, {
            startSec: bt,
            amp: isClimax ? (b % 2 === 0 ? 0.18 : 0.12) : 0.14,
          });
        }
        renderBrushedShaker(dryL, dryR, {
          startSec: bt + BEAT_SEC * 0.5,
          amp: isClimax ? 0.032 : 0.022,
          pan: b % 2 === 0 ? 0.58 : 0.42,
          seed: 1500 + barIdx * 10 + b,
        });
      }
    }

    t += BAR_SEC;
    barIdx += 1;
  }

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.28;
    sendR[i] += dryR[i] * 0.28;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.78,
    reverbDamp: 0.55,
    wetMix: 0.34,
    fadeInSec: 0.65,
    fadeOutStartSec: Math.max(1.8, totalDurationSec - 1.55),
    durationSec: totalDurationSec,
  });
}

export async function generateMasterScore({
  totalDurationSec = 78.0,
  actTransitionsSec = DEFAULT_V15_ACTS,
  outPath = path.join(AUDIO_DIR, 'v15-master-score.wav'),
} = {}) {
  const t0 = Date.now();
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kite-master-audio-v15-'));

  try {
    const customBedPath = path.join(AUDIO_DIR, 'custom-bed.wav');
    let sourcePath;
    let trimSec = null;

    if (fsSync.existsSync(customBedPath)) {
      sourcePath = customBedPath;
      trimSec = totalDurationSec;
    } else {
      const { outL, outR } = synthesizeMasterScoreBuffers({ totalDurationSec, actTransitionsSec });
      sourcePath = path.join(tmpDir, 'v15-master-raw-24bit.wav');
      await fs.writeFile(sourcePath, encodeWavStereo24(outL, outR, SAMPLE_RATE));
    }

    await masterWithFfmpegLoudnorm(sourcePath, outPath, {
      targetI: -14.0,
      targetTp: -1.6,
      targetLra: 8.0,
      trimSec,
    });

    const report = await verifyMasteredWav(outPath, totalDurationSec, {
      tailWindowSec: 0.25,
      maxTailDb: -75.0,
    });
    console.log(
      `[master-audio-v15] ${report.file}: duration=${report.durationSec}s (${report.sampleRate}Hz ${report.channels}ch) | LUFS=${report.lufs} | TP=${report.tp} dBTP | LRA=${report.lra} | samplePeak=${report.samplePeak} | clipped=${report.clippedSamples} | tailRMS=${report.tailRms} (${((Date.now() - t0) / 1000).toFixed(2)}s)`,
    );
    return report;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseCliArgs(argv) {
  let duration = 78.0;
  let acts = DEFAULT_V15_ACTS;
  let out = path.join(AUDIO_DIR, 'v15-master-score.wav');

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--duration' && argv[i + 1]) {
      duration = Number(argv[++i]);
    } else if (arg === '--acts' && argv[i + 1]) {
      acts = JSON.parse(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      out = path.resolve(argv[++i]);
    }
  }
  return { totalDurationSec: duration, actTransitionsSec: acts, outPath: out };
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isEntry) {
  const opts = parseCliArgs(process.argv.slice(2));
  generateMasterScore(opts).catch((err) => {
    console.error('[master-audio-v15] FAILED:', err);
    process.exit(1);
  });
}
