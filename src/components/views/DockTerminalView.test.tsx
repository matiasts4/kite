import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { DockTerminalView } from './DockTerminalView';

vi.mock('./TerminalView', () => ({
  TerminalView: ({
    sessionId,
    workspaceId,
    initialEngine,
    chrome,
    isFocused,
    onStatusChange,
  }: {
    sessionId?: string;
    workspaceId?: string | null;
    initialEngine?: string;
    chrome?: string;
    isFocused?: boolean;
    onStatusChange?: (status: 'idle' | 'connecting' | 'running' | 'exited' | 'terminated') => void;
  }) => (
    <div
      data-testid="mock-terminal-view"
      data-session-id={sessionId ?? ''}
      data-workspace-id={workspaceId ?? ''}
      data-engine={initialEngine ?? ''}
      data-chrome={chrome ?? ''}
      data-focused={String(Boolean(isFocused))}
    >
      <button type="button" onClick={() => onStatusChange?.('running')}>
        emit-running
      </button>
      <button type="button" onClick={() => onStatusChange?.('terminated')}>
        emit-terminated
      </button>
    </div>
  ),
}));

describe('DockTerminalView', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('mounts TerminalView in Code-mode chrome="pane" with stable sessionId, workspaceId, and engine', () => {
    render(
      <DockTerminalView
        tabId="terminal:dock-term-1"
        sessionId="dock-term-1"
        title="Terminal"
        engine="powershell"
        workspaceId="ws-main"
        workspaceName="kite"
        isFocused={true}
        onRenameTab={vi.fn()}
        onChangeEngine={vi.fn()}
        onNewTerminalTab={vi.fn()}
      />
    );

    const terminal = screen.getByTestId('mock-terminal-view');
    expect(terminal).toHaveAttribute('data-session-id', 'dock-term-1');
    expect(terminal).toHaveAttribute('data-workspace-id', 'ws-main');
    expect(terminal).toHaveAttribute('data-engine', 'powershell');
    expect(terminal).toHaveAttribute('data-chrome', 'pane');
    expect(terminal).toHaveAttribute('data-focused', 'true');
    expect(screen.getByText('Terminal')).toBeInTheDocument();
  });

  it('dispatches Code-mode kite:terminal-command events from the actions menu and supports engine switching', () => {
    const dispatched: Array<{ sessionId?: string; command?: string }> = [];
    const listener = (e: Event) => {
      dispatched.push((e as CustomEvent).detail);
    };
    window.addEventListener('kite:terminal-command', listener);

    const onChangeEngine = vi.fn();
    const onNewTerminalTab = vi.fn();

    try {
      render(
        <DockTerminalView
          tabId="terminal:dock-term-2"
          sessionId="dock-term-2"
          title="Terminal 2"
          engine="powershell"
          workspaceId="ws-main"
          workspaceName="kite"
          isFocused={true}
          onRenameTab={vi.fn()}
          onChangeEngine={onChangeEngine}
          onNewTerminalTab={onNewTerminalTab}
        />
      );

      // + button triggers new terminal tab
      fireEvent.click(screen.getByRole('button', { name: 'New terminal tab' }));
      expect(onNewTerminalTab).toHaveBeenCalledTimes(1);

      // Open actions menu -> Clear Screen
      fireEvent.click(screen.getByRole('button', { name: 'Terminal actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Clear Screen/i }));

      // Open actions menu -> Interrupt
      fireEvent.click(screen.getByRole('button', { name: 'Terminal actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Interrupt/i }));

      // Open actions menu -> Restart
      fireEvent.click(screen.getByRole('button', { name: 'Terminal actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Restart/i }));

      // Open actions menu -> Bigger Text
      fireEvent.click(screen.getByRole('button', { name: 'Terminal actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Bigger Text/i }));

      expect(dispatched).toEqual([
        { sessionId: 'dock-term-2', command: 'clear' },
        { sessionId: 'dock-term-2', command: 'interrupt' },
        { sessionId: 'dock-term-2', command: 'restart' },
        { sessionId: 'dock-term-2', command: 'font-larger' },
      ]);

      // Switch shell engine via actions menu
      fireEvent.click(screen.getByRole('button', { name: 'Terminal actions' }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: /Gentle Shell/i }));
      expect(onChangeEngine).toHaveBeenCalledWith('gentle-shell');
    } finally {
      window.removeEventListener('kite:terminal-command', listener);
    }
  });

  it('supports inline tab renaming via actions menu and refreshes terminal grid after dock resize/glide settles', () => {
    const onRenameTab = vi.fn();
    const dispatched: Array<{ sessionId?: string; command?: string }> = [];
    const listener = (e: Event) => {
      dispatched.push((e as CustomEvent).detail);
    };
    window.addEventListener('kite:terminal-command', listener);

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    try {
      const { rerender } = render(
        <DockTerminalView
          tabId="terminal:dock-term-3"
          sessionId="dock-term-3"
          title="Terminal"
          engine="powershell"
          workspaceId="ws-main"
          isFocused={true}
          isResizingOrGliding={true}
          onRenameTab={onRenameTab}
          onChangeEngine={vi.fn()}
          onNewTerminalTab={vi.fn()}
        />
      );

      // Settle resize/glide -> triggers refresh
      rerender(
        <DockTerminalView
          tabId="terminal:dock-term-3"
          sessionId="dock-term-3"
          title="Terminal"
          engine="powershell"
          workspaceId="ws-main"
          isFocused={true}
          isResizingOrGliding={false}
          onRenameTab={onRenameTab}
          onChangeEngine={vi.fn()}
          onNewTerminalTab={vi.fn()}
        />
      );

      expect(dispatched).toContainEqual({ sessionId: 'dock-term-3', command: 'refresh' });

      // Rename via menu
      fireEvent.click(screen.getByRole('button', { name: 'Terminal actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Rename/i }));
      const input = screen.getByLabelText('Terminal tab name');
      fireEvent.change(input, { target: { value: 'API Server' } });
      act(() => {
        fireEvent.submit(input.closest('form')!);
      });

      expect(onRenameTab).toHaveBeenCalledWith('API Server');
    } finally {
      rafSpy.mockRestore();
      window.removeEventListener('kite:terminal-command', listener);
    }
  });
});
