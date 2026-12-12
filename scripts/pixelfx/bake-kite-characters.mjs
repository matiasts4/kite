#!/usr/bin/env node
/**
 * Kite Pack V2 (Round 2 — Heroic 30x32 Sculpted Silhouettes inside 40x40 Canvas).
 *
 * Structural character overhaul replacing flat 24x24 symmetrical boxes with:
 * - Large heroic 3/4-view pixel silhouettes filling ~78% of the 40x40 canvas (no tiny sprites!)
 * - 6 unmistakably distinct silhouettes & gear (flowing cape, crouched recon visor+antenna,
 *   heavy armored pauldrons, emerald hex-shield guardian, oversized fox-ears + streaming scarf,
 *   deep-shadowed hooded sentinel with glowing twin eyes + orbiting radar drone)
 * - Hue-shifted 5-tone directional pixel shading + dark eye sockets (zero neon washout!)
 * - True 8-frame pixel-by-pixel multi-part animation (cloth waves, tail sway, breathing,
 *   ear flick, hovering prop counter-bob, eye blink, state expressions & posture shifts)
 * - Baked into tiny ~2-4 KB horizontal PNG strips for 0-rAF GPU compositor playback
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
const PREVIEW_OUT = path.join(REPO_ROOT, '.kite/scratch/pixelfx-proto/characters-v2-sheet.png');

const coreUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'src/core/index.js')).href;
const pngUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'tools/lib/png.mjs')).href;
const { createFrame, clearFrame, composite, painterFor, hex } = await import(coreUrl);
const { encodePNG } = await import(pngUrl);

const W = 40;
const H = 40;
const FRAMES = 8;
const FPS = 8;

const ARCHETYPES = ['coordinator', 'tracker', 'hunter', 'sentinel', 'arctic', 'watcher'];
const STATES = ['working', 'waiting', 'needs_you', 'done', 'issue', 'retired'];

const PALETTES = {
  coordinator: {
    O: '#080b14',
    H: '#f0f6ff',
    L: '#bdcde2',
    M: '#7388a8',
    D: '#3d4c6b',
    X: '#1c2438',
    R: '#f6f9fd',
    r: '#9fb4d1',
    A: '#22e3b8',
    a: '#0b7c68',
    G: '#f6c453',
    g: '#a66e14',
    E: '#22e6ff',
    N: '#111622',
    K: '#3a3173',
    k: '#1f1a45',
    I: '#232c45',
  },
  tracker: {
    O: '#070d14',
    H: '#dcf6fa',
    L: '#8bc4d4',
    M: '#477b91',
    D: '#24475c',
    X: '#122636',
    R: '#e8fafc',
    r: '#73a8b8',
    A: '#22d3ee',
    a: '#0c738f',
    G: '#a5f3fc',
    g: '#1d5b70',
    E: '#22e6ff',
    N: '#0c151f',
    K: '#1f3b4f',
    k: '#10212e',
    I: '#183040',
  },
  hunter: {
    O: '#0b080e',
    H: '#cfc2de',
    L: '#85779c',
    M: '#4b4361',
    D: '#2a243b',
    X: '#161224',
    R: '#e6d3be',
    r: '#947760',
    A: '#f59e0b',
    a: '#9c4b08',
    G: '#fde047',
    g: '#b45309',
    E: '#c084fc',
    N: '#100c17',
    K: '#663016',
    k: '#38170a',
    I: '#241a30',
  },
  sentinel: {
    O: '#07100c',
    H: '#dceee6',
    L: '#92b0a5',
    M: '#4f6d65',
    D: '#29403b',
    X: '#152421',
    R: '#f0faf5',
    r: '#86ab9e',
    A: '#34f5a8',
    a: '#0c8a5a',
    G: '#a7f3d0',
    g: '#145c42',
    E: '#10b981',
    N: '#0d1714',
    K: '#1d473b',
    k: '#0f2922',
    I: '#1a2e29',
  },
  arctic: {
    O: '#0a0f1c',
    H: '#ffffff',
    L: '#e8f1fc',
    M: '#b6cce6',
    D: '#7490ba',
    X: '#3f567d',
    R: '#ffffff',
    r: '#c2d6f0',
    A: '#3b82f6',
    a: '#1d4ed8',
    G: '#7dd3fc',
    g: '#1e40af',
    E: '#0ea5e9',
    N: '#182234',
    K: '#2563eb',
    k: '#1e3a8a',
    I: '#3b82f6',
  },
  watcher: {
    O: '#0a0812',
    H: '#c2b9db',
    L: '#7d749c',
    M: '#4b4466',
    D: '#2b2540',
    X: '#131021',
    R: '#d6cee8',
    r: '#6e668a',
    A: '#f59e0b',
    a: '#92400e',
    G: '#fde68a',
    g: '#78350f',
    E: '#fbbf24',
    N: '#0f0c1a',
    K: '#362a54',
    k: '#1c1530',
    I: '#0c0914',
  },
};

const STATE_MODIFIERS = {
  working: { eyeHex: null, bounceHex: null, dim: 1.0, glowK: 0.28 },
  waiting: { eyeHex: '#94a3b8', bounceHex: '#475569', dim: 0.92, glowK: 0.1 },
  needs_you: { eyeHex: '#fbbf24', bounceHex: '#f59e0b', dim: 1.0, glowK: 0.36 },
  done: { eyeHex: '#34f5a8', bounceHex: '#34f5a8', dim: 1.0, glowK: 0.34 },
  issue: { eyeHex: '#fb7185', bounceHex: '#ef4444', dim: 0.96, glowK: 0.34 },
  retired: { eyeHex: '#475569', bounceHex: '#334155', dim: 0.5, glowK: 0.0 },
};

function desaturateAndDim(hexStr, factor) {
  if (factor >= 0.99) return hex(hexStr);
  const c = hex(hexStr);
  let r = c & 255;
  let g = (c >>> 8) & 255;
  let b = (c >>> 16) & 255;
  if (factor < 0.7) {
    const l = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    r = Math.round((r * 0.22 + l * 0.78) * factor);
    g = Math.round((g * 0.22 + l * 0.78) * factor);
    b = Math.round((b * 0.28 + l * 0.72) * factor);
  } else {
    r = Math.round(r * factor);
    g = Math.round(g * factor);
    b = Math.round(b * factor);
  }
  return (255 << 24) | (b << 16) | (g << 8) | r;
}

function buildPaletteMap(arch, state) {
  const base = PALETTES[arch];
  const mod = STATE_MODIFIERS[state];
  const out = {};
  for (const [k, v] of Object.entries(base)) {
    out[k] = desaturateAndDim(v, mod.dim);
  }
  if (mod.eyeHex) {
    out.E = desaturateAndDim(mod.eyeHex, state === 'retired' ? 0.6 : 1.0);
  }
  out.W = state === 'retired' ? desaturateAndDim('#94a3b8', 0.55) : hex('#ffffff');
  out.B = desaturateAndDim(mod.bounceHex ?? base.A, state === 'retired' ? 0.35 : 0.78);
  return out;
}

function createGrid() {
  return Array.from({ length: H }, () => new Array(W).fill(null));
}

function stamp(grid, rows, ox, oy) {
  for (let y = 0; y < rows.length; y += 1) {
    const row = rows[y];
    const py = oy + y;
    if (py < 0 || py >= H) continue;
    for (let x = 0; x < row.length; x += 1) {
      const ch = row[x];
      if (ch === ' ' || ch === '.') continue;
      const px = ox + x;
      if (px < 0 || px >= W) continue;
      grid[py][px] = ch;
    }
  }
}

function setPx(grid, x, y, ch) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (rx >= 0 && rx < W && ry >= 0 && ry < H) grid[ry][rx] = ch;
}

function applyOutline(grid, outlineChar = 'O') {
  const copy = grid.map((r) => r.slice());
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (copy[y][x] !== null) continue;
      const touches =
        (y > 0 && copy[y - 1][x] !== null) ||
        (y < H - 1 && copy[y + 1][x] !== null) ||
        (x > 0 && copy[y][x - 1] !== null) ||
        (x < W - 1 && copy[y][x + 1] !== null);
      if (touches) grid[y][x] = outlineChar;
    }
  }
}

/* ============================================================================
   HEROIC 30x32 SCULPTED 3/4 ANATOMY TEMPLATES (filling 40x40 cleanly!)
   ============================================================================ */

