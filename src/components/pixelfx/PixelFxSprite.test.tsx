import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PixelFxSprite } from './PixelFxSprite';
import {
  PixelFxArgosStage,
  PixelFxPackStage,
  mapArgosStateToPixelFx,
  mapPackStateToPixelFx,
} from './PixelFxCharacterStage';
import {
  KITE_PIXELFX_MANIFEST,
  KITE_PIXELFX_TOTAL_BYTES,
} from '../../lib/pixelfx/kitePixelFxManifest.generated';
import {
  KITE_CHARACTERS_V2_MANIFEST,
  KITE_CHARACTERS_V2_TOTAL_BYTES,
} from '../../lib/pixelfx/kiteCharactersManifest.generated';

describe('Kite PixelFX + Pack V2 40x40 3/4 Character Engine', () => {
  it('keeps total baked 12-fps FX + 36 animated 40x40 Pack V2 character strips under 220 KB combined', () => {
    expect(Object.keys(KITE_PIXELFX_MANIFEST)).toHaveLength(9);
    expect(Object.keys(KITE_CHARACTERS_V2_MANIFEST)).toHaveLength(6);
    expect(KITE_CHARACTERS_V2_TOTAL_BYTES).toBeGreaterThan(20_000);
    expect(KITE_CHARACTERS_V2_TOTAL_BYTES).toBeLessThan(80_000);
    expect(KITE_PIXELFX_TOTAL_BYTES + KITE_CHARACTERS_V2_TOTAL_BYTES).toBeLessThan(220_000);

    for (const states of Object.values(KITE_CHARACTERS_V2_MANIFEST)) {
      expect(Object.keys(states)).toHaveLength(6);
      for (const entry of Object.values(states)) {
        expect(entry.width).toBe(40);
        expect(entry.height).toBe(40);
        expect(entry.frames).toBe(8);
        expect(entry.src).toMatch(/^\/assets\/pixelfx\/chars\/.+\.png$/);
      }
    }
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

  it('defaults to 40x40 3/4 Pack V2 characters wrapped inside back and front PixelFX depth layers', () => {
    render(<PixelFxArgosStage state="speaking" budgetMode="balanced" />);
    expect(screen.getByTestId('pixelfx-argos-stage').getAttribute('data-char-engine')).toBe('v2-sculpted');
    expect(screen.getByTestId('pixelfx-char-v2-coordinator')).toBeInTheDocument();
    expect(screen.getByTestId('pixelfx-argos-speaking-back')).toBeInTheDocument();
    expect(screen.getByTestId('pixelfx-argos-speaking-front')).toBeInTheDocument();

    render(<PixelFxPackStage archetype="sentinel" state="needs_you" overrideFxId={null} budgetMode="balanced" />);
    expect(screen.getByTestId('pixelfx-pack-stage-sentinel')).toBeInTheDocument();
    expect(screen.getByTestId('pixelfx-char-v2-sentinel')).toBeInTheDocument();
    expect(screen.getByTestId('pixelfx-pack-alert-back')).toBeInTheDocument();
    expect(screen.getByTestId('pixelfx-pack-alert-front')).toBeInTheDocument();
  });

  it('maps every Argos and Pack state cleanly without collapsing retired into active FX', () => {
    expect(mapArgosStateToPixelFx('thinking').fxId).toBe('argos-thinking');
    expect(mapArgosStateToPixelFx('error').fxId).toBe('pack-glitch');
    expect(mapPackStateToPixelFx('done').fxId).toBe('pack-complete');
    expect(mapPackStateToPixelFx('retired').fxId).toBeNull();
  });
});
