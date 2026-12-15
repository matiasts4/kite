#!/usr/bin/env node
/**
 * Kite "Astro Bots V4" — Studio-Grade 48x48 3/4 Companion Robots baked with pixelfx.
 *
 * Downloadable Marketplace Character Pack (`template-packs/characters/bots/`):
 * 7 Distinct Sci-Fi Bot Archetypes x 6 States x 8 Frames @ 8fps (384x48 strips):
 * - coordinator: V-Fin Commander (Cobalt Chassis · Gold V-Fin)
 * - alpha: Twin-Ear Unit (Silver-White Alloy · Amber Visor)
 * - tracker: Radar Drone (Pearl Hull · Dual Antenna & Hover)
 * - hunter: Carbon Striker (Obsidian & Copper · Violet Optics)
 * - sentinel: Heavy Bastion (Armored Olive-Steel · Emerald Core)
 * - arctic: Cryo Explorer (Glacier Dome Helmet · Jetpack)
 * - watcher: Halo Telemetry (Slate Chassis · Floating Gold Halo)
 *
 * Outputs:
 * - template-packs/characters/bots/sprites/<arch>-<state>.png (42 strips, 384x48)
 * - template-packs/characters/bots/character-pack.json (schemaVersion 1)
 * - template-packs/characters/bots/preview.png (448x252 exact 16:9 showcase at 2x)
 * - .kite/scratch/pixelfx-proto/bots-v4-{dark,light,sizes}.png
 *
 * Usage: node scripts/pixelfx/bake-kite-bots.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bakePackAuras } from './lib/character-auras.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');
const PACK_DIR = path.join(REPO_ROOT, 'template-packs/characters/bots');
const SPRITES_DIR = path.join(PACK_DIR, 'sprites');
const MANIFEST_JSON = path.join(PACK_DIR, 'character-pack.json');
const BANNER_PREVIEW = path.join(PACK_DIR, 'preview.png');
const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/bots-v4-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/bots-v4-light.png');
const PREVIEW_SIZES = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/bots-v4-sizes.png');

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
    label: 'V-Fin Commander',
    subtitle: 'Cobalt Chassis · Gold V-Fin',
    power: { name: 'Ion Pulse', accent: '#38bdf8' },
  },
  alpha: {
    label: 'Twin-Ear Unit',
    subtitle: 'Silver-White Alloy · Amber Visor',
    power: { name: 'Plasma Overdrive', accent: '#f59e0b' },
  },
  tracker: {
    label: 'Radar Drone',
    subtitle: 'Pearl Hull · Dual Antenna & Hover',
    power: { name: 'Hyper-Scan', accent: '#22d3ee' },
  },
  hunter: {
    label: 'Carbon Striker',
    subtitle: 'Obsidian & Copper · Violet Optics',
    power: { name: 'Glitch EMP', accent: '#a855f7' },
  },
  sentinel: {
    label: 'Heavy Bastion',
    subtitle: 'Armored Olive-Steel · Emerald Core',
    power: { name: 'Aegis Matrix', accent: '#10b981' },
  },
  arctic: {
    label: 'Cryo Explorer',
    subtitle: 'Glacier Dome Helmet · Jetpack',
    power: { name: 'Cryo Vent', accent: '#60a5fa' },
  },
  watcher: {
    label: 'Halo Telemetry',
    subtitle: 'Slate Chassis · Floating Gold Halo',
    power: { name: 'Orbital Ping', accent: '#818cf8' },
  },
};

const BOT_SPECS = {
  coordinator: {
    // V-Fin Commander: heroic cobalt-navy metallic chassis, gleaming royal gold V-fin crest, cyan optics & hover jet
    pal: {
      O: '#050917',
      o: '#1f3363',
      H: '#cfe5ff',
      L: '#6392e3',
      M: '#32539e',
      D: '#1b3066',
      X: '#0d193a',
      Y: '#fff4ad', // bright warm gold specular
      C: '#ffd24c', // rich royal gold
      c: '#ad650b', // deep gold shadow
      A: '#38ecff',
      a: '#097fa8',
      V: '#060c1a',
      v: '#29497a',
      u: '#122240',
      E: '#45f4ff',
      e: '#0b8cc2',
      F: '#6ef4ff',
      f: '#1c88ff',
    },
    floorGlow: [56, 232, 255],
    propulsion: 'hover',
    headShape: 'commander',
    crestStyle: 'vfin',
    bodyStyle: 'commander',
    visorStyle: 'sleek',
    eyeStyle: 'hero',
  },
  alpha: {
    // Twin-Ear Unit: sleek silver-white titanium humanoid android, tall twin receiver ears, amber eyes & chest core
    pal: {
      O: '#0d1424',
      o: '#3c4c69',
      H: '#ffffff',
      L: '#dee8f7',
      M: '#9fb0c9',
      D: '#5d6e87',
      X: '#2b354a',
      Y: '#fff1a8',
      C: '#ffc13b',
      c: '#b36107',
      A: '#ffba2e',
      a: '#a85305',
      V: '#090e1a',
      v: '#2d3d59',
      u: '#152033',
      E: '#ffcb47',
      e: '#c46808',
      F: '#ffe073',
      f: '#e07a0b',
    },
    floorGlow: [255, 193, 59],
    propulsion: 'legs',
    headShape: 'vanguard',
    crestStyle: 'twin_ears',
    bodyStyle: 'vanguard',
    visorStyle: 'wide',
    eyeStyle: 'rounded',
  },
  tracker: {
    // Radar Drone: aerodynamic pearl-hull hover drone, concave telemetry dish & dual antennas, twin cyan thrusters
    pal: {
      O: '#0b1424',
      o: '#365070',
      H: '#ffffff',
      L: '#d9ecfa',
      M: '#93b5d1',
      D: '#527391',
      X: '#25394f',
      Y: '#c7fbff',
      C: '#2beeff',
      c: '#0a7f9e',
      A: '#42f5ff',
      a: '#0887ad',
      V: '#060d1a',
      v: '#234469',
      u: '#102238',
      E: '#38f5ff',
      e: '#098cb5',
      F: '#75f9ff',
      f: '#0ea5e9',
    },
    floorGlow: [43, 238, 255],
    propulsion: 'pods',
    headShape: 'aero',
    crestStyle: 'radar',
    bodyStyle: 'drone',
    visorStyle: 'scanner',
    eyeStyle: 'scanner',
  },
  hunter: {
    // Carbon Striker: angular obsidian & burnt-copper stealth striker, jagged blade ears, fierce violet optics
    pal: {
      O: '#05040a',
      o: '#3f3559',
      H: '#bfb5de',
      L: '#726894',
      M: '#3e3759',
      D: '#221e36',
      X: '#100d1c',
      Y: '#ffd09e', // bright copper specular
      C: '#f7883b', // rich burnt copper
      c: '#9c3e0d', // deep copper shadow
      A: '#d18cff',
      a: '#7132d6',
      V: '#070510',
      v: '#322354',
      u: '#18102b',
      E: '#e0a3ff',
      e: '#843deb',
      F: '#ff964d',
      f: '#b83f10',
    },
    floorGlow: [186, 104, 255],
    propulsion: 'angular_hover',
    headShape: 'angular',
    crestStyle: 'blades',
    bodyStyle: 'striker',
    visorStyle: 'slit',
    eyeStyle: 'angled',
  },
  sentinel: {
    // Heavy Bastion: wide-pauldron armored olive-steel mech, sleek emerald visor bar, emerald power core, heavy boots
    pal: {
      O: '#060b07',
      o: '#2f4534',
      H: '#cde0c5',
      L: '#87a17d',
      M: '#53694e',
      D: '#30402f',
      X: '#182419',
      Y: '#b8ffdc',
      C: '#38f0a0',
      c: '#0c7a4d',
      A: '#32f5a2',
      a: '#0b8a57',
      V: '#060e0b',
      v: '#1e4234',
      u: '#0e211b',
      E: '#47fcac',
      e: '#0c915c',
      F: '#75fcbd',
      f: '#10b981',
    },
    floorGlow: [56, 240, 160],
    propulsion: 'heavy_legs',
    headShape: 'bastion',
    crestStyle: 'ridge',
    bodyStyle: 'broad',
    visorStyle: 'bar',
    eyeStyle: 'bar',
  },
  arctic: {
    // Cryo Explorer: adorable glacier-white astronaut dome helmet, dark glossy bubble visor, blue cryo jetpack
    pal: {
      O: '#0d1a33',
      o: '#3c5a8a',
      H: '#ffffff',
      L: '#ebf5ff',
      M: '#b8d5f2',
      D: '#749cc7',
      X: '#3b5b85',
      Y: '#c4f0ff',
      C: '#42bfff',
      c: '#1862d9',
      A: '#3dd4ff',
      a: '#146bd1',
      V: '#071024',
      v: '#345c96',
      u: '#122545',
      E: '#57dfff',
      e: '#1976e0',
      F: '#99ebff',
      f: '#2e90ff',
    },
    floorGlow: [66, 191, 255],
    propulsion: 'explorer_boots',
    headShape: 'dome',
    crestStyle: 'comms',
    bodyStyle: 'explorer',
    visorStyle: 'bubble',
    eyeStyle: 'cute',
  },
  watcher: {
    // Halo Telemetry: slate-indigo hovering sentinel, floating golden astrolabe halo, moon-gold lens optics
    pal: {
      O: '#070917',
      o: '#334069',
      H: '#dfe8ff',
      L: '#8599c7',
      M: '#475682',
      D: '#273254',
      X: '#13182e',
      Y: '#fff4b3', // gleaming astrolabe gold specular
      C: '#ffd159',
      c: '#9e5d0e',
      A: '#ffc23d',
      a: '#a65d08',
      V: '#070a17',
      v: '#293661',
      u: '#121830',
      E: '#ffcf4d',
      e: '#bd650a',
      F: '#ffe38a',
      f: '#d97706',
    },
    floorGlow: [255, 209, 89],
    propulsion: 'orb_hover',
    headShape: 'orb',
    crestStyle: 'halo',
    bodyStyle: 'orbital',
    visorStyle: 'rounded',
    eyeStyle: 'lenses',
  },
};

const STATE_MODIFIERS = {
  working: { eyeHex: null, eyeDeep: null, glowHex: null, dim: 1.0, glowK: 0.24 },
  waiting: { eyeHex: '#a8bad1', eyeDeep: '#526580', glowHex: '#768ca8', dim: 0.93, glowK: 0.08 },
  needs_you: { eyeHex: '#ffd54a', eyeDeep: '#d97706', glowHex: '#fbbf24', dim: 1.0, glowK: 0.34 },
  done: { eyeHex: '#47f7b0', eyeDeep: '#059669', glowHex: '#34f5a8', dim: 1.0, glowK: 0.30 },
  issue: { eyeHex: '#ff5272', eyeDeep: '#be123c', glowHex: '#fb7185', dim: 0.95, glowK: 0.32 },
  retired: { eyeHex: '#596a82', eyeDeep: '#334155', glowHex: '#475569', dim: 0.72, glowK: 0.0 },
};

function adjustColor(hexStr, dimFactor, isRetired) {
  if (dimFactor >= 0.99 && !isRetired) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (isRetired) {
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.42 + l * 0.58) * dimFactor);
    g = Math.round((g * 0.44 + l * 0.56) * dimFactor);
    b = Math.round((b * 0.54 + l * 0.46) * Math.min(1, dimFactor + 0.08));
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
  const spec = BOT_SPECS[arch];
  const mod = STATE_MODIFIERS[state];
  const isRetired = state === 'retired';
  const out = {};
  for (const [k, v] of Object.entries(spec.pal)) {
    if (k === 'V' || k === 'v' || k === 'u') {
      out[k] = hex(v);
    } else if (k === 'O' || k === 'o') {
      out[k] = adjustColor(v, isRetired ? 0.85 : 1.0, false);
    } else {
      out[k] = adjustColor(v, mod.dim, isRetired);
    }
  }
  if (mod.eyeHex) out.E = adjustColor(mod.eyeHex, isRetired ? 0.78 : 1.0, isRetired);
  if (mod.eyeDeep) out.e = adjustColor(mod.eyeDeep, isRetired ? 0.78 : 1.0, isRetired);
  out.W = isRetired ? adjustColor('#94a3b8', 0.72, true) : hex('#ffffff');
  out.G = adjustColor(mod.glowHex ?? spec.pal.E, isRetired ? 0.4 : 0.9, isRetired);
  out.S = hex('#ffb703'); // High-contrast amber-gold alert/sparkle (readable on light & dark!)
  out.s = hex('#9e5406'); // Deep amber outline/shadow for badges
  out.K = hex('#2ee69b'); // Joyful emerald sparkle accent
  out.k = hex('#047857'); // Deep emerald sparkle shadow (readable on light theme!)
  out.Z = hex('#38e8ff'); // Electric cyan spark
  out.z = hex('#086c99'); // Deep cyan spark shadow
  out.R = hex('#ff4268'); // Alert / malfunction crimson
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

function fillRoundRect(grid, cx, cy, hw, hh, r, fn) {
  const x0 = Math.max(0, Math.floor(cx - hw - 0.5));
  const x1 = Math.min(W - 1, Math.ceil(cx + hw + 0.5));
  const y0 = Math.max(0, Math.floor(cy - hh - 0.5));
  const y1 = Math.min(H - 1, Math.ceil(cy + hh + 0.5));
  const ix = Math.max(0.5, hw - r);
  const iy = Math.max(0.5, hh - r);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = Math.max(0, Math.abs(x - cx) - ix);
      const dy = Math.max(0, Math.abs(y - cy) - iy);
      if (dx * dx + dy * dy <= r * r) {
        const nx = (x - cx) / hw;
        const ny = (y - cy) / hh;
        const ch = typeof fn === 'function' ? fn(x, y, nx, ny) : fn;
        if (ch !== null && ch !== undefined) grid[y][x] = ch;
      }
    }
  }
}

function fillTrapezoid(grid, cx, yTop, yBot, hwTop, hwBot, fn) {
  const y0 = Math.max(0, Math.floor(yTop));
  const y1 = Math.min(H - 1, Math.ceil(yBot));
  const spanY = Math.max(1, yBot - yTop);
  for (let y = y0; y <= y1; y += 1) {
    const v = Math.min(1, Math.max(0, (y - yTop) / spanY));
    const hw = hwTop + (hwBot - hwTop) * v;
    const x0 = Math.max(0, Math.floor(cx - hw));
    const x1 = Math.min(W - 1, Math.ceil(cx + hw));
    for (let x = x0; x <= x1; x += 1) {
      const nx = hw > 0.01 ? (x - cx) / hw : 0;
      const ny = v * 2 - 1;
      const ch = typeof fn === 'function' ? fn(x, y, nx, ny, v) : fn;
      if (ch !== null && ch !== undefined) grid[y][x] = ch;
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

// Pure plasma flame & sparkle pixels skip dark outer ink so flames stay luminous
const NO_OUTLINE_FX = new Set(['F', 'f', 'K', 'k', 'Z', 'z', 'R']);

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

      const neighbors = [up, dn, lf, rt].filter(Boolean);
      if (neighbors.every((ch) => NO_OUTLINE_FX.has(ch))) continue;

      const isTopLit =
        !up &&
        !lf &&
        (dn === 'H' ||
          rt === 'H' ||
          dn === 'L' ||
          rt === 'L' ||
          dn === 'Y' ||
          rt === 'Y' ||
          dn === 'C' ||
          rt === 'C');
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function metalShade(nx, ny, bias = 0) {
  // Crisp 5-tone 16-bit metallic shading: top-left key light + subtle bottom-right bounce rim
  const v = -nx * 0.56 - ny * 0.72 + bias;
  if (v > 0.62) return 'H';
  if (v > 0.14) return 'L';
  if (v > -0.34) return 'M';
  if (v > -0.78) return 'D';
  if (nx > 0.65 && ny > 0.25 && ny < 0.72) return 'D';
  return 'X';
}

/* ============================================================================
   CRESTS, ANTENNAS, HALOS & HEADGEAR (48x48)
   ============================================================================ */

