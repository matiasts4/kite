import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { BottomDrawerHost } from './BottomDrawerHost';
import {
  getDockScopeState,
  openBottomDrawerTab,
  resetDockScopeStoreForTest,
  setBottomDrawerVisibility,
} from './dockScopeStore';
import { openPanelInRegion, toggleRegionDock } from '../../lib/panels/panelCommands';
import {
  getLayoutResizeOverrides,
  resetLayoutPreferencesForTests,
} from '../../lib/templates/layoutPreferences';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';

const releaseTerminalMock = vi.fn();
const closeBrowserScopeSurfacesMock = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock('../views/terminal/terminalSessionRegistry', () => ({
  releaseTerminal: (...args: unknown[]) => releaseTerminalMock(...args),
}));
vi.mock('../views/browser/browserSurfaceRegistry', () => ({
  closeBrowserScopeSurfaces: (...args: unknown[]) => closeBrowserScopeSurfacesMock(...args),
}));
vi.mock('../views/BrowserView', () => ({
  BrowserView: () => <div data-testid="mock-bottom-browser">Bottom Browser</div>,
}));

vi.mock('../views/diffs/DiffsView', () => ({
  DiffsView: () => <div data-testid="mock-bottom-diffs">Bottom Diffs</div>,
}));
vi.mock('../views/FilesView', () => ({
  FilesView: () => <div data-testid="mock-bottom-files">Bottom Files</div>,
}));
vi.mock('../views/TicketsView', () => ({
  TicketsView: () => <div data-testid="mock-bottom-tasks">Bottom Tasks</div>,
}));
vi.mock('../views/panels/OddTrackerPanel', () => ({
  OddTrackerPanel: () => <div data-testid="mock-bottom-odd">Bottom ODD Tracker</div>,
}));
vi.mock('../views/subagents/SubagentInspectorView', () => ({
  SubagentInspectorView: () => <div data-testid="mock-bottom-agents">Bottom Agents</div>,
}));
vi.mock('../views/DockTerminalView', () => ({
  DockTerminalView: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="mock-bottom-terminal" data-session-id={sessionId}>
      Bottom Terminal
    </div>
  ),
}));