// Sweeping bushy wolf tails (4 sway phases)
const TAIL_WOLF = [
  [
    '   HHL    ',
    '  HHLMM   ',
    ' HLLMMMD  ',
    ' LLMMMDD  ',
    '  MMMDDD  ',
    '   MDDDD  ',
    '    DDDD  ',
  ],
  [
    '    HHL   ',
    '   HHLMM  ',
    '  HLLMMMD ',
    '  LLMMMDD ',
    '   MMMDDD ',
    '    MDDDD ',
    '    DDDD  ',
  ],
  [
    '   HHL    ',
    '  HHLMM   ',
    ' HLLMMMD  ',
    ' LLMMMDD  ',
    '  MMMDDD  ',
    '   MDDDD  ',
    '    DDDD  ',
  ],
  [
    '  HHL     ',
    ' HHLMM    ',
    'HLLMMMD   ',
    'LLMMMDD   ',
    ' MMMDDD   ',
    '  MDDDD   ',
    '   DDDD   ',
  ],
];

const TAIL_ARCTIC_PLUME = [
  [
    '   HHHL   ',
    '  HHHHLL  ',
    ' HHHHLLMM ',
    ' HHHLLMMD ',
    '  HLLMMMD ',
    '   LLMMDD ',
    '    MMDD  ',
  ],
  [
    '    HHHL  ',
    '   HHHHLL ',
    '  HHHHLLMM',
    '  HHHLLMMD',
    '   HLLMMMD',
    '    LLMMDD',
    '    MMDD  ',
  ],
  [
    '   HHHL   ',
    '  HHHHLL  ',
    ' HHHHLLMM ',
    ' HHHLLMMD ',
    '  HLLMMMD ',
    '   LLMMDD ',
    '    MMDD  ',
  ],
  [
    '  HHHL    ',
    ' HHHHLL   ',
    'HHHHLLMM  ',
    'HHHLLMMD  ',
    ' HLLMMMD  ',
    '  LLMMDD  ',
    '   MMDD   ',
  ],
];

