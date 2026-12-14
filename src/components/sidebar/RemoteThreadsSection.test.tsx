import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests } from '../../lib/i18n';
import { resetRemoteNodeStoreForTest } from '../../lib/remote/remoteNodeStore';
import type {
  RemoteBootstrapPayload,
  RemoteNodeEventEnvelope,
  RemoteNodeInfo,
  RemoteThreadListResult,
} from '../../lib/ipc/remote';

const mockUseRemoteNodes = vi.fn();
const mockRemoteNodeBootstrap = vi.fn();
const mockRemoteNodeListThreads = vi.fn();
const mockRemoteNodeLoadThread = vi.fn();
const mockOnRemoteNodeEvent = vi.fn();
const mockOpenRemoteWorkspace = vi.fn();
const mockOpenRemoteThread = vi.fn();

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

vi.mock('../../lib/ipc/remote', () => ({
  remoteNodeBootstrap: (...args: unknown[]) => mockRemoteNodeBootstrap(...args),
  remoteNodeListThreads: (...args: unknown[]) => mockRemoteNodeListThreads(...args),
  remoteNodeLoadThread: (...args: unknown[]) => mockRemoteNodeLoadThread(...args),
  remoteNodeReplayEvents: vi.fn().mockResolvedValue({
    events: [],
    latestSeq: 0,
    resyncRequired: false,
    truncated: false,
  }),
  onRemoteNodeEvent: (...args: unknown[]) => mockOnRemoteNodeEvent(...args),
  onRemoteNodesChanged: vi.fn().mockResolvedValue(() => {}),
  callRemoteNodeRpc: vi.fn(),
}));

vi.mock('../../lib/remoteNodeNav', () => ({
  openRemoteWorkspace: (...args: unknown[]) => mockOpenRemoteWorkspace(...args),
  openRemoteThread: (...args: unknown[]) => mockOpenRemoteThread(...args),
}));

import { RemoteThreadsSection } from './RemoteThreadsSection';

function makeNode(overrides: Partial<RemoteNodeInfo> = {}): RemoteNodeInfo {
  return {
    id: 'node-vps-1',
    name: 'Ubuntu VPS',
    baseUrl: 'https://vps.example.com',
    deviceId: 'dev-1',
    hostName: 'ubuntu-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.132',
    status: 'connected',
    latencyMs: 24,
    lastConnectedAtUnixMs: 1700000000000,
    lastError: null,
    hasToken: true,
    hostProfile: {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: 'bash',
      guiCapable: false,
      toolchains: ['cargo', 'node'],
      providers: ['claude'],
      mcpServers: [],
      hostName: 'ubuntu-vps',
      appVersion: '0.1.132',
      detectedAtUnixMs: 1700000000000,
    },
    ...overrides,
  };
}

function makeBootstrap(overrides: Partial<RemoteBootstrapPayload> = {}): RemoteBootstrapPayload {
  return {
    protocol: 'kite-remote/v1',
    hostName: 'ubuntu-vps',
    appVersion: '0.1.132',
    workspaces: [
      { id: 'ws-kite', name: 'kite', displayName: 'kite' },
    ],
    agents: [],
    liveRuns: [],
    pendingApprovals: [],
    hostProfile: {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: 'bash',
      guiCapable: false,
      toolchains: ['cargo', 'node'],
      providers: ['claude'],
      mcpServers: [],
      hostName: 'ubuntu-vps',
      appVersion: '0.1.132',
      detectedAtUnixMs: 1700000000000,
    },
    ...overrides,
  };
}

