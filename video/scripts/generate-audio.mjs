import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_PATH = path.resolve(__dirname, '..', 'public', 'audio', 'trailer-score.wav');

const SAMPLE_RATE = 44100;
const DURATION_SEC = 100.4;
const NUM_SAMPLES = Math.floor(SAMPLE_RATE * DURATION_SEC);

// Derived from 60fps TransitionSeries (14f transitions):
// 570, 132, 900, 132, 930, 132, 750, 126, 690, 126, 660, 480, 540
const TRANSITION_TIMES = [
  9.27,  // Cold Open -> Ch01
  11.23, // Ch01 -> Antigravity Thread
  26.00, // Antigravity -> Ch02
  27.97, // Ch02 -> Swarm Live
  43.23, // Swarm -> Ch03
  45.20, // Ch03 -> Code/ConPTY
  57.47, // Code -> Ch04
  59.33, // Ch04 -> Diffs Review
  70.60, // Diffs -> Ch05
  72.47, // Ch05 -> Agents Hub
  83.23, // Agents -> Ecosystem Marquee
  91.00, // Marquee -> Finale
];

const CHAPTER_DIPS = [
  [9.1, 11.3],
  [25.8, 28.0],
  [43.0, 45.3],
  [57.3, 59.4],
  [70.4, 72.5],
];

const CLICK_TIMES = [4.35, 13.1, 16.5, 29.8, 35.4, 46.8, 61.8, 74.6, 83.4];

// Lush Nocturnal D-Dorian harmonic arc (Hz)
const CHORDS = [
  { start: -0.5, end: 4.5, freqs: [73.42, 110.0, 220.0, 329.63], weight: 0.68 },
  { start: 4.2, end: 11.4, freqs: [73.42, 110.0, 146.83, 174.61, 261.63, 329.63], weight: 0.88 },
  { start: 11.0, end: 26.2, freqs: [73.42, 110.0, 146.83, 220.0, 261.63, 329.63], weight: 0.94 },
  { start: 25.8, end: 43.5, freqs: [58.27, 116.54, 146.83, 174.61, 220.0, 293.66], weight: 1.0 },
  { start: 43.1, end: 57.7, freqs: [65.41, 130.81, 164.81, 196.0, 246.94, 293.66], weight: 1.0 },
  { start: 57.3, end: 70.8, freqs: [98.0, 146.83, 174.61, 220.0, 293.66, 349.23], weight: 0.95 },
  { start: 70.4, end: 83.4, freqs: [87.31, 130.81, 174.61, 220.0, 261.63, 329.63], weight: 0.96 },
  { start: 83.0, end: 91.2, freqs: [110.0, 164.81, 196.0, 261.63, 329.63, 392.0], weight: 1.04 },
  { start: 90.8, end: 100.8, freqs: [73.42, 110.0, 146.83, 220.0, 293.66, 329.63], weight: 0.92 },
];

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

function warmOsc(phase, harmonics = 5) {
  let sum = Math.sin(phase) * 0.72;
  for (let k = 2; k <= harmonics; k += 1) {
    sum += (Math.sin(phase * k) / k) * 0.28;
  }
  return sum;
}

function createSvf() {
  let low = 0;
  let band = 0;
  return (input, cutoffHz, q = 1.4) => {
    const f = Math.min(0.42, 2 * Math.sin((Math.PI * Math.max(40, cutoffHz)) / SAMPLE_RATE));
    const damp = 1 / Math.max(0.6, q);
    const high = input - low - damp * band;
    band += f * high;
    low += f * band;
    return { lp: low, bp: band, hp: high };
  };
}

