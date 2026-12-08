import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ODD_TRACKER_REFRESH_EVENT,
  buildOddContinuePrompt,
  dispatchOddTrackerRefresh,
  filterOddSpecs,
  useOddTrackerData,
} from './oddTrackerData';
import {
  createEmptyOddSpecsSnapshot,
  scanOddSpecs,
  type OddSpecItemDto,
  type OddSpecsSnapshotDto,
} from '../ipc/oddTracker';
import { copyWorkspacePath } from '../ipc/core';

vi.mock('../ipc/oddTracker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ipc/oddTracker')>();
  return {
    ...actual,
    scanOddSpecs: vi.fn(),
  };
});

vi.mock('../ipc/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ipc/core')>();
  return {
    ...actual,
    copyWorkspacePath: vi.fn(),
  };
});

function makeSpec(overrides: Partial<OddSpecItemDto> = {}): OddSpecItemDto {
  return {
    slug: 'odd-tracker-region-mod',
    title: 'ODD Tracker Official Region Mod',
    objective: 'Visualize workspace ODD progress cards.',
    tier: 'public',
    relativePath: 'odd/tasks/odd-tracker-region-mod.md',
    status: 'in-progress',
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
        risk: 'item 3 (new IPC)',
        highRisk: true,
        description: 'Implement Rust scanner',
      },
      {
        id: 'T2',
        completed: false,
        specs: ['S2'],
        risk: 'none',
        highRisk: false,
        description: 'Add frontend IPC and mod registration',
      },
      {
        id: 'T3',
        completed: false,
        specs: ['S3'],
        risk: 'none',
        highRisk: false,
        description: 'Build OddTrackerPanel visual cards',
      },
    ],
    ...overrides,
  };
}

function makeSnapshot(specs: OddSpecItemDto[]): OddSpecsSnapshotDto {
  return {
    ...createEmptyOddSpecsSnapshot('/repo/kite'),
    scannedAtMs: 1_700_000_000_123,
    totalOddCount: specs.length,
    openCount: specs.filter((s) => s.status !== 'completed').length,
    inProgressCount: specs.filter((s) => s.status === 'in-progress').length,
    completedCount: specs.filter((s) => s.status === 'completed').length,
    specs,
  };
}