describe('RemoteThreadsSection', () => {
  let capturedEventListener: ((ev: RemoteNodeEventEnvelope) => void) | null = null;

  beforeEach(() => {
    resetAppLocaleForTests('en');
    resetRemoteNodeStoreForTest();
    window.localStorage.clear();
    capturedEventListener = null;
    mockUseRemoteNodes.mockReset();
    mockRemoteNodeBootstrap.mockReset();
    mockRemoteNodeListThreads.mockReset();
    mockRemoteNodeLoadThread.mockReset();
    mockOnRemoteNodeEvent.mockReset();
    mockOpenRemoteWorkspace.mockReset();
    mockOpenRemoteThread.mockReset();

    mockRemoteNodeLoadThread.mockResolvedValue({
      id: 'thr-42',
      title: 'Remote runner task',
      items: [],
    });
    mockOnRemoteNodeEvent.mockImplementation(async (listener: (ev: RemoteNodeEventEnvelope) => void) => {
      capturedEventListener = listener;
      return () => {
        capturedEventListener = null;
      };
    });
  });

  afterEach(() => {
    cleanup();
    resetRemoteNodeStoreForTest();
    resetAppLocaleForTests();
  });

  it('renders nothing and performs zero network calls when no nodes are connected', () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [makeNode({ status: 'disconnected' })],
      connectedNodes: [],
    });

    const { container } = render(<RemoteThreadsSection />);

    expect(container.firstChild).toBeNull();
    expect(mockRemoteNodeBootstrap).not.toHaveBeenCalled();
    expect(mockRemoteNodeListThreads).not.toHaveBeenCalled();
  });

  it('groups connected node workspaces & threads with node + OS badge (Ubuntu VPS · linux · kite)', async () => {
    const node = makeNode();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [node],
      connectedNodes: [node],
    });
    mockRemoteNodeBootstrap.mockResolvedValue(
      makeBootstrap({
        workspaces: [
          { id: 'ws-kite', name: 'kite', displayName: 'kite' },
          { id: 'ws-docs', name: 'docs', displayName: 'docs' },
        ],
      })
    );
    const listResult: RemoteThreadListResult = {
      summaries: [
        {
          id: 'thr-1',
          title: 'Port sidebar threads',
          workspaceId: 'ws-kite',
          status: 'idle',
          updatedAtUnixMs: 2000,
        },
        {
          id: 'thr-2',
          title: 'Update architecture doc',
          workspaceId: 'ws-docs',
          status: 'idle',
          updatedAtUnixMs: 1000,
        },
      ],
      liveRuns: [],
    };
    mockRemoteNodeListThreads.mockResolvedValue(listResult);

    render(<RemoteThreadsSection />);

    expect(await screen.findByText('Ubuntu VPS · linux · kite')).toBeInTheDocument();
    expect(screen.getByText('Ubuntu VPS · linux · docs')).toBeInTheDocument();
    expect(screen.getByText('Port sidebar threads')).toBeInTheDocument();
    expect(screen.getByText('Update architecture doc')).toBeInTheDocument();
    expect(mockRemoteNodeBootstrap).toHaveBeenCalledWith('node-vps-1');
    expect(mockRemoteNodeListThreads).toHaveBeenCalledWith('node-vps-1', {});
  });

  it('opens thread on thread click, prefetches on hover, and opens node overview in node-ops mode on node header click', async () => {
    const user = userEvent.setup();
    const node = makeNode();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [node],
      connectedNodes: [node],
    });
    mockRemoteNodeBootstrap.mockResolvedValue(makeBootstrap());
    mockRemoteNodeListThreads.mockResolvedValue({
      summaries: [
        {
          id: 'thr-42',
          title: 'Remote runner task',
          workspaceId: 'ws-kite',
          status: 'idle',
          updatedAtUnixMs: 5000,
        },
      ],
      liveRuns: [],
    });

    render(<RemoteThreadsSection />);

    const threadBtn = await screen.findByRole('button', { name: /Remote runner task/i });
    fireEvent.pointerEnter(threadBtn);
    await waitFor(() => {
      expect(mockRemoteNodeLoadThread).toHaveBeenCalledWith(
        'node-vps-1',
        'thr-42',
        expect.objectContaining({ subscribe: false })
      );
    });

    await user.click(threadBtn);
    expect(mockOpenRemoteThread).toHaveBeenCalledWith({
      nodeId: 'node-vps-1',
      workspaceId: 'ws-kite',
      threadId: 'thr-42',
      tab: 'thread',
    });

    const nodeHeaderBtn = screen.getByRole('button', { name: 'Open overview for Ubuntu VPS' });
    await user.click(nodeHeaderBtn);
    expect(mockOpenRemoteWorkspace).toHaveBeenCalledWith({
      nodeId: 'node-vps-1',
      tab: 'overview',
      mode: 'node-ops',
    });
  });

  it('renders live running dot, pending approval indicator, origin port icon, and reacts to remote node events', async () => {
    const user = userEvent.setup();
    const node = makeNode();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [node],
      connectedNodes: [node],
    });
    mockRemoteNodeBootstrap.mockResolvedValue(
      makeBootstrap({
        liveRuns: [{ threadId: 'thr-run', title: 'Streaming build', status: 'running', workspaceId: 'ws-kite' }],
        pendingApprovals: [],
      })
    );
    mockRemoteNodeListThreads.mockResolvedValue({
      summaries: [
        {
          id: 'thr-run',
          title: 'Streaming build',
          workspaceId: 'ws-kite',
          status: 'running',
          updatedAtUnixMs: 3000,
          remoteTransfer: {
            originNodeId: 'local',
            originHostName: 'win-dev',
            originOs: 'windows',
          },
        },
        {
          id: 'thr-wait',
          title: 'Deploy script',
          workspaceId: 'ws-kite',
          status: 'waiting',
          updatedAtUnixMs: 2000,
          pendingApproval: { id: 'apr-1', toolName: 'bash' },
        },
      ],
      liveRuns: [],
    });

    render(<RemoteThreadsSection />);

    await screen.findByText('Streaming build');

    expect(screen.getByLabelText('Running')).toBeInTheDocument();
    expect(screen.getByLabelText('Needs approval')).toBeInTheDocument();
    expect(screen.getByLabelText('Ported from win-dev · windows')).toBeInTheDocument();

    await waitFor(() => {
      expect(capturedEventListener).not.toBeNull();
    });

    // Finish running thread and resolve approval via push events
    mockRemoteNodeBootstrap.mockResolvedValue(
      makeBootstrap({
        liveRuns: [],
        pendingApprovals: [],
      })
    );
    mockRemoteNodeListThreads.mockResolvedValue({
      summaries: [
        {
          id: 'thr-run',
          title: 'Streaming build',
          workspaceId: 'ws-kite',
          status: 'completed',
          updatedAtUnixMs: 3000,
          remoteTransfer: {
            originNodeId: 'local',
            originHostName: 'win-dev',
            originOs: 'windows',
          },
        },
        {
          id: 'thr-wait',
          title: 'Deploy script',
          workspaceId: 'ws-kite',
          status: 'idle',
          updatedAtUnixMs: 2000,
          pendingApproval: null,
        },
      ],
      liveRuns: [],
    });

    act(() => {
      capturedEventListener?.({
        nodeId: 'node-vps-1',
        event: 'thread.finished',
        payload: { threadId: 'thr-run', status: 'completed' },
      });
      capturedEventListener?.({
        nodeId: 'node-vps-1',
        event: 'approval.resolved',
        payload: { threadId: 'thr-wait', approvalId: 'apr-1', status: 'idle' },
      });
    });

    await waitFor(() => {
      expect(screen.queryByLabelText('Running')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Needs approval')).not.toBeInTheDocument();
    });

    // Update summary & request new approval via push events
    act(() => {
      capturedEventListener?.({
        nodeId: 'node-vps-1',
        event: 'thread.summary_updated',
        payload: {
          threadId: 'thr-run',
          title: 'Streaming build (renamed)',
          status: 'running',
        },
      });
      capturedEventListener?.({
        nodeId: 'node-vps-1',
        event: 'approval.requested',
        payload: {
          threadId: 'thr-wait',
          approval: { id: 'apr-2', toolName: 'rm' },
        },
      });
    });

    expect(screen.getByText('Streaming build (renamed)')).toBeInTheDocument();
    expect(screen.getByLabelText('Running')).toBeInTheDocument();
    expect(screen.getByLabelText('Needs approval')).toBeInTheDocument();

    // Refresh button triggers fresh bootstrap + thread list RPCs
    const bootstrapCallsBefore = mockRemoteNodeBootstrap.mock.calls.length;
    const listCallsBefore = mockRemoteNodeListThreads.mock.calls.length;
    const refreshBtn = screen.getByRole('button', { name: 'Refresh Ubuntu VPS' });
    await user.click(refreshBtn);
    await waitFor(() => {
      expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(bootstrapCallsBefore + 1);
      expect(mockRemoteNodeListThreads.mock.calls.length).toBeGreaterThanOrEqual(
        listCallsBefore + 1
      );
    });
  });
});