function drawCrest(grid, spec, hx, hy, state, frameIdx, lights, pal) {
  const isIssue = state === 'issue';
  const isAlert = state === 'needs_you';
  const isWorking = state === 'working';
  const isDone = state === 'done';
  const isRetired = state === 'retired';
  const bend = isIssue ? 1.2 : 0;
  const beaconHot =
    (isAlert && frameIdx % 2 === 0) ||
    (isWorking && (frameIdx === 3 || frameIdx === 4)) ||
    (isDone && frameIdx % 4 < 2);

  if (spec.crestStyle === 'vfin') {
    // V-Fin Commander: Heroic sculpted gleaming royal-gold V-fin + central crest jewel
    const baseY = hy - 5.0 + (isIssue ? 0.6 : 0);
    // Crown ridge mohawk behind V-fin
    fillRoundRect(grid, hx - 0.5, hy - 6.6, 2.2, 1.8, 0.8, (x, y, nx, ny) =>
      ny < 0 ? 'H' : 'M',
    );
    // Sweeping Left & Right Gold V-Fin wings (pure gleaming gold Y/C/c!)
    fillCapsule(
      grid,
      hx + 0.6,
      baseY - 0.4,
      hx - 8.2,
      baseY - 6.0 + (isIssue ? 2.4 : 0),
      1.4,
      0.7,
      (x, y, nx, ny, d, u) => (u > 0.62 && ny <= 0 ? 'Y' : ny < 0.15 ? 'C' : 'c'),
    );
    fillCapsule(
      grid,
      hx + 2.5,
      baseY - 0.4,
      hx + 9.4,
      baseY - 5.4 + (isIssue ? 1.4 : 0),
      1.4,
      0.7,
      (x, y, nx, ny, d, u) => (u > 0.62 && ny <= 0 ? 'Y' : ny < 0.15 ? 'C' : 'c'),
    );
    // Central commander forehead gold housing + cyan diamond jewel
    fillRoundRect(grid, hx + 1.5, baseY - 0.2, 1.6, 1.5, 0.6, (x, y, nx, ny) =>
      ny < 0 ? 'Y' : 'c',
    );
    px(grid, hx + 1.5, baseY - 0.3, beaconHot ? 'W' : 'A');
    if (!isRetired && beaconHot) lights.push([hx + 1.5, baseY - 0.3, 3.2, pal.C, 0.24]);
    return;
  }

  if (spec.crestStyle === 'twin_ears') {
    // Twin-Ear Unit: Tall sculpted silver-white humanoid receiver ears with gleaming amber-gold tips
    const droopL = isIssue ? 2.5 : isRetired ? 1.2 : 0;
    const droopR = isIssue ? 1.2 : isRetired ? 1.0 : 0;
    const earBounce = isDone && (frameIdx === 2 || frameIdx === 3) ? -0.6 : 0;
    // Left (near) tall receiver ear
    fillCapsule(
      grid,
      hx - 5.4,
      hy - 4.8,
      hx - 6.6 + bend,
      hy - 12.4 + droopL + earBounce,
      1.75,
      0.85,
      (x, y, nx, ny, d, u) => {
        if (u > 0.74) return beaconHot ? 'Y' : 'C';
        if (u > 0.58) return 'c';
        return nx < 0 ? 'H' : 'L';
      },
    );
    fillRoundRect(grid, hx - 5.5, hy - 4.8, 1.9, 1.2, 0.5, 'D');

    // Right (far) tall receiver ear
    fillCapsule(
      grid,
      hx + 5.2,
      hy - 4.8,
      hx + 6.0 + bend,
      hy - 11.6 + droopR + earBounce,
      1.55,
      0.75,
      (x, y, nx, ny, d, u) => {
        if (u > 0.74) return beaconHot ? 'Y' : 'C';
        if (u > 0.58) return 'c';
        return nx < 0 ? 'L' : 'D';
      },
    );
    fillRoundRect(grid, hx + 5.4, hy - 4.8, 1.5, 1.1, 0.5, 'X');
    if (!isRetired && beaconHot) {
      lights.push([hx - 6.4, hy - 12.2 + droopL, 2.8, pal.C, 0.22]);
    }
    return;
  }

  if (spec.crestStyle === 'radar') {
    // Radar Drone: Distinct left parabolic dish (clean air gap) + swept dual dorsal antennas on right
    const sweep = isWorking ? Math.sin((frameIdx / FRAMES) * Math.PI * 2) * 1.2 : 0;
    // Left angled parabolic dish strut extending cleanly outward
    fillCapsule(grid, hx - 6.0, hy - 4.0, hx - 8.6, hy - 7.0 + bend, 0.9, 0.65, 'D');
    // Concave curved parabolic dish arc tilted up-left
    const dx = hx - 9.4;
    const dy = hy - 8.2 + bend;
    px(grid, dx - 1, dy - 2, 'H');
    px(grid, dx - 2, dy - 1, 'L');
    px(grid, dx - 2, dy, 'D');
    px(grid, dx - 1, dy + 1, 'D');
    px(grid, dx, dy + 2, 'M');
    px(grid, dx + 1, dy + 2, 'L');
    // Concave dish inner reflector + cyan feed horn pointing up-right
    px(grid, dx - 1, dy, 'L');
    px(grid, dx, dy + 1, 'L');
    px(grid, dx, dy - 1, 'C');
    px(grid, dx + 1, dy - 2, beaconHot ? 'W' : 'C');

    // Dual swept-back dorsal antennas positioned right of center for crisp separation from dish
    fillCapsule(
      grid,
      hx + 1.4,
      hy - 5.8,
      hx + 0.6 + sweep * 0.5,
      hy - 11.8 + bend,
      0.85,
      0.5,
      (x, y, nx, ny, d, u) => (u > 0.72 ? (beaconHot ? 'W' : 'C') : 'L'),
    );
    fillCapsule(
      grid,
      hx + 4.4,
      hy - 5.4,
      hx + 6.6 + sweep * 0.7,
      hy - 10.6 + bend,
      0.8,
      0.5,
      (x, y, nx, ny, d, u) => (u > 0.72 ? 'C' : 'M'),
    );
    if (!isRetired && beaconHot) {
      lights.push([hx + 0.6 + sweep * 0.5, hy - 11.8 + bend, 3.0, pal.E, 0.24]);
    }
    return;
  }

  if (spec.crestStyle === 'blades') {
    // Carbon Striker: Sleek tapered stealth crown ridge + sharp swept-back twin blade ears with copper edge
    fillTriangle(
      grid,
      hx - 2.5,
      hy - 5.6,
      hx + 0.5,
      hy - 8.2,
      hx + 3.5,
      hy - 5.6,
      (x, y, w0, w1) => (w1 > 0.55 ? 'H' : 'M'),
    );
    fillTriangle(
      grid,
      hx - 5.4,
      hy - 3.0,
      hx - 10.8 + bend,
      hy - 12.6 + bend,
      hx - 2.0,
      hy - 5.8,
      (x, y, w0, w1, w2) => {
        if (w1 > 0.66) return 'Y';
        if (w2 < 0.22 && w1 > 0.18) return 'C'; // bold burnt-copper leading edge
        if (w1 > 0.28) return 'L';
        return 'D';
      },
    );
    fillTriangle(
      grid,
      hx + 4.4,
      hy - 3.6,
      hx + 8.8 + bend,
      hy - 11.6 + bend,
      hx + 2.0,
      hy - 5.8,
      (x, y, w0, w1, w2) => {
        if (w1 > 0.65) return 'C';
        if (w2 < 0.22 && w1 > 0.22) return 'c';
        return 'D';
      },
    );
    // Forehead angular copper chevron
    px(grid, hx + 1, hy - 5, 'Y');
    px(grid, hx + 2, hy - 5, 'C');
    px(grid, hx + 1, hy - 4, 'c');
    return;
  }

  if (spec.crestStyle === 'ridge') {
    // Heavy Bastion: Heavy bolted flat-topped armored sensor ridge + emerald beacon mast
    fillRoundRect(grid, hx + 0.2, hy - 6.8, 5.6, 1.9, 0.9, (x, y, nx, ny) => {
      if (ny < -0.22) return 'H';
      if (Math.abs(nx) < 0.36 && ny > 0.08) return 'C';
      return 'M';
    });
    // Left heavy armored ear comm-mast
    fillRoundRect(grid, hx - 8.0, hy - 1.4, 1.6, 3.0, 0.7, (x, y, nx, ny) =>
      ny < 0 ? 'L' : 'D',
    );
    px(grid, hx - 8, hy - 5 + bend, 'L');
    px(grid, hx - 8, hy - 6 + bend, 'L');
    px(grid, hx - 8, hy - 7 + bend, 'M');
    px(grid, hx - 8, hy - 8 + bend, beaconHot ? 'W' : 'C');
    if (!isRetired && beaconHot) lights.push([hx - 8, hy - 8 + bend, 2.8, pal.C, 0.24]);
    return;
  }

  if (spec.crestStyle === 'comms') {
    // Cryo Explorer: Cute glacier-blue space-suit ear-comms pods + cleanly separated upright antenna
    fillEllipse(grid, hx - 8.4, hy + 0.2, 2.1, 3.2, (x, y, nx, ny) =>
      ny < -0.2 ? 'C' : ny < 0.4 ? 'c' : 'X',
    );
    px(grid, hx - 8.5, hy - 0.6, 'H');
    fillEllipse(grid, hx + 7.6, hy + 0.2, 1.4, 2.6, 'c');
    // Crisp upright space-comms antenna rising cleanly outside left dome curve with glowing orb tip
    px(grid, hx - 9, hy - 3, 'L');
    px(grid, hx - 9, hy - 4, 'L');
    px(grid, hx - 9 + Math.round(bend * 0.5), hy - 5, 'M');
    px(grid, hx - 9 + Math.round(bend), hy - 6, 'L');
    px(grid, hx - 9 + Math.round(bend), hy - 7, 'L');
    fillEllipse(grid, hx - 9.0 + bend, hy - 8.6, 1.35, 1.35, (x, y, nx, ny) =>
      beaconHot ? 'W' : ny < 0 ? 'Y' : 'C',
    );
    if (!isRetired && beaconHot) lights.push([hx - 9.0 + bend, hy - 8.6, 3.0, pal.C, 0.26]);
    return;
  }

  if (spec.crestStyle === 'halo') {
    // Halo Telemetry: Floating gleaming golden astrolabe ring above crown with orbiting telemetry pips
    const bob = isWorking ? Math.sin((frameIdx / FRAMES) * Math.PI * 2) * 0.8 : 0;
    const haloY = hy - 9.8 + bob + (isRetired ? 2.4 : 0) + bend;
    const rx = 8.4;
    const ry = 2.0;
    for (let deg = 0; deg < 360; deg += 7) {
      const rad = (deg * Math.PI) / 180;
      const x = hx + Math.cos(rad) * rx;
      const y = haloY + Math.sin(rad) * ry;
      const isFront = Math.sin(rad) >= 0;
      const ch = isRetired ? 'c' : isFront ? (Math.cos(rad) < -0.15 ? 'Y' : 'C') : 'c';
      px(grid, x, y, ch);
      if (isFront) px(grid, x, y + 0.6, 'c');
    }
    if (!isRetired) {
      const orbitA = (frameIdx / FRAMES) * Math.PI * 2;
      const ox = hx + Math.cos(orbitA) * (rx + 0.4);
      const oy = haloY + Math.sin(orbitA) * ry;
      px(grid, ox, oy, 'W');
      px(grid, ox, oy - 1, 'Y');
      lights.push([ox, oy, 2.8, pal.C, 0.24]);
    }
    if (!isRetired && beaconHot) lights.push([hx, haloY, 3.6, pal.C, 0.2]);
  }
}

