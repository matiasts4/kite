import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type { RemoteNodeEventEnvelope, RemoteNodeInfo } from '../../../lib/ipc/remote';
import type { UseRemoteNodeSessionResult } from '../../../hooks/useRemoteNodeSession';
import { RemoteNodeWorkspaceView } from './RemoteNodeWorkspaceView';

const mockUseRemoteNodes = vi.fn();
const mockUseRemoteNodeSession = vi.fn();
const mockOpenSettingsTab = vi.fn();
const mockRemoteTerminalStart = vi.fn();
const mockRemoteTerminalWrite = vi.fn();
const mockRemoteTerminalResize = vi.fn();
const mockRemoteTerminalKill = vi.fn();
const mockRemoteTerminalList = vi.fn();
const mockRemoteTerminalAttach = vi.fn();
const terminalEventListeners = new Set<(ev: RemoteNodeEventEnvelope) => void>();

vi.mock('../../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

vi.mock('../../../hooks/useRemoteNodeSession', () => ({
  useRemoteNodeSession: (nodeId: string | null, initial?: unknown) =>
    mockUseRemoteNodeSession(nodeId, initial),
}));

vi.mock('../../../lib/settingsNav', () => ({
  openSettingsTab: (...args: unknown[]) => mockOpenSettingsTab(...args),
}));

vi.mock('../../../lib/ipc/remote', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/remote')>();
  return {
    ...actual,
    remoteTerminalStart: (...args: unknown[]) => mockRemoteTerminalStart(...args),
    remoteTerminalWrite: (...args: unknown[]) => mockRemoteTerminalWrite(...args),
    remoteTerminalResize: (...args: unknown[]) => mockRemoteTerminalResize(...args),
    remoteTerminalKill: (...args: unknown[]) => mockRemoteTerminalKill(...args),
    onRemoteNodeEvent: (listener: (ev: RemoteNodeEventEnvelope) => void) => {
      terminalEventListeners.add(listener);
      return Promise.resolve(() => {
        terminalEventListeners.delete(listener);
      });
    },
  };
});

vi.mock('../../../lib/ipc/remoteTerminal', () => ({
  remoteTerminalList: (...args: unknown[]) => mockRemoteTerminalList(...args),
  remoteTerminalAttach: (...args: unknown[]) => mockRemoteTerminalAttach(...args),
}));

// Keep UnifiedDiffView lightweight and deterministic in JSDOM unit tests.
vi.mock('../chat/UnifiedDiffView', () => ({
  UnifiedDiffView: ({
    diff,
    filePath,
  }: {
    diff: string;
    filePath?: string;
  }) => (
    <div data-testid="mock-unified-diff-view" data-file-path={filePath ?? ''}>
      <pre>{typeof diff === 'string' ? diff : ''}</pre>
    </div>
  ),
}));

function makeNode(overrides: Partial<RemoteNodeInfo> = {}): RemoteNodeInfo {
  return {
    id: 'node-vps-1',
    name: 'Build VPS',
    baseUrl: 'https://my-vps.tailnet.ts.net',
    deviceId: 'dev-1',
    hostName: 'my-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.127',
    status: 'connected',
    latencyMs: 24,
    lastConnectedAtUnixMs: Date.now() - 35_000,
    lastError: null,
    hasToken: true,
    autoConnect: true,
    workspaceCount: 2,
    agentCount: 1,
    liveRunCount: 1,
    pendingApprovalCount: 1,
    lastSyncedAtUnixMs: null,
    ...overrides,
  };
}

