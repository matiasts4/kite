import type {
  ChatItem,
  TaskListEntry,
  TaskListMeta,
  TaskListOp,
  TaskListStatus,
} from '../../../../types';

export interface NormalizedTask {
  content: string;
  status: TaskListStatus;
  activeForm?: string;
  taskId?: string;
}

export interface NormalizedTaskList {
  tasks: NormalizedTask[];
  explanation?: string;
  planId?: string;
  sourceKey: string;
}

export type TaskChangeKind =
  | 'added'
  | 'removed'
  | 'started'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'pending'
  | 'updated';

export interface TaskChange {
  kind: TaskChangeKind;
  task: NormalizedTask;
}

export interface TaskListTimelineEntry {
  itemId: string;
  list: NormalizedTaskList;
  previous?: NormalizedTaskList;
  changes: TaskChange[];
  /** Stable identifier for the ongoing task-list lifecycle (`${sourceKey}#${epoch}`). */
  lifecycleId: string;
  /** True when a newer valid snapshot in the same lifecycle supersedes this historical item. */
  isSuperseded: boolean;
  /** True when the snapshot carries no visible changes vs its predecessor or is a control clear. */
  isHiddenControl: boolean;
  /** True when identical to the immediately preceding task-list snapshot in the same turn. */
  isDuplicateNoop: boolean;
}

export interface TaskListProgress {
  completed: number;
  inProgress: number;
  pending: number;
  skipped: number;
  failed: number;
  total: number;
  ratio: number;
  allTerminal: boolean;
  activeTask: NormalizedTask | null;
}

export interface ThreadTaskListProjection {
  /** Active task list to display in the top-right Thread HUD (null when cleared or settled before a newer turn). */
  activeList: NormalizedTaskList | null;
  /** Per-item timeline data for rendering compact inline diff rows. */
  byItemId: ReadonlyMap<string, TaskListTimelineEntry>;
  /** Item IDs that are hidden task-list control frames (`removed: true` or duplicate no-ops). */
  hiddenItemIds: ReadonlySet<string>;
}

const VALID_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'in_progress',
  'completed',
  'skipped',
  'failed',
]);

function normalizeStatus(raw: unknown): TaskListStatus {
  if (typeof raw !== 'string') return 'pending';
  const slug = raw.trim().toLowerCase().replace(/-/g, '_');
  if (slug === 'in_progress' || slug === 'inprogress' || slug === 'running' || slug === 'active') {
    return 'in_progress';
  }
  if (slug === 'completed' || slug === 'complete' || slug === 'done' || slug === 'finished') {
    return 'completed';
  }
  if (slug === 'skipped' || slug === 'cancelled' || slug === 'canceled') {
    return 'skipped';
  }
  if (slug === 'failed' || slug === 'error') {
    return 'failed';
  }
  return VALID_STATUSES.has(slug) ? (slug as TaskListStatus) : 'pending';
}

function cleanString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeEntries(entries: readonly TaskListEntry[] | undefined | null): NormalizedTask[] {
  if (!Array.isArray(entries)) return [];
  const out: NormalizedTask[] = [];
  for (const raw of entries) {
    const content = cleanString(raw?.content);
    if (!content) continue;
    const status = normalizeStatus(raw.status);
    const activeForm = cleanString(raw.activeForm);
    const taskId = cleanString(raw.taskId);
    out.push({
      content,
      status,
      ...(activeForm ? { activeForm } : {}),
      ...(taskId ? { taskId } : {}),
    });
  }
  return out;
}

function canonicalSourceKey(planId?: string, sourceTool?: string): string {
  if (planId) return `plan:${planId}`;
  const slug = (sourceTool ?? '').trim().toLowerCase();
  if (slug === 'todowrite' || slug === 'todo_write') return 'tool:todowrite';
  if (slug === 'task_create' || slug === 'task_update') return 'tool:task_ops';
  return 'tool:plan';
}

function canonicalToolSlug(rawName: string | null | undefined): string {
  return (rawName ?? '')
    .trim()
    .replace(/^(?:Run|Call)\s+/i, '')
    .toLowerCase()
    .replace(/[-\s]+/g, '_');
}

