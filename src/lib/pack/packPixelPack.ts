import {
  ARCADE_PIXEL_GRID_SIZE,
  KITTENS_PIXEL_GRID_SIZE,
  PACK_PIXEL_GRID_SIZE,
  PROWL_PIXEL_GRID_HEIGHT,
  PROWL_PIXEL_GRID_WIDTH,
  clearPixelPackCaches,
  compileSpansToPathGroups,
  ensureAllPixelPacksLoaded,
  getPackPixelSprite as getCantoPackPixelSprite,
  getPackPixelStateLayer as getCantoPackPixelStateLayer,
  getPixelPackVersion,
  getPixelSpriteCacheSize,
  getPixelStateCacheSize,
  isPixelPackLoaded as isCantoPixelPackLoaded,
  loadPixelPack as loadCantoPixelPack,
  normalizePackPixelPreset as normalizeCantoPackPixelPreset,
  registerPixelPack,
  subscribePixelPackLoad,
  type PackArchetypeId,
  type PackMemberState,
  type PackPixelPreset as CantoPackPixelPreset,
  type PackPixelSprite,
  type PackPixelStateLayer,
  type PackPixelTone,
  type PixelPathGroup,
  type PixelSpan,
} from '@canto-ui/ui/pixel-packs/core';
import type {
  PackArchetypeId as KitePackArchetypeId,
  PackPixelState,
} from '../packCharacters';

export const BUILT_IN_PACK_PIXEL_PRESETS = ['studio3d', 'pack', 'prowl'] as const;
export type BuiltinPackPixelPreset = (typeof BUILT_IN_PACK_PIXEL_PRESETS)[number];

/**
 * Built-in character presets bundled with the Kite core binary.
 * Studio 3D CLOVER-POD is the global default standard; Pixel packs (The Pack, Side Prowl)
 * remain available alongside curated Studio 3D collections and Marketplace pixel packs.
 */
export const PACK_PIXEL_PRESETS = BUILT_IN_PACK_PIXEL_PRESETS;

export type PackPixelPreset = BuiltinPackPixelPreset | (string & {});
export type PackPixelPresetInput = PackPixelPreset | 'arcade';

const BUILT_IN_PRESET_SET = new Set<string>(BUILT_IN_PACK_PIXEL_PRESETS);
const CANTO_SVG_PRESET_SET = new Set<string>(['pack', 'prowl', 'kittens', 'owls', 'bots']);
const KNOWN_MARKETPLACE_PRESET_SET = new Set<string>([
  'studio3d-plush',
  'studio3d-crystal',
  'studio3d-chrome',
  'studio3d-jelly',
  'kittens',
  'owls',
  'bots',
  'spirits',
  'anime-legends',
  'pocket-monsters',
]);
const REGISTERED_DYNAMIC_PRESETS = new Set<string>();
const STRICT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isBuiltInPackPixelPreset(preset: string): preset is BuiltinPackPixelPreset {
  return BUILT_IN_PRESET_SET.has(preset);
}

export function registerDynamicPackPresetId(id: string): void {
  if (STRICT_SLUG_RE.test(id) && id !== 'default' && !BUILT_IN_PRESET_SET.has(id)) {
    REGISTERED_DYNAMIC_PRESETS.add(id);
  }
}

export function unregisterDynamicPackPresetId(id: string): void {
  REGISTERED_DYNAMIC_PRESETS.delete(id);
}

export function isDynamicPackPixelPreset(preset: string): boolean {
  return !BUILT_IN_PRESET_SET.has(preset);
}

export function normalizePackPixelPreset(raw?: string): PackPixelPreset {
  if (!raw) return DEFAULT_PACK_PIXEL_PRESET;
  if (raw === 'arcade') return 'kittens';
  if (BUILT_IN_PRESET_SET.has(raw)) return raw as BuiltinPackPixelPreset;
  if (REGISTERED_DYNAMIC_PRESETS.has(raw) || KNOWN_MARKETPLACE_PRESET_SET.has(raw)) {
    return raw;
  }
  const cantoNormalized = normalizeCantoPackPixelPreset(raw);
  if (raw === 'pack' || (cantoNormalized !== 'pack' && CANTO_SVG_PRESET_SET.has(cantoNormalized))) {
    return cantoNormalized;
  }
  return DEFAULT_PACK_PIXEL_PRESET;
}