/* ============================================================================
   GLOSSY DARK VISOR & SUPER-READABLE LED EYES (48x48)
   ============================================================================ */

function drawVisorAndEyes(grid, spec, hx, hy, state, frameIdx, lights, pal) {
  const isBlink = state === 'working' && frameIdx === 6;
  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';
  const isRetired = state === 'retired';

  const vx = hx + 1.6;
  const vy = hy + (spec.visorStyle === 'slit' ? 0.4 : spec.visorStyle === 'bubble' ? 0.6 : 0.5);
  const vHw =
    spec.visorStyle === 'bubble'
      ? 6.4
      : spec.visorStyle === 'scanner'
        ? 6.2
        : spec.visorStyle === 'bar'
          ? 6.2
          : 5.8;
  const vHh =
    spec.visorStyle === 'slit'
      ? 2.8
      : spec.visorStyle === 'bubble'
        ? 4.7
        : spec.visorStyle === 'bar'
          ? 3.4
          : 4.0;
  const vRad =
    spec.visorStyle === 'bubble'
      ? 3.6
      : spec.visorStyle === 'slit'
        ? 1.2
        : spec.visorStyle === 'bar'
          ? 1.4
          : 2.5;

  // Recessed metallic visor bezel rim
  fillRoundRect(grid, vx, vy, vHw + 0.8, vHh + 0.7, vRad + 0.5, (x, y, nx, ny) =>
    ny < 0 ? 'X' : 'D',
  );

  // Glossy dark glass visor cavity + crisp upper-left reflection + lower-right tint
  fillRoundRect(grid, vx, vy, vHw, vHh, vRad, (x, y, nx, ny) => {
    if (spec.visorStyle === 'bubble' && nx < -0.2 && ny < -0.25 && nx + ny > -1.35) return 'v';
    if (nx < -0.28 && ny < -0.32 && nx + ny > -1.32) return 'v';
    if (nx > 0.45 && ny > 0.45) return 'u';
    return 'V';
  });

  if (isRetired) {
    px(grid, vx - 2, vy + 1, 'e');
    px(grid, vx - 1, vy + 1, 'e');
    px(grid, vx + 2, vy + 1, 'e');
    px(grid, vx + 3, vy + 1, 'e');
    return;
  }

  const nearX = Math.round(vx - 2.2);
  const farX = Math.round(vx + 2.6);
  const ey = Math.round(vy);

  // Waiting or Blink: crisp horizontal ─ ─ standby bars
  if (isWaiting || isBlink) {
    for (let dx = -1; dx <= 1; dx += 1) {
      px(grid, nearX + dx, ey, 'E');
      px(grid, nearX + dx, ey + 1, 'e');
    }
    for (let dx = -1; dx <= 1; dx += 1) {
      px(grid, farX + dx, ey, 'E');
      px(grid, farX + dx, ey + 1, 'e');
    }
    if (isWaiting) lights.push([vx, ey, 3.0, pal.E, 0.10]);
    return;
  }

  // Done: super bright joyful glowing emerald ^ ^ happy arches
  if (isDone) {
    px(grid, nearX - 2, ey + 1, 'e');
    px(grid, nearX - 1, ey, 'E');
    px(grid, nearX, ey - 1, 'W');
    px(grid, nearX + 1, ey, 'W');
    px(grid, nearX + 2, ey + 1, 'e');

    px(grid, farX - 1, ey + 1, 'e');
    px(grid, farX, ey - 1, 'W');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX + 2, ey + 1, 'e');
    lights.push([vx, ey, 4.6, pal.E, 0.30]);
    return;
  }

  // Issue: crisp glowing crimson x x malfunction eyes
  if (isIssue) {
    const hot = frameIdx % 2 === 0;
    const drawX = (cx0, isFar) => {
      px(grid, cx0 - 1, ey - 1, hot ? 'E' : 'e');
      px(grid, cx0 + 1, ey - 1, hot ? 'E' : 'e');
      px(grid, cx0, ey, hot && !isFar ? 'W' : 'E');
      px(grid, cx0 - 1, ey + 1, 'e');
      px(grid, cx0 + 1, ey + 1, 'e');
    };
    drawX(nearX, false);
    drawX(farX, true);
    lights.push([vx, ey, 4.6, pal.E, hot ? 0.34 : 0.2]);
    return;
  }

  // Needs You: wide glowing amber alert eyes
  if (isAlert) {
    const pulse = frameIdx % 4 < 2;
    px(grid, nearX - 1, ey - 1, 'W');
    px(grid, nearX, ey - 1, 'E');
    px(grid, nearX + 1, ey - 1, 'E');
    px(grid, nearX - 1, ey, 'E');
    px(grid, nearX, ey, 'W');
    px(grid, nearX + 1, ey, 'E');
    px(grid, nearX - 1, ey + 1, 'e');
    px(grid, nearX, ey + 1, 'e');
    px(grid, nearX + 1, ey + 1, 'e');

    px(grid, farX - 1, ey - 1, 'W');
    px(grid, farX, ey - 1, 'E');
    px(grid, farX - 1, ey, 'E');
    px(grid, farX, ey, 'E');
    px(grid, farX - 1, ey + 1, 'e');
    px(grid, farX, ey + 1, 'e');
    lights.push([vx, ey, 4.8, pal.E, pulse ? 0.36 : 0.24]);
    return;
  }

  // Working: Archetype-signature LED optics
  const glint = frameIdx === 2 || frameIdx === 3;

  if (spec.eyeStyle === 'bar') {
    // Heavy Bastion: Sleek 2px-tall emerald tactical visor bar inside dark glass cavity
    const xMin = nearX - 2;
    const xMax = farX + 2;
    const span = xMax - xMin + 1;
    const ping = frameIdx < 4 ? frameIdx : 7 - frameIdx;
    const scanX = xMin + Math.round((ping / 3) * (span - 2));
    for (let x = xMin; x <= xMax; x += 1) {
      const isHot = x === scanX || x === scanX + 1;
      px(grid, x, ey, isHot ? 'W' : 'E');
      px(grid, x, ey + 1, isHot ? 'E' : 'e');
    }
    lights.push([scanX + 0.5, ey, 4.0, pal.E, 0.28]);
    return;
  }

  if (spec.eyeStyle === 'scanner') {
    // Radar Drone: Sweeping high-tech cyan scanner cluster + twin telemetry pips
    const sweep = Math.round(Math.sin((frameIdx / FRAMES) * Math.PI * 2) * 1.6);
    const sx = nearX + sweep;
    px(grid, sx - 1, ey - 1, 'E');
    px(grid, sx, ey - 1, 'W');
    px(grid, sx + 1, ey - 1, 'E');
    px(grid, sx - 1, ey, 'E');
    px(grid, sx, ey, 'E');
    px(grid, sx + 1, ey, 'e');
    px(grid, sx, ey + 1, 'e');

    px(grid, farX + Math.round(sweep * 0.4), ey - 1, 'W');
    px(grid, farX + Math.round(sweep * 0.4), ey, 'E');
    px(grid, farX + Math.round(sweep * 0.4) + 1, ey, 'e');
    lights.push([sx, ey, 3.8, pal.E, 0.28]);
    return;
  }

  if (spec.eyeStyle === 'angled') {
    // Carbon Striker: Fierce predatory angled electric-violet striker optics
    px(grid, nearX - 2, ey - 1, 'E');
    px(grid, nearX - 1, ey - 1, 'W');
    px(grid, nearX - 1, ey, 'E');
    px(grid, nearX, ey, glint ? 'W' : 'E');
    px(grid, nearX + 1, ey + 1, 'e');

    px(grid, farX - 1, ey + 1, 'e');
    px(grid, farX, ey, glint ? 'W' : 'E');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX + 1, ey - 1, 'W');
    px(grid, farX + 2, ey - 1, 'E');
    lights.push([vx, ey, 4.0, pal.E, 0.30]);
    return;
  }

  if (spec.eyeStyle === 'lenses') {
    // Halo Telemetry: Twin moon-gold circular reticle lenses
    const drawLens = (lx, isFar) => {
      px(grid, lx, ey - 1, 'W');
      px(grid, lx + 1, ey - 1, 'E');
      px(grid, lx - 1, ey, 'E');
      px(grid, lx, ey, glint && !isFar ? 'W' : 'E');
      px(grid, lx + 1, ey, 'e');
      px(grid, lx, ey + 1, 'e');
    };
    drawLens(nearX, false);
    drawLens(farX, true);
    lights.push([vx, ey, 4.0, pal.E, glint ? 0.32 : 0.24]);
    return;
  }

  if (spec.eyeStyle === 'cute') {
    // Cryo Explorer: Big adorable glossy cyan Astro-Bot LED eyes
    px(grid, nearX - 1, ey - 1, 'W');
    px(grid, nearX, ey - 1, glint ? 'W' : 'E');
    px(grid, nearX - 1, ey, 'E');
    px(grid, nearX, ey, 'E');
    px(grid, nearX + 1, ey, 'E');
    px(grid, nearX - 1, ey + 1, 'e');
    px(grid, nearX, ey + 1, 'E');
    px(grid, nearX + 1, ey + 1, 'e');

    px(grid, farX, ey - 1, 'W');
    px(grid, farX + 1, ey - 1, 'E');
    px(grid, farX, ey, 'E');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX, ey + 1, 'e');
    px(grid, farX + 1, ey + 1, 'e');
    lights.push([vx, ey, 4.2, pal.E, glint ? 0.32 : 0.24]);
    return;
  }

  // Hero / Rounded (Commander & Twin-Ear Unit): Crisp expressive 2x3 heroic LED eyes
  px(grid, nearX - 1, ey - 1, 'W');
  px(grid, nearX, ey - 1, glint ? 'W' : 'E');
  px(grid, nearX + 1, ey - 1, 'E');
  px(grid, nearX - 1, ey, 'E');
  px(grid, nearX, ey, 'E');
  px(grid, nearX + 1, ey, 'e');
  px(grid, nearX, ey + 1, 'e');

  px(grid, farX, ey - 1, 'W');
  px(grid, farX + 1, ey - 1, 'E');
  px(grid, farX, ey, 'E');
  px(grid, farX + 1, ey, 'e');
  px(grid, farX, ey + 1, 'e');
  lights.push([vx, ey, 4.0, pal.E, glint ? 0.32 : 0.24]);
}

