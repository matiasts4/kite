import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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
import { CenterShellHeader } from './CenterShellHeader';

describe('CenterShellHeader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders breadcrumb title, custom slot children, and trailing dock toggle only', async () => {
    const user = userEvent.setup();
    const onToggleOperator = vi.fn();
    const onOpenNotifications = vi.fn();
    const onToggleDock = vi.fn();

    render(
      <CenterShellHeader
        activeViewTitle="Kite Workspace"
        platform="windows"
        operatorVisible={true}
        onToggleOperator={onToggleOperator}
        unreadCount={4}
        onOpenNotifications={onOpenNotifications}
        dockVisible={false}
        dockPosition="right"
        showDockToggle={true}
        onToggleDock={onToggleDock}
      >
        <div role="tab" data-testid="future-tab">
          Session 1
        </div>
      </CenterShellHeader>,
    );

    expect(screen.getByTestId('center-shell-header')).toBeInTheDocument();
    expect(screen.getByTestId('center-shell-breadcrumb')).toHaveTextContent(
      'Kite Workspace',
    );
    expect(screen.getByTestId('future-tab')).toBeInTheDocument();

    expect(screen.queryByTestId('operator-toggle')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Notifications/i }),
    ).not.toBeInTheDocument();

    const dockBtn = screen.getByTestId('side-panel-toggle');
    expect(dockBtn).toHaveAttribute('aria-label', 'Side panel');
    expect(dockBtn).toHaveAttribute('aria-pressed', 'false');
    expect(dockBtn).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+B');
    await user.click(dockBtn);
    expect(onToggleDock).toHaveBeenCalledTimes(1);
  });

  it('omits RightDock toggle and trailing container when showDockToggle is false', () => {
    const { container } = render(
      <CenterShellHeader
        platform="macos"
        unreadCount={14}
        showDockToggle={false}
        onToggleDock={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('side-panel-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('operator-toggle')).not.toBeInTheDocument();
    expect(
      container.querySelector('.center-shell-header__trailing'),
    ).not.toBeInTheDocument();
  });

  it('adapts dock toggle label for bottom dock position', () => {
    render(
      <CenterShellHeader
        platform="macos"
        dockPosition="bottom"
        dockVisible={true}
        showDockToggle={true}
        onToggleDock={vi.fn()}
      />,
    );

    const dockBtn = screen.getByTestId('side-panel-toggle');
    expect(dockBtn).toHaveAttribute('aria-label', 'Bottom panel');
    expect(dockBtn).toHaveAttribute('data-dock-position', 'bottom');
    expect(dockBtn).toHaveAttribute('aria-pressed', 'true');
    expect(dockBtn).toHaveAttribute('aria-keyshortcuts', 'Meta+Shift+B');
  });

  it('drags on header background and ignores clicks inside trailing dock toggle', () => {
    render(
      <CenterShellHeader
        activeViewTitle="Threads"
        onToggleOperator={vi.fn()}
        onOpenNotifications={vi.fn()}
        onToggleDock={vi.fn()}
      />,
    );

    const header = screen.getByTestId('center-shell-header');
    fireEvent.mouseDown(header, { buttons: 1 });
    expect(windowControls.startDragging).toHaveBeenCalledTimes(1);

    fireEvent.doubleClick(header);
    expect(windowControls.toggleMaximize).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(screen.getByTestId('side-panel-toggle'), { buttons: 1 });
    expect(windowControls.startDragging).toHaveBeenCalledTimes(1);
  });
});
