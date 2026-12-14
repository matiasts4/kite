import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PortThreadPopover } from './PortThreadPopover';
import { resetAppLocaleForTests } from '../../../../lib/i18n/core';
import type { RemoteNodeInfo, RemoteThreadTransferResult } from '../../../../lib/ipc/remote';

const mockUseRemoteNodes = vi.fn();
const mockTransferThreadToRemoteNode = vi.fn();
const mockOpenRemoteWorkspace = vi.fn();

vi.mock('../../../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

vi.mock('../../../../lib/ipc/remote', () => ({
  transferThreadToRemoteNode: (...args: unknown[]) => mockTransferThreadToRemoteNode(...args),
}));

vi.mock('../../../../lib/remoteNodeNav', () => ({
  openRemoteWorkspace: (...args: unknown[]) => mockOpenRemoteWorkspace(...args),
}));

function makeNode(overrides: Partial<RemoteNodeInfo> = {}): RemoteNodeInfo {
  return {
    id: 'node-ubuntu',
    name: 'Ubuntu VPS',
    baseUrl: 'wss://ubuntu.example.com',
    deviceId: 'dev-1',
    hostName: 'ubuntu-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.132',
    status: 'connected',
    latencyMs: 18,
    lastConnectedAtUnixMs: 1000,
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
      detectedAtUnixMs: 1000,
    },
    ...overrides,
  };
}

function makeTransferResult(
  overrides: Partial<RemoteThreadTransferResult> = {}
): RemoteThreadTransferResult {
  return {
    ok: true,
    sourceThreadId: 'thread-1',
    nodeId: 'node-ubuntu',
    nodeName: 'Ubuntu VPS',
    remoteThreadId: 'remote-thread-99',
    address: 'thread:remote-thread-99',
    workspaceId: 'remote-ws-7',
    worktreeBranch: 'kite/port-thread-1',
    dirtyPatchApplied: true,
    portReport: {
      sourceOs: 'windows',
      targetOs: 'linux',
      crossOs: true,
      compatible: true,
      sourceShell: 'powershell',
      targetShell: 'bash',
      pathMapping: 'C:\\repo -> /home/kite/repo',
      shellTranslationHints: ['Use bash instead of PowerShell'],
      missingToolchains: [],
      deferredChecks: ['[DEFER TO WINDOWS] Run WebView2 CDP E2E suite on Windows'],
      warnings: ['Line endings normalized to LF in patch'],
      manifestXml: '<host_port_manifest />',
    },
    ...overrides,
  };
}

describe('PortThreadPopover', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    mockUseRemoteNodes.mockReset();
    mockTransferThreadToRemoteNode.mockReset();
    mockOpenRemoteWorkspace.mockReset();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [
        makeNode({ id: 'node-ubuntu', name: 'Ubuntu VPS' }),
        makeNode({
          id: 'node-mac',
          name: 'Mac Studio',
          status: 'disconnected',
          hostProfile: {
            os: 'macos',
            arch: 'arm64',
            defaultShell: 'zsh',
            guiCapable: true,
            toolchains: ['xcodebuild'],
            providers: ['codex'],
            mcpServers: [],
            hostName: 'mac-studio',
            appVersion: '0.1.132',
            detectedAtUnixMs: 1000,
          },
        }),
      ],
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('hides cleanly when no remote nodes exist or threadId is empty', () => {
    mockUseRemoteNodes.mockReturnValue({ nodes: [] });
    const { container, rerender } = render(<PortThreadPopover threadId="thread-1" />);
    expect(container.firstChild).toBeNull();

    rerender(<PortThreadPopover threadId="" nodes={[makeNode()]} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nodes with OS badges and submits transferThreadToRemoteNode with toggles and portMode', async () => {
    const user = userEvent.setup();
    mockTransferThreadToRemoteNode.mockResolvedValue(makeTransferResult());

    render(<PortThreadPopover threadId="thread-1" />);

    const trigger = screen.getByTestId('port-thread-trigger');
    await user.click(trigger);

    expect(screen.getByTestId('port-thread-popover')).toBeInTheDocument();
    expect(screen.getByText('Ubuntu VPS')).toBeInTheDocument();
    expect(screen.getByText('linux')).toBeInTheDocument();
    expect(screen.getByText('Mac Studio')).toBeInTheDocument();
    expect(screen.getByText('macos')).toBeInTheDocument();

    const dirtyCheckbox = screen.getByLabelText(/Include uncommitted changes/i);
    const worktreeCheckbox = screen.getByLabelText(/Isolated worktree/i);
    expect(dirtyCheckbox).toBeChecked();
    expect(worktreeCheckbox).toBeChecked();

    await user.click(dirtyCheckbox);
    await user.click(worktreeCheckbox);
    await user.click(screen.getByRole('button', { name: 'Raw' }));
    await user.type(
      screen.getByPlaceholderText('Continue on node...'),
      'Finish cargo tests on Linux'
    );

    await user.click(screen.getByTestId('port-thread-submit'));

    await waitFor(() => {
      expect(mockTransferThreadToRemoteNode).toHaveBeenCalledWith({
        nodeId: 'node-ubuntu',
        threadId: 'thread-1',
        includeDirty: false,
        worktree: false,
        portMode: 'raw',
        kickoffPrompt: 'Finish cargo tests on Linux',
      });
    });

    expect(await screen.findByTestId('port-thread-result')).toBeInTheDocument();
    expect(screen.getByText(/kite\/port-thread-1/)).toBeInTheDocument();
    expect(screen.getByText(/Uncommitted changes applied/)).toBeInTheDocument();
    expect(screen.getByText(/Line endings normalized to LF in patch/)).toBeInTheDocument();
    expect(
      screen.getByText(/\[DEFER TO WINDOWS\] Run WebView2 CDP E2E suite on Windows/)
    ).toBeInTheDocument();

    await user.click(screen.getByTestId('port-thread-open-on-node'));
    expect(mockOpenRemoteWorkspace).toHaveBeenCalledWith({
      nodeId: 'node-ubuntu',
      workspaceId: 'remote-ws-7',
      threadId: 'remote-thread-99',
      tab: 'thread',
    });
    expect(screen.queryByTestId('port-thread-popover')).toBeNull();
  });

  it('shows actionable Clone on node guidance when remote repo is missing', async () => {
    const user = userEvent.setup();
    mockTransferThreadToRemoteNode.mockRejectedValue(
      new Error('Repository not found on remote node — Clone on node first')
    );

    render(<PortThreadPopover threadId="thread-1" />);
    await user.click(screen.getByTestId('port-thread-trigger'));
    await user.click(screen.getByTestId('port-thread-submit'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Repository not found on remote node/i);
    expect(alert).toHaveTextContent(/Clone on node/i);
  });
});
