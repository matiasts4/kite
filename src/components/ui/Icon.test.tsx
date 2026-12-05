import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Sparkles, FolderGit2 } from 'lucide-react';
import {
  Icon,
  ICON_SIZES,
  ICON_REGISTRY,
  ICON_PACK_PROFILES,
  resolveIconStrokeWidth,
} from './Icon';

describe('Icon UI primitive', () => {
  afterEach(() => {
    delete document.documentElement.dataset.iconPack;
  });

  it('renders preset and numeric sizes with default resting strokeWidth', () => {
    const { container } = render(
      <>
        <Icon icon={Sparkles} size="sm" />
        <Icon icon={FolderGit2} size={18} active />
      </>
    );

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(2);
    expect(svgs[0]).toHaveAttribute('width', String(ICON_SIZES.sm));
    expect(svgs[0]).toHaveAttribute('height', String(ICON_SIZES.sm));
    expect(svgs[0]).toHaveAttribute('stroke-width', '1.75');
    expect(svgs[0]).toHaveAttribute('aria-hidden', 'true');
    expect(svgs[0]).toHaveAttribute('data-icon-pack', 'lucide-default');

    expect(svgs[1]).toHaveAttribute('width', '18');
    expect(svgs[1]).toHaveAttribute('height', '18');
    expect(svgs[1]).toHaveAttribute('stroke-width', '2');
  });

  it('exposes accessible label when label prop is provided', () => {
    render(<Icon icon={Sparkles} size="md" label="Agent suggestion" />);
    const img = screen.getByRole('img', { name: 'Agent suggestion' });
    expect(img).toBeInTheDocument();
    expect(img).not.toHaveAttribute('aria-hidden');
  });

  it('resolves semantic icon names from ICON_REGISTRY', () => {
    const { container } = render(
      <>
        <Icon name="files" size="sm" />
        <Icon name="diffs" size="md" active />
      </>
    );

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(2);
    expect(svgs[0]).toHaveAttribute('data-icon-name', 'files');
    expect(svgs[0]).toHaveAttribute('width', String(ICON_SIZES.sm));
    expect(svgs[1]).toHaveAttribute('data-icon-name', 'diffs');
    expect(svgs[1]).toHaveAttribute('stroke-width', '2');
    expect(ICON_REGISTRY.dashboard).toBeDefined();
    expect(ICON_REGISTRY.subagents).toBeDefined();
    expect(ICON_REGISTRY['voice-transcript']).toBeDefined();
  });

  it('applies packId, document data-icon-pack, and explicit strokeWidth precedence', () => {
    expect(resolveIconStrokeWidth(false)).toBe(1.75);
    expect(resolveIconStrokeWidth(true)).toBe(2);
    expect(resolveIconStrokeWidth(false, undefined, 'thin-editorial')).toBe(
      ICON_PACK_PROFILES['thin-editorial'].restingStrokeWidth
    );
    expect(resolveIconStrokeWidth(true, undefined, 'bold-geometric')).toBe(
      ICON_PACK_PROFILES['bold-geometric'].activeStrokeWidth
    );
    expect(resolveIconStrokeWidth(false, 2.4, 'thin-editorial')).toBe(2.4);

    document.documentElement.dataset.iconPack = 'thin-editorial';
    expect(resolveIconStrokeWidth(false)).toBe(
      ICON_PACK_PROFILES['thin-editorial'].restingStrokeWidth
    );

    const { container } = render(
      <>
        <Icon name="browser" />
        <Icon name="tasks" packId="bold-geometric" active />
        <Icon icon={Sparkles} strokeWidth={2.5} packId="thin-editorial" />
      </>
    );

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(3);
    expect(svgs[0]).toHaveAttribute('data-icon-pack', 'thin-editorial');
    expect(svgs[0]).toHaveAttribute(
      'stroke-width',
      String(ICON_PACK_PROFILES['thin-editorial'].restingStrokeWidth)
    );
    expect(svgs[1]).toHaveAttribute('data-icon-pack', 'bold-geometric');
    expect(svgs[1]).toHaveAttribute(
      'stroke-width',
      String(ICON_PACK_PROFILES['bold-geometric'].activeStrokeWidth)
    );
    expect(svgs[2]).toHaveAttribute('stroke-width', '2.5');
  });
});
