#!/usr/bin/env node
/**
 * Kite "The Pack" V4 — Studio-Grade 48x48 3/4 Canine Guardians baked with pixelfx.
 *
 * 7 Distinct Iconic Canine Breeds x 6 Expressive States x 8 Smooth Frames @ 8fps:
 * - coordinator (Argos Lead): obsidian-navy & cobalt guardian hound, dramatic cobalt/gold
 *   neck capelet, royal-gold crest collar/medallion, electric-cyan eyes, noble pointed ears.
 * - alpha (Timber Wolf): silver-grey & warm-cream timber wolf, lush layered mane ruff,
 *   dark charcoal saddle back, fierce warm amber eyes, bushy plume tail.
 * - tracker (Sighthound): lean aerodynamic steel-silver & pearl greyhound/whippet in
 *   graceful poised forward stride, rose-folded aerodynamic ears, cyan tracking visor-collar.
 * - hunter (Doberman): jet-black muscular Doberman with sharp rust-tan eyebrow pips,
 *   muzzle, dual triangular chest points & paws, tall cropped ears, piercing violet eyes.
 * - sentinel (Belgian Shepherd): broad-chested warm sable/charcoal Malinois shepherd with
 *   dark facial mask, wide protective ruff, emerald guard eyes, sturdy shield chest stance.
 * - arctic (Arctic Wolf): lush fluffy snow-white & glacier-blue arctic wolf with frosty
 *   layered ruff, billowing snow tail, sky-blue eyes anchored in crisp dark-slate sockets.
 * - watcher (Nocturnal Wolf): sleek moonlit midnight-indigo & pale-silver vigilant wolf
 *   with crescent-silver brow mark, starlit gold/amber watchful eyes, tall alert ears.
 *
 * Usage: node scripts/pixelfx/bake-kite-characters.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');
const OUT_DIR = path.join(REPO_ROOT, 'public/assets/pixelfx/chars');
const MANIFEST_OUT = path.join(REPO_ROOT, 'src/lib/pixelfx/kiteCharactersManifest.generated.ts');
const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/pack-v4-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/pack-v4-light.png');
const PREVIEW_SIZES = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/pack-v4-sizes.png');

const coreUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'src/core/index.js')).href;
const pngUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'tools/lib/png.mjs')).href;
const { createFrame, clearFrame, composite, painterFor, hex } = await import(coreUrl);
const { encodePNG } = await import(pngUrl);

const W = 48;
const H = 48;
const FRAMES = 8;
const FPS = 8;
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

const BREED_SPECS = {
  coordinator: {
    // Argos Lead: Sleek obsidian-navy & cobalt guardian hound, dramatic cobalt/gold neck capelet,
    // royal-gold crest collar & diamond medallion, electric-cyan eyes, noble pointed ears.
    pal: {
      O: '#050814',
      o: '#1c2b59',
      H: '#a8cbff',
      L: '#567bc4',
      M: '#2b427d',
      D: '#17244d',
      X: '#0b122b',
      S: '#121c3d',
      P: '#3e6be0', // vivid royal-cobalt capelet lit face
      p: '#1e3885', // deep cobalt capelet shadow fold
      R: '#e0ecff', // pale silver-blue chest & muzzle highlight
      r: '#87a1cf',
      C: '#ffd866', // bright royal gold trim, collar & medallion
      c: '#ba7712',
      I: '#232f59',
      i: '#5d77bd',
      N: '#080c1a',
      n: '#9ebce8',
      E: '#36f2ff', // electric cyan eyes
      e: '#0888c2',
      K: '#050917',
      T: '#ffcf54',
      t: '#a3650e',
      B: '#ff8ca8',
    },
    stance: 'regal',
    earStyle: 'noble',
    muzzleStyle: 'wolf',
    ruffStyle: 'capelet',
    tailStyle: 'plume',
    hasCapelet: true,
    hasGoldCrest: true,
    hasSaddle: false,
    hasDarkMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
  },
  alpha: {
    // Timber Wolf: Classic silver-grey & warm-cream timber wolf, lush layered mane ruff,
    // unmistakable dark charcoal saddle back, fierce warm amber eyes, bushy plume tail.
    pal: {
      O: '#0a0c12',
      o: '#2d3445',
      H: '#edf2fa',
      L: '#b2bdd1',
      M: '#728099',
      D: '#454f63',
      X: '#242a38',
      S: '#212633', // crisp dark charcoal timber saddle across back & shoulders
      P: '#474f61',
      p: '#2a2f3b',
      R: '#faf2e3', // warm ivory-cream mane ruff, cheeks, muzzle, paws
      r: '#cbbca3',
      C: '#8b96a8',
      c: '#4e586b',
      I: '#524045',
      i: '#a38787',
      N: '#10131c',
      n: '#b8c2d4',
      E: '#ffb82e', // fierce warm amber eyes
      e: '#bf6006',
      K: '#0a0d17',
      T: '#ebe0cc',
      t: '#a69882',
      B: '#f2948a',
    },
    stance: 'wolf',
    earStyle: 'wolf',
    muzzleStyle: 'wolf',
    ruffStyle: 'lush',
    tailStyle: 'bushy',
    hasCapelet: false,
    hasGoldCrest: false,
    hasSaddle: true,
    hasDarkMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
  },
  tracker: {
    // Sighthound: Lean aerodynamic steel-silver & pearl greyhound/whippet in graceful stride,
    // rose-folded aerodynamic ears, crisp cyan tracking visor-accent/collar.
    pal: {
      O: '#070d17',
      o: '#293c59',
      H: '#f0f8ff',
      L: '#bcd2e6',
      M: '#7e99b3',
      D: '#4e6780',
      X: '#27384a',
      S: '#3d5166',
      P: '#d2e5f5',
      p: '#6b859e',
      R: '#f7fbff', // pearl belly/chest/socks
      r: '#a4bdd4',
      C: '#24ebff', // crisp cyan tracking visor-collar
      c: '#097c9e',
      I: '#544554',
      i: '#9e8696',
      N: '#0e1624',
      n: '#cce3f7',
      E: '#26f2ff',
      e: '#088fb8',
      K: '#07101c',
      T: '#d8e9f7',
      t: '#849eb8',
      B: '#ff96ab',
    },
    stance: 'stride',
    earStyle: 'folded',
    muzzleStyle: 'hound',
    ruffStyle: 'sleek',
    tailStyle: 'whip',
    hasCapelet: false,
    hasGoldCrest: false,
    hasSaddle: false,
    hasDarkMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
  },
  hunter: {
    // Doberman: Jet-black sleek muscular Doberman with unmistakable sharp rust-tan
    // eyebrow pips, muzzle, dual triangular chest points & paws, tall cropped ears, violet eyes.
    pal: {
      O: '#05040a',
      o: '#27233b',
      H: '#847d9e', // cool specular sheen on jet-black coat
      L: '#4d4863',
      M: '#2a273a',
      D: '#171521',
      X: '#0b0a12',
      S: '#110f1a',
      P: '#353147',
      p: '#181624',
      R: '#ed974a', // vivid rust-tan markings
      r: '#a8571e',
      C: '#d67e32',
      c: '#7a3b10',
      I: '#452a30',
      i: '#8a5656',
      N: '#09070f',
      n: '#9a93b0',
      E: '#c68aff', // piercing violet focus eyes
      e: '#7332de',
      K: '#05040b',
      T: '#f59f4e', // crisp rust-tan eyebrows, muzzle, chest points & paws
      t: '#a15218',
      B: '#f27c8e',
    },
    stance: 'angular',
    earStyle: 'cropped',
    muzzleStyle: 'doberman',
    ruffStyle: 'lean',
    tailStyle: 'docked',
    hasCapelet: false,
    hasGoldCrest: false,
    hasSaddle: false,
    hasDarkMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false, // wait: set true below!
  },
  sentinel: {
    // Belgian Shepherd: Broad-chested warm sable/charcoal Belgian Malinois with dark facial mask,
    // wide protective ruff, emerald guard eyes, sturdy shield-like chest stance.
    pal: {
      O: '#090907',
      o: '#362f23',
      H: '#f0d8ab', // sunlit warm sable highlight
      L: '#cca874', // rich Malinois fawn-sable
      M: '#947349', // warm sable mid
      D: '#57442d', // charcoal-brown sable shade
      X: '#29221a', // deep dark charcoal shadow
      S: '#22201e', // unmistakable Belgian Malinois dark charcoal mask & ear tips
      P: '#3d3935',
      p: '#1c1b1a',
      R: '#e8d0a5', // broad protective warm-cream/sable ruff
      r: '#ab8d63',
      C: '#2ef0a4', // emerald guard collar badge
      c: '#0b7a51',
      I: '#3d312c',
      i: '#826c60',
      N: '#0d0d0c',
      n: '#a19688',
      E: '#26f7a7', // bright emerald guard eyes
      e: '#088a56',
      K: '#090a09',
      T: '#d4b483',
      t: '#876b45',
      B: '#f09486',
    },
    stance: 'shield',
    earStyle: 'shepherd',
    muzzleStyle: 'shepherd',
    ruffStyle: 'broad',
    tailStyle: 'bushy',
    hasCapelet: false,
    hasGoldCrest: false,
    hasSaddle: true,
    hasDarkMask: true,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
  },
  arctic: {
    // Arctic Wolf: Lush fluffy snow-white & glacier-blue arctic wolf with thick frosty neck ruff,
    // sky-blue eyes anchored in crisp dark-slate eye sockets (pops boldly on BOTH Dark and Light!).
    pal: {
      O: '#101e36', // rich deep glacier-slate outline so Light theme #eef2f7 pops!
      o: '#335280', // crisp glacier-blue top-lit outline
      H: '#ffffff',
      L: '#f2f8ff',
      M: '#bdd9f5', // richer glacier midtone for 3D volume on Light theme
      D: '#79a2d4',
      X: '#466899',
      S: '#6185b8',
      P: '#dbeafa',
      p: '#8cb0de',
      R: '#ffffff', // snow-white plush ruff & cheek tufts
      r: '#c2dbf5',
      C: '#42b6ff',
      c: '#195ed4',
      I: '#6b8ab5',
      i: '#b3d0f0',
      N: '#111e36',
      n: '#d4e6fa',
      E: '#24c8ff', // vivid sky-blue arctic eyes
      e: '#0e5cd4',
      K: '#111f38', // razor-sharp dark-slate eye sockets & lashes!
      T: '#f5faff',
      t: '#a3c3e8',
      B: '#ff96b2',
    },
    stance: 'plush',
    earStyle: 'fluffy',
    muzzleStyle: 'wolf',
    ruffStyle: 'plush',
    tailStyle: 'fluffy',
    hasCapelet: false,
    hasGoldCrest: false,
    hasSaddle: false,
    hasDarkMask: false,
    hasMoonRim: false,
    hasCrescentBrow: false,
    isDoberman: false,
  },
  watcher: {
    // Nocturnal Wolf: Sleek moonlit midnight-indigo & pale-silver vigilant wolf with
    // unmistakable crescent-silver brow mark, starlit gold/amber watchful eyes, alert tall ears.
    pal: {
      O: '#050612',
      o: '#242c57',
      H: '#f0f6ff', // crisp moonlight pale-silver 1px rim & crescent mark!
      L: '#4c5c99', // deep nocturnal indigo-blue light
      M: '#272f5c', // rich midnight-indigo coat mid (clearly distinct from Alpha grey!)
      D: '#161b3b', // deep night-indigo shadow
      X: '#0b0e24', // midnight abyss crease
      S: '#121633',
      P: '#d8e6ff', // luminous pale-silver crescent brow mark
      p: '#5f70ab',
      R: '#bacbe8', // cool moonlit silver ruff & muzzle underside
      r: '#52618f',
      C: '#ffc43b',
      c: '#a3600b',
      I: '#21264a',
      i: '#56649c',
      N: '#090b1a',
      n: '#cbd9f5',
      E: '#ffc636', // starlit gold/amber watchful eyes
      e: '#c26506',
      K: '#060814',
      T: '#d4e2fa',
      t: '#536291',
      B: '#f291a0',
    },
    stance: 'vigil',
    earStyle: 'vigil',
    muzzleStyle: 'wolf',
    ruffStyle: 'vigil',
    tailStyle: 'plume',
    hasCapelet: false,
    hasGoldCrest: false,
    hasSaddle: false,
    hasDarkMask: false,
    hasMoonRim: true,
    hasCrescentBrow: true,
    isDoberman: false,
  },
};
BREED_SPECS.hunter.isDoberman = true;

const STATE_MODIFIERS = {
  working: { eyeHex: null, eyeDeep: null, glowHex: null, dim: 1.0, glowK: 0.22 },
  waiting: { eyeHex: '#b0c6e0', eyeDeep: '#5b728f', glowHex: '#64748b', dim: 0.94, glowK: 0.05 },
  needs_you: { eyeHex: '#ffd24a', eyeDeep: '#d47206', glowHex: '#fbbf24', dim: 1.0, glowK: 0.28 },
  done: { eyeHex: '#36f5a4', eyeDeep: '#048752', glowHex: '#34f5a8', dim: 1.0, glowK: 0.24 },
  issue: { eyeHex: '#ff365e', eyeDeep: '#a60a2e', glowHex: '#fb5578', dim: 0.96, glowK: 0.28 },
  retired: { eyeHex: '#7388a3', eyeDeep: '#3a4a61', glowHex: '#475569', dim: 0.88, glowK: 0.0 },
};

function adjustColor(hexStr, dimFactor, isRetired) {
  if (dimFactor >= 0.99 && !isRetired) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (isRetired) {
    // Keep breed colors unmistakable while softening gently into restful twilight
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.78 + l * 0.22) * dimFactor);
    g = Math.round((g * 0.78 + l * 0.22) * dimFactor);
    b = Math.round((b * 0.82 + l * 0.18) * Math.min(1, dimFactor + 0.05));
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
    if (k === 'O' || k === 'K') {
      out[k] = hex(v);
    } else {
      out[k] = adjustColor(v, mod.dim, isRetired);
    }
  }
  if (mod.eyeHex) out.E = adjustColor(mod.eyeHex, isRetired ? 0.8 : 1.0, isRetired);
  if (mod.eyeDeep) out.e = adjustColor(mod.eyeDeep, isRetired ? 0.8 : 1.0, isRetired);
  out.W = isRetired ? adjustColor('#d2def0', 0.88, true) : hex('#ffffff');
  out.G = adjustColor(mod.glowHex ?? spec.pal.E, isRetired ? 0.4 : 0.88, isRetired);
  return out;
}

/* ============================================================================
   INTEGER PIXEL GRID PRIMITIVES (sculpted clusters + selective outlining)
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
  const steps = 36;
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

function pruneOrphanPixels(grid) {
  const snap = grid.map((r) => r.slice());
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (!snap[y][x]) continue;
      let neighbors = 0;
      if (y > 0 && snap[y - 1][x]) neighbors += 1;
      if (y < H - 1 && snap[y + 1][x]) neighbors += 1;
      if (x > 0 && snap[y][x - 1]) neighbors += 1;
      if (x < W - 1 && snap[y][x + 1]) neighbors += 1;
      if (neighbors === 0) grid[y][x] = null;
    }
  }
}

function applySelectiveOutline(grid, arch) {
  pruneOrphanPixels(grid);
  const snap = grid.map((r) => r.slice());
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (snap[y][x] !== null) continue;
      const up = y > 0 ? snap[y - 1][x] : null;
      const dn = y < H - 1 ? snap[y + 1][x] : null;
      const lf = x > 0 ? snap[y][x - 1] : null;
      const rt = x < W - 1 ? snap[y][x + 1] : null;
      if (!up && !dn && !lf && !rt) continue;

      const isTopLit =
        !up &&
        !lf &&
        (dn === 'H' || rt === 'H' || dn === 'L' || rt === 'L' || dn === 'R' || dn === 'C' || dn === 'P');
      // Keep crisp darker outline on Arctic bottom/right edges for rock-solid Light-theme legibility
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function coatShade(nx, ny, bias = 0) {
  const v = -nx * 0.52 - ny * 0.72 + bias;
  if (v > 0.62) return 'H';
  if (v > 0.14) return 'L';
  if (v > -0.32) return 'M';
  if (v > -0.74) return 'D';
  return 'X';
}

/* ============================================================================
   RETIRED POSE — Cozy Curled-Up Sleeping Wolf Loaf (grounded at y = 43..44!)
   ============================================================================ */

