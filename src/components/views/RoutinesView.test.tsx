import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests } from '../../lib/i18n';
import type { AgentProfile } from '../../types';
import type { RemoteNodeInfo } from '../../lib/ipc/remote';

const { mockInvokeCommand, mockUseRemoteNodes } = vi.hoisted(() => ({
  mockInvokeCommand: vi.fn(),
  mockUseRemoteNodes: vi.fn(),
}));

vi.mock('../../lib/ipc', () => ({
  invokeCommand: mockInvokeCommand,
}));

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: mockUseRemoteNodes,
}));

import {
  RoutineEditorDrawer,
  isNodeEligibleForAutomations,
  type RoutineItemWithRemote,
} from './routines/RoutineEditorDrawer';
import { RoutinesView } from './RoutinesView';

const TEST_AGENT: AgentProfile = {
  id: 'agent-1',
  name: 'Builder Agent',
  engine: 'codex',
  purpose: 'Code automation',
  brief: 'Run routine checks',
  avatar: null,
  createdAtUnixMs: 1_760_000_000_000,
  pinned: false,
  order: 0,
};

function makeNode(
  overrides: Partial<RemoteNodeInfo> & {
    allowAutomations?: boolean;
    hostProfile?: (NonNullable<RemoteNodeInfo['hostProfile']> & { automationsEnabled?: boolean }) | null;
  } = {},
): RemoteNodeInfo {
  return {
    id: 'node-1',
    name: 'Build VPS',
    baseUrl: 'https://vps.tailnet.ts.net',
    deviceId: 'dev-1',
    hostName: 'build-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.133',
    status: 'connected',
    latencyMs: 15,
    lastConnectedAtUnixMs: 1_760_000_000_000,
    lastError: null,
    hasToken: true,
    ...overrides,
  } as RemoteNodeInfo;
}

describe('isNodeEligibleForAutomations', () => {
  it('returns true only when allowAutomations is true and hostProfile.automationsEnabled is not false', () => {
    expect(isNodeEligibleForAutomations(makeNode())).toBe(false);
    expect(isNodeEligibleForAutomations(makeNode({ allowAutomations: false }))).toBe(false);
    expect(
      isNodeEligibleForAutomations(
        makeNode({
          allowAutomations: true,
          hostProfile: {
            os: 'linux',
            arch: 'x86_64',
            defaultShell: '/bin/bash',
            guiCapable: false,
            toolchains: [],
            providers: [],
            mcpServers: [],
            hostName: 'build-vps',
            appVersion: '0.1.133',
            detectedAtUnixMs: 1_760_000_000_000,
            automationsEnabled: false,
          },
        }),
      ),
    ).toBe(false);
    expect(isNodeEligibleForAutomations(makeNode({ allowAutomations: true }))).toBe(true);
    expect(
      isNodeEligibleForAutomations(
        makeNode({
          allowAutomations: true,
          hostProfile: {
            os: 'linux',
            arch: 'x86_64',
            defaultShell: '/bin/bash',
            guiCapable: false,
            toolchains: [],
            providers: [],
            mcpServers: [],
            hostName: 'build-vps',
            appVersion: '0.1.133',
            detectedAtUnixMs: 1_760_000_000_000,
            automationsEnabled: true,
          },
        }),
      ),
    ).toBe(true);
  });
});

