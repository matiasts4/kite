import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyOddSpecsSnapshot,
  scanOddSpecs,
  type OddSpecsSnapshotDto,
} from './oddTracker';

describe('oddTracker IPC', () => {
  const invokeMock = vi.fn();

  beforeEach(() => {
    invokeMock.mockReset();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('returns a clean empty snapshot outside Tauri without throwing', async () => {
    const snapshot = await scanOddSpecs('  /workspace/kite  ');
    expect(snapshot).toEqual(createEmptyOddSpecsSnapshot('/workspace/kite'));

    const blankSnapshot = await scanOddSpecs('   ');
    expect(blankSnapshot).toEqual(createEmptyOddSpecsSnapshot(''));
  });

  it('invokes scan_odd_specs flat command with normalized cwd and includeInternal args', async () => {
    const mockSnapshot: OddSpecsSnapshotDto = {
      workspacePath: '/workspace/kite',
      scannedAtMs: 1_700_000_000_000,
      totalOddCount: 1,
      openCount: 1,
      inProgressCount: 1,
      completedCount: 0,
      supersededCount: 1,
      parkedCount: 0,
      totalTasks: 3,
      totalCompletedTasks: 1,
      totalPendingTasks: 2,
      specs: [
        {
          slug: 'odd-tracker-region-mod',
          title: 'ODD Tracker Official Region Mod',
          objective: 'Visualize ODD progress.',
          tier: 'public',
          relativePath: 'odd/tasks/odd-tracker-region-mod.md',
          status: 'in-progress',
          lifecycleStatus: 'active',
          module: 'workspace-mods',
          supersedes: ['old-mod-spec'],
          fixes: ['panel-layout-bug'],
          supersededBy: [],
          specsCount: 3,
          totalTasks: 3,
          completedTasks: 1,
          pendingTasks: 2,
          progressPct: 33,
          modifiedAtUnixMs: 1_700_000_000_000,
          tasks: [
            {
              id: 'T1',
              completed: true,
              specs: ['S1'],
              risk: 'none',
              highRisk: false,
              description: 'Implement Rust scanner',
            },
          ],
        },
      ],
    };

    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };
    invokeMock.mockResolvedValueOnce(mockSnapshot);

    const result = await scanOddSpecs('  /workspace/kite  ', true);
    expect(result).toEqual(mockSnapshot);
    expect(invokeMock).toHaveBeenCalledWith(
      'scan_odd_specs',
      {
        cwd: '/workspace/kite',
        includeInternal: true,
      },
      undefined
    );

    invokeMock.mockResolvedValueOnce(createEmptyOddSpecsSnapshot());
    await scanOddSpecs(null);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'scan_odd_specs',
      {
        cwd: null,
        includeInternal: null,
      },
      undefined
    );
  });

  it('propagates IPC errors explicitly instead of swallowing failures', async () => {
    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockRejectedValueOnce(new Error('Permission denied reading odd/tasks'));

    await expect(scanOddSpecs('/workspace/kite')).rejects.toThrow(
      'Permission denied reading odd/tasks'
    );
    expect(warnSpy).toHaveBeenCalled();
  });
});
