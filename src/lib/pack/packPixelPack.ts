import type { PackArchetypeId, PackPixelState } from '../packCharacters';

export type PackPixelArchetype =
  | 'coordinator'
  | 'alpha'
  | 'tracker'
  | 'hunter'
  | 'sentinel'
  | 'arctic'
  | 'watcher';

export type PackPixelPreset = 'pack' | 'arcade';

export type PixelTone =
  | 'O'
  | 'B'
  | 'H'
  | 'S'
  | 'W'
  | 'A'
  | 'G'
  | 'C'
  | 'R'
  | 'K'
  | 'D'
  | 'M'
  | 'L'
  | 'T'
  | 'F'
  | 'I'
  | 'P'
  | 'E'
  | 'V';

export interface PixelSpan {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h?: number;
  readonly c: PixelTone;
}

export interface PackPixelSprite {
  readonly width: number;
  readonly height: number;
  readonly body: readonly PixelSpan[];
  readonly accessory: readonly PixelSpan[];
}

export interface PackPixelStateLayer {
  readonly eyes: readonly PixelSpan[];
  readonly badge: readonly PixelSpan[];
}

export interface PackPedestalPalette {
  readonly accent: string;
  readonly rimStart: string;
  readonly rimMid: string;
  readonly rimHighlight: string;
  readonly topCenter: string;
  readonly topMid: string;
  readonly topOuter: string;
  readonly rimBase: string;
  readonly shadow: string;
}

export const PACK_PIXEL_GRID_SIZE = 24;
export const ARCADE_PIXEL_GRID_SIZE = 18;
export const DEFAULT_PACK_PIXEL_PRESET: PackPixelPreset = 'pack';

const TONES = 'OBHSWAGCRKDMLTFIPEV';

const SHARED_TONE_HEX: Record<Exclude<PixelTone, 'E' | 'A' | 'B' | 'H' | 'S'>, string> = {
  O: '#0a0c12',
  K: '#252b36',
  D: '#4b5668',
  M: '#7d8a9e',
  L: '#d9d5c9',
  T: '#9f7c5c',
  F: '#eef4fb',
  I: '#9eb7d1',
  P: '#58464c',
  W: '#f6f7fb',
  G: '#fbbf24',
  C: '#67e8f9',
  R: '#fb7185',
  V: '#34f5a8',
};

interface BreedColorProfile {
  readonly eye: string;
  readonly accent: string;
  readonly arcadeBase: string;
  readonly arcadeHighlight: string;
  readonly arcadeShadow: string;
}

const BREED_COLORS: Record<PackPixelArchetype, BreedColorProfile> = {
  coordinator: {
    eye: '#f5a623',
    accent: '#34f5a8',
    arcadeBase: '#9f87ff',
    arcadeHighlight: '#d4c9ff',
    arcadeShadow: '#46319e',
  },
  alpha: {
    eye: '#38bdf8',
    accent: '#34f5a8',
    arcadeBase: '#5da6ff',
    arcadeHighlight: '#b9d8ff',
    arcadeShadow: '#1e4a8a',
  },
  tracker: {
    eye: '#22d3ee',
    accent: '#67e8f9',
    arcadeBase: '#38d39f',
    arcadeHighlight: '#a5f3d8',
    arcadeShadow: '#13604a',
  },
  hunter: {
    eye: '#a78bfa',
    accent: '#fbbf24',
    arcadeBase: '#f59e42',
    arcadeHighlight: '#fed7aa',
    arcadeShadow: '#7c3a0f',
  },
  sentinel: {
    eye: '#10b981',
    accent: '#34f5a8',
    arcadeBase: '#eab308',
    arcadeHighlight: '#fef08a',
    arcadeShadow: '#713f12',
  },
  arctic: {
    eye: '#60a5fa',
    accent: '#67e8f9',
    arcadeBase: '#cbd5e1',
    arcadeHighlight: '#f8fafc',
    arcadeShadow: '#475569',
  },
  watcher: {
    eye: '#f59e0b',
    accent: '#67e8f9',
    arcadeBase: '#f43f5e',
    arcadeHighlight: '#fda4af',
    arcadeShadow: '#881337',
  },
};

export function mapKiteArchetypeToPixel(
  archetype: PackArchetypeId,
  isCoordinator = false,
): PackPixelArchetype {
  if (isCoordinator) return 'coordinator';
  if (archetype === 'scout') return 'arctic';
  return archetype;
}

