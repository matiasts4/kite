import { describe, expect, it } from 'vitest';
import {
  ARCADE_PIXEL_GRID_SIZE,
  KITTENS_PIXEL_GRID_SIZE,
  PACK_PIXEL_GRID_SIZE,
  PACK_PIXEL_PRESETS,
  PROWL_PIXEL_GRID_HEIGHT,
  PROWL_PIXEL_GRID_WIDTH,
  buildPackPixelSpriteSvg,
  clearPackPixelDataUriCache,
  ensureAllPixelPacksLoaded,
  getPackPedestalPalette,
  getPackPixelDataUriCacheSize,
  getPackPixelSprite,
  getPackPixelSpriteDataUri,
  getPackPixelStateLayer,
  isPixelPackLoaded,
  loadPixelPack,
  mapKiteArchetypeToPixel,
  normalizePackPixelPreset,
  registerDynamicPackPresetId,
  resolvePixelToneFill,
  unregisterDynamicPackPresetId,
  type PackPixelArchetype,
  type PackPixelPreset,
} from './packPixelPack';
import type { PackPixelState } from '../packCharacters';

const ARCHETYPES: readonly PackPixelArchetype[] = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
];

const STATES: readonly PackPixelState[] = [
  'working',
  'waiting',
  'needs_you',
  'done',
  'issue',
  'retired',
];

const PRESETS: readonly PackPixelPreset[] = [
  'pack',
  'prowl',
  'kittens',
  'owls',
  'bots',
  'spirits',
  'anime-legends',
  'pocket-monsters',
];

