import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import type { RemoteNodeInfo, RemoteThreadDetail } from '../../../lib/ipc/remote';
import type { UseRemoteNodeSessionResult } from '../../../hooks/useRemoteNodeSession';
import { InlineRemoteThreadView } from './InlineRemoteThreadView';

const mockUseRemoteNodes = vi.fn();
const mockUseRemoteNodeSession = vi.fn();
const mockOpenRemoteWorkspace = vi.fn();

vi.mock('../../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

vi.mock('../../../hooks/useRemoteNodeSession', () => ({
  useRemoteNodeSession: (nodeId: string | null, initial?: unknown) =>
    mockUseRemoteNodeSession(nodeId, initial),
}));

vi.mock('../../../lib/remoteNodeNav', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/remoteNodeNav')>();
  return {
    ...actual,
    openRemoteWorkspace: (...args: unknown[]) => mockOpenRemoteWorkspace(...args),
  };
});

vi.mock('../chat/UnifiedDiffView', () => ({
  UnifiedDiffView: ({ diff, filePath }: { diff: string; filePath?: string }) => (
    <div data-testid="mock-unified-diff-view" data-file-path={filePath ?? ''}>
      <pre>{diff}</pre>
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
    appVersion: '0.1.133',
    status: 'connected',
    latencyMs: 22,
    lastConnectedAtUnixMs: Date.now() - 10_000,
    lastError: null,
    hasToken: true,
    autoConnect: true,
    hostProfile: {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: '/bin/bash',
      guiCapable: false,
      toolchains: ['git', 'node'],
      providers: ['antigravity'],
      mcpServers: ['kite-dispatch'],
      hostName: 'Kite VPS',
      appVersion: '0.1.133',
      detectedAtUnixMs: Date.now(),
    },
    ...overrides,
  };
}

function makeThreadDetail(overrides: Partial<RemoteThreadDetail> = {}): RemoteThreadDetail {
  return {
    id: 'thr-remote-1',
    workspaceId: 'ws-remote-1',
    title: 'Fix VPS auth middleware',
    status: 'idle',
    items: [
      {
        id: 'msg-1',
        kind: 'user',
        text: 'Check the middleware token check',
        timestamp: Date.now() - 5000,
      },
      {
        id: 'msg-2',
        kind: 'assistant',
        text: 'Cached response: verified token expiry check.',
        timestamp: Date.now() - 2000,
      },
    ],
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<UseRemoteNodeSessionResult> = {}
): UseRemoteNodeSessionResult {
  return {
    bootstrap: {
      appVersion: '0.1.133',
      providerModels: {},
      hostProfile: { os: 'linux', arch: 'x86_64', defaultShell: '/bin/bash', guiCapable: false },
    } as unknown as UseRemoteNodeSessionResult['bootstrap'],
    workspaces: [
      {
        id: 'ws-remote-1',
        name: 'kite-server',
        displayName: 'kite-server',
        path: '/srv/kite-server',
      },
    ],
    agents: [],
    liveRuns: [],
    pendingApprovals: [],
    selectedWorkspaceId: 'ws-remote-1',
    threadFilter: 'all',
    threads: [
      {
        id: 'thr-remote-1',
        workspaceId: 'ws-remote-1',
        title: 'Fix VPS auth middleware',
        status: 'idle',
        updatedAtUnixMs: Date.now(),
      },
    ],
    selectedThreadId: 'thr-remote-1',
    activeThread: makeThreadDetail(),
    streamingDelta: '',
    branchInfo: { current: 'feat/auth-fix', branches: ['main', 'feat/auth-fix'] },
    changesUpstream: null,
    changes: [
      {
        path: 'src/auth.ts',
        status: 'M',
        staged: false,
        unstaged: true,
        untracked: false,
        additions: 4,
        deletions: 1,
      },
    ],
    selectedDiffPath: null,
    activeDiff: null,
    diffBinary: false,
    diffTruncated: false,
    diffLoading: false,
    contextSummary: null,
    subagentsSnapshot: null,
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
    hostProfile: {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: '/bin/bash',
      guiCapable: false,
      toolchains: ['git', 'node'],
      providers: ['antigravity'],
      mcpServers: ['kite-dispatch'],
      hostName: 'Kite VPS',
      appVersion: '0.1.133',
      detectedAtUnixMs: Date.now(),
    },
    pendingOutboxCount: 0,
    syncState: 'idle',
    isThreadRevalidating: false,
    refresh: vi.fn().mockResolvedValue(undefined),
    selectWorkspace: vi.fn().mockResolvedValue(undefined),
    setThreadFilter: vi.fn(),
    selectThread: vi.fn().mockResolvedValue(null),
    createThread: vi.fn().mockResolvedValue(null),
    sendPrompt: vi.fn().mockResolvedValue(null),
    cancelActiveRun: vi.fn().mockResolvedValue(true),
    resolveApproval: vi.fn().mockResolvedValue(null),
    loadEarlierMessages: vi.fn().mockResolvedValue(null),
    configureThread: vi.fn().mockResolvedValue(null),
    loadChanges: vi.fn().mockResolvedValue([]),
    selectDiffFile: vi.fn().mockResolvedValue(null),
    loadOverview: vi.fn().mockResolvedValue(undefined),
    stopSubagent: vi.fn().mockResolvedValue(null),
    runPlaybook: vi.fn().mockResolvedValue(null),
    controlCampaign: vi.fn().mockResolvedValue(null),
    gitFetchWorkspace: vi.fn().mockResolvedValue(null),
    gitPullWorkspace: vi.fn().mockResolvedValue(null),
    checkNodeUpdate: vi.fn().mockResolvedValue(null),
    runNodeUpdate: vi.fn().mockResolvedValue(null),
    renameThread: vi.fn().mockResolvedValue({ ok: true, threadId: 'thr-remote-1', title: 'Renamed' }),
    clearError: vi.fn(),
    ...overrides,
  };
}

describe('InlineRemoteThreadView', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [makeNode()],
      loading: false,
      error: null,
      busyNodeId: null,
      busyAction: null,
      lastSyncByNodeId: {},
      refresh: vi.fn(),
      connect: vi.fn().mockResolvedValue({ node: makeNode() }),
      disconnect: vi.fn(),
      remove: vi.fn(),
      setAutoConnect: vi.fn(),
      syncConfig: vi.fn(),
    });
    mockUseRemoteNodeSession.mockReturnValue(makeSession());
    mockOpenRemoteWorkspace.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders cached thread messages immediately with host & sync pill and no nested sidebar', () => {
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        threadLoading: true,
        isThreadRevalidating: true,
        syncState: 'syncing',
      })
    );

    const { container } = render(
      <InlineRemoteThreadView
        nodeId="node-vps-1"
        workspaceId="ws-remote-1"
        threadId="thr-remote-1"
      />
    );

    expect(screen.getByTestId('inline-remote-thread-view')).toBeTruthy();
    expect(container.querySelector('.remote-ws__rail')).toBeNull();
    expect(screen.getByText('Cached response: verified token expiry check.')).toBeTruthy();
    expect(screen.queryByText('Loading thread…')).toBeNull();

    const hostPill = screen.getByTestId('inline-remote-host-pill');
    expect(hostPill.textContent).toContain('Build VPS');
    expect(hostPill.textContent).toContain('linux');
    expect(hostPill.textContent).toContain('feat/auth-fix');
    expect(screen.getByTestId('inline-remote-sync-indicator').textContent).toContain('Syncing…');
  });

  it('switches inline tabs between Chat, Diffs, and Terminal', async () => {
    const user = userEvent.setup();
    const loadChanges = vi.fn().mockResolvedValue([]);
    mockUseRemoteNodeSession.mockReturnValue(makeSession({ loadChanges }));

    render(
      <InlineRemoteThreadView
        nodeId="node-vps-1"
        workspaceId="ws-remote-1"
        threadId="thr-remote-1"
      />
    );

    expect(screen.getByTestId('inline-remote-changes-count').textContent).toBe('1');
    expect(screen.getByText('Cached response: verified token expiry check.')).toBeTruthy();

    await user.click(screen.getByTestId('inline-remote-tab-changes'));
    expect(screen.getByText('auth.ts')).toBeTruthy();
    expect(loadChanges).toHaveBeenCalledWith('ws-remote-1');

    await user.click(screen.getByTestId('inline-remote-tab-terminal'));
    expect(screen.getByText('Remote Terminal')).toBeTruthy();

    await user.click(screen.getByTestId('inline-remote-tab-thread'));
    expect(screen.getByText('Cached response: verified token expiry check.')).toBeTruthy();
  });

  it('dispatches openRemoteWorkspace with mode node-ops when clicking Node Ops', async () => {
    const user = userEvent.setup();
    render(
      <InlineRemoteThreadView
        nodeId="node-vps-1"
        workspaceId="ws-remote-1"
        threadId="thr-remote-1"
      />
    );

    await user.click(screen.getByTestId('inline-remote-node-ops-btn'));
    expect(mockOpenRemoteWorkspace).toHaveBeenCalledWith({
      nodeId: 'node-vps-1',
      workspaceId: 'ws-remote-1',
      threadId: 'thr-remote-1',
      tab: 'overview',
      mode: 'node-ops',
    });
  });

  it('shows offline queued indicator and reconnect card when disconnected without cached thread', () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [makeNode({ status: 'disconnected', pendingOutboxCount: 2 })],
      loading: false,
      error: null,
      busyNodeId: null,
      busyAction: null,
      lastSyncByNodeId: {},
      refresh: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      remove: vi.fn(),
      setAutoConnect: vi.fn(),
      syncConfig: vi.fn(),
    });
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        activeThread: null,
        pendingOutboxCount: 2,
        threadLoading: false,
      })
    );

    render(
      <InlineRemoteThreadView
        nodeId="node-vps-1"
        workspaceId="ws-remote-1"
        threadId="thr-remote-1"
      />
    );

    expect(screen.getByTestId('inline-remote-sync-indicator').textContent).toContain(
      'Offline · 2 queued'
    );
    expect(screen.getByTestId('inline-remote-reconnect-card')).toBeTruthy();
    expect(screen.getByTestId('inline-remote-reconnect-btn')).toBeTruthy();
  });

  it('renders Repo Freshness pill and triggers non-destructive fast-forward when allowed', async () => {
    const user = userEvent.setup();
    const mockFastForward = vi.fn().mockResolvedValue({ ok: true, fastForwarded: true });
    mockUseRemoteNodes.mockReturnValue({
      nodes: [makeNode()],
      loading: false,
      error: null,
      busyNodeId: null,
      busyAction: null,
      lastSyncByNodeId: {},
      refresh: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      remove: vi.fn(),
      setAutoConnect: vi.fn(),
      syncConfig: vi.fn(),
    });
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        repoFreshness: {
          nodeId: 'node-vps-1',
          workspaceId: 'ws-remote-1',
          workspaceName: 'kite',
          matchedLocalWorkspaceName: 'kite',
          gitRemote: 'git@github.com:org/kite.git',
          remoteBranch: 'main',
          remoteHeadSha: '1111111',
          remoteDirtyCount: 0,
          remoteAhead: 0,
          remoteBehind: 3,
          primaryBranch: 'main',
          primaryHeadSha: '2222222',
          primaryAhead: 0,
          primaryBehind: 0,
          primaryDirtyCount: 0,
          status: 'behind',
          canFastForward: true,
          reason: '3 commits behind primary',
        },
        fastForwardingWorkspace: false,
        fastForwardWorkspace: mockFastForward,
      })
    );

    const { rerender } = render(
      <InlineRemoteThreadView
        nodeId="node-vps-1"
        workspaceId="ws-remote-1"
        threadId="thr-remote-1"
      />
    );

    const pill = screen.getByTestId('inline-remote-freshness-pill');
    expect(pill).toHaveTextContent('Behind (3)');
    expect(pill).toHaveAttribute('data-freshness', 'behind');

    const ffBtn = screen.getByTestId('inline-remote-fast-forward-btn');
    await user.click(ffBtn);
    expect(mockFastForward).toHaveBeenCalledWith('ws-remote-1');

    // When dirty (canFastForward: false), Fast-forward button is absent
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        repoFreshness: {
          nodeId: 'node-vps-1',
          workspaceId: 'ws-remote-1',
          workspaceName: 'kite',
          matchedLocalWorkspaceName: 'kite',
          gitRemote: 'git@github.com:org/kite.git',
          remoteBranch: 'main',
          remoteHeadSha: '1111111',
          remoteDirtyCount: 2,
          remoteAhead: 0,
          remoteBehind: 1,
          primaryBranch: 'main',
          primaryHeadSha: '2222222',
          primaryAhead: 0,
          primaryBehind: 0,
          primaryDirtyCount: 0,
          status: 'dirty',
          canFastForward: false,
          reason: 'Working tree has uncommitted changes',
        },
      })
    );
    rerender(
      <InlineRemoteThreadView
        nodeId="node-vps-1"
        workspaceId="ws-remote-1"
        threadId="thr-remote-1"
      />
    );
    expect(screen.getByTestId('inline-remote-freshness-pill')).toHaveTextContent('Dirty (2)');
    expect(screen.queryByTestId('inline-remote-fast-forward-btn')).toBeNull();
  });

  it('renders frosted inline-remote-view shell, truncates long branch names, and renders composer card', () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [makeNode()],
      busyNodeId: null,
      busyAction: null,
      refresh: vi.fn(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      remove: vi.fn(),
      setAutoConnect: vi.fn(),
      syncConfig: vi.fn(),
    });
    mockUseRemoteNodeSession.mockReturnValue(
      makeSession({
        branchInfo: {
          current: 'feat/extremely-long-remote-branch-name-that-should-truncate',
          branches: ['main'],
        },
      })
    );

    const { container } = render(
      <InlineRemoteThreadView
        nodeId="node-vps-1"
        workspaceId="ws-remote-1"
        threadId="thr-remote-1"
      />
    );

    expect(screen.getByTestId('inline-remote-thread-view')).toHaveClass('inline-remote-view');
    const header = container.querySelector('.inline-remote-header');
    expect(header?.querySelector('.inline-remote-header__lead')).not.toBeNull();
    expect(header?.querySelector('.inline-remote-header__actions')).not.toBeNull();
    const branchEl = container.querySelector('.inline-remote-header__host-branch .remote-ws__truncate');
    expect(branchEl).not.toBeNull();
    expect(branchEl).toHaveTextContent('feat/extremely-long-remote-branch-name-that-should-truncate');
    expect(container.querySelector('.remote-ws__composer-card')).not.toBeNull();
  });
});