function toCantoPresetFallback(preset: PackPixelPreset): CantoPackPixelPreset {
  return CANTO_SVG_PRESET_SET.has(preset) ? (preset as CantoPackPixelPreset) : 'pack';
}

export function isPixelPackLoaded(preset: PackPixelPreset): boolean {
  if (!CANTO_SVG_PRESET_SET.has(preset)) return true;
  return isCantoPixelPackLoaded(preset as CantoPackPixelPreset);
}

export async function loadPixelPack(preset: PackPixelPreset): Promise<void> {
  if (!CANTO_SVG_PRESET_SET.has(preset)) return;
  await loadCantoPixelPack(preset as CantoPackPixelPreset);
}

export function getPackPixelSprite(
  archetype: PackArchetypeId,
  preset: PackPixelPreset = 'pack',
): PackPixelSprite {
  return getCantoPackPixelSprite(archetype, toCantoPresetFallback(preset));
}

export function getPackPixelStateLayer(
  state: PackMemberState,
  preset: PackPixelPreset = 'pack',
  archetype: PackArchetypeId = 'coordinator',
): PackPixelStateLayer {
  return getCantoPackPixelStateLayer(state, toCantoPresetFallback(preset), archetype);
}

export {
  ARCADE_PIXEL_GRID_SIZE,
  KITTENS_PIXEL_GRID_SIZE,
  PACK_PIXEL_GRID_SIZE,
  PROWL_PIXEL_GRID_HEIGHT,
  PROWL_PIXEL_GRID_WIDTH,
  clearPixelPackCaches,
  compileSpansToPathGroups,
  ensureAllPixelPacksLoaded,
  getPixelPackVersion,
  getPixelSpriteCacheSize,
  getPixelStateCacheSize,
  registerPixelPack,
  subscribePixelPackLoad,
  type PackArchetypeId,
  type PackMemberState,
  type PackPixelSprite,
  type PackPixelStateLayer,
  type PackPixelTone,
  type PixelPathGroup,
  type PixelSpan,
};

export type PackPixelArchetype = PackArchetypeId;
export type PixelTone = PackPixelTone;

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

export const DEFAULT_PACK_PIXEL_PRESET: PackPixelPreset = 'studio3d';
export const PACK_PIXEL_PRESET_STORAGE_KEY = 'kite:pack-pixel-preset';
export const PACK_PIXEL_PRESET_CHANGE_EVENT = 'kite:pack-pixel-preset-changed';

export function readStoredPackPixelPreset(): PackPixelPreset {
  if (typeof window === 'undefined') return DEFAULT_PACK_PIXEL_PRESET;
  try {
    const normalized = normalizePackPixelPreset(
      window.localStorage.getItem(PACK_PIXEL_PRESET_STORAGE_KEY) ?? undefined,
    );
    if (normalized !== 'pack' && !isPixelPackLoaded(normalized)) {
      void loadPixelPack(normalized);
    }
    return normalized;
  } catch {
    return DEFAULT_PACK_PIXEL_PRESET;
  }
}

export function writeStoredPackPixelPreset(preset: PackPixelPresetInput): void {
  if (typeof window === 'undefined') return;
  const normalized = normalizePackPixelPreset(preset);
  if (normalized !== 'pack' && !isPixelPackLoaded(normalized)) {
    void loadPixelPack(normalized);
  }
  try {
    window.localStorage.setItem(PACK_PIXEL_PRESET_STORAGE_KEY, normalized);
    window.dispatchEvent(
      new CustomEvent<PackPixelPreset>(PACK_PIXEL_PRESET_CHANGE_EVENT, { detail: normalized }),
    );
  } catch {
    // Ignore storage quota or sandbox errors in restricted runtimes.
  }
}

const PIXEL_TONE_CLASSES: Record<PixelTone, string> = {
  O: 'pack-px--o',
  B: 'pack-px--b',
  H: 'pack-px--h',
  S: 'pack-px--s',
  W: 'pack-px--w',
  A: 'pack-px--a',
  G: 'pack-px--g',
  C: 'pack-px--c',
  R: 'pack-px--r',
  K: 'pack-px--k',
  D: 'pack-px--d',
  M: 'pack-px--m',
  L: 'pack-px--l',
  T: 'pack-px--t',
  F: 'pack-px--f',
  I: 'pack-px--i',
  P: 'pack-px--p',
  E: 'pack-px--e',
  N: 'pack-px--n',
  U: 'pack-px--u',
  V: 'pack-px--v',
  Y: 'pack-px--y',
};

