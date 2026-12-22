/**
 * Pure orchestration state helpers for parent status rollups, zero-shift
 * idle-child sidebar folding, and `Escape` scroll-preserving drill-down stacks.
 */

import {
  normalizeCanonicalSubagentStatus,
  type SubagentCanonicalStatus,
} from './subagentPresentation';

export type ParentRollupState =
  | 'waiting'
  | 'running'
  | 'failed'
  | 'completed'
  | 'stopped'
  | 'idle';

export interface OrchestrationChildLike {
  status?: string | null;
  hasPendingApproval?: boolean;
  hasPendingUserInput?: boolean;
  pendingApproval?: unknown | null;
  pendingUserInput?: unknown | null;
}

export interface RollupCountBadge {
  kind: 'waiting' | 'running' | 'failed' | 'completed' | 'stopped';
  count: number;
  label: string;
}

export interface ParentOrchestrationRollup {
  state: ParentRollupState;
  totalCount: number;
  waitingCount: number;
  waitingApprovalCount: number;
  waitingInputCount: number;
  runningCount: number;
  failedCount: number;
  completedCount: number;
  stoppedCount: number;
  needsAttention: boolean;
  canStopAny: boolean;
  badges: RollupCountBadge[];
  summaryLabel: string;
}

function resolveChildCanonicalStatus(child: OrchestrationChildLike): SubagentCanonicalStatus {
  const hasPendingApproval = Boolean(child.hasPendingApproval || child.pendingApproval);
  const hasPendingUserInput = Boolean(child.hasPendingUserInput || child.pendingUserInput);
  return normalizeCanonicalSubagentStatus(child.status, {
    hasPendingApproval,
    hasPendingUserInput,
  });
}

/**
 * Computes a parent row's rollup state using strict attention priority:
 * `waiting > running > failed > completed > stopped > idle`.
 */
export function computeParentOrchestrationRollup(
  children: readonly OrchestrationChildLike[],
): ParentOrchestrationRollup {
  let waitingApprovalCount = 0;
  let waitingInputCount = 0;
  let runningCount = 0;
  let failedCount = 0;
  let completedCount = 0;
  let stoppedCount = 0;

  for (const child of children) {
    const status = resolveChildCanonicalStatus(child);
    switch (status) {
      case 'waiting_approval':
        waitingApprovalCount += 1;
        break;
      case 'waiting_input':
        waitingInputCount += 1;
        break;
      case 'running':
        runningCount += 1;
        break;
      case 'failed':
        failedCount += 1;
        break;
      case 'completed':
        completedCount += 1;
        break;
      case 'stopped':
        stoppedCount += 1;
        break;
    }
  }

  const waitingCount = waitingApprovalCount + waitingInputCount;
  const totalCount = children.length;

  let state: ParentRollupState = 'idle';
  if (waitingCount > 0) {
    state = 'waiting';
  } else if (runningCount > 0) {
    state = 'running';
  } else if (failedCount > 0) {
    state = 'failed';
  } else if (completedCount > 0) {
    state = 'completed';
  } else if (stoppedCount > 0) {
    state = 'stopped';
  }

  const badges: RollupCountBadge[] = [];
  if (waitingCount > 0) {
    badges.push({ kind: 'waiting', count: waitingCount, label: `${waitingCount} waiting` });
  }
  if (runningCount > 0) {
    badges.push({ kind: 'running', count: runningCount, label: `${runningCount} running` });
  }
  if (failedCount > 0) {
    badges.push({ kind: 'failed', count: failedCount, label: `${failedCount} failed` });
  }
  if (badges.length === 0 && completedCount > 0) {
    badges.push({ kind: 'completed', count: completedCount, label: `${completedCount} done` });
  }
  if (badges.length === 0 && stoppedCount > 0) {
    badges.push({ kind: 'stopped', count: stoppedCount, label: `${stoppedCount} stopped` });
  }

  return {
    state,
    totalCount,
    waitingCount,
    waitingApprovalCount,
    waitingInputCount,
    runningCount,
    failedCount,
    completedCount,
    stoppedCount,
    needsAttention: waitingCount > 0 || failedCount > 0,
    canStopAny: waitingCount > 0 || runningCount > 0,
    badges,
    summaryLabel: badges.map((badge) => badge.label).join(' · '),
  };
}

export const DEFAULT_RECENT_FAILURE_WINDOW_MS = 5 * 60 * 1000;

export interface SidebarChildRowLike extends OrchestrationChildLike {
  id: string;
  completedAtUnixMs?: number | null;
  updatedAtUnixMs?: number | null;
}

export interface PartitionSidebarChildRowsOptions {
  /** Reference wall-clock time in epoch milliseconds (defaults to `Date.now()`). */
  nowUnixMs?: number;
  /** How long failed children remain pinned in the visible list before folding. */
  recentFailureWindowMs?: number;
  /** When true, settled idle rows are rendered in `visible` while preserving `foldedRows`. */
  expanded?: boolean;
}