function renderRetiredCurled(grid, arch, frameIdx) {
  const spec = BREED_SPECS[arch];
  const breatheY = frameIdx >= 4 && frameIdx <= 6 ? -0.8 : 0;
  const gy = 43; // bottom outline sits cleanly at y = 44!

  const isPlush = spec.ruffStyle === 'plush' || spec.ruffStyle === 'lush' || spec.ruffStyle === 'broad';
  const isSlim = spec.ruffStyle === 'sleek' || spec.ruffStyle === 'lean';

  // 1. Cozy curled torso loaf resting snugly on ground
  const bodyRx = isSlim ? 13.8 : isPlush ? 15.6 : 14.8;
  const bodyRy = isSlim ? 7.0 : isPlush ? 8.6 : 8.0;
  fillEllipse(grid, 21.0, gy - bodyRy + 1.0 + breatheY, bodyRx, bodyRy, (x, y, nx, ny) => {
    if (ny > 0.68) return 'X';
    if (spec.hasMoonRim && ny < -0.76 && nx < 0.45) return 'H';
    if (spec.hasSaddle && ny < -0.1 && nx > -0.58 && nx < 0.35) return 'S';
    if (spec.hasCapelet && ny < 0.25 && nx > -0.45 && nx < 0.58) {
      if (ny > 0.08) return 'C';
      return ny < -0.38 ? 'P' : 'p';
    }
    if (spec.isDoberman && ny > 0.32 && nx > 0.22) return 'T';
    return coatShade(nx, ny, -0.04);
  });

  // 2. Plush cheek/shoulder ruff pillow behind sleeping head
  if (isPlush || spec.hasCapelet || spec.ruffStyle === 'vigil') {
    fillEllipse(grid, 27.6, gy - 8.4 + breatheY * 0.7, isPlush ? 6.8 : 5.6, 5.0, (x, y, nx, ny) => {
      if (spec.hasCapelet) return ny < -0.15 ? 'P' : ny > 0.48 ? 'C' : 'p';
      return ny < 0.2 ? 'R' : 'r';
    });
  }

  // 3. Curled breed-accurate tail wrapped snugly around flank & front
  const tailR =
    spec.tailStyle === 'whip'
      ? 1.7
      : spec.tailStyle === 'fluffy'
        ? 4.2
        : spec.tailStyle === 'docked'
          ? 2.0
          : 3.2;
  if (spec.tailStyle === 'docked') {
    fillCapsule(grid, 8.6, gy - 5.4, 6.0, gy - 8.0, 2.0, 1.2, (x, y, nx, ny) =>
      ny < 0 ? 'L' : 'D',
    );
  } else {
    fillQuadBezierTube(
      grid,
      [8.6, gy - 5.2 + breatheY * 0.4],
      [7.4, gy + 0.3],
      [23.6, gy - 0.8],
      tailR * 0.85,
      tailR,
      tailR * 0.74,
      (x, y, nx, ny, d, u) => {
        if (u > 0.68) {
          if (arch === 'coordinator') return u > 0.8 ? 'C' : 'H';
          if (spec.hasMoonRim) return 'H';
          if (arch === 'sentinel') return u > 0.82 ? 'S' : 'R';
          if (arch === 'alpha') return ny < -0.12 ? 'S' : 'R';
          return 'R';
        }
        if (spec.hasMoonRim && ny < -0.45) return 'H';
        if (ny < -0.22) return 'L';
        return ny > 0.36 ? 'D' : 'M';
      },
    );
  }

  // 4. Tucked front paws resting snugly forward under chin (grounded at y = 43!)
  fillEllipse(grid, 36.2, gy - 1.2, 4.2, 2.0, (x, y, nx, ny) =>
    spec.isDoberman ? (ny < 0.1 ? 'T' : 't') : ny < 0.1 ? 'R' : 'r',
  );
  px(grid, 38.2, gy - 0.5, 'O');
  px(grid, 35.6, gy - 0.5, 'X');

  // 5. Integrated neck collar band on sleeping neck (ZERO floating props!)
  if (spec.hasGoldCrest) {
    for (let dx = -2; dx <= 3; dx += 1) {
      px(grid, 26 + dx, gy - 7.5 + Math.round(Math.abs(dx) * 0.25), dx >= -1 && dx <= 1 ? 'C' : 'c');
    }
    px(grid, 27, gy - 6.5, 'W');
  } else if (arch === 'tracker' || arch === 'sentinel') {
    for (let dx = -2; dx <= 3; dx += 1) {
      px(grid, 26 + dx, gy - 7.0, dx >= -1 && dx <= 1 ? 'C' : 'c');
    }
  }

  // 6. Sleeping head resting peacefully over tucked paws (generous clear facial silhouette!)
  const hx = 30.8;
  const hy = gy - 8.6 + breatheY * 0.5;
  const headRx = isSlim ? 6.2 : isPlush ? 7.4 : 6.8;
  const headRy = isSlim ? 5.0 : 5.8;

  fillEllipse(grid, hx, hy, headRx, headRy, (x, y, nx, ny) => {
    if (spec.hasMoonRim && ny < -0.82 && nx < 0.15) return 'H';
    if (spec.hasDarkMask && nx > 0.05 && ny > -0.15) return 'S';
    if (ny > 0.28) return spec.isDoberman ? 'T' : 'R';
    return coatShade(nx, ny, 0.06);
  });

  // Watcher unmistakable silver crescent brow mark while sleeping!
  if (spec.hasCrescentBrow) {
    px(grid, hx + 0.4, hy - 3.4, 'H');
    px(grid, hx + 1.4, hy - 2.4, 'P');
    px(grid, hx + 2.4, hy - 2.4, 'H');
    px(grid, hx + 3.4, hy - 3.4, 'P');
  }
  // Doberman rust-tan eyebrow pips while sleeping
  if (spec.isDoberman) {
    px(grid, hx + 1.0, hy - 1.8, 'T');
    px(grid, hx + 2.0, hy - 1.8, 'T');
  }

  // 7. Snout tucked gently toward front paws
  const snoutLen = spec.muzzleStyle === 'hound' ? 5.0 : 4.0;
  fillEllipse(grid, hx + 5.4, hy + 1.8, snoutLen, 2.4, (x, y, nx, ny) => {
    if (nx > 0.52 && ny < 0.25) return 'N';
    if (spec.hasDarkMask) return ny < 0.2 ? 'S' : 'D';
    return ny < -0.05 ? 'M' : spec.isDoberman ? 'T' : 'R';
  });
  px(grid, hx + 5.4 + snoutLen - 0.9, hy + 1.2, 'n');
  px(grid, hx + 5.4 + snoutLen - 0.3, hy + 1.4, 'N');
  px(grid, hx + 5.4 + snoutLen - 0.3, hy + 2.2, 'O');

  // 8. Breed-accurate relaxed sleeping ears
  if (spec.earStyle === 'folded') {
    fillTriangle(
      grid,
      hx - 4.8,
      hy - 2.6,
      hx - 1.2,
      hy - 4.4,
      hx - 7.8,
      hy + 1.4,
      (x, y, w0, w1) => (w1 > 0.5 ? 'L' : 'D'),
    );
    px(grid, hx - 4.5, hy - 0.6, 'I');
  } else {
    const earPeak = spec.earStyle === 'cropped' ? 8.4 : spec.earStyle === 'fluffy' ? 6.4 : 7.2;
    fillTriangle(
      grid,
      hx + 0.6,
      hy - 3.4,
      hx + 3.0,
      hy - earPeak + 1.2,
      hx + 4.4,
      hy - 2.6,
      spec.hasDarkMask ? 'S' : 'D',
    );
    fillTriangle(
      grid,
      hx - 4.4,
      hy - 2.6,
      hx - 2.2,
      hy - earPeak,
      hx + 1.0,
      hy - 2.6,
      (x, y, w0, w1, w2) => {
        if (spec.hasDarkMask && w2 > 0.5) return 'S';
        if (w0 < 0.48 && w1 > 0.2 && w2 < 0.65 && w2 > 0.12) return 'I';
        if (spec.hasMoonRim && w0 > 0.56 && w2 > 0.25) return 'H';
        return w2 > 0.55 ? 'L' : 'M';
      },
    );
  }

  // 9. Peaceful curved closed sleeping eye (clear serene arc!)
  px(grid, hx + 0.6, hy + 0.4, 'K');
  px(grid, hx + 1.6, hy + 1.2, 'K');
  px(grid, hx + 2.6, hy + 1.2, 'O');
  px(grid, hx + 3.6, hy + 0.4, 'K');

  applySelectiveOutline(grid, arch);
}

