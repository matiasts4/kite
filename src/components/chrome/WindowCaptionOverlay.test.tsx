import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../lib/ipc', () => ({
  windowControls: {
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    startDragging: vi.fn().mockResolvedValue(undefined),
  },
}));

import { windowControls } from '../../lib/ipc';
import { WindowCaptionOverlay } from './WindowCaptionOverlay';
import { SidebarTopChrome, CollapsedSidebarChrome } from './SidebarTopChrome';
import { useWindowDragHandlers } from './useWindowDragHandlers';

describe('WindowCaptionOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(windowControls.isMaximized).mockResolvedValue(false);
  });

  it('renders native caption controls on Windows and invokes windowControls actions', async () => {
    const user = userEvent.setup();
    const { container } = render(<WindowCaptionOverlay platform="windows" />);

    expect(screen.getByTestId('window-caption-overlay')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Window controls' })).toBeInTheDocument();
    expect(container.querySelectorAll('.window-controls svg.lucide')).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(windowControls.minimize).toHaveBeenCalledTimes(1);

    vi.mocked(windowControls.isMaximized).mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(windowControls.toggleMaximize).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(windowControls.close).toHaveBeenCalledTimes(1);
  });

  it('renders native caption controls on Linux and syncs initial maximized state', async () => {
    vi.mocked(windowControls.isMaximized).mockResolvedValue(true);
    render(<WindowCaptionOverlay platform="linux" />);

    expect(screen.getByTestId('window-caption-overlay')).toHaveAttribute(
      'data-platform',
      'linux',
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    });
  });

  it('returns null on macOS without querying window maximized state', () => {
    const { container } = render(<WindowCaptionOverlay platform="macos" />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('window-caption-overlay')).not.toBeInTheDocument();
    expect(windowControls.isMaximized).not.toHaveBeenCalled();
  });
});

describe('SidebarTopChrome & CollapsedSidebarChrome', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders Kite mark, title, and toggles sidebar in SidebarTopChrome', async () => {
    const user = userEvent.setup();
    const onToggleSidebar = vi.fn();

    render(
      <SidebarTopChrome
        platform="windows"
        sidebarVisible={true}
        onToggleSidebar={onToggleSidebar}
      />,
    );

    expect(screen.getByTestId('sidebar-top-chrome')).toBeInTheDocument();
    expect(screen.getByText('Kite')).toBeInTheDocument();
    expect(screen.queryByTestId('macos-traffic-light-spacer')).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: 'Hide sidebar' });
    expect(toggle).toHaveAttribute('data-rail-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    await user.click(toggle);
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  });

  it('renders 80px macOS traffic-light spacer when platform is macos', () => {
    render(
      <SidebarTopChrome
        platform="macos"
        sidebarVisible={true}
        onToggleSidebar={vi.fn()}
      />,
    );

    expect(screen.getByTestId('macos-traffic-light-spacer')).toBeInTheDocument();
  });

  it('renders CollapsedSidebarChrome and reopens sidebar on click', async () => {
    const user = userEvent.setup();
    const onToggleSidebar = vi.fn();

    render(
      <CollapsedSidebarChrome
        platform="macos"
        onToggleSidebar={onToggleSidebar}
      />,
    );

    expect(screen.getByTestId('collapsed-sidebar-chrome')).toBeInTheDocument();
    expect(screen.getByTestId('macos-traffic-light-spacer')).toBeInTheDocument();

    const showBtn = screen.getByRole('button', { name: 'Show sidebar' });
    expect(showBtn).toHaveAttribute('data-rail-toggle');
    expect(showBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(showBtn);
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  });
});

describe('useWindowDragHandlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function DragHarness() {
    const handlers = useWindowDragHandlers();
    return (
      <div
        data-testid="drag-bar"
        data-tauri-drag-region
        onMouseDown={handlers.onMouseDown}
        onDoubleClick={handlers.onDoubleClick}
      >
        <span data-testid="drag-label" data-tauri-drag-region>
          Draggable
        </span>
        <button type="button" data-testid="interactive-btn">
          Button
        </button>
        <div role="tab" data-testid="interactive-tab">
          Tab
        </div>
        <div data-no-drag data-testid="no-drag-zone">
          No Drag
        </div>
      </div>
    );
  }

  it('starts dragging on left mouse down and toggles maximize on double click', () => {
    render(<DragHarness />);

    const label = screen.getByTestId('drag-label');
    fireEvent.mouseDown(label, { buttons: 1 });
    expect(windowControls.startDragging).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(label, { buttons: 2 });
    expect(windowControls.startDragging).toHaveBeenCalledTimes(1);

    fireEvent.doubleClick(label);
    expect(windowControls.toggleMaximize).toHaveBeenCalledTimes(1);
  });

  it('ignores interactive controls inside the drag region', () => {
    render(<DragHarness />);

    for (const testId of ['interactive-btn', 'interactive-tab', 'no-drag-zone']) {
      const el = screen.getByTestId(testId);
      fireEvent.mouseDown(el, { buttons: 1 });
      fireEvent.doubleClick(el);
    }

    expect(windowControls.startDragging).not.toHaveBeenCalled();
    expect(windowControls.toggleMaximize).not.toHaveBeenCalled();
  });

  it('skips startDragging on detail=2 mousedown and defers to native Tauri drag.js inside Tauri runtime', () => {
    render(<DragHarness />);
    const label = screen.getByTestId('drag-label');

    // Second mousedown of a double-click must never start a window drag.
    fireEvent.mouseDown(label, { buttons: 1, detail: 2 });
    expect(windowControls.startDragging).not.toHaveBeenCalled();

    // Inside Tauri runtime, native drag.js owns [data-tauri-drag-region] so React must not double-invoke.
    const prevInternals = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: vi.fn() };
    try {
      fireEvent.mouseDown(label, { buttons: 1, detail: 1 });
      fireEvent.doubleClick(label);
    } finally {
      if (prevInternals === undefined) {
        delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      } else {
        (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = prevInternals;
      }
    }

    expect(windowControls.startDragging).not.toHaveBeenCalled();
    expect(windowControls.toggleMaximize).not.toHaveBeenCalled();
  });

  it('marks SidebarTopChrome and CollapsedSidebarChrome with deep drag regions', () => {
    const onToggleSidebar = vi.fn();
    const { rerender } = render(
      <SidebarTopChrome platform="windows" sidebarVisible onToggleSidebar={onToggleSidebar} />,
    );
    expect(screen.getByTestId('sidebar-top-chrome')).toHaveAttribute(
      'data-tauri-drag-region',
      'deep',
    );

    rerender(
      <CollapsedSidebarChrome platform="windows" onToggleSidebar={onToggleSidebar} />,
    );
    expect(screen.getByTestId('collapsed-sidebar-chrome')).toHaveAttribute(
      'data-tauri-drag-region',
      'deep',
    );
  });
});
