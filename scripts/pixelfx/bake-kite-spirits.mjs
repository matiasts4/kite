#!/usr/bin/env node
/**
 * Kite "Cozy Spirits" V4 — Studio-Grade 48x48 Collectible Folklore Figurines
 * Downloadable Marketplace Character Pack baked with pixelfx.
 *
 * 7 handcrafted designer-vinyl / ceramic / lacquer / stone / lantern figurines
 * filling 36-41px vertically (y = 5..44) across 6 states x 8 frames @ 8fps:
 * 1. coordinator : Kitsune Shrine  (Porcelain Mask · Cobalt Ribbon)
 * 2. alpha       : Daruma Fox      (Vermilion Lacquer · Gold Brows)
 * 3. tracker     : Leaf Sprite     (Mint Wisp · Lotus Leaf Cap)
 * 4. hunter      : Oni Mask Mini   (Obsidian Lacquer · Ivory Horns)
 * 5. sentinel    : Moss Golem      (Carved Basalt · Sprout Rune)
 * 6. arctic      : Yuki Bunny      (Snow Figurine · Ice-Tipped Ears)
 * 7. watcher     : Star Lantern    (Twilight Paper · Gold Finial)
 *
 * Outputs:
 * - template-packs/characters/spirits/character-pack.json (schemaVersion: 1)
 * - template-packs/characters/spirits/preview.png (448x252 exact 16:9 banner @ 2x)
 * - template-packs/characters/spirits/sprites/<arch>-<state>.png (42 strips, 384x48)
 * - .kite/scratch/pixelfx-proto/spirits-v4-{dark,light,sizes}.png
 *
 * Usage: node scripts/pixelfx/bake-kite-spirits.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bakePackAuras } from './lib/character-auras.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');

const PACK_DIR = path.join(REPO_ROOT, 'template-packs/characters/spirits');
const SPRITES_DIR = path.join(PACK_DIR, 'sprites');
const MANIFEST_JSON = path.join(PACK_DIR, 'character-pack.json');
const BANNER_OUT = path.join(PACK_DIR, 'preview.png');

const PREVIEW_DARK = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/spirits-v4-dark.png');
const PREVIEW_LIGHT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/spirits-v4-light.png');
const PREVIEW_SIZES = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/spirits-v4-sizes.png');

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
    label: 'Kitsune Shrine',
    subtitle: 'Porcelain Mask · Cobalt Ribbon',
    power: { name: 'Kitsune Foxfire', accent: '#38bdf8' },
  },
  alpha: {
    label: 'Daruma Fox',
    subtitle: 'Vermilion Lacquer · Gold Brows',
    power: { name: 'Daruma Fortune', accent: '#f59e0b' },
  },
  tracker: {
    label: 'Leaf Sprite',
    subtitle: 'Mint Wisp · Lotus Leaf Cap',
    power: { name: 'Leaf Gale', accent: '#22c55e' },
  },
  hunter: {
    label: 'Oni Mask Mini',
    subtitle: 'Obsidian Lacquer · Ivory Horns',
    power: { name: 'Oni Thunder', accent: '#a855f7' },
  },
  sentinel: {
    label: 'Moss Golem',
    subtitle: 'Carved Basalt · Sprout Rune',
    power: { name: 'Jade Tremor', accent: '#10b981' },
  },
  arctic: {
    label: 'Yuki Bunny',
    subtitle: 'Snow Figurine · Ice-Tipped Ears',
    power: { name: 'Yuki Flurry', accent: '#60a5fa' },
  },
  watcher: {
    label: 'Star Lantern',
    subtitle: 'Twilight Paper · Gold Finial',
    power: { name: 'Star Lantern', accent: '#facc15' },
  },
};

const SPIRIT_SPECS = {
  coordinator: {
    // Kitsune Shrine: glazed porcelain-ivory mask with vermilion shrine markings, cobalt ribbon & gold bell
    pal: {
      O: '#0b1026',
      o: '#33467a',
      S: '#ffffff',
      H: '#f8faff',
      L: '#e5ecf8',
      M: '#c2d0ea',
      D: '#8498c4',
      X: '#192242',
      A: '#2858d6', // royal cobalt ribbon & kimono
      a: '#153185',
      K: '#6fa0ff', // cobalt silk highlight
      B: '#ffd45c', // shrine gold bell & trim
      b: '#b87614',
      R: '#eb3b48', // vermilion red shrine mask markings & lapel
      r: '#9e1929',
      E: '#32ecff',
      e: '#0888ad',
      C: '#ff8da8',
    },
    glossy: true,
    floats: false,
    bounceRgb: [56, 130, 246],
  },
  alpha: {
    // Daruma Fox: glossy vermilion-orange lacquer body, warm cream face medallion, gold brows & dark-anchored amber eyes
    pal: {
      O: '#1f0805',
      o: '#6e2310',
      S: '#fff5e4',
      H: '#ff964f',
      L: '#f25722',
      M: '#c93314',
      D: '#8c1a0b',
      X: '#290a07',
      A: '#ffd54f', // painted gold brows & lucky trim
      a: '#b86d0a',
      K: '#fff3a8', // bright gold glint
      B: '#fff2d9', // warm cream face medallion
      b: '#d9bc94',
      R: '#de9159', // warm painted medallion rim
      r: '#7d2a12', // crisp dark brow under-anchor
      E: '#ffbe26',
      e: '#b55605',
      C: '#ff7078',
    },
    glossy: true,
    floats: false,
    bounceRgb: [249, 115, 22],
  },
  tracker: {
    // Leaf Sprite: buoyant mint-jade forest wisp under sculpted emerald lotus leaf umbrella with sparkling dewdrops
    pal: {
      O: '#071b16',
      o: '#225e4d',
      S: '#ffffff',
      H: '#ecfcf7',
      L: '#b7ebd9',
      M: '#75c9b3',
      D: '#408c7a',
      X: '#103028',
      A: '#22b866', // lush emerald lotus leaf
      a: '#106e3d',
      K: '#76f5a8', // sunlit leaf rim & clean veins
      B: '#7bf5ff', // glistening aqua dewdrop pearl
      b: '#1a9ab5',
      R: '#36d680', // mid-bright leaf dome
      r: '#0c4f2e', // deep leaf underside
      E: '#2ef0ff',
      e: '#0784a6',
      C: '#ff94ae',
    },
    glossy: false,
    floats: true,
    bounceRgb: [45, 212, 191],
  },
  hunter: {
    // Oni Mask Mini: lacquered dark obsidian-slate chibi oni with curved ivory horns, copper collar & fierce violet eyes
    pal: {
      O: '#080710',
      o: '#514870',
      S: '#e4defa',
      H: '#958bbd',
      L: '#635985',
      M: '#3e3659',
      D: '#241f38',
      X: '#0e0b17',
      A: '#f09446', // hammered copper collar & pauldrons
      a: '#944714',
      K: '#ffc88a', // copper specular ridge
      B: '#fcf5e6', // carved ivory horns & fangs
      b: '#b8a890',
      R: '#e04868', // crimson-lacquer war paint & sash knot
      r: '#7d1b33',
      E: '#d994ff',
      e: '#7830e6',
      C: '#ed6d93',
    },
    glossy: true,
    floats: false,
    bounceRgb: [168, 85, 247],
  },
  sentinel: {
    // Moss Golem: carved basalt stone totem with velvety draped moss, lively crown sprout & glowing emerald chest rune
    pal: {
      O: '#0a0f0d',
      o: '#34453d',
      S: '#d6ebe0',
      H: '#98aba2',
      L: '#6a7d74',
      M: '#475750',
      D: '#2b3631',
      X: '#111815',
      A: '#2df29c', // glowing emerald chest rune
      a: '#0c8252',
      K: '#b3ffe0', // bright rune core
      B: '#77e858', // bright lime-green crown sprout & lit moss
      b: '#2c8228', // deep velvety moss
      R: '#46ad39', // mid moss drape
      r: '#1c541f', // shaded moss crevice
      E: '#38ffad',
      e: '#098a55',
      C: '#5fc28c',
    },
    glossy: false,
    floats: false,
    bounceRgb: [52, 211, 153],
  },
  arctic: {
    // Yuki Bunny: snow-white glazed figurine with tall ice-tipped ears, cozy knitted blue scarf & crisp dark-socket eyes
    pal: {
      O: '#11203d',
      o: '#46689c',
      S: '#ffffff',
      H: '#fafdff',
      L: '#e6f0fc',
      M: '#bfd6f2',
      D: '#84a6d4',
      X: '#162747',
      A: '#38a8f5', // cozy knitted sky-blue winter scarf & ear tips
      a: '#1a62ad',
      K: '#a6e4ff', // glacier frost highlight
      B: '#ffcce0', // soft rosy inner ear & tiny nose
      b: '#d18ca9',
      R: '#edf8ff', // white knit scarf rib stripe
      r: '#1e5094', // deep scarf fold shadow
      E: '#33c2ff',
      e: '#1260bd',
      C: '#ff8ab0',
    },
    glossy: true,
    floats: false,
    bounceRgb: [56, 189, 248],
  },
  watcher: {
    // Star Lantern: twilight-indigo ribbed paper lantern with warm glowing gold core, star finial & swaying silk tassel
    pal: {
      O: '#0a0d24',
      o: '#42529c',
      S: '#fffced',
      H: '#9eadeb',
      L: '#6173c7',
      M: '#39478c',
      D: '#202859',
      X: '#0e1330',
      A: '#ffd452', // ornate gold finial, rims & silk tassel
      a: '#b57210',
      K: '#fff6b8', // star finial glint
      B: '#ffeba3', // warm glowing inner paper core
      b: '#e3a134',
      R: '#7c8cd6', // soft paper highlight band
      r: '#242e66', // dark twilight lantern rib
      E: '#ffcb38',
      e: '#c46608',
      C: '#ff8a8a',
    },
    glossy: false,
    floats: true,
    bounceRgb: [250, 204, 21],
  },
};

const STATE_MODIFIERS = {
  working: { eyeHex: null, eyeDeep: null, glowHex: null, dim: 1.0, glowK: 0.22 },
  waiting: { eyeHex: '#94a3b8', eyeDeep: '#475569', glowHex: '#64748b', dim: 0.94, glowK: 0.06 },
  needs_you: { eyeHex: '#ffd24a', eyeDeep: '#d97706', glowHex: '#fbbf24', dim: 1.0, glowK: 0.30 },
  done: { eyeHex: '#34f5a8', eyeDeep: '#059669', glowHex: '#34f5a8', dim: 1.0, glowK: 0.24 },
  issue: { eyeHex: '#ff5277', eyeDeep: '#9f1239', glowHex: '#fb7185', dim: 0.96, glowK: 0.28 },
  retired: { eyeHex: '#64748b', eyeDeep: '#334155', glowHex: '#475569', dim: 0.72, glowK: 0.0 },
};

function adjustColor(hexStr, dimFactor, isRetired) {
  if (dimFactor >= 0.99 && !isRetired) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (isRetired) {
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.48 + l * 0.52) * dimFactor);
    g = Math.round((g * 0.48 + l * 0.52) * dimFactor);
    b = Math.round((b * 0.58 + l * 0.42) * Math.min(1, dimFactor + 0.08));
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
  const spec = SPIRIT_SPECS[arch];
  const mod = STATE_MODIFIERS[state];
  const isRetired = state === 'retired';
  const out = {};
  for (const [k, v] of Object.entries(spec.pal)) {
    out[k] = adjustColor(v, mod.dim, isRetired);
  }
  if (mod.eyeHex) out.E = adjustColor(mod.eyeHex, isRetired ? 0.7 : 1.0, isRetired);
  if (mod.eyeDeep) out.e = adjustColor(mod.eyeDeep, isRetired ? 0.7 : 1.0, isRetired);
  out.W = isRetired ? adjustColor('#b8c5d9', 0.72, true) : hex('#ffffff');
  out.G = adjustColor(mod.glowHex ?? spec.pal.E, isRetired ? 0.4 : 0.88, isRetired);
  return out;
}

/* ============================================================================
   INTEGER PIXEL GRID PRIMITIVES (48x48 sculptural clusters + selective ink)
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

function fillRoundedRect(grid, cx, cy, hw, hh, r, fn) {
  const x0 = Math.max(0, Math.floor(cx - hw - 0.5));
  const x1 = Math.min(W - 1, Math.ceil(cx + hw + 0.5));
  const y0 = Math.max(0, Math.floor(cy - hh - 0.5));
  const y1 = Math.min(H - 1, Math.ceil(cy + hh + 0.5));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = Math.max(0, Math.abs(x - cx) - (hw - r));
      const dy = Math.max(0, Math.abs(y - cy) - (hh - r));
      if (dx * dx + dy * dy <= r * r + 0.15) {
        const nx = (x - cx) / hw;
        const ny = (y - cy) / hh;
        const ch = typeof fn === 'function' ? fn(x, y, nx, ny) : fn;
        if (ch !== null && ch !== undefined) grid[y][x] = ch;
      }
    }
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

function drawCeramicHighlight(grid, x, y, ch = 'S') {
  // Crisp sculpted 2x2 curved enamel glint + 1px satellite sparkle
  px(grid, x, y, ch);
  px(grid, x + 1, y, ch);
  px(grid, x, y + 1, ch);
  px(grid, x - 1, y + 2, ch);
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
        (dn === 'H' ||
          rt === 'H' ||
          dn === 'L' ||
          rt === 'L' ||
          dn === 'S' ||
          rt === 'S' ||
          dn === 'K' ||
          rt === 'K' ||
          dn === 'A' ||
          rt === 'A');
      grid[y][x] = isTopLit ? 'o' : 'O';
    }
  }
}

function shade5(nx, ny, bias = 0, glossy = false) {
  const v = -nx * 0.52 - ny * 0.72 + bias;
  // Subtle reflected studio rim-light on lower-right curve of glossy ceramic figurines
  if (glossy && nx > 0.62 && ny > 0.24 && nx * nx + ny * ny > 0.76) return 'M';
  if (glossy && v > 0.96) return 'S';
  if (v > 0.54) return 'H';
  if (v > 0.12) return 'L';
  if (v > -0.34) return 'M';
  if (v > -0.76) return 'D';
  return 'X';
}

/* ============================================================================
   STUDIO-GRADE 48x48 KAWAII EXPRESSIVE EYES & CHEEKS (crisp on dark & light!)
   ============================================================================ */