export function isTaskListToolName(name: string | null | undefined): boolean {
  const slug = canonicalToolSlug(name);
  return (
    slug === 'update_steps' ||
    slug === 'updatesteps' ||
    slug === 'todowrite' ||
    slug === 'todo_write' ||
    slug === 'update_plan' ||
    slug === 'updateplan' ||
    slug === 'taskcreate' ||
    slug === 'task_create' ||
    slug === 'taskupdate' ||
    slug === 'task_update'
  );
}

function parseLegacyPlanMarkdown(text: string): NormalizedTask[] | null {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const tasks: NormalizedTask[] = [];
  for (const line of lines) {
    const match = /^[-*]\s+\[([^\]]+)\]\s+(.+)$/.exec(line);
    if (!match) return null;
    const rawStatus = match[1]?.trim() ?? '';
    const content = match[2]?.trim() ?? '';
    if (!content) continue;
    const status =
      rawStatus === 'x' || rawStatus === 'X'
        ? 'completed'
        : rawStatus === ' ' || rawStatus === ''
          ? 'pending'
          : normalizeStatus(rawStatus);
    tasks.push({ content, status });
  }
  return tasks.length > 0 ? tasks : null;
}

function tryParseJsonPayload(raw: string | null | undefined): Record<string, unknown> | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  try {
    return asRecord(JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)));
  } catch {
    return null;
  }
}

function parseFallbackRawToolPayload(
  toolName: string,
  payload: Record<string, unknown>,
): TaskListMeta | null {
  const slug = canonicalToolSlug(toolName);
  if (slug === 'update_steps' || slug === 'updatesteps') {
    let rawSteps = payload.steps;
    if (typeof rawSteps === 'string') {
      try {
        rawSteps = JSON.parse(rawSteps);
      } catch {
        return null;
      }
    }
    if (!Array.isArray(rawSteps)) return null;
    const tasks: TaskListEntry[] = [];
    for (const item of rawSteps) {
      const rec = asRecord(item);
      const content = cleanString(rec?.title ?? rec?.content ?? rec?.step);
      if (!content) continue;
      tasks.push({ content, status: normalizeStatus(rec?.status) });
    }
    if (rawSteps.length > 0 && tasks.length === 0) return null;
    return {
      tasks,
      planId: cleanString(payload.planId ?? payload.plan_id),
      explanation: cleanString(payload.explanation),
      sourceTool: 'update_steps',
    };
  }
  if (slug === 'todowrite' || slug === 'todo_write') {
    const rawTodos = payload.todos;
    if (!Array.isArray(rawTodos)) return null;
    const tasks: TaskListEntry[] = [];
    for (const item of rawTodos) {
      const rec = asRecord(item);
      const content = cleanString(rec?.content ?? rec?.title ?? rec?.step);
      if (!content) continue;
      tasks.push({
        content,
        status: normalizeStatus(rec?.status),
        activeForm: cleanString(rec?.activeForm ?? rec?.active_form),
      });
    }
    if (rawTodos.length > 0 && tasks.length === 0) return null;
    return { tasks, sourceTool: 'todowrite' };
  }
  if (slug === 'update_plan' || slug === 'updateplan') {
    const rawPlan = payload.plan;
    if (!Array.isArray(rawPlan)) return null;
    const tasks: TaskListEntry[] = [];
    for (const item of rawPlan) {
      const rec = asRecord(item);
      const content = cleanString(rec?.step ?? rec?.title ?? rec?.content);
      if (!content) continue;
      tasks.push({ content, status: normalizeStatus(rec?.status) });
    }
    if (rawPlan.length > 0 && tasks.length === 0) return null;
    return {
      tasks,
      explanation: cleanString(payload.explanation),
      sourceTool: 'update_plan',
    };
  }
  return null;
}

