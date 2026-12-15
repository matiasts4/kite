#!/usr/bin/env node
/**
 * Kite "Kittens V4" — Studio-Grade 48x48 3/4 Pixel Kittens Marketplace Pack.
 *
 * 7 Iconic Cat Breeds x 6 States x 8 Frames @ 8fps baked via pixelfx:
 * - coordinator: Tuxedo Monarch   (Royal Navy & White · Gold Bell · Cyan Eyes)
 * - alpha:       Ginger Tabby     (Warm Marmalade · Tiger Stripes · Amber Eyes)
 * - tracker:     Blue Siamese     (Cream & Slate Points · Cyan Ribbon & Gaze)
 * - hunter:      Tortie Prowler   (Obsidian & Copper Blazes · Violet Eyes)
 * - sentinel:    Maine Coon       (Fluffy Forest Tabby · Lynx Ear Tufts · Emerald Eyes)
 * - arctic:      Cloud Persian    (Snow-White Fluff · Cool Silver Shading · Sky-Blue Eyes)
 * - watcher:     Midnight Bombay  (Velvet Obsidian · Blue-Indigo Rim · Moonlit Gold Eyes)
 *
 * Outputs Marketplace Character Pack (schemaVersion: 1):
 * - template-packs/characters/kittens/character-pack.json
 * - template-packs/characters/kittens/preview.png (448x252 exact 16:9 showcase)
 * - template-packs/characters/kittens/sprites/<arch>-<state>.png (42 strips, 384x48)
 * - .kite/scratch/pixelfx-proto/kittens-v4-{dark,light,sizes}.png
 *
 * Usage: node scripts/pixelfx/bake-kite-kittens.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bakePackAuras } from './lib/character-auras.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');

const PACK_DIR = path.join(REPO_ROOT, 'template-packs/characters/kittens');
const SPRITES_DIR = path.join(PACK_DIR, 'sprites');
const PACK_MANIFEST_OUT = path.join(PACK_DIR, 'character-pack.json');
const PACK_PREVIEW_OUT = path.join(PACK_DIR, 'preview.png');

const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/kittens-v4-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/kittens-v4-light.png');
const PREVIEW_SIZES = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/kittens-v4-sizes.png');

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

const ARCHETYPE_META = {
  coordinator: {
    label: 'Tuxedo Monarch',
    subtitle: 'Royal Navy & White · Gold Bell',
    power: { name: 'Cosmic Pounce', accent: '#38bdf8' },
  },
  alpha: {
    label: 'Ginger Tabby',
    subtitle: 'Warm Marmalade · Tiger Stripes',
    power: { name: 'Solar Zoomies', accent: '#f59e0b' },
  },
  tracker: {
    label: 'Blue Siamese',
    subtitle: 'Cream & Slate Points · Cyan Gaze',
    power: { name: 'Frost Whisker', accent: '#22d3ee' },
  },
  hunter: {
    label: 'Tortie Prowler',
    subtitle: 'Obsidian & Copper · Violet Eyes',
    power: { name: 'Void Claw', accent: '#a855f7' },
  },
  sentinel: {
    label: 'Maine Coon',
    subtitle: 'Fluffy Forest Tabby · Ear Lynx Tufts',
    power: { name: 'Emerald Purr Shield', accent: '#10b981' },
  },
  arctic: {
    label: 'Cloud Persian',
    subtitle: 'Snow-White Fluff · Sky-Blue Eyes',
    power: { name: 'Snowball Leap', accent: '#60a5fa' },
  },
  watcher: {
    label: 'Midnight Bombay',
    subtitle: 'Velvet Obsidian · Moonlit Gold Eyes',
    power: { name: 'Moonbeam Wink', accent: '#818cf8' },
  },
};

const KITTEN_SPECS = {
  coordinator: {
    // Tuxedo Monarch: regal royal navy/black tuxedo cat, crisp white bib/muzzle/mittens/tail tip, gold bell, cyan eyes
    pal: {
      O: '#060914',
      o: '#1b264a',
      H: '#6f92db',
      L: '#395294',
      M: '#223363',
      D: '#141f40',
      X: '#0a1024',
      R: '#f7faff', // crisp white tuxedo bib/muzzle/mittens
      r: '#bfd0ed',
      C: '#ffd166', // royal gold collar & bell
      c: '#b57414',
      I: '#6b3e5c', // warm rose-mauve inner ear
      i: '#f29eb9',
      N: '#ff8aa8', // cute pink nose
      n: '#c44d6e',
      E: '#38eeff', // bright electric cyan eyes
      e: '#087fb8',
      S: '#141d3b',
      K: '#f7a8c0', // subtle blush
    },
    breed: 'tuxedo',
    earH: 7.4,
    earW: 3.8,
    earSpread: 5.7,
    headRx: 9.4,
    headRy: 7.7,
    bodyRx: 7.2,
    bodyRy: 7.8,
    tailThick: 2.2,
    hasCollarBell: true,
    hasRibbon: false,
    hasTabbyStripes: false,
    hasLynxTufts: false,
    hasMoonRim: false,
    isTortie: false,
    isSiamese: false,
    isFluffyCloud: false,
    isPersian: false,
  },
  alpha: {
    // Ginger Tabby: charismatic warm marmalade orange mackerel tabby, dark forehead M-mark, striped tail, amber eyes
    pal: {
      O: '#170904',
      o: '#592710',
      H: '#ffdb94',
      L: '#faa243',
      M: '#de6f21',
      D: '#a64210',
      X: '#662307',
      R: '#fff4db', // warm cream muzzle/bib/socks
      r: '#e6c28e',
      C: '#faa243',
      c: '#a64210',
      I: '#8c443c',
      i: '#f7a39e',
      N: '#ff8599',
      n: '#bf4b60',
      E: '#ffd038', // warm glowing amber eyes
      e: '#b85404',
      S: '#752807', // crisp dark marmalade tabby stripes & M-mark
      K: '#ffb88c',
    },
    breed: 'tabby',
    earH: 7.0,
    earW: 3.8,
    earSpread: 5.8,
    headRx: 9.6,
    headRy: 7.8,
    bodyRx: 7.5,
    bodyRy: 7.8,
    tailThick: 2.35,
    hasCollarBell: false,
    hasRibbon: false,
    hasTabbyStripes: true,
    hasLynxTufts: false,
    hasMoonRim: false,
    isTortie: false,
    isSiamese: false,
    isFluffyCloud: false,
    isPersian: false,
  },
  tracker: {
    // Blue Siamese: sleek cream/silver-point Siamese with dark slate mask/ears/paws/tail, sapphire-cyan eyes, cyan ribbon collar
    pal: {
      O: '#090d1a',
      o: '#33425e',
      H: '#fcf9f2', // silky warm pearl cream
      L: '#ede8de',
      M: '#cbd0db',
      D: '#8290ab',
      X: '#465470',
      R: '#faf7f0',
      r: '#ccd2de',
      C: '#24ebff', // vibrant cyan ribbon collar
      c: '#0a82a3',
      I: '#4e3c54',
      i: '#d1a3bc',
      N: '#282033', // dark seal-point Siamese nose
      n: '#574a66',
      E: '#2ef2ff', // piercing sapphire-cyan gaze
      e: '#087cb5',
      S: '#303d59', // dark slate-blue Siamese points
      K: '#b5bfd4',
    },
    breed: 'siamese',
    earH: 8.4,
    earW: 3.8,
    earSpread: 6.0,
    headRx: 8.8,
    headRy: 7.2,
    bodyRx: 6.2,
    bodyRy: 8.0,
    tailThick: 1.8,
    hasCollarBell: false,
    hasRibbon: true,
    hasTabbyStripes: false,
    hasLynxTufts: false,
    hasMoonRim: false,
    isTortie: false,
    isSiamese: true,
    isFluffyCloud: false,
    isPersian: false,
  },
  hunter: {
    // Tortie Prowler: sleek obsidian tortoiseshell/halloween cat with vivid copper blaze patches, sharp tall ears, violet eyes
    pal: {
      O: '#06040c',
      o: '#241e38',
      H: '#6b6091',
      L: '#3d3659',
      M: '#241f38',
      D: '#151121',
      X: '#0b0814',
      R: '#f28c38', // vivid copper blaze patch
      r: '#a84c16',
      C: '#ffba5e', // bright gold-copper fleck
      c: '#8c3c12',
      I: '#522c40',
      i: '#cf7c95',
      N: '#de7e72',
      n: '#8c433b',
      E: '#d994ff', // glowing vivid violet eyes
      e: '#8438f0',
      S: '#ffba5e', // warm amber-copper blaze highlight
      K: '#f28c38',
    },
    breed: 'panther',
    earH: 8.6,
    earW: 3.6,
    earSpread: 5.6,
    headRx: 9.0,
    headRy: 7.4,
    bodyRx: 6.9,
    bodyRy: 7.8,
    tailThick: 2.0,
    hasCollarBell: false,
    hasRibbon: false,
    hasTabbyStripes: false,
    hasLynxTufts: false,
    hasMoonRim: false,
    isTortie: true,
    isSiamese: false,
    isFluffyCloud: false,
    isPersian: false,
  },
  sentinel: {
    // Maine Coon: majestic broad-ruffed fluffy forest tabby with dramatic lynx ear tufts, thick plumed tail, emerald eyes
    pal: {
      O: '#060c0a',
      o: '#22332c',
      H: '#8fb0a0',
      L: '#59786a',
      M: '#354c42',
      D: '#203029',
      X: '#121d18',
      R: '#f7e5c3', // lush layered warm cream-sable ruff/mane
      r: '#c4a67c',
      C: '#38f0ab',
      c: '#0c7d56',
      I: '#543c40',
      i: '#de969c',
      N: '#e88796',
      n: '#964855',
      E: '#33f7ad', // luminous emerald eyes
      e: '#088c5b',
      S: '#192621', // forest tabby stripe accent
      K: '#d9bfa0',
    },
    breed: 'mainecoon',
    earH: 8.2,
    earW: 4.0,
    earSpread: 5.9,
    headRx: 9.7,
    headRy: 7.7,
    bodyRx: 8.2,
    bodyRy: 7.8,
    tailThick: 3.15,
    hasCollarBell: false,
    hasRibbon: false,
    hasTabbyStripes: false,
    hasLynxTufts: true,
    hasMoonRim: false,
    isTortie: false,
    isSiamese: false,
    isFluffyCloud: true,
    isPersian: false,
  },
  arctic: {
    // Cloud Persian: ultra-fluffy snow-white Persian with cool glacier-silver shading, dark-socketed sky-blue eyes
    pal: {
      O: '#162440', // crisp deep navy-slate outline so snow-white pops on Light & Dark!
      o: '#486694',
      H: '#ffffff',
      L: '#f4f8ff',
      M: '#d9e8f9',
      D: '#9fbde0',
      X: '#6687b5',
      R: '#ffffff',
      r: '#dceafa',
      C: '#5ec2ff',
      c: '#2563eb',
      I: '#839bc4',
      i: '#fabcd2', // delicate pastel pink inner ears
      N: '#ff94b3',
      n: '#cc5c7d',
      E: '#33cbff', // crisp sky-blue eyes
      e: '#125ec4',
      S: '#8aaad6',
      K: '#ffd4e2', // soft rosy cheek blush
    },
    breed: 'persian',
    earH: 6.6,
    earW: 3.9,
    earSpread: 6.2,
    headRx: 10.2,
    headRy: 7.8,
    bodyRx: 8.2,
    bodyRy: 7.5,
    tailThick: 3.2,
    hasCollarBell: false,
    hasRibbon: false,
    hasTabbyStripes: false,
    hasLynxTufts: false,
    hasMoonRim: false,
    isTortie: false,
    isSiamese: false,
    isFluffyCloud: true,
    isPersian: true,
  },
  watcher: {
    // Midnight Bombay: sleek jet-black velvet Bombay with cool blue-indigo moonlight rim light & glowing moon-gold eyes
    pal: {
      O: '#04050d',
      o: '#1b2447',
      H: '#99bcff', // crisp cool blue-indigo moonlight rim
      L: '#3d4a75', // deep velvet obsidian sheen (never washed-out grey!)
      M: '#1e243d',
      D: '#111529',
      X: '#080a17',
      R: '#6883c4',
      r: '#2c375c',
      C: '#ffd43b',
      c: '#a6610c',
      I: '#2a2e52',
      i: '#747ab0',
      N: '#656e9c',
      n: '#313859',
      E: '#ffdb3d', // glowing moon-gold eyes
      e: '#c46606',
      S: '#dce8ff', // silver-blue starlight glint
      K: '#384370',
    },
    breed: 'bombay',
    earH: 7.6,
    earW: 3.8,
    earSpread: 5.6,
    headRx: 9.2,
    headRy: 7.6,
    bodyRx: 7.0,
    bodyRy: 7.9,
    tailThick: 2.15,
    hasCollarBell: false,
    hasRibbon: false,
    hasTabbyStripes: false,
    hasLynxTufts: false,
    hasMoonRim: true,
    isTortie: false,
    isSiamese: false,
    isFluffyCloud: false,
    isPersian: false,
  },
};

const STATE_MODIFIERS = {
  working: { eyeHex: null, eyeDeep: null, glowHex: null, dim: 1.0, glowK: 0.22 },
  waiting: { eyeHex: null, eyeDeep: null, glowHex: '#64748b', dim: 0.93, glowK: 0.06 },
  needs_you: { eyeHex: '#ffd84d', eyeDeep: '#d97706', glowHex: '#fbbf24', dim: 1.0, glowK: 0.3 },
  done: { eyeHex: '#34f5a8', eyeDeep: '#059669', glowHex: '#34f5a8', dim: 1.0, glowK: 0.24 },
  issue: { eyeHex: '#ff5277', eyeDeep: '#be123c', glowHex: '#fb7185', dim: 0.97, glowK: 0.28 },
  retired: { eyeHex: '#64748b', eyeDeep: '#334155', glowHex: '#475569', dim: 0.78, glowK: 0.0 },
};

function adjustColor(hexStr, dimFactor, isRetired) {
  if (dimFactor >= 0.99 && !isRetired) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (isRetired) {
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.58 + l * 0.42) * dimFactor);
    g = Math.round((g * 0.58 + l * 0.42) * dimFactor);
    b = Math.round((b * 0.65 + l * 0.35) * Math.min(1, dimFactor + 0.07));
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
  const spec = KITTEN_SPECS[arch];
  const mod = STATE_MODIFIERS[state];
  const isRetired = state === 'retired';
  const out = {};
  for (const [k, v] of Object.entries(spec.pal)) {
    out[k] = adjustColor(v, mod.dim, isRetired);
  }
  if (mod.eyeHex) out.E = adjustColor(mod.eyeHex, isRetired ? 0.75 : 1.0, isRetired);
  if (mod.eyeDeep) out.e = adjustColor(mod.eyeDeep, isRetired ? 0.75 : 1.0, isRetired);
  out.W = isRetired ? adjustColor('#b8c7de', 0.75, true) : hex('#ffffff');
  out.G = adjustColor(mod.glowHex ?? spec.pal.E, isRetired ? 0.4 : 0.9, isRetired);
  out.Z = adjustColor('#9db5db', 0.85, false); // soft sleeping z accent
  return out;
}

/* ============================================================================
   INTEGER PIXEL GRID PRIMITIVES (48x48)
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
  const steps = Math.max(10, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 3));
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

function fillCubicBezierTube(grid, p0, p1, p2, p3, rStart, rMid, rEnd, fn) {
  const steps = 44;
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const inv = 1 - u;
    const cx =
      inv * inv * inv * p0[0] +
      3 * inv * inv * u * p1[0] +
      3 * inv * u * u * p2[0] +
      u * u * u * p3[0];
    const cy =
      inv * inv * inv * p0[1] +
      3 * inv * inv * u * p1[1] +
      3 * inv * u * u * p2[1] +
      u * u * u * p3[1];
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

function applySelectiveOutline(grid) {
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
        (dn === 'H' || rt === 'H' || dn === 'L' || rt === 'L' || dn === 'R');
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function coatShade(nx, ny, bias = 0) {
  const v = -nx * 0.55 - ny * 0.72 + bias;
  if (v > 0.62) return 'H';
  if (v > 0.14) return 'L';
  if (v > -0.34) return 'M';
  if (v > -0.76) return 'D';
  return 'X';
}

/* ============================================================================
   RETIRED POSE — Cozy Curled-Up Sleeping Loaf / Croissant Ball (48x48)
   ============================================================================ */