function drawSpiritEyes(grid, nearX, farX, ey, state, frameIdx, lights, pal, options = {}) {
  const {
    big = false,
    fierce = false,
    sleepy = false,
    darkAnchor = false,
    cheekOffset = 2,
    noBlush = false,
    runeVisor = false,
  } = options;
  const isBlink = state === 'working' && frameIdx === 6;

  if (sleepy || state === 'retired') {
    if (fierce) {
      // Subtle lighter lid highlight above closed obsidian eyes so resting Oni reads crisply
      px(grid, nearX, ey, 'L');
      px(grid, nearX + 1, ey, 'L');
      px(grid, farX, ey, 'L');
      px(grid, farX + 1, ey, 'L');
    }
    px(grid, nearX - 1, ey, 'X');
    px(grid, nearX, ey + 1, 'O');
    px(grid, nearX + 1, ey + 1, 'O');
    px(grid, nearX + 2, ey, 'X');

    px(grid, farX - 1, ey, 'X');
    px(grid, farX, ey + 1, 'O');
    px(grid, farX + 1, ey + 1, 'O');
    px(grid, farX + 2, ey, 'X');
    return;
  }

  if (state === 'waiting' || isBlink) {
    if (runeVisor) {
      // Calm horizontal dimmed emerald visor slits
      px(grid, nearX, ey + 1, 'a');
      px(grid, nearX + 1, ey + 1, 'a');
      px(grid, farX, ey + 1, 'a');
      px(grid, farX + 1, ey + 1, 'a');
      return;
    }
    if (fierce) {
      px(grid, nearX, ey, 'L');
      px(grid, nearX + 1, ey, 'L');
      px(grid, farX, ey, 'L');
      px(grid, farX + 1, ey, 'L');
    }
    px(grid, nearX - 1, ey, 'X');
    px(grid, nearX, ey + 1, 'O');
    px(grid, nearX + 1, ey + 1, 'O');
    px(grid, nearX + 2, ey, 'X');

    px(grid, farX, ey + 1, 'O');
    px(grid, farX + 1, ey + 1, 'O');
    px(grid, farX + 2, ey, 'X');

    if (state === 'working' && !noBlush) {
      px(grid, nearX - 2, ey + cheekOffset, 'C');
      px(grid, nearX - 1, ey + cheekOffset, 'C');
      px(grid, farX + 2, ey + cheekOffset, 'C');
    }
    return;
  }

  if (state === 'done') {
    // Joyful ^ ^ arched eyes with crisp dark under-anchor + plump rosy cheeks
    px(grid, nearX - 1, ey + 1, 'X');
    px(grid, nearX, ey, 'E');
    px(grid, nearX + 1, ey - 1, 'W');
    px(grid, nearX + 2, ey, 'E');
    px(grid, nearX + 1, ey, 'e');

    px(grid, farX - 1, ey + 1, 'X');
    px(grid, farX, ey, 'E');
    px(grid, farX + 1, ey - 1, 'W');
    px(grid, farX + 2, ey, 'E');
    px(grid, farX + 1, ey, 'e');

    if (!noBlush) {
      px(grid, nearX - 2, ey + cheekOffset, 'C');
      px(grid, nearX - 1, ey + cheekOffset, 'C');
      px(grid, farX + 2, ey + cheekOffset, 'C');
      px(grid, farX + 3, ey + cheekOffset, 'C');
    }

    lights.push([nearX + 1, ey - 1, 3.6, pal.E, 0.22]);
    return;
  }

  if (state === 'issue') {
    const hot = frameIdx % 2 === 0;
    const cMain = hot ? 'E' : 'e';
    // Near 3x3 X
    px(grid, nearX - 1, ey - 1, cMain);
    px(grid, nearX + 1, ey - 1, cMain);
    px(grid, nearX, ey - 1, 'X');
    px(grid, nearX - 1, ey, 'X');
    px(grid, nearX, ey, 'X');
    px(grid, nearX + 1, ey, 'X');
    px(grid, nearX - 1, ey + 1, cMain);
    px(grid, nearX, ey + 1, 'X');
    px(grid, nearX + 1, ey + 1, cMain);

    // Far 3x3 X
    px(grid, farX, ey - 1, cMain);
    px(grid, farX + 2, ey - 1, cMain);
    px(grid, farX + 1, ey - 1, 'X');
    px(grid, farX, ey, 'X');
    px(grid, farX + 1, ey, 'X');
    px(grid, farX + 2, ey, 'X');
    px(grid, farX, ey + 1, cMain);
    px(grid, farX + 1, ey + 1, 'X');
    px(grid, farX + 2, ey + 1, cMain);

    lights.push([nearX, ey, 4.0, pal.E, hot ? 0.30 : 0.18]);
    return;
  }

  if (state === 'needs_you') {
    const pulse = frameIdx % 4 < 2;
    if (runeVisor) {
      // Bright glowing 3x3 amber visor optics
      px(grid, nearX, ey - 1, 'W');
      px(grid, nearX + 1, ey - 1, 'E');
      px(grid, nearX, ey, 'E');
      px(grid, nearX + 1, ey, pulse ? 'W' : 'E');
      px(grid, nearX, ey + 1, 'e');
      px(grid, nearX + 1, ey + 1, 'e');

      px(grid, farX, ey - 1, 'W');
      px(grid, farX + 1, ey - 1, 'E');
      px(grid, farX, ey, 'E');
      px(grid, farX + 1, ey, 'e');
      px(grid, farX, ey + 1, 'e');
      px(grid, farX + 1, ey + 1, 'e');
      lights.push([nearX, ey, 4.4, pal.E, pulse ? 0.32 : 0.22]);
      lights.push([farX, ey, 3.0, pal.E, 0.20]);
      return;
    }

    // Wide sparkling amber eyes!
    px(grid, nearX - 1, ey - 1, 'X');
    px(grid, nearX, ey - 1, 'O');
    px(grid, nearX + 1, ey - 1, 'O');
    px(grid, nearX + 2, ey - 1, 'X');

    px(grid, nearX - 1, ey, 'X');
    px(grid, nearX, ey, 'W');
    px(grid, nearX + 1, ey, 'E');
    px(grid, nearX + 2, ey, 'X');

    px(grid, nearX - 1, ey + 1, 'X');
    px(grid, nearX, ey + 1, 'E');
    px(grid, nearX + 1, ey + 1, pulse ? 'W' : 'e');
    px(grid, nearX + 2, ey + 1, 'X');

    px(grid, nearX, ey + 2, 'X');
    px(grid, nearX + 1, ey + 2, 'X');

    px(grid, farX, ey - 1, 'O');
    px(grid, farX + 1, ey - 1, 'O');
    px(grid, farX - 1, ey, 'X');
    px(grid, farX, ey, 'W');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX + 2, ey, 'X');
    px(grid, farX, ey + 1, 'e');
    px(grid, farX + 1, ey + 1, 'E');
    px(grid, farX, ey + 2, 'X');
    px(grid, farX + 1, ey + 2, 'X');

    lights.push([nearX, ey, 4.4, pal.E, pulse ? 0.32 : 0.22]);
    lights.push([farX, ey, 2.8, pal.E, 0.18]);
    return;
  }

  // Working: expressive sculpted figurine eyes
  const glint = frameIdx === 2 || frameIdx === 3;

  if (runeVisor) {
    // Luminous carved stone rune-eyes (3x2 glowing emerald blocks with bright white glint)
    px(grid, nearX - 1, ey, 'e');
    px(grid, nearX, ey, 'W');
    px(grid, nearX + 1, ey, glint ? 'W' : 'E');
    px(grid, nearX - 1, ey + 1, 'e');
    px(grid, nearX, ey + 1, 'E');
    px(grid, nearX + 1, ey + 1, 'e');

    px(grid, farX, ey, 'W');
    px(grid, farX + 1, ey, 'E');
    px(grid, farX + 2, ey, 'e');
    px(grid, farX, ey + 1, 'E');
    px(grid, farX + 1, ey + 1, 'e');
    lights.push([nearX, ey, 3.6, pal.E, glint ? 0.30 : 0.22]);
    lights.push([farX + 1, ey, 2.8, pal.E, 0.18]);
    return;
  }

  if (fierce) {
    // Fierce angled Oni brow
    px(grid, nearX - 1, ey - 2, 'O');
    px(grid, nearX, ey - 1, 'O');
    px(grid, nearX + 1, ey - 1, 'O');
    px(grid, nearX + 2, ey, 'O');

    px(grid, farX - 1, ey, 'O');
    px(grid, farX, ey - 1, 'O');
    px(grid, farX + 1, ey - 1, 'O');
    px(grid, farX + 2, ey - 2, 'O');
  } else {
    px(grid, nearX - 1, ey - 1, 'X');
    px(grid, nearX, ey - 1, 'O');
    px(grid, nearX + 1, ey - 1, 'O');
    px(grid, nearX + 2, ey - 1, 'X');

    px(grid, farX, ey - 1, 'O');
    px(grid, farX + 1, ey - 1, 'O');
  }

  if (darkAnchor) {
    px(grid, nearX - 1, ey, 'O');
    px(grid, nearX - 1, ey + 1, 'O');
    px(grid, nearX + 2, ey, 'O');
    px(grid, nearX + 2, ey + 1, 'X');
    px(grid, nearX, ey + 2, 'X');
    px(grid, nearX + 1, ey + 2, 'X');

    px(grid, farX - 1, ey, 'O');
    px(grid, farX - 1, ey + 1, 'X');
    px(grid, farX + 2, ey, 'O');
    px(grid, farX, ey + 2, 'X');
    px(grid, farX + 1, ey + 2, 'X');
  } else {
    px(grid, nearX - 1, ey, 'X');
    px(grid, nearX - 1, ey + 1, 'X');
    px(grid, nearX + 2, ey, 'X');
    px(grid, farX - 1, ey, 'X');
    px(grid, farX + 2, ey, 'X');
  }

  // Near iris
  px(grid, nearX, ey, 'W');
  px(grid, nearX + 1, ey, glint ? 'W' : 'E');
  px(grid, nearX, ey + 1, 'E');
  px(grid, nearX + 1, ey + 1, 'e');
  if (big) {
    px(grid, nearX, ey + 2, 'e');
    px(grid, nearX + 1, ey + 2, 'X');
  }

  // Far iris
  px(grid, farX, ey, 'W');
  px(grid, farX + 1, ey, 'E');
  px(grid, farX, ey + 1, 'e');
  px(grid, farX + 1, ey + 1, big ? 'E' : 'e');
  if (big) {
    px(grid, farX, ey + 2, 'X');
  }

  if (!fierce && !noBlush) {
    px(grid, nearX - 2, ey + cheekOffset, 'C');
    px(grid, nearX - 1, ey + cheekOffset, 'C');
    px(grid, farX + 2, ey + cheekOffset, 'C');
  }

  lights.push([nearX, ey, 3.2, pal.E, glint ? 0.28 : 0.20]);
  lights.push([farX, ey, 2.2, pal.E, 0.14]);
}