export function getPixelToneClass(tone: PixelTone): string {
  return PIXEL_TONE_CLASSES[tone];
}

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
  N: '#e07b39',
  U: '#6366f1',
  V: '#0c1424',
  Y: '#f59e0b',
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
  archetype: KitePackArchetypeId,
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
    rimStart: 'var(--pack-ped-rim-0, #1e2438)',
    rimMid: stateAccent,
    rimHighlight:
      state === 'issue'
        ? '#fda4af'
        : state === 'needs_you'
          ? '#fde68a'
          : 'var(--pack-ped-rim-hi, #67e8f9)',
    topCenter: 'var(--pack-ped-top-0, #1b2136)',
    topMid: 'var(--pack-ped-top-1, #0d101c)',
    topOuter: 'var(--pack-ped-top-2, #06080f)',
    rimBase: 'var(--pack-ped-rim-base, #070910)',
    shadow: 'var(--pack-ped-shadow, #03040a)',
  };
}

const MAX_DATA_URI_CACHE = 96;
const DATA_URI_CACHE = new Map<string, string>();

export function getPackPixelDataUriCacheSize(): number {
  return DATA_URI_CACHE.size;
}

export function clearPackPixelDataUriCache(): void {
  DATA_URI_CACHE.clear();
}

function spansToSvgPaths(spans: readonly PixelSpan[], archetype: PackPixelArchetype): string {
  const groups = compileSpansToPathGroups(spans);
  let out = '';
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    const fill = resolvePixelToneFill(group.tone, archetype);
    out += `<path d="${group.d}" fill="${fill}"/>`;
  }
  return out;
}

/**
 * Builds a self-contained crisp-edge SVG string for a single (archetype, state, preset) tuple.
 */
export function buildPackPixelSpriteSvg(
  archetype: PackPixelArchetype,
  state: PackPixelState = 'waiting',
  preset: PackPixelPresetInput = DEFAULT_PACK_PIXEL_PRESET,
): string {
  const normalized = normalizePackPixelPreset(preset);
  const sprite = getPackPixelSprite(archetype, normalized);
  const layer = getPackPixelStateLayer(state, normalized, archetype);
  const bodySpans =
    state === 'working'
      ? sprite.body
      : (sprite.stateFrames?.[state]?.[0] ?? sprite.body);
  const accPaths = spansToSvgPaths(sprite.accessory, archetype);
  const bodyPaths = spansToSvgPaths(bodySpans, archetype);
  const eyePaths = spansToSvgPaths(layer.eyes, archetype);
  const badgePaths = spansToSvgPaths(layer.badge, archetype);
  const pad = 1;
  const vb = `${-pad} ${-pad} ${sprite.width + pad * 2} ${sprite.height + pad * 2}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" preserveAspectRatio="xMidYMid meet" shape-rendering="crispEdges">${accPaths}${bodyPaths}${eyePaths}${badgePaths}</svg>`;
}

/**
 * Lazily caches self-contained `data:image/svg+xml` sprite URIs in a bounded LRU
 * so long feeds and SVG constellation graphs render crisp pixel characters in O(1) DOM nodes.
 */
export function getPackPixelSpriteDataUri(
  archetype: PackPixelArchetype,
  state: PackPixelState = 'waiting',
  preset: PackPixelPresetInput = DEFAULT_PACK_PIXEL_PRESET,
): string {
  const normalized = normalizePackPixelPreset(preset);
  if (!isPixelPackLoaded(normalized)) {
    void loadPixelPack(normalized);
    return getPackPixelSpriteDataUri(archetype, state, 'pack');
  }
  const key = `${normalized}:${archetype}:${state}`;
  const cached = DATA_URI_CACHE.get(key);
  if (cached) {
    DATA_URI_CACHE.delete(key);
    DATA_URI_CACHE.set(key, cached);
    return cached;
  }

  const svg = buildPackPixelSpriteSvg(archetype, state, normalized);
  const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  if (DATA_URI_CACHE.size >= MAX_DATA_URI_CACHE) {
    const oldestKey = DATA_URI_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      DATA_URI_CACHE.delete(oldestKey);
    }
  }
  DATA_URI_CACHE.set(key, uri);
  return uri;
}