function renderRetiredKitten(grid, arch, frameIdx) {
  const spec = KITTEN_SPECS[arch];
  const breatheY = frameIdx >= 4 && frameIdx <= 6 ? -0.75 : 0;
  const gy = 42;

  // Plush curled sleeping body filling generous cozy footprint
  fillEllipse(grid, 21.0, gy - 7.2 + breatheY, 13.8, 7.6, (x, y, nx, ny) => {
    if (ny > 0.74) return 'X';
    if (spec.hasMoonRim && ny < -0.78) return 'H';
    if ((spec.hasTabbyStripes || spec.breed === 'mainecoon') && Math.abs(Math.sin(nx * 6.8 + ny * 1.4)) > 0.74 && ny < 0.35) {
      return 'S';
    }
    if (spec.isTortie && ((nx > 0.08 && ny > -0.1 && ny < 0.5) || (nx < -0.45 && ny < 0.1))) {
      return ny < 0.18 ? 'S' : 'R';
    }
    if (spec.isSiamese && ny > 0.38) return 'D';
    return coatShade(nx, ny, spec.hasMoonRim ? -0.18 : -0.02);
  });

  // Subtle dark shadow crease separating curled back from wrapped tail
  for (let x = 11; x <= 29; x += 1) {
    px(grid, x, gy - 2.0, 'X');
  }

  // Lush tail wrapped snugly around front & nose
  const tailR = spec.tailThick * 1.12;
  fillCubicBezierTube(
    grid,
    [8.2, gy - 4.6],
    [6.8, gy + 0.4],
    [20.5, gy + 0.8],
    [31.5, gy - 1.8],
    tailR * 0.86,
    tailR,
    tailR * 0.84,
    (x, y, nx, ny, d, u) => {
      if (spec.hasTabbyStripes && Math.floor(u * 7) % 2 === 1) return 'S';
      if (u > 0.68) {
        if (arch === 'coordinator') return 'R';
        if (spec.isSiamese) return 'S';
        if (spec.isPersian) return 'D';
        if (spec.isTortie) return u > 0.84 ? 'S' : 'R';
      }
      if (spec.hasMoonRim && ny < -0.58) return 'H';
      if (spec.breed === 'mainecoon') {
        if (ny > 0.5 && u > 0.2 && u < 0.85) return 'r';
        if (Math.floor(u * 6) % 2 === 1 && ny < 0.1) return 'S';
        return ny < -0.22 ? 'L' : ny > 0.32 ? 'D' : 'M';
      }
      return ny < -0.22 ? 'L' : ny > 0.36 ? 'D' : 'M';
    },
  );

  // Tucked sleeping head resting comfortably on paws
  const hx = 29.8;
  const hy = gy - 10.4 + breatheY * 0.45;

  // Far ear poking up clearly
  const earScale = Math.max(5.8, spec.earH * 0.84);
  fillTriangle(
    grid,
    hx + 0.8,
    hy - 3.6,
    hx + 4.4,
    hy - earScale - 1.2,
    hx + 6.6,
    hy - 2.0,
    (x, y, w0, w1, w2) => {
      if (spec.isSiamese) return 'S';
      if (spec.isPersian) return 'D';
      return w2 > 0.5 ? 'M' : 'D';
    },
  );
  if (spec.hasLynxTufts) {
    px(grid, hx + 4.2, hy - earScale - 1.6, 'L');
    px(grid, hx + 4.8, hy - earScale - 2.2, 'H');
  }

  // Fluffy cheek tuft for Maine Coon & Cloud Persian
  if (spec.isFluffyCloud) {
    fillEllipse(grid, hx - 7.0, hy + 2.2, 2.3, 2.0, 'R');
    fillEllipse(grid, hx + 6.8, hy + 2.2, 2.1, 1.9, 'r');
  }

  // Sleeping cranium (slightly fuller for crisp 1x readability)
  fillEllipse(grid, hx, hy, 8.2, 6.6, (x, y, nx, ny) => {
    if (spec.hasMoonRim && ny < -0.8) return 'H';
    if (spec.isSiamese && nx > 0.1 && ny > -0.18) return 'S';
    if (spec.breed === 'tuxedo' && ny > 0.18 && nx > -0.15) return ny > 0.68 ? 'r' : 'R';
    if (spec.isTortie && nx > 0.15 && ny > 0.05) return ny < 0.35 ? 'S' : 'R';
    if ((spec.hasTabbyStripes || spec.breed === 'mainecoon') && ny < -0.2 && Math.abs(nx) < 0.48) {
      if (Math.abs(nx) < 0.12 || Math.abs(nx - 0.32) < 0.1 || Math.abs(nx + 0.3) < 0.1) return 'S';
    }
    if (spec.isFluffyCloud && ny > 0.38) return 'R';
    return coatShade(nx, ny, spec.hasMoonRim ? -0.14 : 0.05);
  });

  // Near triangular cat ear with centered pink pocket
  fillTriangle(
    grid,
    hx - 6.2,
    hy - 2.4,
    hx - 0.2,
    hy - 3.6,
    hx - 3.8,
    hy - earScale - 1.5,
    (x, y, w0, w1, w2) => {
      if (w0 > 0.16 && w1 > 0.16 && w2 > 0.14 && w2 < 0.64) return w2 > 0.36 ? 'I' : 'i';
      if (spec.isSiamese) return 'S';
      if (spec.isPersian) return w2 > 0.45 ? 'D' : 'M';
      if (spec.isTortie && w2 > 0.55) return 'R';
      return w0 > w1 ? 'L' : 'M';
    },
  );
  if (spec.hasLynxTufts) {
    px(grid, hx - 3.8, hy - earScale - 1.9, 'L');
    px(grid, hx - 4.3, hy - earScale - 2.5, 'H');
  }

  // Serene curved closed sleeping eye (4px crescent) + cute little nose
  px(grid, hx + 0.2, hy + 0.4, 'X');
  px(grid, hx + 1.2, hy + 1.2, 'O');
  px(grid, hx + 2.2, hy + 1.2, 'O');
  px(grid, hx + 3.2, hy + 0.4, 'X');
  if (spec.hasMoonRim) {
    px(grid, hx + 1.2, hy + 2.0, 'L');
    px(grid, hx + 2.2, hy + 2.0, 'L');
  }

  // Cute tiny nose resting near curled paws
  px(grid, hx + 4.2, hy + 2.2, 'N');
  px(grid, hx + 5.0, hy + 2.2, 'n');

  // Subtle collar hint on coordinator / tracker
  if (spec.hasCollarBell) {
    px(grid, hx - 3.0, hy + 5.6, 'C');
    px(grid, hx - 2.0, hy + 5.8, 'W');
    px(grid, hx - 1.0, hy + 5.6, 'c');
  } else if (spec.hasRibbon) {
    px(grid, hx - 2.8, hy + 5.6, 'C');
    px(grid, hx - 1.8, hy + 5.7, 'c');
  }

  applySelectiveOutline(grid);

  // Tiny soft floating 'z' drifting up cleanly AFTER outline
  const zRise = Math.floor(frameIdx / 2);
  const zx = 36 + (frameIdx % 4 < 2 ? 0 : 1);
  const zy = 20 - zRise;
  if (frameIdx < 7) {
    px(grid, zx, zy, 'Z');
    px(grid, zx + 1, zy, 'Z');
    px(grid, zx + 2, zy, 'Z');
    px(grid, zx + 1, zy + 1, 'Z');
    px(grid, zx, zy + 2, 'Z');
    px(grid, zx + 1, zy + 2, 'Z');
    px(grid, zx + 2, zy + 2, 'Z');
  }
}