/* ============================================================================
   MOTION & POSE HELPERS (smooth 8-frame loops @ 8fps)
   ============================================================================ */

function getMotionOffsets(arch, state, frameIdx) {
  const ph = (frameIdx / FRAMES) * Math.PI * 2;
  const spec = SPIRIT_SPECS[arch];
  let dx = 0;
  let dy = 0;
  let sway = Math.sin(ph);
  let lagSway = Math.sin(ph - 0.85);

  if (state === 'working') {
    if (spec.floats) {
      dy = Math.round(Math.sin(ph) * 1.8);
    } else {
      dy = [0, 0, -1, -2, -2, -1, 0, 0][frameIdx];
    }
  } else if (state === 'waiting') {
    dy = frameIdx >= 4 && frameIdx <= 6 ? 1 : 0;
    sway *= 0.35;
    lagSway *= 0.35;
  } else if (state === 'needs_you') {
    dy = [0, -3, -2, 0, -2, -1, 0, 0][frameIdx];
    sway = Math.sin(ph * 2) * 1.15;
  } else if (state === 'done') {
    dy = [0, -2, -3, -1, 0, -2, -3, -1][frameIdx];
    sway = Math.sin(ph * 2) * 1.25;
  } else if (state === 'issue') {
    dx = [0, -1, 1, -1, 1, 0, -1, 0][frameIdx];
    dy = frameIdx % 2 === 1 ? 1 : 0;
    sway = dx * 1.2;
  } else if (state === 'retired') {
    dy = 0;
    sway = 0;
    lagSway = 0;
  }

  return { dx, dy, sway, lagSway };
}

/* ============================================================================
   1. COORDINATOR — Kitsune Shrine (Porcelain Mask · Cobalt Ribbon)
   ============================================================================ */

function renderCoordinator(grid, state, frameIdx, lights, pal) {
  const { dx, dy, sway, lagSway } = getMotionOffsets('coordinator', state, frameIdx);
  const isRetired = state === 'retired';
  const cx = 25 + dx;
  const cy = 43 + dy;

  // Two-tailed fluttering royal-cobalt & gold shrine ribbon trailing behind left
  if (!isRetired) {
    const ribY = cy - 11;
    // Lower tail
    fillQuadBezierTube(
      grid,
      [cx - 4, ribY + 1],
      [cx - 11, ribY + 3 + sway * 1.5],
      [cx - 16, ribY + 6 + lagSway * 2.2],
      1.9,
      2.0,
      1.3,
      (x, y, nx, ny, d, u) => {
        if (u > 0.78) return 'B';
        return ny < -0.15 ? 'A' : 'a';
      },
    );
    // Upper fluttering ribbon tail
    fillQuadBezierTube(
      grid,
      [cx - 4, ribY - 1],
      [cx - 12, ribY - 4 + sway * 1.9],
      [cx - 17, ribY - 1 + lagSway * 2.6],
      2.1,
      2.3,
      1.4,
      (x, y, nx, ny, d, u) => {
        if (u > 0.78) return ny < 0 ? 'K' : 'B';
        if (ny < -0.35) return 'K';
        return ny < 0.25 ? 'A' : 'a';
      },
    );
  } else {
    fillQuadBezierTube(
      grid,
      [cx - 6, cy - 3],
      [cx - 12, cy - 1],
      [cx - 15, cy - 3],
      1.8,
      1.9,
      1.3,
      (x, y, nx, ny, d, u) => (u > 0.75 ? 'B' : ny < 0 ? 'A' : 'a'),
    );
  }

  // Sculpted Porcelain Shrine-Kimono Bell Body with hanging sleeves! (y = 26..43)
  const bodyRx = isRetired ? 9.6 : 8.4;
  const bodyRy = isRetired ? 5.8 : 8.6;
  const bodyCy = isRetired ? cy - 5.2 : cy - 8.0;

  // Draped kimono sleeves framing sides with subtle gold cuff trim
  if (!isRetired) {
    fillEllipse(grid, cx - 7.8, bodyCy - 0.5, 2.8, 4.4, (x, y, nx, ny) => {
      if (ny > 0.62) return 'B';
      return ny > 0.42 ? 'a' : nx < 0 ? 'K' : 'A';
    });
    fillEllipse(grid, cx + 8.0, bodyCy - 0.5, 2.5, 4.0, (x, y, nx, ny) => {
      if (ny > 0.62) return 'b';
      return ny > 0.35 ? 'a' : 'A';
    });
  }

  fillEllipse(grid, cx, bodyCy, bodyRx, bodyRy, (x, y, nx, ny) => {
    // Diagonal kimono wrap V-collar (royal cobalt outer + vermilion under-lapel)
    const vDist = Math.abs(nx - 0.08) - (-ny - 0.12) * 0.95;
    if (ny < 0.10 && vDist > 0.05) {
      if (vDist < 0.24) return 'R'; // vermilion inner kimono lapel
      return nx < 0.12 ? 'A' : 'a'; // cobalt haori shoulder wrap
    }
    // Rich gold-bordered cobalt obi waist sash
    if (ny >= 0.10 && ny < 0.36) {
      if (ny < 0.17 || ny > 0.29) return nx < 0.2 ? 'B' : 'b';
      return nx < 0.15 ? 'A' : 'a';
    }
    // Lower porcelain hakama skirt with subtle cobalt & gold hem trim
    if (ny > 0.72) return nx < 0.1 ? 'A' : 'a';
    return shade5(nx, ny, 0.14, true);
  });

  // Hanging ornate gold suzu shrine bell on vermilion cord at chest!
  const bellX = Math.round(cx + 0.8);
  const bellY = Math.round(bodyCy - 2.0);
  px(grid, bellX, bellY - 2, 'R');
  px(grid, bellX - 1, bellY - 1, 'B');
  px(grid, bellX, bellY - 1, 'S');
  px(grid, bellX + 1, bellY - 1, 'B');
  px(grid, bellX - 1, bellY, 'B');
  px(grid, bellX, bellY, 'b');
  px(grid, bellX + 1, bellY, 'b');
  px(grid, bellX, bellY + 1, 'X');

  // Sculpted Porcelain Kitsune Mask Head
  const hx = cx + 0.6;
  const hy = isRetired ? cy - 13.5 : cy - 20.8;

  // Tall pointed kitsune ears with royal-cobalt tips & vermilion inner ear
  fillTriangle(
    grid,
    hx + 2.0,
    hy - 5.0,
    hx + 8.6,
    hy - 3.6,
    hx + 7.2 + sway * 0.5,
    hy - 16.4 + (isRetired ? 2.5 : 0),
    (x, y, w0, w1, w2) => {
      if (w2 > 0.62) return 'A';
      if (w0 > 0.18 && w1 > 0.24 && w2 > 0.12 && w2 < 0.56) return 'r';
      return w1 > 0.42 ? 'M' : 'D';
    },
  );
  fillTriangle(
    grid,
    hx - 8.4,
    hy - 3.8,
    hx - 1.6,
    hy - 5.2,
    hx - 6.8 + sway * 0.6,
    hy - 17.0 + (isRetired ? 2.5 : 0),
    (x, y, w0, w1, w2) => {
      if (w2 > 0.63) return w0 > w1 ? 'K' : 'A';
      if (w0 > 0.20 && w1 > 0.22 && w2 > 0.14 && w2 < 0.56) return 'R';
      return w0 > w1 ? 'H' : 'L';
    },
  );
  // Gold ear-base rings
  px(grid, hx - 5, hy - 6, 'B');
  px(grid, hx - 4, hy - 6, 'B');
  px(grid, hx + 5, hy - 6, 'b');

  // Sculpted wide porcelain fox-mask face
  fillEllipse(grid, hx, hy, 9.6, 7.2, (x, y, nx, ny) => shade5(nx, ny, 0.14, true));
  // Fox-mask cheek tuft wings
  fillTriangle(grid, hx - 8.2, hy - 1, hx - 7.4, hy + 4.4, hx - 11.4, hy + 2.2, () => 'L');
  fillTriangle(grid, hx + 7.8, hy - 1, hx + 7.2, hy + 4.2, hx + 10.6, hy + 2.0, () => 'M');
  // Crisp curved porcelain glaze highlight on upper-left brow
  drawCeramicHighlight(grid, hx - 5, hy - 5, 'S');

  // Iconic vermilion-red & gold Kitsune Shrine mask markings!
  // Forehead sacred shrine diamond crest
  px(grid, hx + 1, hy - 5, 'R');
  px(grid, hx, hy - 4, 'R');
  px(grid, hx + 1, hy - 4, 'B');
  px(grid, hx + 2, hy - 4, 'R');
  px(grid, hx + 1, hy - 3, 'R');
  // Clean diagonal kitsune cheek markings (clear of eyes!)
  px(grid, hx - 8, hy + 1, 'R');
  px(grid, hx - 7, hy + 2, 'R');
  px(grid, hx - 6, hy + 3, 'B');
  px(grid, hx + 7, hy + 1, 'r');
  px(grid, hx + 6, hy + 2, 'R');

  const ey = Math.round(hy + 0.2);
  drawSpiritEyes(grid, Math.round(hx - 2.6), Math.round(hx + 3.8), ey, state, frameIdx, lights, pal, {
    darkAnchor: true,
    cheekOffset: 2,
  });
  // Delicate vermilion fox nose & serene little mouth
  px(grid, hx + 1, ey + 2, 'R');
  if (state === 'working' || state === 'done') {
    px(grid, hx, ey + 3, 'X');
    px(grid, hx + 2, ey + 3, 'X');
  }
}

