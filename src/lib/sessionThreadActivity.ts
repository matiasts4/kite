export const SESSION_THREAD_TOUCHED_EVENT = 'kite:session-thread-touched';

// Anchor to performance.timeOrigin so lazy-loading this module (e.g. when opening
// RightDock after starting a thread) still uses the true app-boot timestamp.
let sessionStartedAtMs =
  typeof performance !== 'undefined' &&
  typeof performance.timeOrigin === 'number' &&
  Number.isFinite(performance.timeOrigin) &&
  performance.timeOrigin > 0
    ? Math.floor(performance.timeOrigin)
    : Date.now();
const sessionThreadIds = new Set<string>();
const listeners = new Set<() => void>();
let windowListenerAttached = false;

function emitSessionActivityChange(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch (err) {
      console.warn('[sessionThreadActivity] Listener error:', err);
    }
  }
}

function ensureWindowListener(): void {
  if (windowListenerAttached || typeof window === 'undefined') return;
  windowListenerAttached = true;
  window.addEventListener(SESSION_THREAD_TOUCHED_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<{ threadId?: string | null }> | undefined)?.detail;
    recordSessionThreadActivity(detail?.threadId);
  });
}

ensureWindowListener();

/** Returns the epoch timestamp (ms) when this app session started. */
export function getSessionStartedAtMs(): number {
  return sessionStartedAtMs;
}

/** Records that a thread was created, opened, or continued in the current app session. */
export function recordSessionThreadActivity(threadId: string | null | undefined): void {
  const trimmed = typeof threadId === 'string' ? threadId.trim() : '';
  if (!trimmed || sessionThreadIds.has(trimmed)) return;
  sessionThreadIds.add(trimmed);
  emitSessionActivityChange();
}

/**
 * Returns true if the thread was touched during this app session OR updated at/after
 * the current app session boot timestamp. Pure in-memory; never persisted across restarts.
 */
export function isThreadActiveInCurrentSession(
  threadId: string,
  updatedAtUnixMs?: number | null,
): boolean {
  const trimmed = typeof threadId === 'string' ? threadId.trim() : '';
  if (trimmed && sessionThreadIds.has(trimmed)) {
    return true;
  }
  if (
    typeof updatedAtUnixMs === 'number' &&
    Number.isFinite(updatedAtUnixMs) &&
    updatedAtUnixMs >= sessionStartedAtMs
  ) {
    return true;
  }
  return false;
}

/** Returns an immutable snapshot of thread IDs recorded in the current app session. */
export function getSessionThreadIdsSnapshot(): ReadonlySet<string> {
  return new Set(sessionThreadIds);
}

/** Subscribes to in-memory session thread activity updates. */
export function subscribeSessionThreadActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test-only helper to override the current session boot timestamp. */
export function setSessionStartedAtMsForTest(ms: number): void {
  sessionStartedAtMs = ms;
  emitSessionActivityChange();
}

/** Test-only helper to reset recorded session thread IDs and boot timestamp. */
export function resetSessionThreadActivityForTest(): void {
  const hadIds = sessionThreadIds.size > 0;
  sessionThreadIds.clear();
  sessionStartedAtMs = Date.now();
  if (hadIds) {
    emitSessionActivityChange();
  }
}
