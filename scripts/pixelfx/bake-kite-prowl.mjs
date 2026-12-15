#!/usr/bin/env node
/**
 * Kite "Pack · Side Prowl" V4 — Sculpted 64x48 Quadruped Wolves & Hounds baked with pixelfx.
 *
 * Architecture & Craft:
 * - Studio-grade 64x48 (exact 4:3) side-profile quadrupeds across 7 canonical Pack breeds
 *   (coordinator/Argos Lead, alpha/Timber Wolf, tracker/Sighthound, hunter/Doberman,
 *   sentinel/Belgian Shepherd, arctic/Arctic Wolf, watcher/Nocturnal Wolf).
 * - Grounded paws at y = 43, silhouette spanning x = 8..56 with true 3-segment canine limb
 *   articulation (hip->stifle->hock->paw and shoulder->elbow->carpus->paw), arched neck,
 *   defined forehead stop/muzzle/jaw, layered chest ruff, and breed-specific anatomy.
 * - 6 expressive 8-frame states @ 10fps:
 *   working (rotary gallop + spine flex + paw-strike dust), waiting (dignified watch + breath
 *   + ear twitch + blink), needs_you (low hunting stalk / alert point), done (bouncy proud
 *   trot + raised plumed tail + happy ^ eye), issue (bristled hackles + crouch + snarl fang +
 *   crimson x eye + 1px tremor), retired (cozy curled sleeper grounded at y = 43).
 * - Baked via pixelfx two-buffer pipeline for 0-rAF GPU compositor steps(8, end) playback.
 *
 * Usage: node scripts/pixelfx/bake-kite-prowl.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');
const OUT_DIR = path.join(REPO_ROOT, 'public/assets/pixelfx/prowl');
const MANIFEST_OUT = path.join(REPO_ROOT, 'src/lib/pixelfx/kiteProwlManifest.generated.ts');
const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/prowl-v4-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/prowl-v4-light.png');
const PREVIEW_STRIDE = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/prowl-v4-stride.png');
const PREVIEW_SIZES = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/prowl-v4-sizes.png');

const coreUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'src/core/index.js')).href;
const pngUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'tools/lib/png.mjs')).href;
const { createFrame, clearFrame, composite, painterFor, hex } = await import(coreUrl);
const { encodePNG } = await import(pngUrl);

const W = 64;
const H = 48;
const GROUND_Y = 43;
const FRAMES = 8;
const FPS = 10;
const SPECIAL_FRAMES = 12;
const SPECIAL_FPS = 12;

const SPECIAL_META = {
  coordinator: { name: 'Cobalt Howl', accent: '#38bdf8' },
  alpha: { name: 'Lunar Surge', accent: '#f59e0b' },
  tracker: { name: 'Sonic Dash', accent: '#22d3ee' },
  hunter: { name: 'Shadow Fang', accent: '#a855f7' },
  sentinel: { name: 'Aegis Roar', accent: '#10b981' },
  arctic: { name: 'Frost Nova', accent: '#60a5fa' },
  watcher: { name: 'Starlight Gaze', accent: '#818cf8' },
};

const ARCHETYPES = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
];

const STATES = ['working', 'waiting', 'needs_you', 'done', 'issue', 'retired'];

/**
 * 7 Distinct Breeds — Exact palette & silhouette parity with The Pack V4:
 * O/o: outer outline (deep / top-lit rim)
 * H/L/M/D/X: coat ramp (specular highlight -> light -> mid -> deep -> shadow)
 * S/s: secondary saddle/mask accent (timber wolf dark saddle, shepherd black mask, etc.)
 * R/r: ruff / belly / pale undercoat (bright / shaded)
 * C/c: collar / crest / mantle / band accent (bright / deep)
 * I/i: inner ear (shadow / warm inner)
 * N/n: nose (jet / wet sheen)
 * E/e: eye iris (bright / deep)
 * T/t: tan points / secondary trim (bright / deep)
 */
const BREED_SPECS = {
  coordinator: {
    // Argos Lead: obsidian-cobalt coat, royal-gold collar/crest & fluttering mini-mantle, cyan eye
    pal: {
      O: '#060812',
      o: '#1d284a',
      H: '#a8c6ff',
      L: '#5672ad',
      M: '#2d3f6e',
      D: '#1a2442',
      X: '#0e1326',
      S: '#141d38',
      s: '#0b1021',
      R: '#d8e6fc',
      r: '#7d94bd',
      C: '#ffd166',
      c: '#b07616',
      I: '#212b4a',
      i: '#4a5f94',
      N: '#0a0d17',
      n: '#92add9',
      E: '#38e8ff',
      e: '#0c84b8',
      T: '#f7c44f',
      t: '#9c6511',
    },
    build: 'noble',
    earStyle: 'noble',
    tailStyle: 'plume',
    hasGoldCollar: true,
    hasMantle: true,
    hasBackSaddle: false,
    hasBlackMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
    darkSocketEye: false,
  },
  alpha: {
    // Timber Wolf: silver-grey & cream ruff, dark back saddle, amber eye, plush tail
    pal: {
      O: '#090b12',
      o: '#2c3342',
      H: '#dce2ed',
      L: '#9ea8ba',
      M: '#687387',
      D: '#404859',
      X: '#222733',
      S: '#2b313d',
      s: '#191d26',
      R: '#f5edde',
      r: '#c4b7a0',
      C: '#8b96a8',
      c: '#4d576b',
      I: '#4a3d42',
      i: '#8f7a7c',
      N: '#11141c',
      n: '#a8b2c2',
      E: '#ffb82e',
      e: '#b86509',
      T: '#e8dec8',
      t: '#a39782',
    },
    build: 'wolf',
    earStyle: 'wolf',
    tailStyle: 'bushy',
    hasGoldCollar: false,
    hasMantle: false,
    hasBackSaddle: true,
    hasBlackMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
    darkSocketEye: false,
  },
  tracker: {
    // Sighthound: lean aerodynamic silver/pearl body, deep chest tuck, folded rose ears, cyan tracking band
    pal: {
      O: '#070b14',
      o: '#28364d',
      H: '#edf6fc',
      L: '#b8cde0',
      M: '#7c94ad',
      D: '#4c6078',
      X: '#263445',
      S: '#5f768f',
      s: '#3b4c61',
      R: '#f2f9fd',
      r: '#a3bad1',
      C: '#22e3ff',
      c: '#0c7c99',
      I: '#4d414c',
      i: '#8c7885',
      N: '#0f1624',
      n: '#bdd5eb',
      E: '#22f0ff',
      e: '#0891b2',
      T: '#d0e2f0',
      t: '#849cb3',
    },
    build: 'hound',
    earStyle: 'folded',
    tailStyle: 'whip',
    hasGoldCollar: false,
    hasMantle: false,
    hasBackSaddle: false,
    hasBlackMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
    darkSocketEye: false,
  },
  hunter: {
    // Doberman: sleek jet-black muscular body, sharp rust-tan legs/muzzle/eyebrow point, tall cropped ears, violet eye
    pal: {
      O: '#06050a',
      o: '#282433',
      H: '#7f7894',
      L: '#4c475e',
      M: '#2d2a3b',
      D: '#1a1824',
      X: '#0e0c14',
      S: '#1f1c29',
      s: '#110f17',
      R: '#e0904a',
      r: '#9e5824',
      C: '#c77734',
      c: '#733c14',
      I: '#3d282c',
      i: '#7a5151',
      N: '#0a080f',
      n: '#918ba6',
      E: '#c28aff',
      e: '#6f38d4',
      T: '#e8964d',
      t: '#964f1c',
    },
    build: 'doberman',
    earStyle: 'cropped',
    tailStyle: 'docked',
    hasGoldCollar: false,
    hasMantle: false,
    hasBackSaddle: false,
    hasBlackMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: true,
    darkSocketEye: false,
  },
  sentinel: {
    // Belgian Shepherd: broad sturdy sable/charcoal build, black facial mask, thick ruff, emerald eye
    pal: {
      O: '#070a09',
      o: '#28302c',
      H: '#cfb48c',
      L: '#a68b65',
      M: '#6e5e4b',
      D: '#383632',
      X: '#191c1a',
      S: '#252624',
      s: '#121413',
      R: '#e3c698',
      r: '#a3865d',
      C: '#34e8a4',
      c: '#0e7854',
      I: '#3d3330',
      i: '#7a685e',
      N: '#0c100e',
      n: '#88948e',
      E: '#24f0a2',
      e: '#0a8a58',
      T: '#d6b88b',
      t: '#8c714c',
    },
    build: 'shepherd',
    earStyle: 'shepherd',
    tailStyle: 'bushy',
    hasGoldCollar: false,
    hasMantle: false,
    hasBackSaddle: true,
    hasBlackMask: true,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
    darkSocketEye: false,
  },
  arctic: {
    // Arctic Wolf: fluffy snow-white & glacier-blue coat, thick bushy tail, dark-socket sky-blue eye
    pal: {
      O: '#132036',
      o: '#3b5278',
      H: '#ffffff',
      L: '#eef5fd',
      M: '#c4daf2',
      D: '#84a5cf',
      X: '#4d6b96',
      S: '#d5e6f7',
      s: '#9ab7db',
      R: '#ffffff',
      r: '#cfe2f7',
      C: '#5cb8ff',
      c: '#2563eb',
      I: '#6c8ab5',
      i: '#b2cef0',
      N: '#141e30',
      n: '#cfe2f7',
      E: '#38ccff',
      e: '#1663cc',
      T: '#f5faff',
      t: '#aec9e8',
    },
    build: 'arctic',
    earStyle: 'fluffy',
    tailStyle: 'fluffy',
    hasGoldCollar: false,
    hasMantle: false,
    hasBackSaddle: false,
    hasBlackMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
    darkSocketEye: true,
  },
  watcher: {
    // Nocturnal Wolf: deep midnight-indigo coat kissed by crisp moon-silver rim, crescent brow & golden vigilant eye
    pal: {
      O: '#05060f',
      o: '#1f2847',
      H: '#8ea6d4',
      L: '#4e618c',
      M: '#283354',
      D: '#171e36',
      X: '#0c1021',
      S: '#12172b',
      s: '#080b17',
      R: '#c9daf5',
      r: '#5a6b91',
      C: '#ffb838',
      c: '#995c0f',
      I: '#1f2642',
      i: '#4e5b82',
      N: '#0a0c17',
      n: '#c5d4f0',
      E: '#ffc43d',
      e: '#c4680a',
      T: '#eef5ff',
      t: '#8da4d1',
    },
    build: 'wolf',
    earStyle: 'vigil',
    tailStyle: 'bushy',
    hasGoldCollar: false,
    hasMantle: false,
    hasBackSaddle: false,
    hasBlackMask: false,
    hasMoonRim: true,
    hasCrescentBrow: true,
    isDoberman: false,
    darkSocketEye: false,
  },
};