export interface SidebarFoldBreakdown {
  completed: number;
  stopped: number;
  staleFailed: number;
}

export interface SidebarChildRowPartition<T extends SidebarChildRowLike> {
  /** Rows to render right now (active/waiting/recent-failed, plus folded rows when `expanded`). */
  visible: T[];
  /** Rows that always stay visible because they are active, waiting, or recently failed. */
  activeRows: T[];
  /** Settled idle rows folded behind the summary pill. */
  foldedRows: T[];
  foldedCount: number;
  foldedBreakdown: SidebarFoldBreakdown;
  showSummaryPill: boolean;
  /** Stable pill copy that swaps in place without adding/removing height on toggle. */
  summaryLabel: string;
  ariaExpanded: boolean;
  /** Signals the UI to reserve a fixed single-line slot for the toggle pill (zero layout shift). */
  preserveSlot: boolean;
}

function isRecentFailure(
  child: SidebarChildRowLike,
  nowUnixMs: number,
  recentFailureWindowMs: number,
): boolean {
  const ts = child.completedAtUnixMs ?? child.updatedAtUnixMs;
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) {
    // Keep untimestamped failures visible rather than silently hiding them.
    return true;
  }
  return nowUnixMs - ts <= recentFailureWindowMs;
}

function formatFoldSummaryLabel(
  foldedBreakdown: SidebarFoldBreakdown,
  foldedCount: number,
  expanded: boolean,
): string {
  if (foldedCount === 0) return '';
  if (expanded) return `Hide ${foldedCount} settled`;
  const parts: string[] = [];
  if (foldedBreakdown.completed > 0) parts.push(`${foldedBreakdown.completed} done`);
  if (foldedBreakdown.stopped > 0) parts.push(`${foldedBreakdown.stopped} stopped`);
  if (foldedBreakdown.staleFailed > 0) parts.push(`${foldedBreakdown.staleFailed} failed`);
  return parts.length > 0 ? parts.join(' · ') : `${foldedCount} settled`;
}

/**
 * Partitions sidebar child rows into always-visible active/waiting/recent-failed rows
 * and folded settled idle rows behind a single zero-shift summary pill.
 *
 * Preserves input order inside each priority bucket so live activity ticks never
 * cause rows to jump vertically.
 */
export function partitionSidebarChildRows<T extends SidebarChildRowLike>(
  children: readonly T[],
  options: PartitionSidebarChildRowsOptions = {},
): SidebarChildRowPartition<T> {
  const nowUnixMs =
    typeof options.nowUnixMs === 'number' && Number.isFinite(options.nowUnixMs)
      ? options.nowUnixMs
      : Date.now();
  const recentFailureWindowMs =
    typeof options.recentFailureWindowMs === 'number' &&
    Number.isFinite(options.recentFailureWindowMs) &&
    options.recentFailureWindowMs >= 0
      ? options.recentFailureWindowMs
      : DEFAULT_RECENT_FAILURE_WINDOW_MS;
  const expanded = Boolean(options.expanded);

  const approvalBucket: T[] = [];
  const inputBucket: T[] = [];
  const runningBucket: T[] = [];
  const recentFailedBucket: T[] = [];
  const foldedRows: T[] = [];
  const foldedBreakdown: SidebarFoldBreakdown = {
    completed: 0,
    stopped: 0,
    staleFailed: 0,
  };

  for (const child of children) {
    const status = resolveChildCanonicalStatus(child);
    switch (status) {
      case 'waiting_approval':
        approvalBucket.push(child);
        break;
      case 'waiting_input':
        inputBucket.push(child);
        break;
      case 'running':
        runningBucket.push(child);
        break;
      case 'failed':
        if (isRecentFailure(child, nowUnixMs, recentFailureWindowMs)) {
          recentFailedBucket.push(child);
        } else {
          foldedRows.push(child);
          foldedBreakdown.staleFailed += 1;
        }
        break;
      case 'stopped':
        foldedRows.push(child);
        foldedBreakdown.stopped += 1;
        break;
      case 'completed':
        foldedRows.push(child);
        foldedBreakdown.completed += 1;
        break;
    }
  }

  const activeRows = [
    ...approvalBucket,
    ...inputBucket,
    ...runningBucket,
    ...recentFailedBucket,
  ];
  const foldedCount = foldedRows.length;
  const visible = expanded ? [...activeRows, ...foldedRows] : activeRows;
  const showSummaryPill = foldedCount > 0;

  return {
    visible,
    activeRows,
    foldedRows,
    foldedCount,
    foldedBreakdown,
    showSummaryPill,
    summaryLabel: formatFoldSummaryLabel(foldedBreakdown, foldedCount, expanded),
    ariaExpanded: showSummaryPill && expanded,
    preserveSlot: showSummaryPill,
  };
}

export interface DrilldownScrollEntry {
  viewId: string;
  scrollTop: number;
  focusedItemId: string | null;
  metadata?: Readonly<Record<string, string | number | boolean | null>>;
  capturedAtUnixMs: number;
}

