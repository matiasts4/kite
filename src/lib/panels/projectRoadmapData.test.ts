import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROJECT_ROADMAP_REFRESH_EVENT,
  buildModuleContinuePrompt,
  dispatchProjectRoadmapRefresh,
  extractErrorMessage,
  sortRoadmapModules,
  useProjectRoadmapData,
} from './projectRoadmapData';
import {
  createEmptyProjectRoadmapSnapshot,
  scanProjectRoadmap,
  type ProjectRoadmapSnapshotDto,
  type RoadmapModuleDto,
} from '../ipc/projectRoadmap';
import { copyWorkspacePath } from '../ipc/core';

vi.mock('../ipc/projectRoadmap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ipc/projectRoadmap')>();
  return {
    ...actual,
    scanProjectRoadmap: vi.fn(),
  };
});

vi.mock('../ipc/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ipc/core')>();
  return {
    ...actual,
    copyWorkspacePath: vi.fn(),
  };
});

function makeModule(overrides: Partial<RoadmapModuleDto> = {}): RoadmapModuleDto {
  return {
    slug: 'project-memory',
    title: 'Project Memory & Roadmap',
    status: 'active',
    priority: 'P0',
    inActiveFocus: true,
    definitionOfDone: 'All 5 specs verified.',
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
    ...overrides,
  };
}

function makeSnapshot(modules: RoadmapModuleDto[]): ProjectRoadmapSnapshotDto {
  return {
    ...createEmptyProjectRoadmapSnapshot('/repo/kite'),
    hasRoadmapFile: true,
    totalModules: modules.length,
    activeModules: modules.filter((m) => m.status === 'active').length,
    completedModules: modules.filter((m) => m.status === 'completed').length,
    modules,
  };
}

describe('projectRoadmapData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as unknown as { __kiteActiveWorkspace?: unknown }).__kiteActiveWorkspace;
    vi.mocked(scanProjectRoadmap).mockResolvedValue(createEmptyProjectRoadmapSnapshot());
    vi.mocked(copyWorkspacePath).mockResolvedValue('/repo/kite');
  });

  it('sorts modules with Active Focus first and builds concise continue prompts', () => {
    const doneMod = makeModule({
      slug: 'done-mod',
      title: 'Done Mod',
      status: 'completed',
      priority: 'P0',
      inActiveFocus: false,
    });
    const plannedMod = makeModule({
      slug: 'planned-mod',
      title: 'Planned Mod',
      status: 'planned',
      priority: 'P1',
      inActiveFocus: false,
    });
    const focusMod = makeModule({
      slug: 'focus-mod',
      title: 'Focus Mod',
      status: 'active',
      priority: 'P1',
      inActiveFocus: true,
    });

    expect(sortRoadmapModules([doneMod, plannedMod, focusMod]).map((m) => m.slug)).toEqual([
      'focus-mod',
      'planned-mod',
      'done-mod',
    ]);

    expect(buildModuleContinuePrompt(focusMod)).toBe(
      'Continue Module "Focus Mod" (focus-mod) — Next milestone: Ship Region Mod'
    );
    expect(
      buildModuleContinuePrompt(focusMod, {
        slug: 'spec-1',
        title: 'Spec 1',
        relativePath: 'odd/tasks/spec-1.md',
        status: 'in-progress',
        progressPct: 50,
        totalTasks: 4,
        completedTasks: 2,
      })
    ).toBe('Continue Module "Focus Mod" (focus-mod) — Spec: odd/tasks/spec-1.md');
  });

  it('loads roadmap via useProjectRoadmapData, refreshes on event, and surfaces errors', async () => {
    vi.mocked(scanProjectRoadmap).mockResolvedValueOnce(makeSnapshot([makeModule()]));
    const { result } = renderHook(() => useProjectRoadmapData('/repo/kite'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.snapshot.totalModules).toBe(1);
    });
    expect(scanProjectRoadmap).toHaveBeenCalledWith('/repo/kite');
    expect(result.current.resolvedCwd).toBe('/repo/kite');
    expect(result.current.error).toBeNull();

    vi.mocked(scanProjectRoadmap).mockResolvedValueOnce(
      makeSnapshot([makeModule({ slug: 'updated-mod', title: 'Updated Mod' })])
    );
    act(() => {
      dispatchProjectRoadmapRefresh();
    });

    await waitFor(() => {
      expect(result.current.snapshot.modules[0]?.slug).toBe('updated-mod');
    });
    expect(PROJECT_ROADMAP_REFRESH_EVENT).toBe('kite:project-roadmap-refresh');

    vi.mocked(scanProjectRoadmap).mockRejectedValueOnce(new Error('Roadmap scan error'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => {
      await result.current.refresh();
    });
    expect(warnSpy).toHaveBeenCalled();
    expect(result.current.error).toBe('Roadmap scan error');
  });

  it('extractErrorMessage unwraps Tauri IPC strings, Errors, objects, and falls back when empty', () => {
    expect(extractErrorMessage('  Backend panic message  ', 'Fallback')).toBe(
      'Backend panic message'
    );
    expect(extractErrorMessage(new Error('Thrown error'), 'Fallback')).toBe('Thrown error');
    expect(extractErrorMessage({ message: 'Object error' }, 'Fallback')).toBe('Object error');
    expect(extractErrorMessage('   ', 'Fallback')).toBe('Fallback');
    expect(extractErrorMessage(null, 'Fallback')).toBe('Fallback');
  });
});
