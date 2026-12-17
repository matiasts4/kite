export const VIEW_RECOVERY_STORAGE_KEY = 'kite:view-recovery:v1';
const DEFAULT_DEBOUNCE_MS = 250;

export interface ViewRecoverySnapshot {
  activeWorkspaceId: string | null;
  activeThreadId: string | null;
  openTabIds: string[];
  deferredTabIds: string[];
  draftsByThreadId: Record<string, string>;
  scrollOffsetByThreadId: Record<string, number>;
  savedAtMs: number;
}

export type SaveViewRecoveryInput = Omit<ViewRecoverySnapshot, 'savedAtMs'> & {
  savedAtMs?: number;
};

export class StartupClock {
  private readonly originMs: number;
  private readonly marks: Record<string, number> = {};

  constructor(originMs: number = nowMs()) {
    this.originMs = originMs;
  }

  mark(stage: string, atMs: number = nowMs()): number {
    const elapsed = Math.max(0, Math.round((atMs - this.originMs) * 100) / 100);
    this.marks[stage] = elapsed;
    return elapsed;
  }

  reportMs(): Record<string, number> {
    return { ...this.marks };
  }
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSnapshot: ViewRecoverySnapshot | null = null;

function writeSnapshotToStorage(snapshot: ViewRecoverySnapshot): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(VIEW_RECOVERY_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota/storage errors in restricted environments.
  }
}

export function saveViewRecoverySnapshot(
  input: SaveViewRecoveryInput,
  debounceMs: number = DEFAULT_DEBOUNCE_MS
): void {
  const snapshot: ViewRecoverySnapshot = {
    ...input,
    savedAtMs: input.savedAtMs ?? Date.now(),
  };
  pendingSnapshot = snapshot;
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (debounceMs <= 0) {
    pendingSnapshot = null;
    writeSnapshotToStorage(snapshot);
    return;
  }
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    if (pendingSnapshot) {
      const toWrite = pendingSnapshot;
      pendingSnapshot = null;
      writeSnapshotToStorage(toWrite);
    }
  }, debounceMs);
}

export function flushViewRecoverySnapshot(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (pendingSnapshot) {
    const toWrite = pendingSnapshot;
    pendingSnapshot = null;
    writeSnapshotToStorage(toWrite);
  }
}

export function loadViewRecoverySnapshot(): ViewRecoverySnapshot | null {
  if (pendingSnapshot) {
    return pendingSnapshot;
  }
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(VIEW_RECOVERY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ViewRecoverySnapshot>;
    if (!parsed || !Array.isArray(parsed.openTabIds) || !Array.isArray(parsed.deferredTabIds)) {
      return null;
    }
    return {
      activeWorkspaceId: parsed.activeWorkspaceId ?? null,
      activeThreadId: parsed.activeThreadId ?? null,
      openTabIds: parsed.openTabIds,
      deferredTabIds: parsed.deferredTabIds,
      draftsByThreadId: parsed.draftsByThreadId ?? {},
      scrollOffsetByThreadId: parsed.scrollOffsetByThreadId ?? {},
      savedAtMs: typeof parsed.savedAtMs === 'number' ? parsed.savedAtMs : 0,
    };
  } catch {
    return null;
  }
}

export function markTabHydrated(tabId: string): ViewRecoverySnapshot | null {
  const current = loadViewRecoverySnapshot();
  if (!current) return null;
  const next: ViewRecoverySnapshot = {
    ...current,
    deferredTabIds: current.deferredTabIds.filter((id) => id !== tabId),
    savedAtMs: Date.now(),
  };
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingSnapshot = null;
  writeSnapshotToStorage(next);
  return next;
}

export function clearViewRecoverySnapshot(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingSnapshot = null;
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(VIEW_RECOVERY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors.
  }
}
