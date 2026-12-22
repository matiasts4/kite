import { invokeCommand } from './core';

export type BackgroundTaskKind =
  | 'thread'
  | 'teammate'
  | 'process'
  | 'terminal'
  | 'provider_task';

export type BackgroundTaskStatus =
  | 'running'
  | 'waiting'
  | 'done'
  | 'error'
  | 'stopped';

export type BackgroundTaskWakePolicy = 'on_each' | 'on_all' | 'none';

export interface BackgroundTaskItem {
  id: string;
  ownerThreadId: string;
  targetKind: BackgroundTaskKind;
  targetId: string;
  title: string;
  status: BackgroundTaskStatus;
  outlive: boolean;
  wakePolicy: BackgroundTaskWakePolicy;
  batchGroup?: string | null;
  command?: string | null;
  cwd?: string | null;
  pid?: number | null;
  exitCode?: number | null;
  summary?: string | null;
  outputTail?: string | null;
  startedAtUnixMs: number;
  updatedAtUnixMs: number;
  finishedAtUnixMs?: number | null;
  subagentId?: string | null;
  stopRequested?: boolean;
}

export interface BackgroundTasksSnapshot {
  tasks: BackgroundTaskItem[];
  activeCount: number;
  waitingCount: number;
}

export interface BackgroundTaskActionResult {
  ok: boolean;
  stopped?: boolean;
  stopRequested?: boolean;
  task?: BackgroundTaskItem;
  error?: string;
}

export interface ClearCompletedBackgroundTasksResult {
  ok: boolean;
  cleared?: number;
  error?: string;
}

export const BACKGROUND_TASKS_UPDATED_EVENT = 'kite:background-tasks-updated';

function emptySnapshot(): BackgroundTasksSnapshot {
  return {
    tasks: [],
    activeCount: 0,
    waitingCount: 0,
  };
}

export function normalizeBackgroundTasksSnapshot(
  raw: Partial<BackgroundTasksSnapshot> | null | undefined,
): BackgroundTasksSnapshot {
  if (!raw || typeof raw !== 'object') {
    return emptySnapshot();
  }
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.filter(
        (task) =>
          Boolean(task) &&
          typeof task === 'object' &&
          String((task as { targetKind?: string }).targetKind ?? '').toLowerCase() !== 'subagent',
      )
    : [];
  const activeCount = tasks.filter(
    (task) => task.status === 'running' || task.status === 'waiting',
  ).length;
  const waitingCount = tasks.filter((task) => task.status === 'waiting').length;
  return {
    tasks,
    activeCount,
    waitingCount,
  };
}

export async function listThreadBackgroundTasks(
  threadId: string,
): Promise<BackgroundTasksSnapshot> {
  if (!threadId || !threadId.trim()) {
    return emptySnapshot();
  }
  try {
    const res = await invokeCommand<BackgroundTasksSnapshot | null>(
      'list_thread_background_tasks',
      { threadId },
    );
    return normalizeBackgroundTasksSnapshot(res);
  } catch (err) {
    console.warn('[backgroundTasks] Failed to list thread background tasks:', err);
    return emptySnapshot();
  }
}

export async function stopBackgroundTask(
  taskId: string,
  ownerThreadId?: string,
): Promise<BackgroundTaskActionResult> {
  try {
    const res = await invokeCommand<BackgroundTaskActionResult | null>(
      'stop_background_task',
      {
        taskId,
        ...(ownerThreadId ? { ownerThreadId } : {}),
      },
    );
    if (res && typeof res === 'object' && typeof res.ok === 'boolean') {
      return res;
    }
    return { ok: false, error: 'Invalid stop_background_task response' };
  } catch (err) {
    console.warn('[backgroundTasks] Failed to stop background task:', err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function unwatchBackgroundTask(
  taskId: string,
  ownerThreadId?: string,
): Promise<BackgroundTaskActionResult> {
  try {
    const res = await invokeCommand<BackgroundTaskActionResult | null>(
      'unwatch_background_task',
      {
        taskId,
        ...(ownerThreadId ? { ownerThreadId } : {}),
      },
    );
    if (res && typeof res === 'object' && typeof res.ok === 'boolean') {
      return res;
    }
    return { ok: false, error: 'Invalid unwatch_background_task response' };
  } catch (err) {
    console.warn('[backgroundTasks] Failed to unwatch background task:', err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function clearCompletedBackgroundTasks(
  ownerThreadId: string,
): Promise<ClearCompletedBackgroundTasksResult> {
  try {
    const res = await invokeCommand<ClearCompletedBackgroundTasksResult | null>(
      'clear_completed_background_tasks',
      { ownerThreadId },
    );
    if (res && typeof res === 'object' && typeof res.ok === 'boolean') {
      return res;
    }
    return { ok: false, error: 'Invalid clear_completed_background_tasks response' };
  } catch (err) {
    console.warn('[backgroundTasks] Failed to clear completed background tasks:', err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
