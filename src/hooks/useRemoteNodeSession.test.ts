import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type {
  HostProfile,
  RemoteBootstrapPayload,
  RemoteNodeEventEnvelope,
  RemoteNodeInfo,
  RemoteThreadDetail,
  RemoteThreadSummary,
} from '../lib/ipc/remote';
import {
  CLOSE_REMOTE_WORKSPACE_EVENT,
  closeRemoteWorkspace,
  consumeRemoteWorkspaceHint,
  OPEN_REMOTE_WORKSPACE_EVENT,
  openRemoteWorkspace,
} from '../lib/remoteNodeNav';

const {
  mockRemoteNodeBootstrap,
  mockRemoteNodeListThreads,
  mockRemoteNodeLoadThread,
  mockRemoteNodeCreateThread,
  mockRemoteNodeConfigureThread,
  mockRemoteNodeSendMessage,
  mockRemoteNodeCancelThread,
  mockRemoteNodeApprove,
  mockRemoteNodeWorkspaceBranches,
  mockRemoteNodeWorkspaceChanges,
  mockRemoteNodeFileDiff,
  mockRemoteNodeContextSummary,
  mockRemoteNodeListSubagents,
  mockRemoteNodeStopSubagent,
  mockRemoteNodeListPlaybooks,
  mockRemoteNodeRunPlaybook,
  mockRemoteNodeListCampaigns,
  mockRemoteNodeCampaignAction,
  mockRemoteNodeReplayEvents,
  mockCallRemoteNodeRpc,
  mockPullBackRemoteThread,
  mockRenameRemoteThread,
  mockCloneWorkspaceOnRemoteNode,
  mockOnRemoteNodesChanged,
  mockOnRemoteNodeEvent,
} = vi.hoisted(() => ({
  mockRemoteNodeBootstrap: vi.fn(),
  mockRemoteNodeListThreads: vi.fn(),
  mockRemoteNodeLoadThread: vi.fn(),
  mockRemoteNodeCreateThread: vi.fn(),
  mockRemoteNodeConfigureThread: vi.fn(),
  mockRemoteNodeSendMessage: vi.fn(),
  mockRemoteNodeCancelThread: vi.fn(),
  mockRemoteNodeApprove: vi.fn(),
  mockRemoteNodeWorkspaceBranches: vi.fn(),
  mockRemoteNodeWorkspaceChanges: vi.fn(),
  mockRemoteNodeFileDiff: vi.fn(),
  mockRemoteNodeContextSummary: vi.fn(),
  mockRemoteNodeListSubagents: vi.fn(),
  mockRemoteNodeStopSubagent: vi.fn(),
  mockRemoteNodeListPlaybooks: vi.fn(),
  mockRemoteNodeRunPlaybook: vi.fn(),
  mockRemoteNodeListCampaigns: vi.fn(),
  mockRemoteNodeCampaignAction: vi.fn(),
  mockRemoteNodeReplayEvents: vi.fn(),
  mockCallRemoteNodeRpc: vi.fn(),
  mockPullBackRemoteThread: vi.fn(),
  mockRenameRemoteThread: vi.fn(),
  mockCloneWorkspaceOnRemoteNode: vi.fn(),
  mockOnRemoteNodesChanged: vi.fn(),
  mockOnRemoteNodeEvent: vi.fn(),
}));

vi.mock('../lib/ipc/remote', () => ({
  remoteNodeBootstrap: mockRemoteNodeBootstrap,
  remoteNodeListThreads: mockRemoteNodeListThreads,
  remoteNodeLoadThread: mockRemoteNodeLoadThread,
  remoteNodeCreateThread: mockRemoteNodeCreateThread,
  remoteNodeConfigureThread: mockRemoteNodeConfigureThread,
  remoteNodeSendMessage: mockRemoteNodeSendMessage,
  remoteNodeCancelThread: mockRemoteNodeCancelThread,
  remoteNodeApprove: mockRemoteNodeApprove,
  remoteNodeWorkspaceBranches: mockRemoteNodeWorkspaceBranches,
  remoteNodeWorkspaceChanges: mockRemoteNodeWorkspaceChanges,
  remoteNodeFileDiff: mockRemoteNodeFileDiff,
  remoteNodeContextSummary: mockRemoteNodeContextSummary,
  remoteNodeListSubagents: mockRemoteNodeListSubagents,
  remoteNodeStopSubagent: mockRemoteNodeStopSubagent,
  remoteNodeListPlaybooks: mockRemoteNodeListPlaybooks,
  remoteNodeRunPlaybook: mockRemoteNodeRunPlaybook,
  remoteNodeListCampaigns: mockRemoteNodeListCampaigns,
  remoteNodeCampaignAction: mockRemoteNodeCampaignAction,
  remoteNodeReplayEvents: mockRemoteNodeReplayEvents,
  callRemoteNodeRpc: mockCallRemoteNodeRpc,
  pullBackRemoteThread: mockPullBackRemoteThread,
  renameRemoteThread: mockRenameRemoteThread,
  cloneWorkspaceOnRemoteNode: mockCloneWorkspaceOnRemoteNode,
  onRemoteNodesChanged: mockOnRemoteNodesChanged,
  onRemoteNodeEvent: mockOnRemoteNodeEvent,
}));

