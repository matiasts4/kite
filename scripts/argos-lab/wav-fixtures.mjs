import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const DEFAULT_SAMPLE_RATE = 16000;

/**
 * Encodes signed 16-bit mono PCM segments into a valid RIFF/WAVE Buffer.
 * Segments: Array of { durationMs, amplitude, freqHz?, modFreqHz? }.
 */
export function buildPcm16MonoWavBuffer({
  sampleRate = DEFAULT_SAMPLE_RATE,
  segments = [{ durationMs: 400, amplitude: 0.35, freqHz: 440 }],
} = {}) {
  const sampleChunks = [];
  let totalSamples = 0;

  for (const seg of segments) {
    const count = Math.max(1, Math.round((seg.durationMs / 1000) * sampleRate));
    const samples = new Int16Array(count);
    const amp = Math.max(0, Math.min(0.95, seg.amplitude ?? 0));
    const freq = seg.freqHz ?? 440;
    const modFreq = seg.modFreqHz ?? 0;

    for (let i = 0; i < count; i++) {
      if (amp <= 0) {
        samples[i] = 0;
        continue;
      }
      const t = i / sampleRate;
      const carrier =
        0.72 * Math.sin(2 * Math.PI * freq * t) +
        0.28 * Math.sin(2 * Math.PI * (freq * 1.95) * t);
      const envelope =
        modFreq > 0 ? 0.65 + 0.35 * Math.sin(2 * Math.PI * modFreq * t) : 1;
      const val = Math.max(-1, Math.min(1, carrier * amp * envelope));
      samples[i] = val < 0 ? Math.round(val * 0x8000) : Math.round(val * 0x7fff);
    }

    sampleChunks.push(samples);
    totalSamples += count;
  }

  const dataBytes = totalSamples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (const chunk of sampleChunks) {
    Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).copy(buffer, offset);
    offset += chunk.byteLength;
  }

  return buffer;
}

/**
 * Generates valid WAV bytes suitable for ElevenLabs HTTP mock responses and Chromium AudioContext.decodeAudioData.
 */
export function createToneWavBuffer(durationMs = 360, freqHz = 440, sampleRate = 24000) {
  return buildPcm16MonoWavBuffer({
    sampleRate,
    segments: [
      { durationMs: 25, amplitude: 0.05, freqHz },
      { durationMs: Math.max(80, durationMs - 50), amplitude: 0.32, freqHz, modFreqHz: 5 },
      { durationMs: 25, amplitude: 0.05, freqHz },
    ],
  });
}

/**
 * Writes standard deterministic 16kHz PCM16 mono WAV fixtures into `targetDir`
 * and returns a map of fixture paths + durations.
 */
export function generateVoiceFixtures(targetDir) {
  const dir = targetDir || fs.mkdtempSync(path.join(os.tmpdir(), 'kite-argos-wav-'));
  fs.mkdirSync(dir, { recursive: true });

  const specs = {
    shortCommand: {
      filename: 'speech-440hz-1.2s.wav',
      segments: [
        { durationMs: 250, amplitude: 0 },
        { durationMs: 1200, amplitude: 0.36, freqHz: 440, modFreqHz: 4 },
        { durationMs: 900, amplitude: 0 },
      ],
    },
    openClausePause: {
      filename: 'open-clause-pause.wav',
      segments: [
        { durationMs: 200, amplitude: 0 },
        { durationMs: 550, amplitude: 0.34, freqHz: 420, modFreqHz: 3 },
        { durationMs: 350, amplitude: 0 },
        { durationMs: 650, amplitude: 0.35, freqHz: 460, modFreqHz: 4 },
        { durationMs: 900, amplitude: 0 },
      ],
    },
    bargeInBurst: {
      filename: 'barge-in-burst-600ms.wav',
      segments: [
        { durationMs: 40, amplitude: 0.15, freqHz: 520 },
        { durationMs: 560, amplitude: 0.48, freqHz: 520, modFreqHz: 6 },
        { durationMs: 150, amplitude: 0 },
      ],
    },
    ambientNoise: {
      filename: 'ambient-noise-1s.wav',
      segments: [{ durationMs: 1000, amplitude: 0.0025, freqHz: 180 }],
    },
  };

  const out = { dir, files: {} };
  for (const [key, spec] of Object.entries(specs)) {
    const filePath = path.join(dir, spec.filename);
    const wav = buildPcm16MonoWavBuffer({ sampleRate: DEFAULT_SAMPLE_RATE, segments: spec.segments });
    fs.writeFileSync(filePath, wav);
    const durationMs = spec.segments.reduce((sum, s) => sum + s.durationMs, 0);
    out.files[key] = { path: filePath, byteLength: wav.byteLength, durationMs };
  }

  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outIdx = process.argv.indexOf('--out');
  const targetDir =
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(process.argv[outIdx + 1])
      : path.resolve(process.cwd(), 'test-results', 'argos-lab', 'fixtures');
  const manifest = generateVoiceFixtures(targetDir);
  console.log(JSON.stringify(manifest, null, 2));
}