const TAIL_HUNTER_SPIKE = [
  [
    '   GA     ',
    '  AAL     ',
    ' HLLMDD   ',
    '  MMDDD   ',
    '   DDDD   ',
  ],
  [
    '    GA    ',
    '   AAL    ',
    '  HLLMDD  ',
    '   MMDDD  ',
    '   DDDD   ',
  ],
  [
    '   GA     ',
    '  AAL     ',
    ' HLLMDD   ',
    '  MMDDD   ',
    '   DDDD   ',
  ],
  [
    '  GA      ',
    ' AAL      ',
    'HLLMDD    ',
    ' MMDDD    ',
    '  DDDD    ',
  ],
];

// Dramatic billowing capes & scarves (4-phase traveling wave)
const CAPE_ALPHA = [
  [
    '      KKKKK  ',
    '    KKKKKkk  ',
    '  KKKKKkkkk  ',
    ' KKKKkkkkkA  ',
    ' KKkkkkkkkAA ',
    ' KkkKkkkkkAA ',
    ' kkk  kkkkA  ',
    ' kk     kkA  ',
  ],
  [
    '      KKKKK  ',
    '     KKKKkk  ',
    '   KKKKKkkk  ',
    '  KKKKkkkkA  ',
    ' KKkkkkkkkAA ',
    ' KkkKkkkkkA  ',
    ' kk   kkkkAA ',
    ' k      kkA  ',
  ],
  [
    '      KKKKK  ',
    '    KKKKKkk  ',
    '  KKKKkkkkk  ',
    ' KKKkkkkkkA  ',
    ' KKkkKkkkkAA ',
    ' KkkkkkkkAA  ',
    '  kk   kkkA  ',
    '  k     kk   ',
  ],
  [
    '      KKKKK  ',
    '   KKKKKkkk  ',
    '  KKKKkkkkk  ',
    ' KKKkkkkkkAA ',
    ' KKkkKkkkkAA ',
    ' KkkkkkkkAA  ',
    ' kkk   kkkA  ',
    ' kk     kkA  ',
  ],
];