function createReverbChannel(offset = 0) {
  const combLens = [1557 + offset, 1617 + offset, 1491 + offset, 1422 + offset];
  const combFeedback = 0.8;
  const combs = combLens.map((len) => ({
    buf: new Float32Array(len),
    idx: 0,
    damp: 0,
  }));

  const apLens = [225 + offset, 556 + offset];
  const allpasses = apLens.map((len) => ({
    buf: new Float32Array(len),
    idx: 0,
  }));

  return (input) => {
    let acc = 0;
    for (const c of combs) {
      const y = c.buf[c.idx];
      c.damp = y * 0.74 + c.damp * 0.26;
      c.buf[c.idx] = input + c.damp * combFeedback;
      c.idx = (c.idx + 1) % c.buf.length;
      acc += y;
    }
    let out = acc * 0.25;
    for (const ap of allpasses) {
      const bufVal = ap.buf[ap.idx];
      const y = -out + bufVal;
      ap.buf[ap.idx] = out + bufVal * 0.5;
      ap.idx = (ap.idx + 1) % ap.buf.length;
      out = y;
    }
    return out;
  };
}

function encodeWavStereo(left, right, sampleRate) {
  const numFrames = left.length;
  const dataSize = numFrames * 4;
  const buf = Buffer.alloc(44 + dataSize);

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
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), offset);
    buf.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }
  return buf;
}

