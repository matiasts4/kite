import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_THREAD_TOUCHED_EVENT,
  getSessionStartedAtMs,
  getSessionThreadIdsSnapshot,
  isThreadActiveInCurrentSession,
  recordSessionThreadActivity,
  resetSessionThreadActivityForTest,
  setSessionStartedAtMsForTest,
  subscribeSessionThreadActivity,
} from './sessionThreadActivity';

describe('sessionThreadActivity', () => {
  beforeEach(() => {
    resetSessionThreadActivityForTest();
  });

  it('starts empty in memory without touching localStorage or sessionStorage', () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    expect(getSessionThreadIdsSnapshot().size).toBe(0);
    expect(getSessionStartedAtMs()).toBeGreaterThan(0);

    recordSessionThreadActivity('thread-1');
    expect(getItemSpy).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });

  it('matches threads touched in-session or updated at/after session boot', () => {
    const bootMs = 1_700_000_000_000;
    setSessionStartedAtMsForTest(bootMs);

    expect(isThreadActiveInCurrentSession('old-thread', bootMs - 10_000)).toBe(false);
    expect(isThreadActiveInCurrentSession('old-thread', null)).toBe(false);
    expect(isThreadActiveInCurrentSession('new-thread', bootMs)).toBe(true);
    expect(isThreadActiveInCurrentSession('new-thread', bootMs + 500)).toBe(true);

    recordSessionThreadActivity('old-thread');
    expect(isThreadActiveInCurrentSession('old-thread', bootMs - 86_400_000)).toBe(true);
  });

  it('ignores empty/whitespace IDs and deduplicates subscriber notifications', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSessionThreadActivity(listener);

    recordSessionThreadActivity(null);
    recordSessionThreadActivity(undefined);
    recordSessionThreadActivity('   ');
    expect(listener).not.toHaveBeenCalled();

    recordSessionThreadActivity('  thread-a  ');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getSessionThreadIdsSnapshot().has('thread-a')).toBe(true);

    recordSessionThreadActivity('thread-a');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    recordSessionThreadActivity('thread-b');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('records activity when kite:session-thread-touched window event is dispatched', () => {
    const bootMs = 1_700_000_000_000;
    setSessionStartedAtMsForTest(bootMs);
    const listener = vi.fn();
    const unsubscribe = subscribeSessionThreadActivity(listener);

    window.dispatchEvent(
      new CustomEvent(SESSION_THREAD_TOUCHED_EVENT, {
        detail: { threadId: 'continued-old-thread' },
      }),
    );

    expect(listener).toHaveBeenCalledTimes(1);
    expect(isThreadActiveInCurrentSession('continued-old-thread', bootMs - 172_800_000)).toBe(true);

    unsubscribe();
  });
});
