import { describe, expect, it } from 'vitest';
import {
  ARCADE_PIXEL_GRID_SIZE,
  PACK_PIXEL_GRID_SIZE,
  buildPackPixelSpriteSvg,
  getPackPedestalPalette,
  getPackPixelSprite,
  getPackPixelSpriteDataUri,
  getPackPixelStateLayer,
  mapKiteArchetypeToPixel,
  resolvePixelToneFill,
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

const PRESETS: readonly PackPixelPreset[] = ['pack', 'arcade'];

describe('packPixelPack', () => {
  it('maps every Kite archetype and coordinator role to its pixel archetype', () => {
    expect(mapKiteArchetypeToPixel('alpha', true)).toBe('coordinator');
    expect(mapKiteArchetypeToPixel('alpha', false)).toBe('alpha');
    expect(mapKiteArchetypeToPixel('tracker')).toBe('tracker');
    expect(mapKiteArchetypeToPixel('hunter')).toBe('hunter');
    expect(mapKiteArchetypeToPixel('sentinel')).toBe('sentinel');
    expect(mapKiteArchetypeToPixel('scout')).toBe('arctic');
    expect(mapKiteArchetypeToPixel('watcher')).toBe('watcher');
  });

  it('builds valid bounded pixel sprites and state layers for all 7 archetypes x 6 states x 2 presets', () => {
    for (const preset of PRESETS) {
      const expectedGrid = preset === 'pack' ? PACK_PIXEL_GRID_SIZE : ARCADE_PIXEL_GRID_SIZE;
      for (const archetype of ARCHETYPES) {
        const sprite = getPackPixelSprite(archetype, preset);
        expect(sprite.width).toBe(expectedGrid);
        expect(sprite.height).toBe(expectedGrid);
        expect(sprite.body.length).toBeGreaterThan(8);

        for (const span of [...sprite.body, ...sprite.accessory]) {
          expect(span.x).toBeGreaterThanOrEqual(0);
          expect(span.y).toBeGreaterThanOrEqual(0);
          expect(span.x + span.w).toBeLessThanOrEqual(expectedGrid);
          expect(span.y + (span.h ?? 1)).toBeLessThanOrEqual(expectedGrid);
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

  it('produces self-contained cached data:image/svg+xml URIs with zero external asset links', () => {
    const uriA = getPackPixelSpriteDataUri('coordinator', 'working', 'pack');
    const uriB = getPackPixelSpriteDataUri('coordinator', 'working', 'pack');
    const uriDone = getPackPixelSpriteDataUri('coordinator', 'done', 'pack');

    expect(uriA).toBe(uriB);
    expect(uriA).not.toBe(uriDone);
    expect(uriA.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);

    const decoded = decodeURIComponent(uriA.slice('data:image/svg+xml;charset=utf-8,'.length));
    expect(decoded).toContain('shape-rendering="crispEdges"');
    expect(decoded).toContain('<rect ');
    expect(decoded).not.toContain('/assets/pack/');
    expect(decoded).not.toContain('var(--');

    const rawSvg = buildPackPixelSpriteSvg('tracker', 'needs_you', 'pack');
    expect(rawSvg).toContain('fill="#fbbf24"');
  });
});
