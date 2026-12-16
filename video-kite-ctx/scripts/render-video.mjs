#!/usr/bin/env node
/**
 * Deterministic MP4 render via HyperFrames CLI (`hyperframes render`) + FFprobe verification
 * and post-render spot-frame extraction for visual QA.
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
fs.mkdirSync(spotDir, { recursive: true });
const mp4Path = path.join(outDir, 'kite-ctx-launch.mp4');

const env = {
  ...process.env,
  HYPERFRAMES_FFMPEG_PATH: ffmpegPath,
  HYPERFRAMES_FFPROBE_PATH: ffprobePath,
};

console.log('Rendering kite-ctx HyperFrames film (1920x1080 @ 30fps, quality=looks, 2 workers)...');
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

console.log('\nVerifying MP4 stream metadata with ffprobe...');
const probeRes = spawnSync(
  ffprobePath,
  [
    '-v',
    'error',
    '-show_entries',
    'format=duration,size,bit_rate:stream=codec_name,width,height,r_frame_rate,pix_fmt',
    '-of',
    'json',
    mp4Path,
  ],
  { encoding: 'utf8', windowsHide: true },
);
if (probeRes.status === 0) {
  console.log(probeRes.stdout.trim());
}

console.log('\nExtracting post-render MP4 spot frames for visual verification...');
const spotTimes = [
  ['s1-tax', '3.5'],
  ['s2-delivery', '11.5'],
  ['s3-engine', '20.5'],
  ['s4-bench', '29.5'],
  ['s5-compare', '37.5'],
  ['s6-install', '42.8'],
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
