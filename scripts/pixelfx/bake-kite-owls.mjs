#!/usr/bin/env node
/**
 * Kite "Night Owls" V4 — Studio-Grade 48x48 Downloadable Marketplace Character Pack
 * baked with pixelfx (two-buffer color + additive light pipeline).
 *
 * 7 Iconic Owl Species x 6 States x 8 Frames @ 8fps:
 * - coordinator : Sovereign Owl   (Sapphire Plumage · Gold Crest)
 * - alpha       : Great Horned    (Tawny & Umber · Amber Eyes)
 * - tracker     : Barn Owl        (Heart Facial Disc · Pearl Wings)
 * - hunter      : Dusk Barred     (Obsidian & Rust · Violet Focus)
 * - sentinel    : Forest Screech  (Moss & Bark · Emerald Guard)
 * - arctic      : Snowy Owl       (Glacier White · Dark-Flecks)
 * - watcher     : Starlight Owl   (Midnight Indigo · Moonlit Gold)
 *
 * Outputs (Marketplace Character Pack v1 format):
 * - template-packs/characters/owls/character-pack.json
 * - template-packs/characters/owls/preview.png (448x252, exact 2x integer showcase)
 * - template-packs/characters/owls/sprites/<arch>-<state>.png (42 strips, 384x48 each)
 * - .kite/scratch/pixelfx-proto/owls-v4-{dark,light,sizes}.png
 *
 * Usage: node scripts/pixelfx/bake-kite-owls.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bakePackAuras } from './lib/character-auras.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');

const PACK_DIR = path.join(REPO_ROOT, 'template-packs/characters/owls');
const SPRITES_DIR = path.join(PACK_DIR, 'sprites');
const PACK_JSON_OUT = path.join(PACK_DIR, 'character-pack.json');
const PACK_PREVIEW_OUT = path.join(PACK_DIR, 'preview.png');

const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/owls-v4-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/owls-v4-light.png');
const PREVIEW_SIZES = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/owls-v4-sizes.png');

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
    label: 'Sovereign Owl',
    subtitle: 'Sapphire Plumage · Gold Crest',
    power: { name: 'Astral Plume', accent: '#38bdf8' },
  },
  alpha: {
    label: 'Great Horned',
    subtitle: 'Tawny & Umber · Amber Eyes',
    power: { name: 'Ember Gust', accent: '#f97316' },
  },
  tracker: {
    label: 'Barn Owl',
    subtitle: 'Heart Facial Disc · Pearl Wings',
    power: { name: 'Gale Dive', accent: '#22d3ee' },
  },
  hunter: {
    label: 'Dusk Barred',
    subtitle: 'Obsidian & Rust · Violet Focus',
    power: { name: 'Phantom Hoot', accent: '#a855f7' },
  },
  sentinel: {
    label: 'Forest Screech',
    subtitle: 'Moss & Bark · Emerald Guard',
    power: { name: 'Moss Ward', accent: '#10b981' },
  },
  arctic: {
    label: 'Snowy Owl',
    subtitle: 'Glacier White · Dark-Flecks',
    power: { name: 'Blizzard Wing', accent: '#60a5fa' },
  },
  watcher: {
    label: 'Starlight Owl',
    subtitle: 'Midnight Indigo · Moonlit Gold',
    power: { name: 'Eclipse Stare', accent: '#818cf8' },
  },
};

const OWL_SPECS = {
  coordinator: {
    // Sovereign Owl: royal cobalt/sapphire horned owl with golden crest tufts, sapphire-cream breast & gold medallion, cyan-sapphire gaze
    pal: {
      O: '#060a18',
      o: '#1f356b',
      H: '#a6ccff',
      L: '#5280db',
      M: '#284991',
      D: '#172c5e',
      X: '#0c1736',
      R: '#e8f1ff',
      r: '#a9c1e3',
      F: '#476ec2', // facial disc rim
      f: '#1a2f63', // scallop / rim shadow
      C: '#ffda6b', // royal gold crest & medallion highlight
      c: '#bf7915', // deep gold shadow
      B: '#f7c143', // golden raptor beak
      b: '#965c0e',
      K: '#f7be3e', // golden talons
      k: '#8c540b',
      E: '#3cf0ff', // cyan-sapphire gaze
      e: '#0b7eb8',
      T: '#ffe594', // gold tuft tips
      t: '#b57212',
    },
    tuftStyle: 'sovereign',
    discStyle: 'horned',
    chestStyle: 'crest',
    bodyRx: 10.3,
    headRx: 9.4,
    headRy: 7.5,
    hasMoonRim: false,
    isSnowy: false,
    isBarn: false,
    hasFluffyBoots: false,
  },
  alpha: {
    // Great Horned Owl: rich warm tawny/cinnamon/umber plumage, snowy throat bib, cream-buff scalloped chest, tall horns, blazing amber eyes
    pal: {
      O: '#140a05',
      o: '#452513',
      H: '#ebb97f',
      L: '#bf7f43',
      M: '#8a4f22',
      D: '#572f12',
      X: '#2e1608',
      R: '#fff1d6', // warm cream chest
      r: '#d9ba8f', // shaded cream-buff
      F: '#b57038', // warm tawny facial disc rim
      f: '#4d270e', // bold dark-umber breast scallops
      C: '#fffcf5', // iconic Great Horned snowy-white throat ruff!
      c: '#d9c7ab',
      B: '#e6a837', // warm amber-horn beak
      b: '#7a4b0f',
      K: '#e8ae40', // strong golden talons
      k: '#7d4f10',
      E: '#ffc42e', // blazing amber owl eyes
      e: '#c46006',
      T: '#cf8b4a', // tawny horn highlights
      t: '#4d260e',
    },
    tuftStyle: 'tall',
    discStyle: 'classic',
    chestStyle: 'scalloped',
    bodyRx: 10.7,
    headRx: 9.6,
    headRy: 7.6,
    hasMoonRim: false,
    isSnowy: false,
    isBarn: false,
    hasFluffyBoots: false,
  },
  tracker: {
    // Barn Owl: unmistakable snowy heart-shaped facial disc with warm golden-russet rim, golden-buff crown & pearl-silver wings, crisp cyan optics
    pal: {
      O: '#0b101c',
      o: '#3c4c63',
      H: '#f7fbff',
      L: '#d4e3f0',
      M: '#9bb2c7',
      D: '#5f768f',
      X: '#2f3f54',
      R: '#ffffff', // luminous snowy heart face & pearl chest
      r: '#dde8f2',
      F: '#d49859', // iconic golden-buff Barn Owl heart border
      f: '#804d22', // crisp russet rim outline
      C: '#e8be84', // warm golden-buff crown & shoulder mantle
      c: '#b38148',
      B: '#e8ae72', // warm ivory-apricot Barn Owl beak (pops clearly on white disc!)
      b: '#8c5a2f',
      K: '#d6a46b', // warm tan-gold talons
      k: '#7d5328',
      E: '#2ef0ff', // crisp cyan optics
      e: '#0884ab',
      T: '#edf4fa',
      t: '#8aa3ba',
    },
    tuftStyle: 'none',
    discStyle: 'heart',
    chestStyle: 'speckled',
    bodyRx: 9.8,
    headRx: 9.4,
    headRy: 8.2,
    hasMoonRim: false,
    isSnowy: false,
    isBarn: true,
    hasFluffyBoots: false,
  },
  hunter: {
    // Dusk Barred Owl: obsidian-espresso plumage with crisp slate highlights, curved rust-copper barred breast, fierce angled horns, piercing violet eyes
    pal: {
      O: '#07050b',
      o: '#312a42',
      H: '#9d95ba',
      L: '#635b7d',
      M: '#3b354f',
      D: '#221d30',
      X: '#110e1a',
      R: '#ed9e58', // warm rust-copper breast
      r: '#b5632a',
      F: '#6d628a', // dusk slate facial disc rim
      f: '#3b1e10', // deep espresso-rust bar arcs
      C: '#f7be80', // warm ember-copper feather highlights
      c: '#80411a',
      B: '#eba044', // burnt-amber raptor beak
      b: '#7d4312',
      K: '#e3993d',
      k: '#753f10',
      E: '#cc8fff', // piercing violet focus
      e: '#7330de',
      T: '#e68c40', // rust-edged fierce ear horns
      t: '#2a2238',
    },
    tuftStyle: 'fierce',
    discStyle: 'horned',
    chestStyle: 'barred',
    bodyRx: 10.2,
    headRx: 9.3,
    headRy: 7.5,
    hasMoonRim: false,
    isSnowy: false,
    isBarn: false,
    hasFluffyBoots: false,
  },
  sentinel: {
    // Forest Screech Owl: rich olive-moss & woodland bark guardian, proud tufted mossy brows, sturdy shoulders, vivid emerald guard eyes
    pal: {
      O: '#08100a',
      o: '#29422e',
      H: '#a8cf9f',
      L: '#6a9667',
      M: '#3e6143',
      D: '#243d2a',
      X: '#122117',
      R: '#ebe0c0', // warm woodland bark-cream chest
      r: '#b89d74',
      F: '#5f825b', // mossy facial disc rim
      f: '#4a3822', // rich bark-brown chevron scallops
      C: '#90bd84', // mossy-sage brow & shoulder highlight
      c: '#3f593d',
      B: '#deb057', // woodland amber beak
      b: '#7a551d',
      K: '#dea94e', // sturdy golden-ochre talons
      k: '#78521a',
      E: '#2cf5a5', // vivid emerald guard eyes
      e: '#088a55',
      T: '#9ac78f', // proud tufted mossy brows
      t: '#263b2a',
    },
    tuftStyle: 'screech_guard',
    discStyle: 'brow',
    chestStyle: 'armored',
    bodyRx: 11.0,
    headRx: 9.8,
    headRy: 7.7,
    hasMoonRim: false,
    isSnowy: false,
    isBarn: false,
    hasFluffyBoots: false,
  },
  arctic: {
    // Snowy Owl: lush snow-white Arctic owl with crisp dark-slate crescent flecks, plush tuftless dome, fluffy snow boots, dark-socket sky-blue eyes
    pal: {
      O: '#111c2e',
      o: '#425b7d',
      H: '#ffffff',
      L: '#f2f7ff',
      M: '#d0e2f5',
      D: '#94b3d6',
      X: '#24354f', // crisp dark slate sockets & feather flecks
      R: '#ffffff',
      r: '#dceaf7',
      F: '#b4cce6', // frosty facial disc rim
      f: '#334a69', // dark Arctic feather flecks
      C: '#eaf5ff',
      c: '#6e8fb8',
      B: '#4a5e7a', // authentic Snowy Owl dark slate-charcoal hooked beak
      b: '#1d293d',
      K: '#596e8c', // dark Arctic talons peeking from fluffy snow boots
      k: '#1b263b',
      E: '#38ccff', // glacial sky-blue eyes
      e: '#146ad4',
      T: '#ffffff',
      t: '#7b9bc2',
    },
    tuftStyle: 'none',
    discStyle: 'plush',
    chestStyle: 'snowy',
    bodyRx: 10.9,
    headRx: 9.9,
    headRy: 8.4,
    hasMoonRim: false,
    isSnowy: true,
    isBarn: false,
    hasFluffyBoots: true,
  },
  watcher: {
    // Starlight Owl: midnight indigo-violet plumage, razor-crisp moonlit-silver rim highlights & twinkling starlight flecks, glowing moonlit golden eyes
    pal: {
      O: '#060714',
      o: '#2b3161',
      H: '#a8b7ed', // soft moonlit periwinkle-silver highlight (keeps skull deeply nocturnal!)
      L: '#6371bd',
      M: '#363f7d',
      D: '#1e2352',
      X: '#0f1230',
      R: '#cfd9f5', // silver-lavender nocturnal breast
      r: '#8593c2',
      F: '#5864ab', // indigo facial disc rim
      f: '#2c3269',
      C: '#f5f8ff', // crisp twinkling starlight silver rim & flecks
      c: '#99a8db',
      B: '#f0b63e', // moonlit golden beak
      b: '#87540e',
      K: '#f0b63e', // moonlit golden talons
      k: '#82500c',
      E: '#ffd242', // glowing moonlit golden eyes
      e: '#c46a08',
      T: '#cfdcf7', // moonlit tuft tips
      t: '#2d3369',
    },
    tuftStyle: 'starlight',
    discStyle: 'classic',
    chestStyle: 'astral',
    bodyRx: 10.2,
    headRx: 9.4,
    headRy: 7.6,
    hasMoonRim: true,
    isSnowy: false,
    isBarn: false,
    hasFluffyBoots: false,
  },
};

const STATE_MODIFIERS = {
  working: { eyeHex: null, eyeDeep: null, glowHex: null, dim: 1.0, glowK: 0.16 },
  waiting: { eyeHex: '#94a3b8', eyeDeep: '#475569', glowHex: '#64748b', dim: 0.94, glowK: 0.04 },
  needs_you: { eyeHex: '#ffd24a', eyeDeep: '#d97706', glowHex: '#fbbf24', dim: 1.0, glowK: 0.22 },
  done: { eyeHex: '#42f5ad', eyeDeep: '#059669', glowHex: '#34f5a8', dim: 1.0, glowK: 0.20 },
  issue: { eyeHex: '#ff6685', eyeDeep: '#be123c', glowHex: '#fb7185', dim: 0.96, glowK: 0.20 },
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
    r = Math.round((r * 0.55 + l * 0.45) * dimFactor);
    g = Math.round((g * 0.55 + l * 0.45) * dimFactor);
    b = Math.round((b * 0.62 + l * 0.38) * Math.min(1, dimFactor + 0.08));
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
  const spec = OWL_SPECS[arch];
  const mod = STATE_MODIFIERS[state];
  const isRetired = state === 'retired';
  const out = {};
  for (const [k, v] of Object.entries(spec.pal)) {
    out[k] = adjustColor(v, mod.dim, isRetired);
  }
  if (mod.eyeHex) out.E = adjustColor(mod.eyeHex, isRetired ? 0.72 : 1.0, isRetired);
  if (mod.eyeDeep) out.e = adjustColor(mod.eyeDeep, isRetired ? 0.72 : 1.0, isRetired);
  out.W = isRetired ? adjustColor('#c4d0e0', 0.78, true) : hex('#ffffff');
  out.G = adjustColor(mod.glowHex ?? spec.pal.E, isRetired ? 0.35 : 0.85, isRetired);
  return out;
}

/* ============================================================================
   INTEGER PIXEL GRID PRIMITIVES (48x48 sculptural clusters + selective outline)
   ============================================================================ */