/* ============================================================================
   THRUSTER JETS & STATE VFX
   ============================================================================ */

function drawThrusterFlame(grid, tx, ty, state, frameIdx, lights, pal, scale = 1.0) {
  if (state === 'retired') return;
  if (state === 'issue' && (frameIdx === 1 || frameIdx === 5)) {
    px(grid, tx, ty, 'f');
    return;
  }
  const flicker = frameIdx % 2 === 0 ? 1 : 0;
  const baseLen =
    state === 'waiting'
      ? 2
      : state === 'needs_you' || state === 'done'
        ? 5 + flicker
        : 4 + flicker;
  const len = Math.max(2, Math.round(baseLen * scale));
  for (let dy = 0; dy < len; dy += 1) {
    const ch = dy === 0 ? 'W' : dy <= Math.floor(len * 0.45) ? 'F' : 'f';
    px(grid, tx, ty + dy, ch);
    if (dy < len - 1 && scale >= 0.85) {
      px(grid, tx - 1, ty + dy, dy === 0 ? 'F' : 'f');
      px(grid, tx + 1, ty + dy, dy === 0 ? 'F' : 'f');
    }
    if (dy === 0 && scale >= 1.1) {
      px(grid, tx - 2, ty, 'f');
      px(grid, tx + 2, ty, 'f');
    }
  }
  lights.push([tx, ty + 1.5, 4.2 * scale, pal.F, state === 'waiting' ? 0.14 : 0.30]);
}