/* ============================================================================
   HEROIC 48x48 3/4 GUARDIAN CANINE RENDERER (all active states)
   ============================================================================ */

function renderGuardianCanine(grid, arch, state, frameIdx, lights, pal) {
  const spec = BREED_SPECS[arch];
  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const lagSin = Math.sin(ph - 0.85);
  const lagCos = Math.cos(ph - 0.85);

  const breathe = frameIdx >= 3 && frameIdx <= 6 ? 1 : 0;
  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';

  const isStride = spec.stance === 'stride';
  const isShield = spec.stance === 'shield';
  const isVigil = spec.stance === 'vigil';
  const isPlush = spec.ruffStyle === 'plush' || spec.ruffStyle === 'lush' || spec.ruffStyle === 'broad';
  const isSlim = spec.ruffStyle === 'sleek' || spec.ruffStyle === 'lean';

  // Crisp state motion choreography
  const alertHop = isAlert && (frameIdx === 1 || frameIdx === 2) ? -1 : 0;
  const doneBob = isDone && (frameIdx === 2 || frameIdx === 3) ? -1 : 0;
  const shiverX = isIssue && (frameIdx === 1 || frameIdx === 5) ? (frameIdx === 1 ? -1 : 1) : 0;

  // Ground line: paws grounded cleanly at y = 43..44 (bottom outline sits cleanly at y = 44..45!)
  const gx = (isStride ? 21.0 : isShield ? 22.5 : 22.0) + shiverX;
  const gy = 43 + alertHop + doneBob;

  // Expressive head posture per state
  const headLift = isAlert ? -1.4 : isWaiting ? 1.6 : isIssue ? 2.1 : isDone ? -0.6 : 0;
  const headShiftX = isIssue ? 1.6 : isAlert ? 0.4 : isWaiting ? -0.3 : 0;

  // --- LAYER 1: SWEEPING ORGANIC CURVED TAIL WITH SECONDARY-MOTION FOLLOW-THROUGH ---
  const tailLift = isAlert ? -3.2 : isDone ? -3.6 : isIssue ? 2.8 : isWaiting ? 2.4 : 0;
  const wagFreq = isDone ? 2 : 1;
  const midSwayX = Math.sin(ph * wagFreq) * (isDone ? 2.5 : isWaiting ? 0.5 : 1.3);
  const tipSwayX =
    isDone
      ? Math.sin(ph * 2 - 0.7) * 4.0
      : isWaiting
        ? lagSin * 0.8
        : lagSin * 2.6;
  const tipSwayY = lagCos * (isWaiting ? 0.5 : 1.3);

  if (spec.tailStyle === 'docked') {
    fillCapsule(
      grid,
      gx - 8.6,
      gy - 9.4,
      gx - 12.8 + tipSwayX * 0.4,
      gy - 14.8 + tailLift * 0.45,
      2.0,
      1.15,
      (x, y, nx, ny) => (ny < -0.15 ? 'L' : 'D'),
    );
  } else if (spec.tailStyle === 'whip') {
    fillQuadBezierTube(
      grid,
      [gx - 9.2, gy - 11.4],
      [gx - 16.4 + midSwayX, gy - 7.8 + tailLift * 0.35],
      [gx - 14.5 + tipSwayX, gy - 21.0 + tailLift + tipSwayY],
      1.9,
      1.35,
      0.85,
      (x, y, nx, ny, d, u) => {
        if (u > 0.78) return 'H';
        return coatShade(nx, ny, 0.14);
      },
    );
  } else {
    const rMid = spec.tailStyle === 'fluffy' ? 4.9 : spec.tailStyle === 'plume' ? 3.8 : 3.7;
    fillQuadBezierTube(
      grid,
      [gx - 8.5, gy - 6.6],
      [gx - 16.5 + midSwayX, gy - 11.6 + tailLift * 0.45],
      [gx - 12.8 + tipSwayX, gy - 23.2 + tailLift + tipSwayY],
      2.5,
      rMid,
      1.4,
      (x, y, nx, ny, d, u) => {
        if (u > 0.68) {
          if (arch === 'coordinator') return u > 0.82 ? 'C' : 'H';
          if (spec.hasMoonRim) return u > 0.84 ? 'H' : 'R';
          if (arch === 'sentinel') return u > 0.8 ? 'S' : 'R';
          return 'R';
        }
        if (spec.hasMoonRim && nx < -0.45 && ny < 0.05) return 'H';
        if (arch === 'alpha' && ny < -0.35 && u > 0.3) return 'S';
        return coatShade(nx, ny, u * 0.2);
      },
    );
  }

  // --- LAYER 2: HIND LEGS / SEATED HAUNCH ---
  if (isStride) {
    // TRACKER SIGHTHOUND: Lean aerodynamic poised stride (tucked waist + athletic hind leg!)
    fillCapsule(grid, gx - 5.2, gy - 15.0, gx - 7.8, gy - 6.6, 2.3, 1.5, 'D');
    fillCapsule(grid, gx - 7.8, gy - 6.6, gx - 6.8, gy - 1.2, 1.4, 1.15, (x, y, nx, ny, d, u) =>
      u > 0.6 ? 'r' : 'D',
    );
    fillEllipse(grid, gx - 5.6, gy - 0.8, 2.2, 1.2, 'r');

    // Near athletic sculpted thigh + slender hock + graceful paw
    fillEllipse(grid, gx - 7.6, gy - 12.8, 3.8, 5.4, (x, y, nx, ny) => coatShade(nx, ny, -0.06));
    fillCapsule(grid, gx - 8.4, gy - 9.4, gx - 10.8, gy - 5.2, 2.1, 1.4, (x, y, nx, ny) =>
      nx < 0 ? 'L' : 'M',
    );
    fillCapsule(grid, gx - 10.8, gy - 5.2, gx - 9.4, gy - 1.0, 1.35, 1.15, (x, y, nx, ny, d, u) =>
      u > 0.62 ? 'R' : nx < 0 ? 'L' : 'M',
    );
    fillEllipse(grid, gx - 8.2, gy - 0.7, 2.3, 1.25, (x, y, nx, ny) => (ny < 0 ? 'R' : 'r'));
    // Crisp 1px depth crease separating near thigh from flank
    px(grid, gx - 4.4, gy - 12.4, 'X');
    px(grid, gx - 4.8, gy - 11.2, 'X');
    px(grid, gx - 5.4, gy - 10.0, 'X');
  } else {
    const haunchX = gx - (isSlim ? 5.2 : isShield ? 6.4 : isVigil ? 5.3 : 5.6);
    const haunchY = gy - (isSlim ? 8.2 : 7.8);
    const haunchRx = isSlim ? 4.8 : isShield ? 7.2 : isVigil ? 5.6 : 6.4;
    const haunchRy = isSlim ? 7.2 : 7.4;
    fillEllipse(grid, haunchX, haunchY, haunchRx, haunchRy, (x, y, nx, ny) => {
      if (ny > 0.66) return 'X';
      if (spec.hasMoonRim && nx < -0.58 && ny < -0.15) return 'H';
      if (spec.hasSaddle && ny < -0.28 && nx > -0.3) return 'S';
      return coatShade(nx, ny, -0.16);
    });
    fillEllipse(grid, haunchX - 1.6, gy - 0.9, 3.2, 1.6, (x, y, nx, ny) =>
      spec.isDoberman ? (ny < 0.05 ? 'T' : 't') : ny < 0.05 ? 'D' : 'X',
    );
    px(grid, haunchX + 1.8, gy - 3.6, 'X');
    px(grid, haunchX + 2.4, gy - 5.0, 'X');
  }

  // --- LAYER 3: FAR FORELEG (planted cleanly, slightly recessed back in `needs_you` so raised paw pops!) ---
  const farLegX =
    gx + (isAlert ? (isShield ? 6.0 : 5.2) : isShield ? 8.0 : isStride ? 6.8 : isSlim ? 6.4 : 6.8);
  const farLegTopY = gy - (isStride ? 17.0 : isSlim ? 16.2 : 15.2);
  fillCapsule(
    grid,
    farLegX - 0.6,
    farLegTopY,
    farLegX + (isStride ? 1.2 : 0.4),
    gy - 1.2,
    isSlim ? 1.8 : isShield ? 2.5 : 2.1,
    isSlim ? 1.4 : isShield ? 1.9 : 1.65,
    (x, y, nx, ny, d, u) => {
      if (spec.isDoberman && u > 0.42) return nx < 0.1 ? 'T' : 't';
      if (u > 0.76) return 'r';
      return nx < -0.15 ? 'D' : 'X';
    },
  );
  fillEllipse(grid, farLegX + (isStride ? 2.2 : 1.5), gy - 0.8, 2.5, 1.35, (x, y, nx, ny) =>
    spec.isDoberman ? (ny < 0.05 ? 'T' : 't') : ny < 0.05 ? 'r' : 'D',
  );

  // --- LAYER 4: SCULPTED CANINE TORSO, SHOULDERS & BREED-SPECIFIC CHEST ---
  if (isStride) {
    // Sighthound deep athletic chest tapering sharply into tucked slender waist!
    fillCapsule(grid, gx - 6.8, gy - 14.8, gx + 3.4, gy - 16.8, 3.0, 5.2, (x, y, nx, ny, d, u) => {
      if (ny > 0.56) return u > 0.48 ? 'r' : 'X';
      return coatShade(nx, ny, 0.04);
    });
    fillEllipse(grid, gx + 4.0, gy - 16.2 + breathe * 0.25, 3.6 + breathe * 0.3, 5.5, (x, y, nx, ny) =>
      nx > 0.15 ? 'R' : ny > 0.45 ? 'r' : 'L',
    );
  } else {
    const torsoRx = isSlim ? 6.2 : isShield ? 9.4 : isVigil ? 7.2 : isPlush ? 8.5 : 7.8;
    const torsoRy = isSlim ? 8.6 : 8.5;
    fillEllipse(grid, gx - 0.4, gy - 14.2, torsoRx, torsoRy, (x, y, nx, ny) => {
      if (spec.hasMoonRim && nx < -0.58 && ny < -0.22) return 'H';
      if (spec.hasSaddle && ny < 0.1 && nx < 0.28 && nx > -0.82) {
        return ny < -0.45 ? 'D' : 'S';
      }
      if (ny > 0.58) return 'X';
      return coatShade(nx, ny, -0.05);
    });
  }

  // Issue state: natural spiky bristled wolf hackles seamlessly connected along upper back!
  if (isIssue) {
    const hackleC = spec.hasSaddle ? 'S' : spec.isDoberman ? 'L' : 'L';
    const hackleHi = spec.hasSaddle ? 'M' : 'H';
    fillTriangle(grid, gx - 6.4, gy - 15.2, gx - 9.4, gy - 17.6, gx - 4.8, gy - 17.6, hackleC);
    fillTriangle(grid, gx - 5.2, gy - 17.4, gx - 8.0, gy - 20.4, gx - 3.6, gy - 19.6, hackleHi);
    fillTriangle(grid, gx - 3.6, gy - 19.6, gx - 5.8, gy - 22.4, gx - 2.0, gy - 21.0, hackleC);
  }

  // Layered chest mane / Doberman dual triangular tan points
  if (!isStride) {
    const chestX = gx + (isShield ? 3.5 : 2.8);
    const chestY = gy - 14.8 + (isDone ? -0.4 : 0);
    const chestRx = (isSlim ? 4.2 : isShield ? 6.8 : isVigil ? 4.8 : isPlush ? 6.3 : 5.4) + breathe * 0.4;
    const chestRy = (isSlim ? 6.8 : 7.5) + breathe * 0.3;

    fillEllipse(grid, chestX, chestY, chestRx, chestRy, (x, y, nx, ny) => {
      if (spec.isDoberman) {
        // Two unmistakable rust-tan triangular Doberman chest points clearly visible on upper chest!
        const inLeft =
          nx > -0.62 && nx < -0.06 && ny > -0.68 && ny < 0.26 && ny < 0.26 - Math.abs(nx + 0.34) * 1.1;
        const inRight =
          nx > 0.14 && nx < 0.76 && ny > -0.68 && ny < 0.26 && ny < 0.26 - Math.abs(nx - 0.45) * 1.1;
        if (inLeft || inRight) return ny < -0.15 ? 'T' : 't';
        return coatShade(nx, ny, -0.12);
      }
      if (ny > 0.68) return 'r';
      if (nx < -0.1 && ny < 0.15) return 'R';
      if (ny < -0.35) return 'R';
      return 'r';
    });

    // Sculpted layered chest fur V-tufts
    if (isPlush || isShield) {
      fillTriangle(
        grid,
        chestX - 1.2,
        chestY + chestRy - 1.5,
        chestX + 0.8,
        chestY + chestRy + 1.8,
        chestX + 2.6,
        chestY + chestRy - 1.5,
        'R',
      );
      fillTriangle(
        grid,
        chestX - 3.4,
        chestY + chestRy - 2.2,
        chestX - 1.8,
        chestY + chestRy + 0.9,
        chestX - 0.2,
        chestY + chestRy - 2.0,
        'r',
      );
      fillTriangle(
        grid,
        chestX + 2.0,
        chestY + chestRy - 2.2,
        chestX + 3.5,
        chestY + chestRy + 0.7,
        chestX + 4.7,
        chestY + chestRy - 2.4,
        'r',
      );
    }
  }

  // --- LAYER 5: NEAR FORELEG (Cleanly lifted high forward paw in `needs_you`!) ---
  const nearLegX = gx + (isShield ? 0.2 : isStride ? 1.8 : isSlim ? 1.1 : 1.2);
  const nearLegTopY = gy - (isStride ? 15.8 : isSlim ? 14.8 : 13.8);

  if (isAlert) {
    // NEEDS_YOU: Natural anatomical eager raised front paw held clearly out in front of chest!
    const pawBounce = frameIdx === 1 || frameIdx === 2 ? -1.8 : frameIdx === 5 || frameIdx === 6 ? -0.6 : 0;
    const elbowX = nearLegX + 1.4;
    const elbowY = gy - 9.8 + pawBounce * 0.35;
    const wristX = nearLegX + 7.2;
    const wristY = gy - 11.4 + pawBounce;

    // Upper shoulder-to-elbow
    fillCapsule(
      grid,
      nearLegX - 0.4,
      nearLegTopY,
      elbowX,
      elbowY,
      isSlim ? 1.8 : isShield ? 2.55 : 2.25,
      isSlim ? 1.5 : 1.9,
      (x, y, nx) => (nx < -0.15 ? 'L' : nx > 0.4 ? 'D' : 'M'),
    );
    // Raised forearm curving smoothly up & forward
    fillCapsule(
      grid,
      elbowX,
      elbowY,
      wristX,
      wristY,
      isSlim ? 1.5 : 1.85,
      isSlim ? 1.25 : 1.55,
      (x, y, nx, ny, d, u) => {
        if (spec.isDoberman && u > 0.3) return ny < 0.1 ? 'T' : 't';
        if (u > 0.5) return ny < 0.1 ? 'R' : 'r';
        return ny < 0 ? 'L' : 'M';
      },
    );
    // Cute gently curled expectant paw tucked naturally at wrist!
    fillEllipse(grid, wristX + 1.5, wristY + 1.3, 2.0, 1.8, (x, y, nx, ny) =>
      spec.isDoberman ? (ny < 0.15 ? 'T' : 't') : ny < 0.15 ? 'R' : 'r',
    );
    px(grid, wristX + 2.2, wristY + 2.0, 'O');
  } else {
    // Grounded sturdy near foreleg
    fillCapsule(
      grid,
      nearLegX - 0.5,
      nearLegTopY,
      nearLegX + (isStride ? 0.6 : 0.3),
      gy - 1.2,
      isSlim ? 1.95 : isShield ? 2.9 : 2.5,
      isSlim ? 1.5 : isShield ? 2.25 : 1.95,
      (x, y, nx, ny, d, u) => {
        if (spec.isDoberman && u > 0.44) return nx < 0.15 ? 'T' : 't';
        if (u > 0.72) return nx < 0 ? 'R' : 'r';
        if (nx < -0.22) return 'L';
        if (nx > 0.45) return 'D';
        return 'M';
      },
    );
    fillEllipse(
      grid,
      nearLegX + (isStride ? 1.8 : 1.5),
      gy - 0.8,
      isSlim ? 2.4 : 2.8,
      1.5,
      (x, y, nx, ny) => (spec.isDoberman ? (ny < 0.1 ? 'T' : 't') : ny < 0.1 ? 'R' : 'r'),
    );
    if (!spec.isDoberman) px(grid, nearLegX + 1.0, gy - 1.2, 'H');
    px(grid, nearLegX + 2.6, gy - 0.3, 'O');
    for (let y = gy - 10; y <= gy - 2; y += 1) {
      px(grid, nearLegX - (isSlim ? 2.3 : 3.0), y, 'X');
    }
  }

  // --- LAYER 6: NECK BRIDGE, DRAMATIC CAPELET & COLLARS (DRAWN ABOVE FORELEG & TORSO!) ---
  const hx = gx + (isStride ? 3.4 : isSlim ? 1.4 : 1.6) + headShiftX;
  const hy = gy - (isStride ? 30.2 : isVigil ? 28.4 : isSlim ? 28.0 : 27.6) + headLift;

  // 6a. Far ear (behind skull)
  drawEar48(grid, spec, hx + (isSlim ? 4.4 : 5.2), hy - (isSlim ? 3.8 : 4.4), true, state, frameIdx);

  // 6b. Sculpted neck bridge
  fillCapsule(
    grid,
    hx - 1.6,
    hy + 3.8,
    gx + (isStride ? 2.0 : 0.4),
    gy - (isStride ? 19.6 : 19.2),
    isSlim ? 3.5 : 5.2,
    isSlim ? 4.1 : 6.0,
    (x, y, nx, ny) => {
      if (spec.hasMoonRim && nx < -0.58) return 'H';
      return nx > 0.24 ? (spec.isDoberman ? 'D' : 'R') : coatShade(nx, ny, -0.08);
    },
  );

  // 6c. ARGOS LEAD: Dramatic royal-cobalt & gold neck capelet draped BOLDLY OVER shoulders!
  if (spec.hasCapelet) {
    const capeY = gy - 21.0 + headLift * 0.45;
    // Sweeping rear capelet wing flowing behind left shoulder
    fillTriangle(
      grid,
      gx - 11.2,
      capeY + 8.4 + breathe * 0.3,
      gx - 5.2,
      capeY + 0.4,
      gx - 2.4,
      capeY + 7.6,
      (x, y, w0, w1, w2) => {
        if (w0 > 0.48 && w1 < 0.22) return 'C'; // royal gold hem border
        return w1 > 0.4 ? 'P' : 'p';
      },
    );
    // Graceful curved mantle drape wrapping naturally over shoulders with 3D cloth shadow beneath hem
    fillQuadBezierTube(
      grid,
      [gx - 8.4, capeY + 6.2],
      [gx - 1.8, capeY + 3.8],
      [gx + 7.2, capeY + 1.2],
      2.5,
      3.6,
      2.1,
      (x, y, nx, ny, d, u) => {
        if (ny > 0.72) return 'X'; // crisp 3D shadow directly under capelet hem!
        if (ny > 0.42) return u > 0.14 && u < 0.88 ? 'C' : 'c'; // regal curved gold hem!
        if (ny < -0.22) return 'P';
        return 'p';
      },
    );
    // Royal gold collar band + prominent glowing diamond crest medallion on chest clasp!
    for (let dx = -3; dx <= 6; dx += 1) {
      const cy = capeY - 0.8 + Math.round(Math.abs(dx - 2) * 0.22);
      px(grid, gx + dx, cy, dx >= -1 && dx <= 5 ? 'C' : 'c');
    }
    // Medallion inset in dark socket so gold + white diamond gleams sharply!
    px(grid, gx + 2, capeY + 0.8, 'X');
    px(grid, gx + 4, capeY + 0.8, 'X');
    px(grid, gx + 3, capeY + 0.4, 'C');
    px(grid, gx + 2, capeY + 1.4, 'C');
    px(grid, gx + 3, capeY + 1.4, 'W');
    px(grid, gx + 4, capeY + 1.4, 'C');
    px(grid, gx + 3, capeY + 2.4, 'C');
    px(grid, gx + 3, capeY + 3.4, 'c');
    const glintK = state === 'working' && (frameIdx === 2 || frameIdx === 3) ? 0.28 : 0.2;
    lights.push([gx + 3, capeY + 1.4, 3.2, pal.C, glintK]);
  } else if (arch === 'tracker') {
    // TRACKER SIGHTHOUND: Crisp cyan tracking collar drawn OVER sleek swan neck!
    const colY = gy - 23.0 + headLift * 0.5;
    for (let dx = -2; dx <= 5; dx += 1) {
      const cy = colY + Math.round(Math.abs(dx - 2) * 0.2);
      px(grid, gx + 1 + dx, cy, dx >= 0 && dx <= 4 ? 'C' : 'c');
      px(grid, gx + 1 + dx, cy + 1, 'X');
    }
    px(grid, gx + 4, colY + 1, 'W');
    px(grid, gx + 5, colY + 1, 'C');
    lights.push([gx + 4, colY + 1, 2.8, pal.C, 0.22]);
  } else if (arch === 'sentinel') {
    // SENTINEL BELGIAN SHEPHERD: Solid dark tactical collar strap + glowing emerald shield badge!
    const colY = gy - 21.0 + headLift * 0.45;
    for (let dx = -3; dx <= 6; dx += 1) {
      const cy = colY + Math.round(Math.abs(dx - 2) * 0.22);
      px(grid, gx + dx, cy, 'S');
      px(grid, gx + dx, cy + 1, 'X');
    }
    px(grid, gx + 1, colY + 1, 'c');
    px(grid, gx + 2, colY + 1, 'C');
    px(grid, gx + 3, colY + 1, 'C');
    px(grid, gx + 4, colY + 1, 'c');
    px(grid, gx + 2, colY + 2, 'W');
    px(grid, gx + 3, colY + 2, 'C');
    px(grid, gx + 2, colY + 3, 'c');
    lights.push([gx + 2.5, colY + 1.5, 2.6, pal.C, 0.18]);
  }

  // 6d. Main cranium with CURVED ANATOMICAL FACIAL MASK
  const headRx = isSlim ? 6.5 : spec.ruffStyle === 'plush' ? 8.6 : isShield ? 8.3 : isVigil ? 7.4 : 7.8;
  const headRy = arch === 'tracker' ? 5.3 : isSlim ? 5.6 : 6.9;

  fillEllipse(grid, hx, hy, headRx, headRy, (x, y, nx, ny) => {
    // Watcher: razor-thin 1px moonlight silver rim ONLY along rear-top edge (keeps forehead deep midnight for crescent!)
    if (spec.hasMoonRim && nx < -0.45 && ny < -0.58) return 'H';

    // Belgian Shepherd: unmistakable dark charcoal Malinois facial mask!
    if (spec.hasDarkMask) {
      const inMask = nx > -0.15 && ny > -0.22 && ny < 0.65;
      if (inMask) return ny > 0.35 ? 'X' : 'S';
    }

    const bridgeDip = Math.exp(-Math.pow((nx - 0.36) / 0.42, 2)) * 0.36;
    const maskLineY = 0.22 + bridgeDip - Math.max(0, -nx - 0.25) * 0.26;

    if (ny > maskLineY) {
      if (spec.isDoberman) {
        return nx > -0.02 && ny > 0.34 ? 'T' : coatShade(nx, ny, -0.06);
      }
      if (arch === 'tracker') {
        return ny > 0.52 ? 'R' : 'L';
      }
      if (spec.hasDarkMask) {
        return ny > 0.58 ? 'R' : 'L';
      }
      return ny > 0.64 ? 'r' : 'R';
    }

    if (spec.hasMoonRim) {
      // Keep Watcher forehead deep rich nocturnal indigo so crescent-silver brow mark shines!
      return coatShade(nx, ny, -0.18);
    }

    if (ny < -0.45 && nx > -0.35 && nx < 0.45) {
      return 'L';
    }
    return coatShade(nx, ny, 0.06);
  });

  // Sculpted organic left cheek fur tufts
  if (!isSlim) {
    const tuftScale = spec.ruffStyle === 'plush' ? 1.55 : isShield ? 1.35 : isVigil ? 0.95 : 1.1;
    fillTriangle(
      grid,
      hx - headRx + 1.4,
      hy - 0.2,
      hx - headRx - 2.8 * tuftScale,
      hy + 2.2,
      hx - headRx + 2.8,
      hy + 4.4,
      (x, y, w0, w1) => (w1 > 0.4 ? 'R' : 'L'),
    );
    fillTriangle(
      grid,
      hx - headRx + 1.8,
      hy + 2.6,
      hx - headRx - 2.1 * tuftScale,
      hy + 5.2,
      hx - headRx + 4.0,
      hy + 6.4,
      (x, y, w0, w1) => (w1 > 0.48 ? 'r' : 'R'),
    );
    if (spec.ruffStyle === 'plush') {
      fillTriangle(
        grid,
        hx - headRx + 2.0,
        hy - 2.6,
        hx - headRx - 2.2,
        hy - 0.4,
        hx - headRx + 2.2,
        hy + 1.2,
        'H',
      );
    }
  }

  // Breed-specific forehead accents (integrated into fur — ZERO floating icons!)
  if (arch === 'coordinator') {
    // Argos Lead: crisp royal-gold crown-chevron crest integrated on dark obsidian forehead
    px(grid, hx + 0.4, hy - 4.8, 'c');
    px(grid, hx + 1.4, hy - 4.0, 'C');
    px(grid, hx + 2.4, hy - 3.6, 'W');
    px(grid, hx + 3.4, hy - 4.0, 'C');
    px(grid, hx + 4.4, hy - 4.8, 'c');
    px(grid, hx + 2.4, hy - 4.6, 'C');
  } else if (spec.hasCrescentBrow) {
    // Watcher Nocturnal Wolf: UNMISTAKABLE glowing pale-silver crescent moon on deep midnight forehead!
    px(grid, hx + 0.6, hy - 5.0, 'P');
    px(grid, hx + 0.8, hy - 4.0, 'H');
    px(grid, hx + 1.8, hy - 3.3, 'W');
    px(grid, hx + 2.8, hy - 3.3, 'H');
    px(grid, hx + 3.8, hy - 4.0, 'H');
    px(grid, hx + 4.0, hy - 5.0, 'P');
  } else if (arch === 'alpha') {
    px(grid, hx + 1.2, hy - 4.2, 'S');
    px(grid, hx + 2.2, hy - 3.2, 'S');
    px(grid, hx + 2.2, hy - 4.2, 'D');
  } else if (arch === 'tracker') {
    // Sighthound sleek horizontal cyan tracking visor-accent hugging outer temple/brow!
    px(grid, hx - 2.4, hy - 1.6, 'c');
    px(grid, hx - 1.4, hy - 1.8, 'C');
    px(grid, hx - 0.4, hy - 1.8, 'W');
  }

  // 6e. TRUE 3/4 SCULPTED CANINE MUZZLE
  const snoutLen =
    spec.muzzleStyle === 'hound'
      ? 8.4
      : spec.muzzleStyle === 'doberman'
        ? 6.6
        : spec.muzzleStyle === 'shepherd'
          ? 6.2
          : 5.8;
  const snoutTiltY = isAlert ? -0.45 : isIssue ? 0.65 : isVigil ? -0.3 : 0.25;
  const sx = hx + (isSlim ? 5.6 : 6.0);
  const sy = hy + (isSlim ? 1.0 : 1.3) + snoutTiltY * 0.35;

  // Sloped upper muzzle bridge
  fillCapsule(
    grid,
    hx + 3.4,
    hy + 0.6 + snoutTiltY * 0.2,
    sx + snoutLen * 0.72,
    sy + 0.8 + snoutTiltY * 0.65,
    spec.muzzleStyle === 'hound' ? 2.2 : 2.9,
    spec.muzzleStyle === 'hound' ? 1.2 : 1.9,
    (x, y, nx, ny, d, u) => {
      if (spec.isDoberman) {
        return ny < -0.22 ? 'M' : u > 0.12 ? 'T' : 't';
      }
      if (spec.hasDarkMask) {
        return ny < -0.25 ? 'S' : ny > 0.45 ? 'D' : 'S';
      }
      if (spec.hasMoonRim && ny < -0.55) return 'H';
      if (ny < -0.18) return u < 0.48 ? 'L' : 'M';
      return ny > 0.48 ? 'r' : 'R';
    },
  );

  // Lower jaw + crisp chin taper
  fillCapsule(
    grid,
    hx + 3.2,
    hy + 3.8 + snoutTiltY * 0.15,
    sx + snoutLen * 0.5,
    sy + 2.7 + snoutTiltY * 0.6,
    spec.muzzleStyle === 'hound' ? 1.45 : 1.75,
    spec.muzzleStyle === 'hound' ? 0.95 : 1.15,
    (x, y, nx, ny) => {
      if (spec.isDoberman) return 't';
      if (spec.hasDarkMask) return ny > 0.25 ? 'r' : 'D';
      return ny > 0.28 ? 'r' : 'R';
    },
  );

  // Expressive mouth crease
  const mouthY = Math.round(sy + 2.2 + snoutTiltY * 0.62);
  if (isDone) {
    px(grid, Math.round(sx + 0.6), mouthY - 1, 'X');
    px(grid, Math.round(sx + 1.6), mouthY, 'O');
    px(grid, Math.round(sx + 2.6), mouthY, 'O');
    px(grid, Math.round(sx + 3.4), mouthY - 1, 'X');
    px(grid, Math.round(sx + 2.0), mouthY + 1, 'B');
  } else if (isIssue) {
    px(grid, Math.round(sx + 0.5), mouthY, 'O');
    px(grid, Math.round(sx + 1.5), mouthY - 1, 'W'); // crisp defensive fang flash!
    px(grid, Math.round(sx + 2.5), mouthY, 'O');
    px(grid, Math.round(sx + 3.4), mouthY, 'X');
  } else {
    px(grid, Math.round(sx + 0.8), mouthY, 'X');
    px(grid, Math.round(sx + 1.8), mouthY, 'X');
    px(grid, Math.round(sx + 2.8), mouthY, 'X');
  }

  // Glossy dark wet nose tip (crisp 3x2 with specular shine!)
  const noseX = Math.min(W - 4, Math.round(sx + snoutLen * 0.72));
  const noseY = Math.round(sy - 0.1 + snoutTiltY * 0.72);
  px(grid, noseX, noseY, 'n');
  px(grid, noseX + 1, noseY, 'N');
  px(grid, noseX + 2, noseY, 'N');
  px(grid, noseX, noseY + 1, 'N');
  px(grid, noseX + 1, noseY + 1, 'N');
  px(grid, noseX + 2, noseY + 1, 'O');

  // 6f. Near ear (front/left side of crown — drawn OVER cranium with shaded inner ear pocket!)
  drawEar48(grid, spec, hx - (isSlim ? 3.8 : 4.4), hy - (isSlim ? 3.6 : 4.6), false, state, frameIdx);

  // --- LAYER 7: EXPRESSIVE 48x48 SOCKETED EYES (razor-sharp on BOTH Dark and Light!) ---
  drawEyes48(grid, spec, hx, hy, state, frameIdx, lights, pal);

  // --- LAYER 8: SELECTIVE TINTED INK OUTLINE (zero stray pixels!) ---
  applySelectiveOutline(grid, arch);

  // --- LAYER 9: DISCIPLINED PIXELFX LIGHT ACCENTS (k <= 0.30, zero head fog!) ---
  if (isWaiting && (frameIdx === 4 || frameIdx === 5)) {
    const mx = Math.min(W - 2, noseX + 3 + (frameIdx - 4));
    const my = Math.max(2, noseY - (frameIdx - 4));
    lights.push([mx, my, 2.2, pal.H, 0.15]);
  }
}