const STATE_MODIFIERS = {
  working: { eyeHex: null, eyeDeep: null, glowHex: null, dim: 1.0, glowK: 0.2 },
  waiting: { eyeHex: '#94a3b8', eyeDeep: '#475569', glowHex: '#64748b', dim: 0.95, glowK: 0.05 },
  needs_you: { eyeHex: '#ffd24a', eyeDeep: '#d97706', glowHex: '#fbbf24', dim: 1.0, glowK: 0.3 },
  done: { eyeHex: '#42f5ad', eyeDeep: '#059669', glowHex: '#34f5a8', dim: 1.0, glowK: 0.24 },
  issue: { eyeHex: '#ff5c7c', eyeDeep: '#be123c', glowHex: '#fb7185', dim: 0.96, glowK: 0.28 },
  retired: { eyeHex: '#64748b', eyeDeep: '#334155', glowHex: '#475569', dim: 0.74, glowK: 0.0 },
};

function adjustColor(hexStr, dimFactor, isRetired) {
  if (dimFactor >= 0.99 && !isRetired) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (isRetired) {
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.5 + l * 0.5) * dimFactor);
    g = Math.round((g * 0.5 + l * 0.5) * dimFactor);
    b = Math.round((b * 0.58 + l * 0.42) * Math.min(1, dimFactor + 0.07));
  } else {
    r = Math.round(r * dimFactor);
    g = Math.round(g * dimFactor);
    b = Math.round(b * dimFactor);
  }
  r = Math.min(255, Math.max(0, r));
  g = Math.min(255, Math.max(0, g));
  b = Math.min(255, Math.max(0, b));
  return (255 << 24) | (b << 16) | (g << 8) | r;
}

function buildPaletteMap(arch, state) {
  const spec = BREED_SPECS[arch];
  const mod = STATE_MODIFIERS[state];
  const isRetired = state === 'retired';
  const out = {};
  for (const [k, v] of Object.entries(spec.pal)) {
    out[k] = adjustColor(v, mod.dim, isRetired);
  }
  if (mod.eyeHex) out.E = adjustColor(mod.eyeHex, isRetired ? 0.7 : 1.0, isRetired);
  if (mod.eyeDeep) out.e = adjustColor(mod.eyeDeep, isRetired ? 0.7 : 1.0, isRetired);
  out.W = isRetired ? adjustColor('#b8c5d9', 0.74, true) : hex('#ffffff');
  out.G = adjustColor(mod.glowHex ?? spec.pal.E, isRetired ? 0.4 : 0.85, isRetired);
  out.DUST = hex('#cbd5e1');
  out.DUST_HI = hex('#f8fafc');
  return out;
}

/* ============================================================================
   INTEGER GRID PRIMITIVES (64x48)
   ============================================================================ */

function createGrid() {
  return Array.from({ length: H }, () => new Array(W).fill(null));
}

function px(grid, x, y, ch) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (rx >= 0 && rx < W && ry >= 0 && ry < H) grid[ry][rx] = ch;
}

function fillEllipse(grid, cx, cy, rx, ry, fn) {
  const x0 = Math.max(0, Math.floor(cx - rx - 0.5));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 0.5));
  const y0 = Math.max(0, Math.floor(cy - ry - 0.5));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + 0.5));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const d2 = nx * nx + ny * ny;
      if (d2 <= 1.0) {
        const ch = typeof fn === 'function' ? fn(x, y, nx, ny, Math.sqrt(d2)) : fn;
        if (ch !== null && ch !== undefined) grid[y][x] = ch;
      }
    }
  }
}

function fillCapsule(grid, x0, y0, x1, y1, r0, r1, fn) {
  const steps = Math.max(10, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 3.5));
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const cx = x0 + (x1 - x0) * u;
    const cy = y0 + (y1 - y0) * u;
    const r = r0 + (r1 - r0) * u;
    fillEllipse(grid, cx, cy, r, r, (x, y, nx, ny, d) =>
      typeof fn === 'function' ? fn(x, y, nx, ny, d, u) : fn,
    );
  }
}

function fillQuadBezierTube(grid, p0, p1, p2, rStart, rMid, rEnd, fn) {
  const steps = 34;
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const inv = 1 - u;
    const cx = inv * inv * p0[0] + 2 * inv * u * p1[0] + u * u * p2[0];
    const cy = inv * inv * p0[1] + 2 * inv * u * p1[1] + u * u * p2[1];
    const r =
      u < 0.5
        ? rStart + (rMid - rStart) * (u * 2)
        : rMid + (rEnd - rMid) * ((u - 0.5) * 2);
    fillEllipse(grid, cx, cy, r, r, (x, y, nx, ny, d) =>
      typeof fn === 'function' ? fn(x, y, nx, ny, d, u) : fn,
    );
  }
}

function fillTriangle(grid, ax, ay, bx, by, cx, cy, fn) {
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 0.001) return;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
      const w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 >= -0.02 && w1 >= -0.02 && w2 >= -0.02) {
        const ch = typeof fn === 'function' ? fn(x, y, w0, w1, w2) : fn;
        if (ch !== null && ch !== undefined) grid[y][x] = ch;
      }
    }
  }
}

