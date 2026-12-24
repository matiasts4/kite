import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import { OFFICIAL_KITESPACE_SPACES_MOD } from '../../../lib/mods/modRegistry';
import { batchPublishModHostSlices, resetModHostStoreForTests } from '../../../lib/mods/modHostContext';
import { MOD_FOCUS_THREAD_EVENT } from '../../../lib/mods/modIntentDispatcher';
import type { WorkspaceSpaceItem, WorkspaceSpacesSnapshot } from '../../../lib/ipc/workspaceBackend';
import KiteSpaceSpacesMod from './KiteSpaceSpacesMod';
import { resetKiteSpaceSpacesStoreForTests } from './kiteSpaceSpacesStore';

const ipcMocks = vi.hoisted(() => ({
  listWorkspaceSpaces: vi.fn(),
  beginWorkspaceSpace: vi.fn(),
  landWorkspaceSpace: vi.fn(),
  abortWorkspaceSpace: vi.fn(),
  warmWorkspaceSlots: vi.fn(),
  pruneWorkspaceSlots: vi.fn(),
  setWorkspaceBackend: vi.fn(),
  inspectWorkspaceSpaceDiff: vi.fn(),
}));

vi.mock('../../../lib/ipc/workspaceBackend', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/workspaceBackend')>(
    '../../../lib/ipc/workspaceBackend',
  );
  return {
    ...actual,
    ...ipcMocks,
  };
});