describe('oddTrackerData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as unknown as { __kiteActiveWorkspace?: unknown }).__kiteActiveWorkspace;
    vi.mocked(scanOddSpecs).mockResolvedValue(createEmptyOddSpecsSnapshot());
    vi.mocked(copyWorkspacePath).mockResolvedValue('/repo/kite');
  });

  it('filters ODD specs by mode (open default, completed, all) and query across metadata & tasks', () => {
    const openInProgress = makeSpec({
      slug: 'voice-pipeline',
      title: 'Voice Pipeline Parity',
      objective: 'Low-latency TTS streaming',
      status: 'in-progress',
    });
    const openPending = makeSpec({
      slug: 'empty-draft',
      title: 'Empty Draft Spec',
      objective: null,
      status: 'pending',
      totalTasks: 0,
      completedTasks: 0,
      pendingTasks: 0,
      tasks: [],
    });
    const finished = makeSpec({
      slug: 'theme-tokens',
      title: 'Theme Tokens Audit',
      objective: 'Enforce 4-tier radii',
      status: 'completed',
      totalTasks: 2,
      completedTasks: 2,
      pendingTasks: 0,
      progressPct: 100,
      tasks: [
        {
          id: 'T9',
          completed: true,
          specs: ['S4'],
          risk: 'none',
          highRisk: false,
          description: 'Verify CSS radius tokens',
        },
      ],
    });

    const allSpecs = [openInProgress, openPending, finished];

    // Default mode is 'open' -> keeps in-progress and pending (including 0-task specs)
    expect(filterOddSpecs(allSpecs).map((s) => s.slug)).toEqual([
      'voice-pipeline',
      'empty-draft',
    ]);
    expect(filterOddSpecs(allSpecs, { mode: 'completed' }).map((s) => s.slug)).toEqual([
      'theme-tokens',
    ]);
    expect(filterOddSpecs(allSpecs, { mode: 'all' })).toHaveLength(3);

    // Query matches title, slug, objective, task id, task description, and task spec refs
    expect(filterOddSpecs(allSpecs, { mode: 'all', query: 'voice' }).map((s) => s.slug)).toEqual([
      'voice-pipeline',
    ]);
    expect(filterOddSpecs(allSpecs, { mode: 'all', query: 'tts' }).map((s) => s.slug)).toEqual([
      'voice-pipeline',
    ]);
    expect(filterOddSpecs(allSpecs, { mode: 'all', query: 't9' }).map((s) => s.slug)).toEqual([
      'theme-tokens',
    ]);
    expect(filterOddSpecs(allSpecs, { mode: 'all', query: 's4' }).map((s) => s.slug)).toEqual([
      'theme-tokens',
    ]);
    expect(
      filterOddSpecs(allSpecs, { mode: 'open', query: 'radii' }).map((s) => s.slug)
    ).toEqual([]);
  });

  it('excludes superseded and parked specs from open/completed and exposes them in archived', () => {
    const active = makeSpec({
      slug: 'active-spec',
      status: 'in-progress',
      lifecycleStatus: 'active',
      module: 'core-engine',
    });
    const completed = makeSpec({
      slug: 'done-spec',
      status: 'completed',
      lifecycleStatus: 'completed',
      module: 'ui-shell',
    });
    const superseded = makeSpec({
      slug: 'old-spec',
      status: 'in-progress',
      lifecycleStatus: 'superseded',
      module: 'legacy-voice',
      supersededBy: ['voice-v2'],
    });
    const parked = makeSpec({
      slug: 'paused-spec',
      status: 'pending',
      lifecycleStatus: 'parked',
      module: 'experiments',
    });

    const specs = [active, completed, superseded, parked];

    expect(filterOddSpecs(specs, { mode: 'open' }).map((s) => s.slug)).toEqual(['active-spec']);
    expect(filterOddSpecs(specs, { mode: 'completed' }).map((s) => s.slug)).toEqual(['done-spec']);
    expect(filterOddSpecs(specs, { mode: 'archived' }).map((s) => s.slug)).toEqual([
      'old-spec',
      'paused-spec',
    ]);
    expect(filterOddSpecs(specs, { mode: 'all' })).toHaveLength(4);
    expect(
      filterOddSpecs(specs, { mode: 'archived', query: 'legacy-voice' }).map((s) => s.slug)
    ).toEqual(['old-spec']);
  });

  it('builds non-intrusive Continue prompts for a specific task or whole spec', () => {
    const spec = makeSpec();
    const taskPrompt = buildOddContinuePrompt(spec, spec.tasks[1]);
    expect(taskPrompt).toBe(
      'Continue Spec: odd/tasks/odd-tracker-region-mod.md, T2 (S2) — Add frontend IPC and mod registration'
    );

    const noSpecsTaskPrompt = buildOddContinuePrompt(spec, {
      id: 'T4',
      completed: false,
      specs: [],
      risk: null,
      highRisk: false,
      description: 'Wire RightDock host',
    });
    expect(noSpecsTaskPrompt).toBe(
      'Continue Spec: odd/tasks/odd-tracker-region-mod.md, T4 — Wire RightDock host'
    );

    const specPrompt = buildOddContinuePrompt(spec);
    expect(specPrompt).toBe(
      'Continue Spec: odd/tasks/odd-tracker-region-mod.md (pending: T2, T3)'
    );

    const noPendingPrompt = buildOddContinuePrompt(
      makeSpec({
        tasks: [spec.tasks[0]],
        pendingTasks: 0,
        completedTasks: 1,
        totalTasks: 1,
        status: 'completed',
      })
    );
    expect(noPendingPrompt).toBe('Continue Spec: odd/tasks/odd-tracker-region-mod.md');
  });

  it('loads specs via useOddTrackerData, refreshes on event, and surfaces errors without silent catch', async () => {
    const initialSnapshot = makeSnapshot([makeSpec()]);
    vi.mocked(scanOddSpecs).mockResolvedValueOnce(initialSnapshot);

    const { result } = renderHook(() => useOddTrackerData('/repo/kite', false));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.snapshot.totalOddCount).toBe(1);
    });
    expect(scanOddSpecs).toHaveBeenCalledWith('/repo/kite', false);
    expect(result.current.error).toBeNull();

    // Global refresh event triggers rescan
    const refreshedSnapshot = makeSnapshot([
      makeSpec({ slug: 'refreshed-spec', title: 'Refreshed Spec' }),
    ]);
    vi.mocked(scanOddSpecs).mockResolvedValueOnce(refreshedSnapshot);

    act(() => {
      dispatchOddTrackerRefresh();
    });

    await waitFor(() => {
      expect(result.current.snapshot.specs[0]?.slug).toBe('refreshed-spec');
    });

    // Error state is surfaced cleanly and logged
    vi.mocked(scanOddSpecs).mockRejectedValueOnce(new Error('Scanner failed'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await act(async () => {
      await result.current.refresh();
    });

    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
    expect(result.current.error).toBe('Scanner failed');

    // Verify ODD_TRACKER_REFRESH_EVENT constant
    expect(ODD_TRACKER_REFRESH_EVENT).toBe('kite:odd-tracker-refresh');
  });

  it('resolves workspaceId to filesystem path via copyWorkspacePath inside Tauri', async () => {
    (window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__ =
      {};
    vi.mocked(copyWorkspacePath).mockResolvedValueOnce('C:\\Projects\\kite');
    vi.mocked(scanOddSpecs).mockResolvedValueOnce(makeSnapshot([makeSpec()]));

    const { result } = renderHook(() => useOddTrackerData('ws-uuid-1', true));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.snapshot.totalOddCount).toBe(1);
    });
    expect(copyWorkspacePath).toHaveBeenCalledWith('ws-uuid-1');
    expect(scanOddSpecs).toHaveBeenCalledWith('C:\\Projects\\kite', true);
  });
});