export function resolvePixelToneFill(
  tone: PixelTone,
  archetype: PackPixelArchetype,
): string {
  const profile = BREED_COLORS[archetype];
  if (tone === 'E') return profile.eye;
  if (tone === 'A') return profile.accent;
  if (tone === 'B') return profile.arcadeBase;
  if (tone === 'H') return profile.arcadeHighlight;
  if (tone === 'S') return profile.arcadeShadow;
  return SHARED_TONE_HEX[tone];
}

export function getPackPedestalPalette(
  archetype: PackPixelArchetype,
  state: PackPixelState,
): PackPedestalPalette {
  const profile = BREED_COLORS[archetype];
  const stateAccent =
    state === 'issue'
      ? '#fb7185'
      : state === 'needs_you'
        ? '#fbbf24'
        : state === 'done'
          ? '#34f5a8'
          : state === 'retired'
            ? '#64748b'
            : profile.eye;

  return {
    accent: stateAccent,
    rimStart: '#1e2438',
    rimMid: stateAccent,
    rimHighlight: state === 'issue' ? '#fda4af' : state === 'needs_you' ? '#fde68a' : '#67e8f9',
    topCenter: '#1b2136',
    topMid: '#0d101c',
    topOuter: '#06080f',
    rimBase: '#070910',
    shadow: '#03040a',
  };
}

function parseSpans(grid: string, yOff = 0, xOff = 0): PixelSpan[] {
  if (!grid) return [];
  const spans: PixelSpan[] = [];
  const rows = grid.split('|');
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r] ?? '';
    let x = 0;
    while (x < row.length) {
      const ch = row[x] ?? '.';
      if (!TONES.includes(ch)) {
        x += 1;
        continue;
      }
      let end = x + 1;
      while (end < row.length && row[end] === ch) {
        end += 1;
      }
      spans.push({ x: x + xOff, y: r + yOff, w: end - x, c: ch as PixelTone });
      x = end;
    }
  }
  return spans;
}

function sym(leftHalf: string, noseRow = -1): string {
  const halfW = 12;
  const rows = leftHalf.split('|');
  return rows
    .map((row, idx) => {
      const left = row.padEnd(halfW, '.');
      let right = '';
      for (let i = halfW - 1; i >= 0; i -= 1) {
        right += left[i];
      }
      if (idx === noseRow) {
        return `${left.slice(0, halfW - 1)}F${right}`;
      }
      return left + right;
    })
    .join('|');
}

// "arcade" preset — 18x18 classic retro critter sprites
const H = '..OHHBBBBBBBBBSO';
const F = '.AOHBBBBBBBBBBSOA';
const LF = '..OHBBBBBBBBBBSO|..OHBBBWWWWBBBSO|...OHBBBBBBBBSO';
const PW = '...OHBBBBBBBBSO|....OBBOOOOBBO|.....OO....OO';

