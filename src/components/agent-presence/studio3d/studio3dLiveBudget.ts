import { recordStudio3DPreemptedCount } from './studio3dTelemetry';

export type Studio3DLivePriority = 'studio' | 'dialog' | 'hero' | 'companion';

const PRIORITY_WEIGHT: Readonly<Record<Studio3DLivePriority, number>> = {
  studio: 40,
  dialog: 30,
  hero: 20,
  companion: 10,
};

/**
 * Cap live interactive canvases to 1 so live (<= 1) + shared offscreen snapshot pool (<= 1)
 * mathematically stays <= 2 active WebGL contexts across every view, modal, and split pane.
 */
export const MAX_CONCURRENT_LIVE_STUDIO3D = 1;

interface LeaseEntry {
  id: number;
  priority: Studio3DLivePriority;
  visible: boolean;
  seq: number;
  granted: boolean;
  onGrantChange: (granted: boolean) => void;
}

export interface LiveStudio3DLeaseHandle {
  setVisible: (visible: boolean) => void;
  setPriority: (priority: Studio3DLivePriority) => void;
  touch: () => void;
  isGranted: () => boolean;
  dispose: () => void;
}

const leases = new Map<number, LeaseEntry>();
let nextId = 1;
let touchSeq = 1;

function reconcileLeases(): void {
  const eligible: LeaseEntry[] = [];
  for (const entry of leases.values()) {
    if (entry.visible) {
      eligible.push(entry);
    }
  }

  eligible.sort((a, b) => {
    const pDiff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority];
    if (pDiff !== 0) return pDiff;
    return b.seq - a.seq;
  });

  const winnerIds = new Set<number>();
  for (let i = 0; i < Math.min(MAX_CONCURRENT_LIVE_STUDIO3D, eligible.length); i += 1) {
    winnerIds.add(eligible[i].id);
  }

  const preemptedCount = Math.max(0, eligible.length - winnerIds.size);
  recordStudio3DPreemptedCount(preemptedCount);

  // Revoke losers FIRST so WebGL contexts are released BEFORE winners allocate new ones
  const toRevoke: LeaseEntry[] = [];
  const toGrant: LeaseEntry[] = [];

  for (const entry of leases.values()) {
    const shouldGrant = winnerIds.has(entry.id);
    if (entry.granted && !shouldGrant) {
      entry.granted = false;
      toRevoke.push(entry);
    } else if (!entry.granted && shouldGrant) {
      entry.granted = true;
      toGrant.push(entry);
    }
  }

  for (const entry of toRevoke) {
    try {
      entry.onGrantChange(false);
    } catch {
      // Never break lease reconciliation on subscriber error
    }
  }
  for (const entry of toGrant) {
    try {
      entry.onGrantChange(true);
    } catch {
      // Never break lease reconciliation on subscriber error
    }
  }
}

export function registerLiveStudio3DLease(
  priority: Studio3DLivePriority,
  onGrantChange: (granted: boolean) => void
): LiveStudio3DLeaseHandle {
  const id = nextId++;
  const entry: LeaseEntry = {
    id,
    priority,
    visible: false,
    seq: touchSeq++,
    granted: false,
    onGrantChange,
  };
  leases.set(id, entry);

  return {
    setVisible(visible: boolean) {
      if (!leases.has(id) || entry.visible === visible) return;
      entry.visible = visible;
      if (visible) {
        entry.seq = touchSeq++;
      }
      reconcileLeases();
    },
    setPriority(nextPriority: Studio3DLivePriority) {
      if (!leases.has(id) || entry.priority === nextPriority) return;
      entry.priority = nextPriority;
      reconcileLeases();
    },
    touch() {
      if (!leases.has(id)) return;
      entry.seq = touchSeq++;
      if (entry.visible) {
        reconcileLeases();
      }
    },
    isGranted() {
      return entry.granted;
    },
    dispose() {
      if (!leases.has(id)) return;
      leases.delete(id);
      reconcileLeases();
    },
  };
}

export function getActiveLiveLeaseCountForTests(): number {
  let count = 0;
  for (const entry of leases.values()) {
    if (entry.granted) count += 1;
  }
  return count;
}

export function resetLiveStudio3DBudgetForTests(): void {
  leases.clear();
  recordStudio3DPreemptedCount(0);
}
