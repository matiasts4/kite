#!/usr/bin/env node
/**
 * Kite Marketplace Character Pack — "Pocket Monsters" (`pocket-monsters`)
 * Studio-grade 48x48 x 8f @ 8fps iconic elemental pocket monsters + 12f @ 12fps signature powers crafted with pixelfx.
 *
 * 7 Iconic Pocket Monsters:
 * - coordinator: Pikachu   (Electric · Volt Spark · Power: Thunderbolt)
 * - alpha:       Charizard (Fire · Flame Wing · Power: Flamethrower)
 * - tracker:     Squirtle  (Water · Shell Dash · Power: Hydro Pump)
 * - hunter:      Gengar    (Ghost · Shadow Grin · Power: Shadow Ball)
 * - sentinel:    Bulbasaur (Grass · Vine Guard · Power: Razor Leaf)
 * - arctic:      Mewtwo    (Psychic · Psystrike · Power: Psystrike)
 * - watcher:     Umbreon   (Dark · Moonlight Rings · Power: Dark Pulse)
 *
 * Outputs:
 * - template-packs/characters/pocket-monsters/character-pack.json
 * - template-packs/characters/pocket-monsters/preview.png (448x252, 16:9)
 * - template-packs/characters/pocket-monsters/sprites/<arch>-<state>.png (42 strips, 384x48)
 * - template-packs/characters/pocket-monsters/sprites/<arch>-special.png (7 strips, 576x48)
 * - .kite/scratch/pixelfx-proto/pokemon-v5-{dark,light,powers}.png
 *
 * Usage: node scripts/pixelfx/bake-kite-pokemon.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bakePackAuras } from './lib/character-auras.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');
const PACK_DIR = path.join(REPO_ROOT, 'template-packs/characters/pocket-monsters');
const SPRITES_DIR = path.join(PACK_DIR, 'sprites');
const MANIFEST_JSON_OUT = path.join(PACK_DIR, 'character-pack.json');
const PREVIEW_BANNER_OUT = path.join(PACK_DIR, 'preview.png');
const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/pokemon-v5-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/pokemon-v5-light.png');
const PREVIEW_POWERS = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/pokemon-v5-powers.png');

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
    label: 'Pikachu',
    subtitle: 'Electric · Volt Spark',
    power: { name: 'Thunderbolt', accent: '#facc15' },
  },
  alpha: {
    label: 'Charizard',
    subtitle: 'Fire · Flame Wing',
    power: { name: 'Flamethrower', accent: '#f97316' },
  },
  tracker: {
    label: 'Squirtle',
    subtitle: 'Water · Shell Dash',
    power: { name: 'Hydro Pump', accent: '#38bdf8' },
  },
  hunter: {
    label: 'Gengar',
    subtitle: 'Ghost · Shadow Grin',
    power: { name: 'Shadow Ball', accent: '#a855f7' },
  },
  sentinel: {
    label: 'Bulbasaur',
    subtitle: 'Grass · Vine Guard',
    power: { name: 'Razor Leaf', accent: '#22c55e' },
  },
  arctic: {
    label: 'Mewtwo',
    subtitle: 'Psychic · Psystrike',
    power: { name: 'Psystrike', accent: '#c084fc' },
  },
  watcher: {
    label: 'Umbreon',
    subtitle: 'Dark · Moonlight Rings',
    power: { name: 'Dark Pulse', accent: '#f59e0b' },
  },
};

/* ============================================================================
   5-TONE HUE-SHIFTED GBA/DS PIXEL-ART PALETTES
   ============================================================================ */

const MONSTER_SPECS = {
  coordinator: {
    // Pikachu: vivid canary-yellow coat, crisp jet-black ear tips with charcoal rim, crimson cheeks, brown tail base
    pal: {
      O: '#1e1206',
      o: '#633f0a',
      H: '#fff899',
      L: '#ffe63b',
      M: '#facc15',
      D: '#d9910b',
      X: '#9c5a06',
      R: '#fff2a6',
      r: '#e6b112',
      K: '#161521',
      k: '#3d3b54', // subtle charcoal sheen so black ear tips pop on Dark bg too!
      C: '#ff362b',
      c: '#bf1713',
      B: '#8c4e19',
      b: '#542a08',
      E: '#14131c',
      e: '#302e42',
      T: '#fffab8',
      t: '#ffcf24',
      G: '#facc15',
    },
  },
  alpha: {
    // Charizard: fiery orange dragon scales, cream belly, dark-teal inner wings, dancing yellow-orange flame
    pal: {
      O: '#1a0a05',
      o: '#612510',
      H: '#ffb55e',
      L: '#ff7b29',
      M: '#eb5614',
      D: '#b5340b',
      X: '#6e1b07',
      R: '#ffedb8',
      r: '#d9b164',
      B: '#2eb0a7',
      b: '#187070',
      k: '#0d4247',
      E: '#38d9a9',
      e: '#0f6e5c',
      F: '#fff899',
      f: '#ffa61a',
      C: '#ff4414',
      c: '#b52208',
      T: '#fff9bd',
      t: '#ff8a1e',
      G: '#ff7a29',
    },
  },
  tracker: {
    // Squirtle: bright sky-blue turtle, warm cream-tan segmented plastron, glossy chestnut shell with crisp white rim
    pal: {
      O: '#0b1829',
      o: '#1f4e78',
      H: '#a8ebff',
      L: '#5cc9f7',
      M: '#2fa2db',
      D: '#1a6ea3',
      X: '#0e416b',
      R: '#fff0c2',
      r: '#d9bc7a',
      k: '#9c7c3e',
      P: '#db7c3e', // warm chestnut top highlight
      B: '#ba5c26',
      b: '#873a11',
      f: '#542007',
      F: '#f5f9fc',
      C: '#9e2e24',
      c: '#5c1410',
      E: '#8f2922', // deep warm mahogany-burgundy iris (never bloodshot!)
      e: '#42100d',
      T: '#e0fbff',
      t: '#38e8ff',
      G: '#38bdf8',
    },
  },
  hunter: {
    // Gengar: deep rich royal-violet shadow body, slanted crimson eyes, huge wide white toothy grin
    pal: {
      O: '#0b0418',
      o: '#3c216e',
      H: '#ad82f5',
      L: '#7e54cc',
      M: '#5a369e',
      D: '#3b206e',
      X: '#211045',
      R: '#e3e0f2',
      r: '#b4add1',
      k: '#231347',
      E: '#ff2b4a',
      e: '#a80d27',
      C: '#ff8fa3',
      c: '#c91233',
      T: '#d8b4fe',
      t: '#9333ea',
      G: '#a855f7',
    },
  },
  sentinel: {
    // Bulbasaur: seafoam-teal quadruped, darker emerald spots, vivid crimson eyes, layered emerald plant bulb
    pal: {
      O: '#071c19',
      o: '#1c544b',
      H: '#9ef5e3',
      L: '#5ed6c0',
      M: '#36ab99',
      D: '#20756b',
      X: '#114742',
      S: '#186358',
      s: '#0f4039',
      F: '#abff7a',
      B: '#6be04c',
      b: '#39b033',
      f: '#1e7523',
      k: '#114716',
      E: '#eb2f3e',
      e: '#94101d',
      C: '#ff6b78',
      c: '#b51929',
      T: '#d4ff99',
      t: '#4ade80',
      G: '#4ade80',
    },
  },
  arctic: {
    // Mewtwo: sleek pale ice-lavender/pearl-white humanoid-feline, vivid royal-purple belly & sweeping tail
    pal: {
      O: '#1b162e',
      o: '#584e80',
      H: '#ffffff',
      L: '#f2edff',
      M: '#d6ceeb',
      D: '#a698c9',
      X: '#72649c',
      P: '#bd75ff',
      p: '#8a3be0',
      B: '#5e1ea6',
      b: '#380d6b',
      E: '#9333ea',
      e: '#4c1080',
      C: '#e879f9',
      c: '#7e22ce',
      T: '#f5b8ff',
      t: '#67e8f9',
      G: '#c084fc',
    },
  },
  watcher: {
    // Umbreon: sleek velvet midnight-black fox, crisp cool indigo-slate rim highlights so it pops on dark & light themes, luminous gold rings, crimson-ruby eyes
    pal: {
      O: '#070913',
      o: '#5c6ea8', // cool indigo-slate rim outline so dark fur pops on dark themes
      H: '#7587c2', // crisp moonlight rim highlight
      L: '#414e7a',
      M: '#252c47',
      D: '#15192b',
      X: '#0b0e1a',
      C: '#ffe84d',
      c: '#f0b000',
      f: '#ad7200',
      E: '#ff2b4a',
      e: '#990a22',
      T: '#fffab8',
      t: '#ffd426',
      G: '#f59e0b',
    },
  },
};

const STATE_MODIFIERS = {
  working: { dim: 1.0, glowK: 0.24 },
  waiting: { dim: 0.96, glowK: 0.06 },
  needs_you: { dim: 1.0, glowK: 0.28 },
  done: { dim: 1.0, glowK: 0.24 },
  issue: { dim: 0.96, glowK: 0.20 },
  retired: { dim: 0.86, glowK: 0.0 },
};

function adjustColor(hexStr, dimFactor, isRetired) {
  if (dimFactor >= 0.99 && !isRetired) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (isRetired) {
    // Cozy sleepy dimming that preserves iconic hue vibrancy (never muddy olive-brown!)
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.80 + l * 0.20) * dimFactor);
    g = Math.round((g * 0.80 + l * 0.20) * dimFactor);
    b = Math.round((b * 0.84 + l * 0.16) * Math.min(1, dimFactor + 0.05));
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
  const spec = MONSTER_SPECS[arch];
  const mod = STATE_MODIFIERS[state];
  const isRetired = state === 'retired';
  const out = {};
  for (const [k, v] of Object.entries(spec.pal)) {
    out[k] = adjustColor(v, mod.dim, isRetired);
  }
  out.W = isRetired ? adjustColor('#dce3f0', 0.88, true) : hex('#ffffff');
  out.I = hex('#ff3658'); // knockout crimson X eye
  out.i = hex('#9e0f29'); // knockout crimson dark
  out.Y = hex('#ff85a2'); // done rosy sparkle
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

function eraseEllipse(grid, cx, cy, rx, ry) {
  const x0 = Math.max(0, Math.floor(cx - rx - 0.5));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 0.5));
  const y0 = Math.max(0, Math.floor(cy - ry - 0.5));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + 0.5));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny <= 1.0) grid[y][x] = null;
    }
  }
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

function fillQuad(grid, ax, ay, bx, by, cx, cy, dx, dy, fn) {
  fillTriangle(grid, ax, ay, bx, by, cx, cy, fn);
  fillTriangle(grid, ax, ay, cx, cy, dx, dy, fn);
}

/** Organic rounded hollow ring (4x4 rounded oval — no boxy square corners!) */
function drawOvalRing(grid, cx, cy, hiCh, midCh, innerCh) {
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  // Top & bottom edges (2px wide)
  px(grid, rx, ry - 1, hiCh);
  px(grid, rx + 1, ry - 1, hiCh);
  px(grid, rx, ry + 2, midCh);
  px(grid, rx + 1, ry + 2, midCh);
  // Left & right edges (2px tall)
  px(grid, rx - 1, ry, hiCh);
  px(grid, rx - 1, ry + 1, midCh);
  px(grid, rx + 2, ry, hiCh);
  px(grid, rx + 2, ry + 1, midCh);
  // Crisp dark hollow core (2x2)
  if (innerCh) {
    px(grid, rx, ry, innerCh);
    px(grid, rx + 1, ry, innerCh);
    px(grid, rx, ry + 1, innerCh);
    px(grid, rx + 1, ry + 1, innerCh);
  }
}

/** Compact rounded diamond-ring (3x3 without harsh corners) */
function drawDiamondRing(grid, cx, cy, hiCh, midCh, innerCh) {
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  px(grid, rx, ry - 1, hiCh);
  px(grid, rx - 1, ry, hiCh);
  px(grid, rx + 1, ry, midCh);
  px(grid, rx, ry + 1, midCh);
  if (innerCh) px(grid, rx, ry, innerCh);
}