/* ============================================================================
   SCULPTED 3/4 KITTEN RENDERER (48x48 active states)
   ============================================================================ */

function drawKittenEar(grid, spec, ex, ey, isFar, state, frameIdx) {
  const isPinned = state === 'issue';
  const isRelaxed = state === 'waiting';
  const isAlert = state === 'needs_you';
  // Connected ear flick on working frame 3!
  const twitchX = state === 'working' && !isFar && frameIdx === 3 ? -1.4 : 0;
  const twitchY = state === 'working' && !isFar && frameIdx === 3 ? 0.8 : 0;

  let earH = spec.earH;
  let earW = spec.earW;
  let leanX = isFar ? 1.2 : -1.4;

  if (isFar) {
    earH *= 0.88;
    earW *= 0.86;
  }
  if (isAlert) {
    earH += 1.2;
    leanX += isFar ? 0.3 : -0.3;
  } else if (isRelaxed) {
    earH -= 0.7;
    leanX += isFar ? 0.8 : -0.9;
  } else if (isPinned) {
    // Classic Halloween startled cat: ears pinned flat back/sideways!
    earH -= 3.6;
    leanX = isFar ? 3.2 : -4.4;
  }

  const tipX = ex + leanX + twitchX;
  const tipY = ey - earH + twitchY;

  fillTriangle(
    grid,
    ex - earW,
    ey + 2.0,
    ex + earW,
    ey + 1.8,
    tipX,
    tipY,
    (x, y, w0, w1, w2) => {
      if (isFar) {
        // Subtle inner ear peek on far ear (centered right-facing)
        if (!isPinned && w0 > 0.24 && w1 > 0.16 && w2 > 0.14 && w2 < 0.56) {
          return 'I';
        }
        if (spec.isSiamese) return w2 > 0.22 ? 'S' : 'D';
        if (spec.isPersian) return w2 > 0.42 ? 'D' : 'M';
        if (spec.hasMoonRim && w0 > 0.5 && w2 > 0.4) return 'H';
        if (spec.isTortie && w2 > 0.45) return w2 > 0.72 ? 'S' : 'R';
        return w2 > 0.5 ? 'M' : 'D';
      }
      // Symmetrically centered warm pink inner-ear pocket (NEVER bleeds out outer edge!)
      if (!isPinned && w0 > 0.16 && w1 > 0.18 && w2 > 0.14 && w2 < 0.64) {
        return w2 > 0.42 ? 'I' : 'i';
      }
      if (spec.isSiamese && w2 > 0.2) return 'S';
      if (spec.isPersian && w2 > 0.5) return 'D';
      if (spec.isTortie && w2 > 0.55) return w2 > 0.78 ? 'S' : 'R';
      if (spec.hasMoonRim && w0 > 0.56 && w2 > 0.26) return 'H';
      if (w2 > 0.72) return 'L';
      return w0 > w1 ? 'L' : 'D';
    },
  );

  // Maine Coon bushy feathered lynx ear tufts (seamless triangular plume, zero detached antennae!)
  if (spec.hasLynxTufts && !isPinned) {
    const dir = isFar ? 0.5 : -0.6;
    fillTriangle(
      grid,
      tipX - 1.2,
      tipY + 0.8,
      tipX + 1.2,
      tipY + 0.8,
      tipX + dir * 2.0,
      tipY - 2.4,
      (x, y, w0, w1, w2) => (w2 > 0.55 ? 'H' : 'L'),
    );
    // Fluffy inner ear furnishings
    if (!isFar) {
      px(grid, ex - 0.4, ey + 0.4, 'R');
      px(grid, ex + 0.4, ey - 0.2, 'r');
    }
  }
}

