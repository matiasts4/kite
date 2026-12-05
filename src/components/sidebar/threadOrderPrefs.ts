import type { ManualThreadOrderBucket } from '../views/chat/threadInteraction';

export const THREAD_MANUAL_ORDER_STORAGE_KEY = 'kite:thread-roster-manual-order-v1';
const MAX_STORED_BUCKETS = 128;

export type ThreadOrderTier = 'working' | 'finished';
export type ThreadOrderBucketMap = Record<string, ManualThreadOrderBucket>;

export function threadOrderBucketKey(scopeKey: string, tier: ThreadOrderTier): string {
  return `${scopeKey}:${tier}`;
}

export function reorderThreadIds(
  orderedIds: readonly string[],
  draggedId: string,
  targetIndex: number,
): string[] | null {
  const fromIndex = orderedIds.indexOf(draggedId);
  if (fromIndex < 0) return null;
  if (targetIndex < 0 || targetIndex >= orderedIds.length) return null;
  if (fromIndex === targetIndex) return null;
  const next = orderedIds.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(targetIndex, 0, moved);
  return next;
}

export function calculateThreadDropSlot(
  groupIds: readonly string[],
  rowMidsById: ReadonlyMap<string, number>,
  draggedId: string,
  clientY: number,
): number | null {
  const fromIndex = groupIds.indexOf(draggedId);
  if (fromIndex < 0 || groupIds.length < 2) return null;
  let slot = 0;
  for (const id of groupIds) {
    if (id === draggedId) continue;
    const midY = rowMidsById.get(id);
    if (midY !== undefined && clientY > midY) {
      slot += 1;
    }
  }
  return Math.max(0, Math.min(groupIds.length - 1, slot));
}

function normalizeBucket(raw: unknown): ManualThreadOrderBucket | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { ids?: unknown; watermarkMs?: unknown };
  if (!Array.isArray(obj.ids)) return null;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of obj.ids) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ids.push(trimmed);
  }
  if (ids.length < 2) return null;
  const watermarkMs =
    typeof obj.watermarkMs === 'number' && Number.isFinite(obj.watermarkMs)
      ? obj.watermarkMs
      : 0;
  return { ids, watermarkMs };
}

export function readThreadManualOrderMap(): ThreadOrderBucketMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(THREAD_MANUAL_ORDER_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ThreadOrderBucketMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const normalized = normalizeBucket(value);
      if (normalized) {
        out[key] = normalized;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeThreadManualOrderMap(map: ThreadOrderBucketMap): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = Object.entries(map).slice(-MAX_STORED_BUCKETS);
    if (entries.length === 0) {
      window.localStorage.removeItem(THREAD_MANUAL_ORDER_STORAGE_KEY);
      return;
    }
    const compact: ThreadOrderBucketMap = {};
    for (const [key, value] of entries) {
      compact[key] = value;
    }
    window.localStorage.setItem(THREAD_MANUAL_ORDER_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

export function updateThreadBucketOrder(
  current: ThreadOrderBucketMap,
  bucketKey: string,
  orderedIds: readonly string[],
  watermarkMs: number,
): ThreadOrderBucketMap {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of orderedIds) {
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  const next: ThreadOrderBucketMap = { ...current };
  if (ids.length < 2) {
    delete next[bucketKey];
  } else {
    next[bucketKey] = {
      ids,
      watermarkMs: Number.isFinite(watermarkMs) ? watermarkMs : 0,
    };
  }
  writeThreadManualOrderMap(next);
  return next;
}