function applySelectiveOutline(grid, opts = {}) {
  const snap = grid.map((r) => r.slice());
  const alwaysDarkBottom = opts.alwaysDarkBottom !== false;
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
        (!alwaysDarkBottom || y < 38) &&
        (dn === 'H' ||
          rt === 'H' ||
          dn === 'L' ||
          rt === 'L' ||
          dn === 'R' ||
          dn === 'F' ||
          dn === 'C' ||
          rt === 'C' ||
          dn === 'P');
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function shade(nx, ny, bias = 0) {
  const v = -nx * 0.55 - ny * 0.72 + bias;
  if (v > 0.62) return 'H';
  if (v > 0.16) return 'L';
  if (v > -0.34) return 'M';
  if (v > -0.76) return 'D';
  return 'X';
}

function shadePurple(nx, ny, bias = 0) {
  const v = -nx * 0.55 - ny * 0.72 + bias;
  if (v > 0.45) return 'P';
  if (v > -0.15) return 'p';
  if (v > -0.65) return 'B';
  return 'b';
}

/* ============================================================================
   SHARED EXPRESSIONS & STATE MOTION
   ============================================================================ */

function getStateMotion(state, frameIdx) {
  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const sin = Math.sin(ph);
  const cos = Math.cos(ph);
  const lagSin = Math.sin(ph - 0.85);
  const lagCos = Math.cos(ph - 0.85);
  const isWorking = state === 'working';
  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';

  const bounceY = isAlert
    ? frameIdx === 1 || frameIdx === 2
      ? -2
      : frameIdx === 5
        ? -1
        : 0
    : isDone
      ? frameIdx === 1 || frameIdx === 2 || frameIdx === 5 || frameIdx === 6
        ? -2
        : 0
      : isWorking
        ? frameIdx === 2 || frameIdx === 3 || frameIdx === 4
          ? -1
          : 0
        : 0;
  const breathe = frameIdx >= 3 && frameIdx <= 6 ? 1 : 0;
  const shiverX = isIssue && (frameIdx === 1 || frameIdx === 5) ? (frameIdx === 1 ? -1 : 1) : 0;
  const headDrop = isIssue ? 1.5 : isWaiting ? 0.6 : isAlert ? -0.9 : isDone ? -0.7 : 0;
  const isBlink = isWorking && frameIdx === 6;

  return {
    ph,
    sin,
    cos,
    lagSin,
    lagCos,
    isWorking,
    isWaiting,
    isAlert,
    isDone,
    isIssue,
    bounceY,
    breathe,
    shiverX,
    headDrop,
    isBlink,
  };
}

/** Drawn AFTER applySelectiveOutline so sparkles never get ugly black borders! */
function drawDoneSparkle(grid, sx, sy, frameIdx, lights, pal) {
  const pulse = frameIdx % 4 < 2;
  px(grid, sx, sy, 'W');
  px(grid, sx - 1, sy, pulse ? 'Y' : 'T');
  px(grid, sx + 1, sy, pulse ? 'Y' : 'T');
  px(grid, sx, sy - 1, pulse ? 'T' : 'Y');
  px(grid, sx, sy + 1, pulse ? 'T' : 'Y');
  lights.push([sx, sy, 3.0, pal.Y, 0.22]);
}

function drawKnockoutXEye(grid, cx, cy, frameIdx, big = false) {
  const hot = frameIdx % 2 === 0;
  const main = hot ? 'I' : 'i';
  const sub = hot ? 'i' : 'I';
  px(grid, cx, cy, main);
  px(grid, cx - 1, cy - 1, sub);
  px(grid, cx + 1, cy - 1, sub);
  px(grid, cx - 1, cy + 1, sub);
  px(grid, cx + 1, cy + 1, sub);
  if (big) {
    px(grid, cx - 2, cy - 2, 'O');
    px(grid, cx + 2, cy - 2, 'O');
    px(grid, cx - 2, cy + 2, 'O');
    px(grid, cx + 2, cy + 2, 'O');
  }
}

function drawHappyArcEye(grid, cx, cy, wide = false) {
  px(grid, cx - 1, cy + 1, 'O');
  px(grid, cx, cy, 'O');
  px(grid, cx + 1, cy + 1, 'O');
  if (wide) {
    px(grid, cx - 2, cy + 1, 'O');
    px(grid, cx + 1, cy, 'O');
    px(grid, cx + 2, cy + 1, 'O');
  }
}

function drawClosedEye(grid, cx, cy, width = 3) {
  for (let i = 0; i < width; i += 1) {
    px(grid, cx + i, cy, 'O');
  }
}

function drawSleepingDashEye(grid, cx, cy) {
  px(grid, cx, cy, 'O');
  px(grid, cx + 1, cy, 'O');
  px(grid, cx + 2, cy, 'O');
}

/* ============================================================================
   1. COORDINATOR — PIKACHU (Electric · Volt Spark)
   ============================================================================ */

function renderPikachu(grid, state, frameIdx, lights, pal) {
  if (state === 'retired') {
    const gy = 43;
    const br = frameIdx >= 4 && frameIdx <= 6 ? -0.6 : 0;
    // Curled lightning tail tucked behind left
    fillQuad(grid, 9, gy - 7, 13, gy - 12, 16, gy - 10, 12, gy - 5, 'B');
    fillQuad(grid, 5, gy - 16, 12, gy - 19, 15, gy - 11, 8, gy - 10, (x, y) => (y < gy - 14 ? 'H' : 'L'));
    // Cozy plump curled yellow body grounded at y=43
    fillEllipse(grid, 21.5, gy - 7.0 + br, 12.2, 7.0, (x, y, nx, ny) => {
      if (nx < -0.1 && nx > -0.55 && ny < 0.05 && Math.abs(ny + 0.32) < 0.20) return 'B';
      return shade(nx, ny, 0.08);
    });
    // Folded long ears with jet-black tips + subtle sheen
    fillTriangle(grid, 25, gy - 12 + br, 13, gy - 18 + br, 20, gy - 9 + br, (x, y, w0, w1) =>
      w1 > 0.56 ? (w0 > 0.25 ? 'k' : 'K') : 'L',
    );
    fillTriangle(grid, 30, gy - 13 + br, 21, gy - 21 + br, 27, gy - 10 + br, (x, y, w0, w1) =>
      w1 > 0.56 ? 'K' : 'M',
    );
    // Round head resting on paws
    const hx = 31.0;
    const hy = gy - 8.2 + br * 0.5;
    fillEllipse(grid, hx, hy, 7.0, 5.8, (x, y, nx, ny) => shade(nx, ny, 0.12));
    fillEllipse(grid, hx + 1.4, hy + 2.4, 2.0, 1.7, 'C');
    drawSleepingDashEye(grid, hx + 0.8, hy - 0.3);
    px(grid, hx + 5.2, hy + 0.6, 'K');
    fillEllipse(grid, 34, gy - 1.8, 3.4, 1.7, 'M');
    fillEllipse(grid, 17, gy - 1.6, 3.6, 1.7, 'D');
    applySelectiveOutline(grid);
    return;
  }

  const m = getStateMotion(state, frameIdx);
  const gx = 24 + m.shiverX;
  const gy = 43 + m.bounceY;

  // UNMISTAKABLE 3-STEP LIGHTNING-BOLT ZIG-ZAG TAIL (cleanly separated from dorsal back stripes!)
  const tailFlick = m.isAlert ? -2.2 : m.isDone ? -2.5 : m.isIssue ? 2.5 : m.lagSin * 1.5;
  // Step 1: skinny brown base emerging cleanly from lower-left hip
  fillQuad(
    grid,
    gx - 7.5,
    gy - 7.5,
    gx - 13.0,
    gy - 10.5 + tailFlick * 0.2,
    gx - 12.0,
    gy - 7.5 + tailFlick * 0.2,
    gx - 7.0,
    gy - 5.0,
    (x, y) => (y < gy - 7.5 ? 'B' : 'b'),
  );
  // Step 2: crisp inward-upward lightning jag
  fillQuad(
    grid,
    gx - 13.5,
    gy - 9.8 + tailFlick * 0.3,
    gx - 9.5,
    gy - 17.2 + tailFlick * 0.5,
    gx - 6.8,
    gy - 15.2 + tailFlick * 0.5,
    gx - 10.5,
    gy - 8.8 + tailFlick * 0.3,
    (x, y) => (y < gy - 13 ? 'M' : 'B'),
  );
  // Step 3: wide iconic flat-topped lightning-bolt paddle!
  fillQuad(
    grid,
    gx - 20.5,
    gy - 23.0 + tailFlick,
    gx - 11.2,
    gy - 28.0 + tailFlick,
    gx - 7.2,
    gy - 16.2 + tailFlick * 0.6,
    gx - 14.5,
    gy - 15.0 + tailFlick * 0.6,
    (x, y) => {
      if (y < gy - 23 + tailFlick) return 'H';
      if (y < gy - 19 + tailFlick) return 'L';
      return 'M';
    },
  );

  // Plump yellow feet grounded at y=43
  fillEllipse(grid, gx - 4.2, gy - 1.3, 3.4, 1.5, (x, y, nx, ny) => (ny < 0 ? 'M' : 'D'));
  fillEllipse(grid, gx + 4.4, gy - 1.3, 3.5, 1.5, (x, y, nx, ny) => (ny < 0 ? 'L' : 'D'));

  // Smooth plump pear-shaped canary-yellow body + clean upper dorsal brown stripes on left back
  fillEllipse(grid, gx - 0.5, gy - 10.4, 8.2 + m.breathe * 0.2, 9.4, (x, y, nx, ny) => {
    if (nx < -0.58 && (Math.abs(ny + 0.30) < 0.11 || Math.abs(ny - 0.04) < 0.11)) return 'B';
    return shade(nx, ny, 0.10);
  });

  // Cute raised stubby yellow forepaws held happily at chest with soft shading separation
  const armLift = m.isDone || m.isAlert ? -2.0 : m.sin * 0.7;
  fillEllipse(grid, gx - 3.0, gy - 13.0 + armLift, 2.2, 3.0, (x, y, nx, ny) => (nx > 0.55 || ny > 0.55 ? 'D' : 'H'));
  fillEllipse(grid, gx + 5.6, gy - 13.0 - armLift * 0.5, 2.2, 3.0, (x, y, nx, ny) => (ny > 0.55 ? 'D' : 'L'));

  // Chubby Pikachu Head
  const hx = gx + 1.0;
  const hy = gy - 23.4 + m.headDrop;
  const earTwitch = m.isIssue ? 4.2 : m.isAlert ? -1.4 : m.sin * 1.1;

  // Far long pointed ear — playfully tilted slightly more sideways for authentic Pikachu charm!
  fillTriangle(
    grid,
    hx + 2.4,
    hy - 5.2,
    hx + 14.2,
    hy - 13.8 + earTwitch,
    hx + 7.2,
    hy - 3.2,
    (x, y, w0, w1) => {
      if (w1 > 0.54) return w0 > 0.24 && w1 < 0.78 ? 'k' : 'K';
      return w0 > 0.45 ? 'M' : 'L';
    },
  );

  // Near long pointed ear — upright-swept up-left with crisp jet-black tip + charcoal sheen!
  fillTriangle(
    grid,
    hx - 6.0,
    hy - 3.6,
    hx - 13.6,
    hy - 16.4 - earTwitch * 0.6,
    hx - 0.6,
    hy - 6.0,
    (x, y, w0, w1, w2) => {
      if (w1 > 0.54) return w2 > 0.18 && w1 < 0.78 ? 'k' : 'K';
      return w2 > 0.45 ? 'H' : 'L';
    },
  );

  // Round head + soft full cheeks
  fillEllipse(grid, hx, hy, 8.2, 7.2, (x, y, nx, ny) => shade(nx, ny, 0.14));
  fillEllipse(grid, hx + 0.5, hy + 2.4, 8.4, 4.6, (x, y, nx, ny) => shade(nx, ny, 0.10));

  // UNMISTAKABLE BRIGHT CRIMSON ROUND CHEEK POUCHES!
  fillEllipse(grid, hx - 4.8, hy + 2.6, 2.2, 2.1, (x, y, nx, ny) => (ny > 0.35 ? 'c' : 'C'));
  fillEllipse(grid, hx + 6.6, hy + 2.4, 1.9, 2.0, (x, y, nx, ny) => (ny > 0.35 ? 'c' : 'C'));

  // Tiny dot nose + cute 'w' mouth
  px(grid, hx + 2.5, hy + 1.0, 'K');
  px(grid, hx + 0.5, hy + 2.6, 'O');
  px(grid, hx + 1.5, hy + 3.2, 'O');
  px(grid, hx + 2.5, hy + 2.6, 'O');
  px(grid, hx + 3.5, hy + 3.2, 'O');
  px(grid, hx + 4.5, hy + 2.6, 'O');
  if (m.isDone || m.isAlert) {
    px(grid, hx + 2.5, hy + 3.6, 'C');
  }

  // Expressive Glossy Pikachu Eyes
  const lEx = Math.round(hx - 2.0);
  const rEx = Math.round(hx + 5.2);
  const ey = Math.round(hy - 0.6);

  if (m.isIssue) {
    drawKnockoutXEye(grid, lEx, ey, frameIdx);
    drawKnockoutXEye(grid, rEx, ey, frameIdx);
  } else if (m.isDone) {
    drawHappyArcEye(grid, lEx, ey);
    drawHappyArcEye(grid, rEx, ey);
  } else if (m.isBlink) {
    drawClosedEye(grid, lEx - 1, ey + 1, 3);
    drawClosedEye(grid, rEx - 1, ey + 1, 3);
  } else if (m.isWaiting) {
    px(grid, lEx - 1, ey, 'K');
    px(grid, lEx, ey, 'K');
    px(grid, lEx + 1, ey, 'K');
    px(grid, lEx - 1, ey + 1, 'K');
    px(grid, lEx, ey + 1, 'W');
    px(grid, lEx + 1, ey + 1, 'K');
    px(grid, rEx - 1, ey, 'K');
    px(grid, rEx, ey, 'K');
    px(grid, rEx - 1, ey + 1, 'W');
    px(grid, rEx, ey + 1, 'K');
  } else {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        px(grid, lEx + dx, ey + dy, 'K');
      }
    }
    px(grid, lEx, ey - 1, 'W');
    if (m.isAlert) px(grid, lEx - 1, ey, 'W');
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        px(grid, rEx + dx, ey + dy, 'K');
      }
    }
    px(grid, rEx, ey - 1, 'W');
  }

  // Selective outline BEFORE floating FX so electric sparks stay crisp & borderless!
  applySelectiveOutline(grid);

  if (m.isDone) {
    drawDoneSparkle(grid, hx + 10, hy - 5, frameIdx, lights, pal);
  }
  if (m.isWorking || m.isAlert) {
    const sp = frameIdx % 4;
    if (sp === 0 || sp === 2) {
      px(grid, hx - 9.0, hy + 1.4, 'T');
      px(grid, hx - 10.0, hy + 2.4, 't');
      px(grid, hx + 10.0, hy + 1.2, 'T');
      px(grid, hx + 11.0, hy + 2.2, 't');
      lights.push([hx - 5.5, hy + 2.5, 4.0, pal.T, 0.24]);
      lights.push([hx + 7.2, hy + 2.2, 3.6, pal.T, 0.20]);
    } else if (sp === 1) {
      px(grid, hx - 8.5, hy + 4.4, 't');
      px(grid, hx + 9.6, hy + 3.8, 'T');
      lights.push([hx - 5.5, hy + 2.5, 3.2, pal.t, 0.16]);
    }
  }
}

/* ============================================================================
   2. ALPHA — CHARIZARD (Fire · Flame Wing)
   ============================================================================ */