/** Extracts canonical [`TaskListMeta`] from a `ChatItem` (structured backend field or legacy fallback). */
export function extractTaskListMeta(item: ChatItem | null | undefined): TaskListMeta | null {
  if (!item || (item.kind !== 'tool' && item.kind !== 'command')) return null;
  if (item.taskList) {
    return item.taskList;
  }
  const toolName = item.toolName || item.title || '';
  if (item.toolKind === 'taskList' || isTaskListToolName(toolName)) {
    const payload = tryParseJsonPayload(item.detail) ?? tryParseJsonPayload(item.text);
    if (payload) {
      const parsed = parseFallbackRawToolPayload(toolName || 'update_steps', payload);
      if (parsed) return parsed;
    }
  }
  // Backward-compatible upgrade for historical persisted `planUpdate` checklist items.
  if (item.toolKind === 'planUpdate' && item.text) {
    const legacyTasks = parseLegacyPlanMarkdown(item.text);
    if (legacyTasks) {
      const rawTitle = (item.title ?? '').replace(/^Plan\s*·\s*/i, '').trim();
      const explanation =
        rawTitle && rawTitle.toLowerCase() !== 'plan' && rawTitle.toLowerCase() !== 'tasks'
          ? rawTitle
          : undefined;
      return {
        tasks: legacyTasks,
        explanation,
        sourceTool: 'update_plan',
      };
    }
  }
  return null;
}

/** True when a `ChatItem` represents a task-list update or control clear. */
export function isTaskListItem(item: ChatItem | null | undefined): boolean {
  if (!item || (item.kind !== 'tool' && item.kind !== 'command')) return false;
  if (item.toolKind === 'taskList' || Boolean(item.taskList)) return true;
  return extractTaskListMeta(item) !== null;
}

function isFailedItem(item: ChatItem): boolean {
  if (item.status === 'failed') return true;
  if (typeof item.exitCode === 'number' && item.exitCode !== 0) return true;
  return false;
}

function isRunningItem(item: ChatItem): boolean {
  return Boolean(
    item.streaming ||
      item.status === 'running' ||
      item.status === 'inProgress' ||
      item.status === 'pending',
  );
}

function isTaskListTerminal(list: NormalizedTaskList): boolean {
  return (
    list.tasks.length > 0 &&
    list.tasks.every((t) => t.status !== 'pending' && t.status !== 'in_progress')
  );
}

export function taskListsEqual(
  a: NormalizedTaskList | undefined,
  b: NormalizedTaskList | undefined,
): boolean {
  if (!a || !b) return false;
  if ((a.planId ?? '') !== (b.planId ?? '')) return false;
  if ((a.explanation ?? '') !== (b.explanation ?? '')) return false;
  if (a.tasks.length !== b.tasks.length) return false;
  for (let i = 0; i < a.tasks.length; i += 1) {
    const ta = a.tasks[i]!;
    const tb = b.tasks[i]!;
    if (
      ta.content !== tb.content ||
      ta.status !== tb.status ||
      (ta.activeForm ?? '') !== (tb.activeForm ?? '')
    ) {
      return false;
    }
  }
  return true;
}

function taskIdentityKey(task: NormalizedTask): string {
  return task.taskId ? `id:${task.taskId}` : `c:${task.content}`;
}

