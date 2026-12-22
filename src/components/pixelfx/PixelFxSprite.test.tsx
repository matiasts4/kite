import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PixelFxAuraSprite, PixelFxSprite } from './PixelFxSprite';
import {
  BAKED_CHARACTER_MANIFESTS,
  PixelFxArgosStage,
  PixelFxPackStage,
  getBakedCharacterAura,
  isBakedPixelCharacterPreset,
  mapArgosStateToAuraPhase,
  mapArgosStateToPixelFx,
  mapPackStateToAuraPhase,
  mapPackStateToPixelFx,
} from './PixelFxCharacterStage';
import {
  KITE_PIXELFX_MANIFEST,
  KITE_PIXELFX_TOTAL_BYTES,
} from '../../lib/pixelfx/kitePixelFxManifest.generated';
import { KITE_CHARACTERS_V2_TOTAL_BYTES } from '../../lib/pixelfx/kiteCharactersManifest.generated';
import { KITE_PROWL_V3_TOTAL_BYTES } from '../../lib/pixelfx/kiteProwlManifest.generated';
import { BUILT_IN_PACK_PIXEL_PRESETS } from '../../lib/pack/packPixelPack';
import {
  BUILT_IN_CANINE_ARCHETYPE_META,
  clearInstalledCharacterPacksForTest,
  registerInstalledCharacterPackRuntime,
  unregisterInstalledCharacterPackRuntime,
} from '../../lib/pack/characterPackRegistry';
import type {
  InstalledCharacterPackDto,
  KiteCharacterPackManifestDto,
} from '../../lib/ipc/characterPackCatalog';

function makeMockMarketplacePack(id: string, name: string): {
  dto: InstalledCharacterPackDto;
  manifest: KiteCharacterPackManifestDto;
} {
  const archetypes = { ...BUILT_IN_CANINE_ARCHETYPE_META };
  const makeStates = (arch: string) => ({
    working: `sprites/${arch}-working.png`,
    waiting: `sprites/${arch}-waiting.png`,
    needs_you: `sprites/${arch}-needs_you.png`,
    done: `sprites/${arch}-done.png`,
    issue: `sprites/${arch}-issue.png`,
    retired: `sprites/${arch}-retired.png`,
  });
  const manifest: KiteCharacterPackManifestDto = {
    schemaVersion: 1,
    id,
    name,
    version: '1.0.0',
    description: `${name} test pack`,
    author: 'Kite Studio',
    minKiteVersion: '0.1.128',
    category: 'anime',
    tags: ['anime', '48px'],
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
    preview: {
      previewImage: 'preview.png',
      swatches: ['#f59e0b', '#38bdf8'],
    },
  };
  const dto: InstalledCharacterPackDto = {
    id,
    name,
    version: '1.0.0',
    description: manifest.description,
    author: manifest.author,
    minKiteVersion: manifest.minKiteVersion,
    category: manifest.category,
    tags: manifest.tags,
    frameWidth: 48,
    frameHeight: 48,
    frames: 8,
    fps: 8,
    archetypes,
    swatches: manifest.preview.swatches,
    diskSizeBytes: 105_000,
    sha256: 'a'.repeat(64),
    installedAtMs: 1_700_000_000_000,
  };
  return { dto, manifest };
}