import {
  extractFileDiffText,
  normalizeWorkspaceChanges,
  useRemoteNodeSession,
} from './useRemoteNodeSession';
import { resetRemoteNodeStoreForTest } from '../lib/remote/remoteNodeStore';

function makeBootstrap(overrides: Partial<RemoteBootstrapPayload> = {}): RemoteBootstrapPayload {
  return {
    protocol: 'kite-remote/v1',
    locale: 'en',
    hostName: 'build-vps',
    appVersion: '0.1.124',
    workspaces: [
      { id: 'ws-1', name: 'kite', path: '/srv/kite', branch: 'main' },
      { id: 'ws-2', name: 'docs', path: '/srv/docs', branch: 'main' },
    ],
    agents: [
      { id: 'ag-1', name: 'Builder', role: 'hunter' },
    ],
    liveRuns: [{ threadId: 'th-1', title: 'Build fix', status: 'running', workspaceId: 'ws-1' }],
    pendingApprovals: [
      {
        threadId: 'th-1',
        title: 'Build fix',
        approval: { id: 'apr-1', title: 'Run cargo check' },
      },
    ],
    ...overrides,
  };
}

function makeSummary(overrides: Partial<RemoteThreadSummary> = {}): RemoteThreadSummary {
  return {
    id: 'th-1',
    title: 'Build fix',
    workspaceId: 'ws-1',
    status: 'running',
    updatedAtUnixMs: 1_760_000_000_000,
    itemCount: 2,
    ...overrides,
  };
}

function makeThreadDetail(overrides: Partial<RemoteThreadDetail> = {}): RemoteThreadDetail {
  return {
    id: 'th-1',
    title: 'Build fix',
    workspaceId: 'ws-1',
    status: 'idle',
    running: false,
    items: [
      { id: 'item-1', kind: 'user', text: 'Check tests' },
      { id: 'item-2', kind: 'assistant', text: 'Running checks now.' },
    ],
    pendingApproval: null,
    ...overrides,
  };
}