function makeSpace(overrides: Partial<WorkspaceSpaceItem> = {}): WorkspaceSpaceItem {
  return {
    txId: 'tx-solo1',
    slotId: 'slot-1',
    slotState: 'leased',
    agentId: 'solo-a1',
    role: 'solo',
    intent: 'Refactor auth flow',
    state: 'active',
    strategy: 'warm-pool',
    baseSha: 'abcdef1234',
    targetRef: 'refs/heads/kite-space/integration',
    workspacePath: 'C:/repo/.git/kite-space/slots/slot-1',
    linkedThreadId: 'thread-solo-1',
    linkedThreadTitle: 'Refactor auth flow',
    linkedThreadStatus: 'idle',
    dirtyCount: 2,
    topPaths: ['src/auth.ts', 'src/login.ts'],
    publicDeltas: [],
    claims: [],
    overlapSeverity: 'none',
    pathOverlaps: [],
    contractOverlaps: [],
    symbolConflicts: [],
    needsAction: false,
    createdAt: 100,
    updatedAt: 200,
    heartbeatAt: 200,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<WorkspaceSpacesSnapshot> = {}): WorkspaceSpacesSnapshot {
  return {
    ok: true,
    configuredBackend: 'kite_space',
    activeBackend: 'kite_space',
    workspacePath: 'C:/repo',
    initialized: true,
    probe: {
      repoRoot: 'C:/repo',
      gitCommonDir: 'C:/repo/.git',
      stateDir: 'C:/repo/.git/kite-space',
      os: 'windows',
      filesystem: 'ntfs',
      gitVersion: '2.56.0',
      recommendedStrategy: 'warm-pool',
      availableStrategies: ['warm-pool', 'plain-worktree'],
      packageManagers: ['npm', 'cargo'],
      warmSlots: 2,
      activeTransactions: 1,
    },
    poolStatus: { warm: 2, leased: 1, dirty: 0, broken: 0, slots: [] },
    spaces: [makeSpace()],
    overlaps: [],
    ...overrides,
  };
}

describe('KiteSpaceSpacesMod (T5 — unified actionable Spaces control center)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    resetModHostStoreForTests();
    resetKiteSpaceSpacesStoreForTests();
    for (const fn of Object.values(ipcMocks)) {
      fn.mockReset();
    }
    batchPublishModHostSlices({
      git: {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        branch: 'main',
        ahead: 0,
        behind: 0,
        changedCount: 0,
        modifiedFiles: [],
        worktrees: [{ path: 'C:/repo', branch: 'main', isMain: true, dirtyCount: 0 }],
      },
      session: {
        workspaceId: 'ws-1',
        workspaceName: 'kite',
        activeThreadId: 'thread-main',
        activeThreadTitle: 'Main',
        effectiveMode: 'chat',
        elapsedMinutes: 5,
        elapsedLabel: '5m',
        startedAtMs: 1,
      },
    });
  });

  it('creates an isolated Space bound to a solo Chat thread and focuses it in 1 click', async () => {
    const user = userEvent.setup();
    ipcMocks.listWorkspaceSpaces.mockResolvedValue(makeSnapshot({ spaces: [] }));
    ipcMocks.beginWorkspaceSpace.mockResolvedValue({
      ok: true,
      space: {
        txId: 'tx-new1',
        slotId: 'slot-2',
        agentId: 'solo-new',
        intent: 'Try new cache',
        workspacePath: 'C:/repo/.git/kite-space/slots/slot-2',
        reusedWarmSlot: true,
        hydratedDeps: [],
        env: {},
      },
      threadId: 'thread-new-1',
    });

    const focused: string[] = [];
    const onFocus = (ev: Event) => {
      const detail = (ev as CustomEvent<{ threadId?: string }>).detail;
      if (detail?.threadId) focused.push(detail.threadId);
    };
    window.addEventListener(MOD_FOCUS_THREAD_EVENT, onFocus);

    try {
      render(
        <KiteSpaceSpacesMod
          manifest={OFFICIAL_KITESPACE_SPACES_MOD}
          region="right-dock"
          slot="right-dock"
          workspaceId="ws-1"
          data={{} as never}
          config={{}}
          onAction={vi.fn()}
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('kitespace-spaces-empty')).toBeInTheDocument();
      });
      // Solo/empty mode must NOT show idle peer conflict banner.
      expect(screen.queryByTestId('kitespace-spaces-conflict-banner')).toBeNull();

      await user.type(screen.getByTestId('kitespace-spaces-intent-input'), 'Try new cache');
      await user.click(screen.getByTestId('kitespace-spaces-new-chat-btn'));

      await waitFor(() => {
        expect(ipcMocks.beginWorkspaceSpace).toHaveBeenCalledWith({
          workspacePath: 'C:/repo',
          workspaceId: 'ws-1',
          intent: 'Try new cache',
          mode: 'chat',
        });
        expect(focused).toEqual(['thread-new-1']);
      });
    } finally {
      window.removeEventListener(MOD_FOCUS_THREAD_EVENT, onFocus);
    }
  });

  it('supports inline Diff inspection, Land, guarded dirty Discard, Warm +2, and Prune', async () => {
    const user = userEvent.setup();
    ipcMocks.listWorkspaceSpaces.mockResolvedValue(makeSnapshot());
    ipcMocks.inspectWorkspaceSpaceDiff.mockResolvedValue({
      ok: true,
      inspect: {
        txId: 'tx-solo1',
        agentId: 'solo-a1',
        kind: 'diff',
        truncated: false,
        content: 'diff --git a/src/auth.ts b/src/auth.ts\n+export const ok = true;',
      },
    });
    ipcMocks.landWorkspaceSpace.mockResolvedValue({
      ok: true,
      conflict: false,
      landed: {
        txId: 'tx-solo1',
        landed: true,
        mode: 'apply-working-tree',
        targetRef: 'refs/heads/kite-space/integration',
        filesChanged: ['src/auth.ts'],
        slotRecycled: true,
        slotRemoved: false,
        summary: 'Applied 1 file',
      },
    });
    ipcMocks.abortWorkspaceSpace.mockResolvedValue({
      ok: true,
      dirtyBlocked: false,
      aborted: { txId: 'tx-solo1', state: 'aborted', slotRecycled: true, slotRemoved: false },
    });
    ipcMocks.warmWorkspaceSlots.mockResolvedValue({
      ok: true,
      warmedCount: 2,
      slots: [],
    });
    ipcMocks.pruneWorkspaceSlots.mockResolvedValue({
      ok: true,
      prune: { staleTransactionsMarked: 1, slotsRemoved: 0, slotsRecycled: 1 },
      status: {} as never,
    });

    render(
      <KiteSpaceSpacesMod
        manifest={OFFICIAL_KITESPACE_SPACES_MOD}
        region="right-dock"
        slot="titlebar.pill"
        workspaceId="ws-1"
        data={{} as never}
        config={{}}
        onAction={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('kitespace-space-row-tx-solo1')).toBeInTheDocument();
    });

    // Inline Diff drawer
    await user.click(screen.getByTestId('kitespace-space-diff-tx-solo1'));
    await waitFor(() => {
      expect(screen.getByTestId('kitespace-space-diff-drawer-tx-solo1')).toHaveTextContent(
        'export const ok = true;',
      );
    });

    // Guarded Discard asks inline confirmation when dirtyCount > 0 before calling abort IPC
    await user.click(screen.getByTestId('kitespace-space-discard-tx-solo1'));
    expect(ipcMocks.abortWorkspaceSpace).not.toHaveBeenCalled();
    expect(screen.getByTestId('kitespace-space-confirm-discard-tx-solo1')).toBeInTheDocument();

    await user.click(screen.getByTestId('kitespace-space-confirm-discard-yes-tx-solo1'));
    await waitFor(() => {
      expect(ipcMocks.abortWorkspaceSpace).toHaveBeenCalledWith({
        txId: 'tx-solo1',
        workspacePath: 'C:/repo',
        discardDirty: true,
      });
    });

    // Warm +2 and Prune
    await user.click(screen.getByTestId('kitespace-spaces-warm-btn'));
    await waitFor(() => {
      expect(ipcMocks.warmWorkspaceSlots).toHaveBeenCalledWith('C:/repo', 2);
    });
    await user.click(screen.getByTestId('kitespace-spaces-prune-btn'));
    await waitFor(() => {
      expect(ipcMocks.pruneWorkspaceSlots).toHaveBeenCalledWith('C:/repo');
    });

    // Land button applies changes cleanly
    await user.click(screen.getByTestId('kitespace-space-land-tx-solo1'));
    await waitFor(() => {
      expect(ipcMocks.landWorkspaceSpace).toHaveBeenCalledWith({
        txId: 'tx-solo1',
        workspacePath: 'C:/repo',
        mode: 'apply-working-tree',
      });
    });
  });

  it('shows contextual inline Peer Conflict banner ONLY when >= 2 spaces overlap', async () => {
    const snap = makeSnapshot({
      spaces: [
        makeSpace({ txId: 'tx-a', agentId: 'worker-a', overlapSeverity: 'conflict_likely' }),
        makeSpace({ txId: 'tx-b', agentId: 'worker-b', overlapSeverity: 'conflict_likely' }),
      ],
      overlaps: [
        {
          txId: 'tx-a',
          agentId: 'worker-a',
          severity: 'conflict_likely',
          pathOverlaps: [{ path: 'src/auth.ts', peerTxId: 'tx-b', peerAgentId: 'worker-b', source: 'touched' }],
          contractOverlaps: [],
          baseDrift: [],
          symbolConflicts: ['src/auth.ts::verify'],
        },
      ],
    });
    ipcMocks.listWorkspaceSpaces.mockResolvedValue(snap);

    render(
      <KiteSpaceSpacesMod
        manifest={OFFICIAL_KITESPACE_SPACES_MOD}
        region="sidebar"
        slot="sidebar.mod-dock"
        workspaceId="ws-1"
        data={{} as never}
        config={{}}
        onAction={vi.fn()}
      />,
    );

    await waitFor(() => {
      const banner = screen.getByTestId('kitespace-spaces-conflict-banner');
      expect(banner).toHaveTextContent('conflict likely');
      expect(screen.getByTestId('kitespace-spaces-symbol-conflict')).toHaveTextContent(
        'src/auth.ts::verify',
      );
    });
  });
});