function applySelectiveOutline(grid, spec) {
  const snap = grid.map((r) => r.slice());
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (snap[y][x] !== null) continue;
      const up = y > 0 ? snap[y - 1][x] : null;
      const dn = y < H - 1 ? snap[y + 1][x] : null;
      const lf = x > 0 ? snap[y][x - 1] : null;
      const rt = x < W - 1 ? snap[y][x + 1] : null;
      if (!up && !dn && !lf && !rt) continue;
      // Arctic wolf keeps full crisp dark outline on Light theme; other breeds get soft top-lit sel-out
      const isTopLit =
        !spec.darkSocketEye &&
        !up &&
        !lf &&
        (dn === 'H' || rt === 'H' || dn === 'L' || rt === 'L' || dn === 'R' || dn === 'C');
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function coatShade(nx, ny, bias = 0) {
  const v = -nx * 0.42 - ny * 0.8 + bias;
  if (v > 0.58) return 'H';
  if (v > 0.14) return 'L';
  if (v > -0.32) return 'M';
  if (v > -0.74) return 'D';
  return 'X';
}

/**
 * 3-Segment Sculpted Canine Leg:
 * - Hind leg: hip -> stifle (forward/down) -> hock (angled back!) -> grounded paw
 * - Fore leg: shoulder -> elbow (tucked slightly back) -> carpus/wrist -> grounded paw
 */
function drawCanineLeg3(grid, spec, p0, p1, p2, paw, radii, isFar, isHind) {
  const [r0, r1, r2, r3] = radii;
  const shadeSeg = (nx, ny, u, segIdx) => {
    if (isFar) {
      if (spec.isDoberman && (segIdx === 2 || (segIdx === 1 && u > 0.35))) return 't';
      return nx < -0.1 ? 'D' : 'X';
    }
    if (spec.isDoberman) {
      if (segIdx === 2 || (segIdx === 1 && u > 0.22)) {
        return nx < 0.18 ? 'T' : 't';
      }
      return nx < -0.25 ? 'L' : nx > 0.38 ? 'D' : 'M';
    }
    if (segIdx === 2 && u > 0.45) {
      return nx < 0.1 ? 'R' : 'r';
    }
    if (isHind && segIdx === 0 && ny > 0.38) return 'D';
    if (nx < -0.26) return 'L';
    if (nx > 0.44) return 'D';
    return 'M';
  };

  // Upper segment (thigh / upper arm)
  fillCapsule(grid, p0[0], p0[1], p1[0], p1[1], r0, r1, (x, y, nx, ny, d, u) =>
    shadeSeg(nx, ny, u, 0),
  );
  // Mid segment (gaskin / forearm)
  fillCapsule(grid, p1[0], p1[1], p2[0], p2[1], r1 * 0.96, r2, (x, y, nx, ny, d, u) =>
    shadeSeg(nx, ny, u, 1),
  );
  // Lower segment (metatarsus / pastern)
  fillCapsule(grid, p2[0], p2[1], paw[0], paw[1], r2 * 0.95, r3, (x, y, nx, ny, d, u) =>
    shadeSeg(nx, ny, u, 2),
  );

  // Sculpted canine paw pad (facing right, subtle forward toe shape)
  const pawRx = r3 * 1.45 + 0.45;
  const pawRy = Math.max(1.0, r3 * 0.72);
  fillEllipse(grid, paw[0] + 1.0, paw[1] + 0.1, pawRx, pawRy, (x, y, nx, ny) => {
    if (isFar) return spec.isDoberman ? 't' : 'X';
    if (spec.isDoberman) return ny < 0.05 ? 'T' : 't';
    return ny < 0.1 ? 'R' : 'r';
  });
  // Crisp toe-split shadow pixel on near paw + subtle joint depth shadow at elbow/stifle
  if (!isFar) {
    px(grid, paw[0] + 1.5, paw[1] + 0.6, 'X');
    // Subtle sculpting crease on back edge of upper joint so limb separates cleanly from torso
    px(grid, p0[0] - (isHind ? 1.8 : 1.4), p0[1] + 1.4, 'D');
  }
}

/* ============================================================================
   8-FRAME ROTARY CANINE GALLOP (64x48 — 3-segment limb keyframes!)
   Each entry: [elbow/stifle dx, dy, carpus/hock dx, dy, paw dx, dy] relative to sh/hip
   ============================================================================ */

const FRONT_STRIDE = [
  // 0: full extended suspension reach forward
  [2.4, 4.0, 6.8, 7.2, 10.6, 9.8],
  // 1: descending to plant
  [1.4, 4.8, 4.0, 9.8, 5.6, 14.2],
  // 2: forepaw strike! (dust kicks behind)
  [-0.6, 5.4, 0.2, 10.8, 0.8, 16.0],
  // 3: strong pull-back under chest
  [-2.8, 5.2, -4.4, 10.4, -5.8, 15.2],
  // 4: gathered aerial tuck (folded wrist tucked gracefully back, no stub!)
  [-3.4, 4.6, -6.2, 8.8, -8.2, 11.4],
  // 5: lifting elbow & swinging forearm forward with bent wrist
  [-1.6, 4.0, -1.2, 8.2, -3.8, 10.8],
  // 6: unfolding forearm smoothly forward into reach
  [1.2, 3.6, 4.4, 6.8, 7.2, 9.6],
  // 7: high leaping reach
  [2.2, 3.8, 6.0, 7.0, 9.4, 9.2],
];

const HIND_STRIDE = [
  // 0: extended trailing push-off
  [-1.8, 4.2, -6.2, 6.8, -9.8, 11.8],
  // 1: airborne follow-through
  [-1.4, 4.2, -5.2, 6.6, -8.2, 10.0],
  // 2: swinging cleanly forward
  [0.4, 4.4, -2.4, 7.0, -3.6, 10.4],
  // 3: tucked forward under loin
  [2.2, 4.4, 0.6, 7.8, 2.8, 11.2],
  // 4: reaching down for hind strike
  [2.4, 4.8, 1.4, 9.4, 4.0, 14.2],
  // 5: hind strike! (dust kicks behind)
  [0.6, 5.2, -1.0, 10.4, 0.6, 16.0],
  // 6: driving propulsion
  [-0.8, 5.2, -3.4, 10.0, -4.2, 15.6],
  // 7: explosive kick-off
  [-1.6, 4.6, -5.4, 8.2, -8.2, 13.4],
];

function clampPaw(x, y) {
  return [Math.max(4, Math.min(W - 4, x)), Math.min(GROUND_Y, y)];
}

/* ============================================================================
   RETIRED STATE: COZY CURLED SLEEPING WOLF GROUNDED AT y = 43
   Zero floating accessories!
   ============================================================================ */

function renderRetiredSleeping(grid, arch, frameIdx) {
  const spec = BREED_SPECS[arch];
  const breathe = frameIdx >= 4 && frameIdx <= 6 ? -0.75 : frameIdx === 3 || frameIdx === 7 ? -0.35 : 0;
  const gy = GROUND_Y;

  // Coiled sleeping body grounded cleanly at y = 43
  fillEllipse(grid, 28.5, gy - 7.0 + breathe, 18.4, 7.8, (x, y, nx, ny) => {
    if (ny > 0.72) return 'X';
    // Organic curved dorsal saddle following sleeping spine arc
    if (spec.hasBackSaddle && ny < -0.22 + nx * nx * 0.42 && nx > -0.68 && nx < 0.46) {
      return ny < -0.58 + nx * nx * 0.3 ? 'S' : 'D';
    }
    if (spec.hasMoonRim && ny < -0.78 && nx > -0.5) return 'T';
    if (spec.isDoberman && ny > 0.38 && nx > 0.05) return 'T';
    if (arch === 'sentinel' && ny > 0.22 && nx > 0.15) return 'r';
    return coatShade(nx, ny, -0.04);
  });

  // Argos Coordinator: sleek draped obsidian-cobalt mini-mantle with crisp 1px gold trim edge
  if (spec.hasMantle) {
    fillTriangle(
      grid,
      36.2,
      gy - 11.4 + breathe * 0.7,
      20.2,
      gy - 11.6 + breathe,
      25.5,
      gy - 7.0 + breathe * 0.8,
      (x, y, w0, w1, w2) => {
        if (w2 > 0.56 || w1 > 0.68) return 'C';
        return w0 > 0.45 ? 'M' : 'D';
      },
    );
  }

  // Curled haunch crease for cozy volume
  fillEllipse(grid, 17.2, gy - 5.2 + breathe * 0.6, 6.4, 4.8, (x, y, nx, ny) => {
    if (ny > 0.65) return 'X';
    if (nx > 0.55 && ny < 0.25) return 'D';
    return coatShade(nx, ny, -0.1);
  });

  // Plush curled tail wrapping snugly from haunch around to nose/paws
  const tailR =
    spec.tailStyle === 'whip'
      ? 1.75
      : spec.tailStyle === 'fluffy'
        ? 4.4
        : spec.tailStyle === 'docked'
          ? 2.0
          : 3.5;

  if (spec.tailStyle === 'docked') {
    fillCapsule(grid, 11.8, gy - 5.2, 8.8, gy - 2.6, 2.0, 1.2, (x, y, nx, ny) =>
      ny < 0 ? 'M' : 'X',
    );
  } else {
    fillQuadBezierTube(
      grid,
      [12.4, gy - 4.8],
      [10.2, gy + 0.4],
      [34.8, gy - 1.3 + breathe * 0.3],
      tailR * 0.82,
      tailR,
      tailR * 0.74,
      (x, y, nx, ny, d, u) => {
        if (u > 0.7) {
          if (arch === 'coordinator') return u > 0.86 ? 'C' : 'H';
          if (spec.hasMoonRim) return 'T';
          return spec.isDoberman ? 'T' : 'R';
        }
        if (ny < -0.3) return 'L';
        return ny > 0.35 ? 'D' : 'M';
      },
    );
  }

  // Extended resting front paws tucked neatly at y = 43
  fillEllipse(grid, 47.4, gy - 1.2, 5.2, 2.0, (x, y, nx, ny) =>
    spec.isDoberman ? (ny < 0 ? 'T' : 't') : ny < 0.05 ? 'R' : 'r',
  );
  px(grid, 49.0, gy - 0.6, 'X');

  // Integrated breed collar resting cleanly on neck
  if (spec.hasGoldCollar || arch === 'tracker' || arch === 'sentinel') {
    for (let k = -2; k <= 3; k += 1) {
      px(grid, 35.8 + k * 0.7, gy - 9.2 + k * 0.8 + breathe * 0.4, k >= 0 ? 'C' : 'c');
    }
  }

  // Resting head tucked gently on forepaws with clear wolf crown & snout
  const hx = 41.4;
  const hy = gy - 9.4 + breathe * 0.45;
  fillEllipse(grid, hx, hy, 6.8, 5.6, (x, y, nx, ny) => {
    if (spec.hasBlackMask && nx > 0.05 && ny > -0.25) return ny < 0.35 ? 'S' : 's';
    if (ny > 0.28) return spec.isDoberman ? 'T' : 'R';
    if (spec.hasMoonRim && ny < -0.78) return 'T';
    return coatShade(nx, ny, 0.06);
  });

  // Crescent brow on sleeping watcher
  if (spec.hasCrescentBrow) {
    px(grid, hx + 1.0, hy - 3.4, 'T');
    px(grid, hx + 2.0, hy - 3.0, 'W');
    px(grid, hx + 2.2, hy - 2.0, 'T');
  }

  // Resting tapered muzzle over paws
  const snoutLen = spec.build === 'hound' ? 6.2 : 5.0;
  fillCapsule(
    grid,
    hx + 3.6,
    hy + 1.2,
    hx + 4.8 + snoutLen,
    hy + 3.0,
    2.45,
    1.35,
    (x, y, nx, ny) => {
      if (spec.hasBlackMask) return ny < 0 ? 'S' : 's';
      return ny < -0.15 ? 'M' : spec.isDoberman ? 'T' : 'R';
    },
  );
  const noseX = Math.min(W - 4, Math.round(hx + 5.2 + snoutLen));
  const noseY = Math.round(hy + 2.1);
  px(grid, noseX, noseY, 'n');
  px(grid, noseX + 1, noseY, 'N');
  px(grid, noseX, noseY + 1, 'N');
  px(grid, noseX + 1, noseY + 1, 'O');

  // Relaxed resting ear
  if (spec.earStyle === 'folded') {
    fillTriangle(grid, hx - 4.4, hy - 2.8, hx - 0.6, hy - 4.8, hx - 7.4, hy + 1.0, (x, y, w0, w1) =>
      w1 > 0.5 ? 'L' : 'D',
    );
  } else {
    const earH = spec.earStyle === 'cropped' ? 8.0 : 6.4;
    fillTriangle(grid, hx - 4.4, hy - 2.8, hx - 2.4, hy - earH, hx + 0.8, hy - 3.0, (x, y, w0, w1) =>
      w1 > 0.52 ? 'L' : 'M',
    );
    px(grid, hx - 2.2, hy - 4.4, 'I');
    px(grid, hx - 1.4, hy - 3.8, 'i');
  }

  // Calm closed sleeping eye arc
  px(grid, hx + 1.2, hy + 0.2, 'X');
  px(grid, hx + 2.2, hy + 0.9, 'O');
  px(grid, hx + 3.2, hy + 0.9, 'O');
  px(grid, hx + 4.2, hy + 0.2, 'X');

  applySelectiveOutline(grid, spec);
}

/* ============================================================================
   MAIN 64x48 SCULPTED QUADRUPED RENDERER
   ============================================================================ */

function renderProwlQuadruped(grid, arch, state, frameIdx, lights, dusts, pal) {
  const spec = BREED_SPECS[arch];
  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const lagSin = Math.sin(ph - 0.85);
  const lagCos = Math.cos(ph - 0.85);

  const isRunning = state === 'working';
  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';

  const isHound = spec.build === 'hound';
  const isDoberman = spec.build === 'doberman';
  const isHeavy = spec.build === 'shepherd' || spec.build === 'arctic';
  const isSlim = isHound || isDoberman;

  // Issue state: crisp 1px tension tremor
  const glitchX = isIssue && (frameIdx === 1 || frameIdx === 5) ? (frameIdx === 1 ? -1 : 1) : 0;

  let bodyY = isHound ? 25.4 : 26.2;
  let pitch = 0.8; // noble upward wolf shoulder line
  let spineArch = 0; // spine flexion in gallop!

  if (isRunning) {
    const runBob = [-1.4, -0.2, 0.9, 0.2, -1.6, -1.0, 0.4, -0.5][frameIdx];
    const runPitch = [1.5, 0.4, -0.9, -0.6, 0.8, 1.6, 0.7, 1.3][frameIdx];
    const runArch = [-0.6, 0.0, 0.5, 1.2, 1.6, 0.6, -0.3, -0.8][frameIdx];
    bodyY += runBob;
    pitch = runPitch;
    spineArch = runArch;
  } else if (isDone) {
    const pranceBob = [-1.4, -1.8, -0.4, 0, -1.4, -1.8, -0.4, 0][frameIdx];
    bodyY += pranceBob;
    pitch = 1.9;
  } else if (isAlert) {
    // Lowered hunting stalk / alert point!
    const stalkBreath = frameIdx === 2 || frameIdx === 3 ? 0.4 : 0;
    bodyY += 2.8 + stalkBreath;
    pitch = -2.5; // shoulders dropped forward in classic predatory point!
  } else if (isIssue) {
    // Lowered defensive crouch
    bodyY += 3.0;
    pitch = -1.6;
  } else if (isWaiting) {
    bodyY += frameIdx >= 4 && frameIdx <= 6 ? -0.45 : 0;
  }

  // Balanced athletic wolf wheelbase (spanning x = 8..56 overall)
  const hipX = (isHound ? 20.6 : 21.4) + glitchX;
  const hipY = bodyY + pitch * 0.48;
  const shX = (isHound ? 37.8 : 37.2) + glitchX;
  const shY = bodyY - pitch * 0.55;

  // 3-segment limb targets: [mid1 (stifle/elbow), mid2 (hock/carpus), paw]
  let nearFront, farFront, nearHind, farHind;

  if (isRunning) {
    const nf = FRONT_STRIDE[frameIdx];
    const ff = FRONT_STRIDE[(frameIdx + 3) % 8];
    const nh = HIND_STRIDE[frameIdx];
    const fh = HIND_STRIDE[(frameIdx + 3) % 8];

    nearFront = [
      [shX + nf[0], shY + nf[1]],
      [shX + nf[2], shY + nf[3]],
      clampPaw(shX + nf[4], shY + nf[5]),
    ];
    farFront = [
      [shX + 0.8 + ff[0], shY + ff[1]],
      [shX + 0.8 + ff[2], shY + ff[3]],
      clampPaw(shX + 0.8 + ff[4], shY + ff[5]),
    ];
    nearHind = [
      [hipX + nh[0], hipY + nh[1]],
      [hipX + nh[2], hipY + nh[3]],
      clampPaw(hipX + nh[4], hipY + nh[5]),
    ];
    farHind = [
      [hipX + 1.0 + fh[0], hipY + fh[1]],
      [hipX + 1.0 + fh[2], hipY + fh[3]],
      clampPaw(hipX + 1.0 + fh[4], hipY + fh[5]),
    ];

    // Airy trailing paw-strike dust motes kicking UP and BACK cleanly clear of the paw outline!
    if (frameIdx === 2) {
      dusts.push([nearFront[2][0] - 4.8, GROUND_Y - 1.6, 1.7, 0.56]);
      dusts.push([nearFront[2][0] - 8.0, GROUND_Y - 3.0, 1.2, 0.34]);
    } else if (frameIdx === 3) {
      dusts.push([nearFront[2][0] - 5.6, GROUND_Y - 3.4, 1.3, 0.32]);
      dusts.push([nearFront[2][0] - 8.6, GROUND_Y - 4.4, 0.95, 0.2]);
    } else if (frameIdx === 5) {
      dusts.push([nearHind[2][0] - 4.6, GROUND_Y - 1.6, 1.7, 0.54]);
      dusts.push([nearHind[2][0] - 7.6, GROUND_Y - 3.0, 1.2, 0.32]);
    } else if (frameIdx === 6) {
      dusts.push([nearHind[2][0] - 5.4, GROUND_Y - 3.2, 1.25, 0.3]);
      dusts.push([nearHind[2][0] - 8.2, GROUND_Y - 4.2, 0.95, 0.18]);
    }
  } else if (isDone) {
    // Bouncy proud celebratory trot (frame 0 already mid-prance with raised forepaw!)
    const liftA = frameIdx < 4 ? Math.sin(((frameIdx + 1) / 4.5) * Math.PI) * -5.2 : 0;
    const liftB = frameIdx >= 4 ? Math.sin(((frameIdx - 3) / 4.5) * Math.PI) * -5.2 : 0;
    nearFront = [
      [shX - 0.6 + (liftA < -0.5 ? 2.6 : 0.0), shY + 5.6 + liftA * 0.45],
      [shX + 0.6 + (liftA < -0.5 ? 5.2 : 0.6), shY + 10.6 + liftA * 0.85],
      clampPaw(shX + 1.0 + (liftA < -0.5 ? 4.4 : 1.0), shY + 16.4 + liftA),
    ];
    farFront = [
      [shX + 1.2 + (liftB < -0.5 ? 2.4 : -0.2), shY + 5.6 + liftB * 0.45],
      [shX + 2.2 + (liftB < -0.5 ? 4.8 : 0.4), shY + 10.6 + liftB * 0.85],
      clampPaw(shX + 2.4 + (liftB < -0.5 ? 4.0 : 0.8), shY + 16.4 + liftB),
    ];
    nearHind = [
      [hipX + 1.6, hipY + 5.2 + liftB * 0.32],
      [hipX - 3.6, hipY + 9.8 + liftB * 0.58],
      clampPaw(hipX - 2.0, hipY + 16.2 + liftB * 0.78),
    ];
    farHind = [
      [hipX + 3.4, hipY + 5.2 + liftA * 0.32],
      [hipX - 0.8, hipY + 9.8 + liftA * 0.58],
      clampPaw(hipX + 0.8, hipY + 16.2 + liftA * 0.78),
    ];
  } else if (isAlert) {
    // Low hunting stalk / alert point: classic pointer pose with cocked poised forepaw!
    const creep = Math.sin(ph) * 0.55;
    const pawPoise = frameIdx < 5 ? -3.4 : -1.6;
    nearFront = [
      [shX + 0.8 + creep, shY + 4.4 + pawPoise * 0.25],
      [shX + 4.4 + creep, shY + 8.6 + pawPoise * 0.72],
      clampPaw(shX + 3.4 + creep, GROUND_Y + pawPoise),
    ];
    farFront = [
      [shX - 1.6, shY + 5.2],
      [shX - 0.8, shY + 9.8],
      clampPaw(shX + 0.4, GROUND_Y),
    ];
    nearHind = [
      [hipX + 0.4, hipY + 5.0],
      [hipX - 5.0, hipY + 9.0],
      clampPaw(hipX - 4.6, GROUND_Y),
    ];
    farHind = [
      [hipX + 2.2, hipY + 5.2],
      [hipX - 1.8, hipY + 9.2],
      clampPaw(hipX - 1.0, GROUND_Y),
    ];
  } else if (isIssue) {
    // Lowered defensive crouch: splayed braced limbs
    nearFront = [
      [shX + 1.2, shY + 4.6],
      [shX + 3.8, shY + 8.8],
      clampPaw(shX + 5.2, GROUND_Y),
    ];
    farFront = [
      [shX - 1.0, shY + 4.8],
      [shX + 0.4, shY + 9.0],
      clampPaw(shX + 1.4, GROUND_Y),
    ];
    nearHind = [
      [hipX - 0.2, hipY + 4.8],
      [hipX - 5.2, hipY + 8.6],
      clampPaw(hipX - 5.4, GROUND_Y),
    ];
    farHind = [
      [hipX + 2.0, hipY + 5.0],
      [hipX - 2.0, hipY + 8.8],
      clampPaw(hipX - 1.4, GROUND_Y),
    ];
  } else {
    // Waiting: calm dignified standing watch with sculpted Z-angle canine hind hocks & tucked elbows!
    nearFront = [
      [shX - 1.2, shY + 5.6],
      [shX - 0.2, shY + 10.8],
      clampPaw(shX + 0.6, GROUND_Y),
    ];
    farFront = [
      [shX - 3.0, shY + 5.6],
      [shX - 2.4, shY + 10.8],
      clampPaw(shX - 1.6, GROUND_Y),
    ];
    nearHind = [
      [hipX + 1.6, hipY + 5.4],
      [hipX - 4.0, hipY + 10.2],
      clampPaw(hipX - 2.4, GROUND_Y),
    ];
    farHind = [
      [hipX + 3.6, hipY + 5.4],
      [hipX - 1.0, hipY + 10.2],
      clampPaw(hipX + 0.6, GROUND_Y),
    ];
  }

  const hindRadii = isHeavy
    ? [3.3, 2.3, 1.75, 1.55]
    : isSlim
      ? [2.3, 1.55, 1.25, 1.15]
      : [2.8, 1.95, 1.5, 1.35];
  const frontRadii = isHeavy
    ? [2.8, 2.1, 1.65, 1.5]
    : isSlim
      ? [2.0, 1.45, 1.2, 1.1]
      : [2.4, 1.8, 1.45, 1.3];

  // --- LAYER 1: BREED-SPECIFIC TAIL WITH SECONDARY FOLLOW-THROUGH ---
  const tailBase = [hipX - 4.2, hipY - 1.2];
  if (spec.tailStyle === 'docked') {
    const wag = isDone ? Math.sin(ph * 2) * 2.2 : Math.sin(ph) * 0.9;
    fillCapsule(
      grid,
      tailBase[0],
      tailBase[1],
      tailBase[0] - 5.2,
      tailBase[1] - (isIssue ? -0.4 : isAlert ? 2.2 : 4.6) + wag,
      2.1,
      1.2,
      (x, y, nx, ny) => (ny < -0.1 ? 'L' : 'D'),
    );
  } else {
    // Tail language per state:
    // working: fluid horizontal counterbalance | waiting: gentle natural low curve
    // needs_you: taut horizontal stalk pointer | done: proud raised plume wagging! | issue: lowered tucked defensive tail
    const tailLift = isDone
      ? -8.2
      : isAlert
        ? -1.2
        : isIssue
          ? 5.4
          : isRunning
            ? -2.0
            : 3.4;
    const swayY = isDone
      ? Math.sin(ph * 2) * 2.8
      : isAlert
        ? Math.sin(ph) * 0.45
        : lagSin * (isWaiting ? 1.0 : 2.4);
    const swayX = isDone ? Math.cos(ph * 2) * 1.4 : lagCos * 1.2;
    const tailLen = isRunning ? 14.2 : isAlert ? 13.4 : isDone ? 11.4 : 11.8;

    const tailMid = [
      tailBase[0] - tailLen * 0.52,
      tailBase[1] + tailLift * 0.42 + Math.sin(ph) * (isAlert ? 0.35 : 1.1),
    ];
    const tailTip = [
      Math.max(4.5, tailBase[0] - tailLen + swayX),
      Math.max(4.0, Math.min(GROUND_Y - 3, tailBase[1] + tailLift + swayY)),
    ];
    const rStart = spec.tailStyle === 'whip' ? 1.7 : 2.6;
    const rMid =
      spec.tailStyle === 'whip'
        ? 1.3
        : spec.tailStyle === 'fluffy'
          ? 4.2
          : spec.tailStyle === 'plume'
            ? 3.6
            : 3.3;
    const rEnd = spec.tailStyle === 'whip' ? 0.85 : 1.45;

    fillQuadBezierTube(grid, tailBase, tailMid, tailTip, rStart, rMid, rEnd, (x, y, nx, ny, d, u) => {
      if (u > 0.72) {
        if (arch === 'coordinator') return u > 0.86 ? 'C' : 'H';
        if (spec.hasMoonRim) return 'T';
        return 'R';
      }
      if (spec.hasBackSaddle && u < 0.38 && ny < -0.1) return 'S';
      if (spec.hasMoonRim && ny < -0.76) return 'T';
      return coatShade(nx, ny, u * 0.16);
    });
  }

  // --- LAYER 2: FAR LEGS (recessed behind torso in darker tones) ---
  drawCanineLeg3(
    grid,
    spec,
    [hipX + 0.8, hipY + 1.4],
    farHind[0],
    farHind[1],
    farHind[2],
    hindRadii.map((r) => r * 0.92),
    true,
    true,
  );
  drawCanineLeg3(
    grid,
    spec,
    [shX - 1.2, shY + 1.8],
    farFront[0],
    farFront[1],
    farFront[2],
    frontRadii.map((r) => r * 0.9),
    true,
    false,
  );

  // --- LAYER 3: SCULPTED ATHLETIC QUADRUPED TORSO ---
  // Muscular haunch / pelvis
  fillEllipse(
    grid,
    hipX + 0.8,
    hipY + 0.6,
    isHeavy ? 6.8 : isHound ? 5.6 : 6.2,
    isHeavy ? 5.8 : isHound ? 4.6 : 5.2,
    (x, y, nx, ny) => {
      if (ny > 0.68) return 'X';
      if (spec.isDoberman && nx < -0.62 && ny > 0.05 && ny < 0.55) return 't';
      if (spec.hasBackSaddle && ny < -0.28 + Math.max(0, -nx) * 0.3) return ny < -0.62 ? 'S' : 's';
      if (spec.hasMoonRim && ny < -0.8) return 'T';
      return coatShade(nx, ny, -0.06);
    },
  );

  // Tapered mid-torso with realistic spine arch & dramatic sighthound/canine tucked flank
  const midX = (hipX + shX) * 0.5;
  const midY = (hipY + shY) * 0.5 - spineArch;
  const rWaist = isHound ? 2.8 : isDoberman ? 3.5 : isHeavy ? 5.5 : 4.4;
  const rChestMid = isHound ? 6.0 : isDoberman ? 5.8 : isHeavy ? 6.9 : 6.1;

  fillQuadBezierTube(
    grid,
    [hipX + 1.6, hipY - 0.5],
    [midX, midY - 0.45],
    [shX - 0.8, shY + 0.6],
    rWaist,
    (rWaist + rChestMid) * 0.5,
    rChestMid,
    (x, y, nx, ny, d, u) => {
      if (ny > 0.68) return spec.isDoberman ? 'X' : 'r';
      if (ny > 0.42 && !spec.isDoberman) return 'R';
      // Organic draped dorsal saddle contour (no boxy horizontal cut!)
      if (spec.hasBackSaddle && u > 0.06 && u < 0.84) {
        const saddleEdge = -0.1 + Math.pow(u - 0.45, 2) * 1.45;
        if (ny < saddleEdge) return ny < saddleEdge - 0.35 ? 'S' : 'D';
      }
      if (spec.hasMoonRim && ny < -0.8 && u > 0.18) return 'T';
      return coatShade(nx, ny, 0.04);
    },
  );

  // Deep proud wolf chest & shoulder muscle
  const chestRx = isHeavy ? 7.6 : isHound ? 6.2 : isDoberman ? 6.4 : 6.7;
  const chestRy = isHeavy ? 7.0 : isHound ? 6.9 : isDoberman ? 6.4 : 6.5;
  fillEllipse(grid, shX - 0.2, shY + 1.0, chestRx, chestRy, (x, y, nx, ny) => {
    if (spec.isDoberman) {
      // Sharp Doberman rust-tan chest point
      if (nx > 0.32 && ny > -0.18 && ny < 0.72) return ny < 0.26 ? 'T' : 't';
      return coatShade(nx, ny, -0.05);
    }
    if (nx > 0.28 && ny > -0.4) return ny > 0.52 ? 'r' : 'R';
    if (spec.hasBackSaddle && ny < -0.52 && nx < 0.1) return 'S';
    if (spec.hasMoonRim && ny < -0.82 && nx > -0.1) return 'T';
    return coatShade(nx, ny, 0.06);
  });

  // Layered chest ruff tufts (multi-layered sculpted fur locks for wolves/shepherd/arctic)
  if (!isSlim) {
    // Upper ruff lock
    fillTriangle(
      grid,
      shX + 2.4,
      shY - 3.4,
      shX + 8.6,
      shY + 0.8,
      shX + 2.2,
      shY + 4.4,
      (x, y, w0, w1, w2) => (w1 > 0.45 ? 'R' : w2 > 0.45 ? 'r' : 'L'),
    );
    // Lower chest ruff lock (extra plush on arctic & sentinel!)
    const extraRuff = isHeavy ? 1.5 : 0;
    fillTriangle(
      grid,
      shX + 1.6,
      shY + 1.0,
      shX + 7.2 + extraRuff,
      shY + 4.8 + extraRuff * 0.4,
      shX + 0.6,
      shY + 7.4,
      (x, y, w0, w1) => (w1 > 0.45 ? 'R' : 'r'),
    );
  }

  // Coordinator (Argos Lead): sleek draped obsidian-cobalt mini-mantle streaming smoothly from collar with 1px gold trim hem!
  if (spec.hasMantle) {
    const wave = isRunning
      ? Math.sin(ph) * 2.0
      : isDone
        ? Math.sin(ph * 2) * 1.4
        : isAlert
          ? Math.sin(ph) * 0.4
          : Math.sin(ph) * 0.65;
    const mLen = isRunning ? 13.4 : isAlert ? 10.6 : 9.8;
    const topAnchor = [shX + 1.2, shY - 4.4];
    const botAnchor = [shX + 0.2, shY - 0.8];
    const tailTip = [shX - mLen, shY - (isRunning ? 4.4 : 3.2) + wave];
    const lowerHem = [shX - mLen * 0.68, shY - 0.6 + wave * 0.55];

    // Deep obsidian-cobalt royal capelet body draped organically along shoulders
    fillTriangle(
      grid,
      topAnchor[0],
      topAnchor[1],
      botAnchor[0],
      botAnchor[1],
      tailTip[0],
      tailTip[1],
      (x, y, w0, w1, w2) => {
        if (w2 > 0.86) return 'C'; // crisp 1px gold corner accent
        if (w0 > 0.56) return 'L';
        return w1 > 0.45 ? 'D' : 'M';
      },
    );
    fillTriangle(
      grid,
      botAnchor[0],
      botAnchor[1],
      lowerHem[0],
      lowerHem[1],
      tailTip[0],
      tailTip[1],
      (x, y, w0, w1, w2) => {
        // Razor-crisp 1px royal-gold trim hem along the lower edge only!
        if (w1 > 0.58 || (w0 < 0.18 && w2 > 0.25)) return w2 > 0.5 ? 'C' : 'c';
        return w2 > 0.42 ? 'M' : 'D';
      },
    );
  }

  // Issue state: connected bristled shoulder & spine hackles (forward-angled fur tufts!)
  if (isIssue) {
    const hackles = [
      [shX - 9.0, shY - 2.4, shX - 6.6, shY - 6.8, shX - 4.4, shY - 2.8],
      [shX - 5.2, shY - 3.2, shX - 2.6, shY - 8.2, shX - 0.4, shY - 3.6],
      [shX - 1.6, shY - 3.8, shX + 1.2, shY - 8.4, shX + 3.2, shY - 3.8],
    ];
    for (const [ax, ay, bx, by, cx, cy] of hackles) {
      fillTriangle(grid, ax, ay, bx, by, cx, cy, (x, y, w0, w1) =>
        w1 > 0.62 ? 'H' : w1 > 0.3 ? 'L' : 'M',
      );
    }
  }

  // --- LAYER 4: NEAR LEGS (drawn OVER torso with sculpted joint articulation) ---
  drawCanineLeg3(
    grid,
    spec,
    [hipX + 0.2, hipY + 1.6],
    nearHind[0],
    nearHind[1],
    nearHind[2],
    hindRadii,
    false,
    true,
  );
  drawCanineLeg3(
    grid,
    spec,
    [shX + 0.4, shY + 1.8],
    nearFront[0],
    nearFront[1],
    nearFront[2],
    frontRadii,
    false,
    false,
  );

  // --- LAYER 5: ARCHED NOBLE NECK, COLLAR & EXPRESSIVE SIDE HEAD ---
  const neckLift = isAlert
    ? 4.6 // low stretched hunting stalk!
    : isDone
      ? -1.6 // proud raised head!
      : isIssue
        ? 3.0 // lowered defensive growl
        : isRunning
          ? 0.8
          : 0;
  const neckReach = isAlert ? 3.4 : isRunning ? 1.8 : isIssue ? 1.8 : 0;
  const hx = shX + 6.4 + neckReach;
  const hy = shY - 8.6 + neckLift;

  // Arched canine neck (bezier curve for graceful nape!)
  const neckMid = [
    (shX + hx) * 0.5 - (isAlert ? 0.4 : 1.4),
    (shY + hy) * 0.5 - (isAlert ? 1.4 : 0.8),
  ];
  fillQuadBezierTube(
    grid,
    [shX + 1.0, shY - 1.4],
    neckMid,
    [hx - 1.8, hy + 2.8],
    isHeavy ? 5.6 : isSlim ? 3.8 : 4.9,
    isHeavy ? 5.0 : isSlim ? 3.4 : 4.4,
    isHeavy ? 4.6 : isSlim ? 3.2 : 4.0,
    (x, y, nx, ny, d, u) => {
      if (nx > 0.26 && !spec.isDoberman) return ny > 0.3 ? 'r' : 'R';
      if (spec.isDoberman && nx > 0.42 && u < 0.72) return 'T';
      if (spec.hasMoonRim && nx < -0.66) return 'T';
      return coatShade(nx, ny, 0.05);
    },
  );

  // Sleek integrated breed collar / tracking band
  if (spec.hasGoldCollar || arch === 'tracker' || arch === 'sentinel') {
    const colBaseX = shX + 2.6 + neckReach * 0.35;
    const colBaseY = shY - 4.4 + neckLift * 0.42;
    for (let k = -3; k <= 3; k += 1) {
      px(grid, colBaseX + k * 0.85, colBaseY + k * 0.85, k >= 0 ? 'C' : 'c');
      px(grid, colBaseX + k * 0.85 + 0.8, colBaseY + k * 0.85 - 0.4, k >= 1 ? 'C' : 'c');
    }
    if (spec.hasGoldCollar) {
      px(grid, colBaseX + 3.2, colBaseY + 2.4, 'W');
      lights.push([colBaseX + 3.2, colBaseY + 2.4, 3.0, pal.C, 0.2]);
    } else if (arch === 'tracker') {
      // Glowing cyan tracking band bead
      px(grid, colBaseX + 2.6, colBaseY + 2.2, 'W');
      lights.push([colBaseX + 2.6, colBaseY + 2.2, 2.6, pal.C, 0.18]);
    }
  }

  // Far ear (tucked cleanly behind near ear)
  drawSideEar(grid, spec, hx + 1.0, hy - 4.4, true, state, frameIdx);

  // Sculpted side-profile cranium with forehead brow ridge
  const headRx = isHound ? 6.2 : isDoberman ? 6.4 : isHeavy ? 7.4 : 7.0;
  const headRy = isHound ? 4.8 : isDoberman ? 5.2 : 6.0;
  fillEllipse(grid, hx, hy, headRx, headRy, (x, y, nx, ny) => {
    // Belgian Shepherd: unmistakable black facial mask over front face & eye!
    if (spec.hasBlackMask && nx > -0.02 && ny > -0.38) {
      return ny < 0.25 ? 'S' : 's';
    }
    const cheekCut = 0.22 + Math.max(0, nx) * 0.14;
    if (ny > cheekCut) {
      if (spec.isDoberman) return nx > -0.05 ? 'T' : coatShade(nx, ny, -0.05);
      if (arch === 'tracker') return ny > 0.56 ? 'R' : 'L';
      return ny > 0.65 ? 'r' : 'R';
    }
    if (spec.hasMoonRim && ny < -0.78) return 'T';
    return coatShade(nx, ny, 0.08);
  });

  // Argos Coordinator: royal-gold brow crest
  if (arch === 'coordinator') {
    px(grid, hx + 1.4, hy - 4.2, 'c');
    px(grid, hx + 2.4, hy - 4.0, 'C');
    px(grid, hx + 3.4, hy - 3.4, 'C');
    px(grid, hx + 4.2, hy - 2.6, 'c');
  }

  // Watcher: unmistakable moon-silver crescent brow marking!
  if (spec.hasCrescentBrow) {
    px(grid, hx + 0.4, hy - 3.8, 'T');
    px(grid, hx + 1.4, hy - 3.8, 'W');
    px(grid, hx + 2.4, hy - 3.2, 'W');
    px(grid, hx + 2.4, hy - 2.2, 'T');
    px(grid, hx + 1.4, hy - 1.8, 'T');
    // Carve dark inner crescent hollow for crisp C-shape
    px(grid, hx + 0.8, hy - 2.8, 'D');
  }

  // Shaggy layered cheek ruff behind jaw (wolves, shepherd, arctic)
  if (!isSlim) {
    const extraCheek = isHeavy ? 1.2 : 0;
    fillTriangle(
      grid,
      hx - headRx + 1.0,
      hy + 0.4,
      hx - headRx - 3.2 - extraCheek,
      hy + 3.2,
      hx - headRx + 3.4,
      hy + 5.2,
      (x, y, w0, w1) => (w1 > 0.42 ? 'R' : 'L'),
    );
  }

  // Defined canine muzzle & lower jaw (crisp forehead stop + sleek tapered snout!)
  const muzzleLen = isHound ? 9.4 : isDoberman ? 8.0 : 7.2;
  const muzzleTilt =
    arch === 'watcher' && isDone ? -1.8 : isIssue ? 0.6 : isAlert ? 0.15 : 0.45;
  const mx0 = hx + 4.0;
  const my0 = hy + 1.0; // stepped clearly below brow ridge for unmistakable canine stop!
  const mx1 = Math.min(W - 4.2, mx0 + muzzleLen);
  const my1 = my0 + 0.65 + muzzleTilt;

  // Upper muzzle bridge (tapers cleanly toward wet nose pad)
  fillCapsule(
    grid,
    mx0,
    my0,
    mx1,
    my1,
    isHound ? 2.15 : 2.55,
    isHound ? 1.2 : 1.55,
    (x, y, nx, ny, d, u) => {
      if (spec.hasBlackMask) return ny < -0.38 ? 'D' : ny < 0.35 ? 'S' : 's';
      if (spec.isDoberman) return ny < -0.1 ? 'M' : u > 0.1 ? 'T' : 't';
      if (spec.hasMoonRim && ny < -0.62) return 'T';
      if (ny < -0.14) return u < 0.45 ? 'L' : 'M';
      return ny > 0.52 ? 'r' : 'R';
    },
  );

  // Lower jaw / chin (sleeker than upper muzzle; drops cleanly open during issue snarl!)
  const jawDrop = isIssue ? 1.9 : 0;
  fillCapsule(
    grid,
    mx0 - 0.4,
    my0 + 2.4,
    mx1 - 2.0,
    my1 + 1.6 + jawDrop,
    1.5,
    0.85,
    (x, y, nx, ny) => {
      if (spec.hasBlackMask) return 's';
      return spec.isDoberman ? 't' : ny > 0.25 ? 'r' : 'R';
    },
  );

  // Crisp mouth line & issue snarl tooth glint!
  const mouthY = Math.round((my0 + my1) * 0.5 + 1.65);
  if (isIssue) {
    // Open dark snarling mouth interior + bright white canine fangs!
    for (let k = 1; k <= 4; k += 1) {
      px(grid, Math.round(mx0 + k * 1.15), mouthY, 'O');
      px(grid, Math.round(mx0 + k * 1.15), mouthY + 1, 'O');
    }
    px(grid, Math.round(mx0 + 2.2), mouthY, 'W');
    px(grid, Math.round(mx0 + 4.0), mouthY, 'W');
    px(grid, Math.round(mx0 + 4.0), mouthY + 1, 'W');
  } else {
    px(grid, Math.round(mx0 + 1.5), mouthY, 'X');
    px(grid, Math.round(mx0 + 2.7), mouthY, 'X');
    px(grid, Math.round(mx0 + 3.9), mouthY, 'X');
  }

  // Wet sculpted canine nose pad integrated cleanly at muzzle tip
  const noseX = Math.min(W - 4, Math.round(mx1 + 0.1));
  const noseY = Math.round(my1 - 0.7);
  px(grid, noseX, noseY, 'n');
  px(grid, noseX + 1, noseY, 'N');
  px(grid, noseX + 2, noseY, 'N');
  px(grid, noseX, noseY + 1, 'N');
  px(grid, noseX + 1, noseY + 1, 'O');
  px(grid, noseX + 2, noseY + 1, 'O');

  // Near ear (drawn over head)
  drawSideEar(grid, spec, hx - 2.8, hy - 4.2, false, state, frameIdx);

  // Expressive side-profile eye
  drawSideEye(grid, spec, hx, hy, state, frameIdx, lights, pal);

  applySelectiveOutline(grid, spec);
}

function drawSideEar(grid, spec, ex, ey, isFar, state, frameIdx) {
  const isPinned = state === 'issue';
  const isRelaxed = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isRunning = state === 'working';
  const twitch = isWaitingTwitch(state, frameIdx, isFar);

  if (spec.earStyle === 'folded') {
    // Sighthound folded rose ear
    if (isFar) return;
    const archY = ey - (isAlert ? 2.4 : isPinned ? -0.4 : 1.5);
    const tipX = ex - 6.8 + (isAlert ? 1.8 : 0);
    const tipY = ey + (isAlert ? 0.6 : isPinned ? 3.2 : 2.4) + twitch;
    fillTriangle(grid, ex + 2.0, ey + 1.2, ex - 1.0, archY, tipX, tipY, (x, y, w0, w1, w2) => {
      if (w1 > 0.5) return 'H';
      if (w2 > 0.55) return 'D';
      return 'M';
    });
    px(grid, Math.round(ex - 2.2), Math.round(ey + 1.4), 'I');
    px(grid, Math.round(ex - 3.0), Math.round(ey + 1.8), 'i');
    return;
  }

  let earH = 7.4;
  let earHalfW = 2.7;
  let leanX = isFar ? 1.2 : -0.8;

  if (spec.earStyle === 'cropped') {
    // Tall sharp cropped Doberman ears!
    earH = 9.4;
    earHalfW = 1.95;
    leanX = isFar ? 1.0 : 0.2;
  } else if (spec.earStyle === 'shepherd') {
    earH = 8.2;
    earHalfW = 2.9;
    leanX = isFar ? 1.1 : -0.3;
  } else if (spec.earStyle === 'fluffy') {
    earH = 7.0;
    earHalfW = 3.2;
    leanX = isFar ? 1.1 : -1.0;
  } else if (spec.earStyle === 'noble') {
    earH = 8.4;
    earHalfW = 2.8;
    leanX = isFar ? 1.1 : -0.4;
  } else if (spec.earStyle === 'vigil') {
    earH = 7.4;
    earHalfW = 2.8;
    leanX = isFar ? 0.6 : -1.6;
  }

  if (isFar) {
    earH *= 0.86;
    earHalfW *= 0.8;
  }
  if (isAlert) {
    // Ears pricked sharply forward in stalk/alert point!
    earH += 1.2;
    leanX += 2.2;
  } else if (isRunning) {
    earH -= 0.7;
    leanX -= 1.8;
  } else if (isRelaxed) {
    earH -= 0.4;
    leanX -= 0.8;
  } else if (isPinned) {
    // Ears pinned flat back in snarl/crouch!
    earH -= 3.4;
    leanX -= 5.2;
  }

  const tipX = ex + leanX + twitch;
  const tipY = Math.max(2.0, ey - earH + Math.abs(twitch) * 0.4);
  fillTriangle(
    grid,
    ex - earHalfW,
    ey + 2.2,
    ex + earHalfW,
    ey + 1.8,
    tipX,
    tipY,
    (x, y, w0, w1, w2) => {
      if (isFar) return w2 > 0.55 ? 'M' : 'D';
      if (w1 > 0.24 && w0 < 0.46 && w2 < 0.68 && w2 > 0.1) {
        return w2 > 0.36 ? 'I' : 'i';
      }
      if (spec.hasMoonRim && w0 > 0.62 && w2 > 0.35) return 'T';
      if (spec.hasBlackMask && w2 > 0.55) return 'S';
      if (w2 > 0.66) return 'L';
      return w0 > w1 ? 'L' : 'D';
    },
  );
}

function isWaitingTwitch(state, frameIdx, isFar) {
  if (isFar) return 0;
  if (state === 'waiting' && frameIdx === 3) return -1.2;
  if (state === 'needs_you' && frameIdx === 4) return 0.9;
  return 0;
}

function drawSideEye(grid, spec, hx, hy, state, frameIdx, lights, pal) {
  const isBlink = state === 'waiting' && frameIdx === 5;
  const ex = Math.round(hx + 2.0);
  const ey = Math.round(hy - 0.8);

  // Doberman iconic rust-tan eyebrow point!
  if (spec.isDoberman) {
    px(grid, ex, ey - 2, 'T');
    px(grid, ex + 1, ey - 2, 'T');
    px(grid, ex + 2, ey - 2, 't');
  }

  // Dark upper eyelid / socket for crisp readability on Light & Dark themes
  if (state !== 'done' && state !== 'issue') {
    const lidCol = spec.darkSocketEye ? 'O' : 'X';
    px(grid, ex - 1, ey - 1, lidCol);
    px(grid, ex, ey - 1, 'O');
    px(grid, ex + 1, ey - 1, 'O');
    px(grid, ex + 2, ey - 1, 'O');
    px(grid, ex + 3, ey - 1, lidCol);
    // Arctic high-contrast dark socket rim beneath eye so sky-blue eye pops on snow-white coat!
    if (spec.darkSocketEye) {
      px(grid, ex - 1, ey, 'O');
      px(grid, ex - 1, ey + 1, 'O');
      px(grid, ex, ey + 2, 'O');
      px(grid, ex + 1, ey + 2, 'O');
      px(grid, ex + 2, ey + 2, 'O');
      px(grid, ex + 3, ey, 'O');
    }
  }

  if (isBlink) {
    px(grid, ex, ey, 'X');
    px(grid, ex + 1, ey + 1, 'O');
    px(grid, ex + 2, ey + 1, 'O');
    px(grid, ex + 3, ey, 'X');
    return;
  }

  if (state === 'waiting') {
    px(grid, ex, ey, 'W');
    px(grid, ex + 1, ey, 'E');
    px(grid, ex + 2, ey, 'e');
    px(grid, ex, ey + 1, 'e');
    px(grid, ex + 1, ey + 1, 'E');
    px(grid, ex + 2, ey + 1, 'O');
    return;
  }

  if (state === 'done') {
    // Happy ^ eye!
    px(grid, ex - 1, ey + 1, 'O');
    px(grid, ex, ey, 'e');
    px(grid, ex + 1, ey - 1, 'E');
    px(grid, ex + 2, ey, 'e');
    px(grid, ex + 3, ey + 1, 'O');
    px(grid, ex + 1, ey, 'O');
    lights.push([ex + 1, ey, 3.2, pal.E, 0.2]);
    return;
  }

  if (state === 'issue') {
    // Crisp pulsing crimson x eye inside a dark socket for Dark & Light contrast!
    const hot = frameIdx % 2 === 0;
    const cMain = hot ? 'E' : 'e';
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 3; dx += 1) {
        if (Math.abs(dx - 1) <= 1) px(grid, ex + dx, ey + dy, 'O');
      }
    }
    px(grid, ex, ey - 1, 'e');
    px(grid, ex + 2, ey - 1, 'e');
    px(grid, ex + 1, ey, cMain);
    px(grid, ex, ey + 1, 'e');
    px(grid, ex + 2, ey + 1, 'e');
    lights.push([ex + 1, ey, 3.8, pal.E, hot ? 0.34 : 0.2]);
    return;
  }

  if (state === 'needs_you') {
    // Bright amber focus eye
    const pulse = frameIdx % 4 < 2;
    px(grid, ex, ey, 'W');
    px(grid, ex + 1, ey, 'E');
    px(grid, ex + 2, ey, 'E');
    px(grid, ex, ey + 1, 'E');
    px(grid, ex + 1, ey + 1, 'e');
    px(grid, ex + 2, ey + 1, 'e');
    lights.push([ex + 1, ey, 4.2, pal.E, pulse ? 0.34 : 0.22]);
    return;
  }

  // Working: fierce focused almond eye with specular glint
  px(grid, ex, ey, 'W');
  px(grid, ex + 1, ey, 'E');
  px(grid, ex + 2, ey, 'e');
  px(grid, ex, ey + 1, 'e');
  px(grid, ex + 1, ey + 1, 'E');
  px(grid, ex + 2, ey + 1, 'O');
  lights.push([ex + 1, ey, 3.4, pal.E, 0.22]);
}

function renderProwlFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];
  const dusts = [];

  if (state === 'retired') {
    renderRetiredSleeping(grid, arch, frameIdx);
  } else {
    renderProwlQuadruped(grid, arch, state, frameIdx, lights, dusts, pal);
  }

  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  // Airy paw-strike dust motes (behind paws)
  for (const [dx, dy, dr, da] of dusts) {
    p.disc(dx, dy, dr, pal.DUST, da * 0.8);
    p.blend(Math.round(dx), Math.round(dy - 0.5), pal.DUST_HI, da * 0.85);
  }

  // Crisp integer pixel art silhouette
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const ch = grid[y][x];
      if (!ch) continue;
      const col = pal[ch];
      if (col !== undefined) p.px(x, y, col);
    }
  }

  // Disciplined local additive eye/collar light (kept tight to preserve crispness & PNG size)
  if (mod.glowK > 0) {
    for (const [lx, ly, lr, lcol, lk] of lights) {
      p.glow(lx, ly, lr, lcol, lk * (mod.glowK / 0.2));
    }
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function renderSpecialFrame(arch, frameIdx) {
  const poseState = frameIdx <= 3 ? 'needs_you' : frameIdx <= 8 ? 'done' : 'working';
  const grid = createGrid();
  const pal = buildPaletteMap(arch, poseState);
  const lights = [];
  const dusts = [];

  renderProwlQuadruped(grid, arch, poseState, frameIdx % FRAMES, lights, dusts, pal);

  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  for (const [dx, dy, dr, da] of dusts) {
    p.disc(dx, dy, dr, pal.DUST, da * 0.8);
    p.blend(Math.round(dx), Math.round(dy - 0.5), pal.DUST_HI, da * 0.85);
  }

  const charge = frameIdx <= 3 ? (frameIdx + 1) / 4 : 0;
  const burst = frameIdx >= 4 && frameIdx <= 9 ? (frameIdx - 4) / 5 : 0;
  const fade = frameIdx >= 9 ? 1 - (frameIdx - 9) / 3 : 1;

  // Back-layer VFX (behind quadruped)
  if (arch === 'coordinator' && frameIdx >= 3 && frameIdx <= 10) {
    const r = 6 + (frameIdx - 3) * 2.4;
    const a = Math.max(0.15, (1 - (frameIdx - 3) / 8) * 0.85);
    for (let i = 0; i < 16; i += 1) {
      const ang = (i / 16) * Math.PI * 2 + frameIdx * 0.2;
      const x = Math.round(36 + Math.cos(ang) * r);
      const y = Math.round(23 + Math.sin(ang) * r * 0.78);
      if (x >= 3 && x <= 60 && y >= 3 && y <= 44) {
        p.dot(x, y, i % 3 === 0 ? hex('#ffd166') : hex('#38bdf8'), a);
      }
    }
    p.glow(36, 23, r + 3, hex('#38bdf8'), 0.24 * a);
  } else if (arch === 'alpha' && frameIdx >= 4 && frameIdx <= 10) {
    const k = (frameIdx - 4) / 6;
    const rx = 10 + k * 14;
    for (let i = 0; i < 16; i += 1) {
      const ang = (i / 16) * Math.PI * 2;
      const x = Math.round(33 + Math.cos(ang) * rx);
      const y = Math.round(42 + Math.sin(ang) * 2.6);
      if (x >= 3 && x <= 60 && y >= 37 && y <= 45) {
        p.dot(x, y, i % 2 === 0 ? hex('#fde68a') : hex('#f59e0b'), (1 - k) * 0.9);
      }
    }
    p.glow(33, 38, 12 + k * 6, hex('#f59e0b'), 0.26 * (1 - k * 0.6));
  } else if (arch === 'tracker' && frameIdx >= 2 && frameIdx <= 9) {
    for (let s = 0; s < 4; s += 1) {
      const sy = 18 + s * 5;
      const sx0 = Math.max(4, 14 - (frameIdx % 4) * 3 - s * 2);
      const sx1 = Math.min(34, sx0 + 12);
      p.line(sx0, sy, sx1, sy, s % 2 === 0 ? hex('#22d3ee') : hex('#a5f3fc'), 0.7 * fade);
    }
  } else if (arch === 'sentinel' && frameIdx >= 3 && frameIdx <= 10) {
    const r = 8 + (frameIdx - 3) * 1.8;
    const a = Math.max(0.15, (1 - (frameIdx - 3) / 8) * 0.85);
    for (let i = 0; i < 6; i += 1) {
      const a0 = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const a1 = ((i + 1) / 6) * Math.PI * 2 + Math.PI / 6;
      const x0 = Math.max(3, Math.min(60, Math.round(34 + Math.cos(a0) * r)));
      const y0 = Math.max(3, Math.min(44, Math.round(25 + Math.sin(a0) * r * 0.85)));
      const x1 = Math.max(3, Math.min(60, Math.round(34 + Math.cos(a1) * r)));
      const y1 = Math.max(3, Math.min(44, Math.round(25 + Math.sin(a1) * r * 0.85)));
      p.line(x0, y0, x1, y1, hex('#10b981'), a);
    }
    p.glow(34, 25, r + 3, hex('#10b981'), 0.24 * a);
  }

  // Crisp integer pixel art silhouette
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const ch = grid[y][x];
      if (!ch) continue;
      const col = pal[ch];
      if (col !== undefined) p.px(x, y, col);
    }
  }

  for (const [lx, ly, lr, lcol, lk] of lights) {
    p.glow(lx, ly, lr, lcol, Math.min(0.32, lk * 1.15));
  }

  // Foreground bespoke power VFX
  if (arch === 'coordinator') {
    if (charge > 0) {
      p.glow(43, 18, 6, hex('#ffd166'), 0.34 * charge);
      p.px(45, 18, hex('#ffffff'));
    }
    if (frameIdx >= 4 && frameIdx <= 9) {
      const r = 6 + burst * 11;
      for (let i = 0; i < 10; i += 1) {
        const ang = -0.8 + (i / 9) * 1.6;
        const x = Math.round(45 + Math.cos(ang) * r);
        const y = Math.round(17 + Math.sin(ang) * r * 0.75);
        if (x >= 3 && x <= 60 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#38bdf8'));
        }
      }
      p.glow(47, 17, 8, hex('#ffd166'), 0.26 * (1 - burst * 0.5));
    }
  } else if (arch === 'alpha') {
    if (frameIdx >= 4 && frameIdx <= 9) {
      p.disc(44, 41, 2.5 + burst * 2.2, hex('#fde68a'), 0.65 * (1 - burst * 0.6));
      p.px(44, 41, hex('#ffffff'));
    }
  } else if (arch === 'tracker') {
    if (frameIdx >= 3 && frameIdx <= 9) {
      const ringX = Math.min(59, 44 + Math.round(burst * 11));
      for (let dy = -5; dy <= 5; dy += 1) {
        const x = ringX - Math.round((dy * dy) / 6);
        if (x >= 4 && x <= 60) {
          p.dot(x, 22 + dy, Math.abs(dy) < 2 ? hex('#ffffff') : hex('#22d3ee'), 0.85 * fade);
        }
      }
      p.glow(ringX, 22, 6, hex('#22d3ee'), 0.28 * fade);
    }
  } else if (arch === 'hunter') {
    if (charge > 0) {
      p.glow(45, 19, 5, hex('#a855f7'), 0.32 * charge);
    }
    if (frameIdx >= 4 && frameIdx <= 9) {
      const k = (frameIdx - 4) / 5;
      const sx = 44 + Math.round(k * 9);
      const sy = 16 + Math.round(k * 7);
      p.line(Math.max(4, sx - 6), Math.max(4, sy - 6), Math.min(60, sx + 5), Math.min(44, sy + 5), hex('#e879f9'), 0.9 * (1 - k * 0.4));
      p.line(Math.max(4, sx - 4), Math.min(44, sy + 5), Math.min(60, sx + 6), Math.max(4, sy - 5), hex('#a855f7'), 0.9 * (1 - k * 0.4));
      p.px(Math.min(60, sx), Math.min(44, sy), hex('#ffffff'));
      p.glow(sx, sy, 7, hex('#a855f7'), 0.32 * (1 - k * 0.5));
    }
  } else if (arch === 'sentinel') {
    if (frameIdx >= 4 && frameIdx <= 9) {
      p.disc(44, 24, 3.0, hex('#6ee7b7'), 0.42 * (1 - burst * 0.6));
      p.px(44, 24, hex('#ffffff'));
    }
  } else if (arch === 'arctic') {
    if (frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      const r = 7 + k * 12;
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 1.8;
        const x = Math.round(35 + Math.cos(ang) * r);
        const y = Math.round(23 + Math.sin(ang) * r * 0.8);
        if (x >= 3 && x <= 60 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#bae6fd'));
        }
      }
      p.glow(35, 23, r + 2, hex('#60a5fa'), 0.26 * (1 - k * 0.5));
    }
  } else if (arch === 'watcher') {
    if (frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      for (let i = 0; i < 7; i += 1) {
        const ang = -0.8 + i * 0.28 + k * 0.35;
        const r = 10 + k * 8;
        const x = Math.round(42 + Math.cos(ang) * r);
        const y = Math.round(17 + Math.sin(ang) * r * 0.65);
        if (x >= 3 && x <= 60 && y >= 3 && y <= 44) {
          p.px(x, y, i === 3 ? hex('#fde047') : hex('#e0e7ff'));
        }
      }
      p.glow(44, 17, 8, hex('#818cf8'), 0.26 * (1 - k * 0.5));
    }
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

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

function buildPreviewSheet(renderedMap, bgRgb, mode = 'states') {
  const cols = mode === 'stride' ? FRAMES : STATES.length + 4;
  const rows = ARCHETYPES.length;
  const zoom = 2;
  const pad = 6;
  const cellW = W * zoom + pad * 2;
  const cellH = H * zoom + pad * 2;
  const sheetW = cols * cellW;
  const sheetH = rows * cellH;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);

  for (let i = 0; i < sheetW * sheetH; i += 1) {
    const o = i * 4;
    out[o] = bgRgb[0];
    out[o + 1] = bgRgb[1];
    out[o + 2] = bgRgb[2];
    out[o + 3] = 255;
  }

  const blit = (src, col, row) => {
    const bx = col * cellW + pad;
    const by = row * cellH + pad;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const si = (y * W + x) * 4;
        const a = src[si + 3] / 255;
        if (a <= 0) continue;
        for (let zy = 0; zy < zoom; zy += 1) {
          for (let zx = 0; zx < zoom; zx += 1) {
            const di = ((by + y * zoom + zy) * sheetW + (bx + x * zoom + zx)) * 4;
            out[di] = Math.round(src[si] * a + out[di] * (1 - a));
            out[di + 1] = Math.round(src[si + 1] * a + out[di + 1] * (1 - a));
            out[di + 2] = Math.round(src[si + 2] * a + out[di + 2] * (1 - a));
            out[di + 3] = 255;
          }
        }
      }
    }
  };

  ARCHETYPES.forEach((arch, rIdx) => {
    if (mode === 'stride') {
      const workFrames = renderedMap[`${arch}:working`];
      for (let f = 0; f < FRAMES; f += 1) {
        blit(workFrames[f], f, rIdx);
      }
    } else {
      STATES.forEach((st, cIdx) => {
        blit(renderedMap[`${arch}:${st}`][0], cIdx, rIdx);
      });
      const workFrames = renderedMap[`${arch}:working`];
      [2, 4, 5, 7].forEach((fIdx, offset) => {
        blit(workFrames[fIdx], STATES.length + offset, rIdx);
      });
    }
  });

  return encodePNG(sheetW, sheetH, out);
}