/** Computes semantic changes between a previous task list and the current snapshot. */
export function diffTaskLists(
  previous: NormalizedTaskList | undefined,
  current: NormalizedTaskList,
): TaskChange[] {
  if (!previous) {
    return current.tasks.map((task) => ({
      kind:
        task.status === 'in_progress'
          ? 'started'
          : task.status === 'completed'
            ? 'completed'
            : task.status === 'skipped'
              ? 'skipped'
              : task.status === 'failed'
                ? 'failed'
                : 'added',
      task,
    }));
  }

  const prevByKey = new Map<string, NormalizedTask>();
  for (const task of previous.tasks) {
    prevByKey.set(taskIdentityKey(task), task);
    if (task.taskId) {
      prevByKey.set(`c:${task.content}`, task);
    }
  }

  const nextKeys = new Set<string>();
  const changes: TaskChange[] = [];

  for (const task of current.tasks) {
    const idKey = taskIdentityKey(task);
    nextKeys.add(idKey);
    nextKeys.add(`c:${task.content}`);
    const prev = prevByKey.get(idKey) ?? prevByKey.get(`c:${task.content}`);
    if (!prev) {
      changes.push({
        kind:
          task.status === 'in_progress'
            ? 'started'
            : task.status === 'completed'
              ? 'completed'
              : task.status === 'skipped'
                ? 'skipped'
                : task.status === 'failed'
                  ? 'failed'
                  : 'added',
        task,
      });
      continue;
    }
    if (prev.status !== task.status) {
      const kind: TaskChangeKind =
        task.status === 'in_progress'
          ? 'started'
          : task.status === 'completed'
            ? 'completed'
            : task.status === 'skipped'
              ? 'skipped'
              : task.status === 'failed'
                ? 'failed'
                : 'pending';
      changes.push({ kind, task });
    } else if (prev.content !== task.content || (prev.activeForm ?? '') !== (task.activeForm ?? '')) {
      changes.push({ kind: 'updated', task });
    }
  }

  for (const prev of previous.tasks) {
    const idKey = taskIdentityKey(prev);
    if (!nextKeys.has(idKey) && !nextKeys.has(`c:${prev.content}`)) {
      changes.push({ kind: 'removed', task: prev });
    }
  }

  return changes;
}

/** Summarizes progress metrics and picks the primary active task label. */
export function summarizeTaskListProgress(list: NormalizedTaskList): TaskListProgress {
  let completed = 0;
  let inProgress = 0;
  let pending = 0;
  let skipped = 0;
  let failed = 0;
  let activeTask: NormalizedTask | null = null;

  for (const task of list.tasks) {
    switch (task.status) {
      case 'completed':
        completed += 1;
        break;
      case 'in_progress':
        inProgress += 1;
        if (!activeTask) activeTask = task;
        break;
      case 'skipped':
        skipped += 1;
        break;
      case 'failed':
        failed += 1;
        break;
      default:
        pending += 1;
        break;
    }
  }

  const total = list.tasks.length;
  const doneCount = completed + skipped;
  const ratio = total > 0 ? Math.min(1, Math.max(0, doneCount / total)) : 0;
  const allTerminal = total > 0 && pending === 0 && inProgress === 0;

  return {
    completed,
    inProgress,
    pending,
    skipped,
    failed,
    total,
    ratio,
    allTerminal,
    activeTask,
  };
}

function applyIncrementalOp(
  accumulated: NormalizedTask[],
  op: TaskListOp,
  fallbackId: string,
): NormalizedTask[] {
  const next = accumulated.map((t) => ({ ...t }));
  if (op.kind === 'create') {
    const content = cleanString(op.content);
    if (!content) return next;
    const taskId = cleanString(op.taskId) ?? fallbackId;
    const existingIdx = next.findIndex((t) => t.taskId === taskId);
    const entry: NormalizedTask = {
      content,
      status: op.status && op.status !== 'deleted' ? normalizeStatus(op.status) : 'pending',
      ...(cleanString(op.activeForm) ? { activeForm: cleanString(op.activeForm) } : {}),
      taskId,
    };
    if (existingIdx >= 0) {
      next[existingIdx] = entry;
    } else {
      next.push(entry);
    }
    return next;
  }
  if (op.kind === 'update') {
    const taskId = cleanString(op.taskId);
    if (!taskId) return next;
    const idx = next.findIndex((t) => t.taskId === taskId);
    if (op.status === 'deleted') {
      if (idx >= 0) next.splice(idx, 1);
      return next;
    }
    if (idx >= 0) {
      const target = next[idx]!;
      next[idx] = {
        ...target,
        content: cleanString(op.content) ?? target.content,
        status: op.status ? normalizeStatus(op.status) : target.status,
        ...(cleanString(op.activeForm) ? { activeForm: cleanString(op.activeForm) } : {}),
      };
    } else if (cleanString(op.content)) {
      next.push({
        content: cleanString(op.content)!,
        status: op.status ? normalizeStatus(op.status) : 'pending',
        ...(cleanString(op.activeForm) ? { activeForm: cleanString(op.activeForm) } : {}),
        taskId,
      });
    }
  }
  return next;
}

