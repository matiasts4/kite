import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Sparkles, FolderGit2 } from 'lucide-react';
import { Icon, ICON_SIZES } from './Icon';

describe('Icon UI primitive', () => {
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
});