function createGrid() {
  return Array.from({ length: H }, () => new Array(W).fill(null));
}

function px(grid, x, y, ch) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (rx >= 0 && rx < W && ry >= 0 && ry < H) grid[ry][rx] = ch;
}

function getPx(grid, x, y) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (rx >= 0 && rx < W && ry >= 0 && ry < H) return grid[ry][rx];
  return null;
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

function applySelectiveOutline(grid, isSnowy = false) {
  const snap = grid.map((r) => r.slice());
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (snap[y][x] !== null) continue;
      const up = y > 0 ? snap[y - 1][x] : null;
      const dn = y < H - 1 ? snap[y + 1][x] : null;
      const lf = x > 0 ? snap[y][x - 1] : null;
      const rt = x < W - 1 ? snap[y][x + 1] : null;
      if (!up && !dn && !lf && !rt) continue;

      if (isSnowy) {
        const isPureCrownTop = !up && !lf && !rt && (dn === 'H' || dn === 'L');
        grid[y][x] = isPureCrownTop ? 'o' : 'O';
        continue;
      }

      const isTopLit =
        !up &&
        !lf &&
        (dn === 'H' || rt === 'H' || dn === 'L' || rt === 'L' || dn === 'T' || dn === 'C');
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function coatShade(nx, ny, bias = 0) {
  const v = -nx * 0.52 - ny * 0.74 + bias;
  if (v > 0.62) return 'H';
  if (v > 0.14) return 'L';
  if (v > -0.34) return 'M';
  if (v > -0.76) return 'D';
  return 'X';
}

/* ============================================================================
   ORNITHOLOGICAL ORGANIC BREAST BIB & FEATHER SCALLOPS (pear/oval, no boxes!)
   ============================================================================ */

function isInsideOrganicChestBib(nx, ny) {
  // Smooth organic pear-shaped chest bib (narrower at throat, fuller across lower chest, rounded bottom)
  const cxOff = 0.16;
  const cyOff = 0.04;
  const widthCurve = 0.50 + Math.max(0, ny + 0.35) * 0.12;
  const dx = (nx - cxOff) / widthCurve;
  const dy = (ny - cyOff) / 0.74;
  return dx * dx + dy * dy <= 1.0 && ny > -0.72 && ny < 0.74;
}

function drawChestFeatherTexture(grid, spec, cx, bodyCy, bodyRx, bodyRy, isRetired = false) {
  const bibLeft = Math.round(cx - bodyRx * 0.42);
  const bibRight = Math.round(cx + bodyRx * 0.74);

  if (spec.chestStyle === 'crest') {
    // Sovereign Owl: royal sapphire-cream chest + subtle lower scallops + ornate gold diamond crest
    const mx = Math.round(cx + 1.8);
    const my = Math.round(bodyCy - (isRetired ? 0.5 : 2.2));
    for (let row = 0; row < 3; row += 1) {
      const sy = Math.round(bodyCy + 2 + row * 3);
      const offset = row % 2 === 0 ? 0 : 2;
      for (let sx = bibLeft + 1 + offset; sx <= bibRight - 2; sx += 4) {
        const cur = getPx(grid, sx, sy);
        if (cur === 'R' || cur === 'r') {
          px(grid, sx - 1, sy, 'r');
          px(grid, sx, sy + 1, 'f');
          px(grid, sx + 1, sy, 'r');
        }
      }
    }
    if (!isRetired) {
      // Sculpted royal gold crest medallion on upper chest
      px(grid, mx, my - 2, 'C');
      px(grid, mx - 1, my - 1, 'C');
      px(grid, mx, my - 1, 'T');
      px(grid, mx + 1, my - 1, 'C');
      px(grid, mx - 2, my, 'c');
      px(grid, mx - 1, my, 'C');
      px(grid, mx, my, 'T');
      px(grid, mx + 1, my, 'C');
      px(grid, mx + 2, my, 'c');
      px(grid, mx - 1, my + 1, 'c');
      px(grid, mx, my + 1, 'C');
      px(grid, mx + 1, my + 1, 'c');
      px(grid, mx, my + 2, 'c');
    }
    return;
  }

  if (spec.chestStyle === 'scalloped') {
    // Great Horned Owl: crisp snowy-white throat ruff (bib) + layered curved umber U-scallops!
    for (let row = 0; row < 4; row += 1) {
      const sy = Math.round(bodyCy + 0 + row * 3);
      const offset = row % 2 === 0 ? 0 : 2;
      for (let sx = bibLeft + 1 + offset; sx <= bibRight - 1; sx += 4) {
        const cur = getPx(grid, sx, sy);
        if (cur === 'R' || cur === 'r') {
          px(grid, sx - 1, sy, 'f');
          px(grid, sx, sy + 1, 'f');
          px(grid, sx + 1, sy, 'f');
          if (row >= 2) px(grid, sx, sy, 'r');
        }
      }
    }
    if (!isRetired) {
      // Iconic Great Horned Owl snowy-white throat collar peeking proudly below beak & above breast scallops
      fillEllipse(grid, cx + 1.4, bodyCy - bodyRy * 0.34, 4.6, 2.3, (x, y, nx, ny) =>
        ny > 0.62 ? 'c' : 'C',
      );
    }
    return;
  }

  if (spec.chestStyle === 'speckled') {
    // Barn Owl: silky pearl-white chest with delicate staggered dark-pearl teardrop flecks
    for (let row = 0; row < 4; row += 1) {
      const sy = Math.round(bodyCy - 3 + row * 3);
      const offset = row % 2 === 0 ? 0 : 2;
      for (let sx = bibLeft + 1 + offset; sx <= bibRight - 1; sx += 4) {
        const cur = getPx(grid, sx, sy);
        if (cur === 'R' || cur === 'r') {
          px(grid, sx, sy, 'D');
          px(grid, sx, sy + 1, 'r');
        }
      }
    }
    return;
  }

  if (spec.chestStyle === 'barred') {
    // Dusk Barred Owl: organic scalloped rust-copper & espresso barred chest feathers (soft curved chevrons!)
    for (let row = 0; row < 5; row += 1) {
      const sy = Math.round(bodyCy - 4 + row * 3);
      const offset = row % 2 === 0 ? 0 : 2;
      for (let sx = bibLeft; sx <= bibRight; sx += 1) {
        const cur = getPx(grid, sx, sy);
        if (cur !== 'R' && cur !== 'r') continue;
        const localX = (sx - (cx + 1.6)) / 5.2;
        const scallopDip = ((sx + offset) % 4 === 0 ? 1 : 0) + Math.round(localX * localX * 1.1);
        const targetY = sy + scallopDip;
        const tCur = getPx(grid, sx, targetY);
        if (tCur === 'R' || tCur === 'r') {
          px(grid, sx, targetY, 'f');
        }
        if (row < 3 && (sx + offset) % 4 === 2) {
          px(grid, sx, sy - 1, 'C');
        }
      }
    }
    return;
  }

  if (spec.chestStyle === 'armored') {
    // Forest Screech Owl: sturdy woodland bark chevrons on cream-tan breast
    for (let row = 0; row < 4; row += 1) {
      const sy = Math.round(bodyCy - 2 + row * 3);
      const offset = row % 2 === 0 ? 0 : 2;
      for (let sx = bibLeft + 1 + offset; sx <= bibRight - 1; sx += 4) {
        const cur = getPx(grid, sx, sy);
        if (cur === 'R' || cur === 'r') {
          px(grid, sx - 1, sy, 'f');
          px(grid, sx, sy + 1, 'f');
          px(grid, sx + 1, sy, 'f');
          px(grid, sx, sy, 'r');
        }
      }
    }
    return;
  }

  if (spec.chestStyle === 'snowy') {
    // Snowy Owl: authentic Arctic dark-slate crescent flecks across lower belly & flanks
    for (let row = 0; row < 4; row += 1) {
      const sy = Math.round(bodyCy - 2 + row * 3);
      const offset = row % 2 === 0 ? 1 : 3;
      for (let sx = bibLeft + offset; sx <= bibRight - 1; sx += 4) {
        const cur = getPx(grid, sx, sy);
        if (cur === 'R' || cur === 'r') {
          px(grid, sx - 1, sy, 'f');
          px(grid, sx, sy, 'X');
          if (row >= 1 && getPx(grid, sx + 1, sy) === 'R') px(grid, sx + 1, sy, 'D');
        }
      }
    }
    return;
  }

  if (spec.chestStyle === 'astral') {
    // Starlight Owl: indigo-silver breast with hand-crafted staggered scallops + asymmetric twinkling starlight flecks!
    for (let row = 0; row < 4; row += 1) {
      const sy = Math.round(bodyCy - 2 + row * 3);
      const offset = row % 2 === 0 ? 0 : 2;
      for (let sx = bibLeft + 1 + offset; sx <= bibRight - 1; sx += 4) {
        const cur = getPx(grid, sx, sy);
        if (cur === 'R' || cur === 'r') {
          px(grid, sx - 1, sy, 'f');
          px(grid, sx, sy + 1, 'f');
          px(grid, sx + 1, sy, 'r');
        }
      }
    }
    // Delicate asymmetric constellation starlight glints across the breast
    const stars = [
      [cx + 0.5, bodyCy - 3.0],
      [cx + 3.5, bodyCy - 1.0],
      [cx - 0.5, bodyCy + 1.5],
      [cx + 2.5, bodyCy + 3.5],
      [cx + 4.5, bodyCy + 1.0],
    ];
    for (const [sx, sy] of stars) {
      const cur = getPx(grid, sx, sy);
      if (cur === 'R' || cur === 'r' || cur === 'f') {
        px(grid, sx, sy, 'C');
      }
    }
  }
}

/* ============================================================================
   SCULPTED LAYERED WINGS (folded, broad feathered upward V-flap, arched mantle)
   ============================================================================ */

function drawFoldedNearWing(grid, spec, cx, bodyCy, bodyRx, fanOut, rustleY) {
  const wx = cx - bodyRx + 2.5 + fanOut;
  const wy = bodyCy + 1.0 + rustleY;
  const wrx = spec.tuftStyle === 'screech_guard' ? 5.0 : 4.4;
  const wry = 8.6;

  // Main curved wing body
  fillEllipse(grid, wx, wy, wrx, wry, (x, y, nx, ny) => {
    // Crisp 1-2px luminous moonlit rim highlight along outer left wing edge for Starlight Owl
    if (spec.hasMoonRim && nx < -0.78 && ny < 0.35 && ny > -0.72) return 'C';
    if (spec.isBarn) {
      // Graceful golden-buff shoulder mantle feathering smoothly into speckled pearl-silver coverts
      if (ny < -0.18) return nx < -0.45 ? 'c' : 'C';
      if (ny < 0.08) return (Math.round(x) + Math.round(y)) % 2 === 0 ? 'C' : 'L';
      return ny > 0.65 ? 'D' : nx < -0.15 ? 'L' : 'M';
    }
    if (spec.isSnowy) {
      if (ny > 0.68) return 'D';
      if (nx > 0.58) return 'M';
      return ny < -0.25 ? 'H' : 'L';
    }
    if (ny > 0.72) return 'X';
    if (ny < -0.45 && spec.tuftStyle === 'screech_guard') return 'C';
    return coatShade(nx, ny, -0.04);
  });

  // Tapered primary flight-feather tip curving neatly back-down toward tail
  fillTriangle(
    grid,
    wx - 2.8,
    wy + 4.8,
    wx + 2.5,
    wy + 4.6,
    wx - 3.6,
    wy + 10.6,
    (x, y, w0, w1, w2) => {
      if (spec.isSnowy) return w2 > 0.56 ? 'X' : 'D';
      if (w2 > 0.62) return 'X';
      return w0 > w1 ? 'D' : 'M';
    },
  );

  // Scalloped wing covert feather bands (2 crisp curved ornithological rows + lower primary tip notch)
  const b1 = Math.round(wy - 1.6);
  const b2 = Math.round(wy + 2.2);
  const b3 = Math.round(wy + 5.6);
  for (let dx = -2; dx <= 2; dx += 1) {
    const curve = Math.abs(dx) === 2 ? -1 : 0;
    if (spec.isSnowy) {
      if (dx % 2 === 0) {
        px(grid, wx + dx, b1 + curve, 'f');
        px(grid, wx + dx - 1, b2 + curve, 'X');
        px(grid, wx + dx, b3 + curve, 'X');
      }
    } else if (spec.isBarn) {
      px(grid, wx + dx, b1 + curve, dx % 2 === 0 ? 'c' : 'C');
      px(grid, wx + dx, b2 + curve, dx % 2 === 0 ? 'D' : 'L');
      px(grid, wx + dx - 1, b3 + curve, 'D');
    } else if (spec.hasMoonRim) {
      px(grid, wx + dx, b1 + curve, dx === -2 ? 'C' : 'X');
      px(grid, wx + dx, b2 + curve, dx === 0 ? 'C' : 'X');
      px(grid, wx + dx - 1, b3 + curve, 'X');
    } else {
      px(grid, wx + dx, b1 + curve, 'X');
      px(grid, wx + dx, b1 + curve - 1, dx <= 0 ? 'H' : 'L');
      px(grid, wx + dx, b2 + curve, 'X');
      px(grid, wx + dx, b2 + curve - 1, 'L');
      px(grid, wx + dx - 1, b3 + curve, 'X');
    }
  }
}

function drawCelebrationWing(grid, spec, side, cx, bodyCy, ph) {
  // Broad, plush, feathered upward V-flap celebration wing!
  // side: -1 = near (left), +1 = far (right)
  const flap = Math.cos(ph * 2);
  const sway = Math.sin(ph * 2);
  const sx = cx + side * 4.8;
  const sy = bodyCy - 4.4;

  const wristX = cx + side * (12.2 + sway * 1.1);
  const wristY = bodyCy - 9.8 - flap * 2.8;

  const tipX = cx + side * (19.0 + sway * 1.3);
  const tipY = bodyCy - 14.4 - flap * 3.8;

  // Broad full wing chord (armpit -> elbow -> wrist -> tip -> lush trailing secondary feathers!)
  const armpitX = cx + side * 6.4;
  const armpitY = bodyCy + 5.2;
  const elbowX = cx + side * (13.4 + sway * 0.8);
  const elbowY = bodyCy + 0.6 - flap * 1.6;

  // Inner plush covert fan (shoulder -> armpit -> elbow -> wrist)
  fillTriangle(grid, sx, sy, armpitX, armpitY, elbowX, elbowY, (x, y, w0, w1, w2) => {
    if (spec.isSnowy) return w1 > 0.5 ? 'M' : 'L';
    if (spec.isBarn) return w0 > 0.45 ? 'C' : 'L';
    return side < 0 ? (w0 > 0.45 ? 'L' : 'M') : 'D';
  });
  fillTriangle(grid, sx, sy, elbowX, elbowY, wristX, wristY, (x, y, w0, w1, w2) => {
    if (spec.hasMoonRim && w2 > 0.65 && w1 < 0.22) return 'H';
    if (spec.isSnowy) return w2 > 0.55 ? 'H' : 'L';
    if (spec.isBarn) return w0 + w2 > 0.6 ? 'C' : 'L';
    return side < 0 ? (w2 > 0.35 ? 'L' : 'M') : w2 > 0.4 ? 'M' : 'D';
  });

  // Broad outer primary wing blade (wrist -> elbow -> tip)
  fillTriangle(grid, wristX, wristY, elbowX, elbowY, tipX, tipY, (x, y, w0, w1, w2) => {
    if (spec.isSnowy) {
      if (w2 > 0.68) return 'X';
      return w1 > 0.48 ? 'M' : 'L';
    }
    if (spec.hasMoonRim && w0 > 0.65 && w1 < 0.22) return 'H';
    if (w2 > 0.7) return 'X';
    return side < 0 ? (w2 > 0.4 ? 'M' : 'L') : 'D';
  });

  // 4 distinct sculpted primary flight feathers fanning cleanly along the outer trailing edge!
  for (let i = 0; i < 4; i += 1) {
    const fBaseX = wristX + side * (1.8 - i * 1.1);
    const fBaseY = wristY + 1.4 + i * 2.4;
    const fTipX = tipX - side * (i * 1.4);
    const fTipY = tipY + i * 3.4;
    fillCapsule(grid, fBaseX, fBaseY, fTipX, fTipY, 1.5, 0.85, (x, y, nx, ny, d, u) => {
      if (spec.isSnowy) return u > 0.66 ? 'X' : 'L';
      if (u > 0.72) return 'X';
      return side < 0 ? (u < 0.35 ? 'L' : 'M') : 'D';
    });
  }

  // Crisp wing-covert separation arc on the near wing
  if (side < 0) {
    const midX = (sx + wristX) * 0.5;
    const midY = (sy + elbowY) * 0.5;
    px(grid, midX - 2, midY, 'X');
    px(grid, midX - 1, midY + 1, 'X');
    px(grid, midX, midY + 1, 'X');
    px(grid, midX + 1, midY + 2, 'X');
  }

  // Bright leading-edge wing bone highlight
  fillCapsule(grid, sx, sy - 0.6, wristX, wristY - 0.5, 0.9, 0.7, () =>
    spec.isBarn ? 'C' : side < 0 ? 'H' : 'L',
  );
}

function drawMantlingWing(grid, spec, side, cx, bodyCy, frameIdx) {
  // Dramatic defensive owl "mantling" cloak: high arched shoulders sweeping wide & downward!
  const quiver = (frameIdx % 2 === 0 ? 1 : -1) * side;
  const sx = cx + side * 4.4;
  const sy = bodyCy - 5.2;
  const highArchX = cx + side * 12.6;
  const highArchY = bodyCy - 6.4 + quiver * 0.5;
  const outerX = cx + side * 19.2;
  const outerY = bodyCy + 4.8 + quiver * 0.8;
  const innerX = cx + side * 6.2;
  const innerY = bodyCy + 6.6;

  // High arched defensive shoulder hood
  fillTriangle(grid, sx, sy, innerX, innerY, highArchX, highArchY, (x, y, w0, w1, w2) => {
    if (spec.hasMoonRim && w2 > 0.66 && w1 < 0.25) return 'H';
    if (spec.isSnowy) return w1 > 0.55 ? 'M' : 'L';
    if (spec.isBarn) return w2 > 0.42 ? 'C' : 'L';
    return side < 0 ? (w2 > 0.38 ? 'L' : 'M') : 'D';
  });

  // Wide sweeping downward cloak
  fillTriangle(grid, highArchX, highArchY, innerX, innerY, outerX, outerY, (x, y, w0, w1, w2) => {
    if (spec.isSnowy) return w2 > 0.62 ? 'X' : 'D';
    if (w2 > 0.66) return 'X';
    return side < 0 ? (Math.round(y) % 3 === 0 ? 'D' : 'M') : 'D';
  });

  // 4 stepped downward primary flight feathers fanning cleanly along bottom edge
  for (let i = 0; i < 4; i += 1) {
    const u = i / 3;
    const fx0 = highArchX + (innerX - highArchX) * u * 0.58;
    const fy0 = highArchY + 3.2 + u * 2.8;
    const fx1 = outerX - side * (i * 2.9);
    const fy1 = outerY + 2.4 + (i === 1 ? 1.4 : i * 0.5);
    fillCapsule(grid, fx0, fy0, fx1, fy1, 1.4, 0.8, (x, y, nx, ny, d, t) => {
      if (spec.isSnowy) return t > 0.64 ? 'X' : 'L';
      if (t > 0.68) return 'X';
      return side < 0 ? (t < 0.35 ? 'L' : 'D') : 'X';
    });
  }

  // Highlighted top ridge of arched defensive shoulder
  fillCapsule(grid, sx, sy - 0.5, highArchX, highArchY - 0.3, 0.85, 0.65, () =>
    spec.isBarn ? 'C' : side < 0 ? 'H' : 'L',
  );
}

/* ============================================================================
   TALONS, EAR TUFTS, HOOKED BEAK & SOULFUL MULTI-PIXEL EYES
   ============================================================================ */

function drawTalon(grid, spec, tx, ty) {
  // Feathered ankle tuft ("owl pants")
  if (spec.hasFluffyBoots) {
    // Snowy Owl's plush rounded fluffy white feathered snow-boots!
    fillEllipse(grid, tx, ty - 2.6, 2.8, 2.4, (x, y, nx, ny) => (ny > 0.45 ? 'M' : 'H'));
  } else {
    fillEllipse(grid, tx, ty - 2.3, 2.1, 1.6, (x, y, nx, ny) => (ny > 0.4 ? 'D' : 'M'));
  }

  // Sculpted 3-toed gripping raptor talon grounded cleanly at ty..ty+1 (y = 43..44)
  px(grid, tx, ty - 1, 'k');
  px(grid, tx - 2, ty, 'K');
  px(grid, tx - 1, ty, 'K');
  px(grid, tx, ty, 'K');
  px(grid, tx + 1, ty, 'K');
  px(grid, tx + 2, ty, 'k');

  // Curved dark claw tips grounded at y = 44
  px(grid, tx - 2, ty + 1, 'O');
  px(grid, tx, ty + 1, 'k');
  px(grid, tx + 2, ty + 1, 'O');
}

function drawOwlTufts(grid, spec, hx, hy, state, frameIdx) {
  if (spec.tuftStyle === 'none') return;

  const isAlert = state === 'needs_you';
  const isIssue = state === 'issue';
  const isWaiting = state === 'waiting';
  const isDone = state === 'done';

  let len = 6.2;
  let spread = 4.2;
  let baseThick = 3.4;

  if (spec.tuftStyle === 'sovereign') {
    len = 7.4;
    spread = 5.4;
    baseThick = 3.6;
  } else if (spec.tuftStyle === 'tall') {
    len = 7.4;
    spread = 3.6;
    baseThick = 4.0;
  } else if (spec.tuftStyle === 'fierce') {
    len = 8.0;
    spread = 5.8;
    baseThick = 3.4;
  } else if (spec.tuftStyle === 'screech_guard') {
    len = 5.5;
    spread = 4.2;
    baseThick = 3.8;
  } else if (spec.tuftStyle === 'starlight') {
    len = 6.5;
    spread = 4.4;
    baseThick = 3.2;
  }

  let lift = 0;
  let sweepBack = 0;
  if (isAlert) {
    lift = 1.9;
    spread -= 0.8;
  } else if (isIssue) {
    lift = -3.4;
    sweepBack = 3.2;
  } else if (isWaiting) {
    lift = -1.6;
    sweepBack = 1.0;
  } else if (isDone) {
    lift = frameIdx % 4 < 2 ? 1.4 : 0.4;
  }

  // Near (left) dramatic feathered ear horn
  const lTipX = hx - 4.4 - spread - sweepBack;
  const lTipY = Math.max(3.0, hy - 4.4 - len - lift);
  fillTriangle(
    grid,
    hx - 7.0,
    hy - 2.6,
    hx - 7.0 + baseThick,
    hy - 5.8,
    lTipX,
    lTipY,
    (x, y, w0, w1, w2) => {
      if (spec.tuftStyle === 'sovereign') {
        if (w2 > 0.56) return 'C';
        if (w2 > 0.34 && w1 > w0) return 'T';
        return w0 > w1 ? 'L' : 'M';
      }
      if (spec.hasMoonRim && w2 > 0.55 && w0 > w1 * 0.8) return 'C';
      if (spec.tuftStyle === 'fierce' && w2 > 0.62) return 'T';
      if (spec.tuftStyle === 'tall') {
        if (w0 > 0.62) return 'X';
        return w1 > 0.36 ? 'H' : 'T';
      }
      if (w2 > 0.74) return 'X';
      return w1 > w0 ? 'T' : 'M';
    },
  );

  // Far (right) feathered ear horn (foreshortened for 3/4 depth)
  const rTipX = hx + 4.4 + spread * 0.78 + sweepBack * 0.5;
  const rTipY = Math.max(3.4, hy - 4.0 - len * 0.88 - lift);
  fillTriangle(
    grid,
    hx + 6.8 - baseThick,
    hy - 5.6,
    hx + 7.0,
    hy - 2.4,
    rTipX,
    rTipY,
    (x, y, w0, w1, w2) => {
      if (spec.tuftStyle === 'sovereign') {
        if (w2 > 0.56) return 'C';
        if (w2 > 0.34) return 'c';
        return 'D';
      }
      if (spec.hasMoonRim && w2 > 0.62) return 'H';
      if (spec.tuftStyle === 'fierce' && w2 > 0.62) return 'T';
      if (w2 > 0.74) return 'X';
      return w0 > w1 ? 'M' : 'D';
    },
  );
}

function drawHookedBeak(grid, hx, hy) {
  const bx = Math.round(hx + 0.9);
  const by = Math.round(hy + 0.6);
  // Crisp 3x4 curved raptor owl beak with bright ridge, shaded curve, and single sharp overhanging hook
  px(grid, bx - 1, by, 'B');
  px(grid, bx, by, 'B');
  px(grid, bx + 1, by, 'b');

  px(grid, bx - 1, by + 1, 'b');
  px(grid, bx, by + 1, 'B');
  px(grid, bx + 1, by + 1, 'B');

  px(grid, bx, by + 2, 'b');
  px(grid, bx + 1, by + 2, 'b');

  // Single razor-sharp overhanging raptor hook tip!
  px(grid, bx + 1, by + 3, 'O');
}

function drawOwlEyes(grid, spec, hx, hy, state, frameIdx, lights, pal) {
  const isBlink = state === 'working' && frameIdx === 6;
  const ey = Math.round(hy - 0.5);
  const nearX = Math.round(hx - 3.3);
  const farX = Math.round(hx + 4.3);

  // Sculpted upper brow arch over both sockets
  if (state !== 'done' && state !== 'issue') {
    for (let dx = -2; dx <= 2; dx += 1) {
      px(grid, nearX + dx, ey - 2, Math.abs(dx) === 2 ? 'X' : 'O');
    }
    for (let dx = -1; dx <= 2; dx += 1) {
      px(grid, farX + dx, ey - 2, dx === 2 || dx === -1 ? 'X' : 'O');
    }
  }

  if (state === 'waiting') {
    const drowsyClosed = frameIdx >= 4 && frameIdx <= 6;
    if (drowsyClosed) {
      px(grid, nearX - 2, ey, 'X');
      px(grid, nearX - 1, ey + 1, 'O');
      px(grid, nearX, ey + 1, 'O');
      px(grid, nearX + 1, ey, 'X');

      px(grid, farX - 1, ey, 'X');
      px(grid, farX, ey + 1, 'O');
      px(grid, farX + 1, ey + 1, 'O');
      px(grid, farX + 2, ey, 'X');
    } else {
      // Half-lidded serene resting eyes
      px(grid, nearX - 2, ey - 1, 'X');
      px(grid, nearX - 1, ey - 1, 'O');
      px(grid, nearX, ey - 1, 'O');
      px(grid, nearX + 1, ey - 1, 'O');
      px(grid, nearX - 1, ey, 'E');
      px(grid, nearX, ey, 'O');
      px(grid, nearX + 1, ey, 'e');
      px(grid, nearX - 1, ey + 1, 'X');
      px(grid, nearX, ey + 1, 'e');
      px(grid, nearX + 1, ey + 1, 'X');

      px(grid, farX - 1, ey - 1, 'O');
      px(grid, farX, ey - 1, 'O');
      px(grid, farX + 1, ey - 1, 'O');
      px(grid, farX, ey, 'E');
      px(grid, farX + 1, ey, 'O');
      px(grid, farX, ey + 1, 'X');
      px(grid, farX + 1, ey + 1, 'X');
    }
    return;
  }

  if (isBlink) {
    px(grid, nearX - 2, ey, 'X');
    px(grid, nearX - 1, ey + 1, 'O');
    px(grid, nearX, ey + 1, 'O');
    px(grid, nearX + 1, ey + 1, 'O');
    px(grid, nearX + 2, ey, 'X');

    px(grid, farX - 1, ey, 'X');
    px(grid, farX, ey + 1, 'O');
    px(grid, farX + 1, ey + 1, 'O');
    px(grid, farX + 2, ey, 'X');
    return;
  }

  if (state === 'done') {
    // High-contrast joyful arched ^ ^ crescent eyes anchored on dark socket pixels
    px(grid, nearX - 2, ey + 1, 'X');
    px(grid, nearX - 1, ey, 'e');
    px(grid, nearX, ey - 1, 'E');
    px(grid, nearX + 1, ey, 'e');
    px(grid, nearX + 2, ey + 1, 'X');
    px(grid, nearX - 1, ey + 1, 'X');
    px(grid, nearX, ey, 'O');
    px(grid, nearX + 1, ey + 1, 'X');

    px(grid, farX - 1, ey + 1, 'X');
    px(grid, farX, ey, 'e');
    px(grid, farX + 1, ey - 1, 'E');
    px(grid, farX + 2, ey, 'e');
    px(grid, farX, ey + 1, 'X');
    px(grid, farX + 1, ey, 'O');

    lights.push([nearX, ey, 3.0, pal.E, 0.16]);
    lights.push([farX + 1, ey, 2.4, pal.E, 0.12]);
    return;
  }

  if (state === 'issue') {
    const hot = frameIdx % 2 === 0;
    // Fierce defensive angled crimson alert eyes
    px(grid, nearX - 2, ey - 2, 'O');
    px(grid, nearX - 1, ey - 1, 'O');
    px(grid, nearX, ey - 1, 'O');
    px(grid, nearX + 1, ey, 'O');

    px(grid, nearX - 2, ey - 1, 'X');
    px(grid, nearX - 2, ey, 'e');
    px(grid, nearX - 1, ey, hot ? 'E' : 'e');
    px(grid, nearX, ey, 'W');
    px(grid, nearX - 2, ey + 1, 'X');
    px(grid, nearX - 1, ey + 1, 'e');
    px(grid, nearX, ey + 1, hot ? 'E' : 'e');
    px(grid, nearX + 1, ey + 1, 'X');
    px(grid, nearX - 1, ey + 2, 'X');
    px(grid, nearX, ey + 2, 'X');

    px(grid, farX + 2, ey - 2, 'O');
    px(grid, farX + 1, ey - 1, 'O');
    px(grid, farX, ey - 1, 'O');
    px(grid, farX - 1, ey, 'O');

    px(grid, farX, ey, hot ? 'W' : 'E');
    px(grid, farX + 1, ey, hot ? 'E' : 'e');
    px(grid, farX + 2, ey, 'X');
    px(grid, farX, ey + 1, 'e');
    px(grid, farX + 1, ey + 1, 'E');
    px(grid, farX + 2, ey + 1, 'X');
    px(grid, farX, ey + 2, 'X');
    px(grid, farX + 1, ey + 2, 'X');

    lights.push([nearX - 1, ey, 3.4, pal.E, hot ? 0.22 : 0.12]);
    lights.push([farX + 1, ey, 2.6, pal.E, hot ? 0.18 : 0.10]);
    return;
  }

  // WORKING & NEEDS_YOU: Lush 5x5 sculpted jewel owl eyes with dark socket ring, glowing iris, pupil & crisp glint!
  const isAlert = state === 'needs_you';
  const glint = isAlert ? frameIdx % 4 < 2 : frameIdx === 2 || frameIdx === 3;

  // --- NEAR EYE (5x5 sculpted jewel) ---
  px(grid, nearX - 2, ey - 1, 'X');
  px(grid, nearX - 2, ey, 'X');
  px(grid, nearX - 2, ey + 1, 'X');
  px(grid, nearX + 2, ey - 1, 'X');
  px(grid, nearX + 2, ey, 'X');
  px(grid, nearX + 2, ey + 1, 'X');
  px(grid, nearX - 1, ey + 2, 'X');
  px(grid, nearX, ey + 2, 'e');
  px(grid, nearX + 1, ey + 2, 'X');

  px(grid, nearX - 1, ey - 1, 'W'); // crisp specular glint
  px(grid, nearX, ey - 1, glint ? 'W' : 'E');
  px(grid, nearX + 1, ey - 1, 'E');

  px(grid, nearX - 1, ey, 'E');
  px(grid, nearX, ey, 'O');
  px(grid, nearX + 1, ey, isAlert ? 'E' : 'O');

  px(grid, nearX - 1, ey + 1, 'e');
  px(grid, nearX, ey + 1, isAlert ? 'E' : 'O');
  px(grid, nearX + 1, ey + 1, glint ? 'E' : 'e');

  // --- FAR EYE (4x5 foreshortened jewel) ---
  px(grid, farX - 1, ey - 1, 'X');
  px(grid, farX - 1, ey, 'X');
  px(grid, farX - 1, ey + 1, 'X');
  px(grid, farX + 2, ey - 1, 'X');
  px(grid, farX + 2, ey, 'X');
  px(grid, farX + 2, ey + 1, 'X');
  px(grid, farX, ey + 2, 'X');
  px(grid, farX + 1, ey + 2, 'X');

  px(grid, farX, ey - 1, 'W');
  px(grid, farX + 1, ey - 1, 'E');
  px(grid, farX, ey, 'O');
  px(grid, farX + 1, ey, isAlert ? 'E' : 'O');
  px(grid, farX, ey + 1, 'e');
  px(grid, farX + 1, ey + 1, 'E');

  lights.push([nearX, ey, isAlert ? 3.5 : 2.8, pal.E, glint ? 0.22 : 0.14]);
  lights.push([farX + 1, ey, isAlert ? 2.6 : 2.0, pal.E, glint ? 0.16 : 0.10]);
}

/* ============================================================================
   RETIRED POSE — Cozy Sleepy Puffed-Up Roosting Owl Ball (y = 17..44)
   ============================================================================ */

function renderRetiredOwlBall(grid, arch, frameIdx) {
  const spec = OWL_SPECS[arch];
  const breatheY = frameIdx >= 4 && frameIdx <= 6 ? -0.8 : 0;
  const gy = 43;
  const cx = 23.0;
  const cy = gy - 10.6 + breatheY;

  // Tail feathers tucked neatly to lower-left
  fillTriangle(
    grid,
    cx - 10.5,
    cy + 4.2,
    cx - 16.5,
    gy - 1.2,
    cx - 6.5,
    gy - 1.5,
    (x, y, w0, w1, w2) => (w1 > 0.55 ? 'X' : 'D'),
  );

  // Cozy plump puffed-up sleeping owl body with organic oval chest bib
  fillEllipse(grid, cx, cy, 13.0, 9.8, (x, y, nx, ny) => {
    if (ny > 0.74) return spec.isSnowy ? 'D' : 'X';
    if (spec.hasMoonRim && ny < -0.78 && nx < 0.35) return 'H';
    if (isInsideOrganicChestBib(nx, ny) && ny > -0.18) {
      return ny > 0.38 ? 'r' : 'R';
    }
    if (spec.isSnowy) return ny < -0.35 ? 'H' : ny < 0.3 ? 'L' : 'M';
    return coatShade(nx, ny, -0.04);
  });

  drawChestFeatherTexture(grid, spec, cx, cy + 1.0, 11.5, 8.8, true);

  // Snug folded near wing wrapped warmly around side
  fillEllipse(grid, cx - 6.6, cy + 1.8, 5.4, 6.4, (x, y, nx, ny) => {
    if (spec.isSnowy && ny > 0.25 && Math.round(y) % 3 === 0) return 'f';
    if (spec.isBarn && ny < -0.15) return 'C';
    if (spec.hasMoonRim && nx < -0.75 && ny < 0.35) return 'H';
    return coatShade(nx, ny, -0.1);
  });
  px(grid, cx - 8, cy + 2, 'X');
  px(grid, cx - 7, cy + 3, 'X');
  px(grid, cx - 6, cy + 2, 'X');

  // Head nestled warmly down into chest plumage
  const hx = cx + 1.4;
  const hy = cy - 5.4 + breatheY * 0.45;
  fillEllipse(grid, hx, hy, 8.8, 6.8, (x, y, nx, ny) => {
    if (spec.hasMoonRim && ny < -0.78 && nx < 0.4) return 'H';
    if (spec.isBarn && ny < -0.15) return ny < -0.5 ? 'C' : 'c';
    if (spec.isSnowy) return ny > 0.7 ? 'M' : ny < -0.25 ? 'H' : 'L';
    return coatShade(nx, ny, 0.08);
  });

  // Facial disc (tucked)
  if (spec.isBarn) {
    fillEllipse(grid, hx - 1.7, hy + 0.2, 4.1, 3.7, 'f');
    fillEllipse(grid, hx + 3.5, hy + 0.2, 3.6, 3.6, 'f');
    fillTriangle(grid, hx - 5.2, hy + 1.2, hx + 6.5, hy + 1.2, hx + 1.1, hy + 5.6, 'f');

    fillEllipse(grid, hx - 1.7, hy + 0.2, 3.3, 3.0, 'R');
    fillEllipse(grid, hx + 3.5, hy + 0.2, 2.9, 2.9, 'R');
    fillTriangle(grid, hx - 4.2, hy + 1.1, hx + 5.5, hy + 1.1, hx + 1.1, hy + 4.7, 'R');
  } else {
    fillEllipse(grid, hx - 2.2, hy + 0.6, 3.7, 3.3, (x, y, nx, ny) =>
      nx * nx + ny * ny > 0.72 ? 'F' : ny > 0.5 ? 'r' : 'R',
    );
    fillEllipse(grid, hx + 3.9, hy + 0.6, 3.2, 3.2, (x, y, nx, ny) =>
      nx * nx + ny * ny > 0.72 ? 'F' : ny > 0.5 ? 'r' : 'R',
    );
  }

  // Relaxed drooped tufts for horned species
  if (spec.tuftStyle !== 'none') {
    fillTriangle(grid, hx - 6.8, hy - 2.4, hx - 10.6, hy - 3.8, hx - 3.8, hy - 4.8, 'M');
    fillTriangle(grid, hx + 3.8, hy - 4.4, hx + 8.8, hy - 3.6, hx + 6.0, hy - 1.8, 'D');
  }

  // Tucked beak
  px(grid, hx + 0.8, hy + 1.2, 'B');
  px(grid, hx + 1.8, hy + 1.2, 'B');
  px(grid, hx + 1.3, hy + 2.2, 'b');
  px(grid, hx + 1.8, hy + 3.0, 'O');

  // Peacefully shut curved sleeping eyes
  const sy = Math.round(hy + 0.2);
  px(grid, hx - 4, sy, 'X');
  px(grid, hx - 3, sy + 1, 'O');
  px(grid, hx - 2, sy + 1, 'O');
  px(grid, hx - 1, sy, 'X');

  px(grid, hx + 3, sy, 'X');
  px(grid, hx + 4, sy + 1, 'O');
  px(grid, hx + 5, sy + 1, 'O');
  px(grid, hx + 6, sy, 'X');

  // Cozy tucked talons grounded cleanly at y = 43..44
  drawTalon(grid, spec, cx - 3.0, gy);
  drawTalon(grid, spec, cx + 3.5, gy);

  applySelectiveOutline(grid, spec.isSnowy);
}

/* ============================================================================
   HEROIC 3/4 PERCHED NIGHT OWL RENDERER (48x48, filling y = 5..44)
   ============================================================================ */

function renderPerchedOwl(grid, arch, state, frameIdx, lights, pal) {
  const spec = OWL_SPECS[arch];
  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const breathe = frameIdx >= 3 && frameIdx <= 6 ? 1 : 0;

  const isWaiting = state === 'waiting';
  const isAlert = state === 'needs_you';
  const isDone = state === 'done';
  const isIssue = state === 'issue';

  const alertHop = isAlert && (frameIdx === 1 || frameIdx === 2) ? -1.4 : 0;
  const doneBob = isDone && (frameIdx === 2 || frameIdx === 3 || frameIdx === 6 || frameIdx === 7) ? -1.5 : 0;
  const shiverX = isIssue && (frameIdx === 1 || frameIdx === 5) ? (frameIdx === 1 ? -1 : 1) : 0;

  const cx = 23.0 + shiverX;
  const gy = 43 + alertHop + doneBob;

  const bodyRy = isWaiting ? 9.6 : isAlert ? 11.2 : isIssue ? 10.0 : 10.6;
  const bodyRx = isWaiting ? spec.bodyRx + 0.8 : isIssue ? spec.bodyRx + 1.2 : spec.bodyRx;
  const bodyCy = gy - 12.8 + (isWaiting ? 1.0 : 0) + breathe * 0.3;

  // --- LAYER 1: LAYERED BARRED TAIL FEATHERS (behind torso, grounded cleanly above y = 44) ---
  const tailSway = isDone ? Math.sin(ph * 2) * 1.8 : isIssue ? Math.sin(ph * 3) * 1.2 : Math.sin(ph) * 0.6;
  fillTriangle(
    grid,
    cx - 6.8,
    bodyCy + 5.0,
    cx - 1.0,
    bodyCy + 7.2,
    cx - 11.2 + tailSway,
    gy - 0.8,
    (x, y, w0, w1, w2) => {
      if (spec.isSnowy) {
        if (w2 > 0.62) return 'X';
        return Math.round(y) % 3 === 0 ? 'f' : 'M';
      }
      if (w2 > 0.66) return 'X';
      return Math.round(y) % 3 === 0 ? 'L' : 'D';
    },
  );
  fillTriangle(
    grid,
    cx - 5.2,
    bodyCy + 6.4,
    cx - 1.0,
    bodyCy + 7.8,
    cx - 7.4 + tailSway * 0.8,
    gy - 0.4,
    (x, y, w0, w1, w2) => (w2 > 0.62 ? 'X' : 'D'),
  );

  // --- LAYER 2: FAR WING (right edge, dramatic V-flap on done, wide arched mantle on issue) ---
  if (isDone) {
    drawCelebrationWing(grid, spec, 1, cx, bodyCy, ph);
  } else if (isIssue) {
    drawMantlingWing(grid, spec, 1, cx, bodyCy, frameIdx);
  } else if (isAlert) {
    fillEllipse(grid, cx + bodyRx - 0.4, bodyCy + 0.4, 3.6, 7.8, (x, y, nx, ny) =>
      spec.isSnowy ? (ny > 0.45 ? 'X' : 'M') : ny > 0.4 ? 'X' : 'D',
    );
  } else {
    fillEllipse(grid, cx + bodyRx - 1.5, bodyCy + 1.0, 2.8, 7.4, (x, y, nx, ny) =>
      spec.isSnowy ? (ny > 0.45 ? 'f' : 'M') : ny > 0.35 ? 'X' : 'D',
    );
  }

  // --- LAYER 3: SCULPTED OWL TORSO & ORGANIC PEAR-SHAPED BREAST PLUMAGE ---
  fillEllipse(grid, cx, bodyCy, bodyRx, bodyRy, (x, y, nx, ny) => {
    if (ny > 0.76) return spec.isSnowy ? 'D' : 'X';
    if (spec.hasMoonRim && ny < -0.76 && nx < 0.25) return 'H';

    if (isInsideOrganicChestBib(nx, ny)) {
      // Soft feathered edge transition along lower & outer breast perimeter
      const edgeDist = Math.hypot((nx - 0.16) / 0.56, (ny - 0.04) / 0.74);
      if (ny > 0.45 || edgeDist > 0.88) return 'r';
      return 'R';
    }

    if (spec.isSnowy) {
      return ny < -0.35 ? 'H' : ny < 0.3 ? 'L' : 'M';
    }
    if (spec.isBarn && ny < -0.22 && nx < 0.2) {
      return 'C';
    }
    return coatShade(nx, ny, 0.02);
  });

  // Hand-crafted scalloped / barred / speckled / crested chest feathers
  drawChestFeatherTexture(grid, spec, cx, bodyCy, bodyRx, bodyRy, false);

  // --- LAYER 4: NEAR WING (left flank, layered coverts + animated flap/mantle/rustle) ---
  const rustleY = state === 'working' && (frameIdx === 4 || frameIdx === 5) ? 0.9 : 0;
  if (isDone) {
    drawCelebrationWing(grid, spec, -1, cx, bodyCy, ph);
  } else if (isIssue) {
    drawMantlingWing(grid, spec, -1, cx, bodyCy, frameIdx);
  } else {
    const fanOut = isAlert ? -1.6 : 0;
    drawFoldedNearWing(grid, spec, cx, bodyCy, bodyRx, fanOut, rustleY);
  }

  // --- LAYER 5: GROUNDED TALONS (y = 43..44) ---
  drawTalon(grid, spec, cx - 3.2, gy);
  drawTalon(grid, spec, cx + 3.6, gy);

  // --- LAYER 6: SCULPTED 3/4 OWL HEAD, FACIAL DISC, BEAK, TUFTS & SOULFUL EYES ---
  const headTiltX = state === 'working' && frameIdx >= 2 && frameIdx <= 5 ? 0.7 : 0;
  const headTiltY = state === 'working' && (frameIdx === 3 || frameIdx === 4) ? 0.5 : 0;
  const headLift = isAlert ? -1.4 : isWaiting ? 1.2 : isIssue ? 1.4 : isDone ? -0.6 : 0;

  const hx = cx + 0.8 + headTiltX;
  const hy = bodyCy - 12.0 + headLift + headTiltY + breathe * 0.25;

  // Dramatic species-distinct ear tufts behind/atop skull
  drawOwlTufts(grid, spec, hx, hy, state, frameIdx);

  // Main sculpted owl skull dome
  fillEllipse(grid, hx, hy, spec.headRx, spec.headRy, (x, y, nx, ny) => {
    // Razor-crisp 1px luminous moonlit crown rim for Starlight Owl (no thick helmet band!)
    if (spec.hasMoonRim && ny < -0.82 && nx > -0.58 && nx < 0.45) return 'C';
    if (spec.isSnowy) {
      // Authentic sparse Arctic crescent flecks across top dome (keeps face snowy & plush!)
      const rx = Math.round(x);
      const ry = Math.round(y);
      if (ny < -0.52 && (rx + Math.floor(ry / 2) * 3) % 5 === 0 && ry % 2 === 0) return 'f';
      return ny > 0.72 ? 'M' : ny < -0.25 ? 'H' : 'L';
    }
    if (spec.isBarn) {
      // Smooth warm golden-buff Barn Owl crown arching over the entire upper skull!
      if (ny < -0.18) return ny < -0.55 ? 'C' : nx > 0.45 ? 'c' : 'C';
      return nx > 0.4 ? 'D' : 'L';
    }
    if (ny > 0.76) return 'D';
    return coatShade(nx, ny, 0.08);
  });

  // Dramatic species-distinct facial feather discs!
  if (spec.discStyle === 'heart') {
    // Barn Owl: unmistakable snowy white heart-shaped facial disc with warm golden-russet border!
    fillEllipse(grid, hx - 2.6, hy - 0.6, 4.6, 4.4, 'f');
    fillEllipse(grid, hx + 3.8, hy - 0.6, 4.0, 4.3, 'f');
    fillTriangle(grid, hx - 6.6, hy + 1.0, hx + 7.4, hy + 1.0, hx + 1.0, hy + 6.4, 'f');

    fillEllipse(grid, hx - 2.6, hy - 0.6, 4.1, 3.9, 'F');
    fillEllipse(grid, hx + 3.8, hy - 0.6, 3.5, 3.8, 'F');
    fillTriangle(grid, hx - 5.8, hy + 1.0, hx + 6.6, hy + 1.0, hx + 1.0, hy + 5.7, 'F');

    fillEllipse(grid, hx - 2.5, hy - 0.5, 3.4, 3.3, 'R');
    fillEllipse(grid, hx + 3.7, hy - 0.5, 2.9, 3.2, 'R');
    fillTriangle(
      grid,
      hx - 4.9,
      hy + 0.9,
      hx + 5.8,
      hy + 0.9,
      hx + 1.0,
      hy + 4.9,
      (x, y, w0, w1, w2) => (w2 > 0.75 ? 'r' : 'R'),
    );
    // Crisp heart center cleft at forehead
    px(grid, hx + 0.8, hy - 4.4, 'f');
    px(grid, hx + 0.8, hy - 3.4, 'F');
  } else {
    // Twin sculpted raptor facial discs with distinct feathered rim framing both eyes
    const discRxL = spec.isSnowy ? 4.3 : 4.0;
    const discRy = spec.isSnowy ? 3.9 : 3.7;
    const discRxR = spec.isSnowy ? 3.7 : 3.5;

    fillEllipse(grid, hx - 2.9, hy + 0.1, discRxL, discRy, (x, y, nx, ny, d) => {
      if (d > 0.82) return spec.isSnowy ? 'F' : ny > 0.3 ? 'f' : 'F';
      return ny > 0.65 ? 'r' : 'R';
    });
    fillEllipse(grid, hx + 4.0, hy + 0.1, discRxR, discRy - 0.1, (x, y, nx, ny, d) => {
      if (d > 0.82) return spec.isSnowy ? 'F' : ny > 0.3 ? 'f' : 'F';
      return ny > 0.65 ? 'r' : 'R';
    });

    // Species-specific dramatic brow V-feathers framing the bridge
    if (spec.discStyle === 'brow' || spec.discStyle === 'horned') {
      const browCol = spec.tuftStyle === 'sovereign' ? 'C' : spec.discStyle === 'brow' ? 'T' : 'H';
      const browOuter = spec.tuftStyle === 'sovereign' ? 'T' : spec.discStyle === 'brow' ? 'C' : 'T';
      px(grid, hx + 0.6, hy - 1.6, browCol);
      px(grid, hx - 0.5, hy - 2.6, browCol);
      px(grid, hx - 1.7, hy - 3.5, browOuter);
      px(grid, hx - 2.8, hy - 3.9, browOuter);
      px(grid, hx + 1.7, hy - 2.6, browCol);
      px(grid, hx + 2.9, hy - 3.5, browOuter);
      px(grid, hx + 3.9, hy - 3.9, browOuter);
    } else {
      px(grid, hx + 0.8, hy - 2.2, 'M');
      px(grid, hx + 0.8, hy - 1.2, 'D');
    }
  }

  // Unmistakable hooked owl beak at 3/4 bridge
  drawHookedBeak(grid, hx, hy);

  // Large soulful multi-pixel owl eyes with specular glints
  drawOwlEyes(grid, spec, hx, hy, state, frameIdx, lights, pal);

  // Crisp selective tinted ink outline
  applySelectiveOutline(grid, spec.isSnowy);
}

function renderOwlFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  if (state === 'retired') {
    renderRetiredOwlBall(grid, arch, frameIdx);
  } else {
    renderPerchedOwl(grid, arch, state, frameIdx, lights, pal);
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
      p.glow(lx, ly, lr, lcol, Math.min(0.24, lk * (mod.glowK / 0.16)));
    }
    p.glow(23, 44, 7.5, pal.G, 0.05 * mod.glowK);
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function renderSpecialOwlFrame(arch, frameIdx) {
  const poseState = frameIdx <= 3 ? 'needs_you' : frameIdx <= 8 ? 'done' : 'working';
  const grid = createGrid();
  const pal = buildPaletteMap(arch, poseState);
  const lights = [];

  renderPerchedOwl(grid, arch, poseState, frameIdx % FRAMES, lights, pal);

  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  const burst = frameIdx >= 4 && frameIdx <= 9 ? (frameIdx - 4) / 5 : 0;
  const fade = frameIdx >= 9 ? 1 - (frameIdx - 9) / 3 : 1;

  // Back-layer plume/ward rings
  if (arch === 'coordinator' && frameIdx >= 3 && frameIdx <= 10) {
    const r = 6 + (frameIdx - 3) * 1.9;
    const a = Math.max(0.15, (1 - (frameIdx - 3) / 8) * 0.85);
    for (let i = 0; i < 12; i += 1) {
      const ang = (i / 12) * Math.PI * 2 + frameIdx * 0.3;
      const x = Math.round(24 + Math.cos(ang) * r);
      const y = Math.round(24 + Math.sin(ang) * r);
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.dot(x, y, i % 3 === 0 ? hex('#ffd866') : hex('#38bdf8'), a);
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
    p.glow(lx, ly, lr, lcol, Math.min(0.28, lk * 1.15));
  }

  if (arch === 'alpha' && frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    for (let i = 0; i < 8; i += 1) {
      const ang = (i / 8) * Math.PI * 2 + k * 1.5;
      const x = Math.round(24 + Math.cos(ang) * (7 + k * 9));
      const y = Math.round(26 + Math.sin(ang) * (5 + k * 6));
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.px(x, y, i % 2 === 0 ? hex('#fde68a') : hex('#f97316'));
      }
    }
    p.glow(24, 26, 9, hex('#f97316'), 0.26 * (1 - k * 0.5));
  } else if (arch === 'tracker' && frameIdx >= 2 && frameIdx <= 9) {
    for (let dy = -4; dy <= 4; dy += 2) {
      const x0 = Math.max(4, 15 - (frameIdx % 4) * 2);
      p.line(x0, 24 + dy, Math.min(44, x0 + 10), 24 + dy, dy === 0 ? hex('#ffffff') : hex('#22d3ee'), 0.8 * fade);
    }
    p.glow(24, 24, 7, hex('#22d3ee'), 0.24 * fade);
  } else if (arch === 'hunter' && frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    const r = 5 + k * 10;
    for (let i = 0; i < 10; i += 1) {
      const ang = (i / 10) * Math.PI * 2;
      const x = Math.round(24 + Math.cos(ang) * r);
      const y = Math.round(20 + Math.sin(ang) * r * 0.8);
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.dot(x, y, i % 2 === 0 ? hex('#e879f9') : hex('#a855f7'), 0.85 * (1 - k * 0.5));
      }
    }
    p.glow(24, 20, r + 2, hex('#a855f7'), 0.26 * (1 - k * 0.5));
  } else if (arch === 'arctic' && frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    for (let i = 0; i < 8; i += 1) {
      const ang = (i / 8) * Math.PI * 2 + k * 2.0;
      const x = Math.round(24 + Math.cos(ang) * (7 + k * 9));
      const y = Math.round(25 + Math.sin(ang) * (6 + k * 7));
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#60a5fa'));
      }
    }
    p.glow(24, 25, 9, hex('#60a5fa'), 0.25 * (1 - k * 0.5));
  } else if (arch === 'watcher' && frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    p.disc(24, 17, 2.5 + burst, hex('#fde047'), 0.35 * (1 - k * 0.5));
    for (let i = 0; i < 6; i += 1) {
      const ang = (i / 6) * Math.PI * 2 + k;
      const x = Math.round(24 + Math.cos(ang) * (8 + k * 7));
      const y = Math.round(18 + Math.sin(ang) * (6 + k * 5));
      if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
        p.px(x, y, i % 2 === 0 ? hex('#fde047') : hex('#818cf8'));
      }
    }
    p.glow(24, 18, 9, hex('#818cf8'), 0.26 * (1 - k * 0.5));
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function measureOpaqueBounds(rgba, w, h) {
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (rgba[(y * w + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, maxX, minY, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/* ============================================================================
   STRIP PACKER, MARKETPLACE 448x252 SHOWCASE BANNER & INSPECTION SHEETS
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

function buildMarketplaceBanner(renderedMap) {
  // Exact 448x252 (16:9) Marketplace showcase banner
  // Dark studio backdrop (#0d1220 -> #151c2e), subtle floor shadows, all 7 owls at exact 2x integer scale (96x96)
  const BW = 448;
  const BH = 252;
  const out = new Uint8ClampedArray(BW * BH * 4);

  for (let y = 0; y < BH; y += 1) {
    const t = y / (BH - 1);
    const baseR = 13 + (21 - 13) * t;
    const baseG = 18 + (28 - 18) * t;
    const baseB = 32 + (46 - 32) * t;
    for (let x = 0; x < BW; x += 1) {
      const dx = (x - BW * 0.5) / (BW * 0.52);
      const dy = (y - BH * 0.46) / (BH * 0.58);
      const radial = Math.max(0, 1 - (dx * dx + dy * dy));
      const lift = radial * 7.5;
      const o = (y * BW + x) * 4;
      out[o] = Math.min(255, Math.round(baseR + lift * 0.75));
      out[o + 1] = Math.min(255, Math.round(baseG + lift * 0.9));
      out[o + 2] = Math.min(255, Math.round(baseB + lift * 1.25));
      out[o + 3] = 255;
    }
  }

  const drawFloorShadow = (cx, cy, rx, ry) => {
    const x0 = Math.max(0, Math.floor(cx - rx - 2));
    const x1 = Math.min(BW - 1, Math.ceil(cx + rx + 2));
    const y0 = Math.max(0, Math.floor(cy - ry - 2));
    const y1 = Math.min(BH - 1, Math.ceil(cy + ry + 2));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const d2 = nx * nx + ny * ny;
        if (d2 >= 1) continue;
        const alpha = (1 - d2) * (1 - d2) * 0.50;
        const o = (y * BW + x) * 4;
        out[o] = Math.round(4 * alpha + out[o] * (1 - alpha));
        out[o + 1] = Math.round(7 * alpha + out[o + 1] * (1 - alpha));
        out[o + 2] = Math.round(14 * alpha + out[o + 2] * (1 - alpha));
      }
    }
  };

  const blitExact2x = (src, dstX, dstY) => {
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const si = (y * W + x) * 4;
        const a = src[si + 3] / 255;
        if (a <= 0) continue;
        for (let zy = 0; zy < 2; zy += 1) {
          for (let zx = 0; zx < 2; zx += 1) {
            const pxX = dstX + x * 2 + zx;
            const pxY = dstY + y * 2 + zy;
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

  const topRow = ['coordinator', 'alpha', 'tracker', 'hunter'];
  const topXs = [20, 124, 228, 332];
  const topY = 18;
  topRow.forEach((arch, i) => {
    drawFloorShadow(topXs[i] + 46, topY + 89, 29, 6.5);
    blitExact2x(renderedMap[`${arch}:working`][0], topXs[i], topY);
  });

  const botRow = ['sentinel', 'arctic', 'watcher'];
  const botXs = [64, 176, 288];
  const botY = 134;
  botRow.forEach((arch, i) => {
    drawFloorShadow(botXs[i] + 46, botY + 89, 29, 6.5);
    blitExact2x(renderedMap[`${arch}:working`][0], botXs[i], botY);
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
    blit(workFrames[2], STATES.length + 0, rIdx);
    blit(workFrames[4], STATES.length + 1, rIdx);
    blit(workFrames[6], STATES.length + 2, rIdx);
    blit(renderedMap[`${arch}:done`][2], STATES.length + 3, rIdx);
  });

  return encodePNG(sheetW, sheetH, out);
}

function buildScalePreview(renderedMap) {
  const stripH = 164;
  const colW = 112;
  const sheetW = ARCHETYPES.length * colW + 24;
  const sheetH = stripH * 2;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);

  for (let y = 0; y < sheetH; y += 1) {
    const isLight = y >= stripH;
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
    const bx = 12 + idx * colW;
    blitScaled(src, bx + 4, 8, 96);
    blitScaled(src, bx + 8, 108, 48);
    blitScaled(src, bx + 64, 118, 32);
    blitScaled(src, bx + 4, stripH + 8, 96);
    blitScaled(src, bx + 8, stripH + 108, 48);
    blitScaled(src, bx + 64, stripH + 118, 32);
  });

  return encodePNG(sheetW, sheetH, out);
}

/* ============================================================================
   BAKE ALL 42 STRIPS + CHARACTER-PACK.JSON + 448x252 PREVIEW.PNG + SHEETS
   ============================================================================ */

fs.mkdirSync(SPRITES_DIR, { recursive: true });
fs.mkdirSync(path.dirname(PREVIEW_DARK), { recursive: true });

const spritesMap = {};
const renderedMap = {};
let totalBytes = 0;
let clippedFrames = 0;

for (const arch of ARCHETYPES) {
  spritesMap[arch] = {};
  for (const state of STATES) {
    const frames = [];
    for (let f = 0; f < FRAMES; f += 1) {
      const rgba = renderOwlFrame(arch, state, f);
      const fb = measureOpaqueBounds(rgba, W, H);
      if (fb.minX <= 0 || fb.maxX >= W - 1 || fb.minY <= 0 || fb.maxY >= H - 1) {
        clippedFrames += 1;
        console.warn(`  [WARN] edge contact ${arch}:${state}[${f}] -> x=${fb.minX}..${fb.maxX}, y=${fb.minY}..${fb.maxY}`);
      }
      frames.push(rgba);
    }
    renderedMap[`${arch}:${state}`] = frames;
    const png = packHorizontalStrip(frames, W, H);
    const filename = `${arch}-${state}.png`;
    fs.writeFileSync(path.join(SPRITES_DIR, filename), png);
    totalBytes += png.length;
    spritesMap[arch][state] = `sprites/${filename}`;
  }

  const spFrames = [];
  for (let f = 0; f < SPECIAL_FRAMES; f += 1) {
    spFrames.push(renderSpecialOwlFrame(arch, f));
  }
  const spPng = packHorizontalStrip(spFrames, W, H);
  const spFilename = `${arch}-special.png`;
  fs.writeFileSync(path.join(SPRITES_DIR, spFilename), spPng);
  totalBytes += spPng.length;
  spritesMap[arch].special = `sprites/${spFilename}`;

  const b = measureOpaqueBounds(renderedMap[`${arch}:working`][0], W, H);
  console.log(
    `  ${arch.padEnd(11)} working[0] bounds: x=${b.minX}..${b.maxX} (${b.width}px), y=${b.minY}..${b.maxY} (${b.height}px)`,
  );
}
console.log(`Edge-clipping audit across all ${ARCHETYPES.length * STATES.length * FRAMES} frames: ${clippedFrames} edge hits.`);

const auraResult = bakePackAuras('owls', PACK_DIR);

const characterPack = {
  schemaVersion: 1,
  id: 'owls',
  name: 'Night Owls',
  version: '1.2.0',
  description:
    'Seven nocturnal owl species crafted at 48x48 pixel resolution with scalloped plumage, expressive facial discs, and 8-frame wing animations.',
  author: 'Kite Studio',
  minKiteVersion: '0.1.128',
  category: 'pets',
  tags: ['owls', 'birds', 'nocturnal', '48px'],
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
  sprites: spritesMap,
  auras: auraResult.auras,
  preview: {
    previewImage: 'preview.png',
    swatches: ['#2563eb', '#d97706', '#10b981', '#6366f1'],
  },
};

fs.writeFileSync(PACK_JSON_OUT, `${JSON.stringify(characterPack, null, 2)}\n`, 'utf-8');

const bannerPng = buildMarketplaceBanner(renderedMap);
fs.writeFileSync(PACK_PREVIEW_OUT, bannerPng);

fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [11, 15, 24]));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247]));
fs.writeFileSync(PREVIEW_SIZES, buildScalePreview(renderedMap));

console.log(
  `Baked ${ARCHETYPES.length * STATES.length} Night Owls V4 strips + ${auraResult.fileCount} aura strips: ${(totalBytes / 1024).toFixed(1)} KB sprites + ${(auraResult.totalBytes / 1024).toFixed(1)} KB auras.`,
);
console.log(
  `Marketplace pack -> ${PACK_JSON_OUT} | preview.png (${(bannerPng.length / 1024).toFixed(1)} KB, 448x252)`,
);
console.log(`Inspection sheets -> ${PREVIEW_DARK}, ${PREVIEW_LIGHT}, ${PREVIEW_SIZES}`);