export interface DrilldownCaptureInput {
  viewId: string;
  scrollTop: number;
  focusedItemId?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
  capturedAtUnixMs?: number;
}

export interface DrilldownEscapeResult {
  handled: boolean;
  restored: DrilldownScrollEntry | null;
  remainingDepth: number;
}

function sanitizeScrollTop(raw: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return 0;
  }
  return raw;
}

function cloneEntry(entry: DrilldownScrollEntry): DrilldownScrollEntry {
  return {
    viewId: entry.viewId,
    scrollTop: entry.scrollTop,
    focusedItemId: entry.focusedItemId,
    capturedAtUnixMs: entry.capturedAtUnixMs,
    ...(entry.metadata ? { metadata: { ...entry.metadata } } : {}),
  };
}

function normalizeEntry(input: DrilldownCaptureInput): DrilldownScrollEntry {
  const entry: DrilldownScrollEntry = {
    viewId: input.viewId.trim(),
    scrollTop: sanitizeScrollTop(input.scrollTop),
    focusedItemId:
      typeof input.focusedItemId === 'string' && input.focusedItemId.trim().length > 0
        ? input.focusedItemId
        : null,
    capturedAtUnixMs:
      typeof input.capturedAtUnixMs === 'number' && Number.isFinite(input.capturedAtUnixMs)
        ? input.capturedAtUnixMs
        : Date.now(),
  };
  if (input.metadata) {
    entry.metadata = { ...input.metadata };
  }
  return entry;
}

/** Creates an empty immutable drill-down scroll snapshot stack. */
export function createDrilldownStack(): readonly DrilldownScrollEntry[] {
  return [];
}

/**
 * Pure push helper. Replaces the top entry when `viewId` matches so duplicate
 * clicks or re-renders never bloat the `Escape` unwind depth.
 */
export function pushDrilldownEntry(
  stack: readonly DrilldownScrollEntry[],
  input: DrilldownCaptureInput,
  options: { allowDuplicateViewId?: boolean } = {},
): readonly DrilldownScrollEntry[] {
  const normalized = normalizeEntry(input);
  if (!normalized.viewId) return stack;
  const top = stack[stack.length - 1];
  if (!options.allowDuplicateViewId && top && top.viewId === normalized.viewId) {
    return [...stack.slice(0, -1), normalized];
  }
  return [...stack, normalized];
}

/** Pure peek helper returning a defensive copy of the top entry, or `null`. */
export function peekDrilldownEntry(
  stack: readonly DrilldownScrollEntry[],
): DrilldownScrollEntry | null {
  const top = stack[stack.length - 1];
  return top ? cloneEntry(top) : null;
}

/** Pure pop helper returning the popped entry and remaining stack. */
export function popDrilldownEntry(
  stack: readonly DrilldownScrollEntry[],
): { entry: DrilldownScrollEntry | null; nextStack: readonly DrilldownScrollEntry[] } {
  if (stack.length === 0) {
    return { entry: null, nextStack: stack };
  }
  return {
    entry: cloneEntry(stack[stack.length - 1]!),
    nextStack: stack.slice(0, -1),
  };
}

/** Pure `Escape` handler returning whether the key was consumed plus the restored snapshot. */
export function restoreDrilldownOnEscape(
  stack: readonly DrilldownScrollEntry[],
): { result: DrilldownEscapeResult; nextStack: readonly DrilldownScrollEntry[] } {
  const { entry, nextStack } = popDrilldownEntry(stack);
  return {
    result: {
      handled: entry !== null,
      restored: entry,
      remainingDepth: nextStack.length,
    },
    nextStack,
  };
}

/**
 * Stateful LIFO stack that captures and restores exact parent transcript
 * `scrollTop` and `focusedItemId` across nested subagent drill-downs.
 */
export class DrilldownScrollStack {
  private entries: readonly DrilldownScrollEntry[] = createDrilldownStack();

  get depth(): number {
    return this.entries.length;
  }

  get isEmpty(): boolean {
    return this.entries.length === 0;
  }

  push(input: DrilldownCaptureInput, options?: { allowDuplicateViewId?: boolean }): void {
    this.entries = pushDrilldownEntry(this.entries, input, options);
  }

  peek(): DrilldownScrollEntry | null {
    return peekDrilldownEntry(this.entries);
  }

  pop(): DrilldownScrollEntry | null {
    const { entry, nextStack } = popDrilldownEntry(this.entries);
    this.entries = nextStack;
    return entry;
  }

  handleEscape(): DrilldownEscapeResult {
    const { result, nextStack } = restoreDrilldownOnEscape(this.entries);
    this.entries = nextStack;
    return result;
  }

  clear(): void {
    this.entries = createDrilldownStack();
  }

  snapshot(): DrilldownScrollEntry[] {
    return this.entries.map(cloneEntry);
  }
}
