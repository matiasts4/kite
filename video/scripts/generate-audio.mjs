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

const BPM = 90;
const BEAT_SEC = 60 / BPM; // 0.6666667s
const BAR_SEC = BEAT_SEC * 4; // 2.6666667s

const DEFAULT_V14_ACTS = [
  { startSec: 0.0, endSec: 5.2, mood: 'calm' },       // Cold Open (0..312)
  { startSec: 5.2, endSec: 23.9, mood: 'groove' },    // Ch 01: Agentic Browser (312..1434)
  { startSec: 23.9, endSec: 43.6, mood: 'groove' },   // Ch 02: Subagents (1434..2616)
  { startSec: 43.6, endSec: 68.8, mood: 'climax' },   // Ch 03: KiteSwarm La Manada (2616..4128)
  { startSec: 68.8, endSec: 75.0, mood: 'intimate' }, // Ch 04: Argos Voice (4128..4500)
  { startSec: 75.0, endSec: 95.7, mood: 'groove' },   // Ch 05: Autonomous Agents (4500..5742)
  { startSec: 95.7, endSec: 104.9, mood: 'intimate' },// Ch 06: Kite Mobile (5742..6294)
  { startSec: 104.9, endSec: 118.1, mood: 'groove' }, // Ch 07: Code Mode & Diffs (6294..7086)
  { startSec: 118.1, endSec: 127.1, mood: 'closing' },// Ch 08: Unified Closing (7086..7626)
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
 * Synthesizes a continuous, no-seam evolving 90-BPM master score parameterized
 * by exact total duration and act transition timestamps.
 */
export function synthesizeMasterScoreBuffers({
  totalDurationSec = 127.1,
  actTransitionsSec = DEFAULT_V14_ACTS,
} = {}) {
  const n = Math.floor(SAMPLE_RATE * totalDurationSec);
  const dryL = new Float32Array(n);
  const dryR = new Float32Array(n);
  const sendL = new Float32Array(n);
  const sendR = new Float32Array(n);
  const rng = makeRng(20261399);
  const playPiano = createPianoPlayer(dryL, dryR, sendL, sendR, rng);

  const usableEnd = Math.max(BAR_SEC, totalDurationSec - 1.6);
  let barIdx = 0;
  let t = 0.05;

  while (t < usableEnd) {
    const segDur = Math.min(BAR_SEC, usableEnd - t);
    if (segDur < 0.8) break;

    const mood = classifyMood(t + segDur * 0.5, actTransitionsSec);
    const isFinalResolve = t + BAR_SEC >= usableEnd;
    const chord = isFinalResolve
      ? PROGRESSION[PROGRESSION.length - 1]
      : PROGRESSION[barIdx % PROGRESSION.length];

    const isCalm = mood === 'calm' || mood === 'intimate' || mood === 'closing';
    const isClimax = mood === 'climax';
    const padAmp = isClimax ? 0.105 : isCalm ? 0.088 : 0.095;
    const pianoAmp = isClimax ? 0.16 : isCalm ? 0.14 : 0.15;
    const bassAmp = isClimax ? 0.24 : isCalm ? 0.20 : 0.22;

    renderJunoStringPad(dryL, dryR, {
      freqs: chord.pad,
      startSec: Math.max(0, t - 0.35),
      durationSec: segDur + 0.70,
      amp: padAmp,
      fadeInSec: 0.95,
      fadeOutSec: 1.15,
      lfoHz: 0.16,
      cutoffHz: isClimax ? 2200 : isCalm ? 1700 : 1950,
    });

    renderWarmBass(dryL, dryR, {
      hz: chord.bass,
      startSec: t,
      durationSec: segDur * 0.96,
      amp: bassAmp,
      attackSec: isCalm ? 0.22 : 0.10,
      releaseSec: Math.min(0.9, segDur * 0.35),
      pluckAmount: isCalm ? 0.16 : 0.28,
    });

    if (segDur >= 2.1 && !isFinalResolve) {
      renderWarmBass(dryL, dryR, {
        hz: chord.bass * 1.498,
        startSec: t + segDur * 0.5,
        durationSec: segDur * 0.46,
        amp: bassAmp * 0.72,
        attackSec: 0.08,
        releaseSec: 0.40,
        pluckAmount: 0.26,
      });
    }

    const pans = [0.38, 0.54, 0.44, 0.62, 0.48];
    const noteCount = isCalm ? 4 : chord.notes.length;
    for (let idx = 0; idx < noteCount; idx += 1) {
      const offset = idx * (isCalm ? 0.13 : 0.09);
      if (offset >= segDur * 0.65) break;
      playPiano(
        chord.notes[idx],
        t + offset,
        Math.max(1.2, segDur - offset * 0.6),
        pianoAmp * (1 - idx * 0.06),
        pans[idx % pans.length],
        isClimax ? 0.76 : 0.68,
        isFinalResolve ? 0.62 : 0.74,
      );
    }

    // Breathing call-and-response lyrical motif on alternating bars
    if (barIdx % 2 === 1 && !isFinalResolve && segDur >= 2.0) {
      const offsets = [0.42, 1.08, 1.78];
      for (let m = 0; m < offsets.length; m += 1) {
        const mt = t + offsets[m];
        if (mt + 0.5 > usableEnd) break;
        const hz = chord.motif[m % chord.motif.length];
        const amp = (isClimax ? 0.085 : 0.068) * (1 - m * 0.12);
        const pan = m % 2 === 0 ? 0.36 : 0.64;
        renderAcousticPluck(dryL, dryR, { hz, startSec: mt, durationSec: 1.5, amp, pan, decayRate: 2.0 });
        renderAcousticPluck(sendL, sendR, { hz, startSec: mt, durationSec: 1.5, amp: amp * 0.75, pan, decayRate: 2.1 });
      }
    }

    // Soft brushed percussion during groove & climax acts only
    if ((mood === 'groove' || mood === 'climax') && !isFinalResolve) {
      for (let b = 0; b < 4; b += 1) {
        const bt = t + b * BEAT_SEC;
        if (bt + 0.3 >= usableEnd) break;
        if (b % 2 === 0) {
          renderBrushedKick(dryL, dryR, { startSec: bt, amp: isClimax ? 0.15 : 0.12 });
        }
        renderBrushedShaker(dryL, dryR, {
          startSec: bt + BEAT_SEC * 0.5,
          amp: isClimax ? 0.028 : 0.020,
          pan: b % 2 === 0 ? 0.58 : 0.42,
          seed: 900 + barIdx * 10 + b,
        });
      }
    }

    t += BAR_SEC;
    barIdx += 1;
  }

  for (let i = 0; i < n; i += 1) {
    sendL[i] += dryL[i] * 0.30;
    sendR[i] += dryR[i] * 0.30;
  }

  return applyStudioBus(dryL, dryR, sendL, sendR, {
    reverbFeedback: 0.80,
    reverbDamp: 0.54,
    wetMix: 0.37,
    fadeInSec: 1.4,
    fadeOutStartSec: Math.max(1.8, totalDurationSec - 1.85),
    durationSec: totalDurationSec,
  });
}

export async function generateMasterScore({
  totalDurationSec = 127.1,
  actTransitionsSec = DEFAULT_V14_ACTS,
  outPath = path.join(AUDIO_DIR, 'v14-master-score.wav'),
} = {}) {
  const t0 = Date.now();
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kite-master-audio-'));

  try {
    const customBedPath = path.join(AUDIO_DIR, 'custom-bed.wav');
    let sourcePath;
    let trimSec = null;

    if (fsSync.existsSync(customBedPath)) {
      sourcePath = customBedPath;
      trimSec = totalDurationSec;
    } else {
      const { outL, outR } = synthesizeMasterScoreBuffers({ totalDurationSec, actTransitionsSec });
      sourcePath = path.join(tmpDir, 'v14-master-raw-24bit.wav');
      await fs.writeFile(sourcePath, encodeWavStereo24(outL, outR, SAMPLE_RATE));
    }

    await masterWithFfmpegLoudnorm(sourcePath, outPath, {
      targetI: -14.0,
      targetTp: -1.6,
      targetLra: 8.5,
      trimSec,
    });

    const report = await verifyMasteredWav(outPath, totalDurationSec, {
      tailWindowSec: 0.25,
      maxTailDb: -75.0,
    });
    console.log(
      `[master-audio] ${report.file}: duration=${report.durationSec}s (${report.sampleRate}Hz ${report.channels}ch) | LUFS=${report.lufs} | TP=${report.tp} dBTP | LRA=${report.lra} | samplePeak=${report.samplePeak} | clipped=${report.clippedSamples} | tailRMS=${report.tailRms} (${((Date.now() - t0) / 1000).toFixed(2)}s)`,
    );
    return report;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseCliArgs(argv) {
  let duration = 127.1;
  let acts = DEFAULT_V14_ACTS;
  let out = path.join(AUDIO_DIR, 'v14-master-score.wav');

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

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isEntrypoint) {
  const opts = parseCliArgs(process.argv.slice(2));
  generateMasterScore(opts).catch((err) => {
    console.error('[master-audio] Generation failed:', err);
    process.exit(1);
  });
}