function drawEar48(grid, spec, ex, ey, isFar, state, frameIdx) {
  const isPinned = state === 'issue';
  const isRelaxed = state === 'waiting';
  const isAlert = state === 'needs_you';
  const twitchX = state === 'working' && !isFar && frameIdx === 3 ? -1.2 : 0;
  const twitchY = state === 'working' && !isFar && frameIdx === 3 ? 0.6 : 0;

  if (spec.earStyle === 'folded') {
    // Tracker Sighthound: sleek aerodynamic rose-folded ears sweeping cleanly back!
    if (isFar) {
      const archY = ey - (isAlert ? 1.8 : isPinned ? -0.2 : 1.2);
      fillTriangle(
        grid,
        ex - 2.2,
        ey + 1.4,
        ex + 0.4,
        archY,
        ex + 2.8,
        ey + (isAlert ? 0.2 : 1.2),
        (x, y, w0, w1) => (w1 > 0.45 ? 'L' : 'D'),
      );
      return;
    }
    const archX = ex - 1.2 + twitchX * 0.4;
    const archY = ey - (isAlert ? 1.8 : isPinned ? -0.4 : 1.0) + twitchY * 0.4;
    const droopX = ex - 7.4 + twitchX;
    const droopY = ey + (isAlert ? 1.6 : isPinned ? 4.0 : 3.2) + twitchY;
    fillTriangle(
      grid,
      ex + 1.6,
      ey + 1.0,
      archX,
      archY,
      ex - 2.6,
      ey + 2.6,
      (x, y, w0, w1) => (w1 > 0.45 ? 'H' : 'L'),
    );
    fillTriangle(
      grid,
      archX,
      archY,
      ex - 2.2,
      ey + 3.0,
      droopX,
      droopY,
      (x, y, w0, w1, w2) => {
        if (w0 > 0.55) return 'H';
        if (w2 > 0.52) return 'D';
        return 'M';
      },
    );
    px(grid, Math.round(ex - 3.2), Math.round(ey + 1.8), 'I');
    px(grid, Math.round(ex - 4.4), Math.round(ey + 2.4), 'i');
    return;
  }

  let earH = 7.6;
  let earHalfW = 3.0;
  let leanX = isFar ? 0.8 : -1.2;

  if (spec.earStyle === 'cropped') {
    // Hunter Doberman: tall razor-sharp cropped pointed ears!
    earH = 9.8;
    earHalfW = 2.05;
    leanX = isFar ? 0.35 : -0.3;
  } else if (spec.earStyle === 'shepherd') {
    earH = 8.6;
    earHalfW = 3.2;
    leanX = isFar ? 0.6 : -0.8;
  } else if (spec.earStyle === 'fluffy') {
    earH = 7.4;
    earHalfW = 3.6;
    leanX = isFar ? 1.0 : -1.4;
  } else if (spec.earStyle === 'noble') {
    earH = 9.0;
    earHalfW = 2.9;
    leanX = isFar ? 0.7 : -0.85;
  } else if (spec.earStyle === 'vigil') {
    // Watcher Nocturnal Wolf: tall alert upright nocturnal ears catching pale-silver moonlight!
    earH = 9.2;
    earHalfW = 2.75;
    leanX = isFar ? 0.45 : -0.75;
  }

  if (isFar) {
    earH *= 0.86;
    earHalfW *= 0.82;
  }
  if (isAlert) {
    earH += 1.3;
    leanX += 0.9;
  } else if (isRelaxed) {
    earH -= 0.7;
    leanX -= 1.0;
  } else if (isPinned) {
    earH -= 3.2;
    leanX -= 4.2;
  }

  const tipX = ex + leanX + twitchX;
  const tipY = Math.max(2, ey - earH + twitchY);

  fillTriangle(
    grid,
    ex - earHalfW,
    ey + 2.4,
    ex + earHalfW,
    ey + 1.8,
    tipX,
    tipY,
    (x, y, w0, w1, w2) => {
      if (isFar) {
        if (spec.hasMoonRim && w2 > 0.65) return 'L'; // subtle depth rim on far ear (no horn glow!)
        if (spec.hasDarkMask && w2 > 0.45) return 'S';
        return w2 > 0.5 ? 'M' : 'D';
      }
      if (spec.hasDarkMask && w2 > 0.62) return 'S';
      if (w0 < 0.5 && w1 > 0.18 && w2 < 0.66 && w2 > 0.08) {
        return w2 > 0.36 ? 'I' : 'i';
      }
      if (spec.hasMoonRim && w0 > 0.64 && w2 > 0.22) return 'H';
      if (w2 > 0.65) return 'L';
      return w0 > w1 ? 'L' : 'D';
    },
  );
}

