import { beforeEach, describe, expect, it } from 'vitest';
import {
  THREAD_MANUAL_ORDER_STORAGE_KEY,
  calculateThreadDropSlot,
  readThreadManualOrderMap,
  reorderThreadIds,
  threadOrderBucketKey,
  updateThreadBucketOrder,
} from './threadOrderPrefs';

describe('threadOrderPrefs', () => {
  beforeEach(() => {
    window.localStorage.removeItem(THREAD_MANUAL_ORDER_STORAGE_KEY);
  });

  it('reorders IDs up and down and returns null for no-op or invalid moves', () => {
    expect(reorderThreadIds(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b']);
    expect(reorderThreadIds(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a']);
    expect(reorderThreadIds(['a', 'b', 'c'], 'b', 1)).toBeNull();
    expect(reorderThreadIds(['a', 'b', 'c'], 'missing', 0)).toBeNull();
    expect(reorderThreadIds(['a', 'b', 'c'], 'a', 9)).toBeNull();
  });

  it('calculates vertical drop slots from row midpoints without drifting across bounds', () => {
    const mids = new Map<string, number>([
      ['a', 100],
      ['b', 140],
      ['c', 180],
    ]);
    expect(calculateThreadDropSlot(['a', 'b', 'c'], mids, 'c', 90)).toBe(0);
    expect(calculateThreadDropSlot(['a', 'b', 'c'], mids, 'c', 120)).toBe(1);
    expect(calculateThreadDropSlot(['a', 'b', 'c'], mids, 'a', 195)).toBe(2);
    expect(calculateThreadDropSlot(['a'], mids, 'a', 100)).toBeNull();
  });

  it('persists and normalizes per-bucket manual order maps in localStorage', () => {
    const bucketKey = threadOrderBucketKey('ws:kite', 'finished');
    const updated = updateThreadBucketOrder({}, bucketKey, ['t3', 't1', 't2', 't1'], 5_000);
    expect(updated[bucketKey]).toEqual({ ids: ['t3', 't1', 't2'], watermarkMs: 5_000 });
    expect(readThreadManualOrderMap()).toEqual({
      'ws:kite:finished': { ids: ['t3', 't1', 't2'], watermarkMs: 5_000 },
    });

    // Updating a bucket with <2 items cleans it up cleanly.
    const cleared = updateThreadBucketOrder(updated, bucketKey, ['t3'], 5_000);
    expect(cleared).toEqual({});
    expect(readThreadManualOrderMap()).toEqual({});
  });
});