function renderCharizard(grid, state, frameIdx, lights, pal) {
  if (state === 'retired') {
    const gy = 43;
    const br = frameIdx >= 4 && frameIdx <= 6 ? -0.5 : 0;
    // Tail curled gracefully left with warm small sleeping ember flame
    fillQuadBezierTube(grid, [14, gy - 5], [6.5, gy - 4], [6.5, gy - 11], 2.8, 2.2, 1.3, (x, y, nx, ny) =>
      ny > 0.25 ? 'R' : 'M',
    );
    fillEllipse(grid, 6.5, gy - 13.5, 2.2, 2.8, (x, y, nx, ny) => (ny < -0.25 ? 'C' : ny < 0.2 ? 'f' : 'F'));
    // Curled heroic sleeping dragon body grounded at y=43
    fillEllipse(grid, 22, gy - 7.8 + br, 11.5, 7.6, (x, y, nx, ny) => (ny > 0.45 ? 'R' : shade(nx, ny, 0.04)));
    // Arched folded teal-lined dragon wing clearly shaped on back
    fillTriangle(grid, 12, gy - 10 + br, 22, gy - 19 + br, 28, gy - 7 + br, (x, y, w0, w1, w2) =>
      w2 < 0.22 || w1 > 0.72 ? 'L' : 'B',
    );
    // Dragon head with twin swept horns resting forward
    const hx = 32.5;
    const hy = gy - 8.5 + br * 0.5;
    fillTriangle(grid, hx - 1, hy - 3, hx - 5, hy - 9, hx + 1, hy - 3.5, 'M');
    fillTriangle(grid, hx - 3, hy - 2.5, hx - 8, hy - 8, hx - 0.5, hy - 3.5, 'L');
    fillEllipse(grid, hx, hy, 5.4, 4.4, (x, y, nx, ny) => shade(nx, ny, 0.1));
    fillEllipse(grid, hx + 4.4, hy + 1.0, 3.6, 2.3, (x, y, nx, ny) => (ny > 0.35 ? 'R' : 'M'));
    px(grid, hx + 6.8, hy + 0.2, 'O');
    drawSleepingDashEye(grid, hx + 0.5, hy - 0.5);
    applySelectiveOutline(grid);
    return;
  }

  const m = getStateMotion(state, frameIdx);
  const gx = 23 + m.shiverX;
  const gy = 43 + m.bounceY;
  const wingFlap = m.isIssue ? 3.0 : m.isWaiting ? 1.2 : m.isAlert || m.isDone ? -2.2 + m.sin * 1.8 : m.sin * 1.4;

  // FAR RIGHT DRAGON WING — Curved bat-dragon wing with vibrant teal webbing & top wing claw!
  {
    const shX = gx + 3.5;
    const shY = gy - 21.5;
    const apX = gx + 14.5;
    const apY = gy - 36.5 + wingFlap * 0.8;
    const midX = gx + 9.0;
    const midY = gy - 32.5 + wingFlap * 0.5;
    const tipX = gx + 21.5;
    const tipY = gy - 22.0 + wingFlap * 0.45;
    const baseX = gx + 4.5;
    const baseY = gy - 14.5;

    // Curved wing webbing (upper arch + outer fan)
    fillTriangle(grid, shX, shY, midX, midY, tipX, tipY, (x, y) =>
      y < gy - 27 + wingFlap * 0.5 ? 'B' : 'b',
    );
    fillTriangle(grid, midX, midY, apX, apY, tipX, tipY, (x, y) =>
      y < gy - 28 + wingFlap * 0.6 ? 'B' : 'b',
    );
    fillTriangle(grid, shX, shY, tipX, tipY, baseX, baseY, 'b');
    // Bat-wing bottom scallops
    eraseEllipse(grid, gx + 17.5, gy - 16.5 + wingFlap * 0.4, 3.3, 2.5);
    eraseEllipse(grid, gx + 10.5, gy - 13.8 + wingFlap * 0.3, 3.1, 2.3);
    // Inner wing finger rib
    for (let i = 0; i <= 10; i += 1) {
      const u = i / 10;
      px(grid, apX + (gx + 13.5 - apX) * u, apY + (gy - 16.5 - apY) * u, 'k');
    }
    // Curved orange wing arm & apex wing claw
    fillQuadBezierTube(grid, [shX, shY], [midX, midY], [apX, apY], 1.7, 1.5, 1.2, 'M');
    fillQuadBezierTube(grid, [apX, apY], [gx + 18.8, gy - 30.5 + wingFlap * 0.6], [tipX, tipY], 1.1, 0.9, 0.7, 'D');
    px(grid, apX, apY - 2, 'W');
    px(grid, apX + 1, apY - 1, 'L');
  }

  // NEAR LEFT DRAGON WING — Curved bat-dragon wing with vibrant teal webbing & top wing claw!
  {
    const shX = gx - 2.5;
    const shY = gy - 20.5;
    const apX = gx - 14.5;
    const apY = gy - 37.5 + wingFlap;
    const midX = gx - 8.5;
    const midY = gy - 33.0 + wingFlap * 0.6;
    const tipX = gx - 20.5;
    const tipY = gy - 21.5 + wingFlap * 0.5;
    const baseX = gx - 3.5;
    const baseY = gy - 13.5;

    fillTriangle(grid, shX, shY, midX, midY, tipX, tipY, (x, y) =>
      y < gy - 26 + wingFlap * 0.6 ? 'B' : 'b',
    );
    fillTriangle(grid, midX, midY, apX, apY, tipX, tipY, (x, y) =>
      y < gy - 28 + wingFlap * 0.7 ? 'B' : 'b',
    );
    fillTriangle(grid, shX, shY, tipX, tipY, baseX, baseY, 'b');
    // Bat-wing bottom scallops
    eraseEllipse(grid, gx - 16.5, gy - 16.0 + wingFlap * 0.5, 3.4, 2.6);
    eraseEllipse(grid, gx - 9.5, gy - 13.0 + wingFlap * 0.4, 3.1, 2.3);
    // Dark wing finger ribs
    for (let i = 0; i <= 12; i += 1) {
      const u = i / 12;
      px(grid, apX + (gx - 12.5 - apX) * u, apY + (gy - 16.0 - apY) * u, 'k');
      px(grid, apX + (gx - 6.5 - apX) * u, apY + (gy - 15.0 - apY) * u, 'k');
    }
    // Curved orange wing arm & apex wing claw
    fillQuadBezierTube(grid, [shX, shY], [midX, midY], [apX, apY], 1.9, 1.6, 1.3, 'L');
    fillQuadBezierTube(grid, [apX, apY], [gx - 18.5, gy - 30.5 + wingFlap * 0.7], [tipX, tipY], 1.2, 1.0, 0.7, 'M');
    px(grid, apX, apY - 2, 'W');
    px(grid, apX - 1, apY - 1, 'H');
  }

  // STURDY DRAGON TAIL + LIVELY DANCING TAIL FLAME!
  const flameDance = Math.sin(m.ph * 2) * 1.4;
  const tailEndX = gx - 16.5 + m.lagSin * 0.8;
  const tailEndY = gy - 9.0 + m.lagCos * 0.6;
  fillQuadBezierTube(
    grid,
    [gx - 5.5, gy - 7.5],
    [gx - 13.5, gy - 3.5],
    [tailEndX, tailEndY],
    3.4,
    2.4,
    1.3,
    (x, y, nx, ny) => (ny > 0.38 ? 'R' : shade(nx, ny, -0.05)),
  );
  const flameH = m.isAlert || m.isDone ? 9.5 : m.isWaiting ? 5.6 : 7.8 + (frameIdx % 2);
  fillEllipse(grid, tailEndX - 0.5, tailEndY - 3.2, 3.0, 3.4, (x, y, nx, ny, d) => {
    if (d < 0.42 && ny > -0.1) return 'W';
    if (d < 0.75) return 'F';
    return 'f';
  });
  fillTriangle(
    grid,
    tailEndX - 3.3,
    tailEndY - 2.6,
    tailEndX - 0.8 + flameDance,
    tailEndY - 2.6 - flameH,
    tailEndX + 2.5,
    tailEndY - 2.6,
    (x, y, w0, w1) => {
      if (w1 > 0.62) return 'C';
      if (w1 > 0.30) return 'f';
      return 'F';
    },
  );
  if (!m.isWaiting) {
    lights.push([tailEndX - 0.5, tailEndY - 4.8, 5.4, pal.f, m.isAlert ? 0.28 : 0.22]);
  }

  // Heroic muscular lower body + proud chest + FULLER CREAM-YELLOW BELLY!
  fillEllipse(grid, gx - 0.4, gy - 11.4, 8.6 + m.breathe * 0.25, 8.8, (x, y, nx, ny) => {
    if (nx > -0.22 && nx < 0.82 && ny > -0.70 && ny < 0.85) {
      return nx > 0.54 || ny > 0.58 ? 'r' : 'R';
    }
    return shade(nx, ny, -0.02);
  });
  fillEllipse(grid, gx + 0.6, gy - 18.8, 6.0 + m.breathe * 0.2, 5.6, (x, y, nx, ny) => {
    if (nx > -0.10 && nx < 0.78) return nx > 0.48 ? 'r' : 'R';
    return shade(nx, ny, 0.06);
  });

  // Sturdy dragon legs & clawed feet grounded at y=43
  fillEllipse(grid, gx - 5.2, gy - 5.5, 3.8, 4.5, (x, y, nx, ny) => shade(nx, ny, -0.08));
  fillEllipse(grid, gx - 4.4, gy - 1.4, 3.8, 1.7, (x, y, nx, ny) => (ny < 0 ? 'M' : 'D'));
  px(grid, gx - 1.2, gy - 0.8, 'W');
  px(grid, gx - 2.8, gy - 0.5, 'W');
  px(grid, gx - 4.4, gy - 0.5, 'W');

  fillEllipse(grid, gx + 5.2, gy - 5.5, 3.5, 4.3, (x, y, nx, ny) => shade(nx, ny, -0.16));
  fillEllipse(grid, gx + 6.4, gy - 1.4, 3.4, 1.6, (x, y, nx, ny) => (ny < 0 ? 'D' : 'X'));
  px(grid, gx + 9.6, gy - 0.8, 'W');
  px(grid, gx + 8.0, gy - 0.5, 'W');

  // Sculpted dragon arms with clawed hands
  const armPop = m.isAlert || m.isDone ? -2.0 : m.sin * 0.8;
  fillCapsule(grid, gx + 4.5, gy - 19.5, gx + 9.8, gy - 17.5 + armPop, 1.9, 1.5, 'D');
  px(grid, gx + 11.2, gy - 17.8 + armPop, 'W');
  px(grid, gx + 10.6, gy - 16.4 + armPop, 'W');

  fillCapsule(grid, gx - 4.8, gy - 18.8, gx - 1.2, gy - 14.5 + armPop, 2.1, 1.7, (x, y, nx, ny) => shade(nx, ny, 0.08));
  px(grid, gx + 0.5, gy - 14.2 + armPop, 'W');
  px(grid, gx - 0.2, gy - 13.0 + armPop, 'W');

  // Gracefully S-curved muscular dragon neck rising to bold head
  fillQuadBezierTube(
    grid,
    [gx - 0.4, gy - 20.5],
    [gx - 2.2, gy - 26.8],
    [gx + 2.4, gy - 32.0 + m.headDrop],
    4.1,
    3.4,
    3.2,
    (x, y, nx, ny) => (nx > 0.22 ? 'R' : shade(nx, ny, 0.06)),
  );

  // PROUDER, BOLDER SCULPTED CHARIZARD HEAD + CRISP TWIN HORNS + FULLER SNOUT!
  const hx = gx + 3.4;
  const hy = gy - 33.2 + m.headDrop;

  // Crisp twin swept-back dragon horns!
  fillTriangle(grid, hx - 0.2, hy - 3.2, hx - 6.5, hy - 10.2, hx + 2.8, hy - 2.8, 'D');
  fillTriangle(grid, hx - 3.4, hy - 2.2, hx - 10.6, hy - 9.0, hx - 0.2, hy - 3.6, (x, y, w0, w1) =>
    w1 > 0.55 ? 'H' : 'L',
  );

  // Bolder dragon skull & fuller sculpted snout
  fillEllipse(grid, hx, hy, 5.7, 4.8, (x, y, nx, ny) => shade(nx, ny, 0.12));
  fillEllipse(grid, hx + 5.8, hy + 0.9, 5.0, 3.1, (x, y, nx, ny) => (ny > 0.45 ? 'D' : shade(nx, ny, 0.08)));
  // Nostril, fierce smirk & crisp dragon fang!
  px(grid, hx + 9.2, hy - 0.3, 'O');
  px(grid, hx + 4.4, hy + 2.8, 'O');
  px(grid, hx + 5.8, hy + 2.9, 'O');
  px(grid, hx + 7.4, hy + 2.7, 'W');
  px(grid, hx + 8.8, hy + 2.4, 'O');

  // Fierce Charizard Eyes
  const ex = Math.round(hx + 2.2);
  const ey = Math.round(hy - 0.9);
  if (m.isIssue) {
    drawKnockoutXEye(grid, ex, ey, frameIdx);
  } else if (m.isDone) {
    drawHappyArcEye(grid, ex, ey);
  } else if (m.isBlink) {
    drawClosedEye(grid, ex - 1, ey, 3);
  } else if (m.isWaiting) {
    px(grid, ex - 1, ey, 'O');
    px(grid, ex, ey, 'E');
    px(grid, ex + 1, ey, 'O');
  } else {
    px(grid, ex - 1, ey - 1, 'O');
    px(grid, ex, ey - 1, 'O');
    px(grid, ex + 1, ey - 1, 'M');
    px(grid, ex - 1, ey, 'W');
    px(grid, ex, ey, 'E');
    px(grid, ex + 1, ey, 'e');
    px(grid, ex, ey + 1, 'O');
  }

  applySelectiveOutline(grid);

  if (m.isDone) {
    drawDoneSparkle(grid, hx + 10, hy - 6, frameIdx, lights, pal);
  }
  // Tiny flying fire ember spark above dancing tail flame on working / needs_you (borderless!)
  if (m.isWorking || m.isAlert) {
    const emberY = Math.round(tailEndY - 12 - (frameIdx % 4));
    const emberX = Math.round(tailEndX - 1 + Math.sin(m.ph * 2) * 1.5);
    px(grid, emberX, emberY, frameIdx % 2 === 0 ? 'F' : 'f');
  }
}

/* ============================================================================
   3. TRACKER — SQUIRTLE (Water · Shell Dash)
   ============================================================================ */

