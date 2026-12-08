import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CodeWorkbenchTabBar } from './CodeWorkbenchTabBar';
import { CodeHome } from './CodeHome';
import { WorkspaceEmptyLauncher } from './WorkspaceEmptyLauncher';
import { WorkspaceNotices } from './WorkspaceNotices';
import { TerminalFindBar } from '../views/terminal/canvas/TerminalFindBar';
import { TerminalToolbar } from '../views/terminal/TerminalToolbar';
import { sanitizeWorkspaceLayout } from './workspaceUtils';
import { createLeaf, createSplit } from './treeUtils';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import type { AgentEngineDescriptor, WorkspaceTab } from './types';
import type { Workspace } from '../../types';

const sampleEngines: AgentEngineDescriptor[] = [
  {
    wireId: 'claude-code',
    displayName: 'Claude Code',
    shortDisplayName: 'Claude',
    vendor: 'Anthropic',
    installed: true,
  },
  {
    wireId: 'codex',
    displayName: 'Codex',
    shortDisplayName: 'Codex',
    vendor: 'OpenAI',
    installed: false,
  },
];

const sampleWorkspace: Workspace = {
  id: 'ws-1',
  displayName: 'kite',
  createdAtUnixMs: 1,
  lastOpenedAtUnixMs: 2,
  pinned: false,
  available: true,
};

function makeTabs(): WorkspaceTab[] {
  const leaf1 = createLeaf(
    {
      kind: 'terminal',
      sessionId: 'sess-1',
      label: 'Orion',
      engine: 'claude-code',
      runtime: { engine: 'claude-code', displayName: 'Orion', agentName: 'Orion' },
    },
    'leaf-1'
  );
  const leaf2a = createLeaf(
    { kind: 'terminal', sessionId: 'sess-2a', label: 'Terminal', engine: 'powershell' },
    'leaf-2a'
  );
  const leaf2b = createLeaf(
    { kind: 'terminal', sessionId: 'sess-2b', label: 'Nova', engine: 'codex' },
    'leaf-2b'
  );

  return [
    {
      id: 'tab-1',
      title: 'Window 1',
      root: leaf1,
      focusedLeafId: leaf1.id,
    },
    {
      id: 'tab-2',
      title: 'Ventana 2',
      root: createSplit('vertical', [leaf2a, leaf2b], [0.5, 0.5]),
      focusedLeafId: leaf2a.id,
    },
  ];
}

