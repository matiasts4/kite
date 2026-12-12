#!/usr/bin/env node
/**
 * Bake Kite's bespoke PixelFX modules (authored in `.kite/tools/pixelfx/src/fx/kite/`)
 * into ultra-compact 1-row horizontal transparent PNG sprite strips under `public/assets/pixelfx/`
 * with optional separate `back` + `front` depth layers for GPU-composited CSS `steps()` playback
 * (0 JS requestAnimationFrame loops, 0 Canvas 2D putImageData, 0 WebGL contexts).
 *
 * Usage: node scripts/pixelfx/bake-kite-pixelfx.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');
const OUT_DIR = path.join(REPO_ROOT, 'public/assets/pixelfx');
const MANIFEST_OUT = path.join(REPO_ROOT, 'src/lib/pixelfx/kitePixelFxManifest.generated.ts');

const coreUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'src/core/index.js')).href;
const pngUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'tools/lib/png.mjs')).href;
const fxlibUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'tools/lib/fxlib.mjs')).href;

const { createFrame, clearFrame, createFx, composite } = await import(coreUrl);
const { encodePNG } = await import(pngUrl);
const { loadEffect, edgeFade } = await import(fxlibUrl);

/**
 * Curated Kite PixelFX strips to bake at build time.
 * Every strip is a 1-row horizontal PNG (width = w * frames, height = h) so
 * GPU compositor `transform: translate3d(-100%, 0, 0)` + `steps(frames, end)` plays at ~0% CPU.
 */
const BAKE_JOBS = [
  {
    id: 'argos-listening',
    fxId: 'kite/argos-pulse',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#081624', '#0d2d45', '#145374', '#1d84b5', '#2ed1fa', '#9be9ff', '#e6fbff', '#ffffff'],
      seed: 7,
    },
  },
  {
    id: 'pack-working',
    fxId: 'kite/argos-pulse',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#0a1930', '#123161', '#1d529e', '#2f7be0', '#6badff', '#b0d5ff', '#e8f3ff', '#ffffff'],
      seed: 13,
    },
  },
  {
    id: 'argos-thinking',
    fxId: 'kite/argos-think',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#160a2e', '#2e1561', '#5026a3', '#7c47e0', '#a37aff', '#ccb8ff', '#efe8ff', '#ffffff'],
      seed: 19,
    },
  },
  {
    id: 'argos-speaking',
    fxId: 'kite/argos-voice',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#05241b', '#0b4d3a', '#148062', '#22b88f', '#38e0bd', '#99f5df', '#e4fff8', '#ffffff'],
      seed: 31,
    },
  },
  {
    id: 'pack-alert',
    fxId: 'kite/pack-alert',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#2b1804', '#613808', '#a36210', '#d99024', '#f2b852', '#ffdc94', '#fff3d4', '#ffffff'],
      seed: 11,
    },
  },
  {
    id: 'pack-complete',
    fxId: 'kite/pack-complete',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#062418', '#0c5236', '#148759', '#1ec280', '#34f5a8', '#96fbd3', '#e2fff4', '#ffffff'],
      seed: 42,
    },
  },
  {
    id: 'pack-glitch',
    fxId: 'kite/pack-glitch',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#2b070e', '#631120', '#a61c34', '#df304c', '#fb7185', '#fda4af', '#ffe4e8', '#ffffff'],
      cyan: ['#0a2f3a', '#167a94', '#38e8ff'],
      seed: 67,
    },
  },
  {
    id: 'pack-warp',
    fxId: 'kite/pack-warp',
    fps: 12,
    splitDepth: true,
    options: {
      palette: ['#091a2e', '#123863', '#1e63a8', '#3598eb', '#67e8f9', '#bdf6ff', '#ecfeff', '#ffffff'],
      seed: 88,
    },
  },
  {
    id: 'pack-idle',
    fxId: 'kite/pack-idle',
    fps: 8,
    splitDepth: true,
    options: {
      palette: ['#101828', '#1d2939', '#344054', '#475467', '#667085', '#98a2b3', '#d0d5dd', '#f2f4f7'],
      seed: 5,
    },
  },
];

