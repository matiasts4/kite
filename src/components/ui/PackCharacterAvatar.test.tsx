import { afterEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PackCharacterAvatar, PackPoseFigure } from './PackCharacterAvatar';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import {
  PACK_PIXEL_PRESET_STORAGE_KEY,
  ensureAllPixelPacksLoaded,
} from '../../lib/pack/packPixelPack';
import {
  PIXELFX_BUDGET_STORAGE_KEY,
  writeStoredPixelFxBudget,
} from '../../lib/pixelfx/pixelFxPrefs';
import {
  resetStudio3DPrefsForTests,
  setStudio3DQualityMode,
} from '../agent-presence/studio3d/studio3dPrefs';
import {
  BUILT_IN_CANINE_ARCHETYPE_META,
  clearInstalledCharacterPacksForTest,
  registerInstalledCharacterPackRuntime,
} from '../../lib/pack/characterPackRegistry';

function registerTestPack(id: string, name: string) {
  const makeStates = (arch: string) => ({
    working: `sprites/${arch}-working.png`,
    waiting: `sprites/${arch}-waiting.png`,
    needs_you: `sprites/${arch}-needs_you.png`,
    done: `sprites/${arch}-done.png`,
    issue: `sprites/${arch}-issue.png`,
    retired: `sprites/${arch}-retired.png`,
  });
  registerInstalledCharacterPackRuntime(
    {
      id,
      name,
      version: '1.0.0',
      description: `${name} pack`,
      author: 'Kite Studio',
      minKiteVersion: '0.1.128',
      category: 'anime',
      tags: ['48px'],
      frameWidth: 48,
      frameHeight: 48,
      frames: 8,
      fps: 8,
      archetypes: { ...BUILT_IN_CANINE_ARCHETYPE_META },
      swatches: ['#f59e0b'],
      diskSizeBytes: 100_000,
      sha256: 'b'.repeat(64),
      installedAtMs: 1_700_000_000_000,
    },
    {
      schemaVersion: 1,
      id,
      name,
      version: '1.0.0',
      description: `${name} pack`,
      author: 'Kite Studio',
      minKiteVersion: '0.1.128',
      category: 'anime',
      tags: ['48px'],
      frameWidth: 48,
      frameHeight: 48,
      frames: 8,
      fps: 8,
      archetypes: { ...BUILT_IN_CANINE_ARCHETYPE_META },
      sprites: {
        coordinator: makeStates('coordinator'),
        alpha: makeStates('alpha'),
        tracker: makeStates('tracker'),
        hunter: makeStates('hunter'),
        sentinel: makeStates('sentinel'),
        arctic: makeStates('arctic'),
        watcher: makeStates('watcher'),
      },
      preview: { previewImage: 'preview.png', swatches: ['#f59e0b'] },
    },
  );
}