function drawKittenEyes(grid, spec, hx, hy, state, frameIdx, lights, pal) {
  const isBlink = state === 'working' && frameIdx === 6;
  const ey = Math.round(hy - 0.5);
  // 3/4 perspective big anime-pixel eye centers
  const nearX = Math.round(hx - 2.4); // 4px wide: nearX .. nearX+3
  const farX = Math.round(hx + 4.2);  // 3px wide: farX .. farX+2

  // Working blink OR Waiting full-blink frames (5..6): serene curved closed lashes
  if (isBlink || (state === 'waiting' && (frameIdx === 5 || frameIdx === 6))) {
    px(grid, nearX - 1, ey + 1, 'X');
    px(grid, nearX, ey + 1, 'O');
    px(grid, nearX + 1, ey + 2, 'O');
    px(grid, nearX + 2, ey + 2, 'O');
    px(grid, nearX + 3, ey + 1, 'X');

    px(grid, farX, ey + 2, 'O');
    px(grid, farX + 1, ey + 2, 'O');
    px(grid, farX + 2, ey + 1, 'X');
    return;
  }

  // Waiting (calm sleepy half-lidded kitten gaze — super legible on dark & light coats!)
  if (state === 'waiting') {
    // Heavy relaxed upper eyelid
    px(grid, nearX - 1, ey + 1, 'X');
    px(grid, nearX, ey, 'O');
    px(grid, nearX + 1, ey, 'O');
    px(grid, nearX + 2, ey, 'O');
    px(grid, nearX + 3, ey, 'O');
    // Calm half-open sleepy gleam beneath lid
    px(grid, nearX, ey + 1, 'W');
    px(grid, nearX + 1, ey + 1, 'O');
    px(grid, nearX + 2, ey + 1, 'E');
    px(grid, nearX + 3, ey + 1, 'e');
    px(grid, nearX, ey + 2, 'e');
    px(grid, nearX + 1, ey + 2, 'E');
    px(grid, nearX + 2, ey + 2, 'e');

    px(grid, farX, ey, 'O');
    px(grid, farX + 1, ey, 'O');
    px(grid, farX + 2, ey, 'O');
    px(grid, farX, ey + 1, 'W');
    px(grid, farX + 1, ey + 1, 'O');
    px(grid, farX + 2, ey + 1, 'e');
    px(grid, farX, ey + 2, 'e');
    px(grid, farX + 1, ey + 2, 'E');
    return;
  }

  // Done: joyful purring ^ ^ happy eyes with crisp dark outline for Arctic & Light contrast!
  if (state === 'done') {
    // Near happy arc (smooth 5px arch)
    px(grid, nearX - 1, ey + 1, 'O');
    px(grid, nearX, ey, 'O');
    px(grid, nearX + 1, ey - 1, 'O');
    px(grid, nearX + 2, ey, 'O');
    px(grid, nearX + 3, ey + 1, 'O');
    // Glowing emerald/happy rim tucked under arc
    px(grid, nearX, ey + 1, 'e');
    px(grid, nearX + 1, ey, 'E');
    px(grid, nearX + 2, ey + 1, 'e');

    // Far happy arc (smooth 3px arch — zero jagged step!)
    px(grid, farX, ey, 'O');
    px(grid, farX + 1, ey - 1, 'O');
    px(grid, farX + 2, ey, 'O');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX, ey + 1, 'e');
    px(grid, farX + 2, ey + 1, 'e');

    // Cute rosy happy cheek blush pixels
    px(grid, nearX - 1, ey + 3, 'K');
    px(grid, farX + 2, ey + 3, 'K');

    lights.push([nearX + 1, ey, 3.2, pal.E, 0.2]);
    return;
  }

  // Issue: startled Halloween wide crimson eyes with pinpoint pupil & furrowed startled brow!
  if (state === 'issue') {
    const hot = frameIdx % 2 === 0;
    // Angled startled brow
    px(grid, nearX - 1, ey - 1, 'O');
    px(grid, nearX, ey - 1, 'O');
    px(grid, nearX + 1, ey - 1, 'O');
    px(grid, nearX + 2, ey - 1, 'O');
    px(grid, nearX + 3, ey, 'O');

    // Wide startled near eye (crimson glowing iris + sharp pinpoint pupil!)
    px(grid, nearX, ey, hot ? 'W' : 'E');
    px(grid, nearX + 1, ey, 'E');
    px(grid, nearX + 2, ey, 'e');
    px(grid, nearX, ey + 1, 'E');
    px(grid, nearX + 1, ey + 1, 'O'); // tiny startled pinpoint pupil!
    px(grid, nearX + 2, ey + 1, 'E');
    px(grid, nearX, ey + 2, 'e');
    px(grid, nearX + 1, ey + 2, 'E');
    px(grid, nearX + 2, ey + 2, 'O');

    // Wide startled far eye
    px(grid, farX, ey - 1, 'O');
    px(grid, farX + 1, ey - 1, 'O');
    px(grid, farX + 2, ey - 1, 'O');
    px(grid, farX, ey, hot ? 'W' : 'E');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX + 2, ey, 'e');
    px(grid, farX, ey + 1, 'E');
    px(grid, farX + 1, ey + 1, 'O');
    px(grid, farX + 2, ey + 1, 'e');
    px(grid, farX, ey + 2, 'e');
    px(grid, farX + 1, ey + 2, 'e');

    lights.push([nearX + 1, ey + 1, 3.6, pal.E, hot ? 0.3 : 0.18]);
    lights.push([farX + 1, ey + 1, 2.5, pal.E, hot ? 0.22 : 0.12]);
    return;
  }

  // Working & Needs You: BIG expressive 4x3 glossy anime-pixel cat eyes!
  const isNeedsYou = state === 'needs_you';
  const glint = isNeedsYou ? frameIdx % 4 < 2 : frameIdx === 2 || frameIdx === 3;

  // Curved dark upper eyelash / socket anchor (makes Arctic, Tabby & Siamese pop cleanly!)
  px(grid, nearX - 1, ey, 'O');
  px(grid, nearX - 1, ey + 1, 'X');
  px(grid, nearX, ey - 1, 'O');
  px(grid, nearX + 1, ey - 1, 'O');
  px(grid, nearX + 2, ey - 1, 'O');
  px(grid, nearX + 3, ey - 1, 'O');

  px(grid, farX, ey - 1, 'O');
  px(grid, farX + 1, ey - 1, 'O');
  px(grid, farX + 2, ey - 1, 'O');

  // Near eye (4x3 glossy marble iris + crisp white catchlight + vertical feline pupil)
  px(grid, nearX, ey, 'W');
  px(grid, nearX + 1, ey, isNeedsYou ? 'W' : 'O');
  px(grid, nearX + 2, ey, 'E');
  px(grid, nearX + 3, ey, 'e');

  px(grid, nearX, ey + 1, 'E');
  px(grid, nearX + 1, ey + 1, 'O'); // feline vertical pupil core
  px(grid, nearX + 2, ey + 1, isNeedsYou ? 'O' : 'E');
  px(grid, nearX + 3, ey + 1, 'e');

  px(grid, nearX, ey + 2, 'e');
  px(grid, nearX + 1, ey + 2, 'E');
  px(grid, nearX + 2, ey + 2, glint ? 'W' : 'E');
  px(grid, nearX + 3, ey + 2, 'X');

  // Far eye (3x3 in 3/4 perspective)
  px(grid, farX, ey, 'W');
  px(grid, farX + 1, ey, isNeedsYou ? 'E' : 'O');
  px(grid, farX + 2, ey, 'e');

  px(grid, farX, ey + 1, 'E');
  px(grid, farX + 1, ey + 1, 'O');
  px(grid, farX + 2, ey + 1, 'e');

  px(grid, farX, ey + 2, 'e');
  px(grid, farX + 1, ey + 2, glint ? 'W' : 'E');
  px(grid, farX + 2, ey + 2, 'X');

  lights.push([nearX + 1, ey + 1, isNeedsYou ? 3.8 : 3.2, pal.E, glint ? 0.28 : 0.18]);
  lights.push([farX + 1, ey + 1, 2.4, pal.E, 0.14]);
}