describe('RoutineEditorDrawer — Remote Node Automation Policy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests();
    mockInvokeCommand.mockResolvedValue([]);
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('excludes ineligible remote nodes and shows on-demand hint when none are eligible', () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [
        makeNode({ id: 'node-off', name: 'On-Demand VPS', allowAutomations: false }),
        makeNode({
          id: 'node-server-off',
          name: 'Server-Locked VPS',
          allowAutomations: true,
          hostProfile: {
            os: 'linux',
            arch: 'x86_64',
            defaultShell: '/bin/bash',
            guiCapable: false,
            toolchains: [],
            providers: [],
            mcpServers: [],
            hostName: 'locked-vps',
            appVersion: '0.1.133',
            detectedAtUnixMs: 1_760_000_000_000,
            automationsEnabled: false,
          },
        }),
      ],
    });

    render(
      <RoutineEditorDrawer
        isOpen={true}
        onClose={vi.fn()}
        onSave={vi.fn().mockResolvedValue(true)}
        editingRoutine={null}
        agents={[TEST_AGENT]}
        busy={false}
      />,
    );

    const picker = screen.getByTestId('routine-execution-host-picker');
    expect(within(picker).getByTestId('routine-execution-host-local-only')).toHaveTextContent(
      'Local (this machine)',
    );
    expect(within(picker).queryByText('On-Demand VPS')).not.toBeInTheDocument();
    expect(within(picker).queryByText('Server-Locked VPS')).not.toBeInTheDocument();
    expect(within(picker).getByText(/Remote nodes are in on-demand mode/)).toBeInTheDocument();
  });

  it('offers eligible remote nodes and hides ineligible ones', () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [
        makeNode({ id: 'node-off', name: 'Blocked VPS', allowAutomations: false }),
        makeNode({ id: 'node-on', name: 'Eligible VPS', allowAutomations: true }),
      ],
    });

    render(
      <RoutineEditorDrawer
        isOpen={true}
        onClose={vi.fn()}
        onSave={vi.fn().mockResolvedValue(true)}
        editingRoutine={null}
        agents={[TEST_AGENT]}
        busy={false}
      />,
    );

    const picker = screen.getByTestId('routine-execution-host-picker');
    expect(within(picker).getByRole('button', { name: 'Local (this machine)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(picker).getByRole('button', { name: /Eligible VPS/ })).toBeInTheDocument();
    expect(within(picker).queryByText('Blocked VPS')).not.toBeInTheDocument();
  });

  it('shows warning banner and one-click Switch to Local when editing a routine on a now-ineligible node', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(true);
    mockUseRemoteNodes.mockReturnValue({
      nodes: [makeNode({ id: 'node-off', name: 'Blocked VPS', allowAutomations: false })],
    });

    const existingRoutine: RoutineItemWithRemote = {
      id: 'routine-1',
      name: 'Nightly Audit',
      prompt: 'Run nightly checks',
      agentId: 'agent-1',
      nodeId: 'node-off',
      cadence: { kind: 'interval', seconds: 3600 },
      triggerType: 'schedule',
      permissionMode: 'fullAccess',
      enabled: true,
      author: 'builder',
      workspaceId: null,
      createdAtUnixMs: 1_760_000_000_000,
      nextRunAtUnixMs: 1_760_003_600_000,
      lastRunAtUnixMs: null,
      lastRunThreadId: null,
      lastError: null,
    };

    render(
      <RoutineEditorDrawer
        isOpen={true}
        onClose={vi.fn()}
        onSave={onSave}
        editingRoutine={existingRoutine}
        agents={[TEST_AGENT]}
        busy={false}
      />,
    );

    const banner = screen.getByTestId('routine-execution-host-ineligible-banner');
    expect(banner).toHaveTextContent(
      /Target node has automations disabled — switch to Local to run this routine/,
    );
    expect(screen.getByTestId('routine-execution-host-ineligible-pill')).toBeDisabled();

    await user.click(within(banner).getByRole('button', { name: 'Switch to Local' }));
    expect(screen.queryByTestId('routine-execution-host-ineligible-banner')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Save Routine/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          nodeId: null,
        }),
      );
    });
  });
});

describe('RoutinesView — Remote Node Policy Badge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('marks routine card targeting an ineligible node as paused/on-demand-blocked', async () => {
    mockUseRemoteNodes.mockReturnValue({
      nodes: [makeNode({ id: 'node-off', name: 'Blocked VPS', allowAutomations: false })],
    });
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_routines') {
        return {
          routines: [
            {
              id: 'r-1',
              name: 'Remote Check',
              prompt: 'Check status',
              agentId: 'agent-1',
              nodeId: 'node-off',
              cadence: { kind: 'interval', seconds: 3600 },
              triggerType: 'schedule',
              permissionMode: 'fullAccess',
              enabled: true,
              createdAtUnixMs: 1_760_000_000_000,
            },
          ],
          agentRevisions: [{ agentId: 'agent-1', revision: 'rev-1' }],
        };
      }
      if (cmd === 'list_agent_profiles') return [TEST_AGENT];
      if (cmd === 'list_routine_runs') return { runs: [] };
      return null;
    });

    render(<RoutinesView />);

    const badge = await screen.findByTestId('routine-card-node-badge');
    expect(badge).toHaveTextContent('Blocked VPS · Paused · On-demand only');
    expect(screen.getByText('Paused · Automations disabled on target node')).toBeInTheDocument();
  });
});