const ARCADE_RAW: Record<PackPixelArchetype, readonly [string, string]> = {
  coordinator: [
    '.....G..GG..G|.....GWGGGGWG|......OGGGGO',
    `...OO........OO|..OHBO......OBSO|..OHSBOOOOOOBSSO|${H}|${H}|${F}|${F}|${LF}|...OOBBGGGGBBOO|...OHBBBGWGBBSO|${PW}`,
  ],
  alpha: [
    '.......C..C|......CW..WC|........CC',
    `..OO..........OO|.OHBO...OO...OBSO|..OHBOOHBBHOOBSO|${H}|..OOCWCCCCCCWCOO|${F}|${F}|${LF}|...OOBCCCCCCBOO|...OHBBBCWCBBSO|${PW}`,
  ],
  tracker: [
    '.......ACWA|.......WCAW|........AA',
    `...O..........O|..OHO........OSO|..OHBO......OBSO|..OHSBOOOOOOBSSO|${H}|.COHBBBBBBBBBBSOC|${F}|${LF}|...OOWWCCCCWWOO|...OHBBBAWABBSO|${PW}`,
  ],
  hunter: [
    '........GG|.......GWWG|........WG',
    `..OO..........OO|.OHBO........OBSO|..OHBOOOOOOOOBSO|..OOGGGOOOOGGGOO|..OOGWCOOOOCWGOO|.GOHBBBBBBBBBBSOG|.GOHBBBBBBBBBBSOG|${LF}|...OOOOOGGOOOOO|...OHBBBGWGBBSO|${PW}`,
  ],
  sentinel: [
    '......OGGGGO|......OGWWGO|.......OGGO',
    `..OOO........OOO|.OHHBO......OBSSO|.OHSBOOOOOOOOBSSO|${H}|..OHHBBGWWGBBBSO|.GOHBBBBBBBBBBSOG|${F}|${LF}|..OOSOOOOOOOOSOO|..OOSBBGWWGBBSOO|${PW}`,
  ],
  arctic: [
    '........CC|.......CWWC|........CC',
    `...OO........OO|..OWWO......OWWO|..OHCBOOOOOOBCSO|${H}|${H}|.COHBBBBBBBBBBSOC|.COHBBBBBBBBBBSOC|${LF}|..OOCWCCCCCCWCOO|...OHBBCCWWBBSO|...OHBBBCWBBBSO|....OBBOOOOBBO|.....OO....OO`,
  ],
  watcher: [
    '.......GWW|......GW...R|.......GWW',
    `..OO..........OO|..OHBO......OBSO|..OHRBOOOOOOBRSO|${H}|${H}|.ROHBBBBBBBBBBSOR|.COHBBBBBBBBBBSOC|${LF}|...OOBBRRRRBBOO|...OHBBBRWRBBSO|${PW}`,
  ],
};

const ARCADE_STATES: Record<
  PackPixelState,
  readonly [string, number, number, string, number, number]
> = {
  working: ['WO....WO|OO....OO', 5, 9, '', 0, 0],
  waiting: ['OO....OO', 5, 10, 'CCC|.W|CCC', 14, 1],
  needs_you: ['WO....WO|OW....OW', 5, 9, 'GO|WO|GO||GO', 15, 0],
  done: ['.O......O|O.O....O.O', 4, 9, '.V|VWV|.V', 14, 0],
  issue: ['O.O....O.O|.O......O|O.O....O.O', 4, 9, '.R|RWR|.R', 14, 0],
  retired: ['SS....SS', 5, 10, '', 0, 0],
};

// "pack" preset — 24x24 symmetrical front-facing Pack Wolves & Hounds
// [acc, accY, body, bodyY, leftEyeX, rightEyeX, eyeY, badgeX, badgeY]
type SymSpriteRow = readonly [
  string,
  number,
  string,
  number,
  number,
  number,
  number,
  number,
  number,
];