function drawStateFX(grid, cx, hx, hy, baseBodyY, state, frameIdx, lights, pal) {
  if (state === 'done') {
    // Crisp high-contrast emerald + gold celebration sparkles (visible on frame 0 too!)
    const phase = frameIdx % 4;
    if (phase === 0 || phase === 1 || phase === 2) {
      const sx1 = Math.max(4, Math.round(hx - 13));
      const sy1 = Math.max(4, Math.round(hy - 5 - (phase === 1 ? 1 : 0)));
      px(grid, sx1, sy1, 'W');
      px(grid, sx1 - 1, sy1, 'K');
      px(grid, sx1 + 1, sy1, 'K');
      px(grid, sx1, sy1 - 1, 'k');
      px(grid, sx1, sy1 + 1, 'k');
      lights.push([sx1, sy1, 3.0, pal.K, 0.28]);
    }
    if (phase === 0 || phase === 2 || phase === 3) {
      const sx2 = Math.min(W - 4, Math.round(hx + 13));
      const sy2 = Math.max(4, Math.round(hy - 3 - (phase === 2 ? 1 : 0)));
      px(grid, sx2, sy2, 'W');
      px(grid, sx2 - 1, sy2, 'S');
      px(grid, sx2 + 1, sy2, 'S');
      px(grid, sx2, sy2 - 1, 's');
      px(grid, sx2, sy2 + 1, 's');
      lights.push([sx2, sy2, 2.8, pal.S, 0.24]);
    }
    return;
  }

  if (state === 'issue') {
    // Jagged high-contrast electric malfunction sparks cracking off chassis
    if (frameIdx === 0 || frameIdx === 2 || frameIdx === 5) {
      const side = frameIdx === 2 ? 1 : -1;
      const sx = Math.round(hx + side * 11);
      const sy = Math.round(hy - 2 + (frameIdx === 5 ? 6 : 0));
      px(grid, sx, sy, 'W');
      px(grid, sx + side, sy - 1, 'Z');
      px(grid, sx + side * 2, sy - 2, 'z');
      px(grid, sx - side, sy + 1, 'R');
      px(grid, sx, sy + 1, 'z');
      lights.push([sx, sy, 3.6, pal.Z, 0.30]);
    }
    if (frameIdx === 3 || frameIdx === 6) {
      const sx = Math.round(cx + 11);
      const sy = Math.round(baseBodyY - 1);
      px(grid, sx, sy, 'W');
      px(grid, sx + 1, sy - 1, 'R');
      px(grid, sx + 2, sy, 'Z');
      px(grid, sx + 2, sy + 1, 'z');
      lights.push([sx, sy, 3.0, pal.R, 0.28]);
    }
    return;
  }

  if (state === 'needs_you') {
    // Crisp dark-outlined amber alert "!" badge (high contrast on BOTH Light & Dark themes!)
    if (frameIdx % 4 < 3) {
      const ax = Math.min(W - 4, Math.round(hx + 12));
      const ay = Math.max(5, Math.round(hy - 6 - (frameIdx % 2)));
      px(grid, ax, ay - 2, 'S');
      px(grid, ax, ay - 1, 'S');
      px(grid, ax, ay, 's');
      px(grid, ax, ay + 2, 'S');
      // Add subtle side highlight pixel so outline wraps it cleanly as a crisp exclamation badge
      px(grid, ax + 1, ay - 2, 's');
      px(grid, ax + 1, ay - 1, 's');
      lights.push([ax, ay, 3.4, pal.S, 0.30]);
    }
  }
}

/* ============================================================================
   MAIN ASTRO BOT 48x48 RENDERER (7 Archetypes x 6 States x 8 Frames)
   ============================================================================ */

