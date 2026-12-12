import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type { RemoteNodeInfo } from '../../../lib/ipc/remote';
import type { UseRemoteNodeSessionResult } from '../../../hooks/useRemoteNodeSession';
import { RemoteNodeWorkspaceView } from './RemoteNodeWorkspaceView';

const mockUseRemoteNodes = vi.fn();
const mockUseRemoteNodeSession = vi.fn();
const mockOpenSettingsTab = vi.fn();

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

function makeNode(overrides: Partial<RemoteNodeInfo> = {}): RemoteNodeInfo {
  return {
    id: 'node-vps-1',
    name: 'Build VPS',
    baseUrl: 'https://my-vps.tailnet.ts.net',
    deviceId: 'dev-1',
    hostName: 'my-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.124',
    status: 'connected',
    latencyMs: 24,
    lastConnectedAtUnixMs: 1_760_000_000_000,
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
      appVersion: '0.1.124',
      workspaces: [
        { id: 'ws-1', name: 'kite', path: '/srv/kite', branch: 'feat/remote' },
        { id: 'ws-2', name: 'docs', path: '/srv/docs', branch: 'main' },
      ],
      agents: [{ id: 'ag-1', name: 'Builder', role: 'hunter' }],
      providerModels: { openai: ['gpt-5'], anthropic: ['claude-sonnet'] },
      liveRuns: [{ threadId: 'th-1', title: 'Fix build', status: 'running', workspaceId: 'ws-1' }],
      pendingApprovals: [
        {
          threadId: 'th-1',
          title: 'Fix build',
          profileId: 'ag-1',
          approval: {
            id: 'apr-1',
            title: 'Run cargo check',
            command: 'cargo check --bins',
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
          title: 'Run cargo check',
          command: 'cargo check --bins',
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
      items: [
        { id: 'item-1', kind: 'user', text: 'Check build status' },
        { id: 'item-2', kind: 'assistant', text: 'Inspecting workspace now.' },
        { id: 'item-3', kind: 'tool', toolName: 'shell', text: 'cargo check' },
      ],
      pendingApproval: {
        id: 'apr-1',
        title: 'Run cargo check',
        command: 'cargo check --bins',
      },
    },
    streamingDelta: 'Compiling kite-code...',
    branchInfo: { current: 'feat/remote', branches: ['main', 'feat/remote'] },
    changes: [
      { path: 'src/main.ts', status: 'modified', unstaged: true, additions: 12, deletions: 4 },
      { path: 'README.md', status: 'untracked', untracked: true },
    ],
    selectedDiffPath: null,
    activeDiff: null,
    diffBinary: false,
    diffTruncated: false,
    diffLoading: false,
    loading: false,
    threadLoading: false,
    sending: false,
    error: null,
    actionError: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    selectWorkspace: vi.fn().mockResolvedValue(undefined),
    setThreadFilter: vi.fn().mockResolvedValue(undefined),
    selectThread: vi.fn().mockResolvedValue(undefined),
    createThread: vi.fn().mockResolvedValue({
      id: 'th-new',
      title: 'New thread',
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

  it('renders header, node switcher, branch copy, workspaces, threads, transcript, and live streamingDelta', async () => {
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
    expect(screen.getByTestId('remote-thread-row-th-1')).toHaveTextContent('3 files');
    expect(screen.getByTestId('thread-approval-badge-th-1')).toBeInTheDocument();
    expect(screen.getByTestId('remote-thread-item-item-1')).toHaveTextContent('Check build status');
    expect(screen.getByTestId('remote-thread-item-item-3')).toHaveTextContent('Tool · shell');
    expect(screen.getByTestId('remote-thread-streaming-delta')).toHaveTextContent(
      'Compiling kite-code...'
    );

    await user.click(screen.getByTestId('remote-header-copy-git-pull'));
    expect(writeTextSpy).toHaveBeenCalledWith(
      'git fetch origin && git checkout feat/remote'
    );
    expect(screen.getByTestId('remote-header-copy-git-pull')).toHaveTextContent('Copied');

    await user.click(screen.getByTestId('remote-sync-config-btn'));
    expect(syncConfig).toHaveBeenCalledWith('node-vps-1', 'merge');

    await user.click(screen.getByTestId('remote-manage-nodes-btn'));
    expect(mockOpenSettingsTab).toHaveBeenCalledWith('remote');

    await user.click(screen.getByTestId('remote-node-switcher-node-vps-2'));
    expect(onSelectNode).toHaveBeenCalledWith('node-vps-2');

    await user.click(screen.getByTestId('remote-back-to-local-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('creates a new thread, sends a prompt, and cancels an active run', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    await user.click(screen.getByTestId('remote-new-thread-btn'));
    expect(screen.getByTestId('remote-new-thread-creator')).toBeInTheDocument();

    await user.click(screen.getByTestId('creator-workspace-ws-2'));
    await user.click(screen.getByTestId('creator-kind-agent'));
    await user.click(screen.getByTestId('creator-agent-ag-1'));
    await user.click(screen.getByTestId('creator-provider-openai'));
    await user.click(screen.getByTestId('creator-submit-btn'));

    await waitFor(() => {
      expect(session.createThread).toHaveBeenCalledWith({
        kind: 'agent',
        workspaceId: 'ws-2',
        agentId: 'ag-1',
        provider: 'openai',
      });
    });

    const composer = screen.getByTestId('remote-thread-composer');
    await user.type(composer, 'Run unit tests');
    await user.click(screen.getByTestId('remote-thread-send-btn'));
    expect(session.sendPrompt).toHaveBeenCalledWith('Run unit tests');

    await user.click(screen.getByTestId('remote-thread-stop-btn'));
    expect(session.cancelActiveRun).toHaveBeenCalledTimes(1);
  });

  it('resolves pending HITL approvals from inline thread bar and Approvals tab', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    mockUseRemoteNodes.mockReturnValue(makeNodesHook());
    mockUseRemoteNodeSession.mockReturnValue(session);

    render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

    await user.click(screen.getByTestId('inline-approval-allow-once'));
    expect(session.resolveApproval).toHaveBeenCalledWith('th-1', 'allowOnce', 'apr-1');

    await user.click(screen.getByTestId('remote-tab-approvals'));
    expect(screen.getByTestId('remote-approvals-pane')).toBeInTheDocument();
    expect(screen.getByTestId('remote-approval-card-th-1')).toHaveTextContent(
      'cargo check --bins'
    );

    await user.click(screen.getByTestId('approval-deny-th-1'));
    expect(session.resolveApproval).toHaveBeenCalledWith('th-1', 'deny', 'apr-1');

    await user.click(screen.getByTestId('approval-open-thread-th-1'));
    expect(session.selectThread).toHaveBeenCalledWith('th-1');
    expect(screen.getByTestId('remote-thread-pane')).toBeInTheDocument();
  });

  it('switches to Changes tab, loads changes, selects a file, and renders its unified diff', async () => {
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

    await user.click(screen.getByTestId('remote-change-file-README.md'));
    expect(session.selectDiffFile).toHaveBeenCalledWith('README.md', true);

    const diffViewer = screen.getByTestId('remote-changes-diff-viewer');
    expect(diffViewer).toHaveTextContent('-const a = 1;');
    expect(diffViewer).toHaveTextContent('+const a = 2;');
  });

  it('renders disconnected banner with 1-click Connect, handles empty nodes, and supports ES locale', async () => {
    const user = userEvent.setup();
    const connect = vi.fn().mockResolvedValue({ node: makeNode({ status: 'connected' }) });
    const session = makeSession({ error: 'Connection dropped' });

    mockUseRemoteNodes.mockReturnValue(
      makeNodesHook({
        nodes: [makeNode({ status: 'disconnected', latencyMs: null, lastError: 'Offline' })],
        connect,
      })
    );
    mockUseRemoteNodeSession.mockReturnValue(session);

    setAppLocale('es');
    const { rerender } = render(<RemoteNodeWorkspaceView nodeId="node-vps-1" onClose={vi.fn()} />);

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
    await user.click(screen.getByTestId('remote-empty-manage-nodes'));
    expect(mockOpenSettingsTab).toHaveBeenCalledWith('remote');
  });
});
