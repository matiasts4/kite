import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TerminalContextMenu, clampMenuPosition } from './TerminalContextMenu';
import { QuickCommandsPopover } from './QuickCommandsPopover';
import { FloatingTerminalDrawer, type FloatingTerminalTab } from './FloatingTerminalDrawer';
import {
  addQuickCommand,
  createDefaultQuickCommandsState,
  type QuickCommand,
} from '../../lib/terminalUx/quickCommandsStore';

const SAMPLE_COMMANDS: QuickCommand[] = [
  {
    id: 'cmd-1',
    title: 'Run Tests',
    body: 'npm test',
    kind: 'command',
    scope: 'global',
    tags: ['test'],
    executeOnRun: true,
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: 'cmd-2',
    title: 'Explain Failure',
    body: 'Explain the failure above.',
    kind: 'prompt',
    scope: 'global',
    tags: ['agent'],
    executeOnRun: false,
    createdAt: 2,
    updatedAt: 2,
  },
];

describe('TerminalContextMenu', () => {
  it('clamps menu coordinates within viewport bounds', () => {
    expect(clampMenuPosition({ x: 1200, y: 700 }, { width: 240, height: 300 }, { width: 1280, height: 720 })).toEqual({
      x: 1032,
      y: 412,
    });
    expect(clampMenuPosition({ x: -20, y: -10 }, { width: 240, height: 300 }, { width: 1280, height: 720 })).toEqual({
      x: 8,
      y: 8,
    });
  });

  it('disables selection/session actions when absent and emits markdown for context actions', () => {
    const onCopyContext = vi.fn();
    const onAddSelectionToChat = vi.fn();
    const onContinueInChat = vi.fn();
    const onCopySessionId = vi.fn();
    const onResetTerminal = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <TerminalContextMenu
        open
        position={{ x: 40, y: 40 }}
        onCopy={vi.fn()}
        onPaste={vi.fn()}
        onCopyContext={onCopyContext}
        onAddSelectionToChat={onAddSelectionToChat}
        onContinueInChat={onContinueInChat}
        onCopySessionId={onCopySessionId}
        onResetTerminal={onResetTerminal}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('menuitem', { name: 'Copy' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'Copy Context' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'Add Selection to Chat' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'Copy Session ID' })).toBeDisabled();

    rerender(
      <TerminalContextMenu
        open
        position={{ x: 40, y: 40 }}
        sessionId="term-99"
        cwd="/workspace/kite"
        selectedText={'\u001b[31mBOOM\u001b[0m'}
        quickCommands={SAMPLE_COMMANDS}
        onCopy={vi.fn()}
        onPaste={vi.fn()}
        onCopyContext={onCopyContext}
        onAddSelectionToChat={onAddSelectionToChat}
        onContinueInChat={onContinueInChat}
        onCopySessionId={onCopySessionId}
        onResetTerminal={onResetTerminal}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Context' }));
    expect(onCopyContext).toHaveBeenCalledTimes(1);
    expect(onCopyContext.mock.calls[0][0]).toContain('BOOM');
    expect(onCopyContext.mock.calls[0][0]).not.toContain('\u001b[');
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Add Selection to Chat' }));
    expect(onAddSelectionToChat).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Session ID' }));
    expect(onCopySessionId).toHaveBeenCalledWith('term-99');

    fireEvent.click(screen.getByRole('menuitem', { name: 'Continue in Chat' }));
    expect(onContinueInChat).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'term-99', cwd: '/workspace/kite' }),
    );

    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset Terminal' }));
    expect(onResetTerminal).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard navigation into Quick Commands submenu and Escape close', () => {
    const onRunQuickCommand = vi.fn();
    const onClose = vi.fn();

    render(
      <TerminalContextMenu
        open
        position={{ x: 40, y: 40 }}
        selectedText="ok"
        quickCommands={SAMPLE_COMMANDS}
        onCopy={vi.fn()}
        onPaste={vi.fn()}
        onRunQuickCommand={onRunQuickCommand}
        onClose={onClose}
      />,
    );

    const menu = screen.getByRole('menu', { name: 'Terminal context menu' });
    // Navigate to Quick Commands (index 5)
    for (let i = 0; i < 5; i += 1) {
      fireEvent.keyDown(menu, { key: 'ArrowDown' });
    }
    fireEvent.keyDown(menu, { key: 'ArrowRight' });

    expect(screen.getByRole('menu', { name: 'Quick commands submenu' })).toBeInTheDocument();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });

    expect(onRunQuickCommand).toHaveBeenCalledWith(SAMPLE_COMMANDS[1]);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('QuickCommandsPopover', () => {
  it('switches tabs, filters commands, validates form, and supports Add/Run/Edit/Delete', () => {
    const baseState = addQuickCommand(createDefaultQuickCommandsState(), {
      title: 'Workspace Build',
      body: 'pnpm build',
      scope: 'workspace',
      workspaceId: 'ws-kite',
    }).state;

    const onRunCommand = vi.fn();
    const onClose = vi.fn();

    render(
      <QuickCommandsPopover
        open
        workspaceId="ws-kite"
        initialState={baseState}
        onRunCommand={onRunCommand}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search quick commands' }), {
      target: { value: 'Git Status' },
    });
    expect(screen.getByText('Git Status')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run Git Status' }));
    expect(onRunCommand).toHaveBeenCalledWith(expect.objectContaining({ title: 'Git Status' }));

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search quick commands' }), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Workspace' }));
    expect(screen.getByText('Workspace Build')).toBeInTheDocument();

    // Add validation error then valid create
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/title is required/i);

    fireEvent.change(screen.getByRole('textbox', { name: 'Command title' }), {
      target: { value: 'Check Types' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Command body' }), {
      target: { value: 'npx tsc --noEmit' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByText('Check Types')).toBeInTheDocument();

    // Edit
    fireEvent.click(screen.getByRole('button', { name: 'Edit Check Types' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Command title' }), {
      target: { value: 'Type Check' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(screen.getByText('Type Check')).toBeInTheDocument();

    // Delete
    fireEvent.click(screen.getByRole('button', { name: 'Delete Type Check' }));
    expect(screen.queryByText('Type Check')).not.toBeInTheDocument();

    // Escape closes popover when draft is closed
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Quick Commands' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows workspace selection hint when no workspaceId is active', () => {
    render(
      <QuickCommandsPopover
        open
        workspaceId={null}
        initialState={createDefaultQuickCommandsState()}
        onRunCommand={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Workspace' }));
    expect(screen.getByText(/Select a workspace/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
  });
});

describe('FloatingTerminalDrawer', () => {
  const tabs: FloatingTerminalTab[] = [
    { id: 't1', title: 'Shell 1', cwd: '/repo/kite', sessionId: 's1' },
    { id: 't2', title: 'Shell 2', cwd: '/repo/canto-ui', sessionId: 's2' },
  ];

  it('toggles via Ctrl+Alt+A and supports tabs, CWD badge, dock, minimize, and close', () => {
    const onSelectTab = vi.fn();
    const onNewTab = vi.fn();
    const onCloseTab = vi.fn();
    const onDockToCenter = vi.fn();

    render(
      <FloatingTerminalDrawer
        tabs={tabs}
        activeTabId="t1"
        defaultOpen={false}
        onSelectTab={onSelectTab}
        onNewTab={onNewTab}
        onCloseTab={onCloseTab}
        onDockToCenter={onDockToCenter}
        renderPane={(tab) => <div data-testid="pty-pane">{`PTY:${tab.id}`}</div>}
      />,
    );

    expect(screen.queryByRole('region', { name: 'Floating terminal drawer' })).not.toBeInTheDocument();

    // Open with Ctrl+Alt+A
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(screen.getByRole('region', { name: 'Floating terminal drawer' })).toBeInTheDocument();
    expect(screen.getByTestId('pty-pane')).toHaveTextContent('PTY:t1');
    expect(screen.getByLabelText('Current working directory')).toHaveTextContent('/repo/kite');

    fireEvent.click(screen.getByRole('tab', { name: 'Shell 2' }));
    expect(onSelectTab).toHaveBeenCalledWith('t2');

    fireEvent.click(screen.getByRole('button', { name: 'New floating terminal tab' }));
    expect(onNewTab).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close Shell 2' }));
    expect(onCloseTab).toHaveBeenCalledWith('t2');

    fireEvent.click(screen.getByRole('button', { name: 'Dock to Center' }));
    expect(onDockToCenter).toHaveBeenCalledWith(tabs[0]);

    // Minimize hides PTY slot; Ctrl+Alt+A restores it
    fireEvent.click(screen.getByRole('button', { name: 'Minimize floating terminal' }));
    expect(screen.queryByTestId('pty-pane')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true, altKey: true });
    expect(screen.getByTestId('pty-pane')).toHaveTextContent('PTY:t1');

    // Close hides drawer
    fireEvent.click(screen.getByRole('button', { name: 'Close floating terminal' }));
    expect(screen.queryByRole('region', { name: 'Floating terminal drawer' })).not.toBeInTheDocument();
  });
});
