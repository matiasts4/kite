import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  FLOAT_MIN_HEIGHT,
  FLOAT_MIN_WIDTH,
  FloatingTerminalDrawer,
  clampFloatRect,
  type FloatingTerminalTab,
} from './FloatingTerminalDrawer';
import {
  FLOATING_TERMINAL_TOGGLE_EVENT,
  FloatingTerminalHost,
} from './FloatingTerminalHost';

const releaseTerminalMock = vi.fn();

vi.mock('../views/terminal/terminalSessionRegistry', () => ({
  releaseTerminal: (sessionId: string) => releaseTerminalMock(sessionId),
}));

vi.mock('../views/TerminalView', () => ({
  TerminalView: ({
    paneId,
    workspaceId,
    chrome,
    compact,
    isFocused,
  }: {
    paneId?: string;
    workspaceId?: string | null;
    chrome?: string;
    compact?: boolean;
    isFocused?: boolean;
  }) => (
    <div
      data-testid={`mock-terminal-${paneId}`}
      data-session-id={`sess-${paneId}`}
      data-workspace-id={workspaceId ?? ''}
      data-chrome={chrome ?? ''}
      data-compact={compact ? 'true' : 'false'}
      data-focused={isFocused ? 'true' : 'false'}
    >
      {`TERM:${paneId}`}
    </div>
  ),
}));

describe('FloatingTerminalDrawer', () => {
  const sampleTabs: FloatingTerminalTab[] = [
    { id: 't1', title: 'Shell 1', cwd: '/repo/kite', sessionId: 's1' },
    { id: 't2', title: 'Shell 2', cwd: '/repo/canto-ui', sessionId: 's2' },
  ];

  beforeEach(() => {
    releaseTerminalMock.mockClear();
  });

  it('clamps floating window size and position inside viewport bounds', () => {
    const clampedMin = clampFloatRect(
      { left: -40, top: -20, width: 200, height: 100 },
      { width: 1280, height: 800 },
    );
    expect(clampedMin.width).toBe(FLOAT_MIN_WIDTH);
    expect(clampedMin.height).toBe(FLOAT_MIN_HEIGHT);
    expect(clampedMin.left).toBe(12);
    expect(clampedMin.top).toBe(12);

    const clampedMax = clampFloatRect(
      { left: 1100, top: 700, width: 1600, height: 1200 },
      { width: 1280, height: 800 },
    );
    expect(clampedMax.width).toBe(1256);
    expect(clampedMax.height).toBe(750);
    expect(clampedMax.left).toBe(12);
    expect(clampedMax.top).toBe(12);
  });

  it('ignores Ctrl+Alt+Meta+A and supports maximize/restore', () => {
    render(
      <FloatingTerminalDrawer
        tabs={sampleTabs}
        activeTabId="t1"
        defaultOpen={false}
        onSelectTab={vi.fn()}
        renderPane={(tab) => <div data-testid={`pane-${tab.id}`}>{tab.id}</div>}
      />,
    );

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true, metaKey: true });
    expect(screen.queryByRole('region', { name: 'Floating terminal drawer' })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    const drawer = screen.getByRole('region', { name: 'Floating terminal drawer' });
    expect(drawer).toHaveAttribute('data-maximized', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'Maximize floating terminal' }));
    expect(drawer).toHaveAttribute('data-maximized', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Restore floating terminal size' }));
    expect(drawer).toHaveAttribute('data-maximized', 'false');
  });

  it('drags by header grab lane and resizes from corner handles', () => {
    render(
      <FloatingTerminalDrawer
        tabs={sampleTabs}
        activeTabId="t1"
        defaultOpen
        onSelectTab={vi.fn()}
        renderPane={(tab) => <div data-testid={`pane-${tab.id}`}>{tab.id}</div>}
      />,
    );

    const drawer = screen.getByRole('region', { name: 'Floating terminal drawer' });
    const header = drawer.querySelector('[data-drag-handle="true"]') as HTMLElement;
    fireEvent.pointerDown(header, { button: 0, clientX: 600, clientY: 360 });
    fireEvent.pointerMove(window, { clientX: 520, clientY: 300 });
    fireEvent.pointerUp(window);
    expect(drawer.style.left).not.toBe('');
    expect(drawer.style.top).not.toBe('');

    const beforeWidth = parseFloat(drawer.style.width);
    const nwHandle = screen.getByRole('button', { name: 'Resize floating terminal from top left' });
    fireEvent.pointerDown(nwHandle, { button: 0, clientX: parseFloat(drawer.style.left), clientY: parseFloat(drawer.style.top) });
    fireEvent.pointerMove(window, { clientX: parseFloat(drawer.style.left) - 40, clientY: parseFloat(drawer.style.top) - 20 });
    fireEvent.pointerUp(window);
    expect(parseFloat(drawer.style.width)).toBeGreaterThanOrEqual(beforeWidth);
  });

  it('preserves mounted pane state when keepMountedWhenClosed is enabled', () => {
    const StatefulPane = ({ id }: { id: string }) => {
      const [count, setCount] = useState(0);
      return (
        <button type="button" data-testid={`state-${id}`} onClick={() => setCount((c) => c + 1)}>
          {`count:${count}`}
        </button>
      );
    };

    const { container, rerender } = render(
      <FloatingTerminalDrawer
        tabs={sampleTabs}
        activeTabId="t1"
        open={false}
        keepMountedWhenClosed
        onSelectTab={vi.fn()}
        renderPane={(tab) => <StatefulPane id={tab.id} />}
      />,
    );

    expect(container.querySelector('[data-testid="state-t1"]')).toBeNull();

    rerender(
      <FloatingTerminalDrawer
        tabs={sampleTabs}
        activeTabId="t1"
        open
        keepMountedWhenClosed
        onSelectTab={vi.fn()}
        renderPane={(tab) => <StatefulPane id={tab.id} />}
      />,
    );

    fireEvent.click(screen.getByTestId('state-t1'));
    expect(screen.getByTestId('state-t1')).toHaveTextContent('count:1');

    // Minimize keeps pane mounted and hidden
    fireEvent.click(screen.getByRole('button', { name: 'Minimize floating terminal' }));
    const hiddenWhileMin = container.querySelector('[data-testid="state-t1"]');
    expect(hiddenWhileMin).toHaveTextContent('count:1');

    // Close keeps pane mounted with aria-hidden="true" and inert
    rerender(
      <FloatingTerminalDrawer
        tabs={sampleTabs}
        activeTabId="t1"
        open={false}
        keepMountedWhenClosed
        onSelectTab={vi.fn()}
        renderPane={(tab) => <StatefulPane id={tab.id} />}
      />,
    );
    const aside = container.querySelector('aside') as HTMLElement & { inert?: boolean };
    expect(aside).toHaveAttribute('aria-hidden', 'true');
    expect(aside.inert).toBe(true);
    expect(container.querySelector('[data-testid="state-t1"]')).toHaveTextContent('count:1');
  });
});