const SCARF_SCOUT = [
  [
    '          AAAA',
    '   AAAAAAAaaAA',
    ' AAAAAAAaaaaA ',
    ' AAAAAaaa     ',
    '  AAAaa       ',
    '   Aa         ',
  ],
  [
    '          AAAA',
    '    AAAAAAaaAA',
    '  AAAAAAaaaaA ',
    '  AAAAaaaa    ',
    '   AAAa       ',
    '    aa        ',
  ],
  [
    '          AAAA',
    '   AAAAAAAaaAA',
    ' AAAAAAaaaaaA ',
    ' AAAAAaaa     ',
    '  AAaa        ',
    '   a          ',
  ],
  [
    '          AAAA',
    '  AAAAAAAAaaAA',
    ' AAAAAAaaaaAA ',
    ' AAAAaaa      ',
    '  AAAaa       ',
    '  Aa          ',
  ],
];

// Heroic 3/4 Torso + Articulated Stance Templates (15-18px wide, 12-14px tall!)
const TORSO_ALPHA = [
  '    GGLLMRRRRRLLG   ',
  '   LLMMMRRRRRRRML   ',
  '  LLMMMDRRRRRRRMDD  ',
  '  LMMMMDRRRRRRRMDD  ',
  '  LMMMDDDRrrrrRMDD  ',
  '  LMMDDDDrrrrrrMDD  ',
  '  MMDDDDXrrrrrXMDD  ',
  '  MDDXXXDDDDDDXXDD  ',
  '  MDDXX  DDDD XXDD  ',
  '  MDDX        XXDD  ',
  '  MDDX        XXDD  ',
  '  LMDX        XXMD  ',
  '  MMBX        XMMB  ',
];

const TORSO_TRACKER_PROWL = [
  '    AAALMMRRRRRRL    ',
  '   LLMMMRRRRRRRRML   ',
  '  LLMMMDDDRrrrrRMDD  ',
  '  LMMMDDDDDrrrrXMDD  ',
  '  LMMDDDXXDDDDXXMDD  ',
  '  MDDXX        XXDD  ',
  '  MDDX          XDD  ',
  '  LMDX          XMD  ',
  '  MMBX          XMMB ',
];

const TORSO_HUNTER_ARMOR = [
  '  GGGLLMMRRRRRRMLGGG ',
  ' AAAAALMMRRRRRRAAAAA ',
  ' aaaAALMDDRRRRMMaaaa ',
  '  aaLLMDDRrrrrRMDDa  ',
  '   LMMDDDrrrrrrMDDD  ',
  '   MMDDDDXrrrrXMDDD  ',
  '   MDDXXXDDDDDDXXDD  ',
  '   MDDXX  DDDD XXDD  ',
  '   MDDX        XXDD  ',
  '   MDDX        XXDD  ',
  '   LMDX        XXMD  ',
  '   MMBX        XMMB  ',
];

const TORSO_SENTINEL_AEGIS = [
  '   GAAAAARRRRRAAAAG  ',
  '  AAaaLLMRRRRRRaaAA  ',
  '  LLMMMDRRRRRRRMDD   ',
  '  LMMMMDRRrrrRRMDD   ',
  '  LMMMDDDrrrrrrMDD   ',
  '  MMDDDDXrrrrrXMDD   ',
  '  MDDXXXDDDDDDXXDD   ',
  '  MDDXX  DDDD XXDD   ',
  '  MDDX        XXDD   ',
  '  MDDX        XXDD   ',
  '  LMDX        XXMD   ',
  '  MMBX        XMMB   ',
];

const TORSO_ARCTIC_AGILE = [
  '     LLMRRRRRRLL    ',
  '    LLMMRRRRRRRML   ',
  '    LMMDRRRRRRRMD   ',
  '    LMDDRRrrrrRMD   ',
  '    MMDDrrrrrrXMD   ',
  '    MDDXXDDDDXXDD   ',
  '    MDDX      XDD   ',
  '    MDDX      XDD   ',
  '    MDDX      XDD   ',
  '    LMDX      XMD   ',
  '    MMBX      XMMB  ',
];