function drawEyes48(grid, spec, hx, hy, state, frameIdx, lights, pal) {
  const isBlink = state === 'working' && frameIdx === 6;
  const ey = Math.round(hy - 0.6);
  const nearX = Math.round(hx + 0.6);
  const farX = Math.round(hx + (spec.ruffStyle === 'sleek' ? 5.2 : 5.8));

  // Hunter Doberman unmistakable sharp rust-tan eyebrow pips (cleanly separated above K lash!)
  if (spec.isDoberman) {
    px(grid, nearX, ey - 2, 'T');
    px(grid, nearX + 1, ey - 2, 'T');
    px(grid, nearX + 2, ey - 2, 't');
    px(grid, farX, ey - 2, 'T');
    px(grid, farX + 1, ey - 2, 't');
  }

  // Crisp dark eye socket / upper lash frame (ensures Arctic pops boldly on BOTH Dark and Light!)
  if (state !== 'done' && state !== 'issue') {
    px(grid, nearX - 1, ey - 1, 'K');
    px(grid, nearX, ey - 1, 'K');
    px(grid, nearX + 1, ey - 1, 'K');
    px(grid, nearX + 2, ey - 1, 'K');
    px(grid, nearX - 1, ey, 'K');
    px(grid, nearX - 1, ey + 1, 'K');
    px(grid, farX - 1, ey - 1, 'K');
    px(grid, farX, ey - 1, 'K');
    px(grid, farX + 1, ey - 1, 'K');
  }

  // Natural blink on working frame 6
  if (isBlink) {
    px(grid, nearX, ey + 1, 'K');
    px(grid, nearX + 1, ey + 1, 'O');
    px(grid, nearX + 2, ey + 1, 'K');
    px(grid, farX, ey + 1, 'O');
    px(grid, farX + 1, ey + 1, 'K');
    return;
  }

  // WAITING: Calm composed HALF-LIDDED serene eyes (reads crisply even on dark Malinois/Doberman masks!)
  if (state === 'waiting') {
    // Relaxed upper lid
    px(grid, nearX, ey, 'K');
    px(grid, nearX + 1, ey, 'K');
    px(grid, nearX + 2, ey, 'K');
    // Serene calm iris peeking softly underneath with tiny calm catchlight
    px(grid, nearX, ey + 1, 'W');
    px(grid, nearX + 1, ey + 1, 'E');
    px(grid, nearX + 2, ey + 1, 'e');

    px(grid, farX, ey, 'K');
    px(grid, farX + 1, ey, 'K');
    px(grid, farX, ey + 1, 'E');
    px(grid, farX + 1, ey + 1, 'e');
    return;
  }

  // DONE: Truly arched joyful ^ ^ emerald-accented smiling eyes anchored cleanly in dark outline + rosy cheek warmth!
  if (state === 'done') {
    // Near happy arched ^ eye (cleanly preserves Doberman eyebrows & Watcher crescent above!)
    px(grid, nearX - 1, ey + 1, 'K');
    px(grid, nearX, ey, 'e');
    px(grid, nearX + 1, ey - 1, 'E');
    px(grid, nearX + 2, ey, 'e');
    px(grid, nearX + 3, ey + 1, 'K');
    px(grid, nearX + 1, ey, 'K');
    // Rosy cheek warmth right below happy eye!
    px(grid, nearX - 1, ey + 2, 'B');
    px(grid, nearX, ey + 2, 'B');

    // Far happy arched ^ eye
    px(grid, farX - 1, ey + 1, 'K');
    px(grid, farX - 1, ey, 'e');
    px(grid, farX, ey - 1, 'E');
    px(grid, farX + 1, ey, 'e');
    px(grid, farX, ey, 'K');
    px(grid, farX + 1, ey + 1, 'B');

    lights.push([nearX + 1, ey - 0.5, 2.8, pal.E, 0.22]);
    return;
  }

  // ISSUE: Razor-sharp crimson X X fault eyes framed tightly in dark K socket + furrowed brow!
  if (state === 'issue') {
    const hot = frameIdx % 2 === 0;
    // Tight 3x3 dark socket pad behind near X (zero overhang!)
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        px(grid, nearX + dx, ey + dy, 'K');
      }
    }
    // Angry furrowed brow crease angled down toward snout
    px(grid, nearX + 2, ey - 1, 'K');
    // Crisp high-contrast crimson X
    px(grid, nearX - 1, ey - 1, hot ? 'E' : 'e');
    px(grid, nearX + 1, ey - 1, hot ? 'E' : 'e');
    px(grid, nearX, ey, hot ? 'W' : 'E');
    px(grid, nearX - 1, ey + 1, 'E');
    px(grid, nearX + 1, ey + 1, 'E');

    // Tight 3x3 dark socket pad + crisp crimson X on far eye
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        px(grid, farX + dx, ey + dy, 'K');
      }
    }
    px(grid, farX - 1, ey - 1, 'E');
    px(grid, farX + 1, ey - 1, 'E');
    px(grid, farX, ey, hot ? 'W' : 'E');
    px(grid, farX - 1, ey + 1, 'e');
    px(grid, farX + 1, ey + 1, 'e');

    lights.push([nearX, ey, 3.2, pal.E, hot ? 0.28 : 0.16]);
    return;
  }

  // NEEDS_YOU: Wide bright alert amber eyes with expectant sparkle!
  if (state === 'needs_you') {
    const pulse = frameIdx % 4 < 2;
    px(grid, nearX, ey, 'W');
    px(grid, nearX + 1, ey, 'E');
    px(grid, nearX + 2, ey, 'E');
    px(grid, nearX, ey + 1, 'E');
    px(grid, nearX + 1, ey + 1, 'e');
    px(grid, nearX + 2, ey + 1, 'K');

    px(grid, farX, ey, 'W');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX, ey + 1, 'E');
    px(grid, farX + 1, ey + 1, 'K');

    lights.push([nearX + 1, ey, 3.4, pal.E, pulse ? 0.28 : 0.2]);
    lights.push([farX, ey, 2.4, pal.E, 0.18]);
    return;
  }

  // WORKING: Piercing noble 3/4 canine gaze with crisp catchlight shimmer on frames 2-3 (k <= 0.28!)
  const glint = frameIdx === 2 || frameIdx === 3;
  px(grid, nearX, ey, 'W');
  px(grid, nearX + 1, ey, glint ? 'W' : 'E');
  px(grid, nearX + 2, ey, 'e');
  px(grid, nearX, ey + 1, 'e');
  px(grid, nearX + 1, ey + 1, 'E');
  px(grid, nearX + 2, ey + 1, 'K');

  px(grid, farX, ey, 'W');
  px(grid, farX + 1, ey, 'E');
  px(grid, farX, ey + 1, 'e');
  px(grid, farX + 1, ey + 1, 'K');

  lights.push([nearX + 1, ey, 2.8, pal.E, glint ? 0.28 : 0.2]);
  lights.push([farX, ey, 2.2, pal.E, 0.14]);
}

function renderCharacterFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  if (state === 'retired') {
    renderRetiredCurled(grid, arch, frameIdx);
  } else {
    renderGuardianCanine(grid, arch, state, frameIdx, lights, pal);
  }

  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const ch = grid[y][x];
      if (!ch) continue;
      const col = pal[ch];
      if (col !== undefined) p.px(x, y, col);
    }
  }

  if (mod.glowK > 0) {
    for (const [lx, ly, lr, lcol, lk] of lights) {
      const clampedK = Math.min(0.3, lk * (mod.glowK / 0.22));
      p.glow(lx, ly, lr, lcol, clampedK);
    }
    p.glow(23, 44, 9, pal.G, 0.07 * mod.glowK);
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function renderSpecialFrame(arch, frameIdx) {
  const poseState = frameIdx <= 3 ? 'needs_you' : frameIdx <= 8 ? 'done' : 'working';
  const grid = createGrid();
  const pal = buildPaletteMap(arch, poseState);
  const lights = [];

  renderGuardianCanine(grid, arch, poseState, frameIdx % FRAMES, lights, pal);

  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  const burst = frameIdx >= 4 && frameIdx <= 9 ? (frameIdx - 4) / 5 : 0;
  const charge = frameIdx <= 3 ? (frameIdx + 1) / 4 : 0;
  const fade = frameIdx >= 9 ? 1 - (frameIdx - 9) / 3 : 1;

  // Back-layer aura / shockwaves behind character
  if (arch === 'coordinator') {
    const cx = 24;
    const cy = 22;
    if (frameIdx >= 3 && frameIdx <= 10) {
      const r = 5 + (frameIdx - 3) * 2.1;
      const a = Math.max(0.15, (1 - (frameIdx - 3) / 8) * 0.85);
      for (let i = 0; i < 16; i += 1) {
        const ang = (i / 16) * Math.PI * 2 + frameIdx * 0.25;
        const pxX = Math.round(cx + Math.cos(ang) * r);
        const pxY = Math.round(cy + Math.sin(ang) * r);
        if (pxX >= 2 && pxX <= 45 && pxY >= 2 && pxY <= 45) {
          p.dot(pxX, pxY, i % 3 === 0 ? hex('#ffd866') : hex('#38bdf8'), a);
        }
      }
      p.glow(cx, cy, r + 2, hex('#38bdf8'), 0.24 * a);
    }
  } else if (arch === 'alpha') {
    if (frameIdx >= 4 && frameIdx <= 10) {
      const k = (frameIdx - 4) / 6;
      const rx = 8 + k * 11;
      for (let i = 0; i < 14; i += 1) {
        const ang = (i / 14) * Math.PI * 2;
        const pxX = Math.round(23 + Math.cos(ang) * rx);
        const pxY = Math.round(42 + Math.sin(ang) * 3.2);
        if (pxX >= 2 && pxX <= 45 && pxY >= 36 && pxY <= 45) {
          p.dot(pxX, pxY, i % 2 === 0 ? hex('#fde68a') : hex('#f59e0b'), (1 - k) * 0.9);
        }
      }
      p.glow(23, 38, 10 + k * 6, hex('#f59e0b'), 0.26 * (1 - k * 0.7));
    }
  } else if (arch === 'tracker') {
    if (frameIdx >= 2 && frameIdx <= 9) {
      for (let s = 0; s < 4; s += 1) {
        const sy = 16 + s * 6;
        const sx0 = Math.max(3, 18 - (frameIdx % 4) * 3 - s * 2);
        const sx1 = Math.min(44, sx0 + 9);
        p.line(sx0, sy, sx1, sy, s % 2 === 0 ? hex('#22d3ee') : hex('#a5f3fc'), 0.65 * fade);
      }
    }
  } else if (arch === 'sentinel') {
    if (frameIdx >= 3 && frameIdx <= 10) {
      const r = 7 + (frameIdx - 3) * 1.6;
      const a = Math.max(0.15, (1 - (frameIdx - 3) / 8) * 0.85);
      for (let i = 0; i < 6; i += 1) {
        const a0 = (i / 6) * Math.PI * 2 + Math.PI / 6;
        const a1 = ((i + 1) / 6) * Math.PI * 2 + Math.PI / 6;
        const x0 = Math.max(3, Math.min(44, Math.round(23 + Math.cos(a0) * r)));
        const y0 = Math.max(3, Math.min(44, Math.round(25 + Math.sin(a0) * r)));
        const x1 = Math.max(3, Math.min(44, Math.round(23 + Math.cos(a1) * r)));
        const y1 = Math.max(3, Math.min(44, Math.round(25 + Math.sin(a1) * r)));
        p.line(x0, y0, x1, y1, hex('#10b981'), a);
      }
      p.glow(23, 25, r + 3, hex('#10b981'), 0.25 * a);
    }
  }

  // Crisp integer character silhouette
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const ch = grid[y][x];
      if (!ch) continue;
      const col = pal[ch];
      if (col !== undefined) p.px(x, y, col);
    }
  }

  // Eye & collar lights
  for (const [lx, ly, lr, lcol, lk] of lights) {
    p.glow(lx, ly, lr, lcol, Math.min(0.32, lk * 1.15));
  }

  // Foreground bespoke power VFX
  if (arch === 'coordinator') {
    if (charge > 0) {
      p.glow(25, 25, 6, hex('#ffd866'), 0.35 * charge);
      p.px(25, 26, hex('#ffffff'));
    }
    if (frameIdx >= 4 && frameIdx <= 9) {
      const r = 6 + burst * 10;
      for (let i = 0; i < 10; i += 1) {
        const ang = (i / 10) * Math.PI * 2 + burst * 1.4;
        const x = Math.round(25 + Math.cos(ang) * r);
        const y = Math.round(18 + Math.sin(ang) * r * 0.75);
        if (x >= 2 && x <= 45 && y >= 2 && y <= 45) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#38bdf8'));
        }
      }
      p.glow(25, 21, 9, hex('#ffd866'), 0.28 * (1 - burst * 0.5));
    }
  } else if (arch === 'alpha') {
    if (charge > 0) {
      p.glow(28, 19, 5, hex('#f59e0b'), 0.3 * charge);
    }
    if (frameIdx >= 4 && frameIdx <= 9) {
      p.disc(29, 41, 2.6 + burst * 2, hex('#fde68a'), 0.65 * (1 - burst * 0.6));
      p.px(29, 41, hex('#ffffff'));
    }
  } else if (arch === 'tracker') {
    if (frameIdx >= 3 && frameIdx <= 9) {
      const ringX = Math.min(43, 28 + Math.round(burst * 9));
      for (let dy = -5; dy <= 5; dy += 1) {
        const x = ringX - Math.round((dy * dy) / 6);
        if (x >= 3 && x <= 44) {
          p.dot(x, 24 + dy, Math.abs(dy) < 2 ? hex('#ffffff') : hex('#22d3ee'), 0.85 * fade);
        }
      }
      p.glow(ringX, 24, 6, hex('#22d3ee'), 0.3 * fade);
    }
  } else if (arch === 'hunter') {
    if (charge > 0) {
      p.glow(27, 17, 5, hex('#a855f7'), 0.32 * charge);
    }
    if (frameIdx >= 4 && frameIdx <= 9) {
      const k = (frameIdx - 4) / 5;
      const sx = 24 + Math.round(k * 9);
      const sy = 15 + Math.round(k * 9);
      p.line(Math.max(3, sx - 6), Math.max(3, sy - 6), Math.min(44, sx + 5), Math.min(44, sy + 5), hex('#e879f9'), 0.9 * (1 - k * 0.4));
      p.line(Math.max(3, sx - 4), Math.min(44, sy + 5), Math.min(44, sx + 6), Math.max(3, sy - 5), hex('#a855f7'), 0.9 * (1 - k * 0.4));
      p.px(Math.min(44, sx), Math.min(44, sy), hex('#ffffff'));
      p.glow(sx, sy, 7, hex('#a855f7'), 0.34 * (1 - k * 0.5));
    }
  } else if (arch === 'sentinel') {
    if (frameIdx >= 4 && frameIdx <= 9) {
      p.disc(24, 27, 3.2, hex('#6ee7b7'), 0.4 * (1 - burst * 0.6));
      p.px(24, 27, hex('#ffffff'));
    }
  } else if (arch === 'arctic') {
    if (frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      const r = 6 + k * 10;
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 1.8;
        const x = Math.round(23 + Math.cos(ang) * r);
        const y = Math.round(24 + Math.sin(ang) * r * 0.85);
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#bae6fd'));
          if (i % 2 === 0 && x + 1 <= 44 && y + 1 <= 44) {
            p.dot(x + 1, y, hex('#60a5fa'), 0.7 * (1 - k * 0.5));
          }
        }
      }
      p.glow(23, 24, r + 2, hex('#60a5fa'), 0.28 * (1 - k * 0.5));
    }
  } else if (arch === 'watcher') {
    if (frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      for (let i = 0; i < 7; i += 1) {
        const ang = -0.9 + i * 0.3 + k * 0.4;
        const r = 10 + k * 6;
        const x = Math.round(24 + Math.cos(ang) * r);
        const y = Math.round(18 + Math.sin(ang) * r * 0.7);
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i === 3 ? hex('#fde047') : hex('#e0e7ff'));
        }
      }
      const starX = Math.max(4, Math.min(43, 14 + frameIdx * 2));
      const starY = Math.max(4, Math.min(43, 10 + ((frameIdx * 3) % 9)));
      p.px(starX, starY, hex('#fde047'));
      p.glow(24, 18, 9, hex('#818cf8'), 0.28 * (1 - k * 0.5));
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