function renderSquirtle(grid, state, frameIdx, lights, pal) {
  if (state === 'retired') {
    const gy = 43;
    const br = frameIdx >= 4 && frameIdx <= 6 ? -0.5 : 0;
    // Fluffy curled blue squirrel tail behind left
    fillEllipse(grid, 9.5, gy - 6.8, 4.8, 4.8, (x, y, nx, ny) => shade(nx, ny, 0.1));
    px(grid, 8.5, gy - 7.5, 'D');
    px(grid, 9.5, gy - 8.5, 'D');
    px(grid, 10.5, gy - 7.5, 'D');
    px(grid, 9.5, gy - 6.5, 'X');
    // Glossy chestnut dome shell with crisp white rim & tan belly grounded at y=43
    fillEllipse(grid, 21.0, gy - 8.2 + br, 10.2, 8.0, (x, y, nx, ny) => {
      if (ny > 0.42 && ny < 0.64) return 'F';
      if (ny >= 0.64) return 'R';
      if (ny < -0.35 && nx < 0.1) return 'P';
      return ny < -0.05 ? 'B' : 'b';
    });
    // Adorable sleeping sky-blue head nestled snugly against front shell & arm
    const hx = 30.8;
    const hy = gy - 7.0 + br * 0.4;
    fillEllipse(grid, hx, hy, 6.2, 5.4, (x, y, nx, ny) => shade(nx, ny, 0.12));
    fillEllipse(grid, hx + 4.0, hy + 1.2, 2.6, 1.8, (x, y, nx, ny) => shade(nx, ny, 0.08));
    drawSleepingDashEye(grid, hx + 0.8, hy - 0.5);
    fillEllipse(grid, 28.5, gy - 1.8, 3.6, 1.7, 'L');
    applySelectiveOutline(grid);
    return;
  }

  const m = getStateMotion(state, frameIdx);
  const gx = 24 + m.shiverX;
  const gy = 43 + m.bounceY;

  // UNMISTAKABLE FLUFFY CURLED SPIRAL SKY-BLUE SQUIRREL TAIL!
  const tailBob = m.isAlert ? -2.0 : m.isDone ? -2.2 : m.lagSin * 1.4;
  fillQuadBezierTube(
    grid,
    [gx - 7.0, gy - 8.5],
    [gx - 15.2, gy - 7.5 + tailBob * 0.4],
    [gx - 14.5, gy - 15.5 + tailBob],
    3.0,
    3.8,
    4.6,
    (x, y, nx, ny) => shade(nx, ny, 0.12),
  );
  const tx = gx - 13.8;
  const ty = gy - 15.8 + tailBob;
  fillEllipse(grid, tx, ty, 5.5, 5.7, (x, y, nx, ny) => shade(nx, ny, 0.12));
  // Crisp inner spiral curl groove!
  px(grid, tx - 1, ty - 2, 'D');
  px(grid, tx, ty - 2, 'D');
  px(grid, tx + 1, ty - 1, 'D');
  px(grid, tx + 1, ty, 'D');
  px(grid, tx, ty + 1, 'D');
  px(grid, tx - 1, ty + 1, 'D');
  px(grid, tx - 2, ty, 'D');
  px(grid, tx - 2, ty - 1, 'X');
  px(grid, tx, ty, 'X');

  // UNMISTAKABLE GLOSSY CHESTNUT-BROWN ROUNDED TURTLE SHELL WITH CLEAN CURVED SCUTE PLATES!
  fillEllipse(grid, gx - 5.2, gy - 14.5, 8.8, 10.6, (x, y, nx, ny) => {
    // Clean authentic curved turtle shell plate seams (two subtle arched horizontal ribs + dorsal spine)
    const upperSeam = Math.abs(ny + 0.34 - nx * 0.16);
    const lowerSeam = Math.abs(ny - 0.30 + nx * 0.12);
    const backRidge = Math.abs(nx + 0.32 + ny * ny * 0.18) < 0.08 && ny > -0.78 && ny < 0.78;
    if (upperSeam < 0.06 || lowerSeam < 0.06 || backRidge) return 'f';
    // Glossy 3D chestnut dome shading
    const v = -nx * 0.55 - ny * 0.72;
    if (v > 0.52) return 'P';
    if (v > 0.06) return 'B';
    if (v > -0.44) return 'b';
    return 'f';
  });

  // CRISP WHITE SHELL RIM separating chestnut back shell & warm tan plastron!
  fillQuadBezierTube(
    grid,
    [gx - 2.2, gy - 23.8],
    [gx + 1.8, gy - 15.0],
    [gx - 2.6, gy - 5.2],
    1.8,
    2.1,
    1.8,
    (x, y, nx, ny) => (ny > 0.42 ? 'r' : 'F'),
  );

  // Sturdy sky-blue turtle legs & feet grounded at y=43
  fillEllipse(grid, gx - 1.5, gy - 3.6, 3.2, 3.6, (x, y, nx, ny) => shade(nx, ny, 0.06));
  fillEllipse(grid, gx - 0.5, gy - 1.2, 3.4, 1.6, (x, y, nx, ny) => (ny < 0 ? 'L' : 'D'));
  fillEllipse(grid, gx + 6.8, gy - 3.6, 2.9, 3.4, (x, y, nx, ny) => shade(nx, ny, -0.10));
  fillEllipse(grid, gx + 8.0, gy - 1.2, 3.1, 1.5, (x, y, nx, ny) => (ny < 0 ? 'M' : 'D'));

  // UNMISTAKABLE WARM TAN-CREAM SEGMENTED BELLY PLASTRON!
  fillEllipse(grid, gx + 3.6, gy - 13.6, 6.5 + m.breathe * 0.2, 9.0, (x, y, nx, ny) => {
    if (Math.abs(ny + 0.24) < 0.06 || Math.abs(ny - 0.28) < 0.06) return 'k';
    if (Math.abs(nx - 0.26) < 0.07 && ny > -0.62 && ny < 0.68) return 'k';
    if (nx > 0.55 || ny > 0.55) return 'r';
    return 'R';
  });

  // Natural playful bent sky-blue arms (NOT stiff zombie horizontal!)
  const armWave = m.isAlert || m.isDone ? -2.4 : m.sin * 1.1;
  fillCapsule(grid, gx + 7.2, gy - 18.2, gx + 11.4, gy - 14.0 + armWave, 1.9, 1.7, (x, y, nx, ny) => shade(nx, ny, -0.05));
  fillCapsule(grid, gx - 0.6, gy - 17.5, gx + 3.0, gy - 12.2 - armWave * 0.5, 2.2, 1.9, (x, y, nx, ny) => shade(nx, ny, 0.14));

  // LARGE ROUND EXPRESSIVE BALD SKY-BLUE HEAD!
  const hx = gx + 3.2;
  const hy = gy - 27.6 + m.headDrop;
  fillEllipse(grid, hx, hy, 8.2, 7.6, (x, y, nx, ny) => shade(nx, ny, 0.12));
  fillEllipse(grid, hx + 5.4, hy + 1.8, 3.8, 2.7, (x, y, nx, ny) => shade(nx, ny, 0.08));
  // Cute happy wide curved turtle smile!
  px(grid, hx + 3.2, hy + 3.1, 'O');
  px(grid, hx + 4.4, hy + 3.6, 'O');
  px(grid, hx + 5.6, hy + 3.6, 'O');
  px(grid, hx + 6.8, hy + 3.2, 'O');
  px(grid, hx + 7.8, hy + 2.6, 'O');
  if (m.isDone || m.isAlert) {
    px(grid, hx + 5.2, hy + 4.4, 'C');
    px(grid, hx + 6.2, hy + 4.4, 'C');
  }

  // Adorable Glossy Dark Mahogany-Brown Squirtle Eyes (clean, expressive, NEVER bloodshot!)
  const lEx = Math.round(hx + 0.6);
  const rEx = Math.round(hx + 6.2);
  const ey = Math.round(hy - 0.6);
  if (m.isIssue) {
    drawKnockoutXEye(grid, lEx, ey, frameIdx);
    drawKnockoutXEye(grid, rEx, ey, frameIdx);
  } else if (m.isDone) {
    drawHappyArcEye(grid, lEx, ey);
    drawHappyArcEye(grid, rEx, ey);
  } else if (m.isBlink) {
    drawClosedEye(grid, lEx - 1, ey + 1, 3);
    drawClosedEye(grid, rEx - 1, ey + 1, 2);
  } else if (m.isWaiting) {
    px(grid, lEx - 1, ey, 'O');
    px(grid, lEx, ey, 'O');
    px(grid, lEx + 1, ey, 'O');
    px(grid, lEx, ey + 1, 'E');
    px(grid, lEx + 1, ey + 1, 'e');
    px(grid, rEx - 1, ey, 'O');
    px(grid, rEx, ey, 'O');
    px(grid, rEx, ey + 1, 'E');
  } else {
    // Near big shiny Squirtle eye (clean 3x3 oval: dark upper lash + crisp white highlight + rich dark burgundy iris)
    px(grid, lEx - 1, ey - 1, 'O');
    px(grid, lEx, ey - 1, 'O');
    px(grid, lEx + 1, ey - 1, 'O');
    px(grid, lEx - 1, ey, 'W');
    px(grid, lEx, ey, 'e');
    px(grid, lEx + 1, ey, 'E');
    px(grid, lEx - 1, ey + 1, 'e');
    px(grid, lEx, ey + 1, 'E');
    px(grid, lEx + 1, ey + 1, 'e');
    // Far eye
    px(grid, rEx - 1, ey - 1, 'O');
    px(grid, rEx, ey - 1, 'O');
    px(grid, rEx - 1, ey, 'W');
    px(grid, rEx, ey, 'E');
    px(grid, rEx - 1, ey + 1, 'e');
    px(grid, rEx, ey + 1, 'E');
  }

  applySelectiveOutline(grid);

  if (m.isDone) {
    drawDoneSparkle(grid, hx + 10, hy - 6, frameIdx, lights, pal);
  }
  // Crisp borderless sparkling cyan water droplets on working / needs_you!
  if (m.isWorking || m.isAlert) {
    const dropY = gy - 19 - ((frameIdx * 2) % 6);
    px(grid, gx + 14, dropY, 'T');
    px(grid, gx + 14, dropY + 1, 't');
    if (frameIdx % 2 === 0) {
      px(grid, hx + 10, hy - 5, 'T');
      lights.push([gx + 14, dropY, 3.2, pal.t, 0.22]);
    }
  }
}

/* ============================================================================
   4. HUNTER — GENGAR (Ghost · Shadow Grin)
   ============================================================================ */

function renderGengar(grid, state, frameIdx, lights, pal) {
  if (state === 'retired') {
    const gy = 43;
    const br = frameIdx >= 4 && frameIdx <= 6 ? -0.5 : 0;
    // Bigger recognizable Gengar ears & spiky tuft even while sleeping!
    fillTriangle(grid, 11, gy - 13 + br, 7, gy - 23 + br, 18, gy - 15 + br, 'L');
    fillTriangle(grid, 30, gy - 15 + br, 40, gy - 23 + br, 36, gy - 13 + br, 'M');
    fillTriangle(grid, 19, gy - 15 + br, 22, gy - 20 + br, 25, gy - 15 + br, 'H');
    fillTriangle(grid, 24, gy - 15 + br, 27, gy - 19 + br, 29, gy - 15 + br, 'L');
    fillEllipse(grid, 24, gy - 9.0 + br, 13.5, 8.8, (x, y, nx, ny) => shade(nx, ny, 0.06));
    drawSleepingDashEye(grid, 17, gy - 11 + br);
    drawSleepingDashEye(grid, 28, gy - 11 + br);
    // Cute relaxed sleepy Gengar grin
    for (let x = 19; x <= 29; x += 1) px(grid, x, gy - 6.5 + br, 'R');
    px(grid, 21, gy - 6.5 + br, 'k');
    px(grid, 24, gy - 6.5 + br, 'k');
    px(grid, 27, gy - 6.5 + br, 'k');
    applySelectiveOutline(grid);
    return;
  }

  const m = getStateMotion(state, frameIdx);
  const gx = 24 + m.shiverX;
  const hoverY = m.isWorking ? Math.round(m.sin * 1.4) : m.bounceY;
  const gy = 43 + hoverY;

  // Stubby pointed shadow tail peeking lower-left
  fillTriangle(grid, gx - 11, gy - 8, gx - 18, gy - 5 + m.sin, gx - 10, gy - 3, 'D');

  // Solid connected spiky dorsal tufts along upper-left back silhouette (zero stray pixels!)
  fillTriangle(grid, gx - 11.5, gy - 23.0, gx - 15.5, gy - 24.5, gx - 10.0, gy - 18.5, 'M');
  fillTriangle(grid, gx - 12.5, gy - 17.5, gx - 16.5, gy - 18.0, gx - 11.0, gy - 12.5, 'D');

  // TALL POINTED TRIANGULAR EARS
  const earWiggle = m.isIssue ? 2.5 : m.isAlert ? -1.4 : m.sin * 0.8;
  fillTriangle(
    grid,
    gx - 13.5,
    gy - 25,
    gx - 16.5,
    gy - 39 + earWiggle,
    gx - 5.5,
    gy - 29,
    (x, y, w0, w1) => (w1 > 0.5 ? 'L' : 'M'),
  );
  fillTriangle(
    grid,
    gx + 5.5,
    gy - 29,
    gx + 16.5,
    gy - 39 + earWiggle,
    gx + 13.5,
    gy - 25,
    (x, y, w0, w1) => (w1 > 0.5 ? 'M' : 'D'),
  );

  // JAGGED SPIKY CREST TUFTS BETWEEN EARS!
  fillTriangle(grid, gx - 6.5, gy - 29, gx - 3.5, gy - 35.5, gx - 0.5, gy - 29, 'H');
  fillTriangle(grid, gx - 2.0, gy - 30, gx + 1.2, gy - 36.8, gx + 4.2, gy - 29.5, 'L');
  fillTriangle(grid, gx + 2.5, gy - 29, gx + 5.8, gy - 34.5, gx + 8.0, gy - 28.5, 'M');

  // Stubby rounded wide-set legs grounded at y=43
  fillEllipse(grid, gx - 7.8, gy - 3.2, 4.2, 3.6, (x, y, nx, ny) => shade(nx, ny, -0.05));
  fillEllipse(grid, gx + 7.8, gy - 3.2, 4.2, 3.6, (x, y, nx, ny) => shade(nx, ny, -0.15));

  // PLUMP ROUND-BOTTOMED DEEP ROYAL-VIOLET SHADOW BODY!
  fillEllipse(grid, gx, gy - 17.5, 13.8 + m.breathe * 0.25, 14.2, (x, y, nx, ny) => shade(nx, ny, 0.08));

  // Mischievous stubby 3-clawed arms on both flanks
  const armBob = m.isAlert || m.isDone ? -2.2 : m.sin * 1.2;
  fillEllipse(grid, gx - 13.8, gy - 15.0 + armBob, 3.6, 3.2, (x, y, nx, ny) => shade(nx, ny, 0.1));
  px(grid, gx - 17.2, gy - 16.2 + armBob, 'L');
  px(grid, gx - 17.5, gy - 14.2 + armBob, 'M');
  fillEllipse(grid, gx + 14.0, gy - 15.5 - armBob, 3.6, 3.2, (x, y, nx, ny) => shade(nx, ny, -0.1));
  px(grid, gx + 17.4, gy - 16.5 - armBob, 'M');
  px(grid, gx + 17.6, gy - 14.5 - armBob, 'D');

  // UNMISTAKABLE PIERCING SLANTED GLOWING CRIMSON-RED EYES!
  const ey = Math.round(gy - 22.0 + m.headDrop * 0.6);
  if (m.isIssue) {
    drawKnockoutXEye(grid, gx - 5, ey, frameIdx, true);
    drawKnockoutXEye(grid, gx + 6, ey, frameIdx, true);
  } else if (m.isDone) {
    drawHappyArcEye(grid, gx - 5, ey, true);
    drawHappyArcEye(grid, gx + 6, ey, true);
  } else if (m.isBlink) {
    drawClosedEye(grid, gx - 8, ey + 1, 5);
    drawClosedEye(grid, gx + 4, ey + 1, 5);
  } else if (m.isWaiting) {
    for (let x = gx - 8; x <= gx - 3; x += 1) {
      px(grid, x, ey, 'O');
      px(grid, x, ey + 1, 'E');
    }
    px(grid, gx - 5, ey + 1, 'O');
    for (let x = gx + 4; x <= gx + 9; x += 1) {
      px(grid, x, ey, 'O');
      px(grid, x, ey + 1, 'E');
    }
    px(grid, gx + 6, ey + 1, 'O');
  } else {
    fillTriangle(grid, gx - 9.2, ey - 2.4, gx - 1.8, ey + 1.8, gx - 7.8, ey + 2.6, (x, y, w0, w1, w2) =>
      w2 > 0.55 ? 'e' : 'E',
    );
    px(grid, gx - 5, ey + 1, 'O');
    px(grid, gx - 7, ey, 'C');

    fillTriangle(grid, gx + 10.0, ey - 2.4, gx + 2.8, ey + 1.8, gx + 8.6, ey + 2.6, (x, y, w0, w1, w2) =>
      w2 > 0.55 ? 'e' : 'E',
    );
    px(grid, gx + 6, ey + 1, 'O');
    px(grid, gx + 8, ey, 'C');

    lights.push([gx - 5, ey + 1, 3.6, pal.E, m.isAlert ? 0.28 : 0.20]);
    lights.push([gx + 6, ey + 1, 3.6, pal.E, m.isAlert ? 0.28 : 0.20]);
  }

  // HUGE UNMISTAKABLE CRESCENT-TAPERED WHITE MISCHIEVOUS TOOTHY GRIN!
  const my = Math.round(gy - 14.5 + m.headDrop * 0.5);
  for (let dx = -10; dx <= 10; dx += 1) {
    const u = dx / 10.0;
    const u2 = u * u;
    const topY = my - Math.round(u2 * 3.0);
    const botY = my + Math.round((1 - u2) * 4.4) - Math.round(u2 * 1.4);
    if (botY <= topY) continue;
    for (let y = topY; y <= botY; y += 1) {
      if (y === topY || y === botY || Math.abs(dx) === 10) {
        px(grid, gx + dx, y, 'O');
      } else {
        const isDivider = dx === -6 || dx === -2 || dx === 2 || dx === 6;
        px(grid, gx + dx, y, isDivider ? 'k' : y === botY - 1 ? 'R' : 'W');
      }
    }
  }

  applySelectiveOutline(grid);

  if (m.isDone) {
    drawDoneSparkle(grid, gx + 15, gy - 32, frameIdx, lights, pal);
  }
  // Crisp borderless eerie violet shadow wisps around feet on working / needs_you!
  if (m.isWorking || m.isAlert) {
    const wispPhase = frameIdx % 4;
    const wy1 = gy - 4 - wispPhase;
    const wy2 = gy - 6 - ((wispPhase + 2) % 4);
    px(grid, gx - 16, wy1, 't');
    px(grid, gx - 16, wy1 - 1, 'T');
    px(grid, gx + 17, wy2, 't');
    px(grid, gx + 17, wy2 - 1, 'T');
    lights.push([gx, gy - 2, 7.0, pal.t, 0.18]);
  }
}