function renderAstroBotFrame(arch, state, frameIdx, postFx = null) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const spec = BOT_SPECS[arch];
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const isWorking = state === 'working';
  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';
  const isRetired = state === 'retired';

  const isLegged =
    spec.propulsion === 'legs' ||
    spec.propulsion === 'heavy_legs' ||
    spec.propulsion === 'explorer_boots';

  let bobY = 0;
  if (isRetired) {
    bobY = 5.5;
  } else if (isAlert) {
    bobY = frameIdx === 1 || frameIdx === 2 ? -2.8 : frameIdx === 3 ? -1.2 : 0;
  } else if (isDone) {
    bobY = frameIdx === 0 || frameIdx === 4 ? -1.8 : frameIdx === 2 || frameIdx === 6 ? -2.6 : -0.4;
  } else if (isWaiting) {
    bobY = isLegged ? 0.6 : Math.round(Math.sin(ph) * 0.7) + 1.2;
  } else if (isWorking) {
    bobY = isLegged
      ? frameIdx >= 3 && frameIdx <= 6
        ? -0.7
        : 0
      : Math.round(Math.sin(ph) * 1.3);
  } else if (isIssue) {
    bobY = 1.2;
  }

  const glitchX = isIssue && (frameIdx === 1 || frameIdx === 5) ? (frameIdx === 1 ? -1.2 : 1.2) : 0;
  const cx = 23.5 + glitchX;
  const gy = 43.0;
  const droneOffset = spec.propulsion === 'pods' || spec.propulsion === 'orb_hover' ? 1.8 : 0;
  const baseBodyY = isRetired
    ? gy - 9.2
    : isLegged
      ? gy - 14.5 + bobY
      : gy - 15.8 + droneOffset + bobY;

  // --- LAYER 1: BACKPACK / SIDE THRUSTER PODS / ORBITAL WINGS ---
  if (spec.propulsion === 'pods') {
    // Radar Drone: Sculpted twin outboard aerodynamic thruster pods with longer cyan plumes
    const podTilt = isWorking ? Math.sin(ph) * 0.5 : 0;
    fillEllipse(grid, cx - 8.6, baseBodyY + 0.8 + podTilt, 2.8, 4.2, (x, y, nx, ny) =>
      ny > 0.55 ? 'X' : metalShade(nx, ny, -0.04),
    );
    px(grid, cx - 8.6, baseBodyY - 1.2 + podTilt, 'C');
    px(grid, cx - 8.6, baseBodyY - 0.2 + podTilt, 'c');

    fillEllipse(grid, cx + 8.2, baseBodyY + 0.6 - podTilt, 2.3, 3.6, (x, y, nx, ny) =>
      ny > 0.55 ? 'X' : metalShade(nx, ny, -0.22),
    );
    drawThrusterFlame(grid, cx - 8.6, baseBodyY + 5.2 + podTilt, state, frameIdx, lights, pal, 1.15);
    drawThrusterFlame(
      grid,
      cx + 8.0,
      baseBodyY + 4.6 - podTilt,
      state,
      (frameIdx + 2) % FRAMES,
      lights,
      pal,
      1.05,
    );
  } else if (spec.propulsion === 'explorer_boots') {
    // Cryo Explorer: Chunky glacier-blue astronaut jetpack with metallic nozzle & cryo vent
    const packY = isRetired ? baseBodyY - 0.2 : baseBodyY - 1.4;
    fillRoundRect(grid, cx - 7.8, packY, 3.4, 5.4, 1.5, (x, y, nx, ny) => {
      if (nx < -0.22 && ny < -0.32) return 'H';
      if (ny < 0.25) return 'C';
      return 'c';
    });
    fillRoundRect(grid, cx - 7.8, packY + 0.5, 3.2, 0.8, 0.4, 'L');
    fillRoundRect(grid, cx - 7.8, packY + 5.2, 1.8, 0.8, 0.4, 'X');
    if (!isRetired && !isWaiting && (isAlert || isDone || frameIdx % 4 < 2)) {
      drawThrusterFlame(grid, cx - 7.8, packY + 6.2, state, frameIdx, lights, pal, 0.72);
    }
  } else if (spec.propulsion === 'orb_hover') {
    // Halo Telemetry: Sleek slate-silver hovering stabilizer fins with subtle gold tip
    const wingY = baseBodyY - 1.0 + (isWorking ? Math.cos(ph) * 0.7 : 0);
    fillTriangle(
      grid,
      cx - 6.2,
      wingY - 2.6,
      cx - 12.6,
      wingY - 0.4,
      cx - 6.6,
      wingY + 2.2,
      (x, y, w0, w1) => (w1 > 0.72 ? 'Y' : w1 > 0.48 ? 'C' : 'L'),
    );
    fillTriangle(
      grid,
      cx + 6.2,
      wingY - 2.4,
      cx + 11.6,
      wingY - 0.2,
      cx + 6.6,
      wingY + 2.0,
      (x, y, w0, w1) => (w1 > 0.65 ? 'c' : 'D'),
    );
  }

  // --- LAYER 2: LEGS / HOVER SKIRT & THRUSTERS ---
  if (isLegged) {
    const isBroad = spec.bodyStyle === 'broad';
    // Wider leg spread for clean negative-space gap between left & right boots!
    const legSpread = isBroad ? 5.2 : spec.bodyStyle === 'explorer' ? 4.3 : 4.2;
    const legW = isBroad ? 2.8 : spec.bodyStyle === 'explorer' ? 2.2 : 2.1;
    const jumpLift =
      !isRetired && ((isAlert && bobY < -1.2) || (isDone && bobY < -1.2)) ? -2.2 : 0;
    const footY = isRetired ? gy - 1.5 : gy - 1.8 + jumpLift;
    const hipY = baseBodyY + 5.0;

    // Far leg (right)
    fillCapsule(
      grid,
      cx + legSpread,
      hipY,
      cx + legSpread + 0.4,
      footY - 1.6,
      legW * 0.85,
      legW * 0.78,
      (x, y, nx, ny, d, u) => {
        if (u > 0.42 && u < 0.58) return 'X';
        return nx < 0 ? 'M' : 'D';
      },
    );
    // Far boot (distinct rounded toe shifted right, preserving crisp inner gap!)
    fillRoundRect(grid, cx + legSpread + 0.9, footY, legW + 0.6, 1.8, 0.9, (x, y, nx, ny) =>
      ny < -0.2 ? 'M' : ny < 0.35 ? 'D' : 'X',
    );
    if (spec.bodyStyle === 'explorer') px(grid, cx + legSpread + 1.0, footY - 0.8, 'c');

    // Near leg (left)
    fillCapsule(
      grid,
      cx - legSpread,
      hipY,
      cx - legSpread,
      footY - 1.6,
      legW * 0.95,
      legW * 0.88,
      (x, y, nx, ny, d, u) => {
        if (u > 0.42 && u < 0.58) return 'X';
        return metalShade(nx, ny, -0.02);
      },
    );
    // Near boot with specular toe highlight
    fillRoundRect(grid, cx - legSpread + 0.4, footY, legW + 0.7, 2.0, 0.9, (x, y, nx, ny) => {
      if (spec.bodyStyle === 'explorer' && ny < -0.35) return 'C';
      if (isBroad && ny < -0.3) return 'L';
      return ny < 0 ? 'L' : ny < 0.45 ? 'D' : 'X';
    });
  } else {
    // Hover bots: sculpted thruster skirt & plasma jet
    const nozzleY = baseBodyY + 6.4;
    if (spec.propulsion === 'hover') {
      fillTrapezoid(grid, cx, baseBodyY + 4.4, nozzleY + 1.4, 5.8, 3.2, (x, y, nx, ny) =>
        ny < -0.45 ? 'C' : metalShade(nx, ny, -0.1),
      );
      fillRoundRect(grid, cx, nozzleY + 1.8, 3.0, 1.1, 0.5, 'X');
      drawThrusterFlame(grid, cx, nozzleY + 3.0, state, frameIdx, lights, pal, 1.15);
    } else if (spec.propulsion === 'angular_hover') {
      fillTriangle(
        grid,
        cx - 5.2,
        baseBodyY + 4.2,
        cx + 5.2,
        baseBodyY + 4.2,
        cx,
        nozzleY + 2.8,
        (x, y, w0, w1, w2) => (w2 > 0.55 ? 'C' : metalShade((x - cx) / 5.2, 0.2, -0.1)),
      );
      drawThrusterFlame(grid, cx, nozzleY + 3.0, state, frameIdx, lights, pal, 1.10);
    } else if (spec.propulsion === 'orb_hover') {
      // Halo Telemetry: Clean dark-slate tapered orbital cone (no messy gold stripes!), crisp gap to floating ring
      fillTrapezoid(grid, cx, baseBodyY + 4.2, nozzleY + 1.2, 5.0, 2.4, (x, y, nx, ny) =>
        metalShade(nx, ny, -0.12),
      );
      fillRoundRect(grid, cx, nozzleY + 1.4, 2.2, 0.8, 0.4, 'X');
      if (!isRetired) {
        // Curved 3D elliptical golden antigravity ring cleanly separated below cone
        const ringY = nozzleY + 4.0 + (frameIdx % 2 === 0 ? 0.3 : -0.3);
        for (let dx = -4; dx <= 4; dx += 1) {
          const curveY = ringY - (dx * dx) * 0.065;
          px(grid, cx + dx, curveY, Math.abs(dx) <= 1 ? 'W' : Math.abs(dx) <= 3 ? 'F' : 'f');
        }
        lights.push([cx, ringY, 4.4, pal.F, 0.26]);
      }
    } else if (spec.propulsion === 'pods') {
      // Radar Drone: Aerodynamic under-hull + compact central stabilizer ion jet
      fillTrapezoid(grid, cx, baseBodyY + 4.0, nozzleY + 1.2, 5.0, 2.2, (x, y, nx, ny) =>
        metalShade(nx, ny, -0.12),
      );
      drawThrusterFlame(grid, cx, nozzleY + 2.2, state, (frameIdx + 1) % FRAMES, lights, pal, 0.82);
    }
  }

  // --- LAYER 3: FAR ARM (right side) ---
  const armCheer = isDone ? -5.4 : isAlert ? -3.6 : isRetired ? 2.0 : 0;
  const armWave = isWorking ? Math.sin(ph) * 1.1 : 0;
  const bodyHw =
    spec.bodyStyle === 'broad'
      ? 8.6
      : spec.bodyStyle === 'drone'
        ? 5.8
        : spec.bodyStyle === 'orbital'
          ? 6.0
          : 6.5;
  const bodyHh =
    spec.bodyStyle === 'broad'
      ? 6.2
      : spec.bodyStyle === 'orbital'
        ? 5.4
        : 5.8;

  if (spec.bodyStyle !== 'drone') {
    const farStartX = cx + bodyHw - 0.6;
    const farStartY = baseBodyY - 1.8;
    const farEndX = cx + bodyHw + (isRetired ? 0.4 : 2.2);
    const farEndY = baseBodyY + 2.8 + armCheer - armWave * 0.5;
    fillCapsule(
      grid,
      farStartX,
      farStartY,
      farEndX,
      farEndY,
      spec.bodyStyle === 'broad' ? 2.4 : 1.75,
      spec.bodyStyle === 'broad' ? 2.1 : 1.5,
      (x, y, nx, ny, d, u) => (u > 0.72 ? 'c' : ny < 0 ? 'M' : 'D'),
    );
  }

  // --- LAYER 4: SCULPTED CHASSIS TORSO & CHEST REACTOR ---
  if (spec.bodyStyle === 'striker') {
    fillTrapezoid(
      grid,
      cx,
      baseBodyY - bodyHh,
      baseBodyY + bodyHh,
      bodyHw + 1.0,
      bodyHw - 2.4,
      (x, y, nx, ny) => {
        if (ny < -0.45 && Math.abs(nx) < 0.65) return ny < -0.7 ? 'Y' : 'C';
        if (ny > 0.55 && ny < 0.78) return 'X';
        return metalShade(nx, ny, -0.05);
      },
    );
  } else if (spec.bodyStyle === 'drone') {
    fillEllipse(grid, cx, baseBodyY, bodyHw, bodyHh, (x, y, nx, ny) => {
      if (ny > 0.35 && ny < 0.55) return 'C';
      return metalShade(nx, ny, 0.04);
    });
  } else {
    const bodyRad =
      spec.bodyStyle === 'orbital'
        ? 4.6
        : spec.bodyStyle === 'broad'
          ? 2.2
          : spec.bodyStyle === 'explorer'
            ? 3.8
            : 3.0;
    fillRoundRect(grid, cx, baseBodyY, bodyHw, bodyHh, bodyRad, (x, y, nx, ny) => {
      if (spec.bodyStyle === 'commander' && ny > 0.54 && ny < 0.78) {
        return Math.abs(nx) < 0.55 ? 'C' : 'c';
      }
      if (spec.bodyStyle === 'commander' && ny < -0.54 && Math.abs(nx) < 0.45) {
        return 'Y';
      }
      if (spec.bodyStyle === 'vanguard' && ny > 0.52 && ny < 0.72) {
        return 'X';
      }
      if (spec.bodyStyle === 'broad' && ny > 0.52 && ny < 0.78) {
        return Math.abs(nx) < 0.42 ? 'C' : 'X';
      }
      if (spec.bodyStyle === 'broad' && ny < -0.42 && Math.abs(nx) > 0.45) {
        return nx < 0 ? 'H' : 'L';
      }
      if (spec.bodyStyle === 'explorer' && ny > 0.45 && ny < 0.7) {
        return 'c';
      }
      if (spec.bodyStyle === 'orbital' && ny > 0.42 && ny < 0.62) {
        // Crisp slender 1px-feel gold trim instead of thick yellow block
        return Math.abs(nx) < 0.58 ? 'C' : 'c';
      }
      return metalShade(nx, ny, -0.02);
    });
  }

  // Crisp shadow seam on right chest edge before far shoulder for 3/4 depth
  for (let dy = -3; dy <= 3; dy += 1) {
    px(grid, cx + bodyHw - 0.5, baseBodyY + dy, 'X');
  }

  // Glowing Chest Reactor Core
  const coreX = cx + 1.4;
  const coreY = baseBodyY - 0.6;
  fillRoundRect(grid, coreX, coreY, 2.2, 1.9, 0.8, 'X');
  if (!isRetired) {
    const corePulse = isWorking && (frameIdx === 2 || frameIdx === 6);
    const coreCol = isIssue ? 'R' : 'A';
    px(grid, coreX - 1, coreY - 1, 'W');
    px(grid, coreX, coreY - 1, corePulse ? 'W' : coreCol);
    px(grid, coreX + 1, coreY - 1, coreCol);
    px(grid, coreX - 1, coreY, coreCol);
    px(grid, coreX, coreY, 'W');
    px(grid, coreX + 1, coreY, 'a');
    px(grid, coreX, coreY + 1, 'a');
    lights.push([coreX, coreY, 3.4, pal.A, corePulse ? 0.24 : 0.16]);
  } else {
    px(grid, coreX, coreY, 'D');
  }

  // Sculpted Shoulder Pauldrons
  if (spec.bodyStyle === 'broad') {
    // Heavy Bastion: Massive layered olive-steel pauldrons with crisp armor rivet + emerald stripe
    fillRoundRect(grid, cx - bodyHw - 0.6, baseBodyY - 3.2, 4.0, 3.5, 1.4, (x, y, nx, ny) => {
      if (ny > 0.35 && ny < 0.72) return 'C';
      return metalShade(nx, ny, 0.08);
    });
    // Specular armor rivet + chest plate seam for authentic heavy mech plating
    px(grid, cx - bodyHw - 2.2, baseBodyY - 4.4, 'H');
    for (let sx = -4; sx <= 5; sx += 1) {
      px(grid, cx + sx, baseBodyY - 3.6, 'X');
    }
    // Right (far) pauldron cleanly separated by dark shadow edge
    fillRoundRect(grid, cx + bodyHw + 0.8, baseBodyY - 3.2, 3.0, 3.0, 1.2, (x, y, nx, ny) => {
      if (nx < -0.65) return 'X';
      if (ny > 0.35 && ny < 0.72) return 'c';
      return ny < 0 ? 'M' : 'D';
    });
  } else if (spec.bodyStyle === 'commander') {
    fillRoundRect(grid, cx - bodyHw - 0.4, baseBodyY - 3.0, 2.8, 2.3, 1.0, (x, y, nx, ny) =>
      ny > 0.35 ? 'C' : metalShade(nx, ny, 0.1),
    );
    fillRoundRect(grid, cx + bodyHw + 0.5, baseBodyY - 3.0, 2.2, 2.0, 0.9, (x, y, nx, ny) =>
      nx < -0.6 ? 'X' : ny > 0.35 ? 'c' : 'D',
    );
  } else if (spec.bodyStyle === 'striker') {
    // Carbon Striker: Bold burnt-copper angular stealth shoulder blades!
    fillTriangle(
      grid,
      cx - bodyHw + 0.8,
      baseBodyY - 5.2,
      cx - bodyHw - 4.8,
      baseBodyY - 1.8,
      cx - bodyHw + 1.6,
      baseBodyY + 1.0,
      (x, y, w0, w1) => (w1 > 0.52 ? 'Y' : w1 > 0.25 ? 'C' : 'c'),
    );
    fillTriangle(
      grid,
      cx + bodyHw - 0.2,
      baseBodyY - 4.8,
      cx + bodyHw + 3.8,
      baseBodyY - 1.8,
      cx + bodyHw - 0.8,
      baseBodyY + 0.6,
      (x, y, w0, w1) => (w1 > 0.35 ? 'C' : 'c'),
    );
  }

  // --- LAYER 5: NEAR ARM (left side) ---
  if (spec.bodyStyle === 'drone') {
    const podArmY = baseBodyY + 1.8 + armCheer * 0.4 + armWave * 0.5;
    fillEllipse(grid, cx - bodyHw + 0.4, podArmY, 1.8, 2.2, (x, y, nx, ny) =>
      metalShade(nx, ny, 0.08),
    );
    px(grid, cx - bodyHw + 0.4, podArmY + 1.4, 'C');
  } else {
    const nearStartX = cx - bodyHw + 0.8;
    const nearStartY = baseBodyY - 1.8;
    const nearEndX = cx - bodyHw - (isRetired ? 0.2 : 1.9);
    const nearEndY = baseBodyY + 3.0 + armCheer + armWave;
    fillCapsule(
      grid,
      nearStartX,
      nearStartY,
      nearEndX,
      nearEndY,
      spec.bodyStyle === 'broad' ? 2.6 : 2.0,
      spec.bodyStyle === 'broad' ? 2.3 : 1.7,
      (x, y, nx, ny, d, u) => {
        if (u > 0.38 && u < 0.54) return 'X';
        return metalShade(nx, ny, 0.08);
      },
    );
    fillEllipse(grid, nearEndX, nearEndY + 0.2, 1.45, 1.45, (x, y, nx, ny) =>
      ny < 0 ? 'C' : 'c',
    );
  }

  // --- LAYER 6: SCULPTED 3/4 HEAD & HELMET ---
  const hx = cx + (isIssue ? 0.6 : 0);
  const hy = baseBodyY - (isRetired ? 8.6 : 11.4) + (isAlert ? -0.8 : 0);
  const headHw =
    spec.headShape === 'dome'
      ? 8.4
      : spec.headShape === 'bastion'
        ? 8.5
        : spec.headShape === 'aero'
          ? 8.2
          : spec.headShape === 'orb'
            ? 7.8
            : 8.0;
  const headHh =
    spec.headShape === 'dome'
      ? 7.2
      : spec.headShape === 'angular' || spec.headShape === 'bastion'
        ? 6.0
        : 6.5;
  const headRad =
    spec.headShape === 'dome' || spec.headShape === 'orb'
      ? 6.2
      : spec.headShape === 'angular'
        ? 2.2
        : spec.headShape === 'bastion'
          ? 2.4
          : 4.0;

  // Articulated neck joint
  fillRoundRect(grid, cx, baseBodyY - 5.6, 3.2, 1.6, 0.7, 'X');

  // Main helmet shell
  fillRoundRect(grid, hx, hy, headHw, headHh, headRad, (x, y, nx, ny) => {
    if (spec.headShape === 'orb' && ny < -0.72 && Math.abs(nx) < 0.65) return 'H';
    if (spec.headShape === 'dome' && ny < -0.68 && nx < 0.2) return 'H';
    if (spec.headShape === 'bastion' && ny < -0.58 && Math.abs(nx) < 0.85) return 'H';
    if (spec.headShape === 'commander' && nx < -0.72 && Math.abs(ny) < 0.35) return 'C';
    if (spec.headShape === 'vanguard' && nx < -0.78 && ny > 0.1 && ny < 0.45) return 'C';
    return metalShade(nx, ny, 0.08);
  });

  if (spec.headShape === 'commander' || spec.headShape === 'bastion' || spec.headShape === 'angular') {
    px(grid, hx - headHw + 2, hy + 2, 'X');
    px(grid, hx - headHw + 3, hy + 2, 'D');
  }

  drawCrest(grid, spec, hx, hy, state, frameIdx, lights, pal);
  drawVisorAndEyes(grid, spec, hx, hy, state, frameIdx, lights, pal);
  drawStateFX(grid, cx, hx, hy, baseBodyY, state, frameIdx, lights, pal);

  // --- LAYER 7: SELECTIVE TINTED INK OUTLINE ---
  applySelectiveOutline(grid);

  // --- LAYER 8: RENDER TO PIXELFX TWO-BUFFER FRAME ---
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
      p.glow(lx, ly, lr, lcol, Math.min(0.36, lk * (mod.glowK / 0.24)));
    }
    p.glow(24, 43, 8.5, pal.G, 0.07 * mod.glowK);
  }

  if (postFx) {
    postFx(p);
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function renderSpecialAstroBotFrame(arch, frameIdx) {
  const poseState = frameIdx <= 3 ? 'needs_you' : frameIdx <= 8 ? 'done' : 'working';
  const burst = frameIdx >= 4 && frameIdx <= 9 ? (frameIdx - 4) / 5 : 0;
  const fade = frameIdx >= 9 ? 1 - (frameIdx - 9) / 3 : 1;

  return renderAstroBotFrame(arch, poseState, frameIdx % FRAMES, (p) => {
    if (arch === 'coordinator' && frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      const r = 6 + k * 10;
      for (let i = 0; i < 12; i += 1) {
        const ang = (i / 12) * Math.PI * 2 + k * 1.2;
        const x = Math.round(24 + Math.cos(ang) * r);
        const y = Math.round(27 + Math.sin(ang) * r);
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.dot(x, y, i % 3 === 0 ? hex('#ffd24c') : hex('#38bdf8'), 0.85 * (1 - k * 0.4));
        }
      }
      p.glow(24, 27, r + 2, hex('#38bdf8'), 0.26 * (1 - k * 0.5));
    } else if (arch === 'alpha' && frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      p.disc(24, 26, 2.5 + burst * 2.0, hex('#fde68a'), 0.45 * (1 - k * 0.6));
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 2.0;
        const x = Math.round(24 + Math.cos(ang) * (7 + k * 9));
        const y = Math.round(26 + Math.sin(ang) * (7 + k * 9));
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#f59e0b'));
        }
      }
      p.glow(24, 26, 9, hex('#f59e0b'), 0.28 * (1 - k * 0.5));
    } else if (arch === 'tracker' && frameIdx >= 2 && frameIdx <= 10) {
      const k = (frameIdx - 2) / 8;
      const r = 7 + k * 11;
      for (let i = -4; i <= 4; i += 1) {
        const ang = -Math.PI / 2 + i * 0.22;
        const x = Math.round(24 + Math.cos(ang) * r);
        const y = Math.round(22 + Math.sin(ang) * r * 0.85);
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.dot(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#22d3ee'), 0.85 * fade);
        }
      }
      p.glow(24, 15, 7, hex('#22d3ee'), 0.24 * fade);
    } else if (arch === 'hunter' && frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      const r = 6 + k * 10;
      for (let i = 0; i < 10; i += 1) {
        const ang = (i / 10) * Math.PI * 2 + (frameIdx % 2) * 0.35;
        const x = Math.round(24 + Math.cos(ang) * r);
        const y = Math.round(25 + Math.sin(ang) * r);
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#e879f9') : hex('#a855f7'));
        }
      }
      p.glow(24, 25, r + 2, hex('#a855f7'), 0.28 * (1 - k * 0.5));
    } else if (arch === 'sentinel' && frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      const r = 8 + k * 8;
      for (let i = 0; i < 6; i += 1) {
        const a0 = (i / 6) * Math.PI * 2 + Math.PI / 6;
        const a1 = ((i + 1) / 6) * Math.PI * 2 + Math.PI / 6;
        p.line(
          Math.max(3, Math.min(44, Math.round(24 + Math.cos(a0) * r))),
          Math.max(3, Math.min(44, Math.round(27 + Math.sin(a0) * r))),
          Math.max(3, Math.min(44, Math.round(24 + Math.cos(a1) * r))),
          Math.max(3, Math.min(44, Math.round(27 + Math.sin(a1) * r))),
          hex('#10b981'),
          0.85 * (1 - k * 0.4),
        );
      }
      p.glow(24, 27, r + 2, hex('#10b981'), 0.26 * (1 - k * 0.5));
    } else if (arch === 'arctic' && frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 1.8;
        const x = Math.round(24 + Math.cos(ang) * (7 + k * 9));
        const y = Math.round(27 + Math.sin(ang) * (7 + k * 9));
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#60a5fa'));
        }
      }
      p.glow(24, 27, 9, hex('#60a5fa'), 0.25 * (1 - k * 0.5));
    } else if (arch === 'watcher' && frameIdx >= 3 && frameIdx <= 10) {
      const k = (frameIdx - 3) / 7;
      const r = 7 + k * 10;
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 0.8;
        const x = Math.round(24 + Math.cos(ang) * r);
        const y = Math.round(14 + Math.sin(ang) * r * 0.55);
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#fde047') : hex('#818cf8'));
        }
      }
      p.glow(24, 14, 8, hex('#818cf8'), 0.26 * (1 - k * 0.5));
    }
  });
}