describe('FloatingTerminalHost', () => {
  beforeEach(() => {
    releaseTerminalMock.mockClear();
  });

  it('lazily creates first tab on toggle event, handles Ctrl+Alt+A once, and reports open state', () => {
    const onOpenChange = vi.fn();
    const { container } = render(
      <FloatingTerminalHost workspaceId="ws-kite" onOpenChange={onOpenChange} />,
    );

    // No PTY spawned before first open
    expect(container.querySelector('[data-testid^="mock-terminal-"]')).toBeNull();

    act(() => {
      window.dispatchEvent(new Event(FLOATING_TERMINAL_TOGGLE_EVENT));
    });

    const term1 = screen.getByTestId('mock-terminal-floating-term-1');
    expect(term1).toHaveAttribute('data-workspace-id', 'ws-kite');
    expect(term1).toHaveAttribute('data-chrome', 'pane');
    expect(term1).toHaveAttribute('data-compact', 'true');
    expect(term1).toHaveAttribute('data-focused', 'true');
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    // Ctrl+Alt+A ignores meta/shift modifiers
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true, metaKey: true });
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true, shiftKey: true });
    expect(onOpenChange).toHaveBeenCalledTimes(1);

    // Ctrl+Alt+A toggles closed without double-firing
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    // TerminalView stays mounted and unfocused while closed
    const preserved = container.querySelector('[data-testid="mock-terminal-floating-term-1"]');
    expect(preserved).not.toBeNull();
    expect(preserved).toHaveAttribute('data-focused', 'false');
  });

  it('adds, switches, docks, and closes tabs with PTY release', () => {
    const onOpenChange = vi.fn();
    const onDockToCenter = vi.fn();
    render(
      <FloatingTerminalHost
        workspaceId="ws-kite"
        onOpenChange={onOpenChange}
        onDockToCenter={onDockToCenter}
      />,
    );

    act(() => {
      window.dispatchEvent(new Event(FLOATING_TERMINAL_TOGGLE_EVENT));
    });

    fireEvent.click(screen.getByRole('button', { name: 'New floating terminal tab' }));
    expect(screen.getByRole('tab', { name: 'Terminal 2' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('mock-terminal-floating-term-2')).toHaveAttribute('data-focused', 'true');
    expect(screen.getByTestId('mock-terminal-floating-term-1')).toHaveAttribute('data-focused', 'false');

    fireEvent.click(screen.getByRole('tab', { name: 'Terminal 1' }));
    expect(screen.getByTestId('mock-terminal-floating-term-1')).toHaveAttribute('data-focused', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Dock to Center' }));
    expect(onDockToCenter).toHaveBeenCalledWith({ id: 'floating-term-1', title: 'Terminal 1' });

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 2' }));
    expect(releaseTerminalMock).toHaveBeenCalledWith('sess-floating-term-2');

    // Minimize then Ctrl+Alt+A restores instead of closing
    fireEvent.click(screen.getByRole('button', { name: 'Minimize floating terminal' }));
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(screen.getByRole('region', { name: 'Floating terminal drawer' })).toHaveAttribute(
      'data-minimized',
      'false',
    );

    // Closing last tab releases PTY and closes drawer
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }));
    expect(releaseTerminalMock).toHaveBeenCalledWith('sess-floating-term-1');
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});
