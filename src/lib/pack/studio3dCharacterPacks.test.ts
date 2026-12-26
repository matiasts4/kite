import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BUILTIN_STUDIO3D_PACK_ID,
  CURATED_STUDIO3D_MARKETPLACE_PACKS,
  STUDIO3D_BUILT_IN_PACK,
  STUDIO3D_PACK_ARCHETYPES,
  clearInstalledStudio3DPacksForTests,
  clearStudio3DPackOverridesForTests,
  getAllStudio3DCharacterPacks,
  getInstalledStudio3DPackIds,
  getStudio3DCharacterPackById,
  getStudio3DPackBaseBot,
  getStudio3DPackCustomizedCount,
  installStudio3DPack,
  isStudio3DCharacterPack,
  isStudio3DPackArchetypeCustomized,
  isStudio3DPackInstalled,
  mapPackPixelStateToStudioEmotion,
  resetStudio3DPackArchetypeOverride,
  resetStudio3DPackOverrides,
  resolveStudio3DPackBot,
  saveStudio3DPackArchetypeOverride,
  uninstallStudio3DPack,
} from './studio3dCharacterPacks';
import {
  DEFAULT_PACK_PIXEL_PRESET,
  PACK_PIXEL_PRESET_STORAGE_KEY,
  normalizePackPixelPreset,
  readStoredPackPixelPreset,
  writeStoredPackPixelPreset,
} from './packPixelPack';
import { getCharacterPackArchetypeMeta } from './characterPackRegistry';
import {
  STUDIO3D_MATERIALS,
  serializeStudioBot3DConfig,
} from '../../components/agent-presence/studio3d/types';

