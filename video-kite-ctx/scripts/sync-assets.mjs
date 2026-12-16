#!/usr/bin/env node
/**
 * Syncs local offline fonts, GSAP runtime, Kite/host logos, studio audio cues,
 * and REAL verified benchmark metrics (`scripts/benchmarks/kite-ctx-compare/results/latest.json`)
 * into `video-kite-ctx/assets/` so HyperFrames renders 100% deterministically offline.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(VIDEO_ROOT, '..');
const ASSETS = path.join(VIDEO_ROOT, 'assets');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyIfExists(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`Required asset missing: ${src}`);
  }
  ensureDir(path.dirname(dst));
  fs.copyFileSync(src, dst);
}

function main() {
  ensureDir(path.join(ASSETS, 'fonts'));
  ensureDir(path.join(ASSETS, 'logos'));
  ensureDir(path.join(ASSETS, 'audio'));

  // 1. Offline GSAP 3.15
  copyIfExists(
    path.join(VIDEO_ROOT, 'node_modules', 'gsap', 'dist', 'gsap.min.js'),
    path.join(ASSETS, 'gsap.min.js'),
  );

  // 2. Offline Geist Variable + JetBrains Mono fonts
  const geistDir = path.join(REPO_ROOT, 'video', 'node_modules', '@fontsource-variable', 'geist', 'files');
  const jbDir = path.join(REPO_ROOT, 'video', 'node_modules', '@fontsource', 'jetbrains-mono', 'files');
  copyIfExists(
    path.join(geistDir, 'geist-latin-wght-normal.woff2'),
    path.join(ASSETS, 'fonts', 'geist-latin-wght-normal.woff2'),
  );
  copyIfExists(
    path.join(jbDir, 'jetbrains-mono-latin-400-normal.woff2'),
    path.join(ASSETS, 'fonts', 'jetbrains-mono-latin-400-normal.woff2'),
  );
  copyIfExists(
    path.join(jbDir, 'jetbrains-mono-latin-600-normal.woff2'),
    path.join(ASSETS, 'fonts', 'jetbrains-mono-latin-600-normal.woff2'),
  );

  // 3. Brand icon + host logos
  const brandSrc = path.join(REPO_ROOT, 'video', 'public', 'brand');
  copyIfExists(path.join(brandSrc, 'kite-icon-512.png'), path.join(ASSETS, 'logos', 'kite-icon-512.png'));
  for (const logo of [
    'agent-claude.png',
    'agent-codex-onDark.png',
    'agent-cursor-onDark.png',
    'agent-copilot-onDark.png',
    'agent-gemini-onDark.png',
    'agent-grok-onDark.png',
    'agent-antigravity.png',
  ]) {
    copyIfExists(path.join(brandSrc, 'logos', logo), path.join(ASSETS, 'logos', logo));
  }

  // 4. Tactile mechanical Foley SFX (paired with dedicated calm ambient-bed-v2.wav)
  const audioSrc = path.join(REPO_ROOT, 'video', 'public', 'audio');
  for (const sfx of [
    'air-wipe.wav',
    'chime-resolve.wav',
    'pill-detent.wav',
    'sub-impact.wav',
    'click-1.wav',
    'click-2.wav',
    'click-3.wav',
    'key-1.wav',
    'key-2.wav',
    'key-3.wav',
    'key-4.wav',
  ]) {
    copyIfExists(path.join(audioSrc, 'sfx', sfx), path.join(ASSETS, 'audio', sfx));
  }

  // 5. Real verified benchmark JSON -> JS module consumed by index.html
  const benchJsonPath = path.join(
    REPO_ROOT,
    'scripts',
    'benchmarks',
    'kite-ctx-compare',
    'results',
    'latest.json',
  );
  if (fs.existsSync(benchJsonPath)) {
    const raw = JSON.parse(fs.readFileSync(benchJsonPath, 'utf8'));
    const jsPayload = `// Auto-generated from scripts/benchmarks/kite-ctx-compare/results/latest.json — DO NOT HAND-EDIT\nwindow.__KITE_CTX_BENCH__ = ${JSON.stringify(raw, null, 2)};\n`;
    fs.writeFileSync(path.join(ASSETS, 'benchmark-data.js'), jsPayload, 'utf8');
    console.log(`Synced assets + real benchmark data (${raw.trials} trials, 0 fabricated metrics) -> ${ASSETS}`);
  } else {
    console.log(`Synced static assets -> ${ASSETS} (benchmark latest.json not generated yet)`);
  }
}

main();
