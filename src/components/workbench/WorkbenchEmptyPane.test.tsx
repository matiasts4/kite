import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkbenchEmptyPane } from './WorkbenchEmptyPane';
import type { ShellOption } from './workbenchUiTypes';

const SAMPLE_THREADS = [
  {
    id: 'thread-auth',
    title: 'Fix OAuth redirect flow',
    provider: 'claude-code',
    workspaceName: 'kite-web',
    status: 'running',
  },
  {
    id: 'thread-docs',
    title: 'Write release notes draft',
    provider: 'antigravity',
    workspaceName: 'docs',
    status: 'idle',
  },
];

const CUSTOM_SHELLS: ShellOption[] = [
  { id: 'powershell', label: 'PowerShell', description: 'Windows PowerShell', command: 'pwsh' },
  { id: 'bash', label: 'Bash', description: 'GNU Bash shell', command: 'bash' },
];

describe('WorkbenchEmptyPane', () => {
  it('focuses the launcher input when "/" is pressed on the pane', () => {
    render(<WorkbenchEmptyPane onLaunch={vi.fn()} recentThreads={SAMPLE_THREADS} />);

    const pane = screen.getByTestId('workbench-empty-pane');
    const input = screen.getByTestId('empty-pane-launcher-input');

    expect(input).not.toHaveFocus();
    fireEvent.keyDown(pane, { key: '/' });
    expect(input).toHaveFocus();
  });

  it('filters both quick launch surfaces and recent threads live and clears on Escape', async () => {
    const user = userEvent.setup();
    render(<WorkbenchEmptyPane onLaunch={vi.fn()} recentThreads={SAMPLE_THREADS} />);

    const input = screen.getByTestId('empty-pane-launcher-input');
    await user.type(input, 'oauth');

    expect(screen.queryByTestId('empty-pane-launch-editor')).not.toBeInTheDocument();
    expect(screen.getByTestId('empty-pane-thread-thread-auth')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-pane-thread-thread-docs')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(input).toHaveValue('');
    expect(screen.getByTestId('empty-pane-launch-editor')).toBeInTheDocument();
    expect(screen.getByTestId('empty-pane-thread-thread-docs')).toBeInTheDocument();
  });

  it('launches specific shell pills via onLaunchTerminal and falls back to onLaunch', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    const onLaunchTerminal = vi.fn();

    const { unmount } = render(
      <WorkbenchEmptyPane
        onLaunch={onLaunch}
        shells={CUSTOM_SHELLS}
        onLaunchTerminal={onLaunchTerminal}
      />,
    );

    await user.click(screen.getByTestId('empty-pane-shell-bash'));
    expect(onLaunchTerminal).toHaveBeenCalledWith(CUSTOM_SHELLS[1]);
    expect(onLaunch).not.toHaveBeenCalled();

    unmount();

    const fallbackLaunch = vi.fn();
    render(<WorkbenchEmptyPane onLaunch={fallbackLaunch} />);
    await user.click(screen.getByTestId('empty-pane-shell-powershell'));
    expect(fallbackLaunch).toHaveBeenCalledWith('terminal', 'powershell');
  });

  it('detects URL queries, highlights Browser, and launches it on Enter', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();

    render(<WorkbenchEmptyPane onLaunch={onLaunch} recentThreads={SAMPLE_THREADS} />);

    const input = screen.getByTestId('empty-pane-launcher-input');
    await user.type(input, 'localhost:5173');

    const browserCard = screen.getByTestId('empty-pane-launch-browser');
    expect(browserCard).toHaveAttribute('data-url-detected', 'true');
    expect(screen.getByTestId('empty-pane-url-badge')).toBeInTheDocument();

    await user.keyboard('{Enter}');
    expect(onLaunch).toHaveBeenCalledWith('browser', 'http://localhost:5173');
  });

  it('supports ArrowDown/ArrowUp/Enter keyboard selection across surfaces and recent threads', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    const onSelectThread = vi.fn();

    render(
      <WorkbenchEmptyPane
        onLaunch={onLaunch}
        onSelectThread={onSelectThread}
        recentThreads={SAMPLE_THREADS}
      />,
    );

    const input = screen.getByTestId('empty-pane-launcher-input');
    await user.type(input, 'release');

    expect(screen.getByTestId('empty-pane-thread-thread-docs')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('{Enter}');
    expect(onSelectThread).toHaveBeenCalledWith('thread-docs');

    await user.clear(input);
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(screen.getByTestId('empty-pane-thread-thread-auth')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('empty-pane-thread-thread-docs')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('{ArrowUp}');
    expect(screen.getByTestId('empty-pane-thread-thread-auth')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('{Enter}');
    expect(onSelectThread).toHaveBeenLastCalledWith('thread-auth');
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it('renders close button and triggers onClosePane', async () => {
    const user = userEvent.setup();
    const onClosePane = vi.fn();

    render(<WorkbenchEmptyPane onLaunch={vi.fn()} onClosePane={onClosePane} />);
    await user.click(screen.getByTestId('empty-pane-close'));
    expect(onClosePane).toHaveBeenCalledTimes(1);
  });

  it('renders a symmetrical 2x2 quick-launch order with full-width Terminal bar underneath', () => {
    render(<WorkbenchEmptyPane onLaunch={vi.fn()} />);

    const launchButtons = [
      screen.getByTestId('empty-pane-launch-thread'),
      screen.getByTestId('empty-pane-launch-editor'),
      screen.getByTestId('empty-pane-launch-diff'),
      screen.getByTestId('empty-pane-launch-browser'),
      screen.getByTestId('empty-pane-launch-terminal'),
    ];
    for (let i = 0; i < launchButtons.length - 1; i += 1) {
      expect(
        launchButtons[i].compareDocumentPosition(launchButtons[i + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(screen.getByText('Start a fresh chat')).toBeInTheDocument();
    expect(screen.getByText('Review working changes')).toBeInTheDocument();
  });

  it('caps unfiltered recent threads at 6 while keeping older threads searchable', async () => {
    const user = userEvent.setup();
    const manyThreads = Array.from({ length: 9 }, (_, i) => ({
      id: `thread-${i + 1}`,
      title: i === 8 ? 'Hidden needle thread' : `Recent conversation ${i + 1}`,
      provider: 'antigravity',
      status: 'idle',
    }));

    render(<WorkbenchEmptyPane onLaunch={vi.fn()} recentThreads={manyThreads} />);

    expect(screen.getAllByRole('option')).toHaveLength(6);
    expect(screen.queryByTestId('empty-pane-thread-thread-9')).not.toBeInTheDocument();

    const input = screen.getByTestId('empty-pane-launcher-input');
    await user.type(input, 'needle');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByTestId('empty-pane-thread-thread-9')).toBeInTheDocument();
  });
});