const PACK_RAW: Record<PackPixelArchetype, SymSpriteRow> = {
  coordinator: [
    sym('........G..G|........GFGG|.........OGG'),
    0,
    sym(
      '....OO|...OKKO|...OKPKO|...ODKPKO.OO|...ODKPPKOKK|....ODKKDDDK|...OKDDDDDDK|...OKDDMMMKK|..OKDDMLLLKK|.OKDDMLLLLLK|.OODDMLLLLLM|..OKDMLLLLFF|...OOMLLFFFF|....OOMLLLOO|.....OLLLLLO|.....OKLLOOO|....OKKDOOLL|...OKKDDDMLL|...OKKDDMMLL|....OKKDDMLL|.....OOOOOOO',
      13,
    ),
    2,
    7,
    14,
    10,
    21,
    0,
  ],
  alpha: [
    '',
    0,
    sym(
      '....OO|...OKKO....O|...OKPKO..OK|..ODKPKO.OKD|..ODKPPKODDK|...OKKDDCKDK|..OKKDDDCFKD|..OKDDDDDCCF|.OKDDMMLLLDK|.OKDMFFLLLDK|.OODMMFLLLLM|.OKDDMFFLLFF|..OOKMLLFFFF|...OOMMLLLOO|....OOMLLLLO|....OKMLLOOO|...OKKDDDOLL|..OKKKDDMLLF|..OKKKDDMLLF|...OKKDDMLLF|....OOOOOOOO',
      13,
    ),
    2,
    7,
    14,
    10,
    21,
    0,
  ],
  tracker: [
    '',
    0,
    sym(
      '.......OOOOO|...OOOODMMMM|..ODDMOMMMFF|.ODKPOODMMMM|.OKPO.OMMDDD|..OO..OMMMMD|......OMLLMD|.....OMMLLLD|.....ODMLLLL|......OMLLFF|......OOMLFF|.......OMLOO|.......OLLLO|........OLOO|........OMLL|.......ODMLF|......ODDMLL|.....ODDDMLL|......OOOOOO',
      11,
    ),
    4,
    7,
    14,
    10,
    21,
    0,
  ],
  hunter: [
    '',
    0,
    sym(
      '.....O|.....OO|....OKO|....OKPO|....OKPO|....OKPKO|....OKKKOOOO|.....OKKKKKK|....OKKDDKKK|....OKKTTKKK|....OKKKKKKK|....OKKKKKKK|....OKTTKKKK|.....OKKTTTT|.....OKTTTTT|......OKTTOO|......OKTTTO|.......OTOOO|.......OKKTT|......OKKKKT|.....OKKKTTK|.....OKKKKTT|......OOOOOO',
      15,
    ),
    0,
    7,
    14,
    10,
    21,
    0,
  ],
  sentinel: [
    '',
    0,
    sym(
      '....OO|...OKKO|...OKPKO|...OKPPKO|..OKKPPKOOOO|..ODKKKDDDDK|...OKKKDDDDK|..OKKKDTTDDK|..OKKKDKKKKK|.OKKDDKKKKKK|.OKKDDKTTTKK|..OOKDDTTTTK|.OKKDDTTTTDD|..OOKKDTDDDD|...OOKDTTTOO|....OKDTTTTO|....OKKDTOOO|..OOKKKKDDTT|.OKKKKDDDTTT|.OOKKKDDDTTT|..OKKKDDDDTT|....OOOOOOOO',
      14,
    ),
    1,
    7,
    14,
    10,
    21,
    0,
  ],
  arctic: [
    sym('...........C|..........CF|...........C'),
    0,
    sym(
      '....OO|...OFFO|...OFFIO|...OFIIFO.OO|...OFIFFOFFF|...OIIFFFFFF|..OIIFFFFFII|..OIFIIIIFFI|.OIFFFFFFFFI|.OIIFFFFFFFF|.OIMFFFFFFFF|.OOIIFFFFFFF|..OOIIFFFFFF|...OIIFFFFOO|....OIMFFFFO|....OIIFFOOO|...OMIIFFFFF|..OMMIIFFFFF|..OOMIIFFFFF|...OMIIFFFFF|.....OOOOOOO',
      13,
    ),
    2,
    7,
    14,
    10,
    21,
    0,
  ],
  watcher: [
    sym('.........G..|.........GF.|..........GG'),
    0,
    sym(
      '.OO|.OKOO|..OKPKO.OOOO|..ODKPPKDDKK|...OKKKDDDDK|...OKKDDDDKK|..OKKDDMMKKK|.OKKDMLLMMKK|.OOKDMLLLLMM|..OKDMLLLLFF|...OOMLLFFFF|....OOLLLLOO|....OKLLLLLO|....OKLLLOFO|....OKKKDOOO|...OKKDDDMML|...OKKDDDMML|....OKKDDMML|.....OOOOOOO',
      11,
    ),
    4,
    7,
    14,
    10,
    18,
    0,
  ],
};

// [leftEyes, rightEyes, dx, dy, badge, bdx, bdy]
type SymStateRow = readonly [string, string, number, number, string, number, number];

const PACK_STATES: Record<PackPixelState, SymStateRow> = {
  working: ['OFE|.EE', 'EFO|EE.', 0, 0, '', 0, 0],
  waiting: ['OOO', 'OOO', 0, 1, 'CCC|.F|CCC', 0, 0],
  needs_you: ['OFF|OEE', 'FFO|EEO', 0, 0, 'GO|FO|GO||GO', 1, 0],
  done: ['.O|O.O', '.O|O.O', 0, 0, '.V|VFV|.V', 0, 0],
  issue: ['O.O|.O|O.O', 'O.O|.O|O.O', 0, -1, '.R|RFR|.R', 0, 0],
  retired: ['DSD|.D', 'DSD|.D', 0, 0, '', 0, 0],
};

const SPRITE_CACHE = new Map<string, PackPixelSprite>();
const STATE_CACHE = new Map<string, PackPixelStateLayer>();
const DATA_URI_CACHE = new Map<string, string>();

