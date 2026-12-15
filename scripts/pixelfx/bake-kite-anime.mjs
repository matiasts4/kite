#!/usr/bin/env node
/**
 * Kite "Anime Legends" (anime-legends) — Flagship Downloadable Marketplace Character Pack
 * Studio-grade 48x48 x 8f @ 8fps sculpted with pixelfx.
 *
 * 7 unmistakable shonen anime heroes:
 * - coordinator : Goku   (Super Saiyan · Ki Aura)
 * - alpha       : Naruto (Hidden Leaf · Rasengan)
 * - tracker     : Luffy  (Straw Hat · Captain)
 * - hunter      : Ichigo (Soul Reaper · Zangetsu)
 * - sentinel    : Zoro   (Three-Sword · Santoryu)
 * - arctic      : Gojo   (Infinity · Six Eyes)
 * - watcher     : Levi   (Scout Corps · Captain)
 *
 * Usage: node scripts/pixelfx/bake-kite-anime.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bakePackAuras } from './lib/character-auras.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');
const PACK_DIR = path.join(REPO_ROOT, 'template-packs/characters/anime-legends');
const SPRITES_DIR = path.join(PACK_DIR, 'sprites');
const MANIFEST_JSON = path.join(PACK_DIR, 'character-pack.json');
const BANNER_PREVIEW = path.join(PACK_DIR, 'preview.png');
const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/anime-v5-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/anime-v5-light.png');
const PREVIEW_POWERS = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/anime-v5-powers.png');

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
    label: 'Goku',
    subtitle: 'Super Saiyan · Ki Aura',
    power: { name: 'Kamehameha', accent: '#38bdf8' },
  },
  alpha: {
    label: 'Naruto',
    subtitle: 'Hidden Leaf · Rasengan',
    power: { name: 'Rasengan', accent: '#38bdf8' },
  },
  tracker: {
    label: 'Luffy',
    subtitle: 'Straw Hat · Captain',
    power: { name: 'Gear 2 Red Hawk', accent: '#ef4444' },
  },
  hunter: {
    label: 'Ichigo',
    subtitle: 'Soul Reaper · Zangetsu',
    power: { name: 'Getsuga Tenshou', accent: '#38bdf8' },
  },
  sentinel: {
    label: 'Zoro',
    subtitle: 'Three-Sword · Santoryu',
    power: { name: 'Santoryu Tatsumaki', accent: '#10b981' },
  },
  arctic: {
    label: 'Gojo',
    subtitle: 'Infinity · Six Eyes',
    power: { name: 'Hollow Purple', accent: '#a855f7' },
  },
  watcher: {
    label: 'Levi',
    subtitle: 'Scout Corps · Captain',
    power: { name: 'ODM Spin Slash', accent: '#22c55e' },
  },
};

const HERO_PALETTES = {
  coordinator: {
    // Goku: Super Saiyan golden-blonde spiky hair, orange gi, royal-blue undershirt/sash/boots, yellow laces, emerald SSJ eyes
    O: '#140c08',
    o: '#4a3114',
    H: '#fffac2',
    L: '#ffe247',
    M: '#f5b200',
    D: '#c47400',
    X: '#7a4200',
    S: '#ffe0c4',
    s: '#f2ba94',
    d: '#c47e5c',
    B: '#f27c85',
    U: '#ff962e',
    u: '#ed5c0c',
    V: '#b33404',
    P: '#ff8a24',
    p: '#d94d08',
    q: '#962b04',
    C: '#3b82f6',
    c: '#1d4ed8',
    T: '#2563eb',
    t: '#132d7a',
    E: '#14f0be',
    e: '#046c5c',
    K: '#fef08a',
    k: '#ca8a04',
    A: '#fff394',
    a: '#f59e0b',
    Y: '#fde047',
    y: '#dc2626',
    Z: '#10141f',
  },
  coordinator_base: {
    // Calm base Goku (waiting / retired) with classic jet-black wild Goku hair & dark eyes
    O: '#100c0a',
    o: '#33292a',
    H: '#5b6885',
    L: '#363f54',
    M: '#1f2433',
    D: '#121622',
    X: '#090b12',
    S: '#ffe0c4',
    s: '#f2ba94',
    d: '#c47e5c',
    B: '#f27c85',
    U: '#ff962e',
    u: '#ed5c0c',
    V: '#b33404',
    P: '#ff8a24',
    p: '#d94d08',
    q: '#962b04',
    C: '#3b82f6',
    c: '#1d4ed8',
    T: '#2563eb',
    t: '#132d7a',
    E: '#283145',
    e: '#0d111a',
    K: '#fef08a',
    k: '#ca8a04',
    A: '#fde047',
    a: '#f59e0b',
    Y: '#fde047',
    y: '#dc2626',
    Z: '#0f121c',
  },
  alpha: {
    // Naruto: bright yellow spiky hair, blue forehead protector + gleaming silver plate, 3 whiskers, orange & jet-black zip jacket, cyan Rasengan
    O: '#120b09',
    o: '#473018',
    H: '#fff7ad',
    L: '#ffdf38',
    M: '#eba910',
    D: '#b57106',
    X: '#754104',
    S: '#ffe2c9',
    s: '#f0be99',
    d: '#b36f4d',
    B: '#f07c86',
    U: '#ff8b24',
    u: '#ed5a0a',
    V: '#b03404',
    P: '#353b4d',
    p: '#1d212e',
    q: '#0f121a',
    C: '#2d57a8',
    c: '#183169',
    T: '#273047',
    t: '#121724',
    E: '#38bdf8',
    e: '#0369a1',
    K: '#eef6ff',
    k: '#8fa6bf',
    A: '#e0f7ff',
    a: '#0ea5e9',
    Y: '#f8fafc',
    y: '#dc2626',
    Z: '#131621',
  },
  tracker: {
    // Luffy: golden-yellow Straw Hat + vivid crimson ribbon, shaggy black hair, bright red open vest, yellow waist sash, royal blue cuffed shorts
    O: '#140b09',
    o: '#4a2e1a',
    H: '#4e5870',
    L: '#2e3445',
    M: '#1a1e29',
    D: '#10131c',
    X: '#080a0f',
    S: '#ffdfbf',
    s: '#efb78d',
    d: '#b56e4c',
    B: '#f27983',
    U: '#ff3b3b',
    u: '#dc1e26',
    V: '#991119',
    P: '#3b82f6',
    p: '#1d4ed8',
    q: '#14338f',
    C: '#fde047',
    c: '#ca8a04',
    T: '#c98849',
    t: '#7c4a1d',
    E: '#252936',
    e: '#0c0e14',
    K: '#fff4a8',
    k: '#d99a1e',
    A: '#ffe566',
    a: '#a6680a',
    Y: '#ef232a',
    y: '#9c1018',
    Z: '#10131c',
  },
  hunter: {
    // Ichigo: bright tangerine-orange spiky hair, jet-black Shinigami robes, crisp white inner collar & diagonal sash, giant silver-edged Zangetsu cleaver
    O: '#0b0c12',
    o: '#3c2a24',
    H: '#ffd080',
    L: '#ff9633',
    M: '#eb5e12',
    D: '#b03707',
    X: '#6b1d05',
    S: '#ffe5d1',
    s: '#f0c4a8',
    d: '#b57c62',
    B: '#ed7d88',
    U: '#3a4157',
    u: '#212636',
    V: '#121520',
    P: '#30364a',
    p: '#1b1f2b',
    q: '#0e1019',
    C: '#f8fafc',
    c: '#cbd5e1',
    T: '#f1f5f9',
    t: '#64748b',
    E: '#f59e0b',
    e: '#78350f',
    K: '#f8fafc',
    k: '#94a3b8',
    A: '#38bdf8',
    a: '#1d4ed8',
    Y: '#ef4444',
    y: '#991b1b',
    Z: '#0c0e14',
  },
  sentinel: {
    // Zoro: sharp spiky moss-green hair, crisp white open martial tunic + dark-green collar trim, unmistakable olive-green haramaki waist band, 3 katana hilts
    O: '#0a120d',
    o: '#244530',
    H: '#8ef09c',
    L: '#47c964',
    M: '#209441',
    D: '#12632c',
    X: '#093819',
    S: '#ffe0c4',
    s: '#ebb994',
    d: '#b3714f',
    B: '#eb7d85',
    U: '#f8fafc',
    u: '#d8e0e8',
    V: '#98a6b5',
    P: '#303b45',
    p: '#1d252e',
    q: '#10151c',
    C: '#84b84b',
    c: '#517d24',
    T: '#2e3640',
    t: '#14181f',
    E: '#334155',
    e: '#0f172a',
    K: '#f8fafc',
    k: '#94a3b8',
    A: '#4ade80',
    a: '#15803d',
    Y: '#facc15',
    y: '#dc2626',
    N: '#a855f7',
    n: '#6b21a8',
    Z: '#0d1410',
  },
  arctic: {
    // Gojo: tall fluffy spiky snow-white hair (crisp dark-slate outline for Light theme!), jet-black blindfold, glowing sky-blue Six Eyes, midnight-navy high-collar uniform
    O: '#0b1024',
    o: '#2f3d66',
    H: '#ffffff',
    L: '#edf4fc',
    M: '#cfe0f5',
    D: '#9ab4d6',
    X: '#6681a8',
    S: '#ffebe0',
    s: '#f2ccbd',
    d: '#bd8879',
    B: '#f294a2',
    U: '#344470',
    u: '#202b4d',
    V: '#121933',
    P: '#2c3a61',
    p: '#1b2542',
    q: '#0e1429',
    C: '#242b40',
    c: '#0e1221',
    T: '#2b344d',
    t: '#111626',
    E: '#38e8ff',
    e: '#0284c7',
    K: '#e0f7ff',
    k: '#38bdf8',
    A: '#c084fc',
    a: '#38bdf8',
    Y: '#fbbf24',
    y: '#92400e',
    Z: '#090c16',
  },
  watcher: {
    // Levi: sleek jet-black undercut hair, stoic half-lidded steel-grey eyes, forest-emerald Survey Corps hooded cloak, crisp white cravat, tan jacket, white pants, brown harness & tall boots, twin silver ODM blades
    O: '#09100e',
    o: '#223b32',
    H: '#616d85',
    L: '#363f52',
    M: '#1e2430',
    D: '#12161f',
    X: '#090b10',
    S: '#ffe6d6',
    s: '#efc4b0',
    d: '#b88470',
    B: '#e8828e',
    U: '#d9a877',
    u: '#ab7a4c',
    V: '#734e2c',
    P: '#f1f5f9',
    p: '#cbd5e1',
    q: '#8e9eb0',
    C: '#228b54',
    c: '#125e37',
    T: '#7d4b29',
    t: '#4a2a15',
    E: '#94a3b8',
    e: '#334155',
    K: '#f8fafc',
    k: '#94a3b8',
    A: '#34d399',
    a: '#0f766e',
    Y: '#ffffff',
    y: '#0b3d24',
    Z: '#0d1017',
  },
};

const STATE_MODIFIERS = {
  working: { dim: 1.0, glowK: 0.25 },
  waiting: { dim: 0.96, glowK: 0.04 },
  needs_you: { dim: 1.0, glowK: 0.27 },
  done: { dim: 1.0, glowK: 0.22 },
  issue: { dim: 0.96, glowK: 0.24 },
  retired: { dim: 0.82, glowK: 0.0 },
};

function adjustColor(hexStr, dimFactor, isRetired) {
  if (dimFactor >= 0.99 && !isRetired) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (isRetired) {
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.62 + l * 0.38) * dimFactor);
    g = Math.round((g * 0.62 + l * 0.38) * dimFactor);
    b = Math.round((b * 0.68 + l * 0.32) * Math.min(1, dimFactor + 0.06));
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
  const isBaseGoku = arch === 'coordinator' && (state === 'waiting' || state === 'retired');
  const raw = isBaseGoku ? HERO_PALETTES.coordinator_base : HERO_PALETTES[arch];
  const mod = STATE_MODIFIERS[state];
  const isRetired = state === 'retired';
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = adjustColor(v, mod.dim, isRetired);
  }
  out.W = isRetired ? adjustColor('#cbd5e1', 0.82, true) : hex('#ffffff');
  out.R = adjustColor('#ff4d6d', mod.dim, isRetired);
  out.Q = adjustColor('#38bdf8', mod.dim, isRetired); // crisp sweat-drop cyan
  out.G = adjustColor(raw.A, isRetired ? 0.3 : 0.9, isRetired);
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
  if (rx >= 1 && rx < W - 1 && ry >= 1 && ry < H - 1) grid[ry][rx] = ch;
}

function pxRaw(grid, x, y, ch) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (rx >= 0 && rx < W && ry >= 0 && ry < H) grid[ry][rx] = ch;
}

function fillRect(grid, x0, y0, x1, y1, fn) {
  const rx0 = Math.max(1, Math.round(Math.min(x0, x1)));
  const rx1 = Math.min(W - 2, Math.round(Math.max(x0, x1)));
  const ry0 = Math.max(1, Math.round(Math.min(y0, y1)));
  const ry1 = Math.min(H - 2, Math.round(Math.max(y0, y1)));
  for (let y = ry0; y <= ry1; y += 1) {
    for (let x = rx0; x <= rx1; x += 1) {
      const ch = typeof fn === 'function' ? fn(x, y) : fn;
      if (ch !== null && ch !== undefined) grid[y][x] = ch;
    }
  }
}

function fillEllipse(grid, cx, cy, rx, ry, fn) {
  const x0 = Math.max(1, Math.floor(cx - rx - 0.5));
  const x1 = Math.min(W - 2, Math.ceil(cx + rx + 0.5));
  const y0 = Math.max(1, Math.floor(cy - ry - 0.5));
  const y1 = Math.min(H - 2, Math.ceil(cy + ry + 0.5));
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
  const steps = 32;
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
  const minX = Math.max(1, Math.floor(Math.min(ax, bx, cx)));
  const maxX = Math.min(W - 2, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(1, Math.floor(Math.min(ay, by, cy)));
  const maxY = Math.min(H - 2, Math.ceil(Math.max(ay, by, cy)));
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

function drawLine(grid, x0, y0, x1, y1, ch) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    px(grid, x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, typeof ch === 'function' ? ch(u) : ch);
  }
}

function applySelectiveOutline(grid, forceFullDark = false) {
  const snap = grid.map((r) => r.slice());
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (snap[y][x] !== null) continue;
      const up = y > 0 ? snap[y - 1][x] : null;
      const dn = y < H - 1 ? snap[y + 1][x] : null;
      const lf = x > 0 ? snap[y][x - 1] : null;
      const rt = x < W - 1 ? snap[y][x + 1] : null;
      if (!up && !dn && !lf && !rt) continue;

      if (forceFullDark) {
        grid[y][x] = 'O';
        continue;
      }
      const isTopLit =
        !up &&
        !lf &&
        (dn === 'H' || rt === 'H' || dn === 'L' || rt === 'L' || dn === 'S' || rt === 'S' || dn === 'K' || rt === 'K');
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function hairShade(nx, ny, bias = 0) {
  const v = -nx * 0.45 - ny * 0.8 + bias;
  if (v > 0.52) return 'H';
  if (v > 0.12) return 'L';
  if (v > -0.28) return 'M';
  if (v > -0.68) return 'D';
  return 'X';
}

/* ============================================================================
   BACK PROPS (Drawn behind body & head)
   ============================================================================ */