describe('PackCharacterAvatar & PackPoseFigure', () => {
  afterEach(() => {
    window.localStorage.removeItem(PACK_PIXEL_PRESET_STORAGE_KEY);
    window.localStorage.removeItem(PIXELFX_BUDGET_STORAGE_KEY);
    resetStudio3DPrefsForTests();
    clearInstalledCharacterPacksForTest();
  });

  it('defaults to 2D Pack V4 with zero WebGL, supports opt-in Studio 3D, installed Marketplace packs, and SVG fallback', async () => {
    await ensureAllPixelPacksLoaded();
    const { rerender } = render(
      <PackCharacterAvatar
        name="reviewer"
        role="Security Reviewer"
        state="working"
        size="md"
        showArchetypePill
        showStateDot
      />,
    );
    const defaultAvatar = screen.getByTestId('pack-character-avatar');
    expect(defaultAvatar).toHaveAttribute('data-pack-archetype', 'sentinel');
    expect(defaultAvatar).toHaveAttribute('data-pack-pixel-archetype', 'sentinel');
    expect(defaultAvatar).toHaveAttribute('data-pack-state', 'working');
    expect(defaultAvatar).toHaveAttribute('data-pack-pixel-state', 'working');
    expect(defaultAvatar).toHaveAttribute('data-pack-render', 'pixel');
    expect(defaultAvatar).toHaveAttribute('data-pack-preset', 'pack');
    expect(defaultAvatar).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    expect(defaultAvatar.querySelector('canvas')).toBeNull();
    expect(screen.getByTestId('pack-archetype-pill')).toHaveTextContent('Sentinel');

    // Opt-in Studio 3D preset activates cleanly when 3D quality is enabled
    act(() => {
      setStudio3DQualityMode('auto');
    });
    rerender(
      <PackCharacterAvatar
        name="reviewer"
        role="Security Reviewer"
        state="working"
        size="md"
        pixelPreset="studio3d"
        showArchetypePill
        showStateDot
      />,
    );
    const studioAvatar = screen.getByTestId('pack-character-avatar');
    expect(studioAvatar).toHaveAttribute('data-pack-render', 'studio3d');
    expect(studioAvatar).toHaveAttribute('data-pack-preset', 'studio3d');
    expect(studioAvatar).toHaveAttribute('data-pack-engine', 'studio3d');
    expect(studioAvatar.querySelector('[data-testid="studio3d-pack-actor-sentinel"]')).not.toBeNull();
    expect(studioAvatar.querySelector('canvas')).toBeNull();

    // Explicit Pixel pack preset remains fully supported
    rerender(
      <PackCharacterAvatar
        name="reviewer"
        role="Security Reviewer"
        state="working"
        size="md"
        pixelPreset="pack"
        showArchetypePill
        showStateDot
      />,
    );
    const avatar = screen.getByTestId('pack-character-avatar');
    expect(avatar).toHaveAttribute('data-pack-render', 'pixel');
    expect(avatar).toHaveAttribute('data-pack-preset', 'pack');
    expect(avatar).toHaveAttribute('data-pack-engine', 'v2-sculpted');

    const v2Img = avatar.querySelector('img.pack-avatar__v2-strip');
    expect(v2Img).not.toBeNull();
    expect(v2Img?.getAttribute('src')).toBe('/assets/pixelfx/chars/sentinel-working.png');

    // Uninstalled alternate preset falls back safely to SVG data URI
    rerender(
      <PackCharacterAvatar
        name="reviewer"
        role="Security Reviewer"
        state="working"
        size="md"
        pixelPreset="kittens"
      />,
    );
    expect(screen.getByTestId('pack-character-avatar')).toHaveAttribute('data-pack-engine', 'preset-svg');

    // Installing Marketplace packs upgrades rendering live to baked 48x48 PixelFX strips
    act(() => {
      registerTestPack('anime-legends', 'Anime Legends');
      registerTestPack('pocket-monsters', 'Pocket Monsters');
    });
    for (const preset of ['anime-legends', 'pocket-monsters'] as const) {
      rerender(
        <PackCharacterAvatar
          name="reviewer"
          role="Security Reviewer"
          state="working"
          size="md"
          pixelPreset={preset}
        />,
      );
      const altAvatar = screen.getByTestId('pack-character-avatar');
      expect(altAvatar).toHaveAttribute('data-pack-preset', preset);
      expect(altAvatar).toHaveAttribute('data-pack-engine', 'v2-sculpted');
      const altImg = altAvatar.querySelector('img.pack-avatar__v2-strip');
      expect(altImg).not.toBeNull();
      expect(altImg?.getAttribute('src')).toContain(`${preset}/sprites/sentinel-working.png`);
    }
  });

  it('defaults PackPoseFigure to 2D Pack V2 PixelFX and supports opt-in Studio 3D, budget prefs, and alternate presets', async () => {
    await ensureAllPixelPacksLoaded();
    const { rerender } = render(
      <PackPoseFigure name="tracker" state="working" animated size="sm" showCaption />,
    );
    const defaultFig = screen.getByTestId('pack-pose-figure');
    expect(defaultFig).toHaveAttribute('data-pack-render', 'pixel');
    expect(defaultFig).toHaveAttribute('data-pack-preset', 'pack');
    expect(defaultFig).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    expect(defaultFig.querySelector('canvas')).toBeNull();

    // Opt-in Studio 3D renders cleanly in snapshot mode when enabled
    act(() => {
      setStudio3DQualityMode('auto');
    });
    rerender(
      <PackPoseFigure name="tracker" state="working" animated pixelPreset="studio3d" size="sm" showCaption />,
    );
    const studioFig = screen.getByTestId('pack-pose-figure');
    expect(studioFig).toHaveAttribute('data-pack-render', 'studio3d');
    expect(studioFig).toHaveAttribute('data-pack-preset', 'studio3d');
    expect(studioFig).toHaveAttribute('data-pack-engine', 'studio3d');
    expect(studioFig.querySelector('[data-testid="studio3d-pack-actor-tracker"]')).not.toBeNull();
    expect(studioFig.querySelector('canvas')).toBeNull();

    // Switching to Pixel pack preserves Pack V2 40x40 3/4 + depth-layered PixelFX
    rerender(
      <PackPoseFigure name="tracker" state="working" animated pixelPreset="pack" size="sm" showCaption />,
    );
    const fig = screen.getByTestId('pack-pose-figure');
    expect(fig).toHaveAttribute('data-pack-archetype', 'tracker');
    expect(fig).toHaveAttribute('data-pack-pixel-archetype', 'tracker');
    expect(fig).toHaveAttribute('data-pack-pose', 'tracker-stride');
    expect(fig).toHaveAttribute('data-pack-variant', 'floating');
    expect(fig).toHaveAttribute('data-pack-gait', 'run');
    expect(fig).toHaveAttribute('data-pack-render', 'pixel');
    expect(fig).toHaveAttribute('data-pack-preset', 'pack');
    expect(fig).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    expect(fig).toHaveAttribute('data-pixelfx-budget', 'balanced');
    expect(fig).toHaveAttribute('data-pack-pixel-state', 'working');
    expect(fig).toHaveAttribute('data-pack-animated', 'true');
    expect(fig.querySelector('canvas')).toBeNull();

    // Pack V2 sprite + back & front depth-layered PixelFX
    const charSprite = fig.querySelector('[data-testid="pixelfx-char-v2-tracker"]');
    expect(charSprite).not.toBeNull();
    expect(charSprite).toHaveAttribute('data-char-state', 'working');
    expect(fig.querySelector('[data-testid="pixelfx-pack-working-back"]')).not.toBeNull();
    expect(fig.querySelector('[data-testid="pixelfx-pack-working-front"]')).not.toBeNull();
    expect(screen.getByText('Tracking')).toBeInTheDocument();

    // Verify sanitized <defs> gradient IDs on spotlight pedestal (React 19 safe)
    const defsIds = Array.from(fig.querySelectorAll('defs [id]')).map((el) => el.getAttribute('id') ?? '');
    expect(defsIds.length).toBe(3);
    for (const id of defsIds) {
      expect(id).toMatch(/^kite-pack-(glow|top|rim)-[a-zA-Z0-9_-]+$/);
    }

    // Done state renders pack-complete PixelFX + done V2 strip
    rerender(<PackPoseFigure name="tracker" state="done" pixelPreset="pack" size="md" showCaption />);
    const doneFig = screen.getByTestId('pack-pose-figure');
    expect(doneFig).toHaveAttribute('data-pack-pixel-state', 'done');
    expect(doneFig.querySelector('[data-testid="pixelfx-char-v2-tracker"]')).toHaveAttribute('data-char-state', 'done');
    expect(doneFig.querySelector('[data-testid="pixelfx-pack-complete-front"]')).not.toBeNull();

    // Needs-you state renders pack-alert PixelFX + arctic V2 strip
    rerender(<PackPoseFigure name="scout" state="needs_you" animated pixelPreset="pack" size="stage" />);
    const needsFig = screen.getByTestId('pack-pose-figure');
    expect(needsFig).toHaveAttribute('data-pack-pixel-archetype', 'arctic');
    expect(needsFig).toHaveAttribute('data-pack-pixel-state', 'needs_you');
    expect(needsFig.querySelector('[data-testid="pixelfx-char-v2-arctic"]')).toHaveAttribute('data-char-state', 'needs_you');
    expect(needsFig.querySelector('[data-testid="pixelfx-pack-alert-front"]')).not.toBeNull();

    // Failure state renders pack-glitch PixelFX + issue V2 strip
    rerender(
      <PackPoseFigure
        name="docs"
        state="stopped"
        failureKind="quota"
        pixelPreset="pack"
        size="md"
        variant="framed"
        showCaption
      />,
    );
    const framedFig = screen.getByTestId('pack-pose-figure');
    expect(framedFig).toHaveAttribute('data-pack-pose', 'howling-alert');
    expect(framedFig).toHaveAttribute('data-pack-variant', 'framed');
    expect(framedFig).toHaveAttribute('data-pack-pixel-state', 'issue');
    expect(framedFig.querySelector('[data-testid="pixelfx-pack-glitch-front"]')).not.toBeNull();
    expect(screen.getByText('Alert')).toBeInTheDocument();

    // Budget = off removes PixelFX layers cleanly while keeping static V2 sprite
    act(() => {
      writeStoredPixelFxBudget('off');
    });
    expect(framedFig).toHaveAttribute('data-pixelfx-budget', 'off');
    expect(framedFig.querySelector('[data-testid="pixelfx-pack-glitch-front"]')).toBeNull();
    expect(framedFig.querySelector('.kite-pxchar-v2.kite-pxfx--static')).not.toBeNull();

    act(() => {
      writeStoredPixelFxBudget('balanced');
    });

    // Prowl 48x36 preset renders baked PixelFX 8-frame quadruped strip keeping alpha distinct from coordinator
    rerender(
      <PackPoseFigure
        name="alpha"
        state="working"
        animated
        pixelPreset="prowl"
        size="stage"
      />,
    );
    const prowlFig = screen.getByTestId('pack-pose-figure');
    expect(prowlFig).toHaveAttribute('data-pack-preset', 'prowl');
    expect(prowlFig).toHaveAttribute('data-pack-engine', 'pixelfx-prowl');
    const prowlChar = prowlFig.querySelector('[data-testid="pixelfx-char-v2-alpha"]');
    expect(prowlChar).not.toBeNull();
    expect(prowlChar).toHaveAttribute('data-char-preset', 'prowl');
    expect(prowlChar?.querySelector('img')?.getAttribute('src')).toBe('/assets/pixelfx/prowl/alpha-working.png');

    // Legacy arcade alias normalizes to kittens; installing kittens switches live to baked 48x48 strip
    act(() => {
      registerTestPack('kittens', 'Kittens');
      registerTestPack('pocket-monsters', 'Pocket Monsters');
    });
    rerender(<PackPoseFigure name="alpha" state="working" pixelPreset="arcade" size="sm" />);
    const kittensFig = screen.getByTestId('pack-pose-figure');
    expect(kittensFig).toHaveAttribute('data-pack-preset', 'kittens');
    expect(kittensFig).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    const kittensChar = kittensFig.querySelector('[data-testid="pixelfx-char-v2-alpha"]');
    expect(kittensChar).toHaveAttribute('data-char-preset', 'kittens');
    expect(kittensChar?.querySelector('img')?.getAttribute('src')).toContain(
      'kittens/sprites/alpha-working.png',
    );

    // Installed Marketplace packs render their sculpted 48x48 strips with PixelFX
    rerender(<PackPoseFigure name="alpha" state="done" pixelPreset="pocket-monsters" size="sm" />);
    const monstersFig = screen.getByTestId('pack-pose-figure');
    expect(monstersFig).toHaveAttribute('data-pack-preset', 'pocket-monsters');
    expect(monstersFig).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    expect(
      monstersFig.querySelector('[data-testid="pixelfx-char-v2-alpha"] img')?.getAttribute('src'),
    ).toContain('pocket-monsters/sprites/alpha-done.png');
    // Legacy pack without auras falls back cleanly to built-in PixelFX
    expect(monstersFig.querySelector('[data-testid="pixelfx-pack-complete-back"]')).not.toBeNull();
    expect(monstersFig.querySelector('[data-testid="pixelfx-pack-complete-front"]')).not.toBeNull();
  });

  it('renders per-character phase auras in PackPoseFigure when an installed pack defines them', () => {
    const makeStates = (arch: string) => ({
      working: `sprites/${arch}-working.png`,
      waiting: `sprites/${arch}-waiting.png`,
      needs_you: `sprites/${arch}-needs_you.png`,
      done: `sprites/${arch}-done.png`,
      issue: `sprites/${arch}-issue.png`,
      retired: `sprites/${arch}-retired.png`,
    });
    act(() => {
      registerInstalledCharacterPackRuntime(
        {
          id: 'aura-warriors',
          name: 'Aura Warriors',
          version: '1.2.0',
          description: 'Aura pack',
          author: 'Kite Studio',
          minKiteVersion: '0.1.135',
          category: 'anime',
          tags: ['anime'],
          frameWidth: 48,
          frameHeight: 48,
          frames: 8,
          fps: 8,
          archetypes: { ...BUILT_IN_CANINE_ARCHETYPE_META },
          swatches: ['#facc15'],
          diskSizeBytes: 110_000,
          sha256: 'f'.repeat(64),
          installedAtMs: 1_700_000_000_000,
        },
        {
          schemaVersion: 1,
          id: 'aura-warriors',
          name: 'Aura Warriors',
          version: '1.2.0',
          description: 'Aura pack',
          author: 'Kite Studio',
          minKiteVersion: '0.1.135',
          category: 'anime',
          tags: ['anime'],
          frameWidth: 48,
          frameHeight: 48,
          frames: 8,
          fps: 8,
          archetypes: { ...BUILT_IN_CANINE_ARCHETYPE_META },
          sprites: {
            coordinator: makeStates('coordinator'),
            alpha: makeStates('alpha'),
            tracker: makeStates('tracker'),
            hunter: makeStates('hunter'),
            sentinel: makeStates('sentinel'),
            arctic: makeStates('arctic'),
            watcher: makeStates('watcher'),
          },
          auras: {
            alpha: {
              active: {
                back: 'auras/alpha-active-back.png',
                front: 'auras/alpha-active-front.png',
                accent: '#facc15',
              },
            },
          },
          preview: { previewImage: 'preview.png', swatches: ['#facc15'] },
        },
      );
    });

    const { rerender } = render(
      <PackPoseFigure name="alpha" state="working" animated pixelPreset="aura-warriors" size="stage" />,
    );
    const fig = screen.getByTestId('pack-pose-figure');
    const backAura = fig.querySelector('[data-testid="pixelfx-char-aura-active-back"]');
    const frontAura = fig.querySelector('[data-testid="pixelfx-char-aura-active-front"]');
    expect(backAura).not.toBeNull();
    expect(frontAura).not.toBeNull();
    expect(backAura).toHaveAttribute('data-pixelfx-source', 'character-pack');
    expect(fig.querySelector('[data-testid="pixelfx-pack-working-back"]')).toBeNull();
    expect(fig.querySelector('[data-testid="pixelfx-pack-working-front"]')).toBeNull();

    // Non-animated figure freezes custom aura in reduced mode
    rerender(
      <PackPoseFigure name="alpha" state="working" animated={false} pixelPreset="aura-warriors" size="stage" />,
    );
    expect(fig.querySelector('[data-testid="pixelfx-char-aura-active-back"]')?.className).toContain(
      'kite-pxfx--static',
    );
  });

  it('uses smooth Studio 3D GPU choreography when opted in (zero steps(2, end) / zero retro pedestal) and shows tactile power ring + pill on click', () => {
    act(() => {
      setStudio3DQualityMode('auto');
    });
    render(<PackPoseFigure name="tracker" state="working" animated pixelPreset="studio3d" size="stage" />);
    const fig = screen.getByTestId('pack-pose-figure');
    expect(fig).toHaveAttribute('data-pack-render', 'studio3d');
    expect(fig.querySelector('.pack-pose-stage__pedestal')).toBeNull();
    const wrap = fig.querySelector('.pack-pose-stage__sprite-wrap');
    expect(wrap?.className).toContain('pack-pose-stage__sprite-wrap--studio3d-working');
    expect(wrap?.className).not.toContain('pack-pose-stage__sprite-wrap--working');

    fireEvent.click(fig);
    expect(fig).toHaveAttribute('data-casting-power', 'true');
    expect(fig.querySelector('.pack-pose-stage__power-ring')).not.toBeNull();
    expect(screen.getByTestId('pack-pose-power-pill')).toHaveTextContent('Vector Dash');
  });

  it('defaults ThemeHeroFigure to 2D with zero WebGL and supports opt-in live 3D hero without remounting stage on click', () => {
    const { container, rerender } = render(
      <ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" status="idle" variant="hero" />
    );
    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.queryByTestId('studio3d-pack-actor-coordinator')).toBeNull();

    act(() => {
      window.localStorage.setItem(PACK_PIXEL_PRESET_STORAGE_KEY, 'studio3d');
      setStudio3DQualityMode('auto');
    });
    rerender(
      <ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" status="idle" variant="hero" />
    );
    const stageBefore = container.querySelector('.theme-hero-figure__stage');
    const actorIdle = screen.getByTestId('studio3d-pack-actor-coordinator');
    expect(actorIdle).toHaveAttribute('data-studio3d-mode', 'live');
    expect(actorIdle).toHaveAttribute('data-studio3d-activity', 'idle');

    // Clicking must trigger reaction without unmounting/remounting the stage DOM node
    const heroBtn = screen.getByTestId('theme-hero-figure-argos-presence');
    fireEvent.click(heroBtn);
    expect(container.querySelector('.theme-hero-figure__stage')).toBe(stageBefore);
    expect(heroBtn).toHaveAttribute('data-reaction', 'excited');

    // Every Appearance Lab state maps distinctly on Studio 3D instead of collapsing to working
    rerender(
      <ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" voiceState="listening" variant="hero" />
    );
    expect(screen.getByTestId('studio3d-pack-actor-coordinator')).toHaveAttribute(
      'data-studio3d-activity',
      'listening'
    );

    rerender(
      <ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" status="thinking" variant="hero" />
    );
    expect(screen.getByTestId('studio3d-pack-actor-coordinator')).toHaveAttribute(
      'data-studio3d-activity',
      'thinking'
    );

    rerender(
      <ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" voiceState="speaking" voiceLevel={0.7} variant="hero" />
    );
    expect(screen.getByTestId('studio3d-pack-actor-coordinator')).toHaveAttribute(
      'data-studio3d-activity',
      'speaking'
    );
  });
});