function buildScalePreview(renderedMap) {
  // Show 2x (128x96), 1x (64x48), and 0.5x/compact (40x30 & 32x24) on Dark and Light!
  const blockH = 160;
  const colW = 140;
  const sheetW = ARCHETYPES.length * colW + 24;
  const sheetH = blockH * 2;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let y = 0; y < sheetH; y += 1) {
    const isLight = y >= blockH;
    const bg = isLight ? [238, 242, 247] : [13, 17, 27];
    for (let x = 0; x < sheetW; x += 1) {
      const o = (y * sheetW + x) * 4;
      out[o] = bg[0];
      out[o + 1] = bg[1];
      out[o + 2] = bg[2];
      out[o + 3] = 255;
    }
  }
  const blitScaled = (src, dstX, dstY, dstW, dstH) => {
    for (let y = 0; y < dstH; y += 1) {
      const sy = Math.min(H - 1, Math.floor((y / dstH) * H));
      for (let x = 0; x < dstW; x += 1) {
        const sx = Math.min(W - 1, Math.floor((x / dstW) * W));
        const si = (sy * W + sx) * 4;
        const a = src[si + 3] / 255;
        if (a <= 0) continue;
        const di = ((dstY + y) * sheetW + (dstX + x)) * 4;
        out[di] = Math.round(src[si] * a + out[di] * (1 - a));
        out[di + 1] = Math.round(src[si + 1] * a + out[di + 1] * (1 - a));
        out[di + 2] = Math.round(src[si + 2] * a + out[di + 2] * (1 - a));
        out[di + 3] = 255;
      }
    }
  };
  ARCHETYPES.forEach((arch, idx) => {
    const src = renderedMap[`${arch}:working`][0];
    const bx = 12 + idx * colW;
    // Dark theme block
    blitScaled(src, bx, 6, 128, 96);
    blitScaled(src, bx + 4, 106, 64, 48);
    blitScaled(src, bx + 78, 120, 40, 30);
    // Light theme block
    blitScaled(src, bx, blockH + 6, 128, 96);
    blitScaled(src, bx + 4, blockH + 106, 64, 48);
    blitScaled(src, bx + 78, blockH + 120, 40, 30);
  });
  return encodePNG(sheetW, sheetH, out);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(MANIFEST_OUT), { recursive: true });