function drawBackProps(grid, arch, state, frameIdx, cx, bodyY, hx, hy, gy, waveSin, lagSin, lights, pal) {
  const isRetired = state === 'retired';
  const isWorking = state === 'working';

  if (arch === 'hunter') {
    // ICHIGO: Harmoniously proportioned Shikai Zangetsu cleaver (~19px) angled behind left shoulder -> neat cloth-wrapped hilt!
    if (isRetired) {
      fillTriangle(grid, cx - 12, gy - 8, cx - 8, gy - 12, cx + 5, gy - 3, 'U');
      fillTriangle(grid, cx - 12, gy - 8, cx + 5, gy - 3, cx + 3, gy - 1, 'V');
      drawLine(grid, cx - 12, gy - 8, cx + 4, gy - 1, 'K');
      fillCapsule(grid, cx + 5, gy - 2, cx + 8.5, gy - 3, 1.2, 1.0, (x, y) => ((x + y) % 2 === 0 ? 'C' : 'c'));
    } else {
      const tipJitter = isWorking ? lagSin * 0.4 : 0;
      const tx = cx - 15;
      const ty = Math.max(5, hy - 4 + tipJitter);
      const bx = cx + 4;
      const by = bodyY + 1;
      // Clean, recognizable oversized cleaver-shaped dark-iron blade with pointed cleaver tip
      fillTriangle(grid, tx, ty + 2, tx + 4.5, ty - 1, bx + 1.5, by - 3, 'U');
      fillTriangle(grid, tx, ty + 2, bx + 1.5, by - 3, bx - 2.5, by + 2, 'u');
      fillTriangle(grid, tx, ty + 2, tx + 1.5, ty + 6.5, bx - 2.5, by + 2, 'V');
      // Gleaming silver beveled cutting edge
      drawLine(grid, tx, ty + 2, tx + 1.5, ty + 6.5, 'K');
      drawLine(grid, tx + 1, ty + 6, bx - 2.5, by + 2, 'K');
      drawLine(grid, tx + 1.5, ty + 5, bx - 2, by + 1, 'k');
      // Crisp white cloth wrap neatly bound around the hilt (no floppy tail!)
      fillCapsule(grid, bx, by, bx + 4.5, by + 2, 1.3, 1.1, (x, y) => ((x + y) % 2 === 0 ? 'C' : 'c'));
      px(grid, bx + 5, by + 2.5, 'c');
      if (isWorking) {
        const glIdx = frameIdx % 4;
        const gx = tx + 2.5 + glIdx * 2.5;
        const gyPos = ty + 4.5 + glIdx * 1.4;
        px(grid, gx, gyPos, 'A');
        px(grid, gx + 1, gyPos - 1, 'W');
        lights.push([gx, gyPos, 3.4, pal.A, 0.22]);
      }
    }
  } else if (arch === 'sentinel') {
    // ZORO: THREE CLEANLY SEPARATED KATANA SCABBARDS behind left hip (Wado white, Kitetsu crimson, Enma purple)
    const sway = isWorking ? lagSin * 0.3 : 0;
    const sy = isRetired ? gy - 4 : bodyY + 3.5;
    // Top: White Wado Ichimonji scabbard
    drawLine(grid, cx - 5, sy - 4.5, cx - 15, sy - 8.5 + sway, 'K');
    drawLine(grid, cx - 5, sy - 3.5, cx - 15, sy - 7.5 + sway, 'k');
    // Mid: Crimson Sandai Kitetsu scabbard
    drawLine(grid, cx - 5, sy - 0.5, cx - 16, sy - 3.5 + sway, 'y');
    drawLine(grid, cx - 5, sy + 0.5, cx - 16, sy - 2.5 + sway, 'Z');
    // Bottom: Purple Enma scabbard with gold ring
    drawLine(grid, cx - 5, sy + 3.5, cx - 15, sy + 1.5 + sway, 'N');
    drawLine(grid, cx - 5, sy + 4.5, cx - 15, sy + 2.5 + sway, 'n');
    px(grid, cx - 11, sy + 2 + sway, 'Y');
  } else if (arch === 'watcher') {
    // LEVI: ICONIC FOREST-EMERALD SURVEY CORPS HOODED CLOAK billowing cleanly behind him!
    const cloakSway = isRetired ? 0 : state === 'waiting' ? waveSin * 0.6 : lagSin * 1.8;
    const cloakTopY = isRetired ? bodyY - 4 : bodyY - 5;
    const cloakBotY = isRetired ? gy - 1 : gy - 5;
    // Broad billowing emerald cloak back-left
    fillQuadBezierTube(
      grid,
      [cx - 3, cloakTopY],
      [cx - 9 + cloakSway * 0.5, (cloakTopY + cloakBotY) * 0.5],
      [cx - 13 + cloakSway, cloakBotY],
      4.2,
      5.0,
      4.0,
      (x, y, nx, ny) => {
        if (ny > 0.45) return 'y';
        if (nx < -0.15) return 'C';
        return 'c';
      },
    );
    // Right cloak wing
    fillCapsule(grid, cx + 4.5, cloakTopY, cx + 8 - cloakSway * 0.3, cloakBotY - 3, 2.2, 1.9, (x, y, nx) =>
      nx > 0 ? 'c' : 'C',
    );
    // Folded emerald hood collar behind neck
    fillEllipse(grid, cx - 5.5, cloakTopY - 0.5, 3.5, 2.0, (x, y, nx, ny) => (ny < 0 ? 'C' : 'c'));
    // Subtle Wings of Freedom crest pixels on billowing cloak
    if (!isRetired) {
      px(grid, cx - 10 + cloakSway * 0.6, cloakTopY + 6, 'Y');
      px(grid, cx - 9 + cloakSway * 0.6, cloakTopY + 7, 'Y');
      px(grid, cx - 10 + cloakSway * 0.6, cloakTopY + 8, 'k');
      // Subtle metallic ODM hip sheath peek
      fillRect(grid, cx - 7, bodyY + 4, cx - 5, bodyY + 6, 'k');
      fillRect(grid, cx + 5, bodyY + 4, cx + 7, bodyY + 6, 'k');
    }
  } else if (arch === 'alpha') {
    // NARUTO: Trailing deep-blue Hidden Leaf headband ribbons fluttering behind head!
    const rSway = isRetired ? 0 : lagSin * 1.5;
    fillQuadBezierTube(
      grid,
      [hx - 6, hy - 4],
      [hx - 11, hy - 3 + waveSin * 1.0],
      [hx - 15, hy + 1 + rSway],
      1.2,
      1.1,
      0.8,
      (x, y, nx, ny) => (ny < 0 ? 'C' : 'c'),
    );
    fillQuadBezierTube(
      grid,
      [hx - 6, hy - 3],
      [hx - 10, hy + 1 + waveSin * 0.8],
      [hx - 13, hy + 4 + rSway * 1.1],
      1.0,
      0.9,
      0.7,
      'c',
    );
  }
}

/* ============================================================================
   CUSTOM HERO BODIES, OUTFITS, LEGS, BOOTS & ARMS (y = 22..44)
   ============================================================================ */

