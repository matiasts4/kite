import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_SHELL_OPTIONS,
  detectUrlQuery,
  filterCreateMenuEntries,
} from './createMenuCatalog';
import { WorkbenchCreateMenu } from './WorkbenchCreateMenu';
import { WorkbenchDropOverlay } from './WorkbenchDropOverlay';
import { WorkbenchEmptyPane } from './WorkbenchEmptyPane';
import { WorkbenchSplitResizer } from './WorkbenchSplitResizer';
import { WorkbenchTabStrip } from './WorkbenchTabStrip';
import type { WorkbenchTabView } from './workbenchUiTypes';

const SAMPLE_TABS: WorkbenchTabView[] = [
  { id: 't-unpinned', kind: 'editor', title: 'notes.md', preview: true, dirty: true },
  { id: 't-pinned', kind: 'thread', title: 'Main Agent', pinned: true },
  { id: 't-term', kind: 'terminal', title: 'PowerShell', closable: false },
];

describe('createMenuCatalog', () => {
  it('detects URLs, localhost addresses, and domains while ignoring code files', () => {
    expect(detectUrlQuery('https://kite.dev/docs')).toBe('https://kite.dev/docs');
    expect(detectUrlQuery('http://localhost:5173')).toBe('http://localhost:5173');
    expect(detectUrlQuery('localhost:3000/app')).toBe('http://localhost:3000/app');
    expect(detectUrlQuery('example.com')).toBe('https://example.com');
    expect(detectUrlQuery('index.ts')).toBeNull();
    expect(detectUrlQuery('./src/main.tsx')).toBeNull();
    expect(detectUrlQuery('README.md')).toBeNull();
    expect(detectUrlQuery('open terminal')).toBeNull();
  });

  it('filters actions, shells, open tabs, recent files, and quick commands', () => {
    const urlResults = filterCreateMenuEntries({ query: 'localhost:4173' });
    expect(urlResults[0]).toMatchObject({
      category: 'url',
      kind: 'browser',
      url: 'http://localhost:4173',
    });

    const wslResults = filterCreateMenuEntries({ query: 'wsl' });
    expect(wslResults.some((item) => item.category === 'shell' && item.shell === 'wsl')).toBe(
      true,
    );

    const mixedResults = filterCreateMenuEntries({
      query: 'notes',
      openTabs: SAMPLE_TABS,
      recentFiles: ['src/notes/plan.md'],
    });
    expect(mixedResults.some((item) => item.category === 'open-tab' && item.tabId === 't-unpinned')).toBe(true);
    expect(mixedResults.some((item) => item.category === 'file' && item.path === 'src/notes/plan.md')).toBe(true);
  });
});