/* ============================================================================
   2. ALPHA — Daruma Fox (Vermilion Lacquer · Gold Brows)
   ============================================================================ */

function renderAlpha(grid, state, frameIdx, lights, pal) {
  const { dx, dy, sway, lagSway } = getMotionOffsets('alpha', state, frameIdx);
  const isRetired = state === 'retired';
  const wobbleX = state === 'working' ? Math.round(sway * 0.8) : 0;
  const cx = 25 + dx + wobbleX;
  const cy = 43 + dy;

  // Curled vermilion-and-cream lucky fox tail peeking behind lower left!
  fillQuadBezierTube(
    grid,
    [cx - 8, cy - 5],
    [cx - 16, cy - 8 + sway * 1.2],
    [cx - 17, cy - 15 + lagSway * 1.6],
    3.2,
    3.6,
    2.2,
    (x, y, nx, ny, d, u) => {
      if (u > 0.65) return ny < 0 ? 'S' : 'B';
      return ny < -0.1 ? 'L' : 'D';
    },
  );

  // Grander, plump weighted roly-poly Daruma lacquer body (y = 14..43, ears up to y = 6!)
  const rx = isRetired ? 12.6 : 12.0;
  const ry = isRetired ? 9.6 : 13.8;
  const bodyCy = isRetired ? cy - 8.8 : cy - 13.2;

  // Tall sculpted Fox Ears crowning the Daruma dome (y = 6..17)
  const earY = bodyCy - ry + 2.4;
  // Far ear
  fillTriangle(
    grid,
    cx + 2.4,
    earY + 2.4,
    cx + 9.4,
    earY + 4.2,
    cx + 8.6 + sway * 0.4,
    earY - 8.6 + (isRetired ? 2.6 : 0),
    (x, y, w0, w1, w2) => {
      if (w0 > 0.24 && w1 > 0.26 && w2 > 0.12 && w2 < 0.56) return 'b';
      return w2 > 0.55 ? 'M' : 'D';
    },
  );
  // Near ear
  fillTriangle(
    grid,
    cx - 9.2,
    earY + 4.2,
    cx - 2.0,
    earY + 2.2,
    cx - 8.0 + sway * 0.5,
    earY - 9.2 + (isRetired ? 2.6 : 0),
    (x, y, w0, w1, w2) => {
      if (w0 > 0.22 && w1 > 0.26 && w2 > 0.14 && w2 < 0.58) return 'B';
      return w0 > w1 ? 'H' : 'L';
    },
  );

  // Main lacquered vermilion-orange egg-shaped body
  fillEllipse(grid, cx, bodyCy, rx, ry, (x, y, nx, ny) => {
    // Scalloped warm cream face medallion
    const fx = (x - (cx + 1.0)) / (rx * 0.67);
    const fy = (y - (bodyCy - 2.0)) / (ry * 0.46);
    if (fx * fx + fy * fy <= 1.0) {
      if (fx * fx + fy * fy > 0.82) return 'R'; // painted warm gold-peach medallion rim
      return fy > 0.52 ? 'b' : 'B';
    }
    // Ornate golden Daruma lacquer belly trim band
    if (ny > 0.44 && ny < 0.56 && Math.abs(nx) < 0.80) return ny < 0.50 ? 'K' : 'A';
    // Weighted flat ceramic dark lacquer base
    if (ny > 0.84) return 'X';
    return shade5(nx, ny, 0.08, true);
  });

  // Crisp, sculpted curved lacquer specular highlight (cleanly separated from cream medallion!)
  drawCeramicHighlight(grid, cx - 8, bodyCy - 8, 'S');
  px(grid, cx - 10, bodyCy - 4, 'H');
  // Subtle curved bottom-right lacquer reflected rim light
  px(grid, cx + 9, bodyCy + 5, 'L');
  px(grid, cx + 8, bodyCy + 7, 'L');

  // Bold sculpted gold crane-wing Daruma eyebrows with dark under-anchor so they POP on cream!
  const ey = Math.round(bodyCy - 2.2);
  const nearX = Math.round(cx - 2.4);
  const farX = Math.round(cx + 4.2);
  // Near gold brow arc
  px(grid, nearX - 2, ey - 3, 'r');
  px(grid, nearX - 1, ey - 3, 'r');
  px(grid, nearX, ey - 3, 'r');
  px(grid, nearX + 1, ey - 3, 'r');
  px(grid, nearX - 2, ey - 4, 'a');
  px(grid, nearX - 1, ey - 4, 'K');
  px(grid, nearX, ey - 4, 'A');
  px(grid, nearX + 1, ey - 4, 'A');
  px(grid, nearX + 2, ey - 3, 'a');
  // Far gold brow arc
  px(grid, farX - 1, ey - 3, 'r');
  px(grid, farX, ey - 3, 'r');
  px(grid, farX + 1, ey - 3, 'r');
  px(grid, farX, ey - 4, 'A');
  px(grid, farX + 1, ey - 4, 'K');
  px(grid, farX + 2, ey - 3, 'a');

  // Dark-anchored glowing amber eyes!
  drawSpiritEyes(grid, nearX, farX, ey, state, frameIdx, lights, pal, {
    darkAnchor: true,
    cheekOffset: 2,
  });

  // Cute dark fox-daruma nose + painted gold cheek whiskers
  px(grid, cx + 1, ey + 2, 'X');
  px(grid, cx - 6, ey + 2, 'A');
  px(grid, cx - 5, ey + 3, 'a');
  px(grid, cx + 6, ey + 2, 'a');

  // Iconic painted gold Daruma lucky medallion & belly motif
  const charmY = Math.round(bodyCy + 7.2);
  px(grid, cx, charmY - 2, 'K');
  px(grid, cx + 1, charmY - 2, 'K');
  px(grid, cx - 1, charmY - 1, 'A');
  px(grid, cx, charmY - 1, 'r');
  px(grid, cx + 1, charmY - 1, 'B');
  px(grid, cx + 2, charmY - 1, 'A');
  px(grid, cx - 1, charmY, 'A');
  px(grid, cx, charmY, 'B');
  px(grid, cx + 1, charmY, 'r');
  px(grid, cx + 2, charmY, 'a');
  px(grid, cx, charmY + 1, 'a');
  px(grid, cx + 1, charmY + 1, 'a');
}

/* ============================================================================
   3. TRACKER — Leaf Sprite (Mint Wisp · Lotus Leaf Cap)
   ============================================================================ */

function renderTracker(grid, state, frameIdx, lights, pal) {
  const { dx, dy, sway, lagSway } = getMotionOffsets('tracker', state, frameIdx);
  const isRetired = state === 'retired';
  const cx = 24 + dx;
  // Floats gracefully, filling 36-37px vertically (y = 6..42)!
  const cy = (isRetired ? 42 : 42.0) + dy;

  const bodyCy = isRetired ? cy - 7.5 : cy - 12.6;
  const rx = isRetired ? 9.6 : 9.2;
  const ry = isRetired ? 6.8 : 10.8;

  // Swirling mint wisp tail tapering gracefully below-left (tucked neatly when retired!)
  if (!isRetired) {
    fillQuadBezierTube(
      grid,
      [cx - 3, bodyCy + 7.5],
      [cx - 10, bodyCy + 12.2 + sway * 1.4],
      [cx - 16, bodyCy + 8.2 + lagSway * 2.2],
      3.5,
      2.5,
      1.2,
      (x, y, nx, ny, d, u) => (u > 0.68 ? 'H' : ny < 0 ? 'L' : 'D'),
    );
  } else {
    fillQuadBezierTube(
      grid,
      [cx - 5, bodyCy + 3],
      [cx - 11, bodyCy + 5],
      [cx - 14, bodyCy + 3],
      2.6,
      2.0,
      1.2,
      (x, y, nx, ny) => (ny < 0 ? 'L' : 'D'),
    );
  }

  // Buoyant mint-jade teardrop wisp body (smooth spherical shading)
  fillEllipse(grid, cx, bodyCy, rx, ry, (x, y, nx, ny) => {
    if (ny < -0.56) return 'D';
    const bellyD = (nx + 0.12) * (nx + 0.12) * 1.8 + (ny - 0.35) * (ny - 0.35) * 1.6;
    if (bellyD < 0.24) return 'H';
    return shade5(nx, ny, 0.12, false);
  });

  // Cute sculpted botanical leaf-capelet collar right under sprite's chin
  if (!isRetired) {
    fillTriangle(grid, cx - 5.0, bodyCy + 3.4, cx + 0.8, bodyCy + 3.4, cx - 2.2, bodyCy + 6.8, (x, y, w0, w1, w2) =>
      w2 > 0.55 ? 'K' : 'A',
    );
    fillTriangle(grid, cx + 0.4, bodyCy + 3.4, cx + 6.0, bodyCy + 3.4, cx + 3.4, bodyCy + 6.8, () => 'a');
  }

  // Cute stubby tucked mint hands
  fillEllipse(grid, cx - 7.8, bodyCy + 2.8, 2.3, 1.9, (x, y, nx, ny) => (ny < 0 ? 'H' : 'M'));
  fillEllipse(grid, cx + 8.2, bodyCy + 2.6, 2.1, 1.8, (x, y, nx, ny) => (ny < 0 ? 'L' : 'D'));

  // Large Sculpted Emerald Lotus Leaf Umbrella Cap (dramatic curved dome)
  const capY = bodyCy - ry + (isRetired ? 2.4 : 0.6);
  fillEllipse(grid, cx, capY + 2.4, 13.8, 4.2, (x, y, nx, ny) => (ny > 0 ? 'r' : 'a'));
  fillEllipse(grid, cx - 0.4, capY, 14.6, 5.4, (x, y, nx, ny) => {
    if (ny < -0.52 && nx < 0.25) return 'K';
    const dxV = nx + 0.08;
    const dyV = ny + 0.45;
    if (dyV > 0.05) {
      const ang = Math.atan2(dxV, dyV);
      if (Math.abs(ang) < 0.09 || Math.abs(ang + 0.68) < 0.08 || Math.abs(ang - 0.68) < 0.08) {
        return ny < 0.35 ? 'K' : 'R';
      }
    }
    if (ny > 0.38) return 'a';
    return nx < 0.2 ? 'R' : 'A';
  });

  // Curved pointed lotus leaf spout tip extending right
  fillTriangle(
    grid,
    cx + 10.2,
    capY - 2.8,
    cx + 10.2,
    capY + 2.6,
    cx + 17.8 + sway * 0.5,
    capY + 1.4,
    (x, y, w0, w1, w2) => (w2 > 0.52 ? 'K' : w0 > w1 ? 'R' : 'a'),
  );

  // Tall graceful curled lotus stem rising cleanly to y = 6 with large glistening dewdrop pearl!
  fillQuadBezierTube(
    grid,
    [cx - 1.0, capY - 4.0],
    [cx - 5.4, capY - 14.0],
    [cx - 12.2 + sway * 1.0, capY - 9.4 + lagSway * 1.2],
    1.9,
    1.5,
    0.9,
    (x, y, nx, ny) => (ny < 0 ? 'K' : 'a'),
  );

  // Sparkling crystal aqua dewdrop pearl dangling from stem tip
  const dropX = Math.round(cx - 12.4 + sway * 1.0);
  const dropY = Math.round(capY - 6.4 + lagSway * 1.2);
  px(grid, dropX, dropY - 2, 'S');
  px(grid, dropX - 1, dropY - 1, 'B');
  px(grid, dropX, dropY - 1, 'S');
  px(grid, dropX + 1, dropY - 1, 'B');
  px(grid, dropX - 1, dropY, 'B');
  px(grid, dropX, dropY, 'B');
  px(grid, dropX + 1, dropY, 'b');
  px(grid, dropX, dropY + 1, 'b');
  // Second tiny dewdrop glistening on the sunlit leaf dome
  px(grid, cx + 6, capY - 2, 'S');
  px(grid, cx + 7, capY - 1, 'B');
  if (!isRetired) {
    lights.push([dropX, dropY, 3.2, pal.B, 0.24]);
  }

  // Big bright forest-wisp eyes + cute tiny happy smile
  const ey = Math.round(bodyCy - 1.0);
  drawSpiritEyes(grid, Math.round(cx - 2.8), Math.round(cx + 3.8), ey, state, frameIdx, lights, pal, {
    big: true,
    darkAnchor: true,
    cheekOffset: 3,
  });
  if (state === 'working' || state === 'done') {
    px(grid, cx + 1, ey + 3, 'X');
    px(grid, cx + 2, ey + 3, 'X');
  }
}

