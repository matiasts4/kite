import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PackCharacterAvatar, PackPoseFigure } from './PackCharacterAvatar';

describe('PackCharacterAvatar & PackPoseFigure', () => {
  it('renders cached SVG Pixel Pack medallion with archetype metadata, 6-state fidelity, and optional archetype pill', () => {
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
    expect(avatar).toHaveAttribute('data-pack-pixel-archetype', 'sentinel');
    expect(avatar).toHaveAttribute('data-pack-state', 'working');
    expect(avatar).toHaveAttribute('data-pack-pixel-state', 'working');
    expect(avatar).toHaveAttribute('data-pack-render', 'pixel');
    expect(avatar).toHaveAttribute('data-pack-preset', 'pack');
    expect(screen.getByTestId('pack-archetype-pill')).toHaveTextContent('Sentinel');

    const img = avatar.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(img?.getAttribute('src')).not.toContain('/assets/pack/');
  });

  it('renders inline crisp-edge Pixel Pack PackPoseFigure on a spotlight pedestal with zero canvas or PNG requests', () => {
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
    expect(fig).toHaveAttribute('data-pack-pixel-state', 'working');
    expect(fig).toHaveAttribute('data-pack-animated', 'true');
    expect(fig.querySelector('canvas')).toBeNull();
    expect(fig.querySelector('img')).toBeNull();
    expect(fig.querySelector('[data-slot="pack-pixel-sprite"]')).toHaveAttribute('shape-rendering', 'crispEdges');
    expect(fig.querySelector('[data-slot="pack-pixel-eyes"]')).toHaveAttribute('data-expression', 'working');
    expect(screen.getByText('Tracking')).toBeInTheDocument();

    // Verify sanitized <defs> gradient IDs (React 19 safe)
    const defsIds = Array.from(fig.querySelectorAll('defs [id]')).map((el) => el.getAttribute('id') ?? '');
    expect(defsIds.length).toBe(3);
    for (const id of defsIds) {
      expect(id).toMatch(/^kite-pack-(glow|top|rim)-[a-zA-Z0-9_-]+$/);
    }

    // Done state renders happy eyes + completion badge
    rerender(<PackPoseFigure name="tracker" state="done" size="md" showCaption />);
    const doneFig = screen.getByTestId('pack-pose-figure');
    expect(doneFig).toHaveAttribute('data-pack-pixel-state', 'done');
    expect(doneFig.querySelector('[data-slot="pack-pixel-eyes"]')).toHaveAttribute('data-expression', 'done');
    expect(doneFig.querySelector('[data-slot="pack-pixel-badge"]')).toHaveAttribute('data-badge-state', 'done');

    // Needs-you state renders distinct ! badge rather than collapsing into issue
    rerender(<PackPoseFigure name="scout" state="needs_you" animated size="stage" />);
    const needsFig = screen.getByTestId('pack-pose-figure');
    expect(needsFig).toHaveAttribute('data-pack-pixel-archetype', 'arctic');
    expect(needsFig).toHaveAttribute('data-pack-pixel-state', 'needs_you');
    expect(needsFig.querySelector('[data-slot="pack-pixel-badge"]')).toHaveAttribute('data-badge-state', 'needs_you');

    // Failure state renders alert pose + issue pixel expression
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
    expect(framedFig.querySelector('[data-slot="pack-pixel-badge"]')).toHaveAttribute('data-badge-state', 'issue');
    expect(screen.getByText('Alert')).toBeInTheDocument();
  });
});
