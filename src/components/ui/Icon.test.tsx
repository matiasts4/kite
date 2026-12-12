import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IconPackProvider } from '@canto-ui/icons';
import {
  Blocks,
  Bug,
  Check,
  CheckCircle2,
  Folder,
  FolderGit2,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  Icon,
  ICON_SIZES,
  ICON_REGISTRY,
  ICON_PACK_PROFILES,
  resolveActiveIconPack,
  resolveCantoIconPack,
  resolveIconStrokeWidth,
} from './Icon';
import { PlusIcon as SidebarPlusIcon, PinIcon as SidebarPinIcon } from '../sidebar/sidebarIcons';
import { TerminalGlyph as DockTerminalGlyph } from '../dockIcons';
import { SplitVerticalIcon as CodeSplitVerticalIcon } from '../code/codeIcons';
import { BotIcon as AgentBotIcon, SpinnerIcon as AgentSpinnerIcon } from '../views/agents/agentIcons';

describe('Icon UI primitive', () => {
  afterEach(() => {
    delete document.documentElement.dataset.iconPack;
  });

  it('renders preset and numeric sizes with default resting strokeWidth and static Canto fast-path', () => {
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
    expect(svgs[0]).toHaveAttribute('stroke-width', '1.8');
    expect(svgs[0]).toHaveAttribute('aria-hidden', 'true');
    expect(svgs[0]).toHaveAttribute('data-canto-icon', 'sparkles');
    expect(svgs[0]).toHaveAttribute('data-icon-pack', 'solid');
    expect(svgs[0]).toHaveAttribute('data-animated', 'false');

    expect(svgs[1]).toHaveAttribute('width', '18');
    expect(svgs[1]).toHaveAttribute('height', '18');
    expect(svgs[1]).toHaveAttribute('stroke-width', '2');
    expect(svgs[1]).toHaveAttribute('data-canto-icon', 'folder-tree');
  });

  it('exposes accessible label when label prop is provided', () => {
    render(<Icon icon={Sparkles} size="md" label="Agent suggestion" />);
    const img = screen.getByRole('img', { name: 'Agent suggestion' });
    expect(img).toBeInTheDocument();
    expect(img).not.toHaveAttribute('aria-hidden');
  });

  it('resolves semantic icon names from ICON_REGISTRY and maps to @canto-ui/icons', () => {
    const { container } = render(
      <>
        <Icon name="files" size="sm" />
        <Icon name="diffs" size="md" active />
        <Icon name="settings" size="sm" />
      </>
    );

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(3);

    // Unmapped 'files' (Folder) falls back cleanly to Lucide
    expect(svgs[0]).toHaveAttribute('data-icon-name', 'files');
    expect(svgs[0]).not.toHaveAttribute('data-canto-icon');
    expect(svgs[0]).toHaveAttribute('width', String(ICON_SIZES.sm));

    // Mapped 'diffs' and 'settings' render via @canto-ui/icons Sculpted Solid static SVG (<mask>)
    expect(svgs[1]).toHaveAttribute('data-icon-name', 'diffs');
    expect(svgs[1]).toHaveAttribute('data-canto-icon', 'diff-split');
    expect(svgs[1]).toHaveAttribute('data-icon-pack', 'solid');
    expect(svgs[1]).toHaveAttribute('data-animated', 'false');
    expect(svgs[1]).toHaveAttribute('stroke-width', '2');

    expect(svgs[2]).toHaveAttribute('data-icon-name', 'settings');
    expect(svgs[2]).toHaveAttribute('data-canto-icon', 'settings');
    expect(svgs[2]).toHaveAttribute('data-icon-pack', 'solid');
    expect(svgs[2].querySelector('mask')).not.toBeNull();
    expect(svgs[2].querySelector('linearGradient')).toBeNull();

    expect(ICON_REGISTRY.dashboard).toBeDefined();
    expect(ICON_REGISTRY.subagents).toBeDefined();
    expect(ICON_REGISTRY['voice-transcript']).toBeDefined();
  });

  it('renders mapped icons with Sculpted Solid (<mask>) default and explicit Bulk Glass (<linearGradient>)', () => {
    const { container, rerender } = render(
      <>
        <Icon name="settings" />
        <Icon icon={Settings} />
        <Icon icon={Terminal} />
        <Icon name="diffs" />
      </>
    );

    const solidSvgs = container.querySelectorAll('svg');
    expect(solidSvgs).toHaveLength(4);
    solidSvgs.forEach((svg) => {
      expect(svg).toHaveAttribute('data-canto-icon');
      expect(svg).toHaveAttribute('data-icon-pack', 'solid');
      expect(svg).toHaveAttribute('data-animated', 'false');
      expect(svg.querySelector('mask')).not.toBeNull();
      expect(svg.querySelector('linearGradient')).toBeNull();
    });

    expect(solidSvgs[0]).toHaveAttribute('data-canto-icon', 'settings');
    expect(solidSvgs[1]).toHaveAttribute('data-canto-icon', 'settings');
    expect(solidSvgs[2]).toHaveAttribute('data-canto-icon', 'terminal');
    expect(solidSvgs[3]).toHaveAttribute('data-canto-icon', 'diff-split');

    rerender(
      <>
        <Icon name="settings" packId="bulk" />
        <Icon icon={Settings} packId="bulk" />
        <Icon icon={Terminal} packId="bulk" />
        <Icon name="diffs" packId="bulk" />
      </>
    );

    const bulkSvgs = container.querySelectorAll('svg');
    expect(bulkSvgs).toHaveLength(4);
    bulkSvgs.forEach((svg) => {
      expect(svg).toHaveAttribute('data-icon-pack', 'bulk');
      expect(svg).toHaveAttribute('data-animated', 'false');
      expect(svg.querySelector('linearGradient')).not.toBeNull();
    });
  });

  it('keeps micro-chrome icons (close/plus/check/chevron/refresh) as crisp Lucide strokes while preserving CheckCircle2', () => {
    const { container } = render(
      <>
        <Icon name="close" />
        <Icon icon={X} />
        <Icon name="plus" />
        <Icon icon={Plus} />
        <Icon name="check" />
        <Icon icon={Check} />
        <Icon name="chevron-right" />
        <Icon icon={RefreshCw} />
        <Icon icon={CheckCircle2} />
      </>
    );

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(9);
    for (let i = 0; i < 8; i += 1) {
      expect(svgs[i]).not.toHaveAttribute('data-canto-icon');
    }
    expect(svgs[8]).toHaveAttribute('data-canto-icon', 'check');
    expect(svgs[8]).toHaveAttribute('data-icon-pack', 'solid');
  });

  it('resolves legacy and Canto pack IDs via resolveCantoIconPack and document dataset.iconPack', () => {
    expect(resolveCantoIconPack()).toBe('solid');
    expect(resolveCantoIconPack('lucide-default')).toBe('solid');
    expect(resolveCantoIconPack('thin-editorial')).toBe('solid');
    expect(resolveCantoIconPack('rounded')).toBe('solid');
    expect(resolveCantoIconPack('bold-geometric')).toBe('solid');
    expect(resolveCantoIconPack('solid')).toBe('solid');
    expect(resolveCantoIconPack('bulk')).toBe('bulk');
    expect(resolveCantoIconPack('duotone-mass')).toBe('bulk');

    document.documentElement.dataset.iconPack = 'bulk';
    expect(resolveActiveIconPack()).toBe('bulk');
    expect(resolveCantoIconPack()).toBe('bulk');

    const { container, rerender } = render(<Icon icon={Terminal} />);
    expect(container.querySelector('svg')).toHaveAttribute('data-icon-pack', 'bulk');
    expect(container.querySelector('svg linearGradient')).not.toBeNull();

    delete document.documentElement.dataset.iconPack;
    rerender(
      <IconPackProvider pack="bulk">
        <Icon name="settings" />
      </IconPackProvider>
    );
    expect(container.querySelector('svg')).toHaveAttribute('data-icon-pack', 'bulk');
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
    // Unmapped Lucide fallback preserves legacy data-icon-pack attribute
    expect(svgs[0]).toHaveAttribute('data-icon-pack', 'thin-editorial');
    expect(svgs[0]).toHaveAttribute(
      'stroke-width',
      String(ICON_PACK_PROFILES['thin-editorial'].restingStrokeWidth)
    );
    // Mapped Canto icon maps bold-geometric -> solid while honoring active strokeWidth
    expect(svgs[1]).toHaveAttribute('data-canto-icon', 'list-todo');
    expect(svgs[1]).toHaveAttribute('data-icon-pack', 'solid');
    expect(svgs[1]).toHaveAttribute(
      'stroke-width',
      String(ICON_PACK_PROFILES['bold-geometric'].activeStrokeWidth)
    );
    expect(svgs[2]).toHaveAttribute('stroke-width', '2.5');
  });

  it('falls back cleanly for unmapped Lucide icons without crashing', () => {
    const { container } = render(
      <>
        <Icon icon={Bug} />
        <Icon icon={Folder} />
        <Icon icon={Blocks} />
        <Icon name="mcp-app" />
      </>
    );

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(4);
    svgs.forEach((svg) => {
      expect(svg).not.toHaveAttribute('data-canto-icon');
      expect(svg).toHaveAttribute('data-icon-pack', 'lucide-default');
    });
  });

  it('routes domain icon wrappers (sidebar, dock, code, agents) through @canto-ui/icons with bumped sizes', () => {
    const { container } = render(
      <>
        <SidebarPlusIcon />
        <SidebarPinIcon filled />
        <DockTerminalGlyph />
        <CodeSplitVerticalIcon />
        <AgentBotIcon />
        <AgentSpinnerIcon />
      </>
    );

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(6);

    expect(svgs[0]).not.toHaveAttribute('data-canto-icon');
    expect(svgs[0]).toHaveAttribute('width', '15');
    expect(svgs[0]).toHaveClass('lucide', 'lucide-plus');

    expect(svgs[1]).toHaveAttribute('data-canto-icon', 'pin-tack');
    expect(svgs[1]).toHaveAttribute('data-icon-pack', 'solid');
    expect(svgs[1]).toHaveAttribute('width', '13');

    expect(svgs[2]).toHaveAttribute('data-canto-icon', 'terminal');
    expect(svgs[2]).toHaveAttribute('width', '14');

    expect(svgs[3]).toHaveAttribute('data-canto-icon', 'split-columns');
    expect(svgs[3]).toHaveAttribute('width', '15');

    expect(svgs[4]).toHaveAttribute('data-canto-icon', 'pack-crest');
    expect(svgs[4]).toHaveAttribute('width', '40');

    expect(svgs[5]).toHaveAttribute('data-canto-icon', 'loader');
    expect(svgs[5]).toHaveAttribute('data-animated', 'false');
    expect(svgs[5]).toHaveClass('animate-spin');
  });
});