describe('WorkbenchCreateMenu', () => {
  it('renders default actions and Quick Commands when open, and closes on Escape', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <WorkbenchCreateMenu
        open={true}
        onClose={onClose}
        onSelectAction={vi.fn()}
      />,
    );

    expect(screen.getByTestId('workbench-create-menu')).toBeInTheDocument();
    expect(screen.getByText('Terminal')).toBeInTheDocument();
    expect(screen.getByText('Agent Thread')).toBeInTheDocument();
    expect(screen.getByText('Code / Markdown File')).toBeInTheDocument();
    expect(screen.getByText('Diffs')).toBeInTheDocument();
    expect(screen.getByText('Embedded Browser')).toBeInTheDocument();
    expect(screen.getByText('Quick Commands')).toBeInTheDocument();
    expect(screen.getByText('Split Right')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard ArrowDown/ArrowUp/Enter navigation and URL browser detection', async () => {
    const onSelectAction = vi.fn();
    const onOpenUrl = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <WorkbenchCreateMenu
        open={true}
        onClose={onClose}
        onSelectAction={onSelectAction}
        onOpenUrl={onOpenUrl}
      />,
    );

    // Move down from Terminal (index 0) to Agent Thread (index 1) and press Enter
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onSelectAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'create:thread', kind: 'thread' }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-open and test URL detection -> Enter opens URL in browser
    rerender(
      <WorkbenchCreateMenu
        open={false}
        onClose={onClose}
        onSelectAction={onSelectAction}
        onOpenUrl={onOpenUrl}
      />,
    );
    rerender(
      <WorkbenchCreateMenu
        open={true}
        onClose={onClose}
        onSelectAction={onSelectAction}
        onOpenUrl={onOpenUrl}
      />,
    );

    const input = screen.getByTestId('create-menu-input');
    await user.type(input, 'localhost:3000{Enter}');
    expect(onOpenUrl).toHaveBeenCalledWith('http://localhost:3000');
  });

  it('opens the shell submenu, lists all shells, backs out on Escape, and selects a shell', async () => {
    const onSelectShell = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <WorkbenchCreateMenu
        open={true}
        onClose={onClose}
        onSelectAction={vi.fn()}
        onSelectShell={onSelectShell}
      />,
    );

    // Enter on Terminal opens shell submenu
    await user.keyboard('{Enter}');
    const menu = screen.getByTestId('workbench-create-menu');
    expect(menu).toHaveAttribute('data-submenu', 'shell');

    for (const shell of DEFAULT_SHELL_OPTIONS) {
      expect(screen.getByText(shell.label)).toBeInTheDocument();
    }

    // Escape from submenu returns to root instead of closing
    await user.keyboard('{Escape}');
    expect(menu).toHaveAttribute('data-submenu', 'root');
    expect(onClose).not.toHaveBeenCalled();

    // Open submenu with ArrowRight and pick WSL
    await user.keyboard('{ArrowRight}');
    expect(menu).toHaveAttribute('data-submenu', 'shell');
    await user.click(screen.getByTestId('create-menu-item-shell:wsl'));
    expect(onSelectShell).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'wsl', label: 'WSL' }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lists and searches existing conversations under Add Conversation (excluding already-open threads) and invokes onSelectThread', async () => {
    const onSelectThread = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <WorkbenchCreateMenu
        open={true}
        onClose={onClose}
        onSelectAction={vi.fn()}
        onSelectThread={onSelectThread}
        openTabs={[{ id: 'tab-thread-t-open', kind: 'thread', title: 'Already Open' }]}
        recentThreads={[
          { id: 't-open', title: 'Already Open', workspaceName: 'kite', provider: 'claude' },
          { id: 't-auth', title: 'Refactor Auth Flow', workspaceName: 'kite', provider: 'codex' },
        ]}
      />,
    );

    expect(screen.getByText('Add Conversation')).toBeInTheDocument();
    expect(screen.queryByTestId('create-menu-item-thread:t-open')).not.toBeInTheDocument();
    expect(screen.getByTestId('create-menu-item-thread:t-auth')).toBeInTheDocument();

    const input = screen.getByTestId('create-menu-input');
    await user.type(input, 'refactor auth{Enter}');
    expect(onSelectThread).toHaveBeenCalledWith('t-auth');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('WorkbenchTabStrip', () => {
  it('partitions pinned tabs first with divider, shows italic preview and dirty dot', () => {
    render(
      <WorkbenchTabStrip
        tabs={SAMPLE_TABS}
        activeTabId="t-unpinned"
        paneId="pane-1"
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onTogglePin={vi.fn()}
      />,
    );

    const pinnedGroup = screen.getByTestId('workbench-pinned-partition');
    const unpinnedGroup = screen.getByTestId('workbench-unpinned-partition');
    expect(within(pinnedGroup).getByTestId('workbench-tab-t-pinned')).toBeInTheDocument();
    expect(screen.getByTestId('workbench-pin-divider')).toBeInTheDocument();

    const previewTab = within(unpinnedGroup).getByTestId('workbench-tab-t-unpinned');
    expect(previewTab).toHaveAttribute('data-preview', 'true');
    expect(previewTab).toHaveAttribute('data-dirty', 'true');
    expect(previewTab).toHaveAttribute('data-workbench-drag-source', 'tab');
    expect(previewTab).toHaveAttribute('draggable', 'true');
    expect(screen.getByTestId('tab-dirty-dot-t-unpinned')).toBeInTheDocument();

    // Non-closable tab hides close button
    expect(screen.queryByTestId('tab-close-t-term')).not.toBeInTheDocument();
  });

  it('handles select, pin, close, preview promote, create, split, and window drag handlers', async () => {
    const user = userEvent.setup();
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();
    const onTogglePin = vi.fn();
    const onPromotePreview = vi.fn();
    const onOpenCreateMenu = vi.fn();
    const onSplitRight = vi.fn();
    const onSplitDown = vi.fn();
    const dragMouseDown = vi.fn();
    const dragDoubleClick = vi.fn();

    render(
      <WorkbenchTabStrip
        tabs={SAMPLE_TABS}
        activeTabId="t-unpinned"
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onTogglePin={onTogglePin}
        onPromotePreview={onPromotePreview}
        onOpenCreateMenu={onOpenCreateMenu}
        onSplitRight={onSplitRight}
        onSplitDown={onSplitDown}
        dragRegionHandlers={{ onMouseDown: dragMouseDown, onDoubleClick: dragDoubleClick }}
      />,
    );

    const previewTrigger = screen.getByRole('tab', { name: 'notes.md' });
    await user.dblClick(previewTrigger);
    expect(onPromotePreview).toHaveBeenCalledWith('t-unpinned');

    await user.click(screen.getByTestId('tab-pin-t-unpinned'));
    expect(onTogglePin).toHaveBeenCalledWith('t-unpinned');

    await user.click(screen.getByTestId('tab-close-t-unpinned'));
    expect(onCloseTab).toHaveBeenCalledWith('t-unpinned');

    await user.click(screen.getByTestId('workbench-create-menu-trigger'));
    expect(onOpenCreateMenu).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('workbench-split-right'));
    expect(onSplitRight).toHaveBeenCalledTimes(1);

    // Split down moved into the compact pane "..." overflow menu alongside Split right
    expect(screen.queryByTestId('workbench-split-down')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('workbench-pane-menu-trigger'));
    expect(screen.getByTestId('workbench-menu-split-right')).toBeInTheDocument();
    await user.click(screen.getByTestId('workbench-menu-split-down'));
    expect(onSplitDown).toHaveBeenCalledTimes(1);

    const dragSpace = screen.getByTestId('workbench-tab-strip-drag-space');
    expect(dragSpace).toHaveAttribute('data-tauri-drag-region');
    fireEvent.mouseDown(dragSpace, { buttons: 1 });
    fireEvent.doubleClick(dragSpace);
    expect(dragMouseDown).toHaveBeenCalledTimes(1);
    expect(dragDoubleClick).toHaveBeenCalledTimes(1);

    // ArrowRight cycles ordered tabs (pinned first: t-pinned -> t-unpinned -> t-term)
    fireEvent.keyDown(previewTrigger, { key: 'ArrowRight' });
    expect(onSelectTab).toHaveBeenCalledWith('t-term');
    fireEvent.keyDown(previewTrigger, { key: 'Delete' });
    expect(onCloseTab).toHaveBeenCalledTimes(2);
  });

  it('portals right-click tab context menu to document.body with clamped viewport coords while keeping pane menu inline', () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1366 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 840 });

    try {
      const { container } = render(
        <WorkbenchTabStrip
          tabs={SAMPLE_TABS}
          activeTabId="t-unpinned"
          onSelectTab={vi.fn()}
          onCloseTab={vi.fn()}
          onTogglePin={vi.fn()}
          onSplitRight={vi.fn()}
        />,
      );

      // Right-click a tab positioned in a right-hand split pane (x=950, y=24).
      fireEvent.contextMenu(screen.getByTestId('workbench-tab-t-unpinned'), {
        clientX: 950,
        clientY: 24,
      });

      const ctxMenu = screen.getByTestId('workbench-tab-context-menu');
      expect(ctxMenu.parentElement).toBe(document.body);
      expect(container.contains(ctxMenu)).toBe(false);
      expect(ctxMenu.style.position).toBe('fixed');
      expect(ctxMenu.style.left).toBe('950px');
      expect(ctxMenu.style.top).toBe('24px');

      // Right-clicking near viewport edges clamps inside 8px margins.
      fireEvent.contextMenu(screen.getByTestId('workbench-tab-t-unpinned'), {
        clientX: 1360,
        clientY: 830,
      });
      const clampedMenu = screen.getByTestId('workbench-tab-context-menu');
      expect(parseInt(clampedMenu.style.left, 10)).toBeLessThanOrEqual(1366 - 212 - 8);
      expect(parseInt(clampedMenu.style.top, 10)).toBeLessThanOrEqual(840 - 240 - 8);

      // Window resize closes floating context menu so it never drifts stranded.
      fireEvent(window, new Event('resize'));
      expect(screen.queryByTestId('workbench-tab-context-menu')).not.toBeInTheDocument();

      // Trigger-anchored pane "..." menu remains inline inside the strip wrapper.
      fireEvent.click(screen.getByTestId('workbench-pane-menu-trigger'));
      const paneMenu = screen.getByTestId('workbench-pane-menu');
      expect(container.contains(paneMenu)).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
    }
  });
});

