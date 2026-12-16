#!/usr/bin/env node
/**
 * Runs HyperFrames `snapshot` against `video-kite-ctx/index.html` to capture keyframe
 * PNGs for every scene so visual QA inspects every beat before final MP4 render.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');
const FFMPEG_DIR = path.join(
  REPO_ROOT,
  'video',
  'node_modules',
  '@remotion',
  'compositor-win32-x64-msvc',
);

const hfBin = path.join(VIDEO_ROOT, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');
const outDir = path.join(VIDEO_ROOT, 'out', 'stills');
fs.mkdirSync(outDir, { recursive: true });

// Capture 1 settled hero frame per scene + cut check (5 scenes across 45s timeline)
const timestamps = '3.5,11.5,20.5,29.5,37.5,42.8';
const env = {
  ...process.env,
  HYPERFRAMES_FFMPEG_PATH: process.env.HYPERFRAMES_FFMPEG_PATH || path.join(FFMPEG_DIR, 'ffmpeg.exe'),
  HYPERFRAMES_FFPROBE_PATH: process.env.HYPERFRAMES_FFPROBE_PATH || path.join(FFMPEG_DIR, 'ffprobe.exe'),
};

const res = spawnSync(
  process.execPath,
  [hfBin, 'snapshot', VIDEO_ROOT, '--at', timestamps, '--out', outDir, '--no-browser-gpu'],
  { cwd: VIDEO_ROOT, env, stdio: 'inherit', windowsHide: true },
);

process.exit(typeof res.status === 'number' ? res.status : 1);