/* ============================================================================
   STRIP PACKER, BOUNDS INSPECTOR & PREVIEW GENERATORS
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

function measureOpaqueBounds(rgba, w, h) {
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (rgba[(y * w + x) * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX >= minX ? maxX - minX + 1 : 0,
    height: maxY >= minY ? maxY - minY + 1 : 0,
  };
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
  const rowH = 108;
  const sheetW = ARCHETYPES.length * 112 + 24;
  const sheetH = rowH * 2 + 136;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let y = 0; y < sheetH; y += 1) {
    const isLight = y >= rowH + 68;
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
    blitScaled(src, bx + 4, 114, 48);
    blitScaled(src, bx + 62, 126, 24);
    blitScaled(src, bx, rowH + 78, 96);
    blitScaled(src, bx + 4, rowH + 182, 48);
    blitScaled(src, bx + 62, rowH + 194, 24);
  });
  return encodePNG(sheetW, sheetH, out);
}

/**
 * Exact 448x252 (16:9) Marketplace Showcase Banner:
 * - Dark studio gradient (#0d1220 -> #151c2e) + subtle sci-fi hangar grid, per-bot ambient floor glow & shadows
 * - All 7 Astro Bots (working frame 0) at EXACT 2x integer pixel scale (96x96 each!)
 * - Top row 4: coordinator, alpha, tracker, hunter
 * - Bottom row 3 centered: sentinel, arctic, watcher
 */