async function main() {
  const dryL = new Float32Array(NUM_SAMPLES);
  const dryR = new Float32Array(NUM_SAMPLES);
  const wetFeedL = new Float32Array(NUM_SAMPLES);
  const wetFeedR = new Float32Array(NUM_SAMPLES);

  const rng = makeRng(20261203);
  const svfPadL = createSvf();
  const svfPadR = createSvf();
  const svfNoiseL = createSvf();
  const svfNoiseR = createSvf();
  const revL = createReverbChannel(0);
  const revR = createReverbChannel(31);

  const beatDur = 60 / 114;

  let p0 = 0;
  let p1 = 0;
  let p2 = 0;

  for (let i = 0; i < NUM_SAMPLES; i += 1) {
    const t = i / SAMPLE_RATE;

    const fadeIn = smoothstep(0.0, 0.45, t);
    const fadeOut = 1 - smoothstep(DURATION_SEC - 2.4, DURATION_SEC - 0.15, t);
    const masterEnv = fadeIn * fadeOut;

    const white = rng();
    p0 = 0.997 * p0 + white * 0.029;
    p1 = 0.985 * p1 + white * 0.032;
    p2 = 0.950 * p2 + white * 0.048;
    const pink = (p0 + p1 + p2 + white * 0.18) * 0.5;

    // Gentle groove breather during chapter interstitial cards
    let chapterDip = 1;
    for (const [ds, de] of CHAPTER_DIPS) {
      if (t >= ds && t <= de) {
        const dIn = smoothstep(ds, ds + 0.35, t);
        const dOut = 1 - smoothstep(de - 0.35, de, t);
        chapterDip = Math.min(chapterDip, 1 - 0.58 * dIn * dOut);
      }
    }

    // Dynamic SVF filter contour across 100s arc
    const cutoffHz =
      240 +
      460 * smoothstep(4.0, 12.0, t) +
      720 * smoothstep(27.0, 58.0, t) +
      520 * smoothstep(82.0, 90.0, t) * (1 - smoothstep(91.0, 96.5, t)) -
      380 * smoothstep(91.0, 98.5, t);

    // 1. Moonlight analog harmonic pad
    let padRawL = 0;
    let padRawR = 0;
    for (const chord of CHORDS) {
      const envIn = smoothstep(chord.start, chord.start + 0.9, t);
      const envOut = 1 - smoothstep(chord.end - 0.85, chord.end + 0.45, t);
      const env = envIn * envOut * chord.weight;
      if (env <= 0.0004) continue;

      let cl = 0;
      let cr = 0;
      for (let v = 0; v < chord.freqs.length; v += 1) {
        const f = chord.freqs[v];
        const det = (v % 2 === 0 ? 1 : -1) * 0.0022;
        const motion = 0.86 + 0.14 * Math.sin(2 * Math.PI * (0.09 + v * 0.024) * t + v);
        const gain = (v === 0 ? 0.185 : v <= 2 ? 0.082 : 0.038) * motion;
        cl += warmOsc(2 * Math.PI * f * (1 + det) * t, 4) * gain;
        cr += warmOsc(2 * Math.PI * f * (1 - det) * t, 4) * gain;
      }
      padRawL += cl * env;
      padRawR += cr * env;
    }

    const padFilteredL = svfPadL(padRawL, cutoffHz, 1.3).lp;
    const padFilteredR = svfPadR(padRawR, cutoffHz, 1.3).lp;

    let dl = padFilteredL * 0.56;
    let dr = padFilteredR * 0.56;
    let wl = padFilteredL * 0.38;
    let wr = padFilteredR * 0.38;

    // 2. Warm 114 BPM sub-kick & micro-hat groove (11.2s -> 91.0s)
    if (t >= 11.1 && t <= 91.1) {
      const pulseEnv =
        smoothstep(11.1, 12.2, t) * (1 - smoothstep(90.0, 91.0, t)) * chapterDip;
      const beatPos = (t - 11.23 + beatDur) % beatDur;
      if (beatPos < 0.17) {
        const kEnv = Math.exp(-beatPos * 23) * smoothstep(0, 0.004, beatPos);
        const kFreq = 44 + 54 * Math.exp(-beatPos * 40);
        const kick = Math.sin(2 * Math.PI * kFreq * beatPos) * kEnv * 0.22 * pulseEnv;
        dl += kick;
        dr += kick;
      }

      if (t >= 27.9 && t <= 90.6) {
        const hatWindow =
          smoothstep(27.9, 29.2, t) * (1 - smoothstep(89.6, 90.6, t)) * chapterDip;
        const halfBeat = beatDur * 0.5;
        const hatPos = (t + halfBeat * 0.5) % halfBeat;
        if (hatPos < 0.034) {
          const hEnv = Math.exp(-hatPos * 140) * smoothstep(0, 0.001, hatPos);
          const hat = svfNoiseL(pink, 6400, 1.8).hp * hEnv * 0.042 * hatWindow;
          dl += hat * 0.85;
          dr += hat * 1.15;
          wl += hat * 0.26;
          wr += hat * 0.26;
        }
      }
    }

    // 3. Crystalline arpeggio pulse during Swarm, Terminal, & Marquee
    const arpGainA =
      t >= 27.97 && t <= 57.5
        ? smoothstep(27.97, 29.5, t) * (1 - smoothstep(56.2, 57.5, t)) * chapterDip
        : 0;
    const arpGainB =
      t >= 83.23 && t <= 91.0
        ? smoothstep(83.23, 84.4, t) * (1 - smoothstep(90.0, 91.0, t))
        : 0;
    const arpWindow = Math.max(arpGainA, arpGainB);

    if (arpWindow > 0.001) {
      const stepDur = beatDur * 0.5;
      const stepIdx = Math.floor(t / stepDur);
      const stepPos = t % stepDur;
      if (stepPos < 0.19) {
        const scale = [293.66, 440.0, 523.25, 440.0, 329.63, 440.0, 587.33, 523.25];
        const f = scale[stepIdx % scale.length];
        const env = Math.exp(-stepPos * 18) * smoothstep(0, 0.004, stepPos);
        const pluck =
          (Math.sin(2 * Math.PI * f * stepPos) * 0.72 +
            Math.sin(2 * Math.PI * f * 2 * stepPos) * 0.16) *
          env *
          0.045 *
          arpWindow;
        const pan = stepIdx % 2 === 0 ? 0.62 : 0.38;
        dl += pluck * pan;
        dr += pluck * (1 - pan);
        wl += pluck * (1 - pan) * 0.85;
        wr += pluck * pan * 0.85;
      }
    }

    // 4. Cold Open light-blade convergence whoosh & sub impact at t = 4.35s
    {
      const dtBlade = t - 4.35;
      if (Math.abs(dtBlade) < 0.85) {
        const whoosh = Math.exp(-(dtBlade * dtBlade) / 0.09) * 0.24;
        const wL = svfNoiseL(pink, 900 + dtBlade * 650, 1.4).bp * whoosh;
        const wR = svfNoiseR(pink * 0.92, 960 + dtBlade * 650, 1.4).bp * whoosh;
        const subHit =
          dtBlade >= 0 && dtBlade < 0.45
            ? Math.sin(2 * Math.PI * (76 - dtBlade * 105) * dtBlade) * Math.exp(-dtBlade * 9) * 0.22
            : 0;
        dl += wL * 0.55 + subHit;
        dr += wR * 0.55 + subHit;
        wl += wL * 0.9;
        wr += wR * 0.9;
      }
    }

    // 5. Chapter transitions & subtle sub drops
    for (const tr of TRANSITION_TIMES) {
      const dt = t - tr;
      if (Math.abs(dt) < 0.48) {
        const swell = Math.exp(-(dt * dt) / 0.042) * 0.19;
        const airL = svfNoiseL(pink, 1300 + dt * 800, 1.5).bp * swell;
        const airR = svfNoiseR(pink * 0.9, 1380 + dt * 800, 1.5).bp * swell;
        const drop =
          dt >= 0 && dt < 0.25
            ? Math.sin(2 * Math.PI * (78 - dt * 135) * dt) * Math.exp(-dt * 14) * 0.14
            : 0;
        dl += airL * 0.5 + drop;
        dr += airR * 0.5 + drop;
        wl += airL * 0.85;
        wr += airR * 0.85;
      }
    }

    // 6. Tactile UI click cues
    for (const ct of CLICK_TIMES) {
      const dt = t - ct;
      if (dt >= 0 && dt < 0.045) {
        const env = Math.exp(-dt * 120) * smoothstep(0, 0.0014, dt);
        const click =
          (Math.sin(2 * Math.PI * 1480 * dt) * 0.48 + Math.sin(2 * Math.PI * 2960 * dt) * 0.2) *
          env *
          0.095;
        dl += click;
        dr += click;
        wl += click * 0.35;
        wr += click * 0.35;
      }
    }

    // 7. Terminal keystroke cadence during SceneCodeTerminal (50.1s -> 53.6s)
    if (t >= 50.1 && t <= 53.6) {
      const keyRate = 0.074;
      const kp = (t - 50.1) % keyRate;
      if (kp < 0.012) {
        const kEnv = Math.exp(-kp * 320);
        const keyTick = Math.sin(2 * Math.PI * 2120 * kp) * kEnv * 0.025;
        dl += keyTick;
        dr += keyTick;
      }
    }

    // 8. Finale calm luminous chime at t = 91.05s
    if (t >= 91.05 && t <= 99.6) {
      const dt = t - 91.05;
      const env = smoothstep(0, 0.18, dt) * Math.exp(-dt * 0.52);
      const chime =
        (Math.sin(2 * Math.PI * 587.33 * dt) * 0.4 +
          Math.sin(2 * Math.PI * 880.0 * dt) * 0.34 +
          Math.sin(2 * Math.PI * 1174.66 * dt) * 0.18) *
        env *
        0.095;
      dl += chime * 0.72;
      dr += chime * 0.72;
      wl += chime * 0.72;
      wr += chime * 0.72;
    }

    dryL[i] = dl * masterEnv;
    dryR[i] = dr * masterEnv;
    wetFeedL[i] = wl * masterEnv;
    wetFeedR[i] = wr * masterEnv;
  }

  const outL = new Float32Array(NUM_SAMPLES);
  const outR = new Float32Array(NUM_SAMPLES);
  let peak = 0.0001;

  for (let i = 0; i < NUM_SAMPLES; i += 1) {
    const rL = revL(wetFeedL[i]);
    const rR = revR(wetFeedR[i]);
    const mixL = Math.tanh((dryL[i] + rL * 0.34) * 1.15);
    const mixR = Math.tanh((dryR[i] + rR * 0.34) * 1.15);
    outL[i] = mixL;
    outR[i] = mixR;
    const ap = Math.max(Math.abs(mixL), Math.abs(mixR));
    if (ap > peak) peak = ap;
  }

  const targetGain = 0.89 / peak;
  for (let i = 0; i < NUM_SAMPLES; i += 1) {
    outL[i] *= targetGain;
    outR[i] *= targetGain;
  }

  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  const wav = encodeWavStereo(outL, outR, SAMPLE_RATE);
  await fs.writeFile(OUT_PATH, wav);
  console.log(
    `Generated moonlight score at ${OUT_PATH} (${(wav.length / 1024 / 1024).toFixed(2)} MB, ${DURATION_SEC}s, norm=${targetGain.toFixed(2)})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