function buildPreviewSheet(renderedMap, bgRgb) {
  const cols = STATES.length + 4;
  const rows = ARCHETYPES.length;
  const zoom = 3;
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
    STATES.forEach((st, cIdx) => {
      blit(renderedMap[`${arch}:${st}`][0], cIdx, rIdx);
    });
    const workFrames = renderedMap[`${arch}:working`];
    [1, 3, 5, 6].forEach((fIdx, offset) => {
      blit(workFrames[fIdx], STATES.length + offset, rIdx);
    });
  });

  return encodePNG(sheetW, sheetH, out);
}

// Multi-scale readability proof: 96px (2x Stage), 48px (1x Orb), 32px (Compact Avatar) on Dark #0d111b & Light #eef2f7
function buildScalePreview(renderedMap) {
  const colW = 112;
  const bandH = 166;
  const sheetW = ARCHETYPES.length * colW + 24;
  const sheetH = bandH * 2;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let y = 0; y < sheetH; y += 1) {
    const isLight = y >= bandH;
    const bg = isLight ? [238, 242, 247] : [13, 17, 27];
    for (let x = 0; x < sheetW; x += 1) {
      const o = (y * sheetW + x) * 4;
      out[o] = bg[0];
      out[o + 1] = bg[1];
      out[o + 2] = bg[2];
      out[o + 3] = 255;
    }
  }
  const blitScaled = (src, dstX, dstY, dstSize) => {
    for (let y = 0; y < dstSize; y += 1) {
      const sy = Math.min(H - 1, Math.floor((y / dstSize) * H));
      for (let x = 0; x < dstSize; x += 1) {
        const sx = Math.min(W - 1, Math.floor((x / dstSize) * W));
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
    const bx = 16 + idx * colW;
    // Dark band (#0d111b): 96px stage, 48px orb, 32px compact
    blitScaled(src, bx, 10, 96);
    blitScaled(src, bx + 4, 112, 48);
    blitScaled(src, bx + 60, 128, 32);
    // Light band (#eef2f7): 96px stage, 48px orb, 32px compact
    blitScaled(src, bx, bandH + 10, 96);
    blitScaled(src, bx + 4, bandH + 112, 48);
    blitScaled(src, bx + 60, bandH + 128, 32);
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
      frames.push(renderCharacterFrame(arch, state, f));
    }
    renderedMap[`${arch}:${state}`] = frames;
    const png = packHorizontalStrip(frames, W, H);
    const filename = `${arch}-${state}.png`;
    fs.writeFileSync(path.join(OUT_DIR, filename), png);
    totalBytes += png.length;
    manifest[arch][state] = {
      src: `/assets/pixelfx/chars/${filename}`,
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
    src: `/assets/pixelfx/chars/${spFilename}`,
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

fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [13, 17, 27]));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247]));
fs.writeFileSync(PREVIEW_SIZES, buildScalePreview(renderedMap));

