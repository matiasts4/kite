import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: mockInvoke,
  invokeFlatCommand: mockInvoke,
  isTauriEnvironment: () => true,
}));

import { WorkspaceBackendSection } from './WorkspaceBackendSection';

const INITIAL_STATUS = {
  ok: true,
  configuredBackend: 'native_git',
  activeBackend: 'native_git',
  envOverride: null,
  workspacePath: 'C:/repo/kite',
  initialized: true,
  probe: {
    repoRoot: 'C:/repo/kite',
    gitCommonDir: 'C:/repo/kite/.git',
    stateDir: 'C:/repo/kite/.git/kite-space',
    os: 'windows',
    filesystem: 'NTFS',
    gitVersion: 'git version 2.47.0',
    recommendedStrategy: 'warm-pool',
    availableStrategies: ['warm-pool', 'plain-worktree'],
    packageManagers: ['pnpm', 'cargo'],
    sharedCargoTargetDir: 'C:/repo/kite/src-tauri/target',
    warmSlots: 2,
    activeTransactions: 1,
  },
  poolStatus: {
    warm: 2,
    leased: 1,
    dirty: 0,
    broken: 0,
    slots: [],
  },
  probeError: null,
};

describe('WorkspaceBackendSection', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('renders live probe diagnostics and toggles backend to KiteSpace', async () => {
    const user = userEvent.setup();
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'get_workspace_backend_status') {
        return structuredClone(INITIAL_STATUS);
      }
      if (cmd === 'set_workspace_backend') {
        return {
          ...structuredClone(INITIAL_STATUS),
          configuredBackend: args?.backend,
          activeBackend: args?.backend,
        };
      }
      return null;
    });

    render(<WorkspaceBackendSection workspacePath="C:/repo/kite" />);

    await waitFor(() => {
      expect(screen.getByTestId('workspace-backend-probe')).toHaveTextContent(
        'Strategy: Warm Slot Pool',
      );
    });
    expect(screen.getByTestId('workspace-backend-probe')).toHaveTextContent('FS: NTFS · windows');
    expect(screen.getByTestId('workspace-backend-probe')).toHaveTextContent('Deps: pnpm, cargo');
    expect(screen.getByTestId('workspace-backend-active-badge')).toHaveTextContent(
      'Active: Native Git',
    );

    await user.click(screen.getByTestId('workspace-backend-option-kite_space'));

    await waitFor(() => {
      expect(screen.getByTestId('workspace-backend-active-badge')).toHaveTextContent(
        'Active: KiteSpace',
      );
    });
    expect(mockInvoke).toHaveBeenCalledWith('set_workspace_backend', {
      backend: 'kite_space',
      workspacePath: 'C:/repo/kite',
    });
  });

  it('shows env override badge and supports pruning idle slots', async () => {
    const user = userEvent.setup();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_workspace_backend_status') {
        return {
          ...structuredClone(INITIAL_STATUS),
          activeBackend: 'kite_space',
          envOverride: 'kite_space',
        };
      }
      if (cmd === 'prune_workspace_slots') {
        return {
          ok: true,
          prune: { staleTransactionsMarked: 1, slotsRemoved: 2, slotsRecycled: 0 },
          status: {
            ...structuredClone(INITIAL_STATUS),
            activeBackend: 'kite_space',
            envOverride: 'kite_space',
            poolStatus: { warm: 0, leased: 0, dirty: 0, broken: 0, slots: [] },
          },
        };
      }
      return null;
    });

    render(<WorkspaceBackendSection workspacePath="C:/repo/kite" />);

    await waitFor(() => {
      expect(screen.getByTestId('workspace-backend-env-override')).toHaveTextContent(
        'KITE_WORKSPACE_BACKEND=kite_space',
      );
    });

    await user.click(screen.getByTestId('workspace-backend-prune-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('workspace-backend-notice')).toHaveTextContent(
        'Pruned 2 slot(s), recycled 0, marked 1 stale.',
      );
    });
  });
});