export function getPackPixelSprite(
  archetype: PackPixelArchetype,
  preset: PackPixelPreset = DEFAULT_PACK_PIXEL_PRESET,
): PackPixelSprite {
  const key = `${preset}:${archetype}`;
  const cached = SPRITE_CACHE.get(key);
  if (cached) return cached;

  let parsed: PackPixelSprite;
  if (preset === 'arcade') {
    const [acc, body] = ARCADE_RAW[archetype];
    parsed = {
      width: ARCADE_PIXEL_GRID_SIZE,
      height: ARCADE_PIXEL_GRID_SIZE,
      accessory: parseSpans(acc, 0),
      body: parseSpans(body, 3),
    };
  } else {
    const [acc, accY, body, bodyY] = PACK_RAW[archetype];
    parsed = {
      width: PACK_PIXEL_GRID_SIZE,
      height: PACK_PIXEL_GRID_SIZE,
      accessory: parseSpans(acc, accY),
      body: parseSpans(body, bodyY),
    };
  }

  SPRITE_CACHE.set(key, parsed);
  return parsed;
}

export function getPackPixelStateLayer(
  state: PackPixelState,
  preset: PackPixelPreset = DEFAULT_PACK_PIXEL_PRESET,
  archetype: PackPixelArchetype = 'coordinator',
): PackPixelStateLayer {
  const key = preset === 'arcade' ? `arcade:${state}` : `pack:${archetype}:${state}`;
  const cached = STATE_CACHE.get(key);
  if (cached) return cached;

  let built: PackPixelStateLayer;
  if (preset === 'arcade') {
    const [eyes, ex, ey, badge, bx, by] = ARCADE_STATES[state];
    built = { eyes: parseSpans(eyes, ey, ex), badge: parseSpans(badge, by, bx) };
  } else {
    const [, , , , lx, rx, ey, bx, by] = PACK_RAW[archetype];
    const [leftEyes, rightEyes, dx, dy, badge, bdx, bdy] = PACK_STATES[state];
    built = {
      eyes: [
        ...parseSpans(leftEyes, ey + dy, lx + dx),
        ...parseSpans(rightEyes, ey + dy, rx + dx),
      ],
      badge: parseSpans(badge, by + bdy, bx + bdx),
    };
  }

  STATE_CACHE.set(key, built);
  return built;
}

function spansToSvgRects(spans: readonly PixelSpan[], archetype: PackPixelArchetype): string {
  let out = '';
  for (let i = 0; i < spans.length; i += 1) {
    const s = spans[i];
    const fill = resolvePixelToneFill(s.c, archetype);
    out += `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h ?? 1}" fill="${fill}"/>`;
  }
  return out;
}

/**
 * Builds a self-contained crisp-edge SVG string for a single (archetype, state, preset) tuple.
 */
export function buildPackPixelSpriteSvg(
  archetype: PackPixelArchetype,
  state: PackPixelState = 'waiting',
  preset: PackPixelPreset = DEFAULT_PACK_PIXEL_PRESET,
): string {
  const sprite = getPackPixelSprite(archetype, preset);
  const layer = getPackPixelStateLayer(state, preset, archetype);
  const accRects = spansToSvgRects(sprite.accessory, archetype);
  const bodyRects = spansToSvgRects(sprite.body, archetype);
  const eyeRects = spansToSvgRects(layer.eyes, archetype);
  const badgeRects = spansToSvgRects(layer.badge, archetype);
  const pad = 1;
  const vb = `${-pad} ${-pad} ${sprite.width + pad * 2} ${sprite.height + pad * 2}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" shape-rendering="crispEdges">${accRects}${bodyRects}${eyeRects}${badgeRects}</svg>`;
}

/**
 * Lazily caches self-contained `data:image/svg+xml` sprite URIs so long feeds
 * and SVG constellation graphs render crisp pixel wolves in O(1) DOM nodes with zero PNG fetches.
 */
export function getPackPixelSpriteDataUri(
  archetype: PackPixelArchetype,
  state: PackPixelState = 'waiting',
  preset: PackPixelPreset = DEFAULT_PACK_PIXEL_PRESET,
): string {
  const key = `${preset}:${archetype}:${state}`;
  const cached = DATA_URI_CACHE.get(key);
  if (cached) return cached;

  const svg = buildPackPixelSpriteSvg(archetype, state, preset);
  const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  DATA_URI_CACHE.set(key, uri);
  return uri;
}