/* ============================================================================
   5. SENTINEL — BULBASAUR (Grass · Vine Guard)
   ============================================================================ */

function renderBulbasaur(grid, state, frameIdx, lights, pal) {
  if (state === 'retired') {
    const gy = 43;
    const br = frameIdx >= 4 && frameIdx <= 6 ? -0.5 : 0;
    // Wide plump layered emerald bulb tilted slightly back on sleeping body
    fillEllipse(grid, 17, gy - 15.2 + br, 10.0, 8.2, (x, y, nx, ny) => {
      if (Math.abs(nx + 0.15) < 0.13) return 'f';
      return ny < -0.1 ? 'B' : 'b';
    });
    fillTriangle(grid, 11, gy - 20 + br, 14, gy - 26 + br, 20, gy - 21 + br, 'B');
    // Loafing seafoam body grounded at y=43
    fillEllipse(grid, 21.5, gy - 6.5 + br * 0.5, 13.0, 6.8, (x, y, nx, ny) => {
      if (nx < -0.18 && nx > -0.55 && ny > -0.1 && ny < 0.4) return 'S';
      return shade(nx, ny, 0.04);
    });
    // Head resting forward on tucked paws
    const hx = 33.5;
    const hy = gy - 6.8 + br * 0.3;
    fillTriangle(grid, hx - 4, hy - 4, hx - 5, hy - 8.5, hx - 1, hy - 4, 'M');
    fillEllipse(grid, hx, hy, 6.6, 5.4, (x, y, nx, ny) => shade(nx, ny, 0.1));
    px(grid, hx - 1, hy - 2, 'S');
    px(grid, hx, hy - 2, 'S');
    drawSleepingDashEye(grid, hx + 1.0, hy - 0.2);
    fillEllipse(grid, 32, gy - 1.5, 3.8, 1.6, 'D');
    applySelectiveOutline(grid);
    return;
  }

  const m = getStateMotion(state, frameIdx);
  const gx = 22 + m.shiverX;
  const gy = 43 + m.bounceY;
  const bulbShift = m.breathe * 0.4 + (m.isAlert ? -0.8 : 0);

  // Far back leg & far front leg grounded cleanly at y=43
  fillCapsule(grid, gx - 5.2, gy - 9.0, gx - 4.4, gy - 1.6, 2.8, 2.8, 'D');
  fillCapsule(grid, gx + 12.2, gy - 10.0, gx + 13.2, gy - 1.6, 2.8, 2.8, 'D');
  px(grid, gx + 15.8, gy - 0.8, 'W');

  // UNMISTAKABLE WIDE PLUMP LAYERED EMERALD PLANT BULB (tilted slightly back with thick natural curled tip!)
  const bx = gx - 5.0;
  const by = gy - 21.5 + bulbShift;
  // Thick organic garlic/cabbage bulb peak tilted slightly left-back!
  fillTriangle(
    grid,
    bx - 7.0,
    by - 4.0,
    bx - 5.5 + m.sin * 0.6,
    by - 13.0,
    bx + 5.5,
    by - 4.5,
    (x, y, w0, w1) => {
      if (w1 > 0.62) return 'F';
      if (w1 > 0.32) return 'B';
      return 'b';
    },
  );
  // Wide plump overlapping bulb leaves with diagonal curved leaf-fold shading!
  fillEllipse(grid, bx, by, 12.2, 9.2, (x, y, nx, ny) => {
    const seam1 = Math.abs(nx + 0.34 - ny * 0.28);
    const seam2 = Math.abs(nx - 0.26 + ny * 0.22);
    if ((seam1 < 0.07 || seam2 < 0.07) && ny > -0.78 && ny < 0.78) return 'k';
    if ((seam1 < 0.14 || seam2 < 0.14) && ny > -0.68 && ny < 0.72) return 'f';
    const v = -nx * 0.55 - ny * 0.72;
    if (v > 0.56) return 'F';
    if (v > 0.12) return 'B';
    if (v > -0.35) return 'b';
    return 'f';
  });

  // Broad sturdy seafoam-teal quadruped body with iconic dark emerald spots!
  fillEllipse(grid, gx - 0.5, gy - 11.5, 12.6 + m.breathe * 0.2, 7.6, (x, y, nx, ny) => {
    if (Math.hypot((nx + 0.45) * 1.4, (ny - 0.05) * 1.6) < 0.36) return 'S';
    if (Math.hypot((nx + 0.05) * 1.6, (ny - 0.28) * 1.8) < 0.26) return 'S';
    return shade(nx, ny, 0.02);
  });

  // Squat sturdy tapered quadruped legs grounded at y=43 with crisp white claws!
  fillCapsule(grid, gx - 9.2, gy - 10.5, gx - 9.2, gy - 1.8, 3.5, 3.4, (x, y, nx, ny) => {
    if (nx > -0.2 && nx < 0.45 && ny > -0.25 && ny < 0.28) return 'S';
    return shade(nx, ny, 0.06);
  });
  fillEllipse(grid, gx - 8.2, gy - 1.4, 3.6, 1.5, (x, y, nx, ny) => (ny < 0 ? 'M' : 'D'));
  px(grid, gx - 5.6, gy - 0.8, 'W');
  px(grid, gx - 7.4, gy - 0.6, 'W');

  fillCapsule(grid, gx + 5.6, gy - 10.5, gx + 6.0, gy - 1.8, 3.3, 3.2, (x, y, nx, ny) => shade(nx, ny, 0.08));
  fillEllipse(grid, gx + 6.8, gy - 1.4, 3.4, 1.5, (x, y, nx, ny) => (ny < 0 ? 'L' : 'D'));
  px(grid, gx + 9.6, gy - 0.8, 'W');
  px(grid, gx + 8.0, gy - 0.6, 'W');

  // Crisp subtle shadow under chin separating broad head from front shoulder!
  fillEllipse(grid, gx + 8.5, gy - 11.2, 6.2, 2.2, 'D');

  // WIDE CHEERFUL BROAD BULBASAUR HEAD!
  const hx = gx + 10.5;
  const hy = gy - 16.8 + m.headDrop * 0.7;

  // Crisp little triangular pointed ears!
  fillTriangle(grid, hx + 2.8, hy - 4.8, hx + 5.8, hy - 10.4, hx + 6.6, hy - 4.2, 'M');
  fillTriangle(grid, hx - 5.2, hy - 4.6, hx - 6.0, hy - 10.8, hx - 1.0, hy - 5.4, 'L');

  // Broad frog-dino head + crisp emerald forehead spots
  fillEllipse(grid, hx, hy, 8.8, 7.0, (x, y, nx, ny) => {
    if (Math.hypot((nx + 0.15) * 2.2, (ny + 0.55) * 2.4) < 0.42) return 'S';
    if (Math.hypot((nx - 0.35) * 2.6, (ny + 0.62) * 2.8) < 0.28) return 'S';
    return shade(nx, ny, 0.10);
  });

  // Wide friendly smile with cute little white fangs!
  for (let dx = -2; dx <= 7; dx += 1) {
    const curve = dx < 0 || dx > 5 ? -1 : 0;
    px(grid, hx + dx, hy + 3.4 + curve, 'O');
  }
  px(grid, hx + 1, hy + 3.9, 'W');
  px(grid, hx + 5, hy + 3.7, 'W');
  if (m.isDone || m.isAlert) {
    px(grid, hx + 2, hy + 4.5, 'C');
    px(grid, hx + 3, hy + 4.5, 'C');
    px(grid, hx + 4, hy + 4.5, 'C');
  }

  // LARGER VIVID CRIMSON-RED EYES IN CRISP WHITE SCLERA!
  const lEx = Math.round(hx - 1.5);
  const rEx = Math.round(hx + 5.2);
  const ey = Math.round(hy - 0.8);
  if (m.isIssue) {
    drawKnockoutXEye(grid, lEx, ey, frameIdx);
    drawKnockoutXEye(grid, rEx, ey, frameIdx);
  } else if (m.isDone) {
    drawHappyArcEye(grid, lEx, ey);
    drawHappyArcEye(grid, rEx, ey);
  } else if (m.isBlink) {
    drawClosedEye(grid, lEx - 1, ey + 1, 3);
    drawClosedEye(grid, rEx - 1, ey + 1, 3);
  } else if (m.isWaiting) {
    px(grid, lEx - 1, ey, 'O');
    px(grid, lEx, ey, 'O');
    px(grid, lEx + 1, ey, 'O');
    px(grid, lEx - 1, ey + 1, 'W');
    px(grid, lEx, ey + 1, 'E');
    px(grid, lEx + 1, ey + 1, 'e');
    px(grid, rEx - 1, ey, 'O');
    px(grid, rEx, ey, 'O');
    px(grid, rEx, ey + 1, 'E');
  } else {
    // Near large vivid crimson eye (clean sclera left + vivid crimson iris + top-right highlight!)
    px(grid, lEx - 1, ey - 1, 'O');
    px(grid, lEx, ey - 1, 'O');
    px(grid, lEx + 1, ey - 1, 'O');
    px(grid, lEx - 1, ey, 'W');
    px(grid, lEx, ey, 'E');
    px(grid, lEx + 1, ey, 'W');
    px(grid, lEx - 1, ey + 1, 'W');
    px(grid, lEx, ey + 1, 'E');
    px(grid, lEx + 1, ey + 1, 'e');
    // Far vivid crimson eye
    px(grid, rEx - 1, ey - 1, 'O');
    px(grid, rEx, ey - 1, 'O');
    px(grid, rEx - 1, ey, 'W');
    px(grid, rEx, ey, 'E');
    px(grid, rEx - 1, ey + 1, 'E');
    px(grid, rEx, ey + 1, 'e');
  }

  applySelectiveOutline(grid);

  if (m.isDone) {
    drawDoneSparkle(grid, bx + 4, by - 13, frameIdx, lights, pal);
  }
  // Borderless fresh green leaf sparkles floating cleanly in open air near bulb tip on working / needs_you!
  if (m.isWorking || m.isAlert) {
    const lfX = bx - 9 + Math.round(m.sin * 2);
    const lfY = by - 13 - (frameIdx % 2);
    px(grid, lfX, lfY, 'T');
    px(grid, lfX + 1, lfY - 1, 't');
    if (frameIdx % 2 === 0) {
      lights.push([bx - 3, by - 11, 4.0, pal.T, 0.18]);
    }
  }
}

/* ============================================================================
   6. ARCTIC — MEWTWO (Psychic · Psystrike)
   ============================================================================ */

