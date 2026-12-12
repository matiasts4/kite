export const THREAD_SPLIT_ACTION_EVENT = 'kite:thread-split-action';
export const THREAD_GRID_CHANGED_EVENT = 'kite:thread-grid-changed';

export type ThreadSplitActionDetail =
  | { action: 'split-picker'; axis: 'vertical' | 'horizontal'; targetLeafId?: string }
  | { action: 'open-in-split'; threadId: string; axis: 'vertical' | 'horizontal' }
  | { action: 'close-focused' }
  | { action: 'equalize' }
  | { action: 'remove-thread'; threadId: string }
  | { action: 'keep-only'; threadIds: string[] };

export interface ThreadGridChangedDetail {
  openThreadIds: string[];
  focusedThreadId: string | null;
  visiblePaneCount?: number;
}

let pendingAction: ThreadSplitActionDetail | null = null;

export function requestThreadSplit(detail: ThreadSplitActionDetail): void {
  pendingAction = detail;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ThreadSplitActionDetail>(THREAD_SPLIT_ACTION_EVENT, { detail }));
  }
}

export function consumePendingThreadSplit(): ThreadSplitActionDetail | null {
  const next = pendingAction;
  pendingAction = null;
  return next;
}

export function clearPendingThreadSplit(): void {
  pendingAction = null;
}

export function emitThreadGridChanged(
  openThreadIds: string[],
  focusedThreadId: string | null,
  visiblePaneCount = openThreadIds.length
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<ThreadGridChangedDetail>(THREAD_GRID_CHANGED_EVENT, {
      detail: { openThreadIds, focusedThreadId, visiblePaneCount },
    })
  );
}