describe('Kite PixelFX + Built-In Core V4 (48x48 / 64x48) & Dynamic Marketplace Character Engine', () => {
  afterEach(() => {
    clearInstalledCharacterPacksForTest();
  });

  it('keeps the 2 built-in core packs (48x48 The Pack + 64x48 Side Prowl) + 9 depth FX lean and schema-valid', () => {
    expect(Object.keys(KITE_PIXELFX_MANIFEST)).toHaveLength(9);
    expect(BUILT_IN_PACK_PIXEL_PRESETS).toEqual(['pack', 'prowl']);
    expect(Object.keys(BAKED_CHARACTER_MANIFESTS)).toEqual(['pack', 'prowl']);

    const coreSpecs = [
      { id: 'pack' as const, dir: 'chars', w: 48, h: 48, bytes: KITE_CHARACTERS_V2_TOTAL_BYTES, maxBytes: 160_000 },
      { id: 'prowl' as const, dir: 'prowl', w: 64, h: 48, bytes: KITE_PROWL_V3_TOTAL_BYTES, maxBytes: 180_000 },
    ];

    let coreTotal = KITE_PIXELFX_TOTAL_BYTES;
    for (const spec of coreSpecs) {
      expect(isBakedPixelCharacterPreset(spec.id)).toBe(true);
      expect(spec.bytes).toBeGreaterThan(30_000);
      expect(spec.bytes).toBeLessThan(spec.maxBytes);
      coreTotal += spec.bytes;

      const manifest = BAKED_CHARACTER_MANIFESTS[spec.id];
      expect(Object.keys(manifest)).toHaveLength(7);
      const srcPattern = new RegExp(`^/assets/pixelfx/${spec.dir}/.+\\.png$`);
      for (const states of Object.values(manifest)) {
        expect(Object.keys(states)).toHaveLength(6);
        for (const entry of Object.values(states)) {
          expect(entry.width).toBe(spec.w);
          expect(entry.height).toBe(spec.h);
          expect(entry.frames).toBe(8);
          expect(entry.src).toMatch(srcPattern);
        }
      }
    }
    expect(coreTotal).toBeLessThan(480_000);
  });

  it('renders GPU-composited strip with zero canvas elements and honors eco/reduced budgets', () => {
    const { container, rerender } = render(
      <PixelFxSprite fxId="pack-idle" layer="front" budgetMode="balanced" />,
    );
    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.getByTestId('pixelfx-pack-idle-front').className).toContain('kite-pxfx--playing');

    rerender(<PixelFxSprite fxId="pack-idle" layer="front" budgetMode="eco" />);
    expect(screen.getByTestId('pixelfx-pack-idle-front').className).toContain('kite-pxfx--static');

    rerender(<PixelFxSprite fxId="argos-listening" layer="front" budgetMode="reduced" />);
    expect(screen.getByTestId('pixelfx-argos-listening-front').className).toContain('kite-pxfx--static');
  });

  it('renders built-in 48x48/64x48 core strips and dynamically registered Marketplace character packs', () => {
    render(<PixelFxArgosStage state="speaking" budgetMode="balanced" />);
    expect(screen.getByTestId('pixelfx-argos-stage').getAttribute('data-char-engine')).toBe('v2-sculpted');
    expect(screen.getByTestId('pixelfx-char-v2-coordinator')).toBeInTheDocument();
    expect(screen.getByTestId('pixelfx-argos-speaking-back')).toBeInTheDocument();
    expect(screen.getByTestId('pixelfx-argos-speaking-front')).toBeInTheDocument();

    render(<PixelFxPackStage archetype="alpha" state="working" preset="prowl" budgetMode="balanced" />);
    const alphaProwl = screen.getByTestId('pixelfx-char-v2-alpha');
    expect(alphaProwl).toHaveAttribute('data-char-engine', 'pixelfx-prowl');
    expect(alphaProwl).toHaveAttribute('data-char-preset', 'prowl');
    expect(alphaProwl.querySelector('img')?.getAttribute('src')).toBe('/assets/pixelfx/prowl/alpha-working.png');

    // Before installing anime-legends, it is not treated as a baked pack
    expect(isBakedPixelCharacterPreset('anime-legends')).toBe(false);

    // Register dynamic Marketplace pack and verify live rendering via kite-char-pack protocol
    const { dto, manifest } = makeMockMarketplacePack('anime-legends', 'Anime Legends');
    registerInstalledCharacterPackRuntime(dto, manifest);
    expect(isBakedPixelCharacterPreset('anime-legends')).toBe(true);

    render(<PixelFxPackStage archetype="tracker" state="done" preset="anime-legends" budgetMode="balanced" />);
    const animeTracker = screen.getByTestId('pixelfx-char-v2-tracker');
    expect(animeTracker).toHaveAttribute('data-char-engine', 'v2-sculpted');
    expect(animeTracker).toHaveAttribute('data-char-preset', 'anime-legends');
    expect(animeTracker.querySelector('img')?.getAttribute('src')).toContain(
      'anime-legends/sprites/tracker-done.png',
    );

    unregisterInstalledCharacterPackRuntime('anime-legends');
    expect(isBakedPixelCharacterPreset('anime-legends')).toBe(false);
  });

  it('casts signature special power on click without restarting idle loop', () => {
    render(<PixelFxArgosStage state="idle" budgetMode="balanced" />);
    const stage = screen.getByTestId('pixelfx-argos-stage');
    const spriteBefore = screen.getByTestId('pixelfx-char-v2-coordinator');
    expect(spriteBefore).toHaveAttribute('data-char-state', 'waiting');

    fireEvent.click(stage);

    expect(stage).toHaveAttribute('data-casting-power', 'true');
    const spriteCasting = screen.getByTestId('pixelfx-char-v2-coordinator');
    expect(spriteCasting).toHaveAttribute('data-char-state', 'special');
    expect(spriteCasting).toHaveAttribute('data-casting-power', 'true');
    expect(spriteCasting).toHaveAttribute('data-power-name', 'Cobalt Howl');
    expect(spriteCasting.querySelector('img')?.getAttribute('src')).toBe(
      '/assets/pixelfx/chars/coordinator-special.png',
    );
    expect(screen.getByTestId('pixelfx-power-pill')).toHaveTextContent('Cobalt Howl');
  });

  it('maps every Argos and Pack state cleanly without collapsing retired into active FX', () => {
    expect(mapArgosStateToPixelFx('thinking').fxId).toBe('argos-thinking');
    expect(mapArgosStateToPixelFx('error').fxId).toBe('pack-glitch');
    expect(mapPackStateToPixelFx('done').fxId).toBe('pack-complete');
    expect(mapPackStateToPixelFx('retired').fxId).toBeNull();

    expect(mapArgosStateToAuraPhase('idle')).toBe('idle');
    expect(mapArgosStateToAuraPhase('listening')).toBe('active');
    expect(mapArgosStateToAuraPhase('thinking')).toBe('surge');
    expect(mapArgosStateToAuraPhase('speaking')).toBe('surge');
    expect(mapArgosStateToAuraPhase('connecting')).toBe('alert');
    expect(mapArgosStateToAuraPhase('error')).toBe('alert');

    expect(mapPackStateToAuraPhase('waiting')).toBe('idle');
    expect(mapPackStateToAuraPhase('working')).toBe('active');
    expect(mapPackStateToAuraPhase('done')).toBe('surge');
    expect(mapPackStateToAuraPhase('needs_you')).toBe('alert');
    expect(mapPackStateToAuraPhase('issue')).toBe('alert');
    expect(mapPackStateToAuraPhase('retired')).toBeNull();
  });

  it('renders custom character-pack phase auras in PixelFxAuraSprite and stages, honoring eco/reduced budgets and built-in fallback', () => {
    const sampleAura = {
      backSrc: 'http://kite-char-pack.localhost/anime-legends/auras/coord-idle-back.png',
      frontSrc: 'http://kite-char-pack.localhost/anime-legends/auras/coord-idle-front.png',
      width: 64,
      height: 64,
      frames: 12,
      fps: 12,
      durationMs: 1000,
      accent: '#facc15',
      phase: 'idle' as const,
    };

    const { container, rerender } = render(
      <PixelFxAuraSprite aura={sampleAura} layer="back" budgetMode="balanced" />,
    );
    expect(container.querySelector('canvas')).toBeNull();
    const backEl = screen.getByTestId('pixelfx-char-aura-idle-back');
    expect(backEl).toHaveAttribute('data-pixelfx-source', 'character-pack');
    expect(backEl).toHaveAttribute('data-pixelfx-aura-phase', 'idle');
    expect(backEl.className).toContain('kite-pxfx--playing');

    // Eco + idle freezes cleanly
    rerender(<PixelFxAuraSprite aura={sampleAura} layer="back" budgetMode="eco" />);
    expect(screen.getByTestId('pixelfx-char-aura-idle-back').className).toContain('kite-pxfx--static');

    // Reduced motion freezes any phase cleanly
    rerender(
      <PixelFxAuraSprite
        aura={{ ...sampleAura, phase: 'active' }}
        layer="front"
        budgetMode="reduced"
      />,
    );
    expect(screen.getByTestId('pixelfx-char-aura-active-front').className).toContain('kite-pxfx--static');

    // Built-in presets never return custom auras
    expect(getBakedCharacterAura('pack', 'coordinator', 'active')).toBeNull();
    expect(getBakedCharacterAura('prowl', 'coordinator', 'active')).toBeNull();

    // Installed pack WITH auras replaces generic PixelFX in PixelFxArgosStage and PixelFxPackStage
    const { dto, manifest } = makeMockMarketplacePack('anime-legends', 'Anime Legends');
    manifest.auras = {
      coordinator: {
        active: {
          back: 'auras/coord-active-back.png',
          front: 'auras/coord-active-front.png',
          accent: '#facc15',
        },
        surge: {
          back: 'auras/coord-surge-back.png',
          front: 'auras/coord-surge-front.png',
          accent: '#38bdf8',
        },
      },
      tracker: {
        surge: {
          back: 'auras/tracker-surge-back.png',
          front: 'auras/tracker-surge-front.png',
          accent: '#22d3ee',
        },
      },
    };
    registerInstalledCharacterPackRuntime(dto, manifest);

    const argosStage = render(
      <PixelFxArgosStage state="listening" preset="anime-legends" budgetMode="balanced" />,
    );
    expect(argosStage.container.querySelector('[data-testid="pixelfx-char-aura-active-back"]')).not.toBeNull();
    expect(argosStage.container.querySelector('[data-testid="pixelfx-char-aura-active-front"]')).not.toBeNull();
    expect(argosStage.container.querySelector('[data-testid="pixelfx-argos-listening-back"]')).toBeNull();
    expect(argosStage.container.querySelector('[data-testid="pixelfx-argos-listening-front"]')).toBeNull();

    const packStage = render(
      <PixelFxPackStage archetype="tracker" state="done" preset="anime-legends" budgetMode="balanced" />,
    );
    expect(packStage.container.querySelector('[data-testid="pixelfx-char-aura-surge-back"]')).not.toBeNull();
    expect(packStage.container.querySelector('[data-testid="pixelfx-char-aura-surge-front"]')).not.toBeNull();
    expect(packStage.container.querySelector('[data-testid="pixelfx-pack-complete-back"]')).toBeNull();
  });

  it('allows wasm-unsafe-eval and Kite custom URI schemes in tauri.conf.json CSP without unsafe-eval', async () => {
    const confModule = (await import('../../../src-tauri/tauri.conf.json?raw')) as { default: string };
    const conf = JSON.parse(confModule.default) as {
      app?: { security?: { csp?: string } };
    };
    const csp = conf.app?.security?.csp ?? '';
    expect(csp.length).toBeGreaterThan(0);
    expect(csp).not.toContain("'unsafe-eval'");

    const directives = new Map<string, string[]>();
    for (const part of csp.split(';')) {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      if (tokens.length > 0) {
        directives.set(tokens[0], tokens.slice(1));
      }
    }

    const scriptSrc = directives.get('script-src') ?? [];
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).toContain("'wasm-unsafe-eval'");

    const workerSrc = directives.get('worker-src') ?? [];
    expect(workerSrc).toContain("'self'");
    expect(workerSrc).toContain('blob:');

    const imgSrc = directives.get('img-src') ?? [];
    for (const scheme of [
      'kite-char-pack',
      'kite-media',
      'kite-campaign-media',
      'kite-wallpaper',
    ]) {
      expect(imgSrc).toContain(`${scheme}:`);
      expect(imgSrc).toContain(`http://${scheme}.localhost`);
      expect(imgSrc).toContain(`https://${scheme}.localhost`);
    }

    const mediaSrc = directives.get('media-src') ?? [];
    for (const scheme of ['kite-media', 'kite-campaign-media']) {
      expect(mediaSrc).toContain(`${scheme}:`);
      expect(mediaSrc).toContain(`http://${scheme}.localhost`);
      expect(mediaSrc).toContain(`https://${scheme}.localhost`);
    }
  });
});