/* ============================================================================
   4. HUNTER — Oni Mask Mini (Obsidian Lacquer · Ivory Horns)
   ============================================================================ */

function renderHunter(grid, state, frameIdx, lights, pal) {
  const { dx, dy, sway } = getMotionOffsets('hunter', state, frameIdx);
  const isRetired = state === 'retired';
  const cx = 24 + dx;
  const cy = 43 + dy;

  // Broader armored obsidian & hammered-copper samurai-doll torso (y = 28..43)
  const bodyCy = isRetired ? cy - 5.2 : cy - 7.4;

  // Sculpted hammered-copper shoulder pauldrons flanking body!
  fillEllipse(grid, cx - 9.4, bodyCy - 2.2, 3.4, 3.8, (x, y, nx, ny) =>
    ny < -0.3 ? 'K' : ny < 0.35 ? 'A' : 'a',
  );
  fillEllipse(grid, cx + 9.4, bodyCy - 2.2, 3.2, 3.6, (x, y, nx, ny) =>
    ny < -0.25 ? 'A' : 'a',
  );

  fillRoundedRect(
    grid,
    cx,
    bodyCy,
    isRetired ? 9.8 : 9.0,
    isRetired ? 5.2 : 7.0,
    3.8,
    (x, y, nx, ny) => {
      // Crisp dark pauldron-seam crevices separating copper shoulders from central obsidian armor!
      if (Math.abs(nx) > 0.72 && ny < 0.16) return 'X';
      // Hammered copper V-collar framing an obsidian samurai breastplate
      const vCut = Math.abs(nx - 0.04) - (-ny - 0.18) * 0.85;
      if (ny < -0.18 && vCut > 0.18) {
        if (ny < -0.52 && nx < 0.2) return 'K';
        return nx < 0.22 ? 'A' : 'a';
      }
      // Copper & crimson lacquer obi belt with central knot
      if (ny > 0.18 && ny < 0.44) {
        if (Math.abs(nx - 0.08) < 0.24) return ny < 0.30 ? 'R' : 'r';
        return ny < 0.30 ? 'A' : 'a';
      }
      if (ny > 0.72) return 'X';
      return shade5(nx, ny, 0.0, true);
    },
  );
  // Tiny crimson-and-copper crest pin on central obsidian breastplate
  if (!isRetired) {
    px(grid, cx + 1, bodyCy - 2, 'A');
    px(grid, cx + 1, bodyCy - 1, 'R');
  }
  // Tucked chibi gauntlets
  fillEllipse(grid, cx - 8.4, bodyCy + 2.4, 2.3, 2.2, (x, y, nx, ny) => (ny < -0.2 ? 'L' : 'D'));
  fillEllipse(grid, cx + 8.4, bodyCy + 2.4, 2.1, 2.0, (x, y, nx, ny) => (ny < -0.2 ? 'M' : 'X'));

  // Sculpted Broad Obsidian Lacquer Oni-Mask Head (clearly separated from collar!)
  const hx = cx + 0.3;
  const hy = isRetired ? cy - 13.4 : cy - 20.4;

  // Dramatic Sweeping Curved Ivory Horns with copper base rings! (y = 5..16, wide 26px span!)
  // Near horn (left, flaring outward then curving gracefully inward/up)
  fillQuadBezierTube(
    grid,
    [hx - 6.0, hy - 5.2],
    [hx - 12.6, hy - 9.4],
    [hx - 8.6 + sway * 0.4, hy - 16.0 + (isRetired ? 3.2 : 0)],
    2.9,
    2.2,
    0.9,
    (x, y, nx, ny, d, u) => {
      if (u < 0.16) return 'A';
      if (Math.abs((u * 5) % 1 - 0.5) < 0.12) return 'b';
      return nx < 0.1 ? 'B' : 'b';
    },
  );
  // Far horn (right)
  fillQuadBezierTube(
    grid,
    [hx + 5.8, hy - 5.2],
    [hx + 12.4, hy - 9.2],
    [hx + 8.4 + sway * 0.4, hy - 15.6 + (isRetired ? 3.2 : 0)],
    2.7,
    2.0,
    0.9,
    (x, y, nx, ny, d, u) => {
      if (u < 0.16) return 'a';
      if (Math.abs((u * 5) % 1 - 0.5) < 0.12) return 'b';
      return nx < 0.2 ? 'B' : 'b';
    },
  );

  // Subtle pointed Oni mask ear flanges on sides of head
  fillTriangle(grid, hx - 9.4, hy - 1.5, hx - 9.0, hy + 2.8, hx - 12.6, hy - 0.5, () => 'M');
  fillTriangle(grid, hx + 9.2, hy - 1.5, hx + 8.8, hy + 2.6, hx + 12.2, hy - 0.5, () => 'D');

  // Broad chibi obsidian lacquer mask head
  fillEllipse(grid, hx, hy, 10.4, 8.0, (x, y, nx, ny) => {
    // Hammered copper temple/jaw mask plates
    if (ny > 0.36 && Math.abs(nx) > 0.52) return ny < 0.58 ? 'A' : 'a';
    // Crimson Oni forehead flame-mark
    if (ny < -0.34 && ny > -0.64 && Math.abs(nx - 0.06) < 0.14) return 'R';
    // Crisp dark chin rim separating mask jaw cleanly from copper collar!
    if (ny > 0.80) return 'O';
    return shade5(nx, ny, 0.10, true);
  });

  // Crisp glossy obsidian enamel highlight on upper-left brow
  drawCeramicHighlight(grid, hx - 6, hy - 5, 'S');

  // Crimson kabuki cheek war-paint strokes
  px(grid, hx - 8, hy + 1, 'R');
  px(grid, hx - 7, hy + 2, 'R');
  px(grid, hx + 7, hy + 1, 'r');
  px(grid, hx + 6, hy + 2, 'R');

  // Dark carved Oni grin + crisp twin protruding ivory fangs!
  const mouthY = Math.round(hy + 4.4);
  for (let mx = -3; mx <= 4; mx += 1) {
    px(grid, hx + mx, mouthY, 'X');
  }
  if (!isRetired && state !== 'waiting') {
    px(grid, hx - 2, mouthY - 1, 'B');
    px(grid, hx - 2, mouthY, 'B');
    px(grid, hx + 3, mouthY - 1, 'B');
    px(grid, hx + 3, mouthY, 'B');
  }

  // Fierce glowing electric-violet eyes!
  const ey = Math.round(hy - 0.4);
  drawSpiritEyes(grid, Math.round(hx - 3.0), Math.round(hx + 3.8), ey, state, frameIdx, lights, pal, {
    fierce: true,
    noBlush: true,
  });
}

/* ============================================================================
   5. SENTINEL — Moss Golem (Carved Basalt · Sprout Rune)
   ============================================================================ */