function isHumanUserTurnOpener(item: ChatItem): boolean {
  if (item.kind !== 'user') return false;
  if (item.internalDispatch || item.internalCompaction) return false;
  const trimmed = (item.text ?? '').replace(/\r\n/g, '\n').trimStart();
  if (
    trimmed.startsWith('[kite from="') &&
    trimmed.includes('\nThis is another agent, not the person.\n')
  ) {
    return false;
  }
  if (trimmed.startsWith('[Swarm Coordinator Wakeup — ')) {
    return false;
  }
  return true;
}

/**
 * Projects a thread's items into:
 * 1. `activeList`: the live checklist for the top-right Thread HUD (respecting clears & post-turn expiry).
 * 2. `byItemId`: per-item snapshots + semantic diffs for compact inline timeline rendering.
 * 3. `hiddenItemIds`: control clear items & duplicate consecutive snapshots that shouldn't clutter the transcript.
 */
export function projectThreadTaskLists(items: readonly ChatItem[]): ThreadTaskListProjection {
  const byItemId = new Map<string, TaskListTimelineEntry>();
  const hiddenItemIds = new Set<string>();
  const previousByKey = new Map<string, NormalizedTaskList>();
  const epochByKey = new Map<string, number>();
  const activeLifecycleByKey = new Map<
    string,
    {
      epoch: number;
      lifecycleId: string;
      lastVisibleItemId: string;
      list: NormalizedTaskList;
      turnIndex: number;
    }
  >();
  let incrementalTasks: NormalizedTask[] = [];
  let incrementalCounter = 0;

  let turnIndex = 0;
  let lastTurnVisibleSnapshot: { turnIndex: number; list: NormalizedTaskList } | null = null;
  let activeCandidate: { list: NormalizedTaskList; turnIndex: number } | null = null;
  const activeByKey = new Map<string, { list: NormalizedTaskList; turnIndex: number; seq: number }>();
  let updateSeq = 0;

  for (const item of items) {
    if (isHumanUserTurnOpener(item)) {
      turnIndex += 1;
      continue;
    }
    const meta = extractTaskListMeta(item);
    if (!meta) continue;

    // Failed task-list tool calls do not mutate the live HUD or predecessor chain.
    if (isFailedItem(item)) {
      continue;
    }

    const planId = cleanString(meta.planId);
    const sourceKey = canonicalSourceKey(planId, cleanString(meta.sourceTool));
    const currentEpoch = epochByKey.get(sourceKey) ?? 1;

    // Handle explicit clear frames (`plan_removed`, empty `plan`, or markdown/file switch).
    if (meta.removed) {
      hiddenItemIds.add(item.id);
      previousByKey.delete(sourceKey);
      activeByKey.delete(sourceKey);
      const existingLifecycle = activeLifecycleByKey.get(sourceKey);
      const clearEpoch = existingLifecycle ? existingLifecycle.epoch : currentEpoch;
      if (existingLifecycle) {
        activeLifecycleByKey.delete(sourceKey);
        epochByKey.set(sourceKey, clearEpoch + 1);
      }
      if (sourceKey === 'tool:task_ops') {
        incrementalTasks = [];
      }
      byItemId.set(item.id, {
        itemId: item.id,
        list: { tasks: [], planId, sourceKey },
        changes: [],
        lifecycleId: `${sourceKey}#${clearEpoch}`,
        isSuperseded: false,
        isHiddenControl: true,
        isDuplicateNoop: false,
      });
      continue;
    }

    // If a prior plan for this sourceKey reached a terminal state and a later human turn starts a
    // brand-new plan, roll to a new lifecycle epoch so the completed plan stays preserved in its turn.
    let activeLifecycle = activeLifecycleByKey.get(sourceKey);
    if (
      activeLifecycle &&
      isTaskListTerminal(activeLifecycle.list) &&
      turnIndex > activeLifecycle.turnIndex
    ) {
      epochByKey.set(sourceKey, activeLifecycle.epoch + 1);
      activeLifecycleByKey.delete(sourceKey);
      previousByKey.delete(sourceKey);
      if (sourceKey === 'tool:task_ops' && meta.op?.kind === 'create') {
        incrementalTasks = [];
      }
      activeLifecycle = undefined;
    }

    let normalizedTasks: NormalizedTask[];
    if (meta.op && meta.tasks.length === 0) {
      incrementalCounter += 1;
      incrementalTasks = applyIncrementalOp(
        incrementalTasks,
        meta.op,
        `task-${incrementalCounter}`,
      );
      normalizedTasks = incrementalTasks;
    } else {
      normalizedTasks = normalizeEntries(meta.tasks);
    }

    // An in-flight empty snapshot (e.g. streamed tool_use start before arguments finish) must not flicker the HUD off.
    if (normalizedTasks.length === 0 && isRunningItem(item)) {
      hiddenItemIds.add(item.id);
      continue;
    }

    const explanation = cleanString(meta.explanation);
    const list: NormalizedTaskList = {
      tasks: normalizedTasks,
      ...(explanation ? { explanation } : {}),
      ...(planId ? { planId } : {}),
      sourceKey,
    };

    const epoch = activeLifecycle?.epoch ?? (epochByKey.get(sourceKey) ?? 1);
    const lifecycleId = `${sourceKey}#${epoch}`;

    // Empty settled snapshot clears the active list for this plan/tool key.
    if (list.tasks.length === 0) {
      hiddenItemIds.add(item.id);
      previousByKey.delete(sourceKey);
      activeByKey.delete(sourceKey);
      if (activeLifecycle) {
        activeLifecycleByKey.delete(sourceKey);
        epochByKey.set(sourceKey, epoch + 1);
      }
      if (sourceKey === 'tool:task_ops') {
        incrementalTasks = [];
      }
      byItemId.set(item.id, {
        itemId: item.id,
        list,
        changes: [],
        lifecycleId,
        isSuperseded: false,
        isHiddenControl: true,
        isDuplicateNoop: false,
      });
      continue;
    }

    const previous = previousByKey.get(sourceKey);
    const changes = diffTaskLists(previous, list);
    const isDuplicateNoop =
      lastTurnVisibleSnapshot !== null &&
      lastTurnVisibleSnapshot.turnIndex === turnIndex &&
      taskListsEqual(lastTurnVisibleSnapshot.list, list);

    if (isDuplicateNoop) {
      hiddenItemIds.add(item.id);
    } else {
      lastTurnVisibleSnapshot = { turnIndex, list };
      if (activeLifecycle) {
        const supersededEntry = byItemId.get(activeLifecycle.lastVisibleItemId);
        if (supersededEntry) {
          byItemId.set(activeLifecycle.lastVisibleItemId, {
            ...supersededEntry,
            isSuperseded: true,
          });
        }
        hiddenItemIds.add(activeLifecycle.lastVisibleItemId);
      }
      epochByKey.set(sourceKey, epoch);
      activeLifecycleByKey.set(sourceKey, {
        epoch,
        lifecycleId,
        lastVisibleItemId: item.id,
        list,
        turnIndex,
      });
    }

    byItemId.set(item.id, {
      itemId: item.id,
      list,
      previous,
      changes,
      lifecycleId,
      isSuperseded: false,
      isHiddenControl: false,
      isDuplicateNoop,
    });
    previousByKey.set(sourceKey, list);
    updateSeq += 1;
    activeByKey.set(sourceKey, { list, turnIndex, seq: updateSeq });
  }

  // Pick the most recently updated non-removed active list across keys.
  let newestSeq = -1;
  for (const entry of activeByKey.values()) {
    if (entry.seq > newestSeq) {
      newestSeq = entry.seq;
      activeCandidate = { list: entry.list, turnIndex: entry.turnIndex };
    }
  }

  // A completed task list disappears once a later human turn starts; an open list stays visible.
  let activeList: NormalizedTaskList | null = null;
  if (activeCandidate) {
    const afterLaterTurn = turnIndex > activeCandidate.turnIndex;
    if (!(afterLaterTurn && isTaskListTerminal(activeCandidate.list))) {
      activeList = activeCandidate.list;
    }
  }

  return {
    activeList,
    byItemId,
    hiddenItemIds,
  };
}