function makeNodesHook(overrides: Record<string, unknown> = {}) {
  return {
    nodes: [makeNode()],
    loading: false,
    error: null,
    busyNodeId: null,
    busyAction: null,
    lastSyncByNodeId: {},
    refresh: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue({ node: makeNode() }),
    disconnect: vi.fn().mockResolvedValue(null),
    remove: vi.fn().mockResolvedValue(undefined),
    setAutoConnect: vi.fn().mockResolvedValue(null),
    syncConfig: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<UseRemoteNodeSessionResult> = {}
): UseRemoteNodeSessionResult {
  return {
    bootstrap: {
      protocol: 'kite-remote/v1',
      locale: 'en',
      hostName: 'my-vps',
      appVersion: '0.1.127',
      workspaces: [
        { id: 'ws-1', name: 'kite', path: '/srv/kite', branch: 'feat/remote' },
        { id: 'ws-2', name: 'docs', path: '/srv/docs', branch: 'main' },
      ],
      agents: [{ id: 'ag-1', name: 'Builder', role: 'hunter' }],
      providerModels: {
        openai: ['gpt-5', { id: 'gpt-5-mini', label: 'GPT-5 Mini' }],
        anthropic: ['claude-sonnet'],
      },
      liveRuns: [{ threadId: 'th-1', title: 'Fix build', status: 'running', workspaceId: 'ws-1' }],
      pendingApprovals: [
        {
          threadId: 'th-1',
          title: 'Fix build',
          profileId: 'ag-1',
          approval: {
            id: 'apr-1',
            toolName: 'shell',
            title: 'Run cargo check',
            command: 'cargo check --bins',
            decidingLabel: 'Agent policy',
            decisionReason: 'Command runs outside allowlist',
          },
        },
      ],
    },
    workspaces: [
      { id: 'ws-1', name: 'kite', path: '/srv/kite', branch: 'feat/remote' },
      { id: 'ws-2', name: 'docs', path: '/srv/docs', branch: 'main' },
    ],
    agents: [{ id: 'ag-1', name: 'Builder', role: 'hunter' }],
    liveRuns: [{ threadId: 'th-1', title: 'Fix build', status: 'running', workspaceId: 'ws-1' }],
    pendingApprovals: [
      {
        threadId: 'th-1',
        title: 'Fix build',
        profileId: 'ag-1',
        approval: {
          id: 'apr-1',
          toolName: 'shell',
          title: 'Run cargo check',
          command: 'cargo check --bins',
          decidingLabel: 'Agent policy',
          decisionReason: 'Command runs outside allowlist',
        },
      },
    ],
    selectedWorkspaceId: 'ws-1',
    threadFilter: 'all',
    threads: [
      {
        id: 'th-1',
        title: 'Fix build',
        workspaceId: 'ws-1',
        status: 'running',
        provider: 'openai',
        pendingApproval: { id: 'apr-1', title: 'Run cargo check' },
        changedFilesSummary: { filesCount: 3 },
      },
      {
        id: 'th-2',
        title: 'Docs review',
        workspaceId: 'ws-1',
        status: 'idle',
        provider: 'anthropic',
      },
    ],
    selectedThreadId: 'th-1',
    activeThread: {
      id: 'th-1',
      title: 'Fix build',
      workspaceId: 'ws-1',
      provider: 'openai',
      model: 'gpt-5',
      status: 'running',
      running: true,
      truncated: true,
      totalItems: 145,
      items: [
        { id: 'item-1', kind: 'user', text: 'Check build status' },
        { id: 'item-2', kind: 'assistant', text: 'Inspecting **workspace** now.' },
        { id: 'item-3', kind: 'tool', toolName: 'shell', title: 'shell', detail: 'cargo check', text: 'cargo check' },
      ],
      pendingApproval: {
        id: 'apr-1',
        toolName: 'shell',
        title: 'Run cargo check',
        command: 'cargo check --bins',
        decidingLabel: 'Agent policy',
        decisionReason: 'Command runs outside allowlist',
      },
    },
    streamingDelta: 'Compiling `kite-code`...',
    branchInfo: { current: 'feat/remote', branches: ['main', 'feat/remote'] },
    changesUpstream: null,
    changes: [
      { path: 'src/main.ts', status: 'modified', unstaged: true, additions: 12, deletions: 4 },
      { path: 'README.md', status: 'untracked', untracked: true },
    ],
    selectedDiffPath: null,
    activeDiff: null,
    diffBinary: false,
    diffTruncated: false,
    diffLoading: false,
    contextSummary: null,
    subagentsSnapshot: null,
    hostProfile: null,
    pendingOutboxCount: 0,
    playbooks: [],
    playbookRuns: [],
    campaigns: [],
    overviewLoading: false,
    nodeUpdateStatus: null,
    gitActionBusy: null,
    loading: false,
    threadLoading: false,
    loadingOlder: false,
    sending: false,
    error: null,
    actionError: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    loadOverview: vi.fn().mockResolvedValue(undefined),
    stopSubagent: vi.fn().mockResolvedValue(true),
    runPlaybook: vi.fn().mockResolvedValue(true),
    controlCampaign: vi.fn().mockResolvedValue(true),
    pullBackActiveThread: vi.fn().mockResolvedValue({
      ok: true,
      localThreadId: 'local-th-1',
      workspaceId: 'local-ws-1',
      worktreeBranch: 'remote-pull/th-1',
      dirtyPatchApplied: true,
      portReport: {
        sourceOs: 'linux',
        targetOs: 'windows',
        crossOs: true,
        compatible: true,
        sourceShell: 'bash',
        targetShell: 'powershell',
        shellTranslationHints: [],
        missingToolchains: [],
        deferredChecks: [],
        warnings: [],
        manifestXml: '',
      },
    }),
    renameThread: vi.fn().mockResolvedValue({
      ok: true,
      threadId: 'th-1',
      title: 'Renamed thread',
    }),
    cloneWorkspace: vi.fn().mockResolvedValue({ ok: true, workspaceId: 'ws-3' }),
    gitFetchWorkspace: vi.fn().mockResolvedValue({
      ok: true,
      workspaceId: 'ws-1',
      fetched: true,
      branch: 'feat/remote',
      headSha: 'abc1234',
      dirty: false,
      ahead: 0,
      behind: 2,
    }),
    gitPullWorkspace: vi.fn().mockResolvedValue({
      ok: true,
      workspaceId: 'ws-1',
      status: 'updated',
      updated: true,
      branch: 'feat/remote',
      beforeSha: 'abc1234',
      afterSha: 'def5678',
      dirty: false,
      ahead: 0,
      behind: 0,
    }),
    checkNodeUpdate: vi.fn().mockResolvedValue({
      ok: true,
      action: 'status',
      appVersion: '0.1.127',
      branch: 'feat/remote',
      headSha: 'abc1234',
      dirty: false,
      ahead: 0,
      behind: 2,
      updateAvailable: true,
      pullStatus: 'behind_upstream',
    }),
    runNodeUpdate: vi.fn().mockResolvedValue({
      ok: true,
      action: 'pull_and_check',
      appVersion: '0.1.127',
      branch: 'feat/remote',
      beforeSha: 'abc1234',
      headSha: 'def5678',
      updated: true,
      dirty: false,
      ahead: 0,
      behind: 0,
      pullStatus: 'pulled_ff_only',
      rebuildRequired: true,
    }),
    selectWorkspace: vi.fn().mockResolvedValue(undefined),
    setThreadFilter: vi.fn().mockResolvedValue(undefined),
    selectThread: vi.fn().mockResolvedValue(undefined),
    loadEarlierMessages: vi.fn().mockResolvedValue(null),
    createThread: vi.fn().mockResolvedValue({
      id: 'th-new',
      title: 'New thread',
      items: [],
    }),
    configureThread: vi.fn().mockResolvedValue({
      id: 'th-1',
      provider: 'openai',
      model: 'gpt-5-mini',
      items: [],
    }),
    sendPrompt: vi.fn().mockResolvedValue({ ok: true }),
    cancelActiveRun: vi.fn().mockResolvedValue(true),
    resolveApproval: vi.fn().mockResolvedValue({ id: 'th-1', items: [] }),
    loadChanges: vi.fn().mockResolvedValue([]),
    selectDiffFile: vi.fn().mockResolvedValue(''),
    clearError: vi.fn(),
    ...overrides,
  };
}

describe('RemoteNodeWorkspaceView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    terminalEventListeners.clear();
    mockRemoteTerminalStart.mockResolvedValue({
      terminalId: 'term-1',
      sessionId: 'term-1',
      ok: true,
      cwd: '/srv/kite',
      cols: 100,
      rows: 28,
    });
    mockRemoteTerminalWrite.mockResolvedValue({ ok: true });
    mockRemoteTerminalResize.mockResolvedValue({ ok: true });
    mockRemoteTerminalKill.mockResolvedValue({ ok: true });
    mockRemoteTerminalList.mockResolvedValue({ ok: true, terminals: [] });
    mockRemoteTerminalAttach.mockResolvedValue({
      ok: true,
      sessionId: 'term-1',
      cwd: '/srv/kite',
      cols: 100,
      rows: 28,
      replay: '',
      snapshotLines: [],
    });
    resetAppLocaleForTests('en');
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders unified header, node dropdown switcher, workspace tree, Markdown transcript, ChatWorkGroup, load-earlier, and live streamingDelta', async () => {
    const user = userEvent.setup();
    const writeTextSpy = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    const syncConfig = vi.fn().mockResolvedValue(null);
    const onSelectNode = vi.fn();
    const onClose = vi.fn();
    const session = makeSession();

    mockUseRemoteNodes.mockReturnValue(
      makeNodesHook({
        nodes: [
          makeNode({ id: 'node-vps-1', name: 'Build VPS', latencyMs: 24 }),
          makeNode({ id: 'node-vps-2', name: 'Staging VPS', status: 'reconnecting', latencyMs: 58 }),
        ],
        syncConfig,
      })
    );
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(
      <RemoteNodeWorkspaceView
        nodeId="node-vps-1"
        onSelectNode={onSelectNode}
        onClose={onClose}
      />
    );

    expect(screen.getByTestId('remote-active-status-badge')).toHaveTextContent('Connected');
    expect(screen.getByTestId('remote-active-latency')).toHaveTextContent('24 ms');
    expect(screen.getByTestId('remote-active-branch-badge')).toHaveTextContent('feat/remote');
    // Rail is collapsed by default to prevent double-sidebar clash; expand via header toggle
    expect(screen.queryByTestId('remote-left-rail')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('remote-rail-toggle-btn'));
    expect(screen.getByTestId('remote-left-rail')).toBeInTheDocument();
    expect(screen.getByTestId('remote-thread-row-th-1')).toHaveTextContent('3 files');
    expect(screen.getByTestId('thread-approval-badge-th-1')).toBeInTheDocument();
    expect(screen.getByTestId('remote-thread-item-item-1')).toHaveTextContent('Check build status');
    // Markdown bold rendered natively inside assistant prose
    expect(screen.getByTestId('remote-thread-item-item-2').querySelector('strong')).toHaveTextContent('workspace');
    // Tool item grouped into native ChatWorkGroup
    expect(screen.getByTestId('remote-thread-work-item-3')).toBeInTheDocument();
    expect(screen.getByTestId('remote-thread-streaming-delta')).toHaveTextContent('kite-code');

    // Load earlier messages button surfaced when activeThread.truncated is true
    await user.click(screen.getByTestId('remote-thread-load-earlier'));
    expect(session.loadEarlierMessages).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('remote-header-copy-git-pull'));
    expect(writeTextSpy).toHaveBeenCalledWith(
      'git fetch origin && git checkout feat/remote'
    );
    expect(screen.getByTestId('remote-header-copy-git-pull')).toHaveTextContent('Copied');

    await user.click(screen.getByTestId('remote-sync-config-btn'));
    expect(syncConfig).toHaveBeenCalledWith('node-vps-1', 'merge');

    await user.click(screen.getByTestId('remote-manage-nodes-btn'));
    expect(mockOpenSettingsTab).toHaveBeenCalledWith('remote');

    // Open compact node picker menu and switch nodes
    await user.click(screen.getByTestId('remote-node-picker-trigger'));
    expect(screen.getByTestId('remote-node-picker-menu')).toBeInTheDocument();
    await user.click(screen.getByTestId('remote-node-switcher-node-vps-2'));
    expect(onSelectNode).toHaveBeenCalledWith('node-vps-2');

    // Clicking an unselected workspace chevron selects and expands that workspace
    await user.click(screen.getByTestId('workspace-chevron-ws-2'));
    expect(session.selectWorkspace).toHaveBeenCalledWith('ws-2');

    await user.click(screen.getByTestId('remote-back-to-local-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('creates a thread with model selection, switches active model in composer, sends a prompt, and stops run', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    // Quick + New Thread button in header expands the rail and opens the thread creator
    await user.click(screen.getByTestId('remote-header-new-thread-btn'));
    expect(screen.getByTestId('remote-left-rail')).toBeInTheDocument();
    expect(screen.getByTestId('remote-new-thread-creator')).toBeInTheDocument();

    await user.click(screen.getByTestId('creator-workspace-ws-2'));
    await user.click(screen.getByTestId('creator-kind-agent'));
    await user.click(screen.getByTestId('creator-agent-ag-1'));
    await user.click(screen.getByTestId('creator-provider-openai'));
    await user.click(screen.getByTestId('creator-model-gpt-5-mini'));
    await user.click(screen.getByTestId('creator-submit-btn'));

    await waitFor(() => {
      expect(session.createThread).toHaveBeenCalledWith({
        kind: 'agent',
        workspaceId: 'ws-2',
        agentId: 'ag-1',
        provider: 'openai',
        model: 'gpt-5-mini',
      });
    });

    // Switch model directly from composer model menu
    await user.click(screen.getByTestId('remote-composer-model-btn'));
    expect(screen.getByTestId('remote-composer-model-menu')).toBeInTheDocument();
    await user.click(screen.getByTestId('remote-composer-model-option-gpt-5-mini'));
    expect(session.configureThread).toHaveBeenCalledWith({
      provider: 'openai',
      model: 'gpt-5-mini',
    });

    const composer = screen.getByTestId('remote-thread-composer');
    await user.type(composer, 'Run unit tests');
    await user.click(screen.getByTestId('remote-thread-send-btn'));
    expect(session.sendPrompt).toHaveBeenCalledWith('Run unit tests');

    await user.click(screen.getByTestId('remote-thread-stop-btn'));
    expect(session.cancelActiveRun).toHaveBeenCalledTimes(1);
  });

  it('resolves approvals via native ChatApprovalCard (including 5 decisions and Why-did-it-ask strip)', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    const inlineSlot = screen.getByTestId('remote-thread-inline-approval');
    expect(inlineSlot).toHaveTextContent('Run cargo check');
    expect(inlineSlot).toHaveTextContent('Agent policy');

    const inlineAllowBtn = inlineSlot.querySelector('.chat-approval-card__allow-btn') as HTMLButtonElement;
    expect(inlineAllowBtn).toBeTruthy();
    await user.click(inlineAllowBtn);
    expect(session.resolveApproval).toHaveBeenCalledWith('th-1', 'allowOnce', 'apr-1');

    // Switch to Approvals inbox tab and verify split menu exposes Always Allow + Deny & Stop
    await user.click(screen.getByTestId('remote-tab-approvals'));
    expect(screen.getByTestId('remote-approvals-pane')).toBeInTheDocument();
    const card = screen.getByTestId('remote-approval-card-th-1');
    expect(card).toHaveTextContent('cargo check --bins');

    const splitToggle = card.querySelector('[data-testid="chat-approval-scope-trigger"]') as HTMLButtonElement;
    expect(splitToggle).toBeTruthy();
    await user.click(splitToggle);
    const alwaysAllowBtn = await waitFor(() =>
      screen.getByRole('menuitem', { name: /always allow/i })
    );
    await user.click(alwaysAllowBtn);
    expect(session.resolveApproval).toHaveBeenCalledWith('th-1', 'alwaysAllow', 'apr-1');

    const denyAndStopBtn = card.querySelector('.chat-approval-card__stop-btn') as HTMLButtonElement;
    expect(denyAndStopBtn).toBeTruthy();
    await user.click(denyAndStopBtn);
    expect(session.resolveApproval).toHaveBeenCalledWith('th-1', 'denyAndStop', 'apr-1');

    await user.click(screen.getByTestId('approval-open-thread-th-1'));
    expect(session.selectThread).toHaveBeenCalledWith('th-1');
    expect(screen.getByTestId('remote-thread-pane')).toBeInTheDocument();
  });

  it('renders native DiffFileTree and UnifiedDiffView in Changes tab', async () => {
    const user = userEvent.setup();
    const session = makeSession({
      selectedDiffPath: 'src/main.ts',
      activeDiff: '@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;',
    });
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    await user.click(screen.getByTestId('remote-tab-changes'));
    expect(session.loadChanges).toHaveBeenCalledWith('ws-1');
    expect(screen.getByTestId('remote-changes-pane')).toBeInTheDocument();

    const fileList = screen.getByTestId('remote-changes-file-list');
    const readmeBtn = fileList.querySelector('button[title="README.md"]') as HTMLButtonElement;
    expect(readmeBtn).toBeTruthy();
    await user.click(readmeBtn);
    expect(session.selectDiffFile).toHaveBeenCalledWith('README.md', true);

    const diffViewer = screen.getByTestId('remote-changes-diff-viewer');
    expect(screen.getByTestId('mock-unified-diff-view')).toHaveAttribute(
      'data-file-path',
      'src/main.ts'
    );
    expect(diffViewer).toHaveTextContent('-const a = 1;');
    expect(diffViewer).toHaveTextContent('+const a = 2;');
  });

  it('renders non-blocking amber reconnecting bar, auto-refreshes on recovery, handles disconnected banner and ES locale', async () => {
    const connect = vi.fn().mockResolvedValue({ node: makeNode({ status: 'connected' }) });
    const session = makeSession();

    mockUseRemoteNodes.mockReturnValue(
      makeNodesHook({
        nodes: [makeNode({ status: 'reconnecting', latencyMs: 42 })],
        connect,
      })
    );
    mockUseRemoteNodeSession.mockReturnValue(session);

    const { rerender } = render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);
    expect(screen.getByTestId('remote-reconnecting-banner')).toHaveTextContent('Build VPS');
    expect(screen.queryByTestId('remote-disconnected-banner')).not.toBeInTheDocument();

    // Node transitions from reconnecting -> connected => auto-refresh session
    mockUseRemoteNodes.mockReturnValue(
      makeNodesHook({
        nodes: [makeNode({ status: 'connected', latencyMs: 21 })],
        connect,
      })
    );
    rerender(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);
    await waitFor(() => {
      expect(session.refresh).toHaveBeenCalledTimes(1);
    });

    // Disconnected state + Spanish locale
    mockUseRemoteNodes.mockReturnValue(
      makeNodesHook({
        nodes: [makeNode({ status: 'disconnected', latencyMs: null, lastError: 'Offline' })],
        connect,
      })
    );
    mockUseRemoteNodeSession.mockReturnValue(makeSession({ error: 'Connection dropped' }));
    setAppLocale('es');
    rerender(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    expect(screen.getByTestId('remote-disconnected-banner')).toHaveTextContent('Desconectado');
    expect(screen.getByTestId('remote-back-to-local-btn')).toHaveTextContent('Volver a local');

    fireEvent.click(screen.getByTestId('remote-banner-connect-btn'));
    await waitFor(() => {
      expect(connect).toHaveBeenCalledWith('node-vps-1');
    });

    mockUseRemoteNodes.mockReturnValue(makeNodesHook({ nodes: [] }));
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({ bootstrap: null, loading: false, workspaces: [], threads: [] })
    );

    rerender(<RemoteNodeWorkspaceView nodeId="" onClose={vi.fn()} />);
    expect(screen.getByTestId('remote-workspace-no-nodes')).toHaveTextContent(
      'No hay nodos remotos configurados'
    );
    fireEvent.click(screen.getByTestId('remote-empty-manage-nodes'));
    expect(mockOpenSettingsTab).toHaveBeenCalledWith('remote');
  });

  it('renders real-telemetry Overview tab, toggles collapsible rail, opens branch menu, and triggers real node actions', async () => {
    const user = userEvent.setup();
    const session = makeSession({
      bootstrap: {
        protocol: 'kite-remote/v1',
        locale: 'en',
        hostName: 'my-vps',
        appVersion: '0.1.127',
        workspaces: [
          { id: 'ws-1', name: 'kite', path: '/srv/kite', branch: 'feat/remote' },
          { id: 'ws-2', name: 'docs', path: '/srv/docs', branch: 'main' },
        ],
        agents: [{ id: 'ag-1', name: 'Builder', role: 'hunter', engine: 'openai' }],
        providerModels: { openai: ['gpt-5'] },
        liveRuns: [{ threadId: 'th-1', title: 'Fix build', status: 'running', workspaceId: 'ws-1' }],
        pendingApprovals: [
          {
            threadId: 'th-1',
            title: 'Fix build',
            approval: { id: 'apr-1', title: 'Run cargo check' },
          },
        ],
        estop: { active: true, reason: 'Operator hold' },
      },
      changesUpstream: { ahead: 2, behind: 1 },
      contextSummary: {
        workspaceId: 'ws-1',
        ledger: {
          totalRequests: 52,
          totalTokensSaved: 240_000,
          rawTokens: 400_000,
          compressedTokens: 160_000,
          savingsPercent: 60,
          cacheHits: 36,
          cacheHitRate: 0.69,
          estimatedUsdSaved: 3.25,
        },
      },
      subagentsSnapshot: {
        runs: [
          {
            subagentId: 'sub-9',
            parentThreadId: 'th-1',
            role: 'sentinel',
            status: 'running',
            latestActivity: 'Auditing remote diff',
          },
        ],
        activeCount: 1,
      },
      playbooks: [{ id: 'pb-1', name: 'Nightly Verify', stages: [{ id: 'st-1' }, { id: 'st-2' }] }],
      campaigns: [{ id: 'camp-1', name: 'VPS Hardening', status: 'running', currentStage: 'S3' }],
    });

    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    // Collapsible rail starts collapsed by default; toggle expands & collapses left rail
    expect(screen.queryByTestId('remote-left-rail')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('remote-rail-toggle-btn'));
    expect(screen.getByTestId('remote-left-rail')).toBeInTheDocument();
    await user.click(screen.getByTestId('remote-rail-toggle-btn'));
    expect(screen.queryByTestId('remote-left-rail')).not.toBeInTheDocument();

    // Branch menu lists all remote branches and shows upstream ahead/behind
    expect(screen.getByTestId('remote-active-branch-badge')).toHaveTextContent('↑2↓1');
    await user.click(screen.getByTestId('remote-active-branch-badge'));
    expect(screen.getByTestId('remote-branches-menu')).toHaveTextContent('main');
    expect(screen.getByTestId('remote-branches-menu')).toHaveTextContent('feat/remote');

    // Switch to Overview tab -> loads real telemetry and renders all populated cards
    await user.click(screen.getByTestId('remote-tab-overview'));
    expect(session.loadOverview).toHaveBeenCalledWith('ws-1');
    expect(screen.getByTestId('remote-overview-pane')).toBeInTheDocument();
    expect(screen.getByTestId('remote-overview-estop-alert')).toHaveTextContent('Operator hold');
    expect(screen.getByTestId('remote-overview-context')).toHaveTextContent('60%');
    expect(screen.getByTestId('remote-overview-context')).toHaveTextContent('240.0K');
    expect(screen.getByTestId('remote-overview-context')).toHaveTextContent('$3.25');

    // Real actions wired to real session methods
    await user.click(screen.getByTestId('overview-stop-subagent-sub-9'));
    expect(session.stopSubagent).toHaveBeenCalledWith('th-1', 'sub-9');

    await user.click(screen.getByTestId('overview-run-playbook-pb-1'));
    expect(session.runPlaybook).toHaveBeenCalledWith('pb-1');

    await user.click(screen.getByTestId('overview-campaign-action-camp-1'));
    expect(session.controlCampaign).toHaveBeenCalledWith('camp-1', 'pause');

    await user.click(screen.getByTestId('overview-start-agent-ag-1'));
    expect(session.createThread).toHaveBeenCalledWith({
      kind: 'agent',
      agentId: 'ag-1',
      workspaceId: 'ws-1',
    });
  });

  it('shows quiet version-drift badge and gates remote git pull and node update behind explicit confirmation', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    const { rerender } = render(
      <RemoteNodeWorkspaceView
        nodeId="node-vps-1"
        desktopAppVersion="0.1.131"
        onClose={vi.fn()}
      />
    );

    // Header shows quiet version-drift badge (v0.1.127 → v0.1.131) and jumps to Overview on click
    const headerDrift = screen.getByTestId('remote-header-version-drift');
    expect(headerDrift).toHaveTextContent('v0.1.127 → v0.1.131');
    await user.click(headerDrift);

    // Overview shows version-drift pill + sync controls card
    expect(screen.getByTestId('remote-overview-version-drift')).toHaveTextContent(
      'v0.1.127 → v0.1.131'
    );
    expect(screen.getByTestId('remote-overview-sync-card')).toBeInTheDocument();

    // Non-destructive Git Fetch executes directly
    await user.click(screen.getByTestId('remote-overview-git-fetch-btn'));
    await waitFor(() => {
      expect(session.gitFetchWorkspace).toHaveBeenCalledWith('ws-1');
    });
    expect(screen.getByTestId('remote-overview-sync-feedback')).toHaveTextContent('abc1234');

    // Git Pull requires explicit confirmation; Cancel aborts without calling IPC
    await user.click(screen.getByTestId('remote-overview-git-pull-btn'));
    expect(screen.getByTestId('remote-overview-confirm-bar')).toBeInTheDocument();
    expect(session.gitPullWorkspace).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('remote-overview-cancel-action-btn'));
    expect(screen.queryByTestId('remote-overview-confirm-bar')).not.toBeInTheDocument();
    expect(session.gitPullWorkspace).not.toHaveBeenCalled();

    // Confirming Git Pull invokes gitPullWorkspace
    await user.click(screen.getByTestId('remote-overview-git-pull-btn'));
    await user.click(screen.getByTestId('remote-overview-confirm-action-btn'));
    await waitFor(() => {
      expect(session.gitPullWorkspace).toHaveBeenCalledWith('ws-1');
    });
    expect(screen.getByTestId('remote-overview-sync-feedback')).toHaveTextContent(
      'abc1234 → def5678'
    );

    // Check Node Update calls checkNodeUpdate directly
    await user.click(screen.getByTestId('remote-overview-check-update-btn'));
    await waitFor(() => {
      expect(session.checkNodeUpdate).toHaveBeenCalledWith('ws-1');
    });

    // Admin Update Node requires explicit confirmation
    await user.click(screen.getByTestId('remote-overview-node-update-btn'));
    expect(screen.getByTestId('remote-overview-confirm-bar')).toBeInTheDocument();
    expect(session.runNodeUpdate).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('remote-overview-confirm-action-btn'));
    await waitFor(() => {
      expect(session.runNodeUpdate).toHaveBeenCalledWith('ws-1');
    });
    expect(screen.getByTestId('remote-overview-sync-feedback')).toHaveTextContent('Rebuild');

    // Matching versions hide the version-drift badge cleanly
    rerender(
      <RemoteNodeWorkspaceView
        nodeId="node-vps-1"
        desktopAppVersion="0.1.127"
        initialTab="overview"
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByTestId('remote-header-version-drift')).not.toBeInTheDocument();
    expect(screen.queryByTestId('remote-overview-version-drift')).not.toBeInTheDocument();

    // Spanish locale renders translated S9 controls
    setAppLocale('es');
    rerender(
      <RemoteNodeWorkspaceView
        nodeId="node-vps-1"
        desktopAppVersion="0.1.131"
        initialTab="overview"
        onClose={vi.fn()}
      />
    );
    expect(screen.getByTestId('remote-overview-node-update-btn')).toHaveTextContent(
      'Actualizar nodo'
    );
    expect(screen.getByTestId('remote-overview-check-update-btn')).toHaveTextContent(
      'Comprobar actualización'
    );
  });

  it('renders host OS pill, outbox badge, origin OS provenance with port notes, pull-back popover, inline rename, and clone on node', async () => {
    const user = userEvent.setup();
    const session = makeSession({
      hostProfile: {
        os: 'linux',
        arch: 'x86_64',
        defaultShell: 'bash',
        guiCapable: false,
        toolchains: ['rust', 'node'],
        providers: ['openai'],
        mcpServers: [],
        hostName: 'my-vps',
        appVersion: '0.1.132',
        detectedAtUnixMs: Date.now(),
      },
      pendingOutboxCount: 2,
      activeThread: {
        id: 'th-1',
        title: 'Fix build',
        workspaceId: 'ws-1',
        provider: 'openai',
        model: 'gpt-5',
        status: 'idle',
        items: [{ id: 'item-1', kind: 'user', text: 'Check build status' }],
        remoteTransfer: {
          originOs: 'windows',
          targetOs: 'linux',
          portMode: 'auto',
          portReport: {
            sourceOs: 'windows',
            targetOs: 'linux',
            crossOs: true,
            compatible: true,
            sourceShell: 'powershell',
            targetShell: 'bash',
            shellTranslationHints: [],
            missingToolchains: [],
            deferredChecks: ['Verify Windows WebView2 E2E on local host'],
            warnings: ['PowerShell scripts need bash translation'],
            manifestXml: '',
          },
        },
      },
    });

    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    // Host OS pill & pending offline outbox badge in header
    expect(screen.getByTestId('remote-header-host-profile')).toHaveTextContent('linux · x86_64');
    expect(screen.getByTestId('remote-header-outbox-badge')).toHaveTextContent('2 queued');

    // Origin OS provenance pill & expandable deferred-checks/warnings notice
    expect(screen.getByTestId('remote-thread-provenance-badge')).toHaveTextContent(
      'Ported from windows → linux'
    );
    await user.click(screen.getByTestId('remote-thread-port-details-toggle'));
    const portDetails = screen.getByTestId('remote-thread-port-details');
    expect(portDetails).toHaveTextContent('Verify Windows WebView2 E2E on local host');
    expect(portDetails).toHaveTextContent('PowerShell scripts need bash translation');

    // Inline thread rename
    await user.click(screen.getByTestId('remote-thread-rename-btn'));
    const renameInput = screen.getByTestId('remote-thread-rename-input');
    await user.clear(renameInput);
    await user.type(renameInput, 'Linux CI fix');
    await user.click(screen.getByTestId('remote-thread-rename-save'));
    expect(session.renameThread).toHaveBeenCalledWith('th-1', 'Linux CI fix');

    // Pull back to local popover & toggles
    await user.click(screen.getByTestId('remote-thread-pull-back-btn'));
    expect(screen.getByTestId('remote-thread-pull-back-popover')).toBeInTheDocument();
    expect(screen.getByTestId('pull-back-include-dirty')).toBeChecked();
    expect(screen.getByTestId('pull-back-create-worktree')).toBeChecked();
    await user.click(screen.getByTestId('pull-back-include-dirty'));
    await user.click(screen.getByTestId('pull-back-confirm-btn'));
    await waitFor(() => {
      expect(session.pullBackActiveThread).toHaveBeenCalledWith({
        includeDirty: false,
        createWorktree: true,
      });
    });
    expect(screen.getByTestId('remote-thread-pull-back-success')).toHaveTextContent(
      'remote-pull/th-1'
    );

    // Clone on node panel in left rail (expand rail first)
    await user.click(screen.getByTestId('remote-rail-toggle-btn'));
    await user.click(screen.getByTestId('remote-clone-toggle-btn'));
    expect(screen.getByTestId('remote-clone-panel')).toBeInTheDocument();
    await user.type(
      screen.getByTestId('remote-clone-url-input'),
      'https://github.com/org/demo.git'
    );
    await user.type(screen.getByTestId('remote-clone-branch-input'), 'feat/test');
    await user.click(screen.getByTestId('remote-clone-submit-btn'));
    await waitFor(() => {
      expect(session.cloneWorkspace).toHaveBeenCalledWith({
        gitUrl: 'https://github.com/org/demo.git',
        branch: 'feat/test',
      });
    });
  });

  it('operates the Remote Terminal tab (start, output streaming, write, interrupt, kill, and ESTOP guard)', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    const { rerender } = render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    await user.click(screen.getByTestId('remote-tab-terminal'));
    expect(screen.getByTestId('remote-terminal-pane')).toBeInTheDocument();

    // Start PTY session
    await user.click(screen.getByTestId('remote-terminal-start-btn'));
    await waitFor(() => {
      expect(mockRemoteTerminalStart).toHaveBeenCalledWith('node-vps-1', {
        workspaceId: 'ws-1',
        cols: 100,
        rows: 28,
      });
    });

    // Stream terminal.output event
    await waitFor(() => {
      expect(terminalEventListeners.size).toBeGreaterThan(0);
    });
    act(() => {
      for (const listener of terminalEventListeners) {
        listener({
          nodeId: 'node-vps-1',
          event: 'terminal.output',
          payload: { sessionId: 'term-1', data: 'ubuntu@vps:/srv/kite$ ' },
        });
      }
    });
    await waitFor(() => {
      expect(screen.getByTestId('remote-terminal-output')).toHaveTextContent(
        'ubuntu@vps:/srv/kite$'
      );
    });

    // Write command + interrupt + kill
    const termInput = screen.getByTestId('remote-terminal-input');
    await user.type(termInput, 'ls -la{Enter}');
    expect(mockRemoteTerminalWrite).toHaveBeenCalledWith('node-vps-1', 'term-1', 'ls -la\n');

    await user.click(screen.getByTestId('remote-terminal-interrupt-btn'));
    expect(mockRemoteTerminalWrite).toHaveBeenCalledWith('node-vps-1', 'term-1', '\x03');

    await user.click(screen.getByTestId('remote-terminal-kill-btn'));
    await waitFor(() => {
      expect(mockRemoteTerminalKill).toHaveBeenCalledWith('node-vps-1', 'term-1');
    });

    // ESTOP active halts terminal and disables starting new sessions
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        bootstrap: {
          ...makeSession().bootstrap!,
          estop: { active: true, reason: 'Operator emergency hold' },
        },
      })
    );
    rerender(
      <RemoteNodeWorkspaceView nodeId="node-vps-1" initialTab="terminal" onClose={vi.fn()} />
    );
    expect(screen.getByTestId('remote-terminal-estop-banner')).toHaveTextContent(
      'Operator emergency hold'
    );
    expect(screen.getByTestId('remote-terminal-start-btn')).toBeDisabled();
  });

  it('displays Repo Freshness pill in RemoteWorkspaceHeader and runs safe fast-forward', async () => {
    const user = userEvent.setup();
    const mockFastForward = vi.fn().mockResolvedValue({ ok: true, fastForwarded: true });
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        repoFreshness: {
          nodeId: 'node-vps-1',
          workspaceId: 'ws-1',
          workspaceName: 'kite',
          matchedLocalWorkspaceName: 'kite',
          gitRemote: 'git@github.com:org/kite.git',
          remoteBranch: 'main',
          remoteHeadSha: '1111111',
          remoteDirtyCount: 0,
          remoteAhead: 0,
          remoteBehind: 2,
          primaryBranch: 'main',
          primaryHeadSha: '2222222',
          primaryAhead: 0,
          primaryBehind: 0,
          primaryDirtyCount: 0,
          status: 'behind',
          canFastForward: true,
          reason: '2 commits behind primary',
        },
        fastForwardingWorkspace: false,
        fastForwardWorkspace: mockFastForward,
      })
    );

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    const pill = screen.getByTestId('remote-header-freshness-pill');
    expect(pill).toHaveTextContent('Behind (2)');
    expect(pill).toHaveAttribute('data-freshness', 'behind');

    await user.click(screen.getByTestId('remote-header-fast-forward-btn'));
    expect(mockFastForward).toHaveBeenCalledTimes(1);
  });

  it('auto-attaches to an active remote terminal with replay hydration and updates CWD live on terminal.cwd', async () => {
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(makeSession());
    mockRemoteTerminalList.mockResolvedValueOnce({
      ok: true,
      terminals: [
        {
          sessionId: 'term-reattach-1',
          workspaceId: 'ws-1',
          cwd: '/srv/kite',
          cols: 100,
          rows: 28,
        },
      ],
    });
    mockRemoteTerminalAttach.mockResolvedValueOnce({
      ok: true,
      sessionId: 'term-reattach-1',
      cwd: '/srv/kite',
      cols: 100,
      rows: 28,
      replay: 'cached prompt$ ls\nREADME.md\n',
      snapshotLines: [],
    });

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" initialTab="terminal" onClose={vi.fn()} />);

    await waitFor(() => {
      expect(mockRemoteTerminalList).toHaveBeenCalledWith('node-vps-1');
      expect(mockRemoteTerminalAttach).toHaveBeenCalledWith('node-vps-1', 'term-reattach-1');
    });

    await waitFor(() => {
      expect(screen.getByTestId('remote-terminal-output')).toHaveTextContent('cached prompt$ ls');
      expect(screen.getByTestId('remote-terminal-output')).toHaveTextContent('README.md');
    });
    expect(screen.getByTestId('remote-terminal-status-badge')).toHaveAttribute('data-status', 'running');
    expect(screen.getByTitle('/srv/kite')).toBeInTheDocument();

    act(() => {
      for (const listener of terminalEventListeners) {
        listener({
          nodeId: 'node-vps-1',
          event: 'terminal.cwd',
          payload: { sessionId: 'term-reattach-1', cwd: '/srv/kite/src-tauri' },
        });
      }
    });

    await waitFor(() => {
      expect(screen.getByTitle('/srv/kite/src-tauri')).toBeInTheDocument();
    });
  });

  it('renders structured header tracks and composer card inside the frosted remote-ws shell', () => {
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        hostProfile: {
          os: 'linux',
          arch: 'x86_64',
          defaultShell: '/bin/bash',
          guiCapable: false,
          hostName: 'my-vps',
          toolchains: [],
          providers: [],
          mcpServers: [],
        } as unknown as UseRemoteNodeSessionResult['hostProfile'],
        branchInfo: { current: 'feat/very-long-branch-name-for-header-wrap', branches: ['main'] },
      })
    );

    const { container } = render(
      <RemoteNodeWorkspaceView nodeId="node-vps-1" initialTab="thread" onClose={vi.fn()} />
    );

    const root = container.querySelector('.remote-ws');
    expect(root).not.toBeNull();
    const header = container.querySelector('.remote-ws__header');
    expect(header).not.toBeNull();
    expect(header?.querySelector('.remote-ws__header-lead')).not.toBeNull();
    expect(header?.querySelector('.remote-ws__segmented-tabs')).not.toBeNull();
    expect(header?.querySelector('.remote-ws__header-actions')).not.toBeNull();
    expect(screen.getByTestId('remote-header-version-drift')).toBeInTheDocument();
    expect(screen.getByTestId('remote-active-branch-badge')).toBeInTheDocument();
    expect(container.querySelector('.remote-ws__composer-card')).not.toBeNull();
  });
});