function renderMewtwo(grid, state, frameIdx, lights, pal) {
  if (state === 'retired') {
    const gy = 43;
    const br = frameIdx >= 4 && frameIdx <= 6 ? -0.5 : 0;
    // Thick vivid royal-purple tail curled snugly around resting Mewtwo
    fillQuadBezierTube(grid, [16, gy - 5], [6, gy - 7], [14, gy - 18], 3.2, 3.0, 2.4, (x, y, nx, ny) =>
      shadePurple(nx, ny, 0.08),
    );
    // Grounded curled pearl-white body & royal-purple belly
    fillEllipse(grid, 24, gy - 6.8 + br, 10.0, 6.4, (x, y, nx, ny) =>
      ny > 0.12 && nx < 0.3 ? shadePurple(nx, ny, 0.04) : shade(nx, ny, 0.1),
    );
    // Sleek feline head tucked gently
    const hx = 31.2;
    const hy = gy - 10.0 + br * 0.5;
    fillQuad(grid, hx - 3.6, hy - 3.2, hx - 4.8, hy - 7.8, hx - 2.8, hy - 8.0, hx - 1.2, hy - 3.8, 'L');
    fillQuad(grid, hx + 1.2, hy - 3.8, hx + 2.8, hy - 8.0, hx + 4.4, hy - 7.4, hx + 3.6, hy - 3.2, 'M');
    fillEllipse(grid, hx, hy, 5.2, 4.4, (x, y, nx, ny) => shade(nx, ny, 0.12));
    drawSleepingDashEye(grid, hx + 0.5, hy - 0.3);
    applySelectiveOutline(grid);
    return;
  }

  const m = getStateMotion(state, frameIdx);
  const gx = 26 + m.shiverX;
  // Smooth levitating psychic hover (1–2px sine float!)
  const hoverY = m.isIssue ? 2 : m.isWaiting ? Math.round(m.sin * 0.8) : Math.round(m.sin * 1.8) - 1;
  const gy = 42 + hoverY;

  // UNMISTAKABLE LONG SWEEPING THICK ROYAL-PURPLE TAIL!
  const tailWave = m.lagSin * 1.8;
  fillQuadBezierTube(
    grid,
    [gx - 2.0, gy - 12.2],
    [gx - 17.5, gy - 3.2 + tailWave * 0.4],
    [gx - 18.2, gy - 19.0 + tailWave],
    3.8,
    3.2,
    2.6,
    (x, y, nx, ny) => shadePurple(nx, ny, 0.06),
  );
  fillQuadBezierTube(
    grid,
    [gx - 18.2, gy - 19.0 + tailWave],
    [gx - 18.6, gy - 28.0 + tailWave],
    [gx - 12.4, gy - 31.2 + tailWave * 1.2],
    2.6,
    2.5,
    3.0, // iconic rounded bulbous purple tail tip!
    (x, y, nx, ny) => shadePurple(nx, ny, 0.14),
  );

  // REGAL BENT-ELBOW PSYCHIC CASTING ARM (elbow bent down-right, forearm & hand raised summoning Psystrike!)
  const handRaise = m.isAlert || m.isDone ? -2.6 : m.sin * 1.2;
  fillCapsule(grid, gx + 3.0, gy - 24.0, gx + 7.6, gy - 20.5 + handRaise * 0.4, 1.5, 1.3, 'M');
  fillCapsule(grid, gx + 7.6, gy - 20.5 + handRaise * 0.4, gx + 10.6, gy - 25.0 + handRaise, 1.3, 1.3, 'L');
  fillEllipse(grid, gx + 11.2, gy - 26.0 + handRaise, 1.8, 1.7, 'H'); // splayed psychic palm

  // SCULPTURAL ATHLETIC FELINE LEGS (thick muscular thighs -> slender tapered calves -> 3-toed feline feet!)
  // Far leg
  fillEllipse(grid, gx + 3.6, gy - 10.2, 3.4, 4.8, (x, y, nx, ny) => shade(nx, ny, -0.08));
  fillCapsule(grid, gx + 4.4, gy - 6.2, gx + 5.8, gy - 1.4, 1.4, 1.1, 'D');
  fillEllipse(grid, gx + 7.4, gy - 0.8, 2.5, 1.1, 'M');
  // Near leg
  fillEllipse(grid, gx - 2.8, gy - 9.8, 3.9, 5.2, (x, y, nx, ny) => shade(nx, ny, 0.10));
  fillCapsule(grid, gx - 3.6, gy - 5.6, gx - 1.8, gy - 1.2, 1.6, 1.2, 'L');
  fillEllipse(grid, gx - 0.1, gy - 0.6, 2.8, 1.2, 'H');

  // BOLD VIVID ROYAL-PURPLE LOWER BELLY / PELVIS!
  fillEllipse(grid, gx + 0.5, gy - 14.0, 5.4, 5.4, (x, y, nx, ny) => shadePurple(nx, ny, 0.10));

  // Sleek pearl-white torso & sculpted chest plate
  fillCapsule(grid, gx + 0.2, gy - 25.0, gx + 0.4, gy - 17.5, 3.9, 2.8, (x, y, nx, ny) => shade(nx, ny, 0.12));
  fillEllipse(grid, gx + 1.2, gy - 23.0, 4.4, 3.3, (x, y, nx, ny) => shade(nx, ny, 0.16));

  // UNMISTAKABLE CURVED NECK-TUBE RIDGE behind neck with crisp dark separation groove!
  fillQuadBezierTube(
    grid,
    [gx - 2.0, gy - 30.0],
    [gx - 6.8, gy - 27.2],
    [gx - 2.6, gy - 23.0],
    1.6,
    1.6,
    1.6,
    (x, y, nx, ny) => shade(nx, ny, -0.06),
  );
  px(grid, gx - 3, gy - 27, 'X');
  px(grid, gx - 3, gy - 26, 'X');

  // Near left slender arm poised coolly back at hip
  fillCapsule(grid, gx - 2.8, gy - 23.8, gx - 6.6, gy - 17.6 - handRaise * 0.3, 1.5, 1.3, 'L');
  fillEllipse(grid, gx - 7.0, gy - 16.6 - handRaise * 0.3, 1.8, 1.6, 'H');

  // FIERCE REGAL MEWTWO FELINE HEAD + CRISP BLUNT HORN-EARS!
  const hx = gx + 0.8;
  const hy = gy - 32.2 + m.headDrop * 0.6;

  // Crisp rectangular blunt feline horn-ears
  fillQuad(grid, hx - 3.6, hy - 3.2, hx - 5.2, hy - 8.2, hx - 2.8, hy - 8.4, hx - 0.8, hy - 3.8, 'L');
  fillQuad(grid, hx + 1.4, hy - 3.8, hx + 2.8, hy - 8.4, hx + 5.0, hy - 7.8, hx + 3.8, hy - 3.0, 'M');

  // Sculpted feline skull + strong brow + sleek muzzle
  fillEllipse(grid, hx, hy, 5.4, 4.6, (x, y, nx, ny) => shade(nx, ny, 0.14));
  fillEllipse(grid, hx + 3.8, hy + 1.3, 2.9, 2.0, (x, y, nx, ny) => shade(nx, ny, 0.08));
  px(grid, hx + 4.8, hy + 2.3, 'X');

  // FIERCE NARROWED PURPLE LEGENDARY EYES!
  const lEx = Math.round(hx - 0.6);
  const rEx = Math.round(hx + 3.8);
  const ey = Math.round(hy - 0.4);
  if (m.isIssue) {
    drawKnockoutXEye(grid, lEx, ey, frameIdx);
    drawKnockoutXEye(grid, rEx, ey, frameIdx);
  } else if (m.isDone) {
    drawHappyArcEye(grid, lEx, ey);
    drawHappyArcEye(grid, rEx, ey);
  } else if (m.isBlink) {
    drawClosedEye(grid, lEx - 1, ey, 3);
    drawClosedEye(grid, rEx - 1, ey, 2);
  } else if (m.isWaiting) {
    px(grid, lEx - 1, ey, 'O');
    px(grid, lEx, ey, 'E');
    px(grid, lEx + 1, ey, 'O');
    px(grid, rEx, ey, 'E');
  } else {
    // Sharp fierce furrowed brow angling down toward bridge of nose!
    px(grid, lEx - 1, ey - 2, 'D');
    px(grid, lEx - 1, ey - 1, 'O');
    px(grid, lEx, ey - 1, 'O');
    px(grid, lEx + 1, ey - 1, 'O');
    px(grid, lEx - 1, ey, 'W');
    px(grid, lEx, ey, 'E');
    px(grid, lEx + 1, ey, 'e');
    px(grid, lEx, ey + 1, 'e');

    px(grid, rEx - 1, ey - 1, 'O');
    px(grid, rEx, ey - 1, 'O');
    px(grid, rEx - 1, ey, 'W');
    px(grid, rEx, ey, 'E');
    px(grid, rEx, ey + 1, 'e');
  }

  applySelectiveOutline(grid);

  if (m.isDone) {
    drawDoneSparkle(grid, gx + 14, gy - 32, frameIdx, lights, pal);
  }
  // Crisp borderless glowing violet-cyan Psystrike energy orb floating cleanly above raised palm!
  if (m.isWorking || m.isAlert) {
    const sx = Math.round(gx + 13.5);
    const sy = Math.round(gy - 29.8 + handRaise + Math.sin(m.ph * 2) * 1.0);
    const hot = frameIdx % 2 === 0;
    px(grid, sx, sy, 'W');
    px(grid, sx - 1, sy, hot ? 'T' : 't');
    px(grid, sx + 1, sy, hot ? 't' : 'T');
    px(grid, sx, sy - 1, hot ? 't' : 'T');
    px(grid, sx, sy + 1, hot ? 'T' : 't');
    if (m.isAlert) {
      px(grid, sx - 2, sy, 'C');
      px(grid, sx + 2, sy, 'C');
    }
    lights.push([sx, sy, 4.8, hot ? pal.T : pal.t, m.isAlert ? 0.28 : 0.24]);
  }
}

/* ============================================================================
   7. WATCHER — UMBREON (Dark · Moonlight Rings)
   ============================================================================ */

function renderUmbreon(grid, state, frameIdx, lights, pal) {
  if (state === 'retired') {
    const gy = 43;
    const br = frameIdx >= 4 && frameIdx <= 6 ? -0.5 : 0;
    // Bushy midnight fox tail curled left with luminous golden band!
    fillQuadBezierTube(grid, [13, gy - 5], [5.5, gy - 4.5], [9.5, gy - 14], 3.0, 2.8, 1.8, (x, y, nx, ny, d, u) =>
      u > 0.45 && u < 0.72 ? 'C' : shade(nx, ny, 0.08),
    );
    // Sleek curled velvet midnight fox body grounded at y=43
    fillEllipse(grid, 22, gy - 6.6 + br, 11.4, 6.4, (x, y, nx, ny) => shade(nx, ny, 0.1));
    drawDiamondRing(grid, 17, gy - 6.5 + br, 'C', 'c', 'D');
    // Long swept fox ears folded back with glowing golden rings
    fillTriangle(grid, 26, gy - 11 + br, 14, gy - 18 + br, 22, gy - 8.5 + br, (x, y, w0, w1) =>
      w1 > 0.38 && w1 < 0.62 ? 'C' : 'L',
    );
    // Sleeping sleek fox head
    const hx = 31.2;
    const hy = gy - 8.0 + br * 0.5;
    fillEllipse(grid, hx, hy, 5.8, 4.8, (x, y, nx, ny) => shade(nx, ny, 0.14));
    fillEllipse(grid, hx + 4.8, hy + 1.2, 2.8, 1.7, 'M');
    drawDiamondRing(grid, hx + 0.5, hy - 2.6, 'C', 'c', 'D');
    drawSleepingDashEye(grid, hx + 1.0, hy + 0.2);
    applySelectiveOutline(grid);
    return;
  }

  const m = getStateMotion(state, frameIdx);
  const gx = 23 + m.shiverX;
  const gy = 43 + m.bounceY;
  const ringPulse = (m.isWorking || m.isAlert) && frameIdx % 4 < 2;
  const ringHi = ringPulse ? 'T' : 'C';
  const ringMid = ringPulse ? 'C' : 'c';

  // BUSHY UPRIGHT SWEPT NOCTURNAL FOX TAIL WITH LUMINOUS GOLDEN RING BAND!
  const tailSway = m.isAlert ? -1.8 : m.lagSin * 1.6;
  fillQuadBezierTube(
    grid,
    [gx - 8.0, gy - 11.5],
    [gx - 16.4 + tailSway * 0.4, gy - 17.5],
    [gx - 15.2 + tailSway, gy - 30.5],
    2.8,
    3.9,
    1.6,
    (x, y, nx, ny, d, u) => {
      if (u > 0.52 && u < 0.72) return ny < 0 ? ringHi : ringMid;
      return shade(nx, ny, 0.14);
    },
  );
  lights.push([gx - 15.2 + tailSway * 0.7, gy - 24.0, 3.8, pal.C, ringPulse ? 0.24 : 0.14]);

  // Far legs (graceful athletic feline angle!) grounded cleanly at y=43
  fillCapsule(grid, gx - 5.2, gy - 10.5, gx - 4.2, gy - 1.4, 2.0, 1.4, 'D');
  fillCapsule(grid, gx + 6.4, gy - 14.5, gx + 8.4, gy - 1.4, 1.9, 1.4, 'D');
  fillEllipse(grid, gx + 9.4, gy - 1.0, 2.2, 1.1, 'M');

  // LITHE SINUOUS ARCHED NOCTURNAL FOX BODY with cool indigo-slate top rim!
  fillQuadBezierTube(
    grid,
    [gx - 7.5, gy - 11.5],
    [gx - 0.5, gy - 15.2],
    [gx + 4.8, gy - 16.5],
    4.6,
    4.2,
    4.0,
    (x, y, nx, ny) => shade(nx, ny, 0.14),
  );
  // Proud slender fox neck rising gracefully to head
  fillCapsule(grid, gx + 4.2, gy - 16.2, gx + 5.2, gy - 23.0, 3.5, 3.1, (x, y, nx, ny) => shade(nx, ny, 0.16));

  // Athletic near hind haunch (curved feline thigh -> slender ankle -> dainty paw at y=43)
  fillEllipse(grid, gx - 7.4, gy - 9.2, 3.8, 4.6, (x, y, nx, ny) => shade(nx, ny, 0.18));
  fillCapsule(grid, gx - 9.2, gy - 6.0, gx - 7.4, gy - 1.4, 1.8, 1.3, 'M');
  fillEllipse(grid, gx - 6.4, gy - 1.0, 2.3, 1.1, 'L');

  // Slender poised near front leg angled gracefully forward-down to y=43!
  fillCapsule(grid, gx + 2.6, gy - 15.2, gx + 3.6, gy - 1.4, 2.1, 1.5, (x, y, nx, ny) => shade(nx, ny, 0.18));
  fillEllipse(grid, gx + 4.8, gy - 1.0, 2.3, 1.1, 'L');

  // UNMISTAKABLE ORGANIC ROUNDED GOLDEN RINGS ON HAUNCH & UPPER FRONT LEG!
  drawOvalRing(grid, gx - 8.0, gy - 9.8, ringHi, ringMid, 'D');
  drawDiamondRing(grid, gx + 3.2, gy - 9.8, ringHi, ringMid, 'D');
  lights.push([gx - 8.0, gy - 9.8, 3.2, pal.C, ringPulse ? 0.22 : 0.12]);
  lights.push([gx + 3.2, gy - 9.8, 2.8, pal.C, ringPulse ? 0.18 : 0.10]);

  // SLEEK EXPRESSIVE FOX HEAD (slightly larger for crisp silhouette!) + LONG UPRIGHT SWEPT EARS
  const hx = gx + 5.6;
  const hy = gy - 25.4 + m.headDrop * 0.7;
  const earTwitch = m.isIssue ? 3.5 : m.isAlert ? -1.4 : m.sin * 0.9;

  // Far tall swept fox ear (with glowing golden ring band!)
  fillQuadBezierTube(
    grid,
    [hx + 2.2, hy - 4.4],
    [hx + 6.8, hy - 11.8 + earTwitch * 0.5],
    [hx + 11.0, hy - 17.6 + earTwitch],
    2.3,
    2.1,
    1.0,
    (x, y, nx, ny, d, u) => {
      if (u > 0.46 && u < 0.68) return ringMid;
      return shade(nx, ny, 0.10);
    },
  );

  // Near tall swept fox ear (with glowing golden ring band!)
  fillQuadBezierTube(
    grid,
    [hx - 2.8, hy - 4.2],
    [hx - 8.4, hy - 11.6 - earTwitch * 0.4],
    [hx - 13.0, hy - 17.8 - earTwitch * 0.6],
    2.6,
    2.4,
    1.1,
    (x, y, nx, ny, d, u) => {
      if (u > 0.46 && u < 0.68) return ny < 0 ? ringHi : ringMid;
      return shade(nx, ny, 0.22);
    },
  );

  // Larger expressive feline/fox skull + sleek pointed muzzle
  fillEllipse(grid, hx, hy, 6.6, 5.8, (x, y, nx, ny) => shade(nx, ny, 0.18));
  fillEllipse(grid, hx + 6.0, hy + 1.2, 3.9, 2.2, (x, y, nx, ny) => shade(nx, ny, 0.14));
  px(grid, hx + 9.4, hy + 0.5, 'H'); // dainty nose tip highlight

  // UNMISTAKABLE LUMINOUS ROUNDED GOLDEN RING CENTERED ON FOREHEAD!
  drawDiamondRing(grid, hx + 1.0, hy - 3.0, ringHi, ringMid, 'M');
  px(grid, hx + 1.0, hy - 4.0, ringHi);
  lights.push([hx + 1.0, hy - 3.0, 4.2, pal.C, ringPulse ? 0.28 : 0.16]);

  // LARGER EXPRESSIVE GLOWING CRIMSON-RUBY ALMOND EYES!
  const lEx = Math.round(hx + 0.6);
  const rEx = Math.round(hx + 5.2);
  const ey = Math.round(hy + 0.3);
  if (m.isIssue) {
    drawKnockoutXEye(grid, lEx, ey, frameIdx);
    drawKnockoutXEye(grid, rEx, ey, frameIdx);
  } else if (m.isDone) {
    drawHappyArcEye(grid, lEx, ey);
    drawHappyArcEye(grid, rEx, ey);
  } else if (m.isBlink) {
    drawClosedEye(grid, lEx - 1, ey, 3);
    drawClosedEye(grid, rEx - 1, ey, 2);
  } else if (m.isWaiting) {
    px(grid, lEx - 1, ey, 'E');
    px(grid, lEx, ey, 'E');
    px(grid, lEx + 1, ey, 'e');
    px(grid, rEx, ey, 'E');
  } else {
    // Razor-sharp slanted glowing crimson-ruby almond eyes with crisp specular glint
    px(grid, lEx - 1, ey - 1, 'O');
    px(grid, lEx, ey - 1, 'W');
    px(grid, lEx + 1, ey - 1, 'E');
    px(grid, lEx - 1, ey, 'E');
    px(grid, lEx, ey, 'E');
    px(grid, lEx + 1, ey, 'e');
    px(grid, lEx, ey + 1, 'e');

    px(grid, rEx - 1, ey - 1, 'W');
    px(grid, rEx, ey - 1, 'E');
    px(grid, rEx - 1, ey, 'E');
    px(grid, rEx, ey, 'e');
    lights.push([lEx, ey, 3.2, pal.E, 0.24]);
  }

  applySelectiveOutline(grid);

  if (m.isDone) {
    drawDoneSparkle(grid, hx + 9, hy - 6, frameIdx, lights, pal);
  }
}

