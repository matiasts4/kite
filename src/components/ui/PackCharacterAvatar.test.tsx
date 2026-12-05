import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PackCharacterAvatar, PackPoseFigure } from './PackCharacterAvatar';

describe('PackCharacterAvatar & PackPoseFigure', () => {
  it('renders bust medallion with archetype metadata, state ring, and optional archetype pill', () => {
    render(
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
    expect(avatar).toHaveAttribute('data-pack-state', 'working');
    expect(screen.getByTestId('pack-archetype-pill')).toHaveTextContent('Sentinel');
    const img = avatar.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/assets/pack/busts/a4-sentinel-review.png');
  });

  it('renders full-body PackPoseFigure with static fallback in jsdom and alert pose on failures', () => {
    const { rerender } = render(
      <PackPoseFigure name="tracker" state="working" animated size="sm" showCaption />,
    );
    const fig = screen.getByTestId('pack-pose-figure');
    expect(fig).toHaveAttribute('data-pack-archetype', 'tracker');
    expect(fig).toHaveAttribute('data-pack-pose', 'tracker-stride');
    expect(fig).toHaveAttribute('data-pack-variant', 'floating');
    expect(fig).toHaveAttribute('data-pack-gait', 'run');
    expect(screen.getByText('Tracking')).toBeInTheDocument();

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
    expect(screen.getByText('Alert')).toBeInTheDocument();
  });
});