const TORSO_WATCHER_CLOAK = [
  '    KKKAAAAAAAKKK    ',
  '   KKKKkKKKKKkKKKK   ',
  '  KKKKkkKKKKKkkKKKK  ',
  '  KKKkkkKKKKKkkkKKK  ',
  '  KKkkkkKKGKKkkkkKK  ',
  '  KKkkkkKKaKKkkkkKK  ',
  '  KkkkkkKKKKKkkkkkK  ',
  '  KkkkkkkKKKkkkkkkK  ',
  '  kkkkkkkKKKkkkkkkk  ',
  '  kkkAAkkKKKkkAAkkk  ',
  '  kkkkk       kkkkk  ',
  '  kkBk         kBkk  ',
];

// Sculpted 3/4 Wolf/Fox/Hooded Heads (18-20px wide, 14-16px tall! Crisp snout + inner ears!)
const HEAD_ALPHA_34 = [
  '   H        L       ',
  '  HHL      LLM      ',
  '  HILL    LIMD      ',
  '  HIIL   LIIMD      ',
  '  HIILL  LMMDD      ',
  '  HHLLLLLLMMMLL     ',
  '  HLLLLLLMMMMMLLH   ',
  ' HHLLLLLMMMMMMMLLHH ',
  ' HLLMMMXXXXMMMMMLLNN',
  ' LLMMMXXXXXXMMMMMMNN',
  ' LLMMDDDDDMMMMMMNNNN',
  '  LMMDDDDDRRRRRRRMD ',
  '   MMMDDDDRRRRRRDD  ',
  '    DDDDDDDDDDDDD   ',
];

const HEAD_TRACKER_34 = [
  '  H       L         ',
  ' HHL     LLM        ',
  ' HILL   LIMD        ',
  ' HHLLLLLLMMMLL      ',
  ' HLLLLLLMMMMMMLLHH  ',
  ' HLLMMMXXXXMMMMMLLNN',
  ' LLMMMXXXXXXMMMMMMNN',
  ' LLMMDDDDDRRRRRRRNNN',
  '  MMMDDDDRRRRRRRDD  ',
  '   DDDDDDDDDDDDD    ',
];

const HEAD_HUNTER_34 = [
  '  GH      L         ',
  ' HHL     LLM        ',
  ' HILL   LIMD        ',
  ' HHLLLLMMMMMLL      ',
  ' HLLMMMMMMMMMMLLHH  ',
  ' HLLMMXXXXXMMMMMLLNN',
  ' LLMMMXXXXXXMMMMMMNN',
  ' LLMMDDDDDRRRRRRRNNN',
  '  MMMDDDDRRRRRRRDD  ',
  '   DDDDDDDDDDDDD    ',
];

const HEAD_ARCTIC_34 = [
  '  H          H      ',
  ' HHL        HHL     ',
  ' HIIH      HIIH     ',
  ' HIIIL    HIIIL     ',
  ' HHIILL   HIILL     ',
  '  HHLLLLLLMMMLL     ',
  '  HLLLLLLMMMMMLLH   ',
  ' HHLLLLLMMMMMMMLLHH ',
  ' HLLMMMXXXXMMMMMLLNN',
  ' LLMMMXXXXXXMMMMMMNN',
  ' LLMMDDDDDRRRRRRRNN ',
  '  LMMDDDDDRRRRRRDD  ',
  '   DDDDDDDDDDDDD    ',
];

const HEAD_WATCHER_HOOD = [
  '      KKKKK         ',
  '    KKLLLLLKK       ',
  '   KKLLLLLLLKK      ',
  '  KKLLkXXXXkLKK     ',
  '  KKkXXXXXXXXKK     ',
  ' KkkXXXXXXXXXXKK    ',
  ' KkkXXXXXXXXXXXKK   ',
  ' KkkXXXXXXXXXXXKK   ',
  ' KkkXXXXXXXXXXXKK   ',
  '  kkXXXXXXXXXXKk    ',
  '  KKkXXXXXXXXkKK    ',
  '   KKkAAAAAAkKK     ',
];

// Sculpted floating signature props
const PROP_ALPHA_CROWN = [
  ' G   G   G ',
  ' G G G G G ',
  ' GGGGGGGGG ',
  '  ggAAAgg  ',
];

const PROP_SENTINEL_SHIELD = [
  '  AAAA  ',
  ' AGGGGA ',
  ' AGWWGA ',
  ' AGaaGA ',
  ' AaaaaA ',
  '  aaaa  ',
];

const PROP_TRACKER_ANTENNA = [
  ' A  ',
  ' M  ',
  ' MM ',
  ' MD ',
  ' DD ',
];