describe('packPixelPack', () => {
  it('keeps core built-in presets lean with studio3d default, accepts Marketplace and registered sideload slugs, and defaults unknown values to studio3d', () => {
    expect(PACK_PIXEL_PRESETS).toEqual(['studio3d', 'pack', 'prowl']);
    expect(normalizePackPixelPreset()).toBe('studio3d');
    expect(normalizePackPixelPreset('studio3d')).toBe('studio3d');
    expect(normalizePackPixelPreset('studio3d-plush')).toBe('studio3d-plush');
    expect(normalizePackPixelPreset('pack')).toBe('pack');
    expect(normalizePackPixelPreset('arcade')).toBe('kittens');
    expect(normalizePackPixelPreset('prowl')).toBe('prowl');
    expect(normalizePackPixelPreset('kittens')).toBe('kittens');
    expect(normalizePackPixelPreset('owls')).toBe('owls');
    expect(normalizePackPixelPreset('bots')).toBe('bots');
    expect(normalizePackPixelPreset('spirits')).toBe('spirits');
    expect(normalizePackPixelPreset('anime-legends')).toBe('anime-legends');
    expect(normalizePackPixelPreset('pocket-monsters')).toBe('pocket-monsters');
    expect(normalizePackPixelPreset('unknown')).toBe('studio3d');
    registerDynamicPackPresetId('custom-community-pack');
    expect(normalizePackPixelPreset('custom-community-pack')).toBe('custom-community-pack');
    unregisterDynamicPackPresetId('custom-community-pack');
    expect(normalizePackPixelPreset('custom-community-pack')).toBe('studio3d');
    expect(ARCADE_PIXEL_GRID_SIZE).toBe(KITTENS_PIXEL_GRID_SIZE);
  });

  it('maps every Kite archetype and coordinator role to its pixel archetype', () => {
    expect(mapKiteArchetypeToPixel('alpha', true)).toBe('coordinator');
    expect(mapKiteArchetypeToPixel('alpha', false)).toBe('alpha');
    expect(mapKiteArchetypeToPixel('tracker')).toBe('tracker');
    expect(mapKiteArchetypeToPixel('hunter')).toBe('hunter');
    expect(mapKiteArchetypeToPixel('sentinel')).toBe('sentinel');
    expect(mapKiteArchetypeToPixel('scout')).toBe('arctic');
    expect(mapKiteArchetypeToPixel('watcher')).toBe('watcher');
  });

  it('supports lazy loading and builds valid bounded pixel sprites for all 7 archetypes x 6 states x 8 presets', async () => {
    expect(isPixelPackLoaded('pack')).toBe(true);
    await loadPixelPack('prowl');
    expect(isPixelPackLoaded('prowl')).toBe(true);
    await ensureAllPixelPacksLoaded();
    for (const preset of PRESETS) {
      expect(isPixelPackLoaded(preset)).toBe(true);
    }

    for (const preset of PRESETS) {
      const expectedW = preset === 'prowl' ? PROWL_PIXEL_GRID_WIDTH : PACK_PIXEL_GRID_SIZE;
      const expectedH = preset === 'prowl' ? PROWL_PIXEL_GRID_HEIGHT : PACK_PIXEL_GRID_SIZE;
      const expectedFrames = preset === 'prowl' ? 4 : 3;
      for (const archetype of ARCHETYPES) {
        const sprite = getPackPixelSprite(archetype, preset);
        expect(sprite.width).toBe(expectedW);
        expect(sprite.height).toBe(expectedH);
        expect(sprite.body.length).toBeGreaterThan(8);
        expect(sprite.body).toBe(sprite.bodyFrames[0]);
        expect(sprite.bodyFrames.length).toBe(expectedFrames);

        for (const span of [...sprite.body, ...sprite.accessory]) {
          expect(span.x).toBeGreaterThanOrEqual(0);
          expect(span.y).toBeGreaterThanOrEqual(0);
          expect(span.x + span.w).toBeLessThanOrEqual(expectedW);
          expect(span.y + (span.h ?? 1)).toBeLessThanOrEqual(expectedH);
          expect(resolvePixelToneFill(span.c, archetype)).toMatch(/^#[0-9a-f]{6}$/i);
        }

        for (const state of STATES) {
          const layer = getPackPixelStateLayer(state, preset, archetype);
          expect(layer.eyes.length).toBeGreaterThan(0);
          if (state === 'waiting' || state === 'needs_you' || state === 'done' || state === 'issue') {
            expect(layer.badge.length).toBeGreaterThan(0);
          }
          const pedestal = getPackPedestalPalette(archetype, state);
          expect(pedestal.accent).toMatch(/^#[0-9a-f]{6}$/i);
        }
      }
    }
  });

  it('produces compact color-merged <path> data:image/svg+xml URIs with zero <rect> or external links', () => {
    const uriA = getPackPixelSpriteDataUri('coordinator', 'working', 'pack');
    const uriB = getPackPixelSpriteDataUri('coordinator', 'working', 'pack');
    const uriDone = getPackPixelSpriteDataUri('coordinator', 'done', 'pack');

    expect(uriA).toBe(uriB);
    expect(uriA).not.toBe(uriDone);
    expect(uriA.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(uriA.length).toBeLessThan(4500);

    const decoded = decodeURIComponent(uriA.slice('data:image/svg+xml;charset=utf-8,'.length));
    expect(decoded.length).toBeLessThan(3500);
    expect(decoded).toContain('shape-rendering="crispEdges"');
    expect(decoded).toContain('<path ');
    expect(decoded).not.toContain('<rect ');
    expect(decoded).not.toContain('/assets/pack/');
    expect(decoded).not.toContain('var(--');

    const rawSvg = buildPackPixelSpriteSvg('tracker', 'needs_you', 'pack');
    expect(rawSvg).toContain('<path ');
    expect(rawSvg).not.toContain('<rect ');
    expect(rawSvg).toContain('fill="#fbbf24"');
  });

  it('bounds DATA_URI_CACHE as an LRU of at most 96 entries', async () => {
    await ensureAllPixelPacksLoaded();
    clearPackPixelDataUriCache();
    expect(getPackPixelDataUriCacheSize()).toBe(0);

    let generated = 0;
    for (const preset of PRESETS) {
      for (const archetype of ARCHETYPES) {
        for (const state of STATES) {
          getPackPixelSpriteDataUri(archetype, state, preset);
          generated += 1;
        }
      }
    }
    expect(generated).toBeGreaterThan(120);
    expect(getPackPixelDataUriCacheSize()).toBe(96);
  });
});