function renderSentinel(grid, state, frameIdx, lights, pal) {
  const { dx, dy, sway } = getMotionOffsets('sentinel', state, frameIdx);
  const isRetired = state === 'retired';
  const cx = 24 + dx;
  const cy = 43 + dy;

  // Chunky carved basalt feet at ground line (y = 40..43) with beveled top-left highlights
  fillRoundedRect(grid, cx - 5.4, cy - 1.4, 3.8, 2.2, 1.0, (x, y, nx, ny) =>
    ny < -0.25 && nx < 0.2 ? 'L' : ny < 0 ? 'M' : 'D',
  );
  fillRoundedRect(grid, cx + 5.4, cy - 1.4, 3.8, 2.2, 1.0, (x, y, nx, ny) =>
    ny < -0.25 && nx < 0.1 ? 'M' : ny < 0 ? 'D' : 'X',
  );

  // Stout carved basalt totem monolith body (y = 14..41)
  const hw = isRetired ? 10.8 : 10.2;
  const hh = isRetired ? 8.8 : 13.4;
  const bodyCy = isRetired ? cy - 9.8 : cy - 14.6;

  // Blocky carved stone shoulder pauldrons with dripping moss cap on left
  fillRoundedRect(grid, cx - hw - 1.2, bodyCy + 1.2, 2.8, 5.2, 1.4, (x, y, nx, ny) => {
    if (ny < -0.35) return nx < 0 ? 'B' : 'R';
    if (ny < -0.15) return 'b';
    return shade5(nx, ny, 0.06, false);
  });
  fillRoundedRect(grid, cx + hw + 1.2, bodyCy + 1.2, 2.6, 5.0, 1.4, (x, y, nx, ny) =>
    ny < -0.4 ? 'b' : shade5(nx, ny, -0.08, false),
  );

  // Main beveled carved basalt body with lush draped moss blanket!
  fillRoundedRect(grid, cx, bodyCy, hw, hh, 4.4, (x, y, nx, ny) => {
    const mossEdge = -0.60 + 0.14 * Math.sin(nx * 5.2) + (nx < 0 ? 0.12 : -0.04);
    if (ny < mossEdge) {
      if (ny < mossEdge - 0.20 && nx < 0.3) return 'B';
      if (ny > mossEdge - 0.09) return 'r';
      return nx < 0.2 ? 'R' : 'b';
    }
    // Carved horizontal stone block seam
    if (Math.abs(ny - 0.14) < 0.055) return 'X';
    // Chiseled ancient stone cracks
    if (nx > 0.48 && nx < 0.68 && Math.abs(ny - 0.44) < 0.045) return 'X';
    if (nx < -0.52 && nx > -0.70 && Math.abs(ny - 0.56) < 0.045) return 'X';
    // Crisp beveled basalt light edge
    if (nx < -0.78 && ny > mossEdge && ny < 0.68) return 'H';
    return shade5(nx, ny, 0.05, false);
  });

  // Lively Bright-Green 2-Leaf Sprout growing from mossy crown (reaches y = 6!)
  const topY = Math.round(bodyCy - hh);
  const sw = Math.round(sway * 0.9);
  px(grid, cx, topY - 1, 'r');
  px(grid, cx, topY - 2, 'b');
  px(grid, cx, topY - 3, 'R');
  px(grid, cx + Math.round(sw * 0.5), topY - 4, 'B');
  // Left leaf
  fillEllipse(grid, cx - 3.6 + sw * 0.7, topY - 5.4, 2.8, 1.6, (x, y, nx, ny) => (ny < 0 ? 'B' : 'R'));
  // Right taller sunlit leaf
  fillEllipse(grid, cx + 3.4 + sw * 0.8, topY - 6.4, 3.0, 1.8, (x, y, nx, ny) => (ny < 0 ? 'B' : 'b'));

  // Mystical Carved Visor Recess (slightly arched) + luminous emerald rune eyes!
  const ey = Math.round(bodyCy - 4.0);
  fillRoundedRect(grid, cx + 0.5, ey + 0.4, 7.6, 2.8, 1.8, 'X');
  drawSpiritEyes(grid, Math.round(cx - 2.6), Math.round(cx + 3.4), ey, state, frameIdx, lights, pal, {
    runeVisor: true,
    noBlush: true,
  });

  // Prominent Carved Glowing Emerald Chest Rune (ornate 5x7 diamond + bright core!)
  const runeX = Math.round(cx + 0.6);
  const runeY = Math.round(bodyCy + 6.0);
  fillEllipse(grid, runeX, runeY, 3.8, 4.0, 'X');
  const cOuter = isRetired ? 'a' : 'A';
  const cCore = isRetired ? 'b' : 'K';
  px(grid, runeX, runeY - 3, cOuter);
  px(grid, runeX - 1, runeY - 2, cOuter);
  px(grid, runeX, runeY - 2, cCore);
  px(grid, runeX + 1, runeY - 2, cOuter);
  px(grid, runeX - 2, runeY - 1, cOuter);
  px(grid, runeX - 1, runeY - 1, cOuter);
  px(grid, runeX, runeY - 1, cCore);
  px(grid, runeX + 1, runeY - 1, cOuter);
  px(grid, runeX + 2, runeY - 1, cOuter);
  px(grid, runeX - 2, runeY, cOuter);
  px(grid, runeX - 1, runeY, cCore);
  px(grid, runeX, runeY, 'S');
  px(grid, runeX + 1, runeY, cCore);
  px(grid, runeX + 2, runeY, cOuter);
  px(grid, runeX - 1, runeY + 1, cOuter);
  px(grid, runeX, runeY + 1, cCore);
  px(grid, runeX + 1, runeY + 1, cOuter);
  px(grid, runeX, runeY + 2, cOuter);
  if (!isRetired) {
    lights.push([runeX, runeY, 4.6, pal.A, 0.24]);
  }
}

/* ============================================================================
   6. ARCTIC — Yuki Bunny (Snow Figurine · Ice-Tipped Ears)
   ============================================================================ */

function renderArctic(grid, state, frameIdx, lights, pal) {
  const { dx, dy, sway, lagSway } = getMotionOffsets('arctic', state, frameIdx);
  const isRetired = state === 'retired';
  const cx = 25 + dx;
  const cy = 43 + dy;

  // Fluffy snow-puff bunny tail peeking at lower left with crisp separation crease
  fillEllipse(grid, cx - 8.8, cy - 4.2, 3.0, 2.8, (x, y, nx, ny) => (ny < -0.1 ? 'S' : ny < 0.4 ? 'L' : 'M'));
  px(grid, cx - 7, cy - 5, 'D');
  px(grid, cx - 7, cy - 4, 'D');
  px(grid, cx - 7, cy - 3, 'D');

  // Plump glazed snow-bunny body (y = 29..43)
  const bodyCy = isRetired ? cy - 5.4 : cy - 7.4;
  fillEllipse(
    grid,
    cx,
    bodyCy,
    isRetired ? 9.6 : 8.8,
    isRetired ? 5.6 : 7.6,
    (x, y, nx, ny) => {
      // Soft neck shadow beneath chunky knitted scarf
      if (ny < -0.45) return 'D';
      return shade5(nx, ny, 0.14, true);
    },
  );
  drawCeramicHighlight(grid, cx - 4, bodyCy - 1, 'S');
  // Cute tiny tucked front snow-bunny paws
  fillEllipse(grid, cx - 2.6, bodyCy + 3.4, 2.0, 1.5, (x, y, nx, ny) => (ny < 0 ? 'S' : 'M'));
  fillEllipse(grid, cx + 3.8, bodyCy + 3.4, 2.0, 1.5, (x, y, nx, ny) => (ny < 0 ? 'H' : 'D'));

  // Cozy Knitted Sky-Blue Winter Scarf trailing left with white fringe (tucked in retired!)
  const scarfY = bodyCy - (isRetired ? 3.2 : 5.4);
  if (!isRetired) {
    fillQuadBezierTube(
      grid,
      [cx - 6.5, scarfY + 1.0],
      [cx - 12.2, scarfY + 3.4 + sway * 1.3],
      [cx - 15.8, scarfY + 6.8 + lagSway * 2.0],
      2.4,
      2.3,
      1.7,
      (x, y, nx, ny, d, u) => {
        if (u > 0.78) return 'R'; // crisp white knit fringe tips
        if (Math.abs((u * 4) % 1 - 0.5) < 0.16) return 'K'; // frosty stripe
        return ny < 0 ? 'A' : 'a';
      },
    );
  } else {
    fillQuadBezierTube(
      grid,
      [cx - 6.8, scarfY + 1.4],
      [cx - 10.6, scarfY + 3.2],
      [cx - 12.6, scarfY + 3.8],
      2.0,
      1.9,
      1.5,
      (x, y, nx, ny, d, u) => (u > 0.72 ? 'R' : ny < 0 ? 'A' : 'a'),
    );
  }
  // Chunky knitted scarf wrap collar + folded front scarf knot!
  fillRoundedRect(grid, cx + 0.4, scarfY, 9.0, 3.0, 2.0, (x, y, nx, ny) => {
    if (ny > 0.48) return 'r'; // deep under-scarf shadow fold
    if ((Math.round(x) + Math.round(y)) % 4 === 0) return 'R';
    if (ny < -0.35) return 'K';
    return ny > 0.20 ? 'a' : 'A';
  });
  // Sculpted front scarf knot tucked under chin
  fillRoundedRect(grid, cx - 2.8, scarfY + 1.6, 2.4, 2.2, 1.2, (x, y, nx, ny) =>
    ny < -0.2 ? 'K' : ny > 0.35 ? 'r' : 'A',
  );

  // Round porcelain snow-bunny head (y = 16..30)
  const hx = cx + 0.5;
  const hy = isRetired ? cy - 12.6 : cy - 18.8;

  // Gracefully Tapered Plush Bunny Ears with Glacier-Ice Tips & Rosy Inner Ear! (y = 5..18)
  const earFlop = isRetired ? 4.4 : lagSway * 1.1;
  // Far ear (right, gracefully tapered to soft rounded tip!)
  fillQuadBezierTube(
    grid,
    [hx + 3.0, hy - 4.4],
    [hx + 5.8, hy - 10.6],
    [hx + 7.6 + earFlop * 0.5, hy - 15.4 + (isRetired ? 5.2 : 0)],
    2.8,
    2.5,
    1.3,
    (x, y, nx, ny, d, u) => {
      if (u > 0.64) return ny < 0 ? 'K' : 'A';
      if (nx > -0.25 && nx < 0.35 && u > 0.16 && u < 0.58) return 'b';
      return ny < 0 ? 'L' : 'M';
    },
  );
  // Near ear (left, tapered plush silhouette!)
  fillQuadBezierTube(
    grid,
    [hx - 3.4, hy - 4.4],
    [hx - 5.6, hy - 11.0],
    [hx - 7.8 + earFlop, hy - 16.0 + (isRetired ? 5.6 : 0)],
    3.0,
    2.7,
    1.4,
    (x, y, nx, ny, d, u) => {
      if (u > 0.64) return nx < 0 ? 'K' : 'A';
      if (nx > -0.20 && nx < 0.45 && u > 0.14 && u < 0.60) return 'B';
      return nx < 0 ? 'S' : 'L';
    },
  );

  // Chubby snow-bunny porcelain head
  fillEllipse(grid, hx, hy, 9.2, 7.2, (x, y, nx, ny) => {
    // Subtle chin shadow above scarf
    if (ny > 0.78) return 'D';
    return shade5(nx, ny, 0.15, true);
  });
  drawCeramicHighlight(grid, hx - 5, hy - 5, 'S');

  // High-contrast dark-socket eyes (pops effortlessly on Light & Dark!)
  const ey = Math.round(hy + 0.2);
  drawSpiritEyes(grid, Math.round(hx - 2.6), Math.round(hx + 3.6), ey, state, frameIdx, lights, pal, {
    big: true,
    darkAnchor: true,
    cheekOffset: 3,
  });

  // Cute rosy pink bunny nose & Y-mouth
  px(grid, hx + 1, ey + 2, 'B');
  px(grid, hx + 2, ey + 2, 'B');
  if (state === 'working' || state === 'done') {
    px(grid, hx, ey + 3, 'X');
    px(grid, hx + 1, ey + 3, 'b');
    px(grid, hx + 2, ey + 3, 'X');
  }
}

