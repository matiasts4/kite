import { invokeFlatCommand, isTauriEnvironment } from './core';

export type OddSpecTier = 'public' | 'internal';
export type OddSpecStatus = 'pending' | 'in-progress' | 'completed';
export type OddLifecycleStatus = 'active' | 'completed' | 'superseded' | 'parked';

export interface OddSpecTaskItemDto {
  id: string;
  completed: boolean;
  specs: string[];
  risk: string | null;
  highRisk: boolean;
  description: string;
}

export interface OddSpecItemDto {
  slug: string;
  title: string;
  objective: string | null;
  tier: OddSpecTier;
  relativePath: string;
  status: OddSpecStatus;
  lifecycleStatus?: OddLifecycleStatus;
  module?: string | null;
  supersedes?: string[];
  fixes?: string[];
  supersededBy?: string[];
  specsCount: number;
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
  progressPct: number;
  modifiedAtUnixMs: number;
  tasks: OddSpecTaskItemDto[];
}

export interface OddSpecsSnapshotDto {
  workspacePath: string;
  scannedAtMs: number;
  totalOddCount: number;
  openCount: number;
  inProgressCount: number;
  completedCount: number;
  supersededCount?: number;
  parkedCount?: number;
  totalTasks: number;
  totalCompletedTasks: number;
  totalPendingTasks: number;
  specs: OddSpecItemDto[];
}

/**
 * Returns an empty ODD specs snapshot for browser fallback or initial loading states.
 */
export function createEmptyOddSpecsSnapshot(workspacePath = ''): OddSpecsSnapshotDto {
  return {
    workspacePath,
    scannedAtMs: 0,
    totalOddCount: 0,
    openCount: 0,
    inProgressCount: 0,
    completedCount: 0,
    supersededCount: 0,
    parkedCount: 0,
    totalTasks: 0,
    totalCompletedTasks: 0,
    totalPendingTasks: 0,
    specs: [],
  };
}

/**
 * Scans workspace ODD specification files (`odd/tasks/*.md` and optionally `.kite/tasks/*.md`)
 * via the read-only `scan_odd_specs` Rust Tauri command.
 */
export async function scanOddSpecs(
  cwd?: string | null,
  includeInternal?: boolean
): Promise<OddSpecsSnapshotDto> {
  const normalizedCwd = cwd?.trim() ? cwd.trim() : null;
  if (!isTauriEnvironment()) {
    return createEmptyOddSpecsSnapshot(normalizedCwd ?? '');
  }
  return invokeFlatCommand<OddSpecsSnapshotDto>('scan_odd_specs', {
    cwd: normalizedCwd,
    includeInternal: includeInternal ?? null,
  });
}