describe('studio3dCharacterPacks & global default cutover', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearInstalledStudio3DPacksForTests();
    clearStudio3DPackOverridesForTests();
  });

  afterEach(() => {
    window.localStorage.clear();
    clearInstalledStudio3DPacksForTests();
    clearStudio3DPackOverridesForTests();
  });

  it('sets Studio 3D CLOVER-POD as the global default preset while preserving Pixel packs', () => {
    expect(BUILTIN_STUDIO3D_PACK_ID).toBe('studio3d');
    expect(DEFAULT_PACK_PIXEL_PRESET).toBe('studio3d');
    expect(normalizePackPixelPreset()).toBe('studio3d');
    expect(normalizePackPixelPreset('unknown-slug')).toBe('studio3d');
    expect(readStoredPackPixelPreset()).toBe('studio3d');

    // Explicit user pixel pack choice remains honored
    writeStoredPackPixelPreset('pack');
    expect(readStoredPackPixelPreset()).toBe('pack');
    writeStoredPackPixelPreset('prowl');
    expect(readStoredPackPixelPreset()).toBe('prowl');
  });

  it('ships 1 built-in Studio 3D pack and 4 distinct curated Marketplace collections with all 7 archetypes', () => {
    expect(STUDIO3D_BUILT_IN_PACK.builtIn).toBe(true);
    expect(STUDIO3D_BUILT_IN_PACK.id).toBe('studio3d');
    expect(CURATED_STUDIO3D_MARKETPLACE_PACKS.length).toBe(4);
    expect(getAllStudio3DCharacterPacks().length).toBe(5);

    for (const pack of getAllStudio3DCharacterPacks()) {
      expect(isStudio3DCharacterPack(pack.id)).toBe(true);
      expect(getStudio3DCharacterPackById(pack.id)?.id).toBe(pack.id);
      const serialized = new Set<string>();
      for (const arch of STUDIO3D_PACK_ARCHETYPES) {
        const bot = pack.bots[arch];
        expect(bot).toBeDefined();
        expect(bot.version).toBe(1);
        expect(STUDIO3D_MATERIALS).toContain(bot.material);
        expect(bot.color).toMatch(/^#[0-9a-f]{6}$/);
        serialized.add(serializeStudioBot3DConfig(bot));

        const meta = pack.archetypes[arch];
        expect(meta.label.length).toBeGreaterThan(2);
        expect(meta.subtitle.length).toBeGreaterThan(2);
        expect(meta.power?.name.length).toBeGreaterThan(2);
      }
      // Every archetype inside a pack must look visually distinct
      expect(serialized.size).toBe(STUDIO3D_PACK_ARCHETYPES.length);
    }

    expect(isStudio3DCharacterPack('pack')).toBe(false);
    expect(isStudio3DCharacterPack('prowl')).toBe(false);
  });

  it('supports offline install / apply / uninstall lifecycle and falls back cleanly to studio3d', () => {
    expect(getInstalledStudio3DPackIds()).toEqual([]);
    expect(isStudio3DPackInstalled('studio3d')).toBe(true);
    expect(isStudio3DPackInstalled('studio3d-plush')).toBe(false);

    installStudio3DPack('studio3d-plush');
    expect(isStudio3DPackInstalled('studio3d-plush')).toBe(true);
    expect(getInstalledStudio3DPackIds()).toEqual(['studio3d-plush']);

    writeStoredPackPixelPreset('studio3d-plush');
    expect(readStoredPackPixelPreset()).toBe('studio3d-plush');
    expect(resolveStudio3DPackBot('studio3d-plush', 'coordinator')?.material).toBe('plush');
    expect(getCharacterPackArchetypeMeta('studio3d-plush', 'coordinator').label).toBeTruthy();

    // Uninstalling the active pack reverts global active preset cleanly to studio3d
    uninstallStudio3DPack('studio3d-plush');
    expect(isStudio3DPackInstalled('studio3d-plush')).toBe(false);
    expect(window.localStorage.getItem(PACK_PIXEL_PRESET_STORAGE_KEY)).toBe('studio3d');
    expect(readStoredPackPixelPreset()).toBe('studio3d');
  });

  it('maps PackPixelState cleanly to StudioBotEmotion', () => {
    expect(mapPackPixelStateToStudioEmotion('working')).toBe('working');
    expect(mapPackPixelStateToStudioEmotion('needs_you')).toBe('alert');
    expect(mapPackPixelStateToStudioEmotion('issue')).toBe('error');
    expect(mapPackPixelStateToStudioEmotion('done')).toBe('happy');
    expect(mapPackPixelStateToStudioEmotion('waiting')).toBe('neutral');
    expect(mapPackPixelStateToStudioEmotion('retired')).toBe('neutral');
  });

  it('persists per-archetype Swarm 3D pack overrides and supports single-character and full-pack reset', () => {
    const baseTracker = getStudio3DPackBaseBot('studio3d', 'tracker')!;
    expect(isStudio3DPackArchetypeCustomized('studio3d', 'tracker')).toBe(false);
    expect(getStudio3DPackCustomizedCount('studio3d')).toBe(0);

    saveStudio3DPackArchetypeOverride('studio3d', 'tracker', {
      ...baseTracker,
      material: 'crystal',
      color: '#ff6b5c',
      accessories: { ...baseTracker.accessories, hat: 'crown' },
    });

    expect(isStudio3DPackArchetypeCustomized('studio3d', 'tracker')).toBe(true);
    expect(getStudio3DPackCustomizedCount('studio3d')).toBe(1);
    const resolved = resolveStudio3DPackBot('studio3d', 'tracker')!;
    expect(resolved.material).toBe('crystal');
    expect(resolved.color).toBe('#ff6b5c');
    expect(resolved.accessories.hat).toBe('crown');

    saveStudio3DPackArchetypeOverride('studio3d', 'hunter', {
      ...getStudio3DPackBaseBot('studio3d', 'hunter')!,
      material: 'jelly',
    });
    expect(getStudio3DPackCustomizedCount('studio3d')).toBe(2);

    resetStudio3DPackArchetypeOverride('studio3d', 'tracker');
    expect(isStudio3DPackArchetypeCustomized('studio3d', 'tracker')).toBe(false);
    expect(resolveStudio3DPackBot('studio3d', 'tracker')).toEqual(baseTracker);
    expect(getStudio3DPackCustomizedCount('studio3d')).toBe(1);

    resetStudio3DPackOverrides('studio3d');
    expect(getStudio3DPackCustomizedCount('studio3d')).toBe(0);
  });
});