/* ============================================================================
   7. WATCHER — Star Lantern (Twilight Paper · Gold Finial)
   ============================================================================ */

function renderWatcher(grid, state, frameIdx, lights, pal) {
  const { dx, dy, sway, lagSway } = getMotionOffsets('watcher', state, frameIdx);
  const isRetired = state === 'retired';
  const cx = 24 + dx;
  // Balanced floating height so star finial & tassel have safe 2px+ headroom across all 8 bob frames!
  const cy = (isRetired ? 42 : 38.0) + dy;
  const bodyCy = isRetired ? cy - 10.6 : cy - 14.0;

  // Graceful Swaying Golden Silk Knot & Pleated Tassel below lantern (y = 33..43)
  if (!isRetired) {
    fillEllipse(grid, cx, bodyCy + 10.6, 2.0, 1.5, (x, y, nx, ny) => (ny < 0 ? 'K' : 'A'));
    fillQuadBezierTube(
      grid,
      [cx, bodyCy + 11.8],
      [cx + sway * 1.1, bodyCy + 14.6],
      [cx + lagSway * 2.2, bodyCy + 17.4],
      1.8,
      1.9,
      1.3,
      (x, y, nx, ny, d, u) => {
        if (u > 0.74) return 'K';
        if (Math.abs(nx) < 0.25) return 'a';
        return nx < 0 ? 'A' : 'a';
      },
    );
  } else {
    fillEllipse(grid, cx, bodyCy + 9.8, 2.2, 1.3, 'a');
  }

  // Ornate Bottom & Top Gold Lantern Collars
  fillRoundedRect(grid, cx, bodyCy + 9.0, 6.2, 1.7, 1.0, (x, y, nx, ny) =>
    ny < -0.2 ? 'K' : ny < 0.35 ? 'A' : 'a',
  );
  fillRoundedRect(grid, cx, bodyCy - 9.4, 6.2, 1.7, 1.0, (x, y, nx, ny) =>
    ny < -0.2 ? 'K' : ny < 0.35 ? 'A' : 'a',
  );

  // Clean Sculpted Brass Stem + Crisp 4-Point Star Finial Crown (clear negative space around star!)
  const starY = Math.round(bodyCy - 14.8);
  // Narrow dark-brass stem connecting top cap to star finial
  px(grid, cx, starY + 4, 'a');
  px(grid, cx, starY + 3, 'A');
  px(grid, cx, starY + 2, 'a');
  // Razor-sharp 4-point gold star finial!
  px(grid, cx, starY - 3, 'K');
  px(grid, cx, starY - 2, 'A');
  px(grid, cx - 1, starY - 1, 'A');
  px(grid, cx, starY - 1, 'S');
  px(grid, cx + 1, starY - 1, 'A');
  px(grid, cx - 3, starY, 'K');
  px(grid, cx - 2, starY, 'A');
  px(grid, cx - 1, starY, 'S');
  px(grid, cx, starY, 'S');
  px(grid, cx + 1, starY, 'K');
  px(grid, cx + 2, starY, 'A');
  px(grid, cx + 3, starY, 'a');
  px(grid, cx - 1, starY + 1, 'a');
  px(grid, cx, starY + 1, 'A');
  px(grid, cx + 1, starY + 1, 'a');

  if (!isRetired) {
    lights.push([cx, starY, 3.8, pal.K, 0.24]);
  }

  // Plump Ribbed Twilight-Indigo Paper Lantern Body with Warm Glowing Inner Paper Core!
  fillEllipse(grid, cx, bodyCy, 11.2, 9.6, (x, y, nx, ny) => {
    // Curved twilight lantern ribs framing the glowing core
    const ribCurve = Math.abs(nx) - (0.64 - 0.14 * ny * ny);
    if (Math.abs(ribCurve) < 0.075) return 'r';
    // Horizontal pleated paper folds on outer indigo panels
    if (Math.abs(nx) > 0.62 - 0.14 * ny * ny && Math.round(y) % 3 === 0) return 'D';
    // Warm glowing amber-gold interior paper lantern core!
    const glowDist = nx * nx * 1.48 + (ny - 0.08) * (ny - 0.08) * 1.42;
    if (!isRetired && glowDist < 0.44) {
      return glowDist < 0.20 ? 'B' : 'b';
    }
    if (isRetired && glowDist < 0.30) {
      return 'M'; // subtle sleeping twilight ember
    }
    if (!isRetired && glowDist < 0.58) return 'R';
    return shade5(nx, ny, 0.08, false);
  });

  if (!isRetired) {
    const pulseK = 0.18 + 0.05 * Math.sin((frameIdx / FRAMES) * Math.PI * 2);
    lights.push([cx, bodyCy, 8.6, pal.B, pulseK]);
  }

  // Dark-anchored glowing gold eyes
  const ey = Math.round(bodyCy - 0.8);
  drawSpiritEyes(grid, Math.round(cx - 2.8), Math.round(cx + 3.8), ey, state, frameIdx, lights, pal, {
    big: true,
    darkAnchor: true,
    cheekOffset: 3,
  });
  // Tiny serene smile inside glowing lantern heart
  if (state === 'working' || state === 'done') {
    px(grid, cx + 1, ey + 3, 'X');
    px(grid, cx + 2, ey + 3, 'X');
  }
}

const RENDERERS = {
  coordinator: renderCoordinator,
  alpha: renderAlpha,
  tracker: renderTracker,
  hunter: renderHunter,
  sentinel: renderSentinel,
  arctic: renderArctic,
  watcher: renderWatcher,
};

function renderSpiritFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  RENDERERS[arch](grid, state, frameIdx, lights, pal);
  applySelectiveOutline(grid);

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

  // Post-outline un-bordered ethereal sparkle motes for Watcher (zero dark halo specks!)
  if (arch === 'watcher' && (state === 'working' || state === 'done' || state === 'needs_you')) {
    const ph = (frameIdx / FRAMES) * Math.PI * 2;
    const m1x = Math.round(10 + Math.sin(ph) * 1.4);
    const m1y = Math.round(19 + Math.cos(ph) * 2.2);
    const m2x = Math.round(38 - Math.sin(ph) * 1.4);
    const m2y = Math.round(28 - Math.cos(ph) * 2.2);
    if (frameIdx % 2 === 0) {
      p.px(m1x, m1y, pal.K);
      lights.push([m1x, m1y, 2.2, pal.K, 0.22]);
    } else {
      p.px(m2x, m2y, pal.K);
      lights.push([m2x, m2y, 2.2, pal.K, 0.22]);
    }
  }

  if (mod.glowK > 0) {
    for (const [lx, ly, lr, lcol, lk] of lights) {
      const clampedK = Math.min(0.32, lk * (mod.glowK / 0.22));
      p.glow(lx, ly, lr, lcol, clampedK);
    }
    p.glow(24, 44, 8, pal.G, Math.min(0.30, 0.08 * mod.glowK));
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

function renderSpecialSpiritFrame(arch, frameIdx) {
  const poseState = frameIdx <= 3 ? 'needs_you' : frameIdx <= 8 ? 'done' : 'working';
  const grid = createGrid();
  const pal = buildPaletteMap(arch, poseState);
  const lights = [];

  RENDERERS[arch](grid, poseState, frameIdx % FRAMES, lights, pal);
  applySelectiveOutline(grid);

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

  for (const [lx, ly, lr, lcol, lk] of lights) {
    p.glow(lx, ly, lr, lcol, Math.min(0.32, lk * 1.15));
  }

  if (frameIdx >= 3 && frameIdx <= 10) {
    const k = (frameIdx - 3) / 7;
    if (arch === 'coordinator') {
      for (let i = 0; i < 6; i += 1) {
        const ang = (i / 6) * Math.PI * 2 + k * 2.1;
        const x = Math.round(24 + Math.cos(ang) * (8 + k * 7));
        const y = Math.round(25 + Math.sin(ang) * (7 + k * 6));
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.disc(x, y, 1.5, hex('#38bdf8'), 0.85 * (1 - k * 0.4));
          p.px(x, y, hex('#ffffff'));
        }
      }
      p.glow(24, 25, 10, hex('#38bdf8'), 0.28 * (1 - k * 0.5));
    } else if (arch === 'alpha') {
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 1.5;
        const x = Math.round(24 + Math.cos(ang) * (8 + k * 8));
        const y = Math.round(26 + Math.sin(ang) * (7 + k * 7));
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#fde047') : hex('#f59e0b'));
        }
      }
      p.glow(24, 26, 10, hex('#f59e0b'), 0.26 * (1 - k * 0.5));
    } else if (arch === 'tracker') {
      for (let i = 0; i < 7; i += 1) {
        const ang = (i / 7) * Math.PI * 2 + k * 2.4;
        const x = Math.round(24 + Math.cos(ang) * (7 + k * 9));
        const y = Math.round(24 + Math.sin(ang) * (6 + k * 7));
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#86efac') : hex('#22c55e'));
        }
      }
      p.glow(24, 24, 9, hex('#22c55e'), 0.25 * (1 - k * 0.5));
    } else if (arch === 'hunter') {
      const sx = 24;
      const sy = 16;
      p.line(sx - 6, Math.max(4, sy - 6), sx + 2, sy + 2, hex('#e879f9'), 0.9 * (1 - k * 0.4));
      p.line(sx + 2, sy + 2, sx - 2, sy + 8, hex('#a855f7'), 0.9 * (1 - k * 0.4));
      p.px(sx + 2, sy + 2, hex('#ffffff'));
      p.glow(sx, sy + 2, 9, hex('#a855f7'), 0.3 * (1 - k * 0.5));
    } else if (arch === 'sentinel') {
      const rx = 8 + k * 10;
      for (let i = 0; i < 12; i += 1) {
        const ang = (i / 12) * Math.PI * 2;
        const x = Math.round(24 + Math.cos(ang) * rx);
        const y = Math.round(41 + Math.sin(ang) * 2.6);
        if (x >= 3 && x <= 44 && y >= 36 && y <= 44) {
          p.dot(x, y, i % 2 === 0 ? hex('#6ee7b7') : hex('#10b981'), 0.9 * (1 - k * 0.4));
        }
      }
      p.glow(24, 34, 10, hex('#10b981'), 0.26 * (1 - k * 0.5));
    } else if (arch === 'arctic') {
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 1.9;
        const x = Math.round(24 + Math.cos(ang) * (7 + k * 8));
        const y = Math.round(25 + Math.sin(ang) * (7 + k * 8));
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#60a5fa'));
        }
      }
      p.glow(24, 25, 9, hex('#60a5fa'), 0.25 * (1 - k * 0.5));
    } else if (arch === 'watcher') {
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 1.4;
        const x = Math.round(24 + Math.cos(ang) * (8 + k * 8));
        const y = Math.round(24 + Math.sin(ang) * (7 + k * 7));
        if (x >= 3 && x <= 44 && y >= 3 && y <= 44) {
          p.px(x, y, i % 2 === 0 ? hex('#ffffff') : hex('#facc15'));
        }
      }
      p.glow(24, 24, 10, hex('#facc15'), 0.28 * (1 - k * 0.5));
    }
  }

  return composite(frame, new Uint8ClampedArray(W * H * 4), null);
}