function drawHeroBodyAndLimbs(grid, arch, state, frameIdx, cx, bodyY, gy, waveSin, lagSin, lights, pal) {
  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';
  const isWorking = state === 'working';

  const footY = isAlert && (frameIdx === 1 || frameIdx === 2) ? gy - 2 : gy;
  const legSpread = isWorking ? 4.2 : isDone ? 3.8 : 3.3;

  // --- 1. LEGS & BOOTS (y = 34..44, grounded firmly at y = 44) ---
  if (arch === 'coordinator') {
    // GOKU: Baggy orange gi pants + deep royal-blue martial arts boots with yellow laces!
    fillCapsule(grid, cx - 2.6, bodyY + 6, cx - legSpread, footY - 4, 2.8, 2.5, (x, y, nx) =>
      nx < -0.1 ? 'P' : nx > 0.35 ? 'q' : 'p',
    );
    fillCapsule(grid, cx + 2.6, bodyY + 6, cx + legSpread, footY - 4, 2.7, 2.4, (x, y, nx) =>
      nx < 0 ? 'p' : 'q',
    );
    fillRect(grid, cx - legSpread - 2, footY - 4, cx - legSpread + 2, footY, (x, y) =>
      y === footY ? 't' : x <= cx - legSpread ? 'T' : 't',
    );
    fillRect(grid, cx + legSpread - 2, footY - 4, cx + legSpread + 2.5, footY, (x, y) =>
      y === footY ? 't' : x <= cx + legSpread ? 'T' : 't',
    );
    // Yellow boot laces & red top edge trim
    px(grid, cx - legSpread, footY - 3, 'Y');
    px(grid, cx - legSpread, footY - 1, 'Y');
    px(grid, cx + legSpread, footY - 3, 'Y');
    px(grid, cx + legSpread, footY - 1, 'Y');
    px(grid, cx - legSpread - 1, footY - 4, 'y');
    px(grid, cx + legSpread + 1, footY - 4, 'y');
  } else if (arch === 'alpha') {
    // NARUTO: Bright orange ninja pants + white thigh bandage wrap + dark shinobi sandals
    fillCapsule(grid, cx - 2.5, bodyY + 6, cx - legSpread, footY - 3, 2.5, 2.1, (x, y, nx) =>
      nx < 0 ? 'U' : 'u',
    );
    fillCapsule(grid, cx + 2.5, bodyY + 6, cx + legSpread, footY - 3, 2.4, 2.0, (x, y, nx) =>
      nx < 0 ? 'u' : 'V',
    );
    fillRect(grid, cx + 1, bodyY + 8, cx + 5, bodyY + 10, 'Y');
    fillRect(grid, cx - legSpread - 2, footY - 3, cx - legSpread + 2, footY, (x, y) =>
      y === footY - 1 && x >= cx - legSpread + 1 ? 's' : y < footY ? 'T' : 't',
    );
    fillRect(grid, cx + legSpread - 2, footY - 3, cx + legSpread + 2.5, footY, (x, y) =>
      y === footY - 1 && x >= cx + legSpread + 1 ? 's' : y < footY ? 'T' : 't',
    );
  } else if (arch === 'tracker') {
    // LUFFY: Royal-blue denim shorts with crisp white cuffs + bare calves + brown straw sandals!
    fillCapsule(grid, cx - 2.5, bodyY + 5, cx - legSpread + 0.3, footY - 6, 2.6, 2.5, (x, y, nx) =>
      nx < 0 ? 'P' : 'p',
    );
    fillCapsule(grid, cx + 2.5, bodyY + 5, cx + legSpread - 0.3, footY - 6, 2.5, 2.4, (x, y, nx) =>
      nx < 0 ? 'p' : 'q',
    );
    fillRect(grid, cx - legSpread - 2, footY - 6, cx - legSpread + 2, footY - 5, 'W');
    fillRect(grid, cx + legSpread - 2, footY - 6, cx + legSpread + 2, footY - 5, 'W');
    fillRect(grid, cx - legSpread - 1, footY - 4, cx - legSpread + 1, footY - 2, (x) =>
      x < cx - legSpread ? 'S' : 's',
    );
    fillRect(grid, cx + legSpread - 1, footY - 4, cx + legSpread + 1, footY - 2, (x) =>
      x < cx + legSpread ? 's' : 'd',
    );
    fillRect(grid, cx - legSpread - 2, footY - 1, cx - legSpread + 2, footY, (x, y) =>
      y === footY ? 't' : 'T',
    );
    fillRect(grid, cx + legSpread - 2, footY - 1, cx + legSpread + 2.5, footY, (x, y) =>
      y === footY ? 't' : 'T',
    );
  } else if (arch === 'hunter') {
    // ICHIGO: Wide flowing jet-black Shinigami hakama trousers + white tabi socks & dark sandals!
    fillTriangle(grid, cx - 5, bodyY + 4, cx - legSpread - 3.5, footY - 2, cx - 0.5, footY - 2, (x) =>
      x < cx - 3 ? 'U' : 'u',
    );
    fillTriangle(grid, cx + 5, bodyY + 4, cx + 0.5, footY - 2, cx + legSpread + 3.5, footY - 2, (x) =>
      x < cx + 3 ? 'u' : 'V',
    );
    drawLine(grid, cx - 3, bodyY + 6, cx - legSpread - 1, footY - 3, 'U');
    drawLine(grid, cx + 2, bodyY + 6, cx + legSpread + 1, footY - 3, 'P');
    fillRect(grid, cx - legSpread - 2, footY - 2, cx - legSpread + 2, footY, (x, y) =>
      y === footY ? 'Z' : 'C',
    );
    fillRect(grid, cx + legSpread - 2, footY - 2, cx + legSpread + 2.5, footY, (x, y) =>
      y === footY ? 'Z' : 'C',
    );
    px(grid, cx - legSpread, footY - 1, 'Z');
    px(grid, cx + legSpread, footY - 1, 'Z');
  } else if (arch === 'sentinel') {
    // ZORO: Dark charcoal martial trousers + sturdy black boots!
    fillCapsule(grid, cx - 2.6, bodyY + 6, cx - legSpread, footY - 4, 2.6, 2.3, (x, y, nx) =>
      nx < 0 ? 'P' : 'p',
    );
    fillCapsule(grid, cx + 2.6, bodyY + 6, cx + legSpread, footY - 4, 2.5, 2.2, (x, y, nx) =>
      nx < 0 ? 'p' : 'q',
    );
    fillRect(grid, cx - legSpread - 2, footY - 4, cx - legSpread + 2, footY, (x, y) =>
      y === footY ? 't' : x <= cx - legSpread ? 'T' : 't',
    );
    fillRect(grid, cx + legSpread - 2, footY - 4, cx + legSpread + 2.5, footY, (x, y) =>
      y === footY ? 't' : x <= cx + legSpread ? 'T' : 't',
    );
  } else if (arch === 'arctic') {
    // GOJO: Sleek slender midnight-navy trousers (with crisp thigh highlight so legs separate cleanly on dark bg!) + black shoes
    fillCapsule(grid, cx - 2.3, bodyY + 6, cx - legSpread + 0.5, footY - 3, 2.3, 1.9, (x, y, nx) =>
      nx < -0.1 ? 'U' : nx < 0.3 ? 'P' : 'p',
    );
    fillCapsule(grid, cx + 2.3, bodyY + 6, cx + legSpread - 0.5, footY - 3, 2.2, 1.8, (x, y, nx) =>
      nx < -0.1 ? 'P' : nx < 0.3 ? 'p' : 'q',
    );
    fillRect(grid, cx - legSpread - 1, footY - 2, cx - legSpread + 2.5, footY, (x, y) =>
      y === footY ? 't' : 'T',
    );
    fillRect(grid, cx + legSpread - 2, footY - 2, cx + legSpread + 2.5, footY, (x, y) =>
      y === footY ? 't' : 'T',
    );
  } else if (arch === 'watcher') {
    // LEVI: Crisp white Scout trousers + brown leather ODM thigh harness straps + tall brown riding boots!
    fillCapsule(grid, cx - 2.4, bodyY + 6, cx - legSpread + 0.2, footY - 5, 2.3, 2.1, (x, y, nx) =>
      nx < 0 ? 'P' : 'p',
    );
    fillCapsule(grid, cx + 2.4, bodyY + 6, cx + legSpread - 0.2, footY - 5, 2.2, 2.0, (x, y, nx) =>
      nx < 0 ? 'p' : 'q',
    );
    fillRect(grid, cx - legSpread - 1, bodyY + 8, cx - legSpread + 2, bodyY + 9, 'T');
    fillRect(grid, cx + legSpread - 2, bodyY + 8, cx + legSpread + 1, bodyY + 9, 'T');
    fillRect(grid, cx - legSpread - 2, footY - 5, cx - legSpread + 2, footY, (x, y) =>
      y === footY ? 't' : x <= cx - legSpread ? 'T' : 't',
    );
    fillRect(grid, cx + legSpread - 2, footY - 5, cx + legSpread + 2.5, footY, (x, y) =>
      y === footY ? 't' : x <= cx + legSpread ? 'T' : 't',
    );
  }

  // --- 2. TORSO & ICONIC OUTFITS (y = 22..35) ---
  if (arch === 'coordinator') {
    // GOKU: Vivid orange martial arts gi + royal-blue V-neck undershirt + blue waist sash + kanji chest emblem!
    fillEllipse(grid, cx, bodyY, 6.2, 6.4, (x, y, nx, ny) => {
      if (ny > 0.5) return 'V';
      if (nx < -0.2 && ny < 0.25) return 'U';
      return 'u';
    });
    fillTriangle(grid, cx - 3.6, bodyY - 5.5, cx + 3.6, bodyY - 5.5, cx + 0.5, bodyY - 0.5, (x) =>
      x < cx ? 'C' : 'c',
    );
    // White/red kanji chest circle badge on Goku's left chest
    px(grid, cx + 2, bodyY - 2, 'W');
    px(grid, cx + 3, bodyY - 2, 'W');
    px(grid, cx + 2, bodyY - 1, 'W');
    px(grid, cx + 3, bodyY - 1, 'Z');
    // Royal-blue waist sash + fluttering sash tail
    fillRect(grid, cx - 5.5, bodyY + 2, cx + 5.5, bodyY + 4, (x, y) => (y === bodyY + 2 ? 'C' : 'c'));
    fillQuadBezierTube(
      grid,
      [cx - 3, bodyY + 4],
      [cx - 5, bodyY + 7 + waveSin * 0.6],
      [cx - 6, bodyY + 10 + lagSin * 0.9],
      1.1,
      1.0,
      0.7,
      'c',
    );
  } else if (arch === 'alpha') {
    // NARUTO: Iconic tangerine-orange & jet-black Shippuden zip jacket (black shoulders/collar + orange torso + crisp white zipper)!
    fillEllipse(grid, cx, bodyY, 6.0, 6.4, (x, y, nx, ny) => {
      if (ny < -0.05) {
        return nx < -0.15 ? 'P' : 'p';
      }
      if (ny > 0.55) return 'V';
      return nx < -0.15 ? 'U' : 'u';
    });
    fillRect(grid, cx - 4.5, bodyY - 6, cx + 4.5, bodyY - 3.5, (x) => (x < cx ? 'P' : 'p'));
    drawLine(grid, cx + 0.5, bodyY - 5.5, cx + 0.5, bodyY + 5, 'Y');
    px(grid, cx - 4, bodyY - 2, 'y');
    px(grid, cx - 4, bodyY - 1, 'Y');
    fillRect(grid, cx - 5, bodyY + 4, cx + 5, bodyY + 5, 'p');
  } else if (arch === 'tracker') {
    // LUFFY: Bright crimson open captain vest + exposed tan chest with crisp X-SCAR + clean 2px yellow waist sash!
    fillEllipse(grid, cx, bodyY - 0.5, 5.2, 6.0, (x, y, nx) => (nx < -0.15 ? 'S' : nx > 0.35 ? 'd' : 's'));
    // Crisp X-shaped chest scar!
    px(grid, cx - 1, bodyY - 3, 'd');
    px(grid, cx + 1, bodyY - 3, 'd');
    px(grid, cx, bodyY - 2, 'd');
    px(grid, cx - 1, bodyY - 1, 'd');
    px(grid, cx + 1, bodyY - 1, 'd');
    // Open crimson captain vest lapels
    fillRect(grid, cx - 6, bodyY - 5, cx - 2.2, bodyY + 2.5, (x, y) => (y > bodyY + 1 ? 'V' : x < cx - 4 ? 'U' : 'u'));
    fillRect(grid, cx + 2.2, bodyY - 5, cx + 6, bodyY + 2.5, (x, y) => (y > bodyY + 1 ? 'V' : x < cx + 4 ? 'u' : 'V'));
    // Golden vest buttons
    px(grid, cx - 3, bodyY - 2, 'C');
    px(grid, cx - 3, bodyY + 0.5, 'C');
    // Sleek 2.5px bright yellow waist sash (not boxy!)
    fillRect(grid, cx - 5.2, bodyY + 2.5, cx + 5.2, bodyY + 4.5, (x, y) => (y <= bodyY + 3 ? 'C' : 'c'));
  } else if (arch === 'hunter') {
    // ICHIGO: Jet-black Shinigami robes + crisp white inner V-collar + diagonal white Zangetsu chest strap + white waist obi!
    fillEllipse(grid, cx, bodyY, 6.0, 6.4, (x, y, nx, ny) => {
      if (ny > 0.5) return 'V';
      return nx < -0.2 ? 'U' : 'u';
    });
    drawLine(grid, cx - 3.5, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'C');
    drawLine(grid, cx + 3.5, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'C');
    drawLine(grid, cx - 2.5, bodyY - 5.5, cx + 0.5, bodyY - 1.5, 'c');
    drawLine(grid, cx - 4.5, bodyY - 5, cx + 4.5, bodyY + 3, 'C');
    drawLine(grid, cx - 3.5, bodyY - 5, cx + 5.0, bodyY + 2, 'c');
    px(grid, cx - 1, bodyY - 2, 'Y');
    px(grid, cx + 2, bodyY + 1, 'Y');
    fillRect(grid, cx - 5.5, bodyY + 2.5, cx + 5.5, bodyY + 4.5, (x, y) => (y === bodyY + 2.5 ? 'C' : 'c'));
  } else if (arch === 'sentinel') {
    // ZORO: Crisp open white martial tunic with dark-emerald lapel trim + WIDE OLIVE-GREEN RIBBED HARAMAKI!
    fillEllipse(grid, cx, bodyY, 6.2, 6.4, (x, y, nx, ny) => {
      if (nx < -0.2) return 'U';
      if (nx > 0.35) return 'V';
      return 'u';
    });
    fillTriangle(grid, cx - 2.5, bodyY - 5.5, cx + 2.5, bodyY - 5.5, cx + 0.5, bodyY - 1.5, 's');
    // Distinct dark-emerald kimono lapel borders for extra Light-theme & Dark-theme pop
    drawLine(grid, cx - 3.8, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'D');
    drawLine(grid, cx - 2.8, bodyY - 5.5, cx + 0.5, bodyY - 1.5, 'M');
    drawLine(grid, cx + 3.8, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'D');
    // Unmistakable wide olive-green ribbed haramaki belly band!
    fillRect(grid, cx - 6, bodyY + 0.5, cx + 6, bodyY + 5.5, (x, y) => {
      if (Math.round(y) % 2 === 0) return x < cx + 2 ? 'C' : 'c';
      return 'c';
    });
  } else if (arch === 'arctic') {
    // GOJO: Sleek high-collar deep midnight-navy Jujutsu uniform jacket!
    fillEllipse(grid, cx, bodyY, 5.6, 6.5, (x, y, nx, ny) => {
      if (ny > 0.55) return 'V';
      return nx < -0.15 ? 'U' : 'u';
    });
    fillRect(grid, cx - 4.2, bodyY - 7, cx + 4.2, bodyY - 3, (x) => (x < cx ? 'U' : 'u'));
    drawLine(grid, cx + 1.5, bodyY - 6, cx + 1.5, bodyY + 5, 'V');
    px(grid, cx + 2, bodyY - 5, 'Y');
    px(grid, cx + 2, bodyY - 2, 'Y');
  } else if (arch === 'watcher') {
    // LEVI: Cropped tan Scout Regiment jacket (clearly visible!) + open emerald Survey Corps shoulder mantle + CRISP WHITE CRAVAT + brown ODM harness!
    // Crisp white inner trousers/shirt waist below cropped jacket
    fillEllipse(grid, cx, bodyY, 5.6, 6.2, (x, y, nx, ny) => {
      if (ny > 0.3) return 'P';
      return nx < -0.15 ? 'U' : 'u';
    });
    // Forest-emerald Survey Corps cloak draped cleanly across outer shoulders (leaving chest/cravat/tan jacket super clear!)
    fillRect(grid, cx - 6.8, bodyY - 5.5, cx - 3.2, bodyY - 0.5, (x, y) => (y === bodyY - 5.5 || x < cx - 4.5 ? 'C' : 'c'));
    fillRect(grid, cx + 3.2, bodyY - 5.5, cx + 6.8, bodyY - 0.5, (x, y) => (y === bodyY - 5.5 ? 'C' : 'c'));
    fillRect(grid, cx - 5, bodyY - 6, cx + 5, bodyY - 4.8, 'C');
    // Iconic CRISP WHITE CRAVAT tied at throat!
    fillTriangle(grid, cx - 2.4, bodyY - 5.8, cx + 2.4, bodyY - 5.8, cx + 0.4, bodyY - 0.5, 'Y');
    px(grid, cx, bodyY - 2.5, 'p');
    // Cropped tan Scout jacket lapels flanking cravat
    px(grid, cx - 2.5, bodyY - 2, 'U');
    px(grid, cx + 2.5, bodyY - 2, 'u');
    // Brown leather ODM waist belt & harness cross-strap
    fillRect(grid, cx - 5.5, bodyY + 2.5, cx + 5.5, bodyY + 4.0, (x, y) => (y === bodyY + 2.5 ? 'T' : 't'));
    px(grid, cx + 0.5, bodyY + 3, 'K');
  }

  // --- 3. ARMS, HANDS & FOREGROUND SIGNATURE PROPS ---
  if (isDone) {
    const sleeveC = arch === 'coordinator' ? 'S' : arch === 'watcher' ? 'C' : 'U';
    const sleeveD = arch === 'coordinator' ? 's' : arch === 'watcher' ? 'c' : 'u';
    fillCapsule(grid, cx - 5, bodyY - 2, cx - 10, bodyY - 8, 1.8, 1.5, sleeveC);
    fillEllipse(grid, cx - 10.5, bodyY - 9, 1.8, 1.8, 'S');
    fillCapsule(grid, cx + 5, bodyY - 2, cx + 10, bodyY - 8, 1.7, 1.4, sleeveD);
    fillEllipse(grid, cx + 10.5, bodyY - 9, 1.8, 1.8, 'S');
    if (arch === 'coordinator') {
      px(grid, cx - 9, bodyY - 7, 'C');
      px(grid, cx + 9, bodyY - 7, 'C');
    }
  } else if (isAlert) {
    const sleeveC = arch === 'coordinator' ? 'S' : arch === 'watcher' ? 'C' : 'U';
    fillCapsule(grid, cx - 5, bodyY - 2, cx - 8.5, bodyY - 5, 1.7, 1.5, sleeveC);
    fillEllipse(grid, cx - 9, bodyY - 5.5, 1.7, 1.7, 'S');
    fillCapsule(grid, cx + 5, bodyY - 2, cx + 8.5, bodyY - 5, 1.6, 1.4, sleeveC);
    fillEllipse(grid, cx + 9, bodyY - 5.5, 1.7, 1.7, 'S');
  } else if (isIssue) {
    const sleeveC = arch === 'coordinator' ? 'S' : arch === 'watcher' ? 'c' : 'u';
    fillCapsule(grid, cx - 5, bodyY - 2, cx - 7, bodyY + 2, 1.7, 1.5, sleeveC);
    fillEllipse(grid, cx - 7, bodyY + 2.5, 1.6, 1.6, 'S');
    fillCapsule(grid, cx + 5, bodyY - 2, cx + 6.5, bodyY + 2, 1.6, 1.4, sleeveC);
    fillEllipse(grid, cx + 6.5, bodyY + 2.5, 1.6, 1.6, 's');
  } else {
    const swing = isWaiting ? 0 : waveSin * 1.0;

    if (arch === 'coordinator') {
      // GOKU: Dynamic bent-elbow martial arts fighting stance + blue wristbands + clenched fists!
      fillEllipse(grid, cx - 6, bodyY - 3, 2.2, 1.8, 'U');
      fillEllipse(grid, cx + 6, bodyY - 3, 2.1, 1.8, 'u');
      if (isWorking) {
        // Left arm bent guarding high-left; right arm bent forward-downward martial stance!
        fillCapsule(grid, cx - 6, bodyY - 2, cx - 9.5, bodyY + 0.5, 1.8, 1.6, 'S');
        fillCapsule(grid, cx - 9.5, bodyY + 0.5, cx - 8.5, bodyY - 3 + swing * 0.4, 1.6, 1.5, 'S');
        fillRect(grid, cx - 10, bodyY - 2.5, cx - 7.5, bodyY - 1, 'C'); // Blue wristband
        fillEllipse(grid, cx - 8.5, bodyY - 4 + swing * 0.4, 1.9, 1.8, 'S');

        fillCapsule(grid, cx + 6, bodyY - 2, cx + 9, bodyY + 1.5, 1.8, 1.6, 's');
        fillCapsule(grid, cx + 9, bodyY + 1.5, cx + 10.5, bodyY - 1.5 - swing * 0.4, 1.6, 1.5, 'S');
        fillRect(grid, cx + 8.5, bodyY - 1, cx + 10.8, bodyY + 0.5, 'C'); // Blue wristband
        fillEllipse(grid, cx + 11, bodyY - 2.5 - swing * 0.4, 1.9, 1.8, 'S');
      } else {
        fillCapsule(grid, cx - 6, bodyY - 2, cx - 7, bodyY + 3, 1.7, 1.5, 'S');
        fillRect(grid, cx - 8, bodyY + 1.5, cx - 6, bodyY + 3, 'C');
        fillEllipse(grid, cx - 7, bodyY + 4, 1.6, 1.6, 'S');
        fillCapsule(grid, cx + 6, bodyY - 2, cx + 7, bodyY + 3, 1.6, 1.4, 's');
        fillRect(grid, cx + 6, bodyY + 1.5, cx + 8, bodyY + 3, 'c');
        fillEllipse(grid, cx + 7, bodyY + 4, 1.6, 1.6, 's');
      }
    } else if (arch === 'alpha') {
      // NARUTO: Left arm braced + Right arm outstretched cradling a SWIRLING CYAN RASENGAN on working!
      fillCapsule(grid, cx - 5.5, bodyY - 2, cx - 8, bodyY + 3 + swing * 0.5, 1.8, 1.5, (x, y) =>
        y < bodyY ? 'P' : 'U',
      );
      fillEllipse(grid, cx - 8.5, bodyY + 4, 1.6, 1.6, 'S');

      if (isWorking) {
        fillCapsule(grid, cx + 5.5, bodyY - 1.5, cx + 11, bodyY + 1, 1.8, 1.5, (x) =>
          x < cx + 7.5 ? 'P' : 'U',
        );
        fillEllipse(grid, cx + 12, bodyY + 1.5, 1.7, 1.6, 'S');
        // SWIRLING BRIGHT CYAN RASENGAN CHAKRA ORB (orbiting motes drawn post-outline!)
        const rx = cx + 13.5;
        const ry = bodyY - 2.5 + Math.sin(frameIdx * Math.PI * 0.5) * 0.6;
        fillEllipse(grid, rx, ry, 4.2, 4.2, (x, y, nx, ny, d) => {
          if (d < 0.44) return 'W';
          const ang = Math.atan2(ny, nx) + (frameIdx * Math.PI) / 4;
          const swirl = Math.sin(ang * 2 + d * 4.5);
          return swirl > 0.2 ? 'A' : 'a';
        });
        lights.push([rx, ry, 6.2, pal.a, 0.27]);
      } else {
        fillCapsule(grid, cx + 5.5, bodyY - 2, cx + 7.5, bodyY + 3, 1.7, 1.5, (x, y) =>
          y < bodyY ? 'p' : 'u',
        );
        fillEllipse(grid, cx + 7.5, bodyY + 4, 1.6, 1.6, 's');
      }
    } else if (arch === 'tracker') {
      // LUFFY: Energetic bent-elbow adventurous stance (left fist on hip, right fist pumping upward!)
      if (isWorking) {
        fillCapsule(grid, cx - 5.8, bodyY - 2, cx - 9, bodyY + 0.5, 1.6, 1.5, 'S');
        fillCapsule(grid, cx - 9, bodyY + 0.5, cx - 7, bodyY + 3, 1.5, 1.4, 'S');
        fillEllipse(grid, cx - 7, bodyY + 3.2, 1.7, 1.7, 'S');

        fillCapsule(grid, cx + 5.8, bodyY - 2, cx + 9, bodyY - 1.5, 1.6, 1.5, 's');
        fillCapsule(grid, cx + 9, bodyY - 1.5, cx + 10.5, bodyY - 4.5 - swing * 0.7, 1.5, 1.4, 'S');
        fillEllipse(grid, cx + 10.8, bodyY - 5.2 - swing * 0.7, 1.9, 1.8, 'S');
      } else {
        fillCapsule(grid, cx - 5.8, bodyY - 2, cx - 8.2, bodyY + 2, 1.6, 1.5, 'S');
        fillEllipse(grid, cx - 8.5, bodyY + 3, 1.8, 1.7, 'S');
        fillCapsule(grid, cx + 5.8, bodyY - 2, cx + 8.2, bodyY + 2, 1.6, 1.5, 's');
        fillEllipse(grid, cx + 8.5, bodyY + 3, 1.8, 1.7, 'S');
      }
    } else if (arch === 'hunter') {
      // ICHIGO: Flowing black Shinigami sleeves; right hand poised cleanly near Zangetsu hilt!
      fillCapsule(grid, cx - 5.5, bodyY - 2, cx - 8, bodyY + 3 + swing * 0.4, 2.0, 1.8, 'U');
      fillEllipse(grid, cx - 8, bodyY + 4 + swing * 0.4, 1.6, 1.6, 'S');
      fillCapsule(grid, cx + 5.5, bodyY - 2, cx + 8.5, bodyY + 2.5 - swing * 0.3, 1.9, 1.7, 'u');
      fillEllipse(grid, cx + 9, bodyY + 3.2 - swing * 0.3, 1.6, 1.6, 'S');
  } else if (arch === 'sentinel') {
    // ZORO: Muscular arms + CRISP 3 SEPARATED STACKED KATANA HILTS (White, Gold, Crimson) at his hip!
    fillCapsule(grid, cx - 5.5, bodyY - 2, cx - 8.5, bodyY + 2 + swing * 0.4, 1.8, 1.6, 'U');
    fillEllipse(grid, cx - 9, bodyY + 3 + swing * 0.4, 1.7, 1.7, 'S');
    fillCapsule(grid, cx + 5.5, bodyY - 2, cx + 7.5, bodyY + 1.5, 1.7, 1.5, 'u');
    fillEllipse(grid, cx + 8, bodyY + 2.2, 1.6, 1.6, 'S');

    // 3 CLEARLY SEPARATED KATANA HILTS at hip: Wado Ichimonji (white), Sandai Kitetsu (red/gold), Enma (purple/gold)
    // Hilt 1 (Top): White Wado Ichimonji
    px(grid, cx + 5, bodyY - 0.5, 'Y');
    drawLine(grid, cx + 6, bodyY - 0.5, cx + 11, bodyY - 2.0, 'K');
    drawLine(grid, cx + 6, bodyY + 0.5, cx + 11, bodyY - 1.0, 'Z');
    // Hilt 2 (Mid): Red/Gold Sandai Kitetsu
    px(grid, cx + 5, bodyY + 2.5, 'Y');
    drawLine(grid, cx + 6, bodyY + 2.5, cx + 12, bodyY + 2.0, 'y');
    drawLine(grid, cx + 6, bodyY + 3.5, cx + 12, bodyY + 3.0, 'Z');
    // Hilt 3 (Bottom): Purple/Gold Enma
    px(grid, cx + 5, bodyY + 5.5, 'Y');
    drawLine(grid, cx + 6, bodyY + 5.5, cx + 11.5, bodyY + 6.0, 'N');
    drawLine(grid, cx + 6, bodyY + 6.5, cx + 11.5, bodyY + 7.0, 'n');

    if (isWorking) {
      lights.push([cx + 10, bodyY + 2, 4.5, pal.A, 0.22]);
    }
  } else if (arch === 'arctic') {
    // GOJO: Cool posture — left hand relaxed in pocket/side, right hand raised with sparkling INFINITY / HOLLOW PURPLE ORB!
    fillCapsule(grid, cx - 5.2, bodyY - 2, cx - 6.8, bodyY + 3, 1.6, 1.4, 'U');
    fillEllipse(grid, cx - 6.3, bodyY + 4, 1.4, 1.4, 'S');
    if (isWorking) {
      fillCapsule(grid, cx + 5.2, bodyY - 2, cx + 9.5, bodyY - 3, 1.6, 1.4, 'u');
      fillEllipse(grid, cx + 10.5, bodyY - 3.8, 1.5, 1.5, 'S');
      px(grid, cx + 11, bodyY - 5.5, 'S'); // Raised finger gesture!
      // Luminous Violet + Cyan Infinity / Hollow Purple orb (orbiting sparks drawn post-outline!)
      const ox = cx + 12.8;
      const oy = bodyY - 8.5 + Math.sin(frameIdx * Math.PI * 0.5) * 0.7;
      fillEllipse(grid, ox, oy, 2.8, 2.8, (x, y, nx, ny, d) => {
        if (d < 0.45) return 'W';
        return (x + y + frameIdx) % 2 === 0 ? 'A' : 'a';
      });
      lights.push([ox, oy, 5.5, pal.A, 0.26]);
    } else {
      fillCapsule(grid, cx + 5.2, bodyY - 2, cx + 6.8, bodyY + 3, 1.5, 1.3, 'u');
      fillEllipse(grid, cx + 6.3, bodyY + 4, 1.4, 1.4, 's');
    }
  } else if (arch === 'watcher') {
      // LEVI: TWIN SLEEK GLEAMING SILVER STEEL ODM BLADES held low & angled sharply at his sides!
      fillCapsule(grid, cx - 5.5, bodyY - 1.5, cx - 8.5, bodyY + 2.5 + swing * 0.4, 1.6, 1.4, 'C');
      fillEllipse(grid, cx - 9, bodyY + 3.5 + swing * 0.4, 1.5, 1.5, 'S');
      fillCapsule(grid, cx + 5.5, bodyY - 1.5, cx + 8.5, bodyY + 2.5 - swing * 0.4, 1.5, 1.3, 'c');
      fillEllipse(grid, cx + 9, bodyY + 3.5 - swing * 0.4, 1.5, 1.5, 'S');

      // Left gleaming silver ODM box-cutter blade angled down-left
      drawLine(grid, cx - 9.5, bodyY + 4, cx - 18.5, bodyY + 9.5 + swing * 0.5, 'K');
      drawLine(grid, cx - 9, bodyY + 4.8, cx - 18, bodyY + 10.3 + swing * 0.5, 'k');
      px(grid, cx - 9, bodyY + 3.5, 'T');
      // Right gleaming silver ODM box-cutter blade angled out-right
      drawLine(grid, cx + 9.5, bodyY + 4, cx + 18.5, bodyY + 7.5 - swing * 0.5, 'K');
      drawLine(grid, cx + 9, bodyY + 4.8, cx + 18, bodyY + 8.3 - swing * 0.5, 'k');
      px(grid, cx + 9, bodyY + 3.5, 'T');

      if (isWorking && (frameIdx === 1 || frameIdx === 2 || frameIdx === 5 || frameIdx === 6)) {
        px(grid, cx + 17.5, bodyY + 7.5, 'W');
        px(grid, cx - 17.5, bodyY + 9.5, 'W');
        lights.push([cx + 17, bodyY + 7.5, 3.0, pal.K, 0.22]);
      }
    }
  }
}

