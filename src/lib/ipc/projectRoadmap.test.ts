import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyProjectRoadmapSnapshot,
  scanProjectRoadmap,
  type ProjectRoadmapSnapshotDto,
} from './projectRoadmap';

describe('projectRoadmap IPC', () => {
  const invokeMock = vi.fn();

  beforeEach(() => {
    invokeMock.mockReset();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('returns an empty snapshot outside Tauri without throwing', async () => {
    const snapshot = await scanProjectRoadmap('  /workspace/kite  ');
    expect(snapshot).toEqual(createEmptyProjectRoadmapSnapshot('/workspace/kite'));

    const blank = await scanProjectRoadmap('   ');
    expect(blank).toEqual(createEmptyProjectRoadmapSnapshot(''));
  });

  it('invokes scan_project_roadmap flat command with normalized cwd', async () => {
    const mockSnapshot: ProjectRoadmapSnapshotDto = {
      ...createEmptyProjectRoadmapSnapshot('/workspace/kite'),
      projectKey: 'kite',
      scannedAtMs: 1_700_000_000_000,
      hasRoadmapFile: true,
      wipLimit: 2,
      activeFocus: ['project-memory'],
      totalModules: 1,
      activeModules: 1,
      totalOddCount: 2,
      openOddCount: 1,
      modules: [
        {
          slug: 'project-memory',
          title: 'Project Memory & Roadmap',
          status: 'active',
          priority: 'P0',
          inActiveFocus: true,
          definitionOfDone: 'All 5 specs verified',
          nextMilestone: 'Ship Region Mod',
          totalOdds: 2,
          completedOdds: 1,
          openOdds: 1,
          supersededOdds: 0,
          totalOddTasks: 10,
          completedOddTasks: 6,
          progressPct: 60,
          linkedOdds: [],
          taskSummary: { total: 4, open: 2, inProgress: 1, review: 0, done: 1 },
        },
      ],
    };

    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };
    invokeMock.mockResolvedValueOnce(mockSnapshot);

    const res = await scanProjectRoadmap('  /workspace/kite  ');
    expect(res).toEqual(mockSnapshot);
    expect(invokeMock).toHaveBeenCalledWith(
      'scan_project_roadmap',
      { cwd: '/workspace/kite' },
      undefined
    );

    invokeMock.mockResolvedValueOnce(createEmptyProjectRoadmapSnapshot());
    await scanProjectRoadmap(null);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'scan_project_roadmap',
      { cwd: null },
      undefined
    );
  });

  it('propagates IPC errors explicitly instead of swallowing failures', async () => {
    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invokeMock.mockRejectedValueOnce(new Error('Failed to parse ROADMAP.md'));

    await expect(scanProjectRoadmap('/workspace/kite')).rejects.toThrow(
      'Failed to parse ROADMAP.md'
    );
    expect(warnSpy).toHaveBeenCalled();
  });
});