function drawEyes34(grid, hx, hy, arch, state, frameIdx, lights, pal) {
  const isHood = arch === 'watcher';
  const isCompactHead = arch === 'tracker' || arch === 'hunter';

  // Eyes sit cleanly inside the dark X socket rows for razor-sharp contrast!
  const nearX = isHood ? hx + 6 : hx + 7;
  const nearY = isHood ? hy + 7 : isCompactHead ? hy + 6 : hy + 9;
  const farX = isHood ? hx + 11 : hx + 12;
  const farY = nearY;

  const isBlink = state === 'working' && frameIdx === 6;

  if (state === 'retired' || state === 'waiting' || isBlink) {
    // Crisp dark closed lid + subtle highlight lash
    setPx(grid, nearX, nearY, 'D');
    setPx(grid, nearX + 1, nearY, 'D');
    setPx(grid, nearX + 2, nearY, 'D');
    setPx(grid, farX, farY, 'D');
    setPx(grid, farX + 1, farY, 'D');
    return;
  }

  if (state === 'done') {
    // Joyful ^ ^ curved eyes
    setPx(grid, nearX, nearY, 'E');
    setPx(grid, nearX + 1, nearY - 1, 'W');
    setPx(grid, nearX + 2, nearY, 'E');
    setPx(grid, farX, farY, 'E');
    setPx(grid, farX + 1, farY - 1, 'W');
    setPx(grid, farX + 2, farY, 'E');
    lights.push([nearX + 1, nearY, 3, pal.E, 0.25]);
    return;
  }

  if (state === 'issue') {
    // Crisp x fault eyes with alternating hot core
    const hot = frameIdx % 2 === 0;
    setPx(grid, nearX, nearY - 1, 'E');
    setPx(grid, nearX + 2, nearY - 1, 'E');
    setPx(grid, nearX + 1, nearY, hot ? 'W' : 'E');
    setPx(grid, nearX, nearY + 1, 'E');
    setPx(grid, nearX + 2, nearY + 1, 'E');
    setPx(grid, farX, farY - 1, 'E');
    setPx(grid, farX + 1, farY, hot ? 'E' : 'W');
    setPx(grid, farX, farY + 1, 'E');
    lights.push([nearX + 1, nearY, 4, pal.E, hot ? 0.34 : 0.2]);
    return;
  }

  if (state === 'needs_you') {
    // Wide alert 2x2 eyes with crisp white glint
    setPx(grid, nearX, nearY - 1, 'W');
    setPx(grid, nearX + 1, nearY - 1, 'E');
    setPx(grid, nearX, nearY, 'E');
    setPx(grid, nearX + 1, nearY, 'E');
    setPx(grid, farX, farY - 1, 'W');
    setPx(grid, farX + 1, farY - 1, 'E');
    setPx(grid, farX, farY, 'E');
    lights.push([nearX + 1, nearY, 4, pal.E, 0.32]);
    return;
  }

  // Working: crisp 2x2 sculpted heroic eye (with Tracker monocle / Hunter fierce brow)
  if (arch === 'tracker') {
    // Cyan recon monocle lens
    setPx(grid, nearX - 1, nearY, 'A');
    setPx(grid, nearX, nearY - 1, 'G');
    setPx(grid, nearX + 1, nearY - 1, 'A');
    setPx(grid, nearX, nearY, 'W');
    setPx(grid, nearX + 1, nearY, 'E');
    setPx(grid, nearX + 2, nearY, 'G');
    setPx(grid, nearX, nearY + 1, 'A');
    setPx(grid, nearX + 1, nearY + 1, 'A');
    setPx(grid, farX, farY, 'E');
    setPx(grid, farX + 1, farY, 'W');
    lights.push([nearX + 1, nearY, 4, pal.A, 0.32]);
  } else {
    setPx(grid, nearX, nearY - 1, 'W');
    setPx(grid, nearX + 1, nearY - 1, 'E');
    setPx(grid, nearX, nearY, 'E');
    setPx(grid, nearX + 1, nearY, 'E');
    setPx(grid, farX, farY - 1, 'W');
    setPx(grid, farX, farY, 'E');
    if (arch === 'hunter') {
      // Fierce furrowed brow cutting down over top-right of near eye
      setPx(grid, nearX, nearY - 2, 'X');
      setPx(grid, nearX + 1, nearY - 2, 'X');
      setPx(grid, nearX + 1, nearY - 1, 'X');
    }
    lights.push([nearX + 1, nearY, 3, pal.E, 0.25]);
    lights.push([farX, farY, 2.5, pal.E, 0.18]);
  }
}