/* ============================================================================
   BESPOKE ICONIC HEADS, HAIR SILHOUETTES, HEADGEAR & FACES (y = 2..24)
   ============================================================================ */

function drawHeroHeadAndHair(grid, arch, state, frameIdx, hx, hy, waveSin, lagSin, lights, pal) {
  const isWaiting = state === 'waiting';
  const isRetired = state === 'retired';
  const isDone = state === 'done';
  const isIssue = state === 'issue';
  const isAlert = state === 'needs_you';
  const isWorking = state === 'working';
  const isBlink = (isWorking && frameIdx === 5) || (isWaiting && frameIdx === 6);
  const hairWave = isRetired ? 0 : lagSin * 0.8;

  // --- 1. BASE ANIME FACE OVAL (15w x 13h, heroic 2.5-head proportion!) ---
  fillEllipse(grid, hx, hy + 1.0, 7.6, 6.4, (x, y, nx, ny) => {
    if (ny > 0.65 && nx > 0.05) return 'd';
    if (ny < -0.25) return 'd';
    if (nx < -0.15 && ny < 0.35) return 'S';
    return 's';
  });
  fillEllipse(grid, hx - 7.5, hy + 1.5, 1.5, 2.0, (x, y, nx) => (nx < 0 ? 's' : 'd'));
  if (arch === 'sentinel') {
    // ZORO: Iconic THREE GOLD EAR STUDS dangling cleanly at his left ear!
    px(grid, hx - 8.2, hy + 3, 'Y');
    px(grid, hx - 7.5, hy + 4.2, 'Y');
    px(grid, hx - 8.8, hy + 4.2, 'Y');
  }

  // --- 2. EXPRESSIVE CHARACTER-SPECIFIC FACE (Eyes, Brows, Scars, Whiskers, Mouth) ---
  const nearX = Math.round(hx - 3.5);
  const farX = Math.round(hx + 2.5);
  const ey = Math.round(hy + 1.0);

  if (isDone || isAlert) {
    px(grid, nearX - 1, ey + 3, 'B');
    px(grid, farX + 3, ey + 3, 'B');
    if (isDone) {
      px(grid, nearX, ey + 3, 'B');
      px(grid, farX + 2, ey + 3, 'B');
    }
  }

  const gojoFullBlindfold = arch === 'arctic' && !isDone && !isIssue;

  if (gojoFullBlindfold) {
    // GOJO: FULL MATTE-BLACK BLINDFOLD wrapping cleanly horizontally across BOTH eyes (NO eyepatch, NO visible eyes!)
    fillRect(grid, hx - 7.8, ey - 1.5, hx + 7.8, ey + 2.0, (x, y) => (y === ey - 1.5 ? 'C' : 'Z'));
    // Sharp confident Gojo smirk
    drawLine(grid, hx - 1, ey + 4, hx + 2, ey + 3.5, 'd');
    px(grid, hx + 1.5, ey + 3.8, 'W');
  } else if (isRetired || isBlink) {
    // Serene closed eyes
    drawLine(grid, nearX, ey + 1, nearX + 2, ey + 1, 'O');
    drawLine(grid, farX, ey + 1, farX + 2, ey + 1, 'O');
    if (arch === 'tracker' && isRetired) {
      px(grid, hx, ey + 4, 'd');
      px(grid, hx + 1, ey + 4, 'd');
    }
  } else if (isDone) {
    // Joyful ^ ^ smiling anime eyes + clean charming 2px smile!
    px(grid, nearX, ey + 1, 'O');
    px(grid, nearX + 1, ey, 'O');
    px(grid, nearX + 2, ey + 1, 'O');
    px(grid, farX, ey + 1, 'O');
    px(grid, farX + 1, ey, 'O');
    px(grid, farX + 2, ey + 1, 'O');
    px(grid, hx - 1, ey + 3.5, 'd');
    px(grid, hx, ey + 4, 'W');
    px(grid, hx + 1, ey + 4, 'W');
    px(grid, hx + 2, ey + 3.5, 'd');
  } else if (isIssue) {
    // Crisp dark > < startled / battle-flinch eyes (zero noisy speckle!) + cyan sweat drop!
    px(grid, nearX, ey, 'O');
    px(grid, nearX + 1, ey + 1, 'O');
    px(grid, nearX + 2, ey + 1, 'O');
    px(grid, nearX, ey + 2, 'O');

    px(grid, farX + 2, ey, 'O');
    px(grid, farX + 1, ey + 1, 'O');
    px(grid, farX, ey + 1, 'O');
    px(grid, farX + 2, ey + 2, 'O');

    // Tense grimace mouth + crisp anime sweat drop on temple
    drawLine(grid, hx - 1, ey + 4, hx + 1, ey + 4, 'O');
    px(grid, nearX - 2, ey - 1, 'Q');
    px(grid, nearX - 2, ey, 'W');
    lights.push([hx, ey + 1, 3.2, pal.R, 0.2]);
  } else {
    // ACTIVE EYES (working / waiting / needs_you) — bespoke per hero!
    if (arch === 'tracker') {
      // LUFFY: Crisp symmetrical 2x2 expressive dark eyes + tiny scar under left eye + CRISP WIDE CURVED ANIME GRIN!
      fillRect(grid, nearX, ey, nearX + 1, ey + 1, 'Z');
      px(grid, nearX, ey, 'W');
      fillRect(grid, farX + 1, ey, farX + 2, ey + 1, 'Z');
      px(grid, farX + 1, ey, 'W');
      // Tiny iconic scar under Luffy's left (far) eye!
      px(grid, farX + 1, ey + 2.3, 'd');
      px(grid, farX + 2, ey + 2.3, 'd');
      // Crisp 1px-tall curved wide toothy Luffy grin with clean skin chin below!
      px(grid, hx - 2.5, ey + 3.2, 'O');
      px(grid, hx - 1.5, ey + 3.8, 'W');
      px(grid, hx - 0.5, ey + 3.8, 'W');
      px(grid, hx + 0.5, ey + 3.8, 'W');
      px(grid, hx + 1.5, ey + 3.8, 'W');
      px(grid, hx + 2.5, ey + 3.2, 'O');
      drawLine(grid, hx - 1, ey + 4.8, hx + 1, ey + 4.8, 'd');
    } else if (arch === 'sentinel') {
      // ZORO: Fierce near eye + CLOSED FAR EYE WITH CRISP VERTICAL SCAR!
      drawLine(grid, nearX, ey - 1, nearX + 2, ey, 'O');
      fillRect(grid, nearX, ey, nearX + 2, ey + 2, 'W');
      px(grid, nearX + 1, ey + 1, 'E');
      px(grid, nearX + 1, ey + 2, 'e');
      // Closed scarred eye with crisp vertical scar extending above & below lid!
      drawLine(grid, farX, ey + 1, farX + 2, ey + 1, 'O');
      drawLine(grid, farX + 1, ey - 1.5, farX + 1, ey + 3, 'd');
      px(grid, farX + 1, ey + 1, 'O');
      drawLine(grid, hx - 1, ey + 4, hx + 2, ey + 3.5, 'd');
    } else if (arch === 'watcher') {
      // LEVI: Trademark SHARP HALF-LIDDED STOIC STEEL-GREY EYES!
      drawLine(grid, nearX - 1, ey, nearX + 2, ey, 'O');
      drawLine(grid, farX, ey, farX + 3, ey, 'O');
      fillRect(grid, nearX, ey + 1, nearX + 2, ey + 2, 'W');
      px(grid, nearX + 1, ey + 1, 'e');
      px(grid, nearX + 1, ey + 2, 'E');
      fillRect(grid, farX, ey + 1, farX + 2, ey + 2, 'W');
      px(grid, farX + 1, ey + 1, 'e');
      px(grid, farX + 1, ey + 2, 'E');
      drawLine(grid, hx - 1, ey + 4, hx + 1, ey + 4, 'd');
    } else {
      // GOKU, NARUTO, ICHIGO: Fierce expressive 16-bit shonen anime eyes!
      const fierceBrow = arch === 'coordinator' || arch === 'hunter';
      if (fierceBrow) {
        px(grid, nearX, ey - 1, 'O');
        px(grid, nearX + 1, ey - 1, 'O');
        px(grid, nearX + 2, ey, 'O');
        px(grid, farX, ey, 'O');
        px(grid, farX + 1, ey - 1, 'O');
        px(grid, farX + 2, ey - 1, 'O');
      } else {
        drawLine(grid, nearX, ey - 1, nearX + 2, ey - 1, 'O');
        drawLine(grid, farX, ey - 1, farX + 2, ey - 1, 'O');
      }
      // Near eye (3x3 with crisp pupil + iris + white sclera)
      fillRect(grid, nearX, ey, nearX + 2, ey + 2, 'W');
      px(grid, nearX + 1, ey, 'e');
      px(grid, nearX + 1, ey + 1, 'Z'); // sharp focused pupil!
      px(grid, nearX + 2, ey + 1, 'E');
      px(grid, nearX + 1, ey + 2, 'E');
      px(grid, nearX + 2, ey + 2, 'e');
      // Far eye (3x3)
      fillRect(grid, farX, ey, farX + 2, ey + 2, 'W');
      px(grid, farX + 1, ey, 'e');
      px(grid, farX + 1, ey + 1, 'Z');
      px(grid, farX + 2, ey + 1, 'E');
      px(grid, farX + 1, ey + 2, 'E');
      px(grid, farX + 2, ey + 2, 'e');

      if (arch === 'coordinator' && isWorking) {
        lights.push([nearX + 1, ey + 1, 2.4, pal.E, 0.18]);
        lights.push([farX + 1, ey + 1, 2.0, pal.E, 0.14]);
      }

      if (arch === 'alpha') {
        // NARUTO: Cheerful grin + CRISP UNMISTAKABLE 3 WHISKER MARKS ON EACH CHEEK!
        drawLine(grid, hx - 1, ey + 4, hx + 2, ey + 4, 'd');
        px(grid, hx, ey + 4, 'W');
        // Left cheek 3 whisker bars
        px(grid, nearX - 2, ey + 1.5, 'O');
        px(grid, nearX - 1, ey + 1.5, 'd');
        px(grid, nearX - 2, ey + 2.8, 'O');
        px(grid, nearX - 1, ey + 2.8, 'd');
        px(grid, nearX - 2, ey + 4.1, 'O');
        px(grid, nearX - 1, ey + 4.1, 'd');
        // Right cheek 3 whisker bars
        px(grid, farX + 2, ey + 1.5, 'd');
        px(grid, farX + 3, ey + 1.5, 'O');
        px(grid, farX + 2, ey + 2.8, 'd');
        px(grid, farX + 3, ey + 2.8, 'O');
        px(grid, farX + 2, ey + 4.1, 'd');
        px(grid, farX + 3, ey + 4.1, 'O');
      } else if (arch === 'coordinator') {
        drawLine(grid, hx - 1, ey + 4, hx + 2, ey + 3.5, 'd');
      } else if (arch === 'hunter') {
        drawLine(grid, hx - 1, ey + 4, hx + 1, ey + 4, 'd');
      }
    }
  }

  // Naruto 3 whiskers stay visible across all states!
  if (arch === 'alpha' && (isDone || isIssue || isRetired || isBlink)) {
    px(grid, nearX - 2, ey + 1.5, 'd');
    px(grid, nearX - 1, ey + 1.5, 'd');
    px(grid, nearX - 2, ey + 2.8, 'd');
    px(grid, nearX - 2, ey + 4.1, 'd');
    px(grid, farX + 2, ey + 1.5, 'd');
    px(grid, farX + 3, ey + 1.5, 'd');
    px(grid, farX + 3, ey + 2.8, 'd');
    px(grid, farX + 3, ey + 4.1, 'd');
  }

  // --- 3. BESPOKE ICONIC HAIR SILHOUETTES & HEADGEAR (y = 2..16) ---
  if (arch === 'coordinator') {
    if (isWaiting || isRetired) {
      // BASE GOKU: Classic spiky black Goku hair with iconic 3-left / 2-right asymmetric thick spikes!
      fillEllipse(grid, hx, hy - 4.5, 8.2, 4.4, (x, y, nx, ny) => hairShade(nx, ny, 0.14));
      // 3 thick asymmetric left spikes
      fillTriangle(grid, hx - 6.5, hy - 3, hx - 12.5, hy - 6.5, hx - 5, hy - 7.5, 'L');
      fillTriangle(grid, hx - 7, hy - 0.5, hx - 13, hy - 1.5, hx - 5.5, hy - 4.5, 'M');
      fillTriangle(grid, hx - 6.5, hy + 1.5, hx - 11.5, hy + 2.5, hx - 5.5, hy - 1.5, 'D');
      // 2 thick asymmetric right spikes
      fillTriangle(grid, hx + 5, hy - 6, hx + 12, hy - 7.5, hx + 6.5, hy - 2.5, 'L');
      fillTriangle(grid, hx + 6, hy - 2.5, hx + 11.5, hy + 0.5, hx + 6, hy + 1.5, 'D');
      // Top crown volume
      fillTriangle(grid, hx - 3, hy - 7.5, hx + 1, hy - 11, hx + 4.5, hy - 7, 'H');
      // Forehead bangs
      fillTriangle(grid, hx - 5.5, hy - 4, hx - 3.5, hy + 0.5, hx - 1.5, hy - 4, 'L');
      fillTriangle(grid, hx - 1, hy - 4.2, hx + 1, hy + 0.5, hx + 3, hy - 4.2, 'M');
    } else {
      // SUPER SAIYAN GOKU: Bold sculpted golden-yellow 5-spike crown + sharp central forehead bangs (ZERO 1px toothpick spikes!)
      fillEllipse(grid, hx, hy - 5.0, 8.6, 4.6, (x, y, nx, ny) => hairShade(nx, ny, 0.18));
      // Spike 1 (Upper-left broad spike)
      fillTriangle(grid, hx - 8.0, hy - 4.0, hx - 10.5, Math.max(4, hy - 9.8), hx - 2.5, hy - 7.5, (x, y, w0, w1) =>
        w1 > 0.45 ? 'H' : 'L',
      );
      // Spike 2 (Tall center-left crown spike)
      fillTriangle(grid, hx - 5.2, hy - 6.8, hx - 2.2, Math.max(2, hy - 13.5), hx + 1.8, hy - 7.5, (x, y, w0, w1) =>
        w1 > 0.45 ? 'H' : 'L',
      );
      // Spike 3 (Tall center-right crown spike)
      fillTriangle(grid, hx - 1.2, hy - 7.5, hx + 3.0, Math.max(2, hy - 13.2), hx + 6.2, hy - 6.2, (x, y, w0, w1) =>
        w1 > 0.45 ? 'H' : 'L',
      );
      // Spike 4 (Upper-right broad spike)
      fillTriangle(grid, hx + 3.2, hy - 6.5, hx + 10.2, Math.max(4, hy - 9.2), hx + 7.8, hy - 2.5, (x, y, w0, w1) =>
        w1 > 0.4 ? 'L' : 'M',
      );
      // Spike 5 (Chunky side-swept lower flares)
      fillTriangle(grid, hx - 8.2, hy - 3.5, hx - 11.0, hy - 3.0, hx - 6.2, hy + 1.2, 'M');
      fillTriangle(grid, hx + 6.2, hy - 3.0, hx + 10.5, hy - 2.5, hx + 6.2, hy + 1.2, 'D');
      // 3 sharp central forehead bangs framing the brow
      fillTriangle(grid, hx - 6.5, hy - 4.0, hx - 4.2, hy + 0.2, hx - 2.0, hy - 4.2, 'L');
      fillTriangle(grid, hx - 1.8, hy - 4.5, hx + 0.2, hy + 0.8, hx + 2.4, hy - 4.5, 'H');
      fillTriangle(grid, hx + 2.8, hy - 4.0, hx + 5.2, hy + 0.2, hx + 7.2, hy - 3.5, 'M');
    }
  } else if (arch === 'alpha') {
    // NARUTO: Thick clean sculpted golden hair locks sweeping up above headband & framing face (ZERO thin 1px spikes!)
    fillEllipse(grid, hx, hy - 5.2, 8.2, 3.8, (x, y, nx, ny) => hairShade(nx, ny, 0.14));
    fillTriangle(grid, hx - 7.2, hy - 4.8, hx - 9.5, hy - 7.8, hx - 2.8, hy - 7.2, 'H');
    fillTriangle(grid, hx - 5.2, hy - 6.8, hx - 4.5, Math.max(4, hy - 11.2), hx - 0.5, hy - 7.8, 'H');
    fillTriangle(grid, hx - 1.5, hy - 7.5, hx + 1.5, Math.max(3, hy - 11.6), hx + 4.5, hy - 7.2, 'L');
    fillTriangle(grid, hx + 3.0, hy - 7.0, hx + 8.0, hy - 9.0, hx + 7.4, hy - 4.5, 'L');
    fillTriangle(grid, hx + 5.8, hy - 5.0, hx + 9.2, hy - 5.2, hx + 7.5, hy - 2.5, 'M');
    // Clean side locks framing cheeks
    fillTriangle(grid, hx - 7.8, hy - 2.5, hx - 8.5, hy + 2.2, hx - 5.5, hy + 0.5, 'M');
    fillTriangle(grid, hx + 6.0, hy - 2.5, hx + 8.2, hy + 2.0, hx + 5.5, hy + 0.5, 'D');
    // Blue cloth forehead protector band
    fillRect(grid, hx - 7.5, hy - 4.5, hx + 7.5, hy - 2.0, (x, y) => (y <= hy - 3.5 ? 'C' : 'c'));
    // Gleaming silver Hidden Leaf metal plate + tiny leaf emblem
    fillRect(grid, hx - 4.5, hy - 4.5, hx + 4.5, hy - 2.0, (x, y) => (y === hy - 2.0 ? 'k' : 'K'));
    px(grid, hx - 3.5, hy - 3.2, 'O');
    px(grid, hx + 3.5, hy - 3.2, 'O');
    px(grid, hx, hy - 3.2, 'c');
    px(grid, hx + 1, hy - 3.2, 'c');
    px(grid, hx - 5, hy - 1.5, 'L');
    px(grid, hx + 5, hy - 1.5, 'M');
  } else if (arch === 'tracker') {
    // LUFFY: Shaggy jet-black hair peeking out cleanly above eyes beneath MASSIVE GOLDEN STRAW HAT WITH RED RIBBON!
    fillTriangle(grid, hx - 7.5, hy - 3, hx - 8.5, hy + 2.0, hx - 5.5, hy + 0.2, 'M');
    fillTriangle(grid, hx - 5, hy - 3.8, hx - 3, hy - 1.2, hx - 1, hy - 3.8, 'L');
    fillTriangle(grid, hx - 1, hy - 3.8, hx + 1, hy - 1.0, hx + 3, hy - 3.8, 'M');
    fillTriangle(grid, hx + 3, hy - 3.8, hx + 5.5, hy - 1.2, hx + 7.5, hy - 2.8, 'D');

    const hatY = isRetired ? hy - 3.2 : hy - 4.8;
    // Wide curved golden straw hat brim
    fillEllipse(grid, hx, hatY + 1.4, 15.2, 3.0, (x, y, nx, ny) => {
      if (ny > 0.35) return 'a';
      if (ny < -0.25 && nx < 0.2) return 'K';
      return (x + y) % 3 === 0 ? 'k' : 'A';
    });
    // Rounded golden straw hat dome with subtle woven texture
    fillEllipse(grid, hx, hatY - 2.2, 9.2, 5.2, (x, y, nx, ny) => {
      if (ny > 0.45) return null;
      if (nx < -0.25 && ny < 0) return 'K';
      if (nx > 0.4) return 'k';
      return (x + y * 2) % 4 === 0 ? 'k' : 'A';
    });
    // Vivid crimson-red hat ribbon band!
    fillRect(grid, hx - 8.5, hatY - 1.2, hx + 8.5, hatY + 0.6, (x, y) =>
      x > hx + 3 || y > hatY ? 'y' : 'Y',
    );
  } else if (arch === 'hunter') {
    // ICHIGO: Sharp layered spiky bright tangerine-orange hair with angled forehead bangs & crisp side tufts (NO sunburst halo!)
    fillEllipse(grid, hx, hy - 4.4, 8.0, 4.0, (x, y, nx, ny) => hairShade(nx, ny, 0.14));
    fillTriangle(grid, hx - 6.8, hy - 5.0, hx - 9.5, hy - 8.0, hx - 2.5, hy - 7.2, 'H');
    fillTriangle(grid, hx - 4.0, hy - 7.0, hx - 3.5, Math.max(4, hy - 10.8), hx + 0.5, hy - 7.5, 'H');
    fillTriangle(grid, hx - 0.5, hy - 7.5, hx + 3.0, Math.max(4, hy - 10.5), hx + 6.0, hy - 6.2, 'L');
    fillTriangle(grid, hx + 4.5, hy - 6.0, hx + 9.2, hy - 7.5, hx + 7.2, hy - 3.0, 'L');
    // Crisp side tufts
    fillTriangle(grid, hx - 8.0, hy - 3.0, hx - 8.8, hy + 2.2, hx - 5.2, hy - 0.5, 'M');
    fillTriangle(grid, hx + 6.2, hy - 3.0, hx + 8.8, hy + 1.8, hx + 5.8, hy - 0.5, 'D');
    // Distinct angled tangerine bangs falling across forehead
    fillTriangle(grid, hx - 5.2, hy - 4.0, hx - 2.8, hy + 0.6, hx - 0.5, hy - 4.0, 'L');
    fillTriangle(grid, hx - 0.5, hy - 4.0, hx + 2.0, hy + 1.0, hx + 4.2, hy - 4.0, 'H');
    fillTriangle(grid, hx + 4.0, hy - 4.0, hx + 6.5, hy + 0.5, hx + 7.8, hy - 3.0, 'D');
  } else if (arch === 'sentinel') {
    // ZORO: Crisp short-cropped spiky moss-green hair (natural forward-angled spiky crop, NOT a cactus bowl!)
    fillEllipse(grid, hx, hy - 4.4, 8.0, 3.8, (x, y, nx, ny) => hairShade(nx, ny, 0.12));
    // Low, tight layered spikes hugging the crown
    fillTriangle(grid, hx - 7.2, hy - 4.0, hx - 9.0, hy - 6.5, hx - 3.5, hy - 6.8, 'L');
    fillTriangle(grid, hx - 5.0, hy - 6.5, hx - 4.2, Math.max(5, hy - 9.2), hx - 1.0, hy - 7.2, 'H');
    fillTriangle(grid, hx - 2.0, hy - 7.2, hx + 0.8, Math.max(5, hy - 9.5), hx + 3.8, hy - 6.8, 'H');
    fillTriangle(grid, hx + 2.5, hy - 6.8, hx + 6.0, Math.max(5, hy - 8.8), hx + 7.2, hy - 4.8, 'L');
    fillTriangle(grid, hx + 5.8, hy - 4.8, hx + 9.0, hy - 5.5, hx + 7.5, hy - 2.2, 'M');
    // Short forward-angled bangs
    fillTriangle(grid, hx - 6.8, hy - 3.5, hx - 4.5, hy - 0.8, hx - 2.2, hy - 3.8, 'M');
    fillTriangle(grid, hx - 2.0, hy - 3.8, hx + 0.5, hy - 0.5, hx + 2.8, hy - 3.8, 'L');
    fillTriangle(grid, hx + 2.8, hy - 3.8, hx + 5.5, hy - 0.8, hx + 7.2, hy - 3.0, 'D');
  } else if (arch === 'arctic') {
    // GOJO: Sleek swept-up spiky snow-white hair rising naturally from top edge of the blindfold!
    fillEllipse(grid, hx, hy - 5.6, 8.6, 4.8, (x, y, nx, ny) => hairShade(nx, ny, 0.22));
    // Overlapping layered cool-white / ice-blue spikes (broad bases so zero fork gaps!)
    fillTriangle(grid, hx - 8.0, hy - 3.2, hx - 9.8, Math.max(4, hy - 9.8), hx - 2.0, hy - 7.5, 'L');
    fillTriangle(grid, hx - 6.2, hy - 6.0, hx - 4.5, Math.max(2, hy - 12.5), hx + 0.5, hy - 8.2, 'H');
    fillTriangle(grid, hx - 2.5, hy - 7.2, hx + 0.5, Math.max(2, hy - 13.2), hx + 4.5, hy - 7.5, 'H');
    fillTriangle(grid, hx + 1.5, hy - 7.2, hx + 5.8, Math.max(3, hy - 11.8), hx + 7.8, hy - 4.8, 'L');
    fillTriangle(grid, hx + 5.0, hy - 5.0, hx + 9.4, hy - 7.5, hx + 7.8, hy - 2.5, 'M');
    // Soft white temple wisps framing the sides of the blindfold
    fillTriangle(grid, hx - 8.2, hy - 3.2, hx - 8.2, hy - 0.2, hx - 5.8, hy - 1.5, 'M');
    fillTriangle(grid, hx + 6.0, hy - 3.2, hx + 8.2, hy - 0.2, hx + 6.2, hy - 1.5, 'D');
  } else if (arch === 'watcher') {
    // LEVI: ICONIC SLEEK JET-BLACK UNDERCUT (glossy center-parted curtain bangs + visibly tapered undercut temples!)
    fillEllipse(grid, hx, hy - 4.8, 8.4, 4.2, (x, y, nx, ny) => hairShade(nx, ny, 0.1));
    // Undercut silhouette: fuller glossy crown sweeping slightly outward above ears, shaved/clean temples below!
    fillTriangle(grid, hx - 8.5, hy - 4.5, hx - 9.2, hy + 0.5, hx - 5.5, hy - 1.5, 'D');
    fillTriangle(grid, hx - 5.5, hy - 4.5, hx - 3.2, hy + 0.8, hx - 0.5, hy - 4.2, 'M');
    fillTriangle(grid, hx + 0.8, hy - 4.5, hx + 3.5, hy + 0.8, hx + 6.5, hy - 4.2, 'M');
    fillTriangle(grid, hx + 6, hy - 4.5, hx + 9.2, hy + 0.5, hx + 6.5, hy - 1.5, 'D');
    // Signature glossy anime straight-black sheen band across crown
    drawLine(grid, hx - 5.5, hy - 6.2, hx - 1, hy - 6.2, 'H');
    drawLine(grid, hx + 2, hy - 6.2, hx + 5.5, hy - 6.2, 'L');
  }
}