const tsSource = `// Auto-generated by scripts/pixelfx/bake-kite-characters.mjs — do not edit manually.

export type KiteCharacterV2Archetype =
  | 'coordinator'
  | 'alpha'
  | 'tracker'
  | 'hunter'
  | 'sentinel'
  | 'arctic'
  | 'watcher';

export type KiteCharacterV2State =
  | 'working'
  | 'waiting'
  | 'needs_you'
  | 'done'
  | 'issue'
  | 'retired';

export interface KiteCharacterStripEntry {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly bytes: number;
}

export interface KiteCharacterPowerEntry extends KiteCharacterStripEntry {
  readonly powerName: string;
  readonly powerAccent: string;
}

export const KITE_CHARACTERS_V2_MANIFEST: Record<
  KiteCharacterV2Archetype,
  Record<KiteCharacterV2State, KiteCharacterStripEntry>
> = ${JSON.stringify(manifest, null, 2)} as const;

export const KITE_CHARACTERS_V2_SPECIALS: Record<
  KiteCharacterV2Archetype,
  KiteCharacterPowerEntry
> = ${JSON.stringify(specialsManifest, null, 2)} as const;

export const KITE_CHARACTERS_V2_TOTAL_BYTES = ${totalBytes};
export const KITE_CHARACTERS_V2_SPECIALS_TOTAL_BYTES = ${specialTotalBytes};
`;

fs.writeFileSync(MANIFEST_OUT, tsSource, 'utf-8');
console.log(
  `Baked ${ARCHETYPES.length * STATES.length} The Pack V4 strips + ${ARCHETYPES.length} special strips: ${(totalBytes / 1024).toFixed(1)} KB base + ${(specialTotalBytes / 1024).toFixed(1)} KB specials.`,
);
console.log(`Preview sheets -> ${PREVIEW_DARK}, ${PREVIEW_LIGHT}, ${PREVIEW_SIZES}`);