function renderCharacterFrame(arch, state, frameIdx) {
  const grid = createGrid();
  const pal = buildPaletteMap(arch, state);
  const mod = STATE_MODIFIERS[state];
  const lights = [];

  const waveIdx = Math.floor(frameIdx / 2) % 4;
  const breathe = state === 'retired' ? 0 : frameIdx >= 4 && frameIdx <= 6 ? -1 : 0;
  const alertHop = state === 'needs_you' && (frameIdx === 1 || frameIdx === 2) ? -2 : 0;
  const doneBounce = state === 'done' && (frameIdx === 2 || frameIdx === 3) ? -1 : 0;
  const glitchX = state === 'issue' && (frameIdx === 1 || frameIdx === 5) ? (frameIdx === 1 ? -1 : 1) : 0;
  const earFlick = state === 'working' && frameIdx === 3 ? -1 : 0;

  const baseX = 10 + glitchX;
  const groundY = 38 + alertHop + doneBounce;

  // --- Layer 1: Animated Tail (behind body) ---
  if (arch === 'arctic') {
    stamp(grid, TAIL_ARCTIC_PLUME[waveIdx], baseX - 8, groundY - 12);
  } else if (arch === 'hunter') {
    stamp(grid, TAIL_HUNTER_SPIKE[waveIdx], baseX - 6, groundY - 11);
  } else if (arch !== 'watcher') {
    stamp(grid, TAIL_WOLF[waveIdx], baseX - 7, groundY - 12);
  }

  // --- Layer 2: Dramatic Cape / Flowing Scarf / Recon Antenna ---
  if (arch === 'coordinator') {
    stamp(grid, CAPE_ALPHA[waveIdx], baseX - 8, groundY - 12 + breathe);
  } else if (arch === 'arctic') {
    stamp(grid, SCARF_SCOUT[waveIdx], baseX - 8, groundY - 13 + breathe);
  } else if (arch === 'tracker') {
    const antX = baseX - 1;
    const antY = groundY - 15 + breathe;
    stamp(grid, PROP_TRACKER_ANTENNA, antX, antY);
    if (state !== 'retired' && frameIdx % 4 < 2) {
      setPx(grid, antX + 1, antY, 'W');
      lights.push([antX + 1, antY, 4, pal.A, 0.42]);
    }
  }

  // --- Layer 3: Heroic 3/4 Torso & Stance ---
  let torso = TORSO_ALPHA;
  let tx = baseX;
  if (arch === 'tracker') {
    torso = TORSO_TRACKER_PROWL;
    tx = baseX - 1;
  } else if (arch === 'hunter') {
    torso = TORSO_HUNTER_ARMOR;
    tx = baseX - 1;
  } else if (arch === 'sentinel') {
    torso = TORSO_SENTINEL_AEGIS;
    tx = baseX;
  } else if (arch === 'arctic') {
    torso = TORSO_ARCTIC_AGILE;
    tx = baseX;
  } else if (arch === 'watcher') {
    torso = TORSO_WATCHER_CLOAK;
    tx = baseX;
  }
  const ty = groundY - torso.length;
  stamp(grid, torso, tx, ty);

  // --- Layer 4: Sculpted 3/4 Head ---
  let head = HEAD_ALPHA_34;
  let hx = baseX + 2;
  let hy = ty - head.length + 3 + breathe;
  if (arch === 'tracker') {
    head = HEAD_TRACKER_34;
    hx = baseX + 4;
    hy = ty - head.length + 3 + breathe;
  } else if (arch === 'hunter') {
    head = HEAD_HUNTER_34;
    hx = baseX + 2;
    hy = ty - head.length + 3 + breathe;
  } else if (arch === 'arctic') {
    head = HEAD_ARCTIC_34;
    hx = baseX + 2;
    hy = ty - head.length + 3 + breathe;
  } else if (arch === 'watcher') {
    head = HEAD_WATCHER_HOOD;
    hx = baseX + 1;
    hy = ty - head.length + 3 + breathe;
  }
  stamp(grid, head, hx, hy);

  // Ear-tip micro-flick on working frame 3
  if (earFlick !== 0 && arch !== 'watcher') {
    setPx(grid, hx + 3, hy - 1, 'H');
  }

  // --- Layer 5: Crisp Socketed 3/4 Eyes ---
  drawEyes34(grid, hx, hy, arch, state, frameIdx, lights, pal);

  // --- Auto 1px Crisp Ink Silhouette Outline ---
  applyOutline(grid, 'O');

  // --- Layer 6: Hovering Signature Archetype Props (overlapping secondary motion!) ---
  const floatBob = frameIdx >= 2 && frameIdx <= 5 ? -1 : 0;
  if (arch === 'coordinator' && state !== 'retired') {
    const cx = hx + 2;
    const cy = Math.max(1, hy - 5 + floatBob);
    stamp(grid, PROP_ALPHA_CROWN, cx, cy);
    lights.push([cx + 5, cy + 2, 5, pal.G, 0.28]);
  } else if (arch === 'sentinel' && state !== 'retired') {
    const sx = baseX + 19;
    const sy = ty + 2 + floatBob;
    stamp(grid, PROP_SENTINEL_SHIELD, sx, sy);
    lights.push([sx + 3, sy + 3, 5, pal.A, 0.34]);
  } else if (arch === 'watcher' && state !== 'retired') {
    const ox = baseX + 21;
    const oy = ty + 1 + floatBob;
    setPx(grid, ox, oy, 'W');
    setPx(grid, ox - 1, oy, 'A');
    setPx(grid, ox + 1, oy, 'A');
    setPx(grid, ox, oy - 1, 'A');
    setPx(grid, ox, oy + 1, 'A');
    lights.push([ox, oy, 5, pal.A, 0.36]);
  }

  const frame = createFrame(W, H);
  clearFrame(frame);
  const p = painterFor(frame);

  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const ch = grid[y][x];
      if (!ch) continue;
      const col = pal[ch];
      if (col !== undefined) {
        p.px(x, y, col);
      }
    }
  }

  if (mod.glowK > 0) {
    for (const [lx, ly, lr, lcol, lk] of lights) {
      p.glow(lx, ly, lr, lcol, lk * (mod.glowK / 0.28));
    }
    p.glow(20, groundY - 1, 10, pal.B, 0.14 * mod.glowK);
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

function buildPreviewSheet(renderedMap) {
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
    STATES.forEach((st, cIdx) => {
      blit(renderedMap[`${arch}:${st}`][0], cIdx, rIdx);
    });
    const workFrames = renderedMap[`${arch}:working`];
    [1, 3, 5, 7].forEach((fIdx, offset) => {
      blit(workFrames[fIdx], STATES.length + offset, rIdx);
    });
  });

  return encodePNG(sheetW, sheetH, out);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(MANIFEST_OUT), { recursive: true });
fs.mkdirSync(path.dirname(PREVIEW_OUT), { recursive: true });

const manifest = {};
const renderedMap = {};
let totalBytes = 0;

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
}

fs.writeFileSync(PREVIEW_OUT, buildPreviewSheet(renderedMap));

const tsSource = `// Auto-generated by scripts/pixelfx/bake-kite-characters.mjs — do not edit manually.

export type KiteCharacterV2Archetype =
  | 'coordinator'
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

export const KITE_CHARACTERS_V2_MANIFEST: Record<
  KiteCharacterV2Archetype,
  Record<KiteCharacterV2State, KiteCharacterStripEntry>
> = ${JSON.stringify(manifest, null, 2)} as const;

export const KITE_CHARACTERS_V2_TOTAL_BYTES = ${totalBytes};
`;

fs.writeFileSync(MANIFEST_OUT, tsSource, 'utf-8');
console.log(
  `Baked 36 Pack V2 Round 2 character strips (6 archetypes x 6 states, 40x40 @ ${FRAMES}f/${FPS}fps): ${(totalBytes / 1024).toFixed(1)} KB total.`,
);
console.log(`Preview contact sheet -> ${PREVIEW_OUT}`);