describe('CodeWorkbenchTabBar', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  it('renders workspace context chip, git branch, and clickable dirty count badge', async () => {
    const user = userEvent.setup();
    const onOpenDiffs = vi.fn();

    render(
      <CodeWorkbenchTabBar
        workspaceName="kite"
        gitBranch="feat/workbench"
        changedFilesCount={4}
        tabs={makeTabs()}
        activeTabId="tab-1"
        focusedLeafId="leaf-1"
        availableEngines={sampleEngines}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSplit={vi.fn()}
        onEqualize={vi.fn()}
        onLaunchTerminal={vi.fn()}
        onLaunchAgent={vi.fn()}
        onNewSession={vi.fn()}
        onOpenDiffs={onOpenDiffs}
        onOpenFiles={vi.fn()}
      />
    );

    const bar = screen.getByTestId('code-workbench-tabbar');
    expect(bar).toBeInTheDocument();
    expect(screen.getByText('kite')).toBeInTheDocument();
    expect(screen.getByTestId('workbench-git-branch')).toHaveTextContent('feat/workbench');

    const dirtyBadge = screen.getByTestId('workbench-dirty-badge');
    expect(dirtyBadge).toHaveTextContent('+4');
    await user.click(dirtyBadge);
    expect(onOpenDiffs).toHaveBeenCalledTimes(1);
  });

  it('omits git branch and dirty badge when not present', () => {
    render(
      <CodeWorkbenchTabBar
        workspaceName="kite"
        gitBranch={null}
        changedFilesCount={0}
        tabs={makeTabs()}
        activeTabId="tab-1"
        focusedLeafId="leaf-1"
        availableEngines={sampleEngines}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSplit={vi.fn()}
        onEqualize={vi.fn()}
        onLaunchTerminal={vi.fn()}
        onLaunchAgent={vi.fn()}
        onNewSession={vi.fn()}
        onOpenDiffs={vi.fn()}
        onOpenFiles={vi.fn()}
      />
    );

    expect(screen.queryByTestId('workbench-git-branch')).toBeNull();
    expect(screen.queryByTestId('workbench-dirty-badge')).toBeNull();
  });

  it('renders session tabs, normalizes legacy Ventana titles, shows pane count > 1, and handles select/close', async () => {
    const user = userEvent.setup();
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();

    render(
      <CodeWorkbenchTabBar
        workspaceName="kite"
        tabs={makeTabs()}
        activeTabId="tab-1"
        focusedLeafId="leaf-1"
        terminalStatus={{ 'sess-1': 'working', 'sess-2b': 'needsInput' }}
        availableEngines={sampleEngines}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onSplit={vi.fn()}
        onEqualize={vi.fn()}
        onLaunchTerminal={vi.fn()}
        onLaunchAgent={vi.fn()}
        onNewSession={vi.fn()}
        onOpenDiffs={vi.fn()}
        onOpenFiles={vi.fn()}
      />
    );

    const tab1 = screen.getByRole('tab', { name: /Window 1/i });
    const tab2 = screen.getByRole('tab', { name: /Window 2/i });
    expect(tab1).toHaveAttribute('aria-selected', 'true');
    expect(tab2).toHaveAttribute('aria-selected', 'false');
    expect(screen.queryByText('Ventana 2')).toBeNull();
    expect(screen.getByText('2')).toBeInTheDocument();

    await user.click(tab2);
    expect(onSelectTab).toHaveBeenCalledWith('tab-2');

    const closeBtn2 = screen.getByRole('button', { name: 'Close Window 2' });
    await user.click(closeBtn2);
    expect(onCloseTab).toHaveBeenCalledWith('tab-2');
    expect(onSelectTab).toHaveBeenCalledTimes(1);
  });

  it('shows Equalize only when active tab has multiple panes and fires right-side workbench actions', async () => {
    const user = userEvent.setup();
    const onSplit = vi.fn();
    const onEqualize = vi.fn();
    const onOpenDiffs = vi.fn();
    const onOpenFiles = vi.fn();
    const onNewSession = vi.fn();
    const tabs = makeTabs();

    const { rerender } = render(
      <CodeWorkbenchTabBar
        workspaceName="kite"
        tabs={tabs}
        activeTabId="tab-1"
        focusedLeafId="leaf-1"
        availableEngines={sampleEngines}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSplit={onSplit}
        onEqualize={onEqualize}
        onLaunchTerminal={vi.fn()}
        onLaunchAgent={vi.fn()}
        onNewSession={onNewSession}
        onOpenDiffs={onOpenDiffs}
        onOpenFiles={onOpenFiles}
      />
    );

    expect(screen.queryByRole('button', { name: 'Equalize' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Split Right' }));
    expect(onSplit).toHaveBeenCalledWith('vertical');

    await user.click(screen.getByRole('button', { name: 'Split Down' }));
    expect(onSplit).toHaveBeenCalledWith('horizontal');

    await user.click(screen.getByRole('button', { name: 'Diffs' }));
    expect(onOpenDiffs).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Files' }));
    expect(onOpenFiles).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Multi-Seat' }));
    expect(onNewSession).toHaveBeenCalledTimes(1);

    rerender(
      <CodeWorkbenchTabBar
        workspaceName="kite"
        tabs={tabs}
        activeTabId="tab-2"
        focusedLeafId="leaf-2a"
        availableEngines={sampleEngines}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSplit={onSplit}
        onEqualize={onEqualize}
        onLaunchTerminal={vi.fn()}
        onLaunchAgent={vi.fn()}
        onNewSession={onNewSession}
        onOpenDiffs={onOpenDiffs}
        onOpenFiles={onOpenFiles}
      />
    );

    const equalizeBtn = screen.getByRole('button', { name: 'Equalize' });
    await user.click(equalizeBtn);
    expect(onEqualize).toHaveBeenCalledTimes(1);
  });

  it('opens CodePaneNewMenu from the + button and launches a new terminal or agent', async () => {
    const user = userEvent.setup();
    const onLaunchTerminal = vi.fn();
    const onLaunchAgent = vi.fn();

    render(
      <CodeWorkbenchTabBar
        workspaceName="kite"
        tabs={makeTabs()}
        activeTabId="tab-1"
        focusedLeafId="leaf-1"
        availableEngines={sampleEngines}
        onSelectTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSplit={vi.fn()}
        onEqualize={vi.fn()}
        onLaunchTerminal={onLaunchTerminal}
        onLaunchAgent={onLaunchAgent}
        onNewSession={vi.fn()}
        onOpenDiffs={vi.fn()}
        onOpenFiles={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: 'New workbench tab' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: /Claude Code/i }));
    expect(onLaunchAgent).toHaveBeenCalledWith('claude-code', 'Claude Code');

    await user.click(screen.getByRole('button', { name: 'New workbench tab' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Terminal/i }));
    expect(onLaunchTerminal).toHaveBeenCalledTimes(1);
  });
});

describe('CodeHome & WorkspaceEmptyLauncher (S3)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  it('renders structured CodeHome with E2E container classes, SSH dispatch, and overview cards', async () => {
    const user = userEvent.setup();
    const onAddWorkspace = vi.fn();
    const sshSpy = vi.fn();
    window.addEventListener('kite:open-ssh-modal', sshSpy);

    const { container } = render(<CodeHome onAddWorkspace={onAddWorkspace} />);
    const section = container.querySelector('section.empty-surface.pane.empty-roster-surface');
    expect(section).toBeInTheDocument();

    expect(screen.getByText('Multi-Pane Terminals')).toBeInTheDocument();
    expect(screen.getByText('Parallel Coding Agents')).toBeInTheDocument();
    expect(screen.getByText('Live Git Diffs')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Add Workspace/i }));
    expect(onAddWorkspace).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Connect via SSH/i }));
    expect(sshSpy).toHaveBeenCalledTimes(1);

    window.removeEventListener('kite:open-ssh-modal', sshSpy);
  });

  it('renders structured WorkspaceEmptyLauncher cards with availability states and quick utility triggers', async () => {
    const user = userEvent.setup();
    const onLaunchAgent = vi.fn();
    const onLaunchTerminal = vi.fn();
    const onLaunchMore = vi.fn();

    const { container } = render(
      <WorkspaceEmptyLauncher
        workspace={sampleWorkspace}
        availableEngines={sampleEngines}
        onLaunchAgent={onLaunchAgent}
        onLaunchTerminal={onLaunchTerminal}
        onLaunchMore={onLaunchMore}
      />
    );

    expect(
      container.querySelector('section.empty-surface.empty-surface--embedded.workspace-empty')
    ).toBeInTheDocument();

    const claudeBtn = screen.getByRole('button', { name: /Claude Code/i });
    const codexBtn = screen.getByRole('button', { name: /Codex/i });
    expect(claudeBtn).toBeEnabled();
    expect(codexBtn).toBeDisabled();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('Missing')).toBeInTheDocument();

    await user.click(claudeBtn);
    expect(onLaunchAgent).toHaveBeenCalledWith('claude-code', 'Claude Code');

    await user.click(screen.getByRole('button', { name: /Terminal/i }));
    expect(onLaunchTerminal).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Launch multi-seat session/i }));
    expect(onLaunchMore).toHaveBeenCalledTimes(1);
  });

  it('normalizes legacy Ventana and generic tab titles to Window N in sanitizeWorkspaceLayout', () => {
    const leafA = createLeaf({ kind: 'terminal', sessionId: 's-a', label: 'Terminal' }, 'l-a');
    const leafB = createLeaf({ kind: 'terminal', sessionId: 's-b', label: 'Orion' }, 'l-b');
    const sanitized = sanitizeWorkspaceLayout({
      schemaVersion: 2,
      workspaceId: 'ws-1',
      activeTabId: 't-1',
      fullscreenLeafId: null,
      tabs: [
        { id: 't-1', title: 'Ventana 1', root: leafA, focusedLeafId: leafA.id },
        { id: 't-2', title: 'Untitled', root: leafB, focusedLeafId: leafB.id },
      ],
    });

    expect(sanitized.tabs[0].title).toBe('Window 1');
    expect(sanitized.tabs[1].title).toBe('Window 2');
  });

  it('switches workbench tab bar, CodeHome, launcher, notices, and terminal controls live between en and es', () => {
    render(
      <>
        <CodeWorkbenchTabBar
          workspaceName="kite"
          gitBranch="main"
          changedFilesCount={2}
          tabs={makeTabs()}
          activeTabId="tab-1"
          focusedLeafId="leaf-1"
          availableEngines={sampleEngines}
          onSelectTab={vi.fn()}
          onCloseTab={vi.fn()}
          onSplit={vi.fn()}
          onEqualize={vi.fn()}
          onLaunchTerminal={vi.fn()}
          onLaunchAgent={vi.fn()}
          onNewSession={vi.fn()}
          onOpenDiffs={vi.fn()}
          onOpenFiles={vi.fn()}
        />
        <CodeHome onAddWorkspace={vi.fn()} />
        <WorkspaceEmptyLauncher
          workspace={sampleWorkspace}
          availableEngines={sampleEngines}
          onLaunchAgent={vi.fn()}
          onLaunchTerminal={vi.fn()}
          onLaunchMore={vi.fn()}
        />
        <WorkspaceNotices
          operationError="Error"
          persistenceWarning="Warn"
          failedSaveAttempts={2}
          onDismissError={vi.fn()}
          onRetrySave={vi.fn()}
        />
        <TerminalToolbar
          status="running"
          exitCode={null}
          engine="powershell"
          setEngine={vi.fn()}
          onClear={vi.fn()}
          onRestart={vi.fn()}
          onTerminate={vi.fn()}
          onLaunch={vi.fn()}
        />
        <TerminalFindBar
          isOpen={true}
          query=""
          count={0}
          index={0}
          findInputRef={{ current: null }}
          onChangeQuery={vi.fn()}
          onStepFind={vi.fn()}
          onClose={vi.fn()}
        />
      </>
    );

    expect(screen.getByRole('tab', { name: /Window 1/i })).toBeInTheDocument();
    expect(screen.getByText('Files')).toBeInTheDocument();
    expect(screen.getByText('Open a workspace to begin')).toBeInTheDocument();
    expect(screen.getByText('Start coding in kite')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry save' })).toBeInTheDocument();
    expect(screen.getByText('Terminate')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Find…')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: /Ventana 1/i })).toBeInTheDocument();
    expect(screen.getByText('Archivos')).toBeInTheDocument();
    expect(screen.getByText('Abre un espacio de trabajo para comenzar')).toBeInTheDocument();
    expect(screen.getByText('Empieza a programar en kite')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar guardado' })).toBeInTheDocument();
    expect(screen.getByText('Finalizar')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Buscar…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Files')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Find…')).toBeInTheDocument();
  });
});
