#!/usr/bin/env node
/**
 * Deterministic MP4 render via HyperFrames CLI (`hyperframes render`) +
 * FFprobe stream contract check + EBU R128 loudnorm loudness measurement +
 * full-file 24-bit PCM zero-clip scan + post-render spot-frame extraction.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');
const REMOTION_FFMPEG_DIR = path.join(
  REPO_ROOT,
  'video',
  'node_modules',
  '@remotion',
  'compositor-win32-x64-msvc',
);

let staticFfmpeg = null;
try {
  staticFfmpeg = require('ffmpeg-static');
} catch {
  staticFfmpeg = null;
}

const ffmpegPath =
  process.env.HYPERFRAMES_FFMPEG_PATH ||
  (staticFfmpeg && fs.existsSync(staticFfmpeg) ? staticFfmpeg : path.join(REMOTION_FFMPEG_DIR, 'ffmpeg.exe'));
const ffprobePath =
  process.env.HYPERFRAMES_FFPROBE_PATH || path.join(REMOTION_FFMPEG_DIR, 'ffprobe.exe');
const hfBin = path.join(VIDEO_ROOT, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');

const outDir = path.join(VIDEO_ROOT, 'out');
const spotDir = path.join(outDir, 'spot-frames');
fs.rmSync(spotDir, { recursive: true, force: true });
fs.mkdirSync(spotDir, { recursive: true });
const mp4Path = path.join(outDir, 'kite-ctx-launch.mp4');

const env = {
  ...process.env,
  HYPERFRAMES_FFMPEG_PATH: ffmpegPath,
  HYPERFRAMES_FFPROBE_PATH: ffprobePath,
};

console.log('Rendering kite-ctx v2 HyperFrames film (1920x1080 @ 30fps, 48.0s, quality=looks, 2 workers)...');
const renderRes = spawnSync(
  process.execPath,
  [
    hfBin,
    'render',
    VIDEO_ROOT,
    '--output',
    mp4Path,
    '--fps',
    '30',
    '--quality',
    'looks',
    '--workers',
    '2',
    '--no-browser-gpu',
  ],
  { cwd: VIDEO_ROOT, env, stdio: 'inherit', windowsHide: true },
);

if (renderRes.status !== 0) {
  process.exit(renderRes.status || 1);
}

console.log('\n1) Verifying MP4 stream metadata with ffprobe...');
const probeRes = spawnSync(
  ffprobePath,
  [
    '-v',
    'error',
    '-show_entries',
    'format=duration,size,bit_rate:stream=codec_type,codec_name,width,height,r_frame_rate,pix_fmt,sample_rate,channels',
    '-of',
    'json',
    mp4Path,
  ],
  { encoding: 'utf8', windowsHide: true },
);
if (probeRes.status !== 0) {
  console.error('ffprobe failed:', probeRes.stderr);
  process.exit(1);
}
console.log(probeRes.stdout.trim());

console.log('\n2) Measuring final MP4 EBU R128 loudness (loudnorm pass-1)...');
const lnRes = spawnSync(
  ffmpegPath,
  ['-hide_banner', '-i', mp4Path, '-af', 'loudnorm=I=-24:TP=-2:LRA=7:print_format=json', '-f', 'null', '-'],
  { encoding: 'utf8', windowsHide: true },
);
const lnMatch = (lnRes.stderr || '').match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
if (lnMatch) {
  const m = JSON.parse(lnMatch[0]);
  console.log(
    `Audio loudness: input_i=${m.input_i} LUFS | input_tp=${m.input_tp} dBTP | input_lra=${m.input_lra} LU`,
  );
} else {
  console.warn('Could not parse loudnorm JSON block from ffmpeg stderr');
}

console.log('\n3) Running full-file 24-bit PCM zero-clip scan...');
const tmpPcm = path.join(outDir, '_qa_pcm24_scan.wav');
try {
  const dec = spawnSync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp4Path, '-vn', '-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2', tmpPcm],
    { encoding: 'utf8', windowsHide: true },
  );
  if (dec.status !== 0) {
    throw new Error(`PCM decode failed: ${dec.stderr}`);
  }
  const buf = fs.readFileSync(tmpPcm);
  // Locate 'data' chunk in WAV header
  let offset = 12;
  let dataStart = 44;
  let dataLen = buf.length - 44;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const sz = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      dataStart = offset + 8;
      dataLen = Math.min(sz, buf.length - dataStart);
      break;
    }
    offset += 8 + sz + (sz % 2);
  }
  const max24 = 0x7fffff; // 8,388,607
  let maxAbs = 0;
  let clippedSamples = 0;
  let totalSamples = 0;
  for (let i = dataStart; i + 2 < dataStart + dataLen; i += 3) {
    let val = buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16);
    if (val & 0x800000) val -= 0x1000000;
    const a = Math.abs(val);
    if (a > maxAbs) maxAbs = a;
    if (a >= max24) clippedSamples += 1;
    totalSamples += 1;
  }
  const peakDbfs = maxAbs > 0 ? 20 * Math.log10(maxAbs / max24) : -Infinity;
  console.log(
    `PCM 24-bit scan: samples=${totalSamples} | peak=${peakDbfs.toFixed(2)} dBFS | clipped=${clippedSamples}`,
  );
  if (clippedSamples > 0) {
    console.error(`ERROR: Detected ${clippedSamples} clipped samples in final MP4!`);
    process.exitCode = 1;
  }
} finally {
  fs.rmSync(tmpPcm, { force: true });
}

console.log('\n4) Extracting post-render MP4 spot frames for visual QA...');
const spotTimes = [
  ['act1-drain', '6.2'],
  ['act1-thesis', '9.0'],
  ['act2-setup', '15.5'],
  ['act3-ccr-open', '22.8'],
  ['act3-race-win', '29.5'],
  ['act4-proof', '37.0'],
  ['act5-outro', '45.2'],
  ['act5-fade', '47.8'],
];
for (const [label, sec] of spotTimes) {
  const targetPng = path.join(spotDir, `${label}.png`);
  spawnSync(
    ffmpegPath,
    ['-y', '-ss', sec, '-i', mp4Path, '-frames:v', '1', '-q:v', '2', targetPng],
    { stdio: 'ignore', windowsHide: true },
  );
}
console.log(`Done! MP4 -> ${mp4Path} | Spot frames -> ${spotDir}`);