/* ============================================================================
   ACTIVE HERO RENDERER
   ============================================================================ */

function renderActiveHero(grid, arch, state, frameIdx, lights, pal) {
  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const waveSin = Math.sin(ph);
  const lagSin = Math.sin(ph - 0.85);

  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';
  const isWorking = state === 'working';

  const gy = 44;
  let bobY = 0;
  let leanX = 0;

  if (isWorking) {
    bobY = frameIdx === 1 || frameIdx === 2 || frameIdx === 5 || frameIdx === 6 ? -1 : 0;
  } else if (isWaiting) {
    bobY = 0;
  } else if (isAlert) {
    bobY = frameIdx === 1 || frameIdx === 2 ? -2 : frameIdx === 3 ? -1 : 0;
  } else if (isDone) {
    bobY = frameIdx === 1 || frameIdx === 2 || frameIdx === 5 || frameIdx === 6 ? -2 : 0;
  } else if (isIssue) {
    leanX = frameIdx % 2 === 0 ? -1 : 0;
    bobY = frameIdx % 2 === 0 ? 0 : 1;
  }

  const cx = 24 + leanX;
  const bodyY = gy - 14 + bobY;
  const hx = cx + 0.5;
  const hy = bodyY - 12.5;

  drawBackProps(grid, arch, state, frameIdx, cx, bodyY, hx, hy, gy, waveSin, lagSin, lights, pal);
  drawHeroBodyAndLimbs(grid, arch, state, frameIdx, cx, bodyY, gy, waveSin, lagSin, lights, pal);
  drawHeroHeadAndHair(grid, arch, state, frameIdx, hx, hy, waveSin, lagSin, lights, pal);

  applySelectiveOutline(grid, arch === 'arctic');

  // Crisp post-outline PixelFX sparks & aura motes (drawn AFTER outline so zero chunky black halos!)
  if (arch === 'coordinator' && isWorking) {
    // Rising crisp golden Super Saiyan Ki energy streaks framing Goku symmetrically on frame 0!
    const sp1Y = gy - 12 - ((frameIdx * 3) % 18);
    const sp2Y = gy - 6 - (((frameIdx + 3) * 3) % 20);
    const sp3Y = gy - 4 - (((frameIdx + 5) * 3) % 18);
    // Left rising golden ki streak (3px tall!)
    pxRaw(grid, cx - 14, sp1Y, 'W');
    pxRaw(grid, cx - 14, sp1Y + 1, 'A');
    pxRaw(grid, cx - 14, sp1Y + 2, 'a');
    // Right rising golden ki streak (3px tall!)
    pxRaw(grid, cx + 14, sp2Y, 'W');
    pxRaw(grid, cx + 14, sp2Y + 1, 'A');
    pxRaw(grid, cx + 14, sp2Y + 2, 'a');
    // Lower aura motes
    pxRaw(grid, cx - 11, sp3Y, 'A');
    pxRaw(grid, cx + 11, Math.max(6, sp3Y - 6), 'A');
    lights.push([cx, gy - 4, 10, pal.a, 0.22]);
    lights.push([hx, hy - 8, 8, pal.A, 0.14]);
  } else if (arch === 'alpha' && isWorking) {
    // Crisp Rasengan orbiting cyan chakra motes (no black outline halo!)
    const rx = cx + 13.5;
    const ry = bodyY - 2.5 + Math.sin(frameIdx * Math.PI * 0.5) * 0.6;
    const orbAng = (frameIdx / FRAMES) * Math.PI * 2;
    pxRaw(grid, rx + Math.cos(orbAng) * 5.2, ry + Math.sin(orbAng) * 5.2, 'A');
    pxRaw(grid, rx - Math.cos(orbAng) * 5.0, ry - Math.sin(orbAng) * 5.0, 'W');
  } else if (arch === 'sentinel' && isWorking) {
    // Crisp emerald Santoryu aura glints near Zoro's 3 hilts & scabbards (no black outline halo!)
    const sy = bodyY + 2 + Math.round(waveSin * 1.5);
    pxRaw(grid, cx + 13, sy - 2, 'A');
    pxRaw(grid, cx - 15, bodyY - 2 - Math.round(lagSin * 1.5), 'A');
  } else if (arch === 'arctic' && isWorking) {
    // Crisp cyan + violet Infinity orb orbiting sparkles (no black outline halo!)
    const ox = cx + 12.8;
    const oy = bodyY - 8.5 + Math.sin(frameIdx * Math.PI * 0.5) * 0.7;
    const spA = (frameIdx / FRAMES) * Math.PI * 2;
    pxRaw(grid, ox + Math.cos(spA) * 4.2, oy + Math.sin(spA) * 4.2, 'a');
    pxRaw(grid, ox - Math.cos(spA) * 4.2, oy - Math.sin(spA) * 4.2, 'A');
  } else if (isDone) {
    const sy = bodyY - 11 + (frameIdx % 2);
    pxRaw(grid, cx - 14, sy, 'W');
    pxRaw(grid, cx + 14, sy + 2, 'A');
    lights.push([cx, bodyY - 6, 8, pal.A, 0.15]);
  }
}

