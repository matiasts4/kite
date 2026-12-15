import { afterEach, describe, expect, it } from 'vitest';
import {
  BUILT_IN_CANINE_ARCHETYPE_META,
  clearInstalledCharacterPacksForTest,
  getInstalledCharacterPackAura,
  registerInstalledCharacterPackRuntime,
} from './characterPackRegistry';
import type {
  InstalledCharacterPackDto,
  KiteCharacterPackManifestDto,
} from '../ipc/characterPackCatalog';

function makeBasePack(
  id: string,
  overrides?: Partial<KiteCharacterPackManifestDto>,
): { dto: InstalledCharacterPackDto; manifest: KiteCharacterPackManifestDto } {
  const makeStates = (arch: string) => ({
    working: `sprites/${arch}-working.png`,
    waiting: `sprites/${arch}-waiting.png`,
    needs_you: `sprites/${arch}-needs_you.png`,
    done: `sprites/${arch}-done.png`,
    issue: `sprites/${arch}-issue.png`,
    retired: `sprites/${arch}-retired.png`,
  });
  const archetypes = { ...BUILT_IN_CANINE_ARCHETYPE_META };
  const manifest: KiteCharacterPackManifestDto = {
    schemaVersion: 1,
    id,
    name: 'Aura Test Pack',
    version: '1.2.0',
    description: 'Pack with optional phase auras',
    author: 'Kite Studio',
    minKiteVersion: '0.1.135',
    category: 'anime',
    tags: ['anime'],
    frameWidth: 48,
    frameHeight: 48,
    frames: 8,
    fps: 8,
    archetypes,
    sprites: {
      coordinator: makeStates('coordinator'),
      alpha: makeStates('alpha'),
      tracker: makeStates('tracker'),
      hunter: makeStates('hunter'),
      sentinel: makeStates('sentinel'),
      arctic: makeStates('arctic'),
      watcher: makeStates('watcher'),
    },
    preview: { previewImage: 'preview.png', swatches: ['#facc15'] },
    ...overrides,
  };
  const dto: InstalledCharacterPackDto = {
    id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    author: manifest.author,
    minKiteVersion: manifest.minKiteVersion,
    category: manifest.category,
    tags: manifest.tags,
    frameWidth: manifest.frameWidth,
    frameHeight: manifest.frameHeight,
    frames: manifest.frames,
    fps: manifest.fps,
    archetypes,
    swatches: manifest.preview.swatches,
    diskSizeBytes: 120_000,
    sha256: 'd'.repeat(64),
    installedAtMs: 1_700_000_000_000,
  };
  return { dto, manifest };
}

describe('characterPackRegistry — per-character phase auras', () => {
  afterEach(() => {
    clearInstalledCharacterPacksForTest();
  });

  it('resolves aura URLs, default dimensions/fps/durationMs, and accents per archetype & phase', () => {
    const { dto, manifest } = makeBasePack('saiyan-pack', {
      auras: {
        coordinator: {
          active: {
            back: 'auras/coordinator-active-back.png',
            front: 'auras/coordinator-active-front.png',
            accent: '#facc15',
          },
          surge: {
            back: 'auras/coordinator-surge-back.png',
            front: null,
            accent: '#38bdf8',
          },
        },
      },
    });
    registerInstalledCharacterPackRuntime(dto, manifest);

    const active = getInstalledCharacterPackAura('saiyan-pack', 'coordinator', 'active');
    expect(active).not.toBeNull();
    expect(active?.width).toBe(64);
    expect(active?.height).toBe(64);
    expect(active?.frames).toBe(12);
    expect(active?.fps).toBe(12);
    expect(active?.durationMs).toBe(1000);
    expect(active?.accent).toBe('#facc15');
    expect(active?.phase).toBe('active');
    expect(active?.backSrc).toContain('saiyan-pack/auras/coordinator-active-back.png?v=1.2.0');
    expect(active?.frontSrc).toContain('saiyan-pack/auras/coordinator-active-front.png?v=1.2.0');

    const surge = getInstalledCharacterPackAura('saiyan-pack', 'coordinator', 'surge');
    expect(surge?.backSrc).toContain('saiyan-pack/auras/coordinator-surge-back.png?v=1.2.0');
    expect(surge?.frontSrc).toBeNull();
    expect(surge?.accent).toBe('#38bdf8');

    expect(getInstalledCharacterPackAura('saiyan-pack', 'coordinator', 'idle')).toBeNull();
    expect(getInstalledCharacterPackAura('saiyan-pack', 'alpha', 'active')).toBeNull();
  });

  it('honors custom auraWidth/auraHeight/auraFrames/auraFps and returns null for legacy packs without auras', () => {
    const custom = makeBasePack('custom-dim-pack', {
      auraWidth: 80,
      auraHeight: 96,
      auraFrames: 16,
      auraFps: 8,
      auras: {
        tracker: {
          alert: {
            back: 'auras/tracker-alert-back.png',
          },
        },
      },
    });
    registerInstalledCharacterPackRuntime(custom.dto, custom.manifest);
    const alert = getInstalledCharacterPackAura('custom-dim-pack', 'tracker', 'alert');
    expect(alert).toMatchObject({
      width: 80,
      height: 96,
      frames: 16,
      fps: 8,
      durationMs: 2000,
      frontSrc: null,
      accent: null,
      phase: 'alert',
    });

    const legacy = makeBasePack('legacy-v1-pack');
    registerInstalledCharacterPackRuntime(legacy.dto, legacy.manifest);
    expect(getInstalledCharacterPackAura('legacy-v1-pack', 'coordinator', 'active')).toBeNull();
  });
});
