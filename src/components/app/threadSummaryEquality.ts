export const THREADS_CHANGED_DEBOUNCE_MS = 180;

export interface ThreadSummaryLike {
  id: string;
  title?: string | null;
  status?: string | null;
  updatedAtUnixMs?: number | null;
  unread?: boolean | null;
  pinned?: boolean | null;
  archived?: boolean | null;
  workspaceId?: string | null;
  activeSubagentCount?: number | null;
  profileId?: string | null;
  agentId?: string | null;
  sideChat?: boolean | null;
  parentThreadId?: string | null;
}

export function areThreadSummariesEqual<T extends ThreadSummaryLike>(
  prev: readonly T[] | undefined,
  next: readonly T[] | undefined,
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.status !== b.status ||
      a.updatedAtUnixMs !== b.updatedAtUnixMs ||
      Boolean(a.unread) !== Boolean(b.unread) ||
      Boolean(a.pinned) !== Boolean(b.pinned) ||
      Boolean(a.archived) !== Boolean(b.archived) ||
      (a.workspaceId ?? null) !== (b.workspaceId ?? null) ||
      (a.activeSubagentCount ?? 0) !== (b.activeSubagentCount ?? 0) ||
      (a.profileId ?? null) !== (b.profileId ?? null) ||
      (a.agentId ?? null) !== (b.agentId ?? null) ||
      Boolean(a.sideChat) !== Boolean(b.sideChat) ||
      (a.parentThreadId ?? null) !== (b.parentThreadId ?? null)
    ) {
      return false;
    }
  }
  return true;
}

export function preserveEqualThreadSummaries<T extends ThreadSummaryLike>(
  prev: T[],
  next: T[],
): T[] {
  return areThreadSummariesEqual(prev, next) ? prev : next;
}

export function createThreadsChangedController(
  loadThreads: () => unknown,
  debounceMs: number = THREADS_CHANGED_DEBOUNCE_MS,
) {
  let inFlight = false;
  let pending = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const schedule = () => {
    if (disposed || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      if (inFlight) {
        pending = true;
        return;
      }
      start();
    }, debounceMs);
  };
  const start = () => {
    if (disposed) return;
    clearTimer();
    inFlight = true;
    void Promise.resolve(loadThreads())
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (!disposed && pending) {
          pending = false;
          schedule();
        }
      });
  };
  const trigger = (e?: Event) => {
    const force = Boolean(
      (e as CustomEvent<{ force?: boolean } | undefined>)?.detail?.force,
    );
    if (inFlight) {
      pending = true;
      return;
    }
    if (force) start();
    else schedule();
  };
  const dispose = () => {
    disposed = true;
    clearTimer();
  };
  return { trigger, dispose };
}