fs.mkdirSync(path.dirname(PREVIEW_DARK), { recursive: true });

const manifest = {};
const specialsManifest = {};
const renderedMap = {};
let totalBytes = 0;
let specialTotalBytes = 0;

for (const arch of ARCHETYPES) {
  manifest[arch] = {};
  for (const state of STATES) {
    const frames = [];
    for (let f = 0; f < FRAMES; f += 1) {
      frames.push(renderProwlFrame(arch, state, f));
    }
    renderedMap[`${arch}:${state}`] = frames;
    const png = packHorizontalStrip(frames, W, H);
    const filename = `${arch}-${state}.png`;
    fs.writeFileSync(path.join(OUT_DIR, filename), png);
    totalBytes += png.length;
    manifest[arch][state] = {
      src: `/assets/pixelfx/prowl/${filename}`,
      width: W,
      height: H,
      frames: FRAMES,
      fps: FPS,
      durationMs: Math.round((FRAMES / FPS) * 1000),
      bytes: png.length,
    };
  }

  const spFrames = [];
  for (let f = 0; f < SPECIAL_FRAMES; f += 1) {
    spFrames.push(renderSpecialFrame(arch, f));
  }
  const spPng = packHorizontalStrip(spFrames, W, H);
  const spFilename = `${arch}-special.png`;
  fs.writeFileSync(path.join(OUT_DIR, spFilename), spPng);
  specialTotalBytes += spPng.length;
  specialsManifest[arch] = {
    src: `/assets/pixelfx/prowl/${spFilename}`,
    width: W,
    height: H,
    frames: SPECIAL_FRAMES,
    fps: SPECIAL_FPS,
    durationMs: Math.round((SPECIAL_FRAMES / SPECIAL_FPS) * 1000),
    bytes: spPng.length,
    powerName: SPECIAL_META[arch].name,
    powerAccent: SPECIAL_META[arch].accent,
  };
}

fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [11, 15, 24], 'states'));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247], 'states'));
fs.writeFileSync(PREVIEW_STRIDE, buildPreviewSheet(renderedMap, [11, 15, 24], 'stride'));
fs.writeFileSync(PREVIEW_SIZES, buildScalePreview(renderedMap));

const tsSource = `// Auto-generated by scripts/pixelfx/bake-kite-prowl.mjs — do not edit manually.

import type {
  KiteCharacterPowerEntry,
  KiteCharacterStripEntry,
  KiteCharacterV2Archetype,
  KiteCharacterV2State,
} from './kiteCharactersManifest.generated';

export const KITE_PROWL_V3_MANIFEST: Record<
  KiteCharacterV2Archetype,
  Record<KiteCharacterV2State, KiteCharacterStripEntry>
> = ${JSON.stringify(manifest, null, 2)} as const;

export const KITE_PROWL_V3_SPECIALS: Record<
  KiteCharacterV2Archetype,
  KiteCharacterPowerEntry
> = ${JSON.stringify(specialsManifest, null, 2)} as const;

export const KITE_PROWL_V3_TOTAL_BYTES = ${totalBytes};
export const KITE_PROWL_V3_SPECIALS_TOTAL_BYTES = ${specialTotalBytes};
`;

fs.writeFileSync(MANIFEST_OUT, tsSource, 'utf-8');
console.log(
  `Baked ${ARCHETYPES.length * STATES.length} Pack Side Prowl V4 strips + ${ARCHETYPES.length} special strips: ${(totalBytes / 1024).toFixed(1)} KB base + ${(specialTotalBytes / 1024).toFixed(1)} KB specials.`,
);
console.log(`Preview sheets -> ${PREVIEW_DARK}, ${PREVIEW_LIGHT}, ${PREVIEW_SIZES}, & ${PREVIEW_STRIDE}`);