function packHorizontalStrip(frames, w, h) {
  const totalW = w * frames.length;
  const rgba = new Uint8ClampedArray(totalW * h * 4);
  for (let i = 0; i < frames.length; i += 1) {
    const src = frames[i];
    const xOff = i * w;
    for (let y = 0; y < h; y += 1) {
      const dstRow = (y * totalW + xOff) * 4;
      const srcRow = y * w * 4;
      rgba.set(src.subarray(srcRow, srcRow + w * 4), dstRow);
    }
  }
  return encodePNG(totalW, h, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(MANIFEST_OUT), { recursive: true });

const manifestEntries = {};
let totalBytes = 0;

for (const job of BAKE_JOBS) {
  const fx = await loadEffect(job.fxId);
  const [w, h] = fx.meta.size;
  const [ox, oy] = fx.meta.origin;
  const fps = job.fps ?? fx.meta.fps;
  const n = Math.max(1, Math.round(fx.meta.duration * fps));
  const inst = createFx(fx.mod, { x: ox, y: oy, ...job.options });
  const bufBack = createFrame(w, h);
  const bufFront = createFrame(w, h);
  const backFrames = [];
  const frontFrames = [];

  for (let i = 0; i < n; i += 1) {
    if (i > 0) inst.update(1 / fps);
    clearFrame(bufBack);
    clearFrame(bufFront);

    if (job.splitDepth) {
      inst.draw(bufBack, 'back');
      inst.draw(bufFront, 'front');
      edgeFade(bufBack, 4);
      edgeFade(bufFront, 4);
      backFrames.push(composite(bufBack, new Uint8ClampedArray(w * h * 4), null));
      frontFrames.push(composite(bufFront, new Uint8ClampedArray(w * h * 4), null));
    } else {
      inst.draw(bufFront);
      edgeFade(bufFront, 4);
      frontFrames.push(composite(bufFront, new Uint8ClampedArray(w * h * 4), null));
    }
  }

  const frontFile = `${job.id}-front.png`;
  const frontPng = packHorizontalStrip(frontFrames, w, h);
  fs.writeFileSync(path.join(OUT_DIR, frontFile), frontPng);
  totalBytes += frontPng.length;

  let backFile = null;
  let backBytes = 0;
  if (job.splitDepth) {
    backFile = `${job.id}-back.png`;
    const backPng = packHorizontalStrip(backFrames, w, h);
    fs.writeFileSync(path.join(OUT_DIR, backFile), backPng);
    backBytes = backPng.length;
    totalBytes += backBytes;
  }

  manifestEntries[job.id] = {
    id: job.id,
    sourceFx: job.fxId,
    width: w,
    height: h,
    frames: n,
    fps,
    durationMs: Math.round((n / fps) * 1000),
    loop: Boolean(fx.meta.loop),
    frontSrc: `/assets/pixelfx/${frontFile}`,
    backSrc: backFile ? `/assets/pixelfx/${backFile}` : null,
    bytes: frontPng.length + backBytes,
  };

  console.log(
    `baked ${job.id.padEnd(16)} ${n}f @ ${fps}fps  ${w}x${h}  front=${(frontPng.length / 1024).toFixed(1)}KB` +
      (backFile ? ` back=${(backBytes / 1024).toFixed(1)}KB` : ''),
  );
}

const tsSource = `// Auto-generated by scripts/pixelfx/bake-kite-pixelfx.mjs — do not edit manually.

export type KitePixelFxId =
${Object.keys(manifestEntries)
  .map((k) => `  | '${k}'`)
  .join('\n')};

export interface KitePixelFxEntry {
  readonly id: KitePixelFxId;
  readonly sourceFx: string;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly loop: boolean;
  readonly frontSrc: string;
  readonly backSrc: string | null;
  readonly bytes: number;
}

export const KITE_PIXELFX_MANIFEST: Record<KitePixelFxId, KitePixelFxEntry> = ${JSON.stringify(
  manifestEntries,
  null,
  2,
)} as const;

export const KITE_PIXELFX_TOTAL_BYTES = ${totalBytes};
`;

fs.writeFileSync(MANIFEST_OUT, tsSource, 'utf-8');
console.log(`\nTotal baked Kite PixelFX assets: ${(totalBytes / 1024).toFixed(1)} KB across ${BAKE_JOBS.length} effects.`);