/* ============================================================================
   DISPATCH & PIXELFX COMPOSITING
   ============================================================================ */

const RENDERERS = {
  coordinator: renderPikachu,
  alpha: renderCharizard,
  tracker: renderSquirtle,
  hunter: renderGengar,
  sentinel: renderBulbasaur,
  arctic: renderMewtwo,
  watcher: renderUmbreon,
};

function renderMonsterFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  RENDERERS[arch](grid, state, frameIdx, lights, pal);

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
      p.glow(lx, ly, lr, lcol, Math.min(0.28, lk * (mod.glowK / 0.24)));
    }
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function getSpecialPoseShift(arch, f) {
  if (arch === 'coordinator') {
    if (f <= 2) return [0, 1];
    if (f <= 5) return [0, -3];
    if (f <= 8) return [0, -1];
    return [0, 0];
  }
  if (arch === 'alpha') {
    if (f <= 2) return [-1, 0];
    if (f <= 8) return [1, -1];
    return [0, 0];
  }
  if (arch === 'tracker') {
    if (f <= 2) return [-2, 0];
    if (f <= 8) return [1, 0];
    return [0, 0];
  }
  if (arch === 'hunter') {
    if (f <= 3) return [0, -1];
    if (f <= 7) return [1, -2];
    return [0, 0];
  }
  if (arch === 'sentinel') {
    if (f <= 2) return [0, 1];
    if (f <= 7) return [1, 0];
    return [0, 0];
  }
  if (arch === 'arctic') {
    if (f <= 2) return [0, -2];
    if (f <= 8) return [0, -3];
    return [0, -1];
  }
  // watcher (Umbreon)
  if (f <= 2) return [0, 1];
  if (f <= 7) return [0, -1];
  return [0, 0];
}

function drawLeafBlade(p, cx, cy, angle, colHi, colMid, colEdge, alpha = 1) {
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  for (let i = -2; i <= 2; i += 1) {
    const x = Math.round(cx + ca * i);
    const y = Math.round(cy + sa * i);
    p.dot(x, y, i === 2 ? colEdge : i >= 0 ? colHi : colMid, alpha);
    if (Math.abs(i) <= 1) {
      p.dot(Math.round(x - sa), Math.round(y + ca), colMid, alpha);
    }
  }
}

function drawRingArc(p, cx, cy, r, thickness, col, alpha = 1, glowCol = null, glowK = 0) {
  const r0 = Math.max(0.5, r - thickness * 0.5);
  const r1 = r + thickness * 0.5;
  const x0 = Math.max(0, Math.floor(cx - r1 - 1));
  const x1 = Math.min(W - 1, Math.ceil(cx + r1 + 1));
  const y0 = Math.max(0, Math.floor(cy - r1 - 1));
  const y1 = Math.min(H - 1, Math.ceil(cy + r1 + 1));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      if (d >= r0 && d <= r1) {
        p.dot(x, y, col, alpha);
        if (glowCol && glowK > 0) p.light(x, y, glowCol, glowK * alpha);
      }
    }
  }
}

function renderPowerVFX(arch, f, p, pal, sx, sy) {
  const WHT = hex('#ffffff');
  const fadeOut = f >= 8 ? Math.max(0, 1 - (f - 7) / 4.5) : 1;

  if (arch === 'coordinator') {
    // PIKACHU — THUNDERBOLT (#facc15)
    const cheekL = [20 + sx, 22 + sy];
    const cheekR = [31 + sx, 22 + sy];
    if (f <= 2) {
      const k = (f + 1) / 3;
      p.glow(cheekL[0], cheekL[1], 5 + k * 2, pal.T, 0.35 * k);
      p.glow(cheekR[0], cheekR[1], 5 + k * 2, pal.T, 0.35 * k);
      p.px(cheekL[0] - 2, cheekL[1] - f, pal.T);
      p.px(cheekR[0] + 2, cheekR[1] - f, WHT);
      if (f >= 1) {
        p.line(cheekR[0], cheekR[1], cheekR[0] + 4, cheekR[1] - 3, pal.T, 0.9);
        p.line(cheekL[0], cheekL[1], cheekL[0] - 4, cheekL[1] - 2, pal.H, 0.8);
      }
    } else if (f <= 7) {
      // Main thick jagged Thunderbolt striking down-right + horizontal fork!
      const j = (f % 2 === 0 ? 1 : -1) * 1.5;
      const pts = [
        [31 + sx, 20 + sy],
        [36, 14 + j],
        [33, 21],
        [41, 16 - j],
        [38, 25],
        [46, 22 + j],
      ];
      // Vertical sky-to-ground strike
      const skyPts = [
        [39 + (f % 2), 2],
        [36, 10],
        [41, 16],
        [37, 25],
        [42, 33],
        [39, 43],
      ];
      for (let i = 0; i < pts.length - 1; i += 1) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[i + 1];
        p.line(x0, y0 - 1, x1, y1 - 1, pal.M, 0.9);
        p.line(x0, y0 + 1, x1, y1 + 1, pal.H, 0.9);
        p.line(x0, y0, x1, y1, WHT, 1);
      }
      if (f >= 4) {
        for (let i = 0; i < skyPts.length - 1; i += 1) {
          const [x0, y0] = skyPts[i];
          const [x1, y1] = skyPts[i + 1];
          p.line(x0 - 1, y0, x1 - 1, y1, pal.M, 0.85);
          p.line(x0 + 1, y0, x1 + 1, y1, pal.H, 0.85);
          p.line(x0, y0, x1, y1, WHT, 1);
        }
        p.glow(39, 24, 11, pal.T, 0.42);
      }
      p.glow(cheekR[0] + 2, cheekR[1], 7, pal.T, 0.35);
      // Crackling electric sparks
      p.px(34 + (f % 3), 12, WHT);
      p.px(44, 13 + (f % 4), pal.T);
      p.px(43 - (f % 3), 31, pal.H);
      p.px(33, 35 - (f % 3), pal.T);
    } else {
      // Dissipating arcs & sparks
      p.glow(38, 22, 8 * fadeOut, pal.T, 0.28 * fadeOut);
      p.dot(35 + f, 15, WHT, fadeOut);
      p.dot(42, 18 + (f - 8), pal.T, fadeOut);
      p.dot(37, 29 + (f - 8), pal.H, fadeOut);
      p.dot(44, 25, pal.M, fadeOut);
    }
    return;
  }

  if (arch === 'alpha') {
    // CHARIZARD — FLAMETHROWER (#f97316)
    const mouth = [36 + sx, 13 + sy];
    if (f <= 2) {
      const k = (f + 1) / 3;
      p.disc(mouth[0] - 1, mouth[1], 2.2 + k, pal.F, 0.65 * k);
      p.glow(mouth[0] - 1, mouth[1], 5 + k * 2, pal.f, 0.35 * k);
      p.px(mouth[0], mouth[1], WHT);
    } else if (f <= 8) {
      const len = Math.min(1, (f - 2) / 3);
      const endX = Math.min(47, mouth[0] + Math.round(12 * len));
      const wave = Math.sin(f * 1.7) * 1.8;
      for (let i = 0; i <= 12; i += 1) {
        const u = i / 12;
        if (u > len) break;
        const fx = mouth[0] + u * 12;
        const fy = mouth[1] + u * 5 + Math.sin(u * 6 + f) * 1.6 + wave * u;
        const rad = 1.5 + u * 3.6;
        p.disc(fx, fy, rad, u < 0.35 ? pal.F : u < 0.72 ? pal.f : pal.C, 0.88);
        if (u < 0.55) p.dot(fx, fy, WHT, 0.92);
        if (i % 3 === 0) p.glow(fx, fy, rad + 3, pal.f, 0.25);
      }
      // Flying embers
      p.px(endX - 1, mouth[1] - 2 - (f % 3), pal.F);
      p.px(endX - 1, mouth[1] + 7 + (f % 2), pal.C);
      p.px(mouth[0] + 5, mouth[1] - 3, WHT);
    } else {
      // Rising embers & smoke wisps
      p.disc(41, 16 - (f - 8) * 1.5, 3.0, hex('#64748b'), 0.36 * fadeOut);
      p.disc(44, 19 - (f - 8) * 1.2, 2.4, pal.f, 0.45 * fadeOut);
      p.dot(39, 13 - (f - 8), pal.F, fadeOut);
      p.dot(44, 15 - (f - 8) * 2, pal.C, fadeOut);
      p.glow(42, 17, 6 * fadeOut, pal.f, 0.20 * fadeOut);
    }
    return;
  }

  if (arch === 'tracker') {
    // SQUIRTLE — HYDRO PUMP (#38bdf8)
    const mouth = [33 + sx, 18 + sy];
    if (f <= 2) {
      const k = (f + 1) / 3;
      p.disc(mouth[0], mouth[1], 2.2 + k * 0.8, pal.T, 0.75 * k);
      p.glow(mouth[0], mouth[1], 4.5, pal.t, 0.30 * k);
      p.px(mouth[0] + 1, mouth[1], WHT);
    } else if (f <= 8) {
      const len = Math.min(1, (f - 2) / 2.5);
      for (let i = 0; i <= 14; i += 1) {
        const u = i / 14;
        if (u > len) break;
        const wx = mouth[0] + u * 14;
        const wy = mouth[1] + Math.sin(u * 8 - f * 2) * 1.0;
        const rad = 1.9 + u * 2.3;
        p.disc(wx, wy, rad, u > 0.75 ? pal.T : pal.M, 0.85);
        p.line(wx - 1, wy, wx + 1, wy, u < 0.75 ? WHT : pal.T, 0.96);
        if (i % 4 === 0) p.glow(wx, wy, 5, pal.t, 0.24);
      }
      // Foam crown & splashing droplets
      const splashX = Math.min(46, mouth[0] + Math.round(13 * len));
      p.disc(splashX, mouth[1], 3.5, pal.T, 0.8);
      p.px(splashX - 2, mouth[1] - 4 - (f % 3), WHT);
      p.px(splashX - 1, mouth[1] + 4 + (f % 3), pal.H);
      p.px(mouth[0] + 5, mouth[1] - 3 - (f % 2), pal.T);
      p.px(mouth[0] + 8, mouth[1] + 4 + (f % 2), pal.L);
    } else {
      // Falling droplets
      const dy = (f - 8) * 2.2;
      p.dot(38, mouth[1] + dy, pal.T, fadeOut);
      p.dot(42, mouth[1] + 2 + dy, WHT, fadeOut);
      p.dot(45, mouth[1] - 1 + dy, pal.H, fadeOut);
      p.disc(43, mouth[1] + 1, 2.5, pal.T, 0.35 * fadeOut);
    }
    return;
  }

  if (arch === 'hunter') {
    // GENGAR — SHADOW BALL (#a855f7)
    if (f <= 3) {
      const k = (f + 1) / 4;
      const bx = 36 + sx;
      const by = 22 + sy;
      const r = 1.8 + k * 2.8;
      p.disc(bx, by, r + 1.4, pal.t, 0.5 * k);
      p.disc(bx, by, r, hex('#1a0836'), 0.95);
      drawRingArc(p, bx, by, r, 1.2, pal.C, 0.95, pal.G, 0.35);
      p.glow(bx, by, r + 4, pal.G, 0.35 * k);
    } else if (f <= 8) {
      const prog = (f - 4) / 4;
      const bx = 37 + prog * 6;
      const by = 21 - prog * 2;
      const r = f >= 6 ? 5.2 + (f - 6) * 1.3 : 4.6;
      const a = f >= 7 ? 0.82 : 1;
      p.disc(bx, by, r + 1.5, pal.t, 0.45 * a);
      p.disc(bx, by, r * 0.72, hex('#120526'), 0.95 * a);
      drawRingArc(p, bx, by, r * 0.85, 1.5, pal.C, a, pal.G, 0.38);
      if (f >= 6) {
        drawRingArc(p, bx, by, r + 2.2, 1.2, pal.T, 0.75 * a, pal.T, 0.25);
        p.px(bx - 5, by - 4, WHT);
        p.px(bx + 5, by + 4, pal.C);
      }
      p.glow(bx, by, r + 5, pal.G, 0.40 * a);
    } else {
      // Ghostly wisps fading out
      p.disc(42, 20 - (f - 8), 3.6, pal.t, 0.4 * fadeOut);
      p.dot(38, 16 - (f - 8), pal.T, fadeOut);
      p.dot(45, 23 + (f - 8), pal.C, fadeOut);
      p.glow(42, 20, 6 * fadeOut, pal.G, 0.22 * fadeOut);
    }
    return;
  }

  if (arch === 'sentinel') {
    // BULBASAUR — RAZOR LEAF (#22c55e)
    const bx = 17 + sx;
    const by = 18 + sy;
    if (f <= 2) {
      const k = (f + 1) / 3;
      p.glow(bx, by - 4, 6 + k * 2, pal.T, 0.38 * k);
      p.px(bx - 3, by - 9, WHT);
      p.px(bx + 2, by - 10, pal.T);
      p.px(bx, by - 11, pal.F);
    } else if (f <= 8) {
      const t = (f - 3) / 5;
      const leaves = [
        [25 + t * 19, 11 + Math.sin(t * 4) * 3, 0.2 + f * 0.6],
        [27 + t * 18, 18 - Math.cos(t * 5) * 2, -0.4 + f * 0.7],
        [24 + t * 20, 26 + Math.sin(t * 3 + 1) * 2, 0.5 + f * 0.5],
        [29 + t * 16, 14 + Math.cos(t * 4) * 3, -0.2 + f * 0.8],
        [26 + t * 18, 22 - Math.sin(t * 5) * 2, 0.3 + f * 0.6],
      ];
      for (const [lx, ly, ang] of leaves) {
        if (lx >= 46) continue;
        // Crisp wind-vine streak behind each leaf
        p.line(Math.max(20, lx - 6), ly, lx, ly, pal.T, 0.72);
        drawLeafBlade(p, lx, ly, ang, pal.F, pal.B, WHT, 1);
        drawLeafBlade(p, lx, ly + 1, ang, pal.B, pal.b, pal.F, 0.85);
        p.glow(lx, ly, 4.0, pal.t, 0.24);
      }
      p.glow(bx, by - 4, 5.5, pal.T, 0.24);
    } else {
      p.dot(41, 14, pal.F, fadeOut);
      p.dot(44, 21, pal.T, fadeOut);
      p.dot(39, 27, pal.B, fadeOut);
      p.glow(42, 20, 5 * fadeOut, pal.t, 0.16 * fadeOut);
    }
    return;
  }

  if (arch === 'arctic') {
    // MEWTWO — PSYSTRIKE (#c084fc)
    const handX = 37 + sx;
    const handY = 14 + sy;
    if (f <= 2) {
      const k = (f + 1) / 3;
      p.disc(handX, handY, 2.2 + k * 1.4, pal.C, 0.75 * k);
      p.px(handX, handY, WHT);
      p.glow(handX, handY, 6 + k * 2, pal.G, 0.42 * k);
      // Blazing eyes glow
      p.glow(29 + sx, 10 + sy, 4, pal.C, 0.32 * k);
    } else if (f <= 8) {
      const cx = 34;
      const cy = 20;
      const r1 = 3.5 + (f - 3) * 2.5;
      drawRingArc(p, cx, cy, r1, 1.6, pal.T, 0.95, pal.G, 0.38);
      if (f >= 5) {
        const r2 = 2.5 + (f - 5) * 2.3;
        drawRingArc(p, cx, cy, r2, 1.4, WHT, 0.9, pal.C, 0.35);
      }
      p.disc(cx, cy, 2.6, pal.C, 0.65);
      p.px(cx, cy, WHT);
      p.glow(cx, cy, Math.min(14, r1 + 4), pal.G, 0.36);
      // Telekinetic star sparks
      p.px(cx - 5, cy - 6 + (f % 3), WHT);
      p.px(cx + 6, cy + 5 - (f % 3), pal.t);
    } else {
      const r = 13 + (f - 8) * 1.8;
      drawRingArc(p, 34, 20, r, 1.2, pal.T, fadeOut * 0.8, pal.G, 0.25 * fadeOut);
      p.dot(31, 14, WHT, fadeOut);
      p.dot(39, 25, pal.t, fadeOut);
    }
    return;
  }

  // WATCHER — UMBREON: DARK PULSE (#f59e0b)
  const cx = 24 + sx;
  const cy = 24 + sy;
  if (f <= 2) {
    const k = (f + 1) / 3;
    p.glow(29 + sx, 15 + sy, 5.5, pal.C, 0.45 * k);
    p.glow(15 + sx, 33 + sy, 5.0, pal.C, 0.38 * k);
    p.glow(8 + sx, 19 + sy, 5.0, pal.C, 0.38 * k);
  } else if (f <= 8) {
    const r = 6.5 + (f - 3) * 2.8;
    // Expanding dark-indigo shadow pulse + luminous golden crescent arcs (broken/pulsing, not plain bullseye!)
    drawRingArc(p, cx, cy, r + 1.5, 2.2, hex('#1a163d'), 0.72);
    for (let deg = 0; deg < 360; deg += 4) {
      const rad = (deg * Math.PI) / 180;
      // Leave clean gaps for crescent shockwave feel
      if ((deg > 70 && deg < 110) || (deg > 250 && deg < 290)) continue;
      const px0 = cx + Math.cos(rad) * r;
      const py0 = cy + Math.sin(rad) * r;
      const isHighlight = deg < 55 || (deg > 180 && deg < 235);
      p.dot(px0, py0, isHighlight ? pal.T : pal.C, 0.92);
      p.light(px0, py0, pal.C, 0.30);
    }
    p.glow(cx, cy, Math.min(16, r + 3), pal.G, 0.24);
  } else {
    const r = 19 + (f - 8) * 1.4;
    drawRingArc(p, cx, cy, r, 1.2, pal.C, fadeOut * 0.7, pal.G, 0.20 * fadeOut);
    p.dot(11, 15, pal.T, fadeOut);
    p.dot(38, 30, pal.C, fadeOut);
  }
}