function buildMarketplaceBanner(renderedMap) {
  const bw = 448;
  const bh = 252;
  const out = new Uint8ClampedArray(bw * bh * 4);

  // Dark studio gradient (#0d1220 -> #151c2e) + subtle radial studio spotlight & fine hangar grid
  for (let y = 0; y < bh; y += 1) {
    const t = y / (bh - 1);
    const baseR = 13 + (21 - 13) * t;
    const baseG = 18 + (28 - 18) * t;
    const baseB = 32 + (46 - 32) * t;
    const isGridY = y % 28 === 0;
    for (let x = 0; x < bw; x += 1) {
      const dx = (x - bw * 0.5) / (bw * 0.56);
      const dy = (y - bh * 0.48) / (bh * 0.65);
      const spot = Math.max(0, 1 - (dx * dx + dy * dy));
      const isGridX = x % 28 === 0;
      const gridBoost = (isGridX || isGridY) ? 3.5 * spot : 0;
      const r = Math.min(255, Math.round(baseR + spot * 9 + gridBoost));
      const g = Math.min(255, Math.round(baseG + spot * 13 + gridBoost));
      const b = Math.min(255, Math.round(baseB + spot * 22 + gridBoost * 1.4));
      const o = (y * bw + x) * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }

  const drawFloorPad = (cx, cy, rx, ry, glowRgb) => {
    // Subtle colored ambient reflection on studio floor
    const grx = rx * 1.45;
    const gry = ry * 1.7;
    const gx0 = Math.max(0, Math.floor(cx - grx));
    const gx1 = Math.min(bw - 1, Math.ceil(cx + grx));
    const gy0 = Math.max(0, Math.floor(cy - gry));
    const gy1 = Math.min(bh - 1, Math.ceil(cy + gry));
    for (let y = gy0; y <= gy1; y += 1) {
      for (let x = gx0; x <= gx1; x += 1) {
        const nx = (x - cx) / grx;
        const ny = (y - cy) / gry;
        const d2 = nx * nx + ny * ny;
        if (d2 >= 1) continue;
        const strength = (1 - d2) * (1 - d2) * 0.13;
        const o = (y * bw + x) * 4;
        out[o] = Math.min(255, Math.round(out[o] + glowRgb[0] * strength));
        out[o + 1] = Math.min(255, Math.round(out[o + 1] + glowRgb[1] * strength));
        out[o + 2] = Math.min(255, Math.round(out[o + 2] + glowRgb[2] * strength));
      }
    }
    // Crisp dark elliptical studio floor shadow
    const x0 = Math.max(0, Math.floor(cx - rx));
    const x1 = Math.min(bw - 1, Math.ceil(cx + rx));
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(bh - 1, Math.ceil(cy + ry));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const d2 = nx * nx + ny * ny;
        if (d2 >= 1) continue;
        const strength = (1 - d2) * 0.48;
        const o = (y * bw + x) * 4;
        out[o] = Math.round(out[o] * (1 - strength) + 4 * strength);
        out[o + 1] = Math.round(out[o + 1] * (1 - strength) + 7 * strength);
        out[o + 2] = Math.round(out[o + 2] * (1 - strength) + 14 * strength);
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
            const pxX = dstX + x * 2 + zx;
            const pxY = dstY + y * 2 + zy;
            if (pxX < 0 || pxX >= bw || pxY < 0 || pxY >= bh) continue;
            const di = (pxY * bw + pxX) * 4;
            out[di] = Math.round(src[si] * a + out[di] * (1 - a));
            out[di + 1] = Math.round(src[si + 1] * a + out[di + 1] * (1 - a));
            out[di + 2] = Math.round(src[si + 2] * a + out[di + 2] * (1 - a));
            out[di + 3] = 255;
          }
        }
      }
    }
  };

  const topRow = ['coordinator', 'alpha', 'tracker', 'hunter'];
  const botRow = ['sentinel', 'arctic', 'watcher'];

  // Top row: 4 x 96px, stride 104px -> x = 20, 124, 228, 332; y = 20
  topRow.forEach((arch, idx) => {
    const dx = 20 + idx * 104;
    const dy = 20;
    drawFloorPad(dx + 48, dy + 88, 28, 6, BOT_SPECS[arch].floorGlow);
    blit2x(renderedMap[`${arch}:working`][0], dx, dy);
  });

  // Bottom row: 3 x 96px centered, stride 112px -> x = 64, 176, 288; y = 136
  botRow.forEach((arch, idx) => {
    const dx = 64 + idx * 112;
    const dy = 136;
    drawFloorPad(dx + 48, dy + 88, 28, 6, BOT_SPECS[arch].floorGlow);
    blit2x(renderedMap[`${arch}:working`][0], dx, dy);
  });

  return encodePNG(bw, bh, out);
}

/* ============================================================================
   BAKE EXECUTION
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
      frames.push(renderAstroBotFrame(arch, state, f));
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
    spFrames.push(renderSpecialAstroBotFrame(arch, f));
  }
  const spPng = packHorizontalStrip(spFrames, W, H);
  const spFilename = `${arch}-special.png`;
  fs.writeFileSync(path.join(SPRITES_DIR, spFilename), spPng);
  totalBytes += spPng.length;
  spritesManifest[arch].special = `sprites/${spFilename}`;
}

const auraResult = bakePackAuras('bots', PACK_DIR);

const characterPackManifest = {
  schemaVersion: 1,
  id: 'bots',
  name: 'Astro Bots',
  version: '1.2.0',
  description:
    'Seven studio-grade 48px sci-fi companion robots with metallic plating, glossy LED visors, glowing cores, and animated thrusters.',
  author: 'Kite Studio',
  minKiteVersion: '0.1.128',
  category: 'scifi',
  tags: ['robots', 'mecha', 'scifi', '48px'],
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
    swatches: ['#38bdf8', '#f59e0b', '#a855f7', '#10b981'],
  },
};

fs.writeFileSync(MANIFEST_JSON, `${JSON.stringify(characterPackManifest, null, 2)}\n`, 'utf-8');
const bannerPng = buildMarketplaceBanner(renderedMap);
fs.writeFileSync(BANNER_PREVIEW, bannerPng);
fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [11, 15, 24]));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247]));
fs.writeFileSync(PREVIEW_SIZES, buildScalePreview(renderedMap));

console.log(
  `Baked ${ARCHETYPES.length * STATES.length} Astro Bots V4 strips + ${auraResult.fileCount} aura strips: ${(totalBytes / 1024).toFixed(1)} KB sprites + ${(auraResult.totalBytes / 1024).toFixed(1)} KB auras.`,
);
console.log(`Manifest -> ${MANIFEST_JSON}`);
console.log(`Banner (${(bannerPng.length / 1024).toFixed(1)} KB, 448x252) -> ${BANNER_PREVIEW}`);
console.log('Working frame-0 vertical fill bounds:');
for (const arch of ARCHETYPES) {
  const b = measureOpaqueBounds(renderedMap[`${arch}:working`][0], W, H);
  console.log(
    `  - ${arch.padEnd(11)}: x=${b.minX}..${b.maxX} (${b.width}px), y=${b.minY}..${b.maxY} (${b.height}px)`,
  );
}