describe('useRemoteNodeSession', () => {
  let activeEventListener: ((ev: RemoteNodeEventEnvelope) => void) | null = null;
  let activeNodesListener: ((nodes: RemoteNodeInfo[]) => void) | null = null;
  let mockUnlisten: ReturnType<typeof vi.fn>;
  let mockUnlistenNodes: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    resetRemoteNodeStoreForTest();
    activeEventListener = null;
    activeNodesListener = null;
    mockUnlisten = vi.fn();
    mockUnlistenNodes = vi.fn();

    mockRemoteNodeBootstrap.mockResolvedValue(makeBootstrap());
    mockRemoteNodeListThreads.mockResolvedValue({
      summaries: [makeSummary()],
      liveRuns: [{ threadId: 'th-1', title: 'Build fix', status: 'running', workspaceId: 'ws-1' }],
    });
    mockRemoteNodeLoadThread.mockResolvedValue(makeThreadDetail());
    mockRemoteNodeWorkspaceBranches.mockResolvedValue({
      current: 'feat/remote',
      branches: ['main', 'feat/remote'],
    });
    mockRemoteNodeWorkspaceChanges.mockResolvedValue({
      branch: 'feat/remote',
      files: [
        { path: 'src/App.tsx', status: 'modified', staged: false, unstaged: true },
        { path: 'notes.md', status: 'untracked', staged: false, unstaged: true },
      ],
    });
    mockRemoteNodeFileDiff.mockResolvedValue({
      path: 'src/App.tsx',
      diff: '@@ -1,2 +1,2 @@\n-old\n+new',
      truncated: false,
    });
    mockRemoteNodeContextSummary.mockResolvedValue({
      workspaceId: 'ws-1',
      pulse: null,
      ledger: {
        totalRequests: 40,
        totalTokensSaved: 185000,
        rawTokens: 320000,
        compressedTokens: 135000,
        savingsPercent: 58,
        cacheHits: 28,
        cacheHitRate: 0.7,
        estimatedUsdSaved: 2.45,
      },
    });
    mockRemoteNodeListSubagents.mockResolvedValue({
      runs: [
        { subagentId: 'sub-1', threadId: 'th-1', role: 'sentinel', status: 'running' },
      ],
      activeCount: 1,
      totalCount: 1,
    });
    mockRemoteNodeStopSubagent.mockResolvedValue({ ok: true });
    mockRemoteNodeListPlaybooks.mockResolvedValue({
      playbooks: [{ id: 'pb-1', name: 'Nightly QA', stages: [{ id: 's1' }] }],
      runs: [],
    });
    mockRemoteNodeRunPlaybook.mockResolvedValue({ ok: true, run: { runId: 'run-pb-1', playbookId: 'pb-1', status: 'running' } });
    mockRemoteNodeListCampaigns.mockResolvedValue({
      campaigns: [{ id: 'camp-1', name: 'Hardening', status: 'running', currentStage: 'slice-2' }],
    });
    mockRemoteNodeCampaignAction.mockResolvedValue({
      campaign: { id: 'camp-1', name: 'Hardening', status: 'paused', currentStage: 'slice-2' },
    });
    mockRemoteNodeReplayEvents.mockResolvedValue({
      events: [],
      latestSeq: 0,
      oldestAvailableSeq: null,
      resyncRequired: false,
      truncated: false,
    });
    mockCallRemoteNodeRpc.mockResolvedValue({ ok: true });
    mockOnRemoteNodesChanged.mockImplementation(
      async (listener: (nodes: RemoteNodeInfo[]) => void) => {
        activeNodesListener = listener;
        return mockUnlistenNodes;
      }
    );
    mockOnRemoteNodeEvent.mockImplementation(
      async (listener: (ev: RemoteNodeEventEnvelope) => void) => {
        activeEventListener = listener;
        return mockUnlisten;
      }
    );
  });

  afterEach(() => {
    resetRemoteNodeStoreForTest();
    vi.restoreAllMocks();
  });

  it('loads bootstrap, threads, branches, and subscribes to initial thread with zero setInterval polling', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    const { result, unmount } = renderHook(() => useRemoteNodeSession('node-1'));

    // Spy BEFORE waitFor so we only inspect setInterval calls made by useRemoteNodeSession itself.
    expect(setIntervalSpy).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    expect(mockRemoteNodeBootstrap).toHaveBeenCalledWith('node-1');
    expect(mockRemoteNodeListThreads).toHaveBeenCalledWith('node-1', { workspaceId: 'ws-1' });
    expect(mockRemoteNodeWorkspaceBranches).toHaveBeenCalledWith('node-1', 'ws-1');
    expect(mockRemoteNodeLoadThread).toHaveBeenCalledWith('node-1', 'th-1', {
      subscribe: true,
      tailItems: 120,
    });
    expect(result.current.selectedWorkspaceId).toBe('ws-1');
    expect(result.current.branchInfo?.current).toBe('feat/remote');
    expect(result.current.pendingApprovals).toHaveLength(1);

    // Confirm zero background polling calls even if time advances.
    const bootstrapCallsAfterInit = mockRemoteNodeBootstrap.mock.calls.length;
    vi.useFakeTimers();
    try {
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(bootstrapCallsAfterInit);

    unmount();
    expect(mockUnlisten).toHaveBeenCalledTimes(1);
  });

  it('accumulates thread.delta streaming tokens and refreshes cleanly on thread.finished', async () => {
    const { result } = renderHook(() =>
      useRemoteNodeSession('node-1', { workspaceId: 'ws-1', threadId: 'th-1' })
    );

    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    // Event for another node or another thread is ignored
    act(() => {
      activeEventListener?.({
        nodeId: 'other-node',
        event: 'thread.delta',
        payload: { threadId: 'th-1', delta: 'IGNORED' },
      });
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.delta',
        payload: { threadId: 'other-thread', delta: 'IGNORED_THREAD' },
      });
    });
    expect(result.current.streamingDelta).toBe('');

    // Supports both direct delta/text and kite-remote/v1 events array deltas
    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.delta',
        payload: { threadId: 'th-1', delta: 'Hello ' },
      });
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.delta',
        payload: {
          threadId: 'th-1',
          events: [{ kind: 'delta', text: 'world!' }],
        },
      });
    });
    expect(result.current.streamingDelta).toBe('Hello world!');

    const updatedThread = makeThreadDetail({
      items: [
        { id: 'item-1', kind: 'user', text: 'Check tests' },
        { id: 'item-2', kind: 'assistant', text: 'Hello world!' },
      ],
    });
    mockRemoteNodeLoadThread.mockResolvedValueOnce(updatedThread);

    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.finished',
        payload: { threadId: 'th-1', status: 'idle' },
      });
    });

    expect(result.current.streamingDelta).toBe('');
    await waitFor(() => {
      expect(result.current.activeThread?.items[1].text).toBe('Hello world!');
    });
    expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(2);
  });

  it('supports creating threads, sending prompts, cancelling, and resolving approvals', async () => {
    const { result } = renderHook(() => useRemoteNodeSession('node-1'));

    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    const createdThread = makeThreadDetail({
      id: 'th-2',
      title: 'Agent run',
      profileId: 'ag-1',
    });
    mockRemoteNodeCreateThread.mockResolvedValueOnce(createdThread);
    mockRemoteNodeSendMessage.mockResolvedValueOnce({ runId: 'run-2', thread: createdThread });
    mockRemoteNodeCancelThread.mockResolvedValueOnce({ ok: true, threadId: 'th-2' });

    await act(async () => {
      const created = await result.current.createThread({ kind: 'agent', agentId: 'ag-1' });
      expect(created?.id).toBe('th-2');
    });
    expect(mockRemoteNodeCreateThread).toHaveBeenCalledWith('node-1', {
      kind: 'agent',
      agentId: 'ag-1',
      workspaceId: 'ws-1',
    });
    expect(result.current.selectedThreadId).toBe('th-2');

    await act(async () => {
      await result.current.sendPrompt('  Deploy preview  ');
    });
    expect(mockRemoteNodeSendMessage).toHaveBeenCalledWith('node-1', {
      threadId: 'th-2',
      prompt: 'Deploy preview',
      agentId: 'ag-1',
    });

    await act(async () => {
      const cancelled = await result.current.cancelActiveRun();
      expect(cancelled).toBe(true);
    });
    expect(mockRemoteNodeCancelThread).toHaveBeenCalledWith('node-1', 'th-2', 'ag-1');

    const approvedThread = makeThreadDetail({ id: 'th-2', pendingApproval: null });
    mockRemoteNodeApprove.mockResolvedValueOnce(approvedThread);
    mockRemoteNodeBootstrap.mockResolvedValueOnce(makeBootstrap({ pendingApprovals: [] }));
    await act(async () => {
      await result.current.resolveApproval('th-1', 'allowOnce', 'apr-1');
    });
    expect(mockRemoteNodeApprove).toHaveBeenCalledWith('node-1', {
      threadId: 'th-1',
      decision: 'allowOnce',
      approvalId: 'apr-1',
      requestId: 'apr-1',
    });
    await waitFor(() => {
      expect(result.current.pendingApprovals).toHaveLength(0);
    });
  });

  it('loads normalized workspace changes and file diffs, and clears errors cleanly', async () => {
    const { result } = renderHook(() => useRemoteNodeSession('node-1'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    await act(async () => {
      const entries = await result.current.loadChanges();
      expect(entries).toHaveLength(2);
      expect(entries[1].untracked).toBe(true);
    });

    await act(async () => {
      const diffText = await result.current.selectDiffFile('src/App.tsx');
      expect(diffText).toContain('+new');
    });
    expect(result.current.selectedDiffPath).toBe('src/App.tsx');
    expect(result.current.activeDiff).toContain('+new');

    mockRemoteNodeFileDiff.mockRejectedValueOnce(new Error('Permission denied'));
    await act(async () => {
      const failed = await result.current.selectDiffFile('secret.bin');
      expect(failed).toBeNull();
    });
    expect(result.current.actionError).toBe('Permission denied');

    act(() => {
      result.current.clearError();
    });
    expect(result.current.actionError).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('cancels pending debounced event refreshes on unmount', async () => {
    const { result, unmount } = renderHook(() =>
      useRemoteNodeSession('node-1', { workspaceId: 'ws-1', threadId: 'th-1' })
    );

    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    const loadCallsBefore = mockRemoteNodeLoadThread.mock.calls.length;

    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.item',
        payload: { threadId: 'th-1' },
      });
    });

    unmount();
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(mockRemoteNodeLoadThread).toHaveBeenCalledTimes(loadCallsBefore);
  });

  it('normalizes bucketed workspace changes and rawPatch/lines diffs cleanly', () => {
    const merged = normalizeWorkspaceChanges({
      staged: [{ path: 'a.ts', status: 'modified' }],
      unstaged: [{ path: 'a.ts', status: 'modified' }, { path: 'b.ts', status: 'modified' }],
      untracked: [{ path: 'c.ts', status: '' }],
    });
    expect(merged).toEqual([
      { path: 'a.ts', status: 'modified', staged: true, unstaged: true },
      { path: 'b.ts', status: 'modified', unstaged: true },
      { path: 'c.ts', status: 'untracked', untracked: true },
    ]);

    expect(extractFileDiffText({ rawPatch: 'diff --git a/x b/x' })).toBe('diff --git a/x b/x');
    expect(
      extractFileDiffText({
        lines: [
          { kind: 'context', text: 'const a = 1;' },
          { kind: 'removed', text: 'const b = 2;' },
          { kind: 'added', text: 'const b = 3;' },
        ],
      })
    ).toBe(' const a = 1;\n-const b = 2;\n+const b = 3;');
    expect(extractFileDiffText({ binary: true, diff: 'ignored' })).toBe('');
  });

  it('dispatches and consumes remoteNodeNav events and sessionStorage hints', () => {
    const openSpy = vi.fn();
    const closeSpy = vi.fn();
    window.addEventListener(OPEN_REMOTE_WORKSPACE_EVENT, openSpy);
    window.addEventListener(CLOSE_REMOTE_WORKSPACE_EVENT, closeSpy);

    try {
      openRemoteWorkspace({ nodeId: 'node-1', workspaceId: 'ws-1', tab: 'changes' });
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(consumeRemoteWorkspaceHint()).toEqual({
        nodeId: 'node-1',
        workspaceId: 'ws-1',
        tab: 'changes',
      });
      expect(consumeRemoteWorkspaceHint()).toBeNull();

      openRemoteWorkspace({ nodeId: 'node-1' });
      closeRemoteWorkspace();
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(consumeRemoteWorkspaceHint()).toBeNull();
    } finally {
      window.removeEventListener(OPEN_REMOTE_WORKSPACE_EVENT, openSpy);
      window.removeEventListener(CLOSE_REMOTE_WORKSPACE_EVENT, closeSpy);
    }
  });

  it('resets sending/loading flags on node switch mid-request and ignores stale workspace switches', async () => {
    let resolveSend: ((v: unknown) => void) | null = null;
    mockRemoteNodeSendMessage.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveSend = resolve;
      })
    );

    const { result, rerender } = renderHook(
      ({ nodeId }: { nodeId: string }) => useRemoteNodeSession(nodeId),
      { initialProps: { nodeId: 'node-1' } }
    );

    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    // Start a send on node-1 that stays in-flight while switching to node-2
    let sendPromise: Promise<unknown> | undefined;
    act(() => {
      sendPromise = result.current.sendPrompt('Pending prompt');
    });
    expect(result.current.sending).toBe(true);

    rerender({ nodeId: 'node-2' });
    expect(result.current.sending).toBe(false);
    expect(result.current.threadLoading).toBe(false);
    expect(result.current.diffLoading).toBe(false);

    // Resolving the stale node-1 send must not touch node-2 state
    await act(async () => {
      resolveSend?.({ schemaVersion: 1, runId: 'run-stale', thread: { id: 'th-1', items: [] } });
      await sendPromise;
    });

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(result.current.sending).toBe(false);

    // Out-of-order workspace switches: ws-a resolves AFTER ws-b must be discarded
    let resolveWsA: ((v: unknown) => void) | null = null;
    mockRemoteNodeListThreads
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveWsA = resolve;
        })
      )
      .mockResolvedValueOnce({
        summaries: [{ id: 'th-b', title: 'Workspace B thread', workspaceId: 'ws-b' }],
        liveRuns: [],
      });

    let switchA: Promise<void> | undefined;
    act(() => {
      switchA = result.current.selectWorkspace('ws-a');
    });
    await act(async () => {
      await result.current.selectWorkspace('ws-b');
    });
    expect(result.current.threads.map((t) => t.id)).toEqual(['th-b']);

    await act(async () => {
      resolveWsA?.({
        summaries: [{ id: 'th-a-stale', title: 'Stale A thread', workspaceId: 'ws-a' }],
        liveRuns: [],
      });
      await switchA;
    });
    expect(result.current.threads.map((t) => t.id)).toEqual(['th-b']);
  });

  it('loads earlier messages when truncated and preserves expanded history limit, and configures remote thread model', async () => {
    mockRemoteNodeLoadThread
      .mockResolvedValueOnce(
        makeThreadDetail({
          truncated: true,
          totalItems: 260,
          items: [
            { id: 'item-141', kind: 'user', text: 'Recent prompt' },
            { id: 'item-142', kind: 'assistant', text: 'Recent reply' },
          ],
        })
      )
      .mockResolvedValueOnce(
        makeThreadDetail({
          truncated: false,
          totalItems: 260,
          items: [
            { id: 'item-1', kind: 'user', text: 'Oldest prompt' },
            { id: 'item-141', kind: 'user', text: 'Recent prompt' },
            { id: 'item-142', kind: 'assistant', text: 'Recent reply' },
          ],
        })
      );

    mockRemoteNodeConfigureThread.mockResolvedValueOnce(
      makeThreadDetail({
        provider: 'openai',
        model: 'gpt-5',
      })
    );

    const { result } = renderHook(() => useRemoteNodeSession('node-1'));

    await waitFor(() => {
      expect(result.current.activeThread?.truncated).toBe(true);
    });

    await act(async () => {
      await result.current.loadEarlierMessages();
    });

    // 120 + 200 >= 260 => omits tailItems to load full history
    expect(mockRemoteNodeLoadThread).toHaveBeenLastCalledWith('node-1', 'th-1', {
      subscribe: true,
    });
    expect(result.current.activeThread?.truncated).toBe(false);
    expect(result.current.activeThread?.items[0]?.id).toBe('item-1');

    await act(async () => {
      await result.current.configureThread({ provider: 'openai', model: 'gpt-5' });
    });

    expect(mockRemoteNodeConfigureThread).toHaveBeenCalledWith('node-1', {
      threadId: 'th-1',
      provider: 'openai',
      model: 'gpt-5',
    });
    expect(result.current.activeThread?.model).toBe('gpt-5');
  });

  it('loads the entire remote thread in a single loadEarlierMessages click even when totalItems far exceeds 320', async () => {
    mockRemoteNodeLoadThread
      .mockResolvedValueOnce(
        makeThreadDetail({
          truncated: true,
          totalItems: 800,
          items: [
            { id: 'item-681', kind: 'user', text: 'Recent prompt' },
            { id: 'item-682', kind: 'assistant', text: 'Recent reply' },
          ],
        })
      )
      .mockResolvedValueOnce(
        makeThreadDetail({
          truncated: false,
          totalItems: 800,
          items: [
            { id: 'item-1', kind: 'user', text: 'Very first prompt' },
            { id: 'item-681', kind: 'user', text: 'Recent prompt' },
            { id: 'item-682', kind: 'assistant', text: 'Recent reply' },
          ],
        })
      );

    const { result } = renderHook(() => useRemoteNodeSession('node-1'));

    await waitFor(() => {
      expect(result.current.activeThread?.truncated).toBe(true);
    });

    await act(async () => {
      await result.current.loadEarlierMessages();
    });

    // Must omit tailItems immediately to fetch all 800 items in ONE click (no +200 stepping)
    expect(mockRemoteNodeLoadThread).toHaveBeenLastCalledWith('node-1', 'th-1', {
      subscribe: true,
    });
    expect(result.current.activeThread?.truncated).toBe(false);
    expect(result.current.activeThread?.items[0]?.id).toBe('item-1');
  });

  it('loads real overview telemetry on demand, survives optional RPC failures, captures upstream, and runs real actions', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockRemoteNodeWorkspaceChanges.mockResolvedValueOnce({
      branch: 'feat/remote',
      upstream: { ahead: 3, behind: 1 },
      files: [{ path: 'src/App.tsx', status: 'modified', unstaged: true }],
    });
    mockRemoteNodeListPlaybooks.mockRejectedValueOnce(new Error('Playbooks unavailable'));

    const { result } = renderHook(() => useRemoteNodeSession('node-1'));
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    // Overview telemetry is lazy — never fetched until explicitly requested
    expect(mockRemoteNodeContextSummary).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.loadChanges('ws-1');
    });
    expect(result.current.changesUpstream).toEqual({ ahead: 3, behind: 1 });

    await act(async () => {
      await result.current.loadOverview?.('ws-1');
    });

    expect(result.current.error).toBeNull();
    expect(result.current.contextSummary?.ledger?.totalTokensSaved).toBe(185000);
    expect(result.current.subagentsSnapshot?.activeCount).toBe(1);
    expect(result.current.campaigns).toHaveLength(1);

    await act(async () => {
      expect(await result.current.stopSubagent?.('th-1', 'sub-1')).toBe(true);
      expect(await result.current.runPlaybook?.('pb-1', 'ws-1')).toBe(true);
      expect(await result.current.controlCampaign?.('camp-1', 'pause')).toBe(true);
    });

    expect(mockRemoteNodeStopSubagent).toHaveBeenCalledWith('node-1', 'th-1', 'sub-1');
    expect(mockRemoteNodeRunPlaybook).toHaveBeenCalledWith('node-1', {
      playbookId: 'pb-1',
      workspaceId: 'ws-1',
    });
    expect(mockRemoteNodeCampaignAction).toHaveBeenCalledWith('node-1', 'pause', 'camp-1');
    expect(result.current.campaigns?.[0]?.status).toBe('paused');

    warnSpy.mockRestore();
  });

  it('patches thread.item, thread.summary_updated, approval.*, and outbox.* incrementally without calling system.bootstrap', async () => {
    const linuxProfile: HostProfile = {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: 'bash',
      guiCapable: false,
      toolchains: ['cargo', 'node'],
      providers: ['codex'],
      mcpServers: ['kite-dispatch'],
      hostName: 'build-vps',
      appVersion: '0.1.132',
      detectedAtUnixMs: 1_760_000_000_000,
    };
    mockRemoteNodeBootstrap.mockResolvedValueOnce(
      makeBootstrap({ hostProfile: linuxProfile, latestEventSeq: 10 })
    );

    const { result } = renderHook(() =>
      useRemoteNodeSession('node-1', { workspaceId: 'ws-1', threadId: 'th-1' })
    );

    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    expect(result.current.hostProfile?.os).toBe('linux');
    expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(1);
    const listCallsAfterInit = mockRemoteNodeListThreads.mock.calls.length;
    const loadCallsAfterInit = mockRemoteNodeLoadThread.mock.calls.length;

    // 1. thread.item appends/updates activeThread.items incrementally
    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.item',
        seq: 11,
        ts: 1_760_000_010_000,
        payload: {
          threadId: 'th-1',
          item: { id: 'item-3', kind: 'assistant', text: 'Incremental reply' },
        },
      });
    });

    expect(result.current.activeThread?.items).toHaveLength(3);
    expect(result.current.activeThread?.items[2]).toMatchObject({
      id: 'item-3',
      text: 'Incremental reply',
    });
    expect(result.current.threads[0].itemCount).toBe(3);

    // 2. thread.summary_updated updates summary & active thread title incrementally
    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.summary_updated',
        seq: 12,
        payload: {
          threadId: 'th-1',
          summary: { id: 'th-1', title: 'Renamed Live', status: 'idle' },
        },
      });
    });

    expect(result.current.threads[0].title).toBe('Renamed Live');
    expect(result.current.activeThread?.title).toBe('Renamed Live');

    // 3. approval.requested & approval.resolved patch pendingApprovals incrementally
    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'approval.requested',
        seq: 13,
        payload: {
          threadId: 'th-1',
          title: 'Renamed Live',
          approval: { id: 'apr-2', title: 'Push branch' },
        },
      });
    });
    expect(result.current.pendingApprovals).toHaveLength(2);

    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'approval.resolved',
        seq: 14,
        payload: { threadId: 'th-1', approvalId: 'apr-2', decision: 'allowOnce' },
      });
    });
    expect(result.current.pendingApprovals).toHaveLength(1);

    // 4. outbox.queued & outbox.flushed track pendingOutboxCount
    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'outbox.queued',
        seq: 15,
        payload: { clientMessageId: 'msg-1' },
      });
    });
    expect(result.current.pendingOutboxCount).toBe(1);

    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'outbox.flushed',
        seq: 16,
        payload: { flushedCount: 1 },
      });
    });
    expect(result.current.pendingOutboxCount).toBe(0);

    // Wait past debounce window and verify zero bootstrap/list/load storm!
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(1);
    expect(mockRemoteNodeListThreads).toHaveBeenCalledTimes(listCallsAfterInit);
    expect(mockRemoteNodeLoadThread).toHaveBeenCalledTimes(loadCallsAfterInit);
  });

  it('replays missed events by cursor and resubscribes on reconnect, falling back only when resyncRequired is true', async () => {
    mockRemoteNodeBootstrap.mockResolvedValue(makeBootstrap({ latestEventSeq: 20 }));

    const { result } = renderHook(() =>
      useRemoteNodeSession('node-1', { workspaceId: 'ws-1', threadId: 'th-1' })
    );

    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });
    expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(1);

    // Transition reconnecting -> connected with clean replay
    mockRemoteNodeReplayEvents.mockResolvedValueOnce({
      events: [
        {
          event: 'thread.item',
          seq: 21,
          threadId: 'th-1',
          payload: {
            threadId: 'th-1',
            item: { id: 'item-replayed', kind: 'assistant', text: 'Caught up cleanly' },
          },
        },
      ],
      latestSeq: 21,
      oldestAvailableSeq: 1,
      resyncRequired: false,
      truncated: false,
    });

    act(() => {
      activeNodesListener?.([
        {
          id: 'node-1',
          name: 'VPS',
          baseUrl: 'https://vps.ts.net',
          deviceId: 'dev-1',
          hostName: 'build-vps',
          protocol: 'kite-remote/v1',
          appVersion: '0.1.132',
          status: 'reconnecting',
          latencyMs: null,
          lastConnectedAtUnixMs: null,
          lastError: null,
          hasToken: true,
        },
      ]);
    });

    await act(async () => {
      activeNodesListener?.([
        {
          id: 'node-1',
          name: 'VPS',
          baseUrl: 'https://vps.ts.net',
          deviceId: 'dev-1',
          hostName: 'build-vps',
          protocol: 'kite-remote/v1',
          appVersion: '0.1.132',
          status: 'connected',
          latencyMs: 18,
          lastConnectedAtUnixMs: 1_760_000_020_000,
          lastError: null,
          hasToken: true,
        },
      ]);
    });

    await waitFor(() => {
      expect(result.current.activeThread?.items).toHaveLength(3);
    });
    expect(mockCallRemoteNodeRpc).toHaveBeenCalledWith('node-1', 'thread.subscribe', {
      threadId: 'th-1',
    });
    expect(mockRemoteNodeReplayEvents).toHaveBeenCalledWith('node-1', 20, 'th-1');
    // Clean replay must NOT trigger a full bootstrap refresh
    expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(1);

    // Now transition reconnecting -> connected when resyncRequired is true => must fall back to full refresh
    mockRemoteNodeReplayEvents.mockResolvedValueOnce({
      events: [],
      latestSeq: 90,
      oldestAvailableSeq: 50,
      resyncRequired: true,
      truncated: false,
    });

    act(() => {
      activeNodesListener?.([
        {
          id: 'node-1',
          name: 'VPS',
          baseUrl: 'https://vps.ts.net',
          deviceId: 'dev-1',
          hostName: 'build-vps',
          protocol: 'kite-remote/v1',
          appVersion: '0.1.132',
          status: 'reconnecting',
          latencyMs: null,
          lastConnectedAtUnixMs: null,
          lastError: null,
          hasToken: true,
        },
      ]);
    });

    await act(async () => {
      activeNodesListener?.([
        {
          id: 'node-1',
          name: 'VPS',
          baseUrl: 'https://vps.ts.net',
          deviceId: 'dev-1',
          hostName: 'build-vps',
          protocol: 'kite-remote/v1',
          appVersion: '0.1.132',
          status: 'connected',
          latencyMs: 22,
          lastConnectedAtUnixMs: 1_760_000_040_000,
          lastError: null,
          hasToken: true,
        },
      ]);
    });

    await waitFor(() => {
      expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(2);
    });
  });

  it('exposes pullBackActiveThread, renameThread, and cloneWorkspace actions', async () => {
    mockPullBackRemoteThread.mockResolvedValueOnce({
      ok: true,
      localThreadId: 'th-local',
      workspaceId: 'ws-local',
      worktreeBranch: 'pull/th-1',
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
        manifestXml: '<host_port_manifest />',
      },
    });
    mockRenameRemoteThread.mockResolvedValueOnce({
      ok: true,
      threadId: 'th-1',
      title: 'Polished Title',
    });
    mockCloneWorkspaceOnRemoteNode.mockResolvedValueOnce({
      ok: true,
      workspaceId: 'ws-cloned',
    });

    const { result } = renderHook(() =>
      useRemoteNodeSession('node-1', { workspaceId: 'ws-1', threadId: 'th-1' })
    );
    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    await act(async () => {
      const pulled = await result.current.pullBackActiveThread?.({
        includeDirty: true,
        createWorktree: true,
      });
      expect(pulled?.localThreadId).toBe('th-local');
    });
    expect(mockPullBackRemoteThread).toHaveBeenCalledWith({
      nodeId: 'node-1',
      remoteThreadId: 'th-1',
      includeDirty: true,
      createWorktree: true,
    });

    await act(async () => {
      const renamed = await result.current.renameThread?.('th-1', 'Polished Title');
      expect(renamed?.title).toBe('Polished Title');
    });
    expect(mockRenameRemoteThread).toHaveBeenCalledWith('node-1', 'th-1', 'Polished Title');
    expect(result.current.threads[0].title).toBe('Polished Title');
    expect(result.current.activeThread?.title).toBe('Polished Title');

    await act(async () => {
      const cloned = await result.current.cloneWorkspace?.({
        gitUrl: 'https://github.com/org/repo.git',
        branch: 'main',
      });
      expect(cloned?.ok).toBe(true);
    });
    expect(mockCloneWorkspaceOnRemoteNode).toHaveBeenCalledWith({
      nodeId: 'node-1',
      gitUrl: 'https://github.com/org/repo.git',
      branch: 'main',
    });
  });

  it('switches to a cached thread synchronously with zero loading flash', async () => {
    mockRemoteNodeListThreads.mockResolvedValue({
      summaries: [
        makeSummary({ id: 'th-1', title: 'First Thread' }),
        makeSummary({ id: 'th-2', title: 'Second Thread' }),
      ],
      liveRuns: [],
    });
    mockRemoteNodeLoadThread.mockImplementation(async (_nodeId: string, threadId: string) =>
      makeThreadDetail({ id: threadId, title: `Loaded ${threadId}` })
    );

    const { result } = renderHook(() =>
      useRemoteNodeSession('node-1', { workspaceId: 'ws-1', threadId: 'th-1' })
    );

    await waitFor(() => {
      expect(result.current.activeThread?.id).toBe('th-1');
    });

    await act(async () => {
      await result.current.selectThread('th-2');
    });
    expect(result.current.activeThread?.id).toBe('th-2');

    // Switch back to th-1 (already cached): activeThread updates synchronously, threadLoading stays false
    act(() => {
      void result.current.selectThread('th-1');
    });
    expect(result.current.activeThread?.id).toBe('th-1');
    expect(result.current.threadLoading).toBe(false);
  });
});