function renderActiveKitten(grid, arch, state, frameIdx, lights, pal) {
  const spec = KITTEN_SPECS[arch];
  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const lagSin = Math.sin(ph - 0.9);
  const lagCos = Math.cos(ph - 0.9);

  const breathe = frameIdx >= 3 && frameIdx <= 6 ? 1 : 0;
  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';

  const alertHop = isAlert && (frameIdx === 1 || frameIdx === 2) ? -1.4 : 0;
  const doneBob = isDone && (frameIdx === 2 || frameIdx === 3) ? -1.2 : 0;
  const glitchX = isIssue && (frameIdx === 1 || frameIdx === 5) ? (frameIdx === 1 ? -1 : 1) : 0;

  const gx = 24.5 + glitchX;
  const gy = 43 + alertHop + doneBob;

  // --- LAYER 1: LUSH ANIMATED CURLING CAT TAIL ---
  const wagFreq = isDone ? 2 : 1;
  const midSwayX = Math.sin(ph * wagFreq) * (isDone ? 2.6 : isWaiting ? 0.9 : 1.9);
  const tipSwayX = isDone
    ? Math.sin(ph * 2 - 0.8) * 4.2
    : isWaiting
      ? lagSin * 1.4
      : lagSin * 3.0;
  const tipSwayY = lagCos * (isWaiting ? 0.6 : 1.5);

  const shadeTail = (x, y, nx, ny, d, u) => {
    if (spec.hasTabbyStripes && Math.floor(u * 6.5) % 2 === 1) return 'S';
    if (u > 0.74) {
      if (arch === 'coordinator') return 'R';
      if (spec.isSiamese) return 'S';
      if (spec.isPersian) return 'D';
      if (spec.isTortie) return u > 0.86 ? 'S' : 'R';
    }
    if (spec.isSiamese && u > 0.38) return u > 0.62 ? 'S' : 'D';
    if (spec.hasMoonRim && nx < -0.55 && ny < -0.05) return 'H';
    if (spec.breed === 'mainecoon') {
      if (ny > 0.56 && u > 0.18 && u < 0.82) return 'r';
      if (Math.floor(u * 5.5) % 2 === 1 && ny < 0.22) return 'S';
      return coatShade(nx, ny, 0.06);
    }
    return coatShade(nx, ny, spec.hasMoonRim ? -0.18 + u * 0.1 : u * 0.14);
  };

  if (isIssue) {
    // Classic Halloween startled cat: HUGE puffed-up bottle-brush tail towering high on left!
    fillCubicBezierTube(
      grid,
      [gx - 9.0, gy - 14.0],
      [gx - 15.8, gy - 17.5],
      [gx - 16.8 + tipSwayX * 0.3, gy - 26.5],
      [gx - 12.2 + tipSwayX * 0.5, gy - 32.5],
      2.6,
      3.9,
      2.8,
      shadeTail,
    );
    // Crisp bristled fur spikes along puffed tail
    px(grid, gx - 18.2, gy - 21.5, 'L');
    px(grid, gx - 17.6, gy - 25.5, 'H');
    px(grid, gx - 16.0, gy - 29.8, 'H');
    px(grid, gx - 11.6, gy - 26.2, 'M');
  } else if (isAlert) {
    // Needs you: tall curling question-mark (?) tail!
    fillCubicBezierTube(
      grid,
      [gx - 6.4, gy - 6.4],
      [gx - 15.8 + midSwayX * 0.5, gy - 12.5],
      [gx - 17.6 + tipSwayX * 0.5, gy - 27.6],
      [gx - 9.6 + tipSwayX * 0.6, gy - 28.4 + tipSwayY * 0.45],
      spec.tailThick,
      spec.tailThick * 1.08,
      spec.tailThick * 0.92,
      shadeTail,
    );
  } else {
    // Silky fluid S-wave tail (working / waiting / done)
    const tailH = isDone ? -25.0 : isWaiting ? -16.0 : -21.5;
    fillCubicBezierTube(
      grid,
      [gx - 6.4, gy - 5.6],
      [gx - 16.0 + midSwayX, gy - 6.0],
      [gx - 17.2 + tipSwayX * 0.6, gy + tailH * 0.65],
      [gx - 11.8 + tipSwayX, gy + tailH + tipSwayY],
      spec.tailThick,
      spec.tailThick * 1.08,
      spec.tailThick * 0.88,
      shadeTail,
    );
  }

  // --- LAYER 2: SEATED BODY, HIND HAUNCH & DAINTY PAWS ---
  if (isIssue) {
    // UNMISTAKABLE HALLOWEEN ARCHED-BACK CAT: high dramatic arched spine behind lowered hissing head!
    fillEllipse(grid, gx - 3.6, gy - 17.6, 8.6, 7.6, (x, y, nx, ny) => {
      if (ny > 0.52) return 'X';
      if (spec.hasMoonRim && ny < -0.78) return 'H';
      if ((spec.hasTabbyStripes || spec.breed === 'mainecoon') && Math.abs(Math.sin(nx * 5.6)) > 0.72) {
        return 'S';
      }
      if (spec.isTortie && nx > -0.1 && ny > -0.25 && ny < 0.35) return 'R';
      return coatShade(nx, ny, spec.hasMoonRim ? -0.18 : -0.04);
    });
    // High hollow inverted-U belly carve under the arched spine!
    fillEllipse(grid, gx - 3.2, gy - 9.4, 4.9, 5.2, null);

    // Arched neck connecting high spine forward into startled head
    fillEllipse(grid, gx + 2.8, gy - 15.2, 4.4, 3.6, (x, y, nx, ny) => coatShade(nx, ny, spec.hasMoonRim ? -0.16 : 0));

    // Dramatic bristled arched-back hackle spikes along the crest!
    px(grid, gx - 8.4, gy - 24.4, 'L');
    px(grid, gx - 5.8, gy - 25.8, 'H');
    px(grid, gx - 3.2, gy - 26.2, 'H');
    px(grid, gx - 0.6, gy - 25.4, 'L');

    // Stiff braced back leg + planted paw
    fillCapsule(grid, gx - 8.6, gy - 13.8, gx - 9.4, gy - 1.4, 2.3, 1.55, (x, y, nx, ny, d, u) => {
      if (u > 0.72 && (arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel')) return 'R';
      if (u > 0.68 && spec.isSiamese) return 'S';
      return nx < -0.1 ? 'M' : 'D';
    });
    fillEllipse(
      grid,
      gx - 8.8,
      gy - 1.0,
      2.5,
      1.3,
      arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel'
        ? 'R'
        : spec.isSiamese
          ? 'S'
          : 'D',
    );

    // Stiff braced front legs + planted paws (braced forward under lowered chest!)
    fillCapsule(grid, gx + 2.2, gy - 12.2, gx + 3.2, gy - 1.4, 2.0, 1.45, (x, y, nx, ny, d, u) => {
      if (u > 0.72 && (arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel')) return 'R';
      if (u > 0.65 && spec.isSiamese) return 'S';
      if (u > 0.7 && spec.isTortie) return 'R';
      return nx < -0.1 ? 'L' : 'M';
    });
    fillCapsule(grid, gx + 5.2, gy - 12.0, gx + 6.0, gy - 1.4, 1.8, 1.35, (x, y, nx, ny, d, u) => {
      if (u > 0.72 && (arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel')) return 'R';
      if (u > 0.65 && spec.isSiamese) return 'S';
      return 'D';
    });
    fillEllipse(
      grid,
      gx + 3.6,
      gy - 1.0,
      2.3,
      1.3,
      arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel'
        ? 'R'
        : spec.isSiamese
          ? 'S'
          : 'M',
    );
    fillEllipse(
      grid,
      gx + 6.4,
      gy - 1.0,
      2.1,
      1.2,
      arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel'
        ? 'r'
        : spec.isSiamese
          ? 'S'
          : 'D',
    );
  } else {
    // Plush seated kitten hind haunch on left
    fillEllipse(grid, gx - 4.4, gy - 5.8, spec.bodyRx * 0.76, 5.8, (x, y, nx, ny) => {
      if (ny > 0.66) return 'X';
      if (spec.hasMoonRim && nx * nx + ny * ny > 0.72 && nx < -0.55 && ny < 0.05) return 'H';
      if ((spec.hasTabbyStripes || spec.breed === 'mainecoon') && Math.abs(Math.sin(ny * 4.6 + nx * 1.8)) > 0.76) {
        return 'S';
      }
      if (spec.isTortie && nx < -0.1 && nx > -0.75 && ny > -0.25 && ny < 0.35) return 'R';
      return coatShade(nx, ny, spec.hasMoonRim ? -0.26 : -0.14);
    });
    // Tucked hind paw
    fillEllipse(
      grid,
      gx - 6.4,
      gy - 1.0,
      2.5,
      1.35,
      arch === 'coordinator' || arch === 'alpha'
        ? 'R'
        : spec.isSiamese
          ? 'S'
          : 'D',
    );

    // Sculpted seated kitten torso
    fillEllipse(grid, gx - 0.2, gy - 9.6, spec.bodyRx, spec.bodyRy, (x, y, nx, ny) => {
      if (spec.hasMoonRim && nx * nx + ny * ny > 0.76 && nx < -0.5 && ny < -0.15) return 'H';
      if (ny > 0.64) return 'X';
      if ((spec.hasTabbyStripes || spec.breed === 'mainecoon') && Math.abs(Math.sin(ny * 5.0)) > 0.76 && nx < 0.25) {
        return 'S';
      }
      if (spec.isTortie && nx > -0.05 && nx < 0.55 && ny > 0.05 && ny < 0.58 && Math.hypot(nx - 0.25, ny - 0.3) < 0.38) {
        return ny < 0.25 ? 'S' : 'R';
      }
      return coatShade(nx, ny, spec.hasMoonRim ? -0.2 : -0.04);
    });

    // Dainty front legs (drawn before chest ruff so ruff drapes cleanly over shoulders!)
    const liftPaw = isAlert && (frameIdx === 0 || frameIdx === 1 || frameIdx === 4 || frameIdx === 5);

    // Near front leg
    fillCapsule(
      grid,
      gx + 0.4,
      gy - 7.6,
      gx + 0.8,
      gy - 1.5,
      1.95,
      1.55,
      (x, y, nx, ny, d, u) => {
        if (u > 0.62 && (arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel')) return 'R';
        if (u > 0.52 && spec.isSiamese) return 'S';
        if (u > 0.62 && spec.isTortie) return 'R';
        return nx < -0.1 ? 'L' : 'M';
      },
    );

    // Far front leg (lifts playfully on needs_you "hey tap-tap!" frames!)
    if (liftPaw) {
      fillCapsule(
        grid,
        gx + 4.0,
        gy - 7.8,
        gx + 7.4,
        gy - 5.4,
        1.8,
        1.45,
        (x, y, nx, ny, d, u) => {
          if (u > 0.62 && (arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel')) return 'R';
          if (u > 0.52 && spec.isSiamese) return 'S';
          return 'M';
        },
      );
      fillEllipse(
        grid,
        gx + 7.8,
        gy - 5.2,
        1.9,
        1.35,
        arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel'
          ? 'R'
          : spec.isSiamese
            ? 'S'
            : 'L',
      );
    } else {
      fillCapsule(
        grid,
        gx + 4.2,
        gy - 7.8,
        gx + 4.5,
        gy - 1.5,
        1.8,
        1.45,
        (x, y, nx, ny, d, u) => {
          if (u > 0.62 && (arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel')) return 'R';
          if (u > 0.52 && spec.isSiamese) return 'S';
          return 'D';
        },
      );
    }

    // Soft chest bib / lush layered Maine Coon & Persian neck ruff
    const chestX = gx + 1.8;
    const chestY = gy - 11.4;
    const chestRx = (spec.isFluffyCloud ? 5.8 : 4.2) + breathe * 0.35;
    const chestRy = (spec.isFluffyCloud ? 5.6 : 5.0) + breathe * 0.25;
    fillEllipse(grid, chestX, chestY, chestRx, chestRy, (x, y, nx, ny) => {
      if (spec.isSiamese) return coatShade(nx, ny, 0.14);
      if (spec.breed === 'panther') {
        // Organic teardrop copper tortoiseshell chest blaze (not a blocky square!)
        const distBlaze = Math.hypot((nx - 0.15) * 1.4, (ny - 0.05) * 1.1);
        if (distBlaze < 0.52) return ny < -0.05 ? 'S' : 'R';
        return coatShade(nx, ny, -0.12);
      }
      if (spec.breed === 'bombay') return ny < -0.35 && nx < -0.25 ? 'L' : ny < 0.1 ? 'M' : 'D';
      // Maine Coon & Persian scalloped fluffy chest mane!
      if (spec.isFluffyCloud) {
        if (ny > 0.62) return 'r';
        if (ny < -0.15) return 'R';
        return (Math.round(x) + Math.round(y)) % 3 === 0 ? 'r' : 'R';
      }
      if (ny > 0.68) return 'r';
      return ny < 0.15 ? 'R' : 'r';
    });

    // Extra scalloped fluffy mane tufts on Maine Coon & Persian
    if (spec.isFluffyCloud) {
      fillEllipse(grid, chestX - 3.6, chestY + 2.2, 2.0, 1.8, 'R');
      fillEllipse(grid, chestX + 3.4, chestY + 2.0, 1.9, 1.7, 'r');
      fillEllipse(grid, chestX + 0.2, chestY + 4.4, 2.2, 1.5, 'r');
    }

    // Dainty rounded front paws with cute toe-line crease
    const pawColNear =
      arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel'
        ? 'R'
        : spec.isSiamese
          ? 'S'
          : spec.isTortie
            ? 'R'
            : 'L';
    const pawColFar =
      arch === 'coordinator' || arch === 'alpha' || arch === 'sentinel'
        ? 'r'
        : spec.isSiamese
          ? 'S'
          : 'M';

    fillEllipse(grid, gx + 1.1, gy - 1.0, 2.3, 1.35, pawColNear);
    if (!liftPaw) {
      fillEllipse(grid, gx + 4.9, gy - 1.0, 2.1, 1.3, pawColFar);
      px(grid, gx + 3.0, gy - 1.0, 'X'); // paw separation shadow
    }
  }

  // --- LAYER 3: SIGNATURE COLLARS & BELLS ---
  const headLift = isAlert ? -1.2 : isWaiting ? 0.6 : isIssue ? 1.0 : isDone ? -0.8 : 0;
  const collarY = gy - (isIssue ? 13.8 : 16.4) + headLift * 0.4;
  const collarX = gx + (isIssue ? 3.2 : 0);
  if (spec.hasCollarBell) {
    // Regal gold collar + gleaming 3x3 round gold bell!
    for (let dx = -4; dx <= 5; dx += 1) {
      px(grid, collarX + dx, collarY, dx >= -1 && dx <= 3 ? 'C' : 'c');
    }
    // 3x3 round bell hanging cleanly on chest
    px(grid, collarX + 1, collarY + 1, 'W');
    px(grid, collarX + 2, collarY + 1, 'C');
    px(grid, collarX + 3, collarY + 1, 'c');
    px(grid, collarX + 1, collarY + 2, 'C');
    px(grid, collarX + 2, collarY + 2, 'C');
    px(grid, collarX + 3, collarY + 2, 'c');
    px(grid, collarX + 1, collarY + 3, 'c');
    px(grid, collarX + 2, collarY + 3, 'X'); // bell sound slit!
    px(grid, collarX + 3, collarY + 3, 'c');
    lights.push([collarX + 2, collarY + 2, 3.0, pal.C, 0.24]);
  } else if (spec.hasRibbon) {
    // Stylish cyan Siamese ribbon collar with crisp bow & trailing tails!
    for (let dx = -3; dx <= 4; dx += 1) {
      px(grid, collarX + dx, collarY, dx >= 0 && dx <= 2 ? 'C' : 'c');
    }
    px(grid, collarX + 1, collarY + 1, 'C');
    px(grid, collarX + 2, collarY + 1, 'W'); // bright bow knot
    px(grid, collarX + 3, collarY + 1, 'C');
    px(grid, collarX + 1, collarY + 2, 'c');
    px(grid, collarX + 3, collarY + 2, 'c');
    lights.push([collarX + 2, collarY + 1, 2.4, pal.C, 0.16]);
  }

  // --- LAYER 4: BIG EXPRESSIVE 3/4 ANIME-PIXEL KITTEN HEAD ---
  const hx = gx + (isIssue ? 4.4 : 0.6);
  const hy = gy - (isIssue ? 20.6 : 23.6) + headLift;

  // Far ear (right/back)
  drawKittenEar(grid, spec, hx + spec.earSpread, hy - 4.4, true, state, frameIdx);

  // Fluffy plush cloud cheeks for Cloud Persian & Maine Coon
  if (spec.isFluffyCloud) {
    fillEllipse(grid, hx - spec.headRx + 1.4, hy + 2.5, 2.5, 2.2, 'R');
    fillEllipse(grid, hx + spec.headRx - 1.2, hy + 2.4, 2.2, 2.0, 'r');
    if (spec.isPersian) {
      // Plush rounded cloud dome puff (balanced so Persian ears read crisply!)
      fillEllipse(grid, hx - 0.3, hy - spec.headRy + 1.6, 4.0, 1.5, 'H');
    }
  }

  // Main rounded kitten cranium
  fillEllipse(grid, hx, hy, spec.headRx, spec.headRy, (x, y, nx, ny) => {
    // Bombay crisp 1px blue-indigo moonlight rim along top-left crown curve!
    if (spec.hasMoonRim && nx * nx + ny * ny > 0.78 && ny < -0.35 && nx < 0.45) return 'H';

    // Blue Siamese classic dark slate-blue velvety oval mask over muzzle & eyes
    if (spec.isSiamese) {
      const distMask = Math.hypot((nx - 0.18) * 1.12, (ny - 0.12) * 1.34);
      if (distMask < 0.5) return 'S';
      if (distMask < 0.68) return 'D';
    }

    // Tuxedo Monarch crisp white inverted-V tuxedo lower muzzle/chin mask!
    if (spec.breed === 'tuxedo') {
      const inMuzzleV = ny > 0.22 && ny + Math.abs(nx - 0.18) * 0.9 > 0.44 && nx > -0.45;
      if (inMuzzleV) return ny > 0.72 ? 'r' : 'R';
    }

    // Tortie Prowler organic asymmetric copper facial blaze (clean around violet eyes!)
    if (spec.isTortie) {
      const distRightCheek = Math.hypot((nx - 0.58) * 1.15, (ny - 0.38) * 1.15);
      if (distRightCheek < 0.56) return distRightCheek < 0.25 ? 'S' : 'R';
      const distCrownBlaze = Math.hypot((nx + 0.42) * 1.45, (ny + 0.64) * 1.55);
      if (distCrownBlaze < 0.34) return 'R';
    }

    // Ginger Tabby: cream muzzle/chin + unmistakable forehead M-mark + cheek tiger stripes!
    if (spec.hasTabbyStripes && spec.breed === 'tabby') {
      if (ny > 0.32 && nx > -0.35) return ny > 0.74 ? 'r' : 'R';
      // Crisp 3-prong forehead M-mark
      if (ny < -0.22 && ny > -0.84) {
        if (Math.abs(nx - 0.08) < 0.09) return 'S';
        if (Math.abs(nx - 0.36) < 0.09 && ny > -0.74) return 'S';
        if (Math.abs(nx + 0.22) < 0.09 && ny > -0.74) return 'S';
        if (ny > -0.46 && ny < -0.32 && nx > -0.24 && nx < 0.38) return 'S';
      }
      // Two cute cheek tiger stripes on left cheek
      if (nx < -0.48 && (Math.abs(ny - 0.12) < 0.09 || Math.abs(ny - 0.38) < 0.09)) return 'S';
    }

    // Maine Coon forest tabby subtle forehead M & creamy lower muzzle
    if (spec.breed === 'mainecoon') {
      if (ny > 0.36 && nx > -0.35) return ny > 0.75 ? 'r' : 'R';
      if (ny < -0.28 && ny > -0.8 && (Math.abs(nx - 0.08) < 0.1 || Math.abs(nx - 0.36) < 0.09 || Math.abs(nx + 0.22) < 0.09)) {
        return 'S';
      }
    }

    // Cloud Persian cool silver underside contour
    if (spec.isPersian) {
      if (ny > 0.68) return 'D';
      if (ny > 0.36) return 'R';
    }

    return coatShade(nx, ny, spec.hasMoonRim ? -0.18 : 0.06);
  });

  // Near ear (left/front)
  drawKittenEar(grid, spec, hx - spec.earSpread + 0.7, hy - 4.4, false, state, frameIdx);

  // --- LAYER 5: CUTE PINK NOSE, :3 KITTY MUZZLE & SCULPTED CHEEK WHISKER TUFTS ---
  const noseX = Math.round(hx + 1.8);
  const noseY = Math.round(hy + 2.2 + (isDone ? -0.4 : 0));

  // Inverted tiny cute triangle nose (3px wide top, 1px tip)
  px(grid, noseX - 1, noseY, 'N');
  px(grid, noseX, noseY, 'N');
  px(grid, noseX + 1, noseY, 'n');
  px(grid, noseX, noseY + 1, 'n');

  if (isIssue) {
    // Startled little open hissing kitty mouth with tiny white fang pixel!
    px(grid, noseX - 1, noseY + 2, 'O');
    px(grid, noseX, noseY + 2, 'I');
    px(grid, noseX + 1, noseY + 2, 'W'); // tiny sharp fang!
    px(grid, noseX, noseY + 3, 'O');
  } else if (isDone) {
    // Super happy open purr smile!
    px(grid, noseX - 2, noseY + 2, 'X');
    px(grid, noseX - 1, noseY + 2, 'n');
    px(grid, noseX, noseY + 2, 'N');
    px(grid, noseX + 1, noseY + 2, 'n');
    px(grid, noseX + 2, noseY + 2, 'X');
  } else {
    // Adorable classic :3 / w cat mouth!
    const mouthCol = spec.hasMoonRim ? 'r' : 'X';
    px(grid, noseX - 2, noseY + 2, mouthCol);
    px(grid, noseX - 1, noseY + 3, mouthCol);
    px(grid, noseX, noseY + 2, mouthCol);
    px(grid, noseX + 1, noseY + 3, mouthCol);
    px(grid, noseX + 2, noseY + 2, mouthCol);
  }

  // Sculpted connected cheek fluff notches (zero detached stray pixels!)
  px(grid, hx - spec.headRx, hy + 1.2, 'L');
  px(grid, hx - spec.headRx - 0.5, hy + 2.4, 'L');
  px(grid, hx - spec.headRx, hy + 3.6, 'r');

  // --- LAYER 6: BIG GLOSSY EXPRESSIVE 3/4 KITTEN EYES ---
  drawKittenEyes(grid, spec, hx, hy, state, frameIdx, lights, pal);

  // --- LAYER 7: SELECTIVE TINTED INK OUTLINE ---
  applySelectiveOutline(grid);

  // --- LAYER 8: DISCIPLINED PIXELFX LIGHT & STATE ACCENTS ---
  if (isWaiting && (frameIdx === 4 || frameIdx === 5)) {
    const mx = Math.min(W - 3, noseX + 5 + (frameIdx - 4));
    const my = Math.max(3, noseY - 2 - (frameIdx - 4));
    lights.push([mx, my, 2.2, pal.H, 0.16]);
  }
  if (isDone && (frameIdx === 1 || frameIdx === 2 || frameIdx === 5 || frameIdx === 6)) {
    // Tiny joyful sparkle pixel floating near ear
    const sx = frameIdx < 4 ? Math.round(hx + 10) : Math.round(hx - 11);
    const sy = frameIdx < 4 ? Math.round(hy - 9) : Math.round(hy - 7);
    px(grid, sx, sy, 'W');
    lights.push([sx, sy, 2.4, pal.E, 0.24]);
  }
}

function renderKittenFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  if (state === 'retired') {
    renderRetiredKitten(grid, arch, frameIdx);
  } else {
    renderActiveKitten(grid, arch, state, frameIdx, lights, pal);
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
      p.glow(lx, ly, lr, lcol, Math.min(0.32, lk * (mod.glowK / 0.2)));
    }
    p.glow(24, 43, 8.5, pal.G, 0.08 * mod.glowK);
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function renderSpecialKittenFrame(arch, frameIdx) {
  const poseState = frameIdx <= 3 ? 'needs_you' : frameIdx <= 8 ? 'done' : 'working';
  const grid = createGrid();
  const pal = buildPaletteMap(arch, poseState);
  const lights = [];

  renderActiveKitten(grid, arch, poseState, frameIdx % FRAMES, lights, pal);

  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  const burst = frameIdx >= 4 && frameIdx <= 9 ? (frameIdx - 4) / 5 : 0;
  const fade = frameIdx >= 9 ? 1 - (frameIdx - 9) / 3 : 1;

  // Back-layer cosmic/shield rings
  if (arch === 'coordinator' && frameIdx >= 3 && frameIdx <= 10) {
    const r = 6 + (frameIdx - 3) * 1.9;
    const a = Math.max(0.15, (1 - (frameIdx - 3) / 8) * 0.85);
    for (let i = 0; i < 12; i += 1) {
      const ang = (i / 12) * Math.PI * 2 + frameIdx * 0.35;
      const x = Math.round(24 + Math.cos(ang) * r);
      const y = Math.round(24 + Math.sin(ang) * r);
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.dot(x, y, i % 3 === 0 ? hex('#fde047') : hex('#38bdf8'), a);
      }
    }
    p.glow(24, 24, r + 2, hex('#38bdf8'), 0.24 * a);
  } else if (arch === 'sentinel' && frameIdx >= 3 && frameIdx <= 10) {
    const r = 7 + (frameIdx - 3) * 1.6;
    const a = Math.max(0.15, (1 - (frameIdx - 3) / 8) * 0.85);
    for (let i = 0; i < 6; i += 1) {
      const a0 = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const a1 = ((i + 1) / 6) * Math.PI * 2 + Math.PI / 6;
      p.line(
        Math.max(3, Math.min(44, Math.round(24 + Math.cos(a0) * r))),
        Math.max(3, Math.min(44, Math.round(26 + Math.sin(a0) * r))),
        Math.max(3, Math.min(44, Math.round(24 + Math.cos(a1) * r))),
        Math.max(3, Math.min(44, Math.round(26 + Math.sin(a1) * r))),
        hex('#10b981'),
        a,
      );
    }
    p.glow(24, 26, r + 2, hex('#10b981'), 0.24 * a);
  }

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
  if (arch === 'coordinator' && frameIdx >= 4 && frameIdx <= 9) {
    p.px(16 + Math.round(burst * 14), 14, hex('#ffffff'));
    p.px(32 - Math.round(burst * 12), 18, hex('#fde047'));
    p.glow(24, 22, 7, hex('#38bdf8'), 0.26 * (1 - burst * 0.5));
  } else if (arch === 'alpha' && frameIdx >= 2 && frameIdx <= 10) {
    for (let s = 0; s < 3; s += 1) {
      const sy = 22 + s * 6;
      const sx0 = Math.max(3, 14 - (frameIdx % 3) * 3);
      p.line(sx0, sy, Math.min(44, sx0 + 9), sy, s === 1 ? hex('#fde68a') : hex('#f59e0b'), 0.8 * fade);
    }
    p.glow(24, 28, 7, hex('#f59e0b'), 0.24 * fade);
  } else if (arch === 'tracker' && frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    const r = 6 + k * 9;
    for (let i = 0; i < 8; i += 1) {
      const ang = (i / 8) * Math.PI * 2 + k * 1.6;
      const x = Math.round(24 + Math.cos(ang) * r);
      const y = Math.round(24 + Math.sin(ang) * r);
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#22d3ee'));
      }
    }
    p.glow(24, 24, r + 2, hex('#22d3ee'), 0.25 * (1 - k * 0.5));
  } else if (arch === 'hunter' && frameIdx >= 4 && frameIdx <= 9) {
    const k = (frameIdx - 4) / 5;
    const sx = 24 + Math.round(k * 7);
    const sy = 20 + Math.round(k * 7);
    p.line(Math.max(4, sx - 5), Math.max(4, sy - 5), Math.min(44, sx + 5), Math.min(44, sy + 5), hex('#e879f9'), 0.9 * (1 - k * 0.4));
    p.line(Math.max(4, sx - 4), Math.min(44, sy + 4), Math.min(44, sx + 5), Math.max(4, sy - 4), hex('#a855f7'), 0.9 * (1 - k * 0.4));
    p.px(Math.min(44, sx), Math.min(44, sy), hex('#ffffff'));
    p.glow(sx, sy, 6, hex('#a855f7'), 0.3 * (1 - k * 0.5));
  } else if (arch === 'sentinel' && frameIdx >= 4 && frameIdx <= 9) {
    p.disc(24, 28, 2.8, hex('#6ee7b7'), 0.38 * (1 - burst * 0.6));
    p.px(24, 28, hex('#ffffff'));
  } else if (arch === 'arctic' && frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    for (let i = 0; i < 6; i += 1) {
      const ang = (i / 6) * Math.PI * 2 + k * 2.0;
      const x = Math.round(24 + Math.cos(ang) * (7 + k * 8));
      const y = Math.round(25 + Math.sin(ang) * (7 + k * 8));
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#60a5fa'));
      }
    }
    p.glow(24, 25, 8, hex('#60a5fa'), 0.25 * (1 - k * 0.5));
  } else if (arch === 'watcher' && frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    for (let i = 0; i < 6; i += 1) {
      const ang = -0.9 + i * 0.35 + k * 0.4;
      const x = Math.round(24 + Math.cos(ang) * (9 + k * 6));
      const y = Math.round(18 + Math.sin(ang) * (7 + k * 5));
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.px(x, y, i === 2 ? hex('#fde047') : hex('#818cf8'));
      }
    }
    p.glow(24, 18, 8, hex('#818cf8'), 0.25 * (1 - k * 0.5));
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

/* ============================================================================
   STRIP PACKER & SHOWCASE BANNER / QA SHEET GENERATORS
   ============================================================================ */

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

/**
 * Exact 448x252 (16:9) Marketplace Showcase Banner:
 * - Dark studio gradient (#0d1220 -> #151c2e) + subtle soft center glow
 * - Subtle floor shadows under each kitten
 * - All 7 characters (working frame 0) at EXACT 2x integer pixel scale (96x96):
 *   Top row (4):    coordinator, alpha, tracker, hunter
 *   Bottom row (3): sentinel, arctic, watcher (centered)
 */
function buildMarketplacePreviewBanner(renderedMap) {
  const BW = 448;
  const BH = 252;
  const out = new Uint8ClampedArray(BW * BH * 4);

  // Subtle vertical gradient #0d1220 (13,18,32) -> #151c2e (21,28,46) + gentle studio vignette
  for (let y = 0; y < BH; y += 1) {
    const ty = y / (BH - 1);
    const baseR = 13 + (21 - 13) * ty;
    const baseG = 18 + (28 - 18) * ty;
    const baseB = 32 + (46 - 32) * ty;
    for (let x = 0; x < BW; x += 1) {
      const dx = (x - BW * 0.5) / (BW * 0.55);
      const dy = (y - BH * 0.45) / (BH * 0.65);
      const rad = Math.max(0, 1 - (dx * dx + dy * dy));
      const lift = rad * rad * 8;
      const o = (y * BW + x) * 4;
      out[o] = Math.min(255, Math.round(baseR + lift * 0.7));
      out[o + 1] = Math.min(255, Math.round(baseG + lift * 0.9));
      out[o + 2] = Math.min(255, Math.round(baseB + lift * 1.4));
      out[o + 3] = 255;
    }
  }

  const drawFloorShadow = (cx, cy, rx, ry) => {
    const x0 = Math.max(0, Math.floor(cx - rx - 1));
    const x1 = Math.min(BW - 1, Math.ceil(cx + rx + 1));
    const y0 = Math.max(0, Math.floor(cy - ry - 1));
    const y1 = Math.min(BH - 1, Math.ceil(cy + ry + 1));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const d2 = nx * nx + ny * ny;
        if (d2 >= 1) continue;
        const falloff = (1 - d2) * (1 - d2);
        const alpha = 0.42 * falloff;
        const di = (y * BW + x) * 4;
        out[di] = Math.round(out[di] * (1 - alpha) + 4 * alpha);
        out[di + 1] = Math.round(out[di + 1] * (1 - alpha) + 6 * alpha);
        out[di + 2] = Math.round(out[di + 2] * (1 - alpha) + 12 * alpha);
      }
    }
  };

  const blit2x = (src, dstX, dstY) => {
    const scale = 2;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const si = (y * W + x) * 4;
        const a = src[si + 3] / 255;
        if (a <= 0) continue;
        for (let zy = 0; zy < scale; zy += 1) {
          for (let zx = 0; zx < scale; zx += 1) {
            const pxX = dstX + x * scale + zx;
            const pxY = dstY + y * scale + zy;
            if (pxX < 0 || pxX >= BW || pxY < 0 || pxY >= BH) continue;
            const di = (pxY * BW + pxX) * 4;
            out[di] = Math.round(src[si] * a + out[di] * (1 - a));
            out[di + 1] = Math.round(src[si + 1] * a + out[di + 1] * (1 - a));
            out[di + 2] = Math.round(src[si + 2] * a + out[di + 2] * (1 - a));
            out[di + 3] = 255;
          }
        }
      }
    }
  };

  // Top row: 4 characters (96x96 each), margins 17px, gap 10px -> 17 + 4*96 + 3*10 + 17 = 448
  const topRow = ['coordinator', 'alpha', 'tracker', 'hunter'];
  const topY = 22;
  topRow.forEach((arch, idx) => {
    const x = 17 + idx * (96 + 10);
    drawFloorShadow(x + 48, topY + 87, 30, 6.5);
    blit2x(renderedMap[`${arch}:working`][0], x, topY);
  });

  // Bottom row: 3 characters centered (96x96 each), gap 16px -> 3*96 + 2*16 = 320 -> left margin 64
  const bottomRow = ['sentinel', 'arctic', 'watcher'];
  const bottomY = 134;
  bottomRow.forEach((arch, idx) => {
    const x = 64 + idx * (96 + 16);
    drawFloorShadow(x + 48, bottomY + 87, 30, 6.5);
    blit2x(renderedMap[`${arch}:working`][0], x, bottomY);
  });

  return encodePNG(BW, BH, out);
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

function buildScalePreview(renderedMap) {
  const rowH = 112;
  const sheetW = ARCHETYPES.length * 112 + 24;
  const sheetH = rowH * 2 + 132;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let y = 0; y < sheetH; y += 1) {
    const isLight = y >= rowH + 66;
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
    const bx = 12 + idx * 112;
    // Dark theme: 96px (2x), 48px (1x), 24px (0.5x)
    blitScaled(src, bx, 8, 96);
    blitScaled(src, bx + 6, 112, 48);
    blitScaled(src, bx + 66, 124, 24);
    // Light theme: 96px (2x), 48px (1x), 24px (0.5x)
    blitScaled(src, bx, rowH + 74, 96);
    blitScaled(src, bx + 6, rowH + 178, 48);
    blitScaled(src, bx + 66, rowH + 190, 24);
  });
  return encodePNG(sheetW, sheetH, out);
}

/* ============================================================================
   BAKE ALL 42 STRIPS + CHARACTER-PACK.JSON + SHOWCASE PREVIEW + QA SHEETS
   ============================================================================ */

fs.mkdirSync(SPRITES_DIR, { recursive: true });
fs.mkdirSync(path.dirname(PREVIEW_DARK), { recursive: true });

const spritesManifest = {};
const renderedMap = {};
let totalBytes = 0;

for (const arch of ARCHETYPES) {
  spritesManifest[arch] = {};
  for (const state of STATES) {
    const frames = [];
    for (let f = 0; f < FRAMES; f += 1) {
      frames.push(renderKittenFrame(arch, state, f));
    }
    renderedMap[`${arch}:${state}`] = frames;
    const png = packHorizontalStrip(frames, W, H);
    const filename = `${arch}-${state}.png`;
    fs.writeFileSync(path.join(SPRITES_DIR, filename), png);
    totalBytes += png.length;
    spritesManifest[arch][state] = `sprites/${filename}`;
  }

  const spFrames = [];
  for (let f = 0; f < SPECIAL_FRAMES; f += 1) {
    spFrames.push(renderSpecialKittenFrame(arch, f));
  }
  const spPng = packHorizontalStrip(spFrames, W, H);
  const spFilename = `${arch}-special.png`;
  fs.writeFileSync(path.join(SPRITES_DIR, spFilename), spPng);
  totalBytes += spPng.length;
  spritesManifest[arch].special = `sprites/${spFilename}`;
}

const previewBannerPng = buildMarketplacePreviewBanner(renderedMap);
fs.writeFileSync(PACK_PREVIEW_OUT, previewBannerPng);

const auraResult = bakePackAuras('kittens', PACK_DIR);

const characterPackManifest = {
  schemaVersion: 1,
  id: 'kittens',
  name: 'Kittens',
  version: '1.2.0',
  description:
    'Seven expressive 48x48 pixel-art cat breeds with glossy eyes, animated tails, Halloween arched-back alerts, and cozy curled-loaf naps.',
  author: 'Kite Studio',
  minKiteVersion: '0.1.128',
  category: 'pets',
  tags: ['cats', 'kittens', 'pets', '48px'],
  frameWidth: W,
  frameHeight: H,
  frames: FRAMES,
  fps: FPS,
  specialFrames: SPECIAL_FRAMES,
  specialFps: SPECIAL_FPS,
  auraWidth: auraResult.auraWidth,
  auraHeight: auraResult.auraHeight,
  auraFrames: auraResult.auraFrames,
  auraFps: auraResult.auraFps,
  archetypes: ARCHETYPE_META,
  sprites: spritesManifest,
  auras: auraResult.auras,
  preview: {
    previewImage: 'preview.png',
    swatches: ['#3b82f6', '#f97316', '#a855f7', '#10b981'],
  },
};

fs.writeFileSync(PACK_MANIFEST_OUT, `${JSON.stringify(characterPackManifest, null, 2)}\n`, 'utf-8');

fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [11, 15, 24]));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247]));
fs.writeFileSync(PREVIEW_SIZES, buildScalePreview(renderedMap));

console.log(
  `Baked ${ARCHETYPES.length * STATES.length} Kittens V4 strips + ${auraResult.fileCount} aura strips: ${(totalBytes / 1024).toFixed(1)} KB sprites + ${(auraResult.totalBytes / 1024).toFixed(1)} KB auras.`,
);
console.log(`Manifest -> ${PACK_MANIFEST_OUT}`);
console.log(`Banner   -> ${PACK_PREVIEW_OUT} (${(previewBannerPng.length / 1024).toFixed(1)} KB)`);
console.log(`QA       -> ${PREVIEW_DARK}, ${PREVIEW_LIGHT}, ${PREVIEW_SIZES}`);