/* ============================================================================
   RETIRED HERO RENDERER — Cozy Seated / Dozing Pose Grounded at y = 44
   ============================================================================ */

function renderRetiredHero(grid, arch, frameIdx, lights, pal) {
  const breatheY = frameIdx >= 4 && frameIdx <= 6 ? -0.6 : 0;
  const gy = 44;
  const cx = 23;
  const bodyY = gy - 7.5;
  const hx = cx + 0.5;
  const hy = bodyY - 11.5 + breatheY;

  drawBackProps(grid, arch, 'retired', frameIdx, cx, bodyY, hx, hy, gy, 0, 0, lights, pal);

  // Seated folded legs & boots grounded cleanly at y = 44
  fillEllipse(grid, cx + 5.5, gy - 2.2, 4.2, 2.2, (x, y, nx, ny) => (ny < 0 ? 'T' : 't'));
  fillEllipse(grid, cx + 1.5, gy - 2.0, 3.8, 2.1, (x, y, nx, ny) => (ny < 0 ? 'P' : 'p'));
  if (arch === 'tracker') {
    px(grid, cx + 4, gy - 3, 'W');
  }

  // Seated torso preserving each hero's unmistakable outfit colors!
  fillEllipse(grid, cx - 1, bodyY, 6.0, 5.2, (x, y, nx, ny) => {
    if (arch === 'alpha' && ny < -0.05) return nx < 0 ? 'P' : 'p';
    return ny > 0.35 ? 'V' : nx < 0 ? 'U' : 'u';
  });

  if (arch === 'coordinator') {
    fillTriangle(grid, cx - 3.5, bodyY - 4.5, cx + 2.5, bodyY - 4.5, cx - 0.5, bodyY - 1, 'C'); // Blue undershirt
    fillRect(grid, cx - 6, bodyY + 1.5, cx + 4, bodyY + 3, 'C'); // Blue sash
  } else if (arch === 'alpha') {
    drawLine(grid, cx, bodyY - 4.5, cx, bodyY + 3.5, 'Y'); // White zipper
  } else if (arch === 'sentinel') {
    fillRect(grid, cx - 6, bodyY + 0.5, cx + 4, bodyY + 3.8, (x, y) => (Math.round(y) % 2 === 0 ? 'C' : 'c'));
  } else if (arch === 'tracker') {
    fillRect(grid, cx - 6, bodyY + 1.5, cx + 4, bodyY + 3, 'C');
  } else if (arch === 'hunter') {
    drawLine(grid, cx - 3, bodyY - 4.5, cx, bodyY - 1, 'C');
    drawLine(grid, cx + 2, bodyY - 4.5, cx, bodyY - 1, 'C');
    drawLine(grid, cx - 4, bodyY - 4, cx + 3, bodyY + 2, 'C');
  } else if (arch === 'arctic') {
    px(grid, cx + 1, bodyY - 3, 'Y');
    px(grid, cx + 1, bodyY - 1, 'Y');
  } else if (arch === 'watcher') {
    fillRect(grid, cx - 6, bodyY - 4, cx + 4, bodyY - 1, 'C');
    fillTriangle(grid, cx - 2, bodyY - 4, cx + 2, bodyY - 4, cx, bodyY - 1, 'Y');
  }

  fillCapsule(grid, cx - 5.5, bodyY - 1, cx - 4, bodyY + 3, 1.5, 1.3, arch === 'alpha' ? 'P' : 'u');
  px(grid, cx - 3.5, bodyY + 3.5, 's');

  drawHeroHeadAndHair(grid, arch, 'retired', frameIdx, hx, hy, 0, 0, lights, pal);
  applySelectiveOutline(grid, arch === 'arctic');
}

/* ============================================================================
   SIGNATURE SPECIAL POWERS (12 frames @ 12fps)
   ============================================================================ */