describe('BottomDrawerHost', () => {
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    localStorage.clear();
    resetDockScopeStoreForTest();
    resetLayoutPreferencesForTests();
    releaseTerminalMock.mockClear();
    closeBrowserScopeSurfacesMock.mockClear();
    Object.defineProperty(window, 'innerHeight', {
      value: 840,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerHeight', {
      value: originalInnerHeight,
      configurable: true,
      writable: true,
    });
  });

  it('stays hidden when closed, and opens via openPanelInRegion(..., "bottom-drawer")', async () => {
    render(
      <BottomDrawerHost
        scopeKey="code"
        workspaceId="ws-1"
        activeLayoutId="code-cockpit"
        seededHeightPx={200}
      />
    );

    expect(screen.queryByTestId('bottom-drawer-host')).toBeNull();

    act(() => {
      const res = openPanelInRegion('diffs', 'bottom-drawer', { source: 'test' });
      expect(res.ok).toBe(true);
    });

    const host = screen.getByTestId('bottom-drawer-host');
    expect(host).toHaveAttribute('data-bottom-drawer-state', 'open');
    expect(await screen.findByTestId('mock-bottom-diffs')).toBeInTheDocument();
  });

  it('renders peek-strip with panel chips and expands on chip click or expand button', async () => {
    openBottomDrawerTab('code', 'diffs', { activate: true, openDrawer: false });
    openBottomDrawerTab('code', 'odd-tracker', { activate: false, openDrawer: false });
    setBottomDrawerVisibility('code', 'peek-strip');

    render(
      <BottomDrawerHost
        scopeKey="code"
        workspaceId="ws-1"
        activeLayoutId="threads-inbox"
        seededHeightPx={220}
      />
    );

    const host = screen.getByTestId('bottom-drawer-host');
    expect(host).toHaveAttribute('data-bottom-drawer-state', 'peek-strip');
    expect(screen.queryByTestId('bottom-drawer-body')).toBeNull();

    // Clicking ODD Tracker chip expands drawer and activates ODD Tracker
    fireEvent.click(screen.getByRole('tab', { name: /ODD Tracker/i }));
    expect(host).toHaveAttribute('data-bottom-drawer-state', 'open');
    expect(await screen.findByTestId('mock-bottom-odd')).toBeInTheDocument();

    // Collapse back to peek strip
    fireEvent.click(screen.getByRole('button', { name: 'Collapse to peek strip' }));
    expect(host).toHaveAttribute('data-bottom-drawer-state', 'peek-strip');

    // Expand button reopens
    fireEvent.click(screen.getByRole('button', { name: 'Expand bottom drawer' }));
    expect(host).toHaveAttribute('data-bottom-drawer-state', 'open');

    // Close button hides completely
    fireEvent.click(screen.getByRole('button', { name: 'Close bottom drawer' }));
    expect(screen.queryByTestId('bottom-drawer-host')).toBeNull();
  });

  it('resizes via ns-resize grip, persists per-layout override, and resets to layout seed on double-click', async () => {
    openBottomDrawerTab('code', 'diffs', { activate: true, openDrawer: true });

    render(
      <BottomDrawerHost
        scopeKey="code"
        workspaceId="ws-1"
        activeLayoutId="plans-workspace"
        seededHeightPx={256}
      />
    );

    const grip = screen.getByTestId('bottom-drawer-grip');
    expect(grip).toBeInTheDocument();

    // Drag upward by 60px -> height grows from 220 -> 280
    const { isTerminalDividerDragging } = await import('../../lib/terminalViewport');
    expect(isTerminalDividerDragging()).toBe(false);
    fireEvent.pointerDown(grip, { button: 0, clientY: 600, pointerId: 1 });
    expect(isTerminalDividerDragging()).toBe(true);
    fireEvent.pointerMove(window, { clientY: 540 });
    fireEvent.pointerUp(window);
    expect(isTerminalDividerDragging()).toBe(false);

    expect(getDockScopeState('code').bottomDrawerHeightPx).toBe(280);
    expect(getLayoutResizeOverrides('plans-workspace').bottomDrawerHeightPx).toBe(280);

    // Double-click grip resets override and snaps back to seededHeightPx (256)
    fireEvent.doubleClick(grip);
    expect(getLayoutResizeOverrides('plans-workspace').bottomDrawerHeightPx).toBeUndefined();
    expect(getDockScopeState('code').bottomDrawerHeightPx).toBe(256);
  });

  it('releases terminal PTY on bottom terminal tab close and allows closing agents tab in bottom drawer', async () => {
    openBottomDrawerTab('code', 'terminal', { activate: true, openDrawer: true });
    openBottomDrawerTab('code', 'agents', { activate: false, openDrawer: true });

    render(
      <BottomDrawerHost
        scopeKey="code"
        workspaceId="ws-1"
        activeLayoutId="focus-studio"
      />
    );

    const termEl = await screen.findByTestId('mock-bottom-terminal');
    const sessionId = termEl.getAttribute('data-session-id');
    expect(sessionId).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close bottom Terminal' }));
    expect(releaseTerminalMock).toHaveBeenCalledWith(sessionId);

    // Agents tab is now active and closable in bottom-drawer (not pinned here)
    expect(await screen.findByTestId('mock-bottom-agents')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close bottom Agents' }));
    expect(getDockScopeState('code').bottomDrawerTabs).toHaveLength(0);
    expect(screen.queryByTestId('bottom-drawer-host')).toBeNull();
  });

  it('auto-folds open drawer to peek-strip on compact <=720px viewport height and allows explicit expand', async () => {
    Object.defineProperty(window, 'innerHeight', {
      value: 680,
      configurable: true,
      writable: true,
    });

    openBottomDrawerTab('code', 'tasks', { activate: true, openDrawer: true });

    render(
      <BottomDrawerHost
        scopeKey="code"
        workspaceId="ws-1"
        activeLayoutId="code-cockpit"
        seededHeightPx={200}
      />
    );

    const host = screen.getByTestId('bottom-drawer-host');
    expect(host).toHaveAttribute('data-bottom-drawer-state', 'peek-strip');

    // Explicit click on expand opens it even at 680px height
    fireEvent.click(screen.getByRole('button', { name: 'Expand bottom drawer' }));
    expect(host).toHaveAttribute('data-bottom-drawer-state', 'open');
    expect(host).toHaveAttribute('data-user-expanded', 'true');
    expect(await screen.findByTestId('mock-bottom-tasks')).toBeInTheDocument();

    // toggleRegionDock('bottom-drawer', { visible: false }) closes it cleanly
    act(() => {
      toggleRegionDock('bottom-drawer', { visible: false });
    });
    expect(screen.queryByTestId('bottom-drawer-host')).toBeNull();
  });

  it('switches BottomDrawerHost labels live between English and Spanish', async () => {
    resetAppLocaleForTests('en');
    try {
      openBottomDrawerTab('code', 'files', { activate: true, openDrawer: true });
      render(
        <BottomDrawerHost
          scopeKey="code"
          workspaceId="ws-1"
          activeLayoutId="focus-studio"
        />
      );

      expect(screen.getByRole('region', { name: 'Bottom drawer' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Close bottom Files' })).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByRole('region', { name: 'Panel inferior' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cerrar Archivos inferior' })).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });

  it('closes native browser surfaces immediately when closing a bottom drawer browser tab', async () => {
    openBottomDrawerTab('code', 'browser', { activate: true, openDrawer: true });

    render(
      <BottomDrawerHost
        scopeKey="code"
        workspaceId="ws-1"
        activeLayoutId="focus-studio"
      />
    );

    expect(await screen.findByTestId('mock-bottom-browser')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close bottom Browser' }));
    expect(closeBrowserScopeSurfacesMock).toHaveBeenCalledWith('ws-1', 'code', {
      preserveActiveAgents: true,
    });
  });
});
