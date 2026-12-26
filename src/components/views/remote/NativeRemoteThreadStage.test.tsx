// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RemoteNodeInfo } from '../../../lib/ipc/remote';
import type { SingleThreadPaneProps } from '../chat/SingleThreadPane';

const mockNodesState = vi.hoisted(() => ({
  nodes: [] as RemoteNodeInfo[],
  connect: vi.fn(async () => null),
}));

const mockSessionState = vi.hoisted(() => ({
  activeThread: null as any,
  threads: [] as any[],
  workspaces: [] as any[],
  liveRuns: [] as any[],
  pendingApprovals: [] as any[],
  bootstrap: null as any,
  hostProfile: null as any,
  branchInfo: null as any,
  selectedWorkspaceId: 'all',
  selectedThreadId: null as string | null,
  streamingDelta: '',
  syncState: 'idle' as const,
  isThreadRevalidating: false,
  pendingOutboxCount: 0,
  threadLoading: false,
  error: null as string | null,
  selectWorkspace: vi.fn(async () => {}),
  selectThread: vi.fn(async () => {}),
  sendPrompt: vi.fn(async () => ({ ok: true })),
  cancelActiveRun: vi.fn(async () => true),
  resolveApproval: vi.fn(async () => ({ ok: true })),
  configureThread: vi.fn(async () => ({ ok: true })),
  renameThread: vi.fn(async () => ({ ok: true, threadId: 'rthr-1', title: 'Renamed' })),
  createThread: vi.fn(async () => ({ id: 'rthr-new' })),
  loadEarlierMessages: vi.fn(async () => null),
  pullBackActiveThread: vi.fn(async () => ({ ok: true, worktreePath: '/tmp/wt-pullback' })),
  refresh: vi.fn(async () => {}),
}));

const capturedPaneProps = vi.hoisted(() => ({
  latest: null as SingleThreadPaneProps | null,
}));

vi.mock('../../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => ({
    nodes: mockNodesState.nodes,
    connectedNodes: mockNodesState.nodes.filter((n) => n.status === 'connected'),
    busyNodeId: null,
    busyAction: null,
    connect: mockNodesState.connect,
  }),
}));

vi.mock('../../../hooks/useRemoteNodeSession', () => ({
  useRemoteNodeSession: () => mockSessionState,
}));

vi.mock('../chat/SingleThreadPane', () => ({
  SingleThreadPane: (props: SingleThreadPaneProps) => {
    capturedPaneProps.latest = props;
    return (
      <div data-testid="mock-native-single-thread-pane">
        <span data-testid="pane-thread-title">{props.thread.title}</span>
        <span data-testid="pane-remote-host">{props.thread.remoteHost?.nodeName}</span>
        <span data-testid="pane-remote-branch">{props.thread.remoteHost?.branch}</span>
        <span data-testid="pane-remote-sync">{props.thread.remoteHost?.syncState}</span>
        <button
          type="button"
          data-testid="trigger-send"
          onClick={() => void props.onSend('Run cargo check')}
        >
          Send
        </button>
        <button
          type="button"
          data-testid="trigger-approve"
          onClick={() => props.onApprovalDecision('allowOnce', 'req-7')}
        >
          Approve
        </button>
        <button
          type="button"
          data-testid="trigger-pullback"
          onClick={() => void props.onPullBackRemoteThread?.()}
        >
          Pull Back
        </button>
      </div>
    );
  },
}));

import { NativeRemoteThreadStage } from './NativeRemoteThreadStage';