function drawSpecialBodyBase(grid, arch, cx, bodyY, gy, legSpread) {
  // Draw hero legs & torso cleanly in action stance
  if (arch === 'coordinator') {
    fillCapsule(grid, cx - 2.6, bodyY + 6, cx - legSpread, gy - 4, 2.8, 2.5, (x, y, nx) =>
      nx < -0.1 ? 'P' : nx > 0.35 ? 'q' : 'p',
    );
    fillCapsule(grid, cx + 2.6, bodyY + 6, cx + legSpread, gy - 4, 2.7, 2.4, (x, y, nx) => (nx < 0 ? 'p' : 'q'));
    fillRect(grid, cx - legSpread - 2, gy - 4, cx - legSpread + 2, gy, (x, y) =>
      y === gy ? 't' : x <= cx - legSpread ? 'T' : 't',
    );
    fillRect(grid, cx + legSpread - 2, gy - 4, cx + legSpread + 2.5, gy, (x, y) =>
      y === gy ? 't' : x <= cx + legSpread ? 'T' : 't',
    );
    px(grid, cx - legSpread, gy - 3, 'Y');
    px(grid, cx + legSpread, gy - 3, 'Y');
    fillEllipse(grid, cx, bodyY, 6.2, 6.4, (x, y, nx, ny) => (ny > 0.5 ? 'V' : nx < -0.2 ? 'U' : 'u'));
    fillTriangle(grid, cx - 3.6, bodyY - 5.5, cx + 3.6, bodyY - 5.5, cx + 0.5, bodyY - 0.5, (x) =>
      x < cx ? 'C' : 'c',
    );
    fillRect(grid, cx - 5.5, bodyY + 2, cx + 5.5, bodyY + 4, (x, y) => (y === bodyY + 2 ? 'C' : 'c'));
  } else if (arch === 'alpha') {
    fillCapsule(grid, cx - 2.5, bodyY + 6, cx - legSpread, gy - 3, 2.5, 2.1, (x, y, nx) => (nx < 0 ? 'U' : 'u'));
    fillCapsule(grid, cx + 2.5, bodyY + 6, cx + legSpread, gy - 3, 2.4, 2.0, (x, y, nx) => (nx < 0 ? 'u' : 'V'));
    fillRect(grid, cx - legSpread - 2, gy - 3, cx - legSpread + 2, gy, (x, y) => (y < gy ? 'T' : 't'));
    fillRect(grid, cx + legSpread - 2, gy - 3, cx + legSpread + 2.5, gy, (x, y) => (y < gy ? 'T' : 't'));
    fillEllipse(grid, cx, bodyY, 6.0, 6.4, (x, y, nx, ny) =>
      ny < -0.05 ? (nx < -0.15 ? 'P' : 'p') : ny > 0.55 ? 'V' : nx < -0.15 ? 'U' : 'u',
    );
    fillRect(grid, cx - 4.5, bodyY - 6, cx + 4.5, bodyY - 3.5, (x) => (x < cx ? 'P' : 'p'));
    drawLine(grid, cx + 0.5, bodyY - 5.5, cx + 0.5, bodyY + 5, 'Y');
  } else if (arch === 'tracker') {
    fillCapsule(grid, cx - 2.5, bodyY + 5, cx - legSpread + 0.3, gy - 6, 2.6, 2.5, (x, y, nx) => (nx < 0 ? 'P' : 'p'));
    fillCapsule(grid, cx + 2.5, bodyY + 5, cx + legSpread - 0.3, gy - 6, 2.5, 2.4, (x, y, nx) => (nx < 0 ? 'p' : 'q'));
    fillRect(grid, cx - legSpread - 2, gy - 6, cx - legSpread + 2, gy - 5, 'W');
    fillRect(grid, cx + legSpread - 2, gy - 6, cx + legSpread + 2, gy - 5, 'W');
    fillRect(grid, cx - legSpread - 1, gy - 4, cx - legSpread + 1, gy - 2, 'S');
    fillRect(grid, cx + legSpread - 1, gy - 4, cx + legSpread + 1, gy - 2, 's');
    fillRect(grid, cx - legSpread - 2, gy - 1, cx - legSpread + 2, gy, 'T');
    fillRect(grid, cx + legSpread - 2, gy - 1, cx + legSpread + 2.5, gy, 'T');
    fillEllipse(grid, cx, bodyY - 0.5, 5.2, 6.0, (x, y, nx) => (nx < -0.15 ? 'S' : 's'));
    px(grid, cx - 1, bodyY - 3, 'd');
    px(grid, cx + 1, bodyY - 3, 'd');
    px(grid, cx, bodyY - 2, 'd');
    px(grid, cx - 1, bodyY - 1, 'd');
    px(grid, cx + 1, bodyY - 1, 'd');
    fillRect(grid, cx - 6, bodyY - 5, cx - 2.2, bodyY + 2.5, 'U');
    fillRect(grid, cx + 2.2, bodyY - 5, cx + 6, bodyY + 2.5, 'u');
    fillRect(grid, cx - 5.2, bodyY + 2.5, cx + 5.2, bodyY + 4.5, 'C');
  } else if (arch === 'hunter') {
    fillTriangle(grid, cx - 5, bodyY + 4, cx - legSpread - 3.5, gy - 2, cx - 0.5, gy - 2, 'U');
    fillTriangle(grid, cx + 5, bodyY + 4, cx + 0.5, gy - 2, cx + legSpread + 3.5, gy - 2, 'u');
    fillRect(grid, cx - legSpread - 2, gy - 2, cx - legSpread + 2, gy, (x, y) => (y === gy ? 'Z' : 'C'));
    fillRect(grid, cx + legSpread - 2, gy - 2, cx + legSpread + 2.5, gy, (x, y) => (y === gy ? 'Z' : 'C'));
    fillEllipse(grid, cx, bodyY, 6.0, 6.4, (x, y, nx, ny) => (ny > 0.5 ? 'V' : nx < -0.2 ? 'U' : 'u'));
    drawLine(grid, cx - 3.5, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'C');
    drawLine(grid, cx + 3.5, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'C');
    drawLine(grid, cx - 4.5, bodyY - 5, cx + 4.5, bodyY + 3, 'C');
    fillRect(grid, cx - 5.5, bodyY + 2.5, cx + 5.5, bodyY + 4.5, 'C');
  } else if (arch === 'sentinel') {
    fillCapsule(grid, cx - 2.6, bodyY + 6, cx - legSpread, gy - 4, 2.6, 2.3, 'P');
    fillCapsule(grid, cx + 2.6, bodyY + 6, cx + legSpread, gy - 4, 2.5, 2.2, 'p');
    fillRect(grid, cx - legSpread - 2, gy - 4, cx - legSpread + 2, gy, 'T');
    fillRect(grid, cx + legSpread - 2, gy - 4, cx + legSpread + 2.5, gy, 'T');
    fillEllipse(grid, cx, bodyY, 6.2, 6.4, (x, y, nx) => (nx < -0.2 ? 'U' : 'u'));
    drawLine(grid, cx - 3.8, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'D');
    drawLine(grid, cx + 3.8, bodyY - 5.5, cx + 0.5, bodyY - 0.5, 'D');
    fillRect(grid, cx - 6, bodyY + 0.5, cx + 6, bodyY + 5.5, (x, y) => (Math.round(y) % 2 === 0 ? 'C' : 'c'));
  } else if (arch === 'arctic') {
    fillCapsule(grid, cx - 2.3, bodyY + 6, cx - legSpread + 0.5, gy - 3, 2.3, 1.9, 'U');
    fillCapsule(grid, cx + 2.3, bodyY + 6, cx + legSpread - 0.5, gy - 3, 2.2, 1.8, 'P');
    fillRect(grid, cx - legSpread - 1, gy - 2, cx - legSpread + 2.5, gy, 'T');
    fillRect(grid, cx + legSpread - 2, gy - 2, cx + legSpread + 2.5, gy, 'T');
    fillEllipse(grid, cx, bodyY, 5.6, 6.5, (x, y, nx, ny) => (ny > 0.55 ? 'V' : nx < -0.15 ? 'U' : 'u'));
    fillRect(grid, cx - 4.2, bodyY - 7, cx + 4.2, bodyY - 3, 'U');
    px(grid, cx + 2, bodyY - 5, 'Y');
    px(grid, cx + 2, bodyY - 2, 'Y');
  } else if (arch === 'watcher') {
    fillCapsule(grid, cx - 2.4, bodyY + 6, cx - legSpread + 0.2, gy - 5, 2.3, 2.1, 'P');
    fillCapsule(grid, cx + 2.4, bodyY + 6, cx + legSpread - 0.2, gy - 5, 2.2, 2.0, 'p');
    fillRect(grid, cx - legSpread - 2, gy - 5, cx - legSpread + 2, gy, 'T');
    fillRect(grid, cx + legSpread - 2, gy - 5, cx + legSpread + 2.5, gy, 'T');
    fillEllipse(grid, cx, bodyY, 5.6, 6.2, (x, y, nx, ny) => (ny > 0.3 ? 'P' : nx < -0.15 ? 'U' : 'u'));
    fillRect(grid, cx - 6.8, bodyY - 5.5, cx - 3.2, bodyY - 0.5, 'C');
    fillRect(grid, cx + 3.2, bodyY - 5.5, cx + 6.8, bodyY - 0.5, 'c');
    fillTriangle(grid, cx - 2.4, bodyY - 5.8, cx + 2.4, bodyY - 5.8, cx + 0.4, bodyY - 0.5, 'Y');
    fillRect(grid, cx - 5.5, bodyY + 2.5, cx + 5.5, bodyY + 4.0, 'T');
  }
}