function renderMonsterSpecialFrame(arch, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, frameIdx >= 2 && frameIdx <= 7 ? 'needs_you' : 'working');
  const lights = [];

  RENDERERS[arch](grid, frameIdx >= 2 && frameIdx <= 7 ? 'needs_you' : 'working', frameIdx % FRAMES, lights, pal);

  const [sx, sy] = getSpecialPoseShift(arch, frameIdx);
  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const ch = grid[y][x];
      if (!ch) continue;
      const col = pal[ch];
      if (col !== undefined) p.px(x + sx, y + sy, col);
    }
  }

  for (const [lx, ly, lr, lcol, lk] of lights) {
    p.glow(lx + sx, ly + sy, lr, lcol, Math.min(0.28, lk));
  }

  renderPowerVFX(arch, frameIdx, p, pal, sx, sy);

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

/* ============================================================================
   MARKETPLACE 16:9 SHOWCASE BANNER (448 x 252, EXACT 2x INTEGER SCALE)
   ============================================================================ */

function buildMarketplaceBanner(renderedMap) {
  const BW = 448;
  const BH = 252;
  const out = new Uint8ClampedArray(BW * BH * 4);

  // Studio dark gradient backdrop (#0d1220 -> #151c2e) with subtle vignette
  for (let y = 0; y < BH; y += 1) {
    const t = y / (BH - 1);
    const baseR = 13 + (21 - 13) * t;
    const baseG = 18 + (28 - 18) * t;
    const baseB = 32 + (46 - 32) * t;
    for (let x = 0; x < BW; x += 1) {
      const nx = (x - BW * 0.5) / (BW * 0.5);
      const ny = (y - BH * 0.45) / (BH * 0.55);
      const rad = Math.min(1, Math.hypot(nx, ny));
      const lift = (1 - rad * rad) * 8;
      const o = (y * BW + x) * 4;
      out[o] = Math.min(255, Math.max(0, Math.round(baseR + lift * 0.7)));
      out[o + 1] = Math.min(255, Math.max(0, Math.round(baseG + lift * 0.85)));
      out[o + 2] = Math.min(255, Math.max(0, Math.round(baseB + lift * 1.2)));
      out[o + 3] = 255;
    }
  }

  const drawFloorShadow = (cx, cy, rx, ry) => {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y += 1) {
      if (y < 0 || y >= BH) continue;
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x += 1) {
        if (x < 0 || x >= BW) continue;
        const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (d >= 1) continue;
        const a = (1 - d * d) * 0.42;
        const o = (y * BW + x) * 4;
        out[o] = Math.round(out[o] * (1 - a) + 4 * a);
        out[o + 1] = Math.round(out[o + 1] * (1 - a) + 6 * a);
        out[o + 2] = Math.round(out[o + 2] * (1 - a) + 12 * a);
      }
    }
  };

  const blit2x = (src, dstX, dstY) => {
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const si = (y * W + x) * 4;
        const a = src[si + 3] / 255;
        if (a <= 0) continue;
        for (let zy = 0; zy < 2; zy += 1) {
          for (let zx = 0; zx < 2; zx += 1) {
            const tx = dstX + x * 2 + zx;
            const ty = dstY + y * 2 + zy;
            if (tx < 0 || tx >= BW || ty < 0 || ty >= BH) continue;
            const di = (ty * BW + tx) * 4;
            out[di] = Math.round(src[si] * a + out[di] * (1 - a));
            out[di + 1] = Math.round(src[si + 1] * a + out[di + 1] * (1 - a));
            out[di + 2] = Math.round(src[si + 2] * a + out[di + 2] * (1 - a));
            out[di + 3] = 255;
          }
        }
      }
    }
  };

  // Top row (4): coordinator, alpha, tracker, hunter -> 96x96 each (2x exact!)
  const topRow = ['coordinator', 'alpha', 'tracker', 'hunter'];
  topRow.forEach((arch, idx) => {
    const bx = 14 + idx * 108;
    const by = 18;
    drawFloorShadow(bx + 48, by + 88, 30, 7);
    blit2x(renderedMap[`${arch}:working`][0], bx, by);
  });

  // Bottom row (3 centered): sentinel, arctic, watcher -> 96x96 each (2x exact!)
  const botRow = ['sentinel', 'arctic', 'watcher'];
  botRow.forEach((arch, idx) => {
    const bx = 56 + idx * 120;
    const by = 136;
    drawFloorShadow(bx + 48, by + 88, 30, 7);
    blit2x(renderedMap[`${arch}:working`][0], bx, by);
  });

  return encodePNG(BW, BH, out);
}

/* ============================================================================
   SCRATCH INSPECTION SHEETS (DARK / LIGHT / SIZES)
   ============================================================================ */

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

function buildPowersSheet(specialMap) {
  const cols = SPECIAL_FRAMES;
  const rows = ARCHETYPES.length;
  const zoom = 2;
  const pad = 4;
  const cellW = W * zoom + pad * 2;
  const cellH = H * zoom + pad * 2;
  const sheetW = cols * cellW;
  const sheetH = rows * cellH;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  const bg = [11, 15, 24];

  for (let i = 0; i < sheetW * sheetH; i += 1) {
    const o = i * 4;
    out[o] = bg[0];
    out[o + 1] = bg[1];
    out[o + 2] = bg[2];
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
    const frames = specialMap[arch];
    for (let cIdx = 0; cIdx < SPECIAL_FRAMES; cIdx += 1) {
      blit(frames[cIdx], cIdx, rIdx);
    }
  });

  return encodePNG(sheetW, sheetH, out);
}

/* ============================================================================
   BAKE ALL 42 BASE STRIPS + 7 SPECIAL STRIPS + CHARACTER-PACK.JSON + PREVIEW
   ============================================================================ */

fs.mkdirSync(SPRITES_DIR, { recursive: true });
fs.mkdirSync(path.dirname(PREVIEW_DARK), { recursive: true });

const spritesManifest = {};
const renderedMap = {};
const specialMap = {};
let totalBytes = 0;

for (const arch of ARCHETYPES) {
  spritesManifest[arch] = {};
  for (const state of STATES) {
    const frames = [];
    for (let f = 0; f < FRAMES; f += 1) {
      frames.push(renderMonsterFrame(arch, state, f));
    }
    renderedMap[`${arch}:${state}`] = frames;
    const png = packHorizontalStrip(frames, W, H);
    const filename = `${arch}-${state}.png`;
    fs.writeFileSync(path.join(SPRITES_DIR, filename), png);
    totalBytes += png.length;
    spritesManifest[arch][state] = `sprites/${filename}`;
  }

  const specialFrames = [];
  for (let f = 0; f < SPECIAL_FRAMES; f += 1) {
    specialFrames.push(renderMonsterSpecialFrame(arch, f));
  }
  specialMap[arch] = specialFrames;
  const specialPng = packHorizontalStrip(specialFrames, W, H);
  const specialFilename = `${arch}-special.png`;
  fs.writeFileSync(path.join(SPRITES_DIR, specialFilename), specialPng);
  totalBytes += specialPng.length;
  spritesManifest[arch].special = `sprites/${specialFilename}`;
}

const bannerPng = buildMarketplaceBanner(renderedMap);
fs.writeFileSync(PREVIEW_BANNER_OUT, bannerPng);

fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [11, 15, 24]));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247]));
fs.writeFileSync(PREVIEW_POWERS, buildPowersSheet(specialMap));

const auraResult = bakePackAuras('pocket-monsters', PACK_DIR);

const characterPackManifest = {
  schemaVersion: 1,
  id: 'pocket-monsters',
  name: 'Pocket Monsters',
  version: '1.2.0',
  description: '7 iconic elemental pocket monsters sculpted in 48x48 animated PixelFX.',
  author: 'Kite Studio',
  minKiteVersion: '0.1.128',
  category: 'monsters',
  tags: ['pokemon', 'monsters', 'retro', '48px'],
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
    swatches: ['#facc15', '#f97316', '#38bdf8', '#a855f7'],
  },
};

fs.writeFileSync(MANIFEST_JSON_OUT, `${JSON.stringify(characterPackManifest, null, 2)}\n`, 'utf-8');

console.log(
  `Baked ${ARCHETYPES.length * (STATES.length + 1)} Pocket Monsters strips + ${auraResult.fileCount} aura strips: ${(totalBytes / 1024).toFixed(1)} KB sprites + ${(auraResult.totalBytes / 1024).toFixed(1)} KB auras.`,
);
console.log(`Banner -> ${PREVIEW_BANNER_OUT} (${(bannerPng.length / 1024).toFixed(1)} KB, 448x252)`);
console.log(`Manifest -> ${MANIFEST_JSON_OUT}`);
console.log(`Inspection sheets -> ${PREVIEW_DARK}, ${PREVIEW_LIGHT}, ${PREVIEW_POWERS}`);
