#!/usr/bin/env node
/**
 * Runs HyperFrames `snapshot` against `video-kite-ctx/index.html` to capture keyframe
 * PNGs + contact sheet across all 5 modular acts before final MP4 render.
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

const outDir = path.join(VIDEO_ROOT, 'out', 'stills');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 8 key beats across 48.0s (Act 1 typing/drain/thesis, Act 2 setup, Act 3 CCR drawer/finish, Act 4 proof, Act 5 outro)
const timestamps = '1.6,6.2,9.0,15.5,22.8,29.5,37.0,45.2';
const env = {
  ...process.env,
  HYPERFRAMES_FFMPEG_PATH: ffmpegPath,
  HYPERFRAMES_FFPROBE_PATH: ffprobePath,
};

const res = spawnSync(
  process.execPath,
  [hfBin, 'snapshot', VIDEO_ROOT, '--at', timestamps, '--out', outDir, '--no-browser-gpu'],
  { cwd: VIDEO_ROOT, env, stdio: 'inherit', windowsHide: true },
);

process.exit(typeof res.status === 'number' ? res.status : 1);
