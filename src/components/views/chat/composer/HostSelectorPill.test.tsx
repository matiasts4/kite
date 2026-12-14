import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HostSelectorPill } from './HostSelectorPill';
import { resetAppLocaleForTests } from '../../../../lib/i18n/core';
import type { RemoteNodeInfo } from '../../../../lib/ipc/remote';

const mockUseRemoteNodes = vi.fn();

vi.mock('../../../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

function makeNode(overrides: Partial<RemoteNodeInfo> = {}): RemoteNodeInfo {
  return {
    id: 'node-linux',
    name: 'Build Box',
    baseUrl: 'wss://build.example.com',
    deviceId: 'dev-2',
    hostName: 'build-box',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.132',
    status: 'connected',
    latencyMs: 12,
    lastConnectedAtUnixMs: 1000,
    lastError: null,
    hasToken: true,
    hostProfile: {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: 'bash',
      guiCapable: false,
      toolchains: ['cargo'],
      providers: ['claude'],
      mcpServers: [],
      hostName: 'build-box',
      appVersion: '0.1.132',
      detectedAtUnixMs: 1000,
    },
    ...overrides,
  };
}

describe('HostSelectorPill', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    mockUseRemoteNodes.mockReset();
    mockUseRemoteNodes.mockReturnValue({
      nodes: [
        makeNode({ id: 'node-linux', name: 'Build Box', status: 'connected' }),
        makeNode({
          id: 'node-win',
          name: 'Win Desktop',
          status: 'disconnected',
          hostProfile: {
            os: 'windows',
            arch: 'x86_64',
            defaultShell: 'powershell',
            guiCapable: true,
            toolchains: ['cargo'],
            providers: ['codex'],
            mcpServers: [],
            hostName: 'win-desktop',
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

  it('hides cleanly when no remote nodes are configured', () => {
    mockUseRemoteNodes.mockReturnValue({ nodes: [] });
    const onSelectNodeId = vi.fn();

    const { container } = render(
      <HostSelectorPill selectedNodeId={null} onSelectNodeId={onSelectNodeId} />
    );

    expect(container.firstChild).toBeNull();
  });

  it('switches between Local and a connected remote node', async () => {
    const user = userEvent.setup();
    const onSelectNodeId = vi.fn();

    const { rerender } = render(
      <HostSelectorPill selectedNodeId={null} onSelectNodeId={onSelectNodeId} />
    );

    const trigger = screen.getByTestId('host-selector-trigger');
    expect(trigger).toHaveTextContent('Local');
    expect(screen.queryByTestId('host-offline-notice')).toBeNull();

    await user.click(trigger);

    expect(screen.getByTestId('host-option-local')).toBeInTheDocument();
    expect(screen.getByTestId('host-option-node-linux')).toHaveTextContent('Build Box');
    expect(screen.getByTestId('host-option-node-linux')).toHaveTextContent('linux');
    expect(screen.getByTestId('host-option-node-win')).toHaveTextContent('Win Desktop');
    expect(screen.getByTestId('host-option-node-win')).toHaveTextContent('windows');

    await user.click(screen.getByTestId('host-option-node-linux'));
    expect(onSelectNodeId).toHaveBeenCalledWith('node-linux');

    rerender(
      <HostSelectorPill selectedNodeId="node-linux" onSelectNodeId={onSelectNodeId} />
    );
    expect(screen.getByTestId('host-selector-trigger')).toHaveTextContent('Build Box');
    expect(screen.getByTestId('host-selector-trigger')).toHaveTextContent('linux');
    expect(screen.queryByTestId('host-offline-notice')).toBeNull();

    await user.click(screen.getByTestId('host-selector-trigger'));
    await user.click(screen.getByTestId('host-option-local'));
    expect(onSelectNodeId).toHaveBeenLastCalledWith(null);
  });

  it('shows offline fallback notice when selected node is disconnected', () => {
    const onSelectNodeId = vi.fn();

    render(
      <HostSelectorPill selectedNodeId="node-win" onSelectNodeId={onSelectNodeId} />
    );

    expect(screen.getByTestId('host-selector-trigger')).toHaveTextContent('Win Desktop');
    expect(screen.getByTestId('host-offline-notice')).toHaveTextContent(
      'Offline — runs locally'
    );
  });
});
