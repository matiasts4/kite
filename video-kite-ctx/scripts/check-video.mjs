#!/usr/bin/env node
/**
 * Runs HyperFrames `check` (headless layout, contrast, media, and motion audit)
 * with ffmpeg-static and ffprobe paths wired cleanly.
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

const env = {
  ...process.env,
  HYPERFRAMES_FFMPEG_PATH: ffmpegPath,
  HYPERFRAMES_FFPROBE_PATH: ffprobePath,
};

const res = spawnSync(
  process.execPath,
  [hfBin, 'check', VIDEO_ROOT, '--no-browser-gpu'],
  { cwd: VIDEO_ROOT, env, stdio: 'inherit', windowsHide: true },
);

process.exit(typeof res.status === 'number' ? res.status : 1);
