import { invokeFlatCommand, isTauriEnvironment } from './core';
import type { OddLifecycleStatus, OddSpecStatus } from './oddTracker';

export type RoadmapModuleStatus = 'active' | 'planned' | 'completed' | 'parked';

export interface RoadmapLinkedOddDto {
  slug: string;
  title: string;
  relativePath: string;
  status: OddSpecStatus | string;
  lifecycleStatus?: OddLifecycleStatus;
  progressPct: number;
  totalTasks: number;
  completedTasks: number;
  pendingTasks?: number;
  supersededBy?: string[];
}

export interface RoadmapTaskSummaryDto {
  total: number;
  open: number;
  inProgress: number;
  review: number;
  done: number;
}

export interface RoadmapModuleDto {
  slug: string;
  title: string;
  status: RoadmapModuleStatus | string;
  priority: string;
  inActiveFocus: boolean;
  definitionOfDone: string | null;
  nextMilestone: string | null;
  totalOdds: number;
  completedOdds: number;
  openOdds: number;
  supersededOdds: number;
  totalOddTasks: number;
  completedOddTasks: number;
  progressPct: number;
  linkedOdds: RoadmapLinkedOddDto[];
  taskSummary: RoadmapTaskSummaryDto;
}

export interface ProjectMemoryStatsDto {
  activeCount: number;
  lessonCount: number;
  decisionCount: number;
  oddCount: number;
  reviewDueCount: number;
  relationCount: number;
  sessionCount: number;
}

export interface ProjectRoadmapSnapshotDto {
  workspacePath: string;
  projectKey: string;
  scannedAtMs: number;
  hasRoadmapFile: boolean;
  wipLimit: number;
  activeFocus: string[];
  totalModules: number;
  completedModules: number;
  activeModules: number;
  totalOddCount: number;
  openOddCount: number;
  supersededOddCount: number;
  parkedOddCount: number;
  totalLinkedTasks: number;
  openLinkedTasks: number;
  memoryStats: ProjectMemoryStatsDto;
  modules: RoadmapModuleDto[];
}

/**
 * Returns an empty Project Roadmap snapshot for browser fallback or initial loading states.
 */
export function createEmptyProjectRoadmapSnapshot(
  workspacePath = ''
): ProjectRoadmapSnapshotDto {
  return {
    workspacePath,
    projectKey: '',
    scannedAtMs: 0,
    hasRoadmapFile: false,
    wipLimit: 2,
    activeFocus: [],
    totalModules: 0,
    completedModules: 0,
    activeModules: 0,
    totalOddCount: 0,
    openOddCount: 0,
    supersededOddCount: 0,
    parkedOddCount: 0,
    totalLinkedTasks: 0,
    openLinkedTasks: 0,
    memoryStats: {
      activeCount: 0,
      lessonCount: 0,
      decisionCount: 0,
      oddCount: 0,
      reviewDueCount: 0,
      relationCount: 0,
      sessionCount: 0,
    },
    modules: [],
  };
}

/**
 * Scans `<workspace>/odd/ROADMAP.md`, workspace ODD specs, linked tickets, and
 * Project Memory telemetry via the read-only `scan_project_roadmap` Tauri command.
 */
export async function scanProjectRoadmap(
  cwd?: string | null
): Promise<ProjectRoadmapSnapshotDto> {
  const normalizedCwd = cwd?.trim() ? cwd.trim() : null;
  if (!isTauriEnvironment()) {
    return createEmptyProjectRoadmapSnapshot(normalizedCwd ?? '');
  }
  return invokeFlatCommand<ProjectRoadmapSnapshotDto>('scan_project_roadmap', {
    cwd: normalizedCwd,
  });
}