describe('WorkbenchDropOverlay', () => {
  it('hides when activeZone is null and renders all 5 split drop zones', () => {
    const { rerender } = render(<WorkbenchDropOverlay activeZone={null} />);
    expect(screen.queryByTestId('workbench-drop-overlay')).not.toBeInTheDocument();

    for (const zone of ['left', 'right', 'top', 'bottom', 'center'] as const) {
      rerender(<WorkbenchDropOverlay activeZone={zone} />);
      expect(screen.getByTestId(`workbench-drop-preview-${zone}`)).toBeInTheDocument();
      expect(screen.getByTestId('workbench-drop-overlay')).toHaveAttribute(
        'data-drop-zone',
        zone,
      );
    }
  });
});

describe('WorkbenchSplitResizer', () => {
  it('resizes via keyboard with clamping and equalizes on double-click', () => {
    const onResize = vi.fn();
    const onEqualize = vi.fn();

    render(
      <WorkbenchSplitResizer
        direction="horizontal"
        ratio={0.5}
        minRatio={0.2}
        maxRatio={0.8}
        step={0.1}
        onResize={onResize}
        onEqualize={onEqualize}
      />,
    );

    const separator = screen.getByRole('separator');
    expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    expect(separator).toHaveAttribute('aria-valuenow', '50');

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(onResize).toHaveBeenLastCalledWith(0.6);

    fireEvent.keyDown(separator, { key: 'Home' });
    expect(onResize).toHaveBeenLastCalledWith(0.2);

    fireEvent.keyDown(separator, { key: 'End' });
    expect(onResize).toHaveBeenLastCalledWith(0.8);

    fireEvent.doubleClick(separator);
    expect(onEqualize).toHaveBeenCalledTimes(1);
  });

  it('defaults double-click equalize to 0.5 when onEqualize is omitted', () => {
    const onResize = vi.fn();
    render(
      <WorkbenchSplitResizer direction="vertical" ratio={0.35} onResize={onResize} />,
    );

    const separator = screen.getByRole('separator');
    expect(separator).toHaveAttribute('aria-orientation', 'horizontal');
    fireEvent.doubleClick(separator);
    expect(onResize).toHaveBeenCalledWith(0.5);
  });

  it('publishes browser drag state and bounds sync events during pointer dragging', async () => {
    const dragStates: boolean[] = [];
    const terminalCommands: string[] = [];
    let boundsCount = 0;
    const onDragState = (event: Event) => {
      dragStates.push(Boolean((event as CustomEvent<{ dragging?: boolean }>).detail?.dragging));
    };
    const onDragBounds = () => {
      boundsCount += 1;
    };
    const onTerminalCommand = (event: Event) => {
      const cmd = (event as CustomEvent<{ command?: string }>).detail?.command;
      if (cmd) terminalCommands.push(cmd);
    };
    window.addEventListener('kite:browser-drag-state', onDragState);
    window.addEventListener('kite:browser-drag-bounds', onDragBounds);
    window.addEventListener('kite:terminal-command', onTerminalCommand);
    const onResize = vi.fn();
    const { container } = render(
      <div style={{ width: '1000px', height: '600px' }}>
        <div data-testid="first-pane" style={{ flexGrow: 0.5 }} />
        <WorkbenchSplitResizer direction="horizontal" ratio={0.5} onResize={onResize} />
        <div data-testid="second-pane" style={{ flexGrow: 0.5 }} />
      </div>,
    );
    const parent = container.firstElementChild as HTMLElement;
    const firstPane = screen.getByTestId('first-pane');
    const secondPane = screen.getByTestId('second-pane');
    vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, x: 0, y: 0, toJSON: () => ({}),
    });
    const separator = screen.getByRole('separator');
    try {
      fireEvent.pointerDown(separator, { clientX: 500, button: 0, pointerId: 1 });
      expect(dragStates).toEqual([true]);
      expect(document.documentElement.dataset.dividerResizing).toBe('true');

      fireEvent.pointerMove(window, { clientX: 600 });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(firstPane.style.flexGrow).toBe('0.6');
      expect(secondPane.style.flexGrow).toBe('0.4');
      expect(onResize).not.toHaveBeenCalled();

      fireEvent.pointerUp(window);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(onResize).toHaveBeenCalledTimes(1);
      expect(onResize).toHaveBeenLastCalledWith(0.6);
      expect(dragStates).toEqual([true, false]);
      expect(document.documentElement.dataset.dividerResizing).toBeUndefined();
      expect(terminalCommands).not.toContain('refresh-all');
      expect(boundsCount).toBeGreaterThanOrEqual(1);
    } finally {
      window.removeEventListener('kite:browser-drag-state', onDragState);
      window.removeEventListener('kite:browser-drag-bounds', onDragBounds);
      window.removeEventListener('kite:terminal-command', onTerminalCommand);
    }
  });

  it('handles synchronous pointerdown+pointerup without stranding dragging state and flushes forceFullPresent on settle and equalize', async () => {
    const forceFullPresentEvents: boolean[] = [];
    const onDragBounds = (event: Event) => {
      const detail = (event as CustomEvent<{ forceFullPresent?: boolean }>).detail;
      if (detail?.forceFullPresent) forceFullPresentEvents.push(true);
    };
    window.addEventListener('kite:browser-drag-bounds', onDragBounds);
    const onResize = vi.fn();
    const { container } = render(
      <div>
        <div />
        <WorkbenchSplitResizer direction="horizontal" ratio={0.5} onResize={onResize} />
        <div />
      </div>,
    );
    const separator = screen.getByRole('separator');
    try {
      fireEvent.pointerDown(separator, { clientX: 500, button: 0, pointerId: 7 });
      expect(separator).toHaveAttribute('data-dragging', 'true');
      expect(container.querySelector('.workbench-resizer__drag-overlay')).toBeTruthy();

      // Immediate synchronous pointerup before any effect flush must still end drag cleanly.
      fireEvent.pointerUp(window);
      expect(separator).toHaveAttribute('data-dragging', 'false');
      expect(container.querySelector('.workbench-resizer__drag-overlay')).toBeNull();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(forceFullPresentEvents.length).toBeGreaterThanOrEqual(1);

      const countBeforeEqualize = forceFullPresentEvents.length;
      fireEvent.doubleClick(separator);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      expect(forceFullPresentEvents.length).toBeGreaterThan(countBeforeEqualize);
    } finally {
      window.removeEventListener('kite:browser-drag-bounds', onDragBounds);
    }
  });
});

describe('WorkbenchEmptyPane', () => {
  it('focuses launcher on "/", filters actions, launches via click or Enter, and closes pane', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    const onClosePane = vi.fn();

    render(<WorkbenchEmptyPane onLaunch={onLaunch} onClosePane={onClosePane} />);

    const pane = screen.getByTestId('workbench-empty-pane');
    const input = screen.getByTestId('empty-pane-launcher-input');

    fireEvent.keyDown(pane, { key: '/' });
    expect(input).toHaveFocus();

    await user.type(input, 'browser{Enter}');
    expect(onLaunch).toHaveBeenCalledWith('browser', 'browser');

    await user.clear(input);
    await user.click(screen.getByTestId('empty-pane-launch-terminal'));
    expect(onLaunch).toHaveBeenCalledWith('terminal', undefined);

    await user.click(screen.getByTestId('empty-pane-close'));
    expect(onClosePane).toHaveBeenCalledTimes(1);
  });
});