describe('NativeRemoteThreadStage', () => {
  beforeEach(() => {
    capturedPaneProps.latest = null;
    mockNodesState.nodes = [
      {
        id: 'node-vps-1',
        name: 'Ubuntu VPS',
        baseUrl: 'https://vps.ts.net',
        deviceId: 'dev-1',
        hostName: 'ubuntu-vps',
        protocol: 'kite-remote/v1',
        appVersion: '0.1.158',
        status: 'connected',
        latencyMs: 21,
        lastConnectedAtUnixMs: 1,
        lastError: null,
        hasToken: true,
        hostProfile: {
          os: 'linux',
          arch: 'x86_64',
          defaultShell: 'bash',
          guiCapable: false,
          toolchains: ['cargo'],
          providers: ['antigravity'],
          mcpServers: [],
          hostName: 'ubuntu-vps',
          appVersion: '0.1.158',
          detectedAtUnixMs: 1,
        },
      },
    ];
    mockSessionState.activeThread = {
      id: 'rthr-1',
      title: 'VPS Release Build',
      workspaceId: 'ws-remote-kite',
      provider: 'antigravity',
      model: 'gemini-neon',
      mode: 'acceptEdits',
      status: 'idle',
      items: [{ id: 'm1', kind: 'user', text: 'Ship release' }],
    };
    mockSessionState.workspaces = [
      { id: 'ws-remote-kite', name: 'kite', displayName: 'Kite' },
    ];
    mockSessionState.branchInfo = { current: 'feat/linux-port-and-remote-nodes' };
    mockSessionState.pendingApprovals = [];
    mockSessionState.liveRuns = [];
    mockSessionState.error = null;
    mockSessionState.threadLoading = false;
    mockSessionState.sendPrompt.mockClear();
    mockSessionState.resolveApproval.mockClear();
    mockSessionState.pullBackActiveThread.mockClear();
    mockNodesState.connect.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('mounts native SingleThreadPane with adapted remote thread and routes send, approval, and pull-back to RemoteNodeSession', async () => {
    render(
      <NativeRemoteThreadStage
        nodeId="node-vps-1"
        workspaceId="ws-remote-kite"
        threadId="rthr-1"
        rightDockVisible={true}
      />
    );

    expect(screen.getByTestId('native-remote-thread-stage')).toBeTruthy();
    expect(screen.getByTestId('mock-native-single-thread-pane')).toBeTruthy();
    expect(screen.getByTestId('pane-thread-title').textContent).toBe('VPS Release Build');
    expect(screen.getByTestId('pane-remote-host').textContent).toBe('Ubuntu VPS');
    expect(screen.getByTestId('pane-remote-branch').textContent).toBe(
      'feat/linux-port-and-remote-nodes'
    );
    expect(screen.getByTestId('pane-remote-sync').textContent).toBe('synced');
    expect(capturedPaneProps.latest?.rightDockVisible).toBe(true);
    expect(capturedPaneProps.latest?.workspaceName).toBe('Kite');

    fireEvent.click(screen.getByTestId('trigger-send'));
    await waitFor(() => {
      expect(mockSessionState.sendPrompt).toHaveBeenCalledWith('Run cargo check');
    });

    fireEvent.click(screen.getByTestId('trigger-approve'));
    expect(mockSessionState.resolveApproval).toHaveBeenCalledWith(
      'rthr-1',
      'allowOnce',
      'req-7'
    );

    fireEvent.click(screen.getByTestId('trigger-pullback'));
    await waitFor(() => {
      expect(mockSessionState.pullBackActiveThread).toHaveBeenCalledWith({
        includeDirty: true,
        createWorktree: true,
      });
      expect(screen.getByTestId('native-remote-pullback-banner').textContent).toContain(
        '/tmp/wt-pullback'
      );
    });
  });

  it('shows compact reconnect card when node is disconnected with no cached thread', async () => {
    mockNodesState.nodes = [{ ...mockNodesState.nodes[0], status: 'disconnected' }];
    mockSessionState.activeThread = null;

    render(<NativeRemoteThreadStage nodeId="node-vps-1" threadId="rthr-1" />);

    expect(screen.getByTestId('native-remote-thread-offline')).toBeTruthy();
    fireEvent.click(screen.getByTestId('native-remote-reconnect-btn'));
    await waitFor(() => {
      expect(mockNodesState.connect).toHaveBeenCalledWith('node-vps-1');
    });
  });
});
