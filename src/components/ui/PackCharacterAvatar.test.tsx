import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { PackCharacterAvatar, PackPoseFigure } from './PackCharacterAvatar';
import {
  PACK_PIXEL_PRESET_STORAGE_KEY,
  ensureAllPixelPacksLoaded,
} from '../../lib/pack/packPixelPack';
import {
  PIXELFX_BUDGET_STORAGE_KEY,
  writeStoredPixelFxBudget,
} from '../../lib/pixelfx/pixelFxPrefs';

describe('PackCharacterAvatar & PackPoseFigure', () => {
  afterEach(() => {
    window.localStorage.removeItem(PACK_PIXEL_PRESET_STORAGE_KEY);
    window.localStorage.removeItem(PIXELFX_BUDGET_STORAGE_KEY);
  });

  it('renders Pack V2 frame-0 medallion by default and preserves SVG data-URI fallback for alternate presets', async () => {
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
    const avatar = screen.getByTestId('pack-character-avatar');
    expect(avatar).toHaveAttribute('data-pack-archetype', 'sentinel');
    expect(avatar).toHaveAttribute('data-pack-pixel-archetype', 'sentinel');
    expect(avatar).toHaveAttribute('data-pack-state', 'working');
    expect(avatar).toHaveAttribute('data-pack-pixel-state', 'working');
    expect(avatar).toHaveAttribute('data-pack-render', 'pixel');
    expect(avatar).toHaveAttribute('data-pack-preset', 'pack');
    expect(avatar).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    expect(screen.getByTestId('pack-archetype-pill')).toHaveTextContent('Sentinel');

    const v2Img = avatar.querySelector('img.pack-avatar__v2-strip');
    expect(v2Img).not.toBeNull();
    expect(v2Img?.getAttribute('src')).toBe('/assets/pixelfx/chars/sentinel-working.png');

    rerender(
      <PackCharacterAvatar
        name="reviewer"
        role="Security Reviewer"
        state="working"
        size="md"
        pixelPreset="kittens"
      />,
    );
    const altAvatar = screen.getByTestId('pack-character-avatar');
    expect(altAvatar).toHaveAttribute('data-pack-preset', 'kittens');
    expect(altAvatar).toHaveAttribute('data-pack-engine', 'preset-svg');
    const altImg = altAvatar.querySelector('img');
    expect(altImg?.getAttribute('src')?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(altImg?.getAttribute('src')).not.toContain('/assets/pack/');
  });

  it('renders Pack V2 40x40 3/4 PackPoseFigure with depth-layered PixelFX, respects budget prefs, and preserves alternate SVG presets', async () => {
    await ensureAllPixelPacksLoaded();
    const { rerender } = render(
      <PackPoseFigure name="tracker" state="working" animated size="sm" showCaption />,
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
    rerender(<PackPoseFigure name="tracker" state="done" size="md" showCaption />);
    const doneFig = screen.getByTestId('pack-pose-figure');
    expect(doneFig).toHaveAttribute('data-pack-pixel-state', 'done');
    expect(doneFig.querySelector('[data-testid="pixelfx-char-v2-tracker"]')).toHaveAttribute('data-char-state', 'done');
    expect(doneFig.querySelector('[data-testid="pixelfx-pack-complete-front"]')).not.toBeNull();

    // Needs-you state renders pack-alert PixelFX + arctic V2 strip
    rerender(<PackPoseFigure name="scout" state="needs_you" animated size="stage" />);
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

    // Prowl 32x24 preset still renders 4-frame inline SVG run gait and normalizes arcade -> kittens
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
    expect(prowlFig).toHaveAttribute('data-pack-engine', 'preset-svg');
    const prowlSvg = prowlFig.querySelector('[data-slot="pack-pixel-sprite"]');
    expect(prowlSvg).toHaveAttribute('viewBox', '0 0 32 24');
    expect(prowlSvg).toHaveAttribute('data-frame-count', '4');

    rerender(<PackPoseFigure name="alpha" state="working" pixelPreset="arcade" size="sm" />);
    expect(screen.getByTestId('pack-pose-figure')).toHaveAttribute('data-pack-preset', 'kittens');
  });
});