function renderSpecialFrame(arch, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, 'working');
  const lights = [];
  const postFx = [];

  const gy = 44;
  let cx = 20;
  let bobY = 0;
  let legSpread = 4.5;

  if (arch === 'arctic') {
    cx = 22;
    bobY = frameIdx >= 5 && frameIdx <= 7 ? -1 : 0;
  } else if (arch === 'hunter') {
    cx = frameIdx >= 4 ? 19 : 21;
    bobY = frameIdx <= 3 ? -1 : frameIdx === 4 || frameIdx === 5 ? 1 : 0;
  } else if (arch === 'coordinator') {
    cx = frameIdx <= 4 ? 16 : 18;
    bobY = frameIdx >= 5 ? 1 : 0;
  } else if (arch === 'alpha') {
    cx = frameIdx <= 4 ? 18 : 22;
    bobY = frameIdx >= 5 && frameIdx <= 7 ? -1 : 0;
  } else if (arch === 'sentinel') {
    cx = 24;
    bobY = frameIdx >= 4 ? -2 : 0;
  } else if (arch === 'tracker') {
    cx = frameIdx <= 3 ? 17 : 21;
    bobY = frameIdx <= 3 ? 2 : -1;
  } else if (arch === 'watcher') {
    cx = 24;
    const leap = frameIdx >= 3 && frameIdx <= 9 ? -Math.round(Math.sin(((frameIdx - 3) / 6) * Math.PI) * 5) : 0;
    bobY = leap;
  }

  const bodyY = gy - 14 + bobY;
  const hx = cx + 0.5;
  const hy = bodyY - 12.5;

  if (arch === 'watcher' || arch === 'alpha') {
    drawBackProps(grid, arch, 'working', frameIdx % 8, cx, bodyY, hx, hy, gy, Math.sin(frameIdx * 0.9), Math.cos(frameIdx * 0.9), lights, pal);
  }

  drawSpecialBodyBase(grid, arch, cx, bodyY, gy, legSpread);

  // Bespoke arm poses + postFx power choreography per hero!
  if (arch === 'arctic') {
    // GOJO — "Hollow Purple" (12 frames): Crimson Red (left) + Azure Blue (right) converge -> Hollow Purple sphere + shockwave!
    if (frameIdx <= 4) {
      const t = frameIdx / 4;
      const spread = Math.round((1 - t) * 9 + 2);
      fillCapsule(grid, cx - 5, bodyY - 2, cx - 6 - spread * 0.5, bodyY - 5, 1.5, 1.3, 'U');
      fillEllipse(grid, cx - 6 - spread * 0.5, bodyY - 5.5, 1.4, 1.4, 'S');
      fillCapsule(grid, cx + 5, bodyY - 2, cx + 6 + spread * 0.5, bodyY - 5, 1.5, 1.3, 'u');
      fillEllipse(grid, cx + 6 + spread * 0.5, bodyY - 5.5, 1.4, 1.4, 'S');

      const rx = cx - spread - 3;
      const bx = cx + spread + 4;
      const oy = bodyY - 7;
      postFx.push((p) => {
        p.disc(rx, oy, 3.2, hex('#ef4444'), (d) => 1 - d * 0.5);
        p.px(rx, oy, hex('#ffffff'));
        p.disc(bx, oy, 3.2, hex('#38bdf8'), (d) => 1 - d * 0.5);
        p.px(bx, oy, hex('#ffffff'));
        p.glow(rx, oy, 5.5, hex('#ef4444'), 0.35);
        p.glow(bx, oy, 5.5, hex('#38bdf8'), 0.35);
      });
    } else {
      // Thrust forward & Hollow Purple explosion!
      fillCapsule(grid, cx - 5, bodyY - 2, cx + 3, bodyY - 3, 1.5, 1.3, 'U');
      fillCapsule(grid, cx + 5, bodyY - 2, cx + 10, bodyY - 4, 1.5, 1.3, 'u');
      fillEllipse(grid, cx + 10.5, bodyY - 4.5, 1.5, 1.5, 'S');
      const k = (frameIdx - 5) / 6;
      const px0 = cx + 14;
      const py0 = bodyY - 5;
      const rad = frameIdx === 5 ? 7.0 : 6.2 + Math.sin(k * Math.PI) * 2.2;
      postFx.push((p) => {
        p.disc(px0, py0, rad + 3.0, hex('#7e22ce'), (d) => (1 - d) * 0.7);
        p.disc(px0, py0, rad, hex('#a855f7'), (d) => 1 - d * 0.25);
        p.disc(px0, py0, rad * 0.55, hex('#f5d0fe'), 0.98);
        p.px(px0, py0, hex('#ffffff'));
        // Crisp shockwave ring + crackling violet-white lightning arcs
        const ringR = rad + 2.5 + k * 4.5;
        for (let a = 0; a < 16; a += 1) {
          const ang = (a / 16) * Math.PI * 2 + frameIdx * 0.6;
          p.px(Math.round(px0 + Math.cos(ang) * ringR), Math.round(py0 + Math.sin(ang) * ringR), a % 2 === 0 ? hex('#ffffff') : hex('#e879f9'));
        }
        p.glow(px0, py0, rad + 7, hex('#a855f7'), 0.6);
      });
    }
  } else if (arch === 'hunter') {
    // ICHIGO — "Getsuga Tenshou" (12 frames): Raises Zangetsu overhead clearly (0-3) -> slashes down releasing crescent wave (4-11)!
    if (frameIdx <= 3) {
      // Raised Zangetsu cleanly out to upper-left/overhead
      fillCapsule(grid, cx - 4, bodyY - 2, cx - 8, bodyY - 9, 1.7, 1.5, 'U');
      fillEllipse(grid, cx - 8, bodyY - 10, 1.6, 1.6, 'S');
      fillTriangle(grid, cx - 8, bodyY - 10, cx - 17, hy - 10, cx - 14, hy - 14, 'U');
      fillTriangle(grid, cx - 8, bodyY - 10, cx - 14, hy - 14, cx - 6, hy - 12, 'u');
      drawLine(grid, cx - 8, bodyY - 10, cx - 17, hy - 10, 'K');
      postFx.push((p) => {
        p.glow(cx - 11, hy - 10, 7, hex('#38bdf8'), 0.28 + frameIdx * 0.09);
        p.px(cx - 14 + frameIdx, hy - 13, hex('#ef4444'));
        p.px(cx - 11, hy - 14 + frameIdx, hex('#38bdf8'));
      });
    } else {
      // Slash forward & massive blazing Getsuga Tenshou crescent wave!
      fillCapsule(grid, cx + 4, bodyY - 1, cx + 10, bodyY + 3, 1.7, 1.4, 'U');
      fillEllipse(grid, cx + 10.5, bodyY + 3.5, 1.5, 1.5, 'S');
      drawLine(grid, cx + 10, bodyY + 3, cx + 17, bodyY + 8, 'K');
      const k = (frameIdx - 4) / 7;
      const wx = cx + 12 + k * 14;
      const wy = bodyY - 2;
      postFx.push((p) => {
        for (let dy = -15; dy <= 15; dy += 1) {
          const curve = -Math.pow(dy / 15, 2) * 6;
          const xBase = Math.round(wx + curve);
          const yPos = Math.round(wy + dy);
          p.px(xBase - 3, yPos, hex('#1e1b4b'));
          p.px(xBase - 2, yPos, Math.abs(dy) % 2 === 0 ? hex('#ef4444') : hex('#0284c7'));
          p.px(xBase - 1, yPos, hex('#38bdf8'));
          p.px(xBase, yPos, hex('#7dd3fc'));
          if (Math.abs(dy) < 11) p.px(xBase + 1, yPos, hex('#ffffff'));
        }
        p.glow(wx, wy, 11, hex('#38bdf8'), 0.52);
        p.px(wx - 4, wy - 10, hex('#ef4444'));
        p.px(wx - 5, wy + 9, hex('#38bdf8'));
      });
    }
  } else if (arch === 'coordinator') {
    // GOKU — "Kamehameha" (12 frames): Cupped hands at hip charging cyan Ki orb (0-4) -> blazing beam (5-11)!
    if (frameIdx <= 4) {
      fillCapsule(grid, cx - 4, bodyY - 1, cx - 7, bodyY + 2, 1.6, 1.4, 'S');
      fillCapsule(grid, cx + 4, bodyY - 1, cx - 4, bodyY + 3, 1.6, 1.4, 'S');
      fillEllipse(grid, cx - 6, bodyY + 2.5, 1.7, 1.7, 'S');
      const r = 2.2 + (frameIdx / 4) * 2.6;
      postFx.push((p) => {
        p.disc(cx - 6, bodyY + 2, r + 1.5, hex('#0284c7'), 0.75);
        p.disc(cx - 6, bodyY + 2, r * 0.7, hex('#ffffff'), 1.0);
        p.glow(cx - 6, bodyY + 2, r + 4, hex('#38bdf8'), 0.48);
        p.px(cx - 10, bodyY - 6 - frameIdx, hex('#fde047'));
        p.px(cx + 8, bodyY - 4 - frameIdx, hex('#fde047'));
      });
    } else {
      fillCapsule(grid, cx - 4, bodyY - 2, cx + 8, bodyY - 1, 1.6, 1.4, 'S');
      fillCapsule(grid, cx + 4, bodyY - 2, cx + 9, bodyY + 1, 1.6, 1.4, 'S');
      fillEllipse(grid, cx + 9.5, bodyY, 1.8, 1.8, 'S');
      const k = (frameIdx - 5) / 6;
      const bx = cx + 11;
      const by = bodyY;
      const beamLen = Math.min(20, 9 + k * 13);
      postFx.push((p) => {
        for (let dy = -7; dy <= 7; dy += 1) {
          if (Math.abs(dy) >= 4) p.px(bx + 1, by + dy, hex('#38bdf8'));
          if (Math.abs(dy) >= 5) p.px(bx + 6, by + dy, hex('#7dd3fc'));
        }
        for (let dx = 0; dx <= beamLen; dx += 1) {
          const halfH = dx > beamLen - 3 ? 5.5 : 3.8;
          for (let dy = -Math.ceil(halfH); dy <= Math.ceil(halfH); dy += 1) {
            const ady = Math.abs(dy);
            if (ady <= 1.3) p.px(bx + dx, by + dy, hex('#ffffff'));
            else if (ady <= 2.8) p.px(bx + dx, by + dy, hex('#7dd3fc'));
            else p.px(bx + dx, by + dy, hex('#0284c7'));
          }
        }
        p.glow(bx + beamLen * 0.5, by, 11, hex('#38bdf8'), 0.56);
      });
    }
  } else if (arch === 'alpha') {
    // NARUTO — "Rasengan" (12 frames): Spiraling cyan sphere -> lunges forward into swirling wind vortex!
    fillCapsule(grid, cx - 5, bodyY - 2, cx - 8, bodyY + 2, 1.7, 1.4, 'P');
    fillCapsule(grid, cx + 5, bodyY - 1, cx + 11, bodyY, 1.7, 1.4, 'U');
    fillEllipse(grid, cx + 11.5, bodyY, 1.6, 1.6, 'S');
    const rx = cx + 14;
    const ry = bodyY - 1;
    const k = frameIdx / 11;
    const rad = frameIdx <= 4 ? 2.5 + k * 3 : 5.2 + Math.sin((frameIdx - 4) * 0.8) * 1.8;
    postFx.push((p) => {
      p.disc(rx, ry, rad + 1.8, hex('#0ea5e9'), (d) => 0.9 - d * 0.4);
      p.disc(rx, ry, rad * 0.55, hex('#ffffff'), 1.0);
      // Swirling wind-vortex arcs around Rasengan
      for (let a = 0; a < 3; a += 1) {
        const baseA = (a / 3) * Math.PI * 2 + frameIdx * 0.9;
        for (let s = 0; s < 4; s += 1) {
          const ang = baseA + s * 0.25;
          const rr = rad + 1.5 + (frameIdx >= 5 ? 2.0 : 0);
          p.px(Math.round(rx + Math.cos(ang) * rr), Math.round(ry + Math.sin(ang) * rr), s === 0 ? hex('#ffffff') : hex('#7dd3fc'));
        }
      }
      p.glow(rx, ry, rad + 5, hex('#38bdf8'), 0.54);
    });
  } else if (arch === 'sentinel') {
    // ZORO — "Santoryu Tatsumaki" (12 frames): Crosses twin blades + mouth blade (0-3) -> emerald dragon whirlwind arcs (4-11)!
    if (frameIdx <= 3) {
      fillCapsule(grid, cx - 5, bodyY - 1, cx - 9, bodyY - 2, 1.6, 1.4, 'U');
      fillCapsule(grid, cx + 5, bodyY - 1, cx + 9, bodyY - 2, 1.6, 1.4, 'u');
      postFx.push((p) => {
        // Draw crossed twin katana blades cleanly in front of chest + mouth blade!
        for (let i = -7; i <= 7; i += 1) {
          p.px(cx + i, bodyY - 3 - Math.round(i * 0.7), hex('#f8fafc'));
          p.px(cx + i, bodyY - 3 + Math.round(i * 0.7), hex('#f8fafc'));
        }
        for (let i = 2; i <= 11; i += 1) {
          p.px(cx + i, hy + 3, hex('#f8fafc'));
        }
        p.glow(cx, bodyY - 3, 6, hex('#10b981'), 0.28 + frameIdx * 0.08);
      });
    } else {
      fillCapsule(grid, cx - 5, bodyY - 2, cx - 10, bodyY, 1.6, 1.4, 'U');
      fillCapsule(grid, cx + 5, bodyY - 2, cx + 10, bodyY, 1.6, 1.4, 'u');
      const rot = frameIdx * 1.1;
      postFx.push((p) => {
        // Bold sweeping emerald-green & white-green crescent whirlwind arcs!
        for (let ring = 0; ring < 4; ring += 1) {
          const ry = gy - 4 - ring * 8;
          const rx = 10 + ring * 2.5;
          const baseA = rot + ring * 1.4;
          for (let s = 0; s < 10; s += 1) {
            const ang = baseA + s * 0.24;
            const px0 = Math.round(cx + Math.cos(ang) * rx);
            const py0 = Math.round(ry + Math.sin(ang) * 3.2);
            const col = s < 3 ? hex('#ffffff') : s < 7 ? hex('#4ade80') : hex('#10b981');
            p.px(px0, py0, col);
            p.px(px0, py0 - 1, col);
          }
        }
        p.glow(cx, bodyY - 4, 13, hex('#10b981'), 0.5);
      });
    }
  } else if (arch === 'tracker') {
    // LUFFY — "Gear 2 Red Hawk" (12 frames): Crouches with Gear 2 steam (0-3) -> flaming crimson-gold punch (4-11)!
    if (frameIdx <= 3) {
      fillCapsule(grid, cx - 5, bodyY - 1, cx - 9, bodyY + 2, 1.6, 1.4, 'S');
      fillCapsule(grid, cx + 5, bodyY - 1, cx - 2, bodyY + 1, 1.6, 1.4, 'S');
      postFx.push((p) => {
        p.disc(cx - 5, bodyY - 6 - frameIdx, 2.5, hex('#fbcfe8'), 0.6);
        p.disc(cx + 5, bodyY - 5 - frameIdx, 2.5, hex('#ffffff'), 0.55);
        p.glow(cx - 2, bodyY + 1, 4, hex('#ef4444'), 0.38);
      });
    } else {
      fillCapsule(grid, cx - 5, bodyY - 1, cx - 8, bodyY + 2, 1.6, 1.4, 'S');
      fillCapsule(grid, cx + 5, bodyY - 2, cx + 15, bodyY - 2, 1.6, 1.5, 'S');
      fillEllipse(grid, cx + 16, bodyY - 2, 2.2, 2.0, 'S');
      const fx0 = cx + 17;
      const fy0 = bodyY - 2;
      postFx.push((p) => {
        // Trailing crimson-orange flame wake along arm + blazing impact burst!
        for (let dx = -10; dx <= 0; dx += 1) {
          const jitter = ((dx + frameIdx) % 2 === 0 ? -1 : 1) * 2;
          p.px(fx0 + dx, fy0 + jitter, hex('#ef4444'));
          p.px(fx0 + dx, fy0 - jitter, hex('#f97316'));
        }
        p.disc(fx0, fy0, 5.5, hex('#ef4444'), (d) => 1 - d * 0.35);
        p.disc(fx0, fy0, 3.2, hex('#fde047'), 0.98);
        p.px(fx0 + 4, fy0, hex('#ffffff'));
        p.px(fx0 + 2, fy0 - 4, hex('#ffffff'));
        p.px(fx0 + 2, fy0 + 4, hex('#ffffff'));
        p.glow(fx0, fy0, 9, hex('#ef4444'), 0.6);
      });
    }
  } else if (arch === 'watcher') {
    // LEVI — "ODM Spin Slash" (12 frames): Coils with ODM gas (0-2) -> blistering 360° silver-cyan blade slash arcs (3-11)!
    fillCapsule(grid, cx - 5, bodyY - 1, cx - 9, bodyY + 1, 1.5, 1.3, 'C');
    fillCapsule(grid, cx + 5, bodyY - 1, cx + 9, bodyY + 1, 1.5, 1.3, 'c');
    if (frameIdx <= 2) {
      postFx.push((p) => {
        p.disc(cx - 7, bodyY + 4, 2.5 + frameIdx * 0.6, hex('#e2e8f0'), 0.65);
        p.disc(cx + 7, bodyY + 4, 2.5 + frameIdx * 0.6, hex('#e2e8f0'), 0.65);
      });
    } else {
      const rot = frameIdx * 1.4;
      postFx.push((p) => {
        // 3 sweeping circular blade slash arcs around Levi!
        for (let arc = 0; arc < 3; arc += 1) {
          const baseA = rot + (arc / 3) * Math.PI * 2;
          const r = 13 + (arc % 2) * 2;
          for (let s = 0; s < 11; s += 1) {
            const ang = baseA + s * 0.16;
            const sx = Math.round(cx + Math.cos(ang) * r);
            const sy = Math.round(bodyY - 2 + Math.sin(ang) * (r * 0.55));
            const col = s < 4 ? hex('#ffffff') : s < 8 ? hex('#38bdf8') : hex('#22c55e');
            p.px(sx, sy, col);
            p.px(sx, sy + 1, col);
          }
        }
        p.glow(cx, bodyY - 2, 12, hex('#22c55e'), 0.45);
      });
    }
  }

  drawHeroHeadAndHair(grid, arch, 'working', 0, hx, hy, 0, 0, lights, pal);
  applySelectiveOutline(grid, arch === 'arctic');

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

  for (const fn of postFx) fn(p);
  for (const [lx, ly, lr, lcol, lk] of lights) {
    p.glow(lx, ly, lr, lcol, Math.min(0.32, lk));
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

/* ============================================================================
   FRAME RENDERING, STRIP PACKING & 448x252 MARKETPLACE SHOWCASE BANNER
   ============================================================================ */

function renderCharacterFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  if (state === 'retired') {
    renderRetiredHero(grid, arch, frameIdx, lights, pal);
  } else {
    renderActiveHero(grid, arch, state, frameIdx, lights, pal);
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
      p.glow(lx, ly, lr, lcol, Math.min(0.30, lk));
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

function buildMarketplaceBanner(renderedMap) {
  const BW = 448;
  const BH = 252;
  const out = new Uint8ClampedArray(BW * BH * 4);

  for (let y = 0; y < BH; y += 1) {
    const t = y / (BH - 1);
    const br = Math.round(13 + (21 - 13) * t);
    const bg = Math.round(18 + (28 - 18) * t);
    const bb = Math.round(32 + (46 - 32) * t);
    for (let x = 0; x < BW; x += 1) {
      const dx = (x - BW * 0.5) / (BW * 0.55);
      const dy = (y - BH * 0.42) / (BH * 0.65);
      const spot = Math.max(0, 1 - (dx * dx + dy * dy)) * 12;
      const o = (y * BW + x) * 4;
      out[o] = Math.min(255, Math.round(br + spot * 0.65));
      out[o + 1] = Math.min(255, Math.round(bg + spot * 0.8));
      out[o + 2] = Math.min(255, Math.round(bb + spot * 1.15));
      out[o + 3] = 255;
    }
  }

  const drawFloorShadow = (cx, cy, rx, ry) => {
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(BH - 1, Math.ceil(cy + ry)); y += 1) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(BW - 1, Math.ceil(cx + rx)); x += 1) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const d2 = nx * nx + ny * ny;
        if (d2 < 1) {
          const a = (1 - d2) * 0.46;
          const o = (y * BW + x) * 4;
          out[o] = Math.round(out[o] * (1 - a) + 4 * a);
          out[o + 1] = Math.round(out[o + 1] * (1 - a) + 6 * a);
          out[o + 2] = Math.round(out[o + 2] * (1 - a) + 12 * a);
        }
      }
    }
  };

  const blit2x = (src, dstX, dstY) => {
    const zoom = 2;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const si = (y * W + x) * 4;
        const a = src[si + 3] / 255;
        if (a <= 0) continue;
        for (let zy = 0; zy < zoom; zy += 1) {
          const pyPos = dstY + y * zoom + zy;
          if (pyPos < 0 || pyPos >= BH) continue;
          for (let zx = 0; zx < zoom; zx += 1) {
            const pxPos = dstX + x * zoom + zx;
            if (pxPos < 0 || pxPos >= BW) continue;
            const di = (pyPos * BW + pxPos) * 4;
            out[di] = Math.round(src[si] * a + out[di] * (1 - a));
            out[di + 1] = Math.round(src[si + 1] * a + out[di + 1] * (1 - a));
            out[di + 2] = Math.round(src[si + 2] * a + out[di + 2] * (1 - a));
            out[di + 3] = 255;
          }
        }
      }
    }
  };

  const topRow = [
    { arch: 'coordinator', x: 14, y: 18 },
    { arch: 'alpha', x: 122, y: 18 },
    { arch: 'tracker', x: 230, y: 18 },
    { arch: 'hunter', x: 338, y: 18 },
  ];
  const botRow = [
    { arch: 'sentinel', x: 58, y: 136 },
    { arch: 'arctic', x: 176, y: 136 },
    { arch: 'watcher', x: 294, y: 136 },
  ];

  for (const item of [...topRow, ...botRow]) {
    drawFloorShadow(item.x + 48, item.y + 90, 26, 7);
    blit2x(renderedMap[`${item.arch}:working`][0], item.x, item.y);
  }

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
  const rowH = 164;
  const sheetW = ARCHETYPES.length * 112 + 24;
  const sheetH = rowH * 2;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let y = 0; y < sheetH; y += 1) {
    const isLight = y >= rowH;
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
    const bx = 14 + idx * 112;
    blitScaled(src, bx, 10, 96);
    blitScaled(src, bx + 4, 110, 48);
    blitScaled(src, bx + 60, 122, 32);
    blitScaled(src, bx, rowH + 10, 96);
    blitScaled(src, bx + 4, rowH + 110, 48);
    blitScaled(src, bx + 60, rowH + 122, 32);
  });
  return encodePNG(sheetW, sheetH, out);
}

function buildPowersPreviewSheet(specialMap) {
  const keyFrames = [0, 2, 4, 6, 8, 10];
  const cols = keyFrames.length;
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
    out[o] = 11;
    out[o + 1] = 15;
    out[o + 2] = 24;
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
    keyFrames.forEach((fIdx, cIdx) => {
      blit(frames[fIdx], cIdx, rIdx);
    });
  });

  return encodePNG(sheetW, sheetH, out);
}

/* ============================================================================
   BAKE ALL 42 BASE STRIPS + 7 SPECIAL STRIPS + character-pack.json + preview.png + QA SHEETS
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
      frames.push(renderCharacterFrame(arch, state, f));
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
    spFrames.push(renderSpecialFrame(arch, f));
  }
  specialMap[arch] = spFrames;
  const spPng = packHorizontalStrip(spFrames, W, H);
  const spFilename = `${arch}-special.png`;
  fs.writeFileSync(path.join(SPRITES_DIR, spFilename), spPng);
  totalBytes += spPng.length;
  spritesManifest[arch].special = `sprites/${spFilename}`;
}

const auraResult = bakePackAuras('anime-legends', PACK_DIR);

const packManifest = {
  schemaVersion: 1,
  id: 'anime-legends',
  name: 'Anime Legends',
  version: '1.2.0',
  description: '7 iconic shonen anime heroes sculpted in 48x48 animated PixelFX.',
  author: 'Kite Studio',
  minKiteVersion: '0.1.128',
  category: 'anime',
  tags: ['anime', 'shonen', 'heroes', '48px'],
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
    swatches: ['#f59e0b', '#ef4444', '#38bdf8', '#10b981'],
  },
};

fs.writeFileSync(MANIFEST_JSON, `${JSON.stringify(packManifest, null, 2)}\n`, 'utf-8');

const bannerPng = buildMarketplaceBanner(renderedMap);
fs.writeFileSync(BANNER_PREVIEW, bannerPng);

fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [11, 15, 24]));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247]));
fs.writeFileSync(PREVIEW_POWERS, buildPowersPreviewSheet(specialMap));

console.log(
  `Baked Anime Legends (${ARCHETYPES.length * STATES.length} base strips + ${ARCHETYPES.length} special strips + ${auraResult.fileCount} aura strips): ${(totalBytes / 1024).toFixed(1)} KB sprites + ${(auraResult.totalBytes / 1024).toFixed(1)} KB auras + ${(bannerPng.length / 1024).toFixed(1)} KB banner.`,
);
console.log(`Manifest -> ${MANIFEST_JSON}`);
console.log(`Banner   -> ${BANNER_PREVIEW}`);
console.log(`QA       -> ${PREVIEW_DARK}, ${PREVIEW_LIGHT}, ${PREVIEW_POWERS}`);