/* ============================================================================
   STRIP PACKER, STUDIO MARKETPLACE BANNER (448x252) & QA SHEETS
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
  const BW = 448;
  const BH = 252;
  const out = new Uint8ClampedArray(BW * BH * 4);

  // Dark studio backdrop gradient (#0d1220 -> #151c2e) with subtle studio vignette & shelf ambiance
  for (let y = 0; y < BH; y += 1) {
    const ty = y / (BH - 1);
    const baseR = 13 + (21 - 13) * ty;
    const baseG = 18 + (28 - 18) * ty;
    const baseB = 32 + (46 - 32) * ty;
    for (let x = 0; x < BW; x += 1) {
      const nx = (x - BW * 0.5) / (BW * 0.55);
      const ny = (y - BH * 0.48) / (BH * 0.60);
      const r2 = nx * nx + ny * ny;
      const spot = Math.max(0, 1 - r2 * 0.55);
      const r = Math.min(255, Math.max(0, Math.round(baseR + spot * 10)));
      const g = Math.min(255, Math.max(0, Math.round(baseG + spot * 13)));
      const b = Math.min(255, Math.max(0, Math.round(baseB + spot * 20)));
      const o = (y * BW + x) * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }

  // Subtle shelf horizon lines behind each row for blind-box display shelf feel
  const drawShelfHighlight = (shelfY) => {
    for (let x = 22; x < BW - 22; x += 1) {
      const edgeFade = Math.sin(((x - 22) / (BW - 44)) * Math.PI);
      const alpha = 0.08 * edgeFade;
      const o = (shelfY * BW + x) * 4;
      out[o] = Math.min(255, Math.round(out[o] + 185 * alpha));
      out[o + 1] = Math.min(255, Math.round(out[o + 1] + 205 * alpha));
      out[o + 2] = Math.min(255, Math.round(out[o + 2] + 245 * alpha));
    }
  };
  drawShelfHighlight(109);
  drawShelfHighlight(227);

  // Subtle colored studio bounce aura + grounded elliptical shadow under each figurine
  const drawPedestalGlowAndShadow = (cx, cy, rx, ry, maxAlpha, bounceRgb) => {
    // Soft colored ambient glow on backdrop behind figurine base
    const glowRx = rx * 1.9;
    const glowRy = ry * 3.8;
    const gx0 = Math.max(0, Math.floor(cx - glowRx));
    const gx1 = Math.min(BW - 1, Math.ceil(cx + glowRx));
    const gy0 = Math.max(0, Math.floor(cy - glowRy));
    const gy1 = Math.min(BH - 1, Math.ceil(cy + glowRy * 0.7));
    for (let y = gy0; y <= gy1; y += 1) {
      for (let x = gx0; x <= gx1; x += 1) {
        const dx = (x - cx) / glowRx;
        const dy = (y - (cy - 10)) / glowRy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= 1) continue;
        const a = 0.09 * Math.pow(1 - d2, 2.0);
        const o = (y * BW + x) * 4;
        out[o] = Math.min(255, Math.round(out[o] + bounceRgb[0] * a));
        out[o + 1] = Math.min(255, Math.round(out[o + 1] + bounceRgb[1] * a));
        out[o + 2] = Math.min(255, Math.round(out[o + 2] + bounceRgb[2] * a));
      }
    }

    // Crisp soft elliptical floor contact shadow
    const x0 = Math.max(0, Math.floor(cx - rx));
    const x1 = Math.min(BW - 1, Math.ceil(cx + rx));
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(BH - 1, Math.ceil(cy + ry));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const d2 = dx * dx + dy * dy;
        if (d2 >= 1) continue;
        const a = maxAlpha * Math.pow(1 - d2, 1.5);
        const o = (y * BW + x) * 4;
        out[o] = Math.round(out[o] * (1 - a) + 4 * a);
        out[o + 1] = Math.round(out[o + 1] * (1 - a) + 6 * a);
        out[o + 2] = Math.round(out[o + 2] * (1 - a) + 12 * a);
      }
    }
  };

  // Exact 2x integer nearest-neighbor blit (48x48 -> 96x96)
  const blit2x = (src, dstX, dstY) => {
    const scale = 2;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const si = (y * W + x) * 4;
        const a = src[si + 3] / 255;
        if (a <= 0) continue;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const dx = dstX + x * scale + sx;
            const dy = dstY + y * scale + sy;
            if (dx < 0 || dx >= BW || dy < 0 || dy >= BH) continue;
            const di = (dy * BW + dx) * 4;
            out[di] = Math.round(src[si] * a + out[di] * (1 - a));
            out[di + 1] = Math.round(src[si + 1] * a + out[di + 1] * (1 - a));
            out[di + 2] = Math.round(src[si + 2] * a + out[di + 2] * (1 - a));
            out[di + 3] = 255;
          }
        }
      }
    }
  };

  // Top row: 4 figurines (coordinator, alpha, tracker, hunter) @ 96x96 each
  const topRow = ['coordinator', 'alpha', 'tracker', 'hunter'];
  const topXs = [14, 122, 230, 338];
  const topY = 18;
  topRow.forEach((arch, idx) => {
    const bx = topXs[idx];
    const spec = SPIRIT_SPECS[arch];
    drawPedestalGlowAndShadow(
      bx + 49,
      topY + 89,
      spec.floats ? 23 : 29,
      spec.floats ? 5 : 6.5,
      spec.floats ? 0.34 : 0.48,
      spec.bounceRgb,
    );
    blit2x(renderedMap[`${arch}:working`][0], bx, topY);
  });

  // Bottom row: 3 figurines centered (sentinel, arctic, watcher) @ 96x96 each
  const botRow = ['sentinel', 'arctic', 'watcher'];
  const botXs = [64, 176, 288];
  const botY = 136;
  botRow.forEach((arch, idx) => {
    const bx = botXs[idx];
    const spec = SPIRIT_SPECS[arch];
    drawPedestalGlowAndShadow(
      bx + 49,
      botY + 89,
      spec.floats ? 23 : 29,
      spec.floats ? 5 : 6.5,
      spec.floats ? 0.34 : 0.48,
      spec.bounceRgb,
    );
    blit2x(renderedMap[`${arch}:working`][0], bx, botY);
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
  const bandH = 176;
  const colW = 112;
  const sheetW = ARCHETYPES.length * colW + 24;
  const sheetH = bandH * 2;
  const out = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let y = 0; y < sheetH; y += 1) {
    const isLight = y >= bandH;
    const bg = isLight ? [238, 242, 247] : [13, 18, 32];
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
    blitScaled(src, bx, 10, 96);
    blitScaled(src, bx + 4, 114, 48);
    blitScaled(src, bx + 62, 126, 24);
    blitScaled(src, bx, bandH + 10, 96);
    blitScaled(src, bx + 4, bandH + 114, 48);
    blitScaled(src, bx + 62, bandH + 126, 24);
  });
  return encodePNG(sheetW, sheetH, out);
}

/* ============================================================================
   BAKE ALL 42 STRIPS, MARKETPLACE BANNER, CHARACTER-PACK.JSON & QA SHEETS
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
      frames.push(renderSpiritFrame(arch, state, f));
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
    spFrames.push(renderSpecialSpiritFrame(arch, f));
  }
  const spPng = packHorizontalStrip(spFrames, W, H);
  const spFilename = `${arch}-special.png`;
  fs.writeFileSync(path.join(SPRITES_DIR, spFilename), spPng);
  totalBytes += spPng.length;
  spritesManifest[arch].special = `sprites/${spFilename}`;
}

const bannerPng = buildMarketplaceBanner(renderedMap);
fs.writeFileSync(BANNER_OUT, bannerPng);

fs.writeFileSync(PREVIEW_DARK, buildPreviewSheet(renderedMap, [11, 15, 24]));
fs.writeFileSync(PREVIEW_LIGHT, buildPreviewSheet(renderedMap, [238, 242, 247]));
fs.writeFileSync(PREVIEW_SIZES, buildScalePreview(renderedMap));

const auraResult = bakePackAuras('spirits', PACK_DIR);

const packManifest = {
  schemaVersion: 1,
  id: 'spirits',
  name: 'Cozy Spirits',
  version: '1.2.0',
  description:
    'Seven handcrafted 48px collectible folklore figurines: porcelain kitsune, lucky daruma fox, lotus leaf sprite, obsidian oni, mossy golem, snow bunny, and twilight lantern.',
  author: 'Kite Studio',
  minKiteVersion: '0.1.128',
  category: 'figurines',
  tags: ['spirits', 'figurines', 'cozy', '48px'],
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
    swatches: ['#f97316', '#2dd4bf', '#a855f7', '#38bdf8'],
  },
};

fs.writeFileSync(MANIFEST_JSON, `${JSON.stringify(packManifest, null, 2)}\n`, 'utf-8');

// Diagnostic vertical fill report (working frame 0) + 336-frame zero-clipping bounds audit
let clippedFrames = 0;
for (const arch of ARCHETYPES) {
  for (const state of STATES) {
    const frames = renderedMap[`${arch}:${state}`];
    for (let f = 0; f < FRAMES; f += 1) {
      const rgba = frames[f];
      let touchesBorder = false;
      for (let i = 0; i < W; i += 1) {
        if (rgba[(0 * W + i) * 4 + 3] >= 200 || rgba[((H - 1) * W + i) * 4 + 3] >= 200) {
          touchesBorder = true;
          break;
        }
        if (rgba[(i * W + 0) * 4 + 3] >= 200 || rgba[(i * W + (W - 1)) * 4 + 3] >= 200) {
          touchesBorder = true;
          break;
        }
      }
      if (touchesBorder) {
        clippedFrames += 1;
        console.warn(`WARNING: border-touching opaque pixel in ${arch}:${state}[${f}]`);
      }
    }
  }
}

const fillStats = ARCHETYPES.map((arch) => {
  const rgba = renderedMap[`${arch}:working`][0];
  let minY = H;
  let maxY = -1;
  let minX = W;
  let maxX = -1;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (rgba[(y * W + x) * 4 + 3] >= 180) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  return `${arch}: x=${minX}..${maxX} (${maxX - minX + 1}px), y=${minY}..${maxY} (${maxY - minY + 1}px)`;
});

console.log(
  `Baked ${ARCHETYPES.length * STATES.length} Cozy Spirits V4 strips + ${auraResult.fileCount} aura strips: ${(totalBytes / 1024).toFixed(1)} KB sprites + ${(auraResult.totalBytes / 1024).toFixed(1)} KB auras.`,
);
console.log(`Banner (${(bannerPng.length / 1024).toFixed(1)} KB) -> ${BANNER_OUT}`);
console.log(`Manifest -> ${MANIFEST_JSON}`);
console.log(`QA sheets -> ${PREVIEW_DARK}, ${PREVIEW_LIGHT}, ${PREVIEW_SIZES}`);
console.log(`336-frame bounds audit: ${clippedFrames === 0 ? 'PASS (0 clipped frames)' : `WARN (${clippedFrames} border-touching frames)`}`);
console.log(`Fill stats:\n  ${fillStats.join('\n  ')}`);
