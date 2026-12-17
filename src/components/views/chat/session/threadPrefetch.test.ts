import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeCommand } from '../../../../lib/ipc';
import {
  resetWindowVisibilityStore,
  setWindowVisibilityState,
} from '../../../../lib/lifecycle/windowVisibilityStore';
import type { ExtendedChatThread } from '../types';
import {
  HOVER_PREFETCH_DEBOUNCE_MS,
  MAX_PREFETCH_ENTRIES,
  PREFETCH_TTL_MS,
  cancelHoverPrefetch,
  clearThreadPrefetchCache,
  getThreadPrefetchHandlers,
  loadThreadDeduplicated,
  prefetchThreadImmediate,
  readPrefetchedThread,
  scheduleHoverPrefetch,
  seedPrefetchedThread,
} from './threadPrefetch';

vi.mock('../../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
}));

function makeThread(id: string, overrides: Partial<ExtendedChatThread> = {}): ExtendedChatThread {
  return {
    id,
    title: `Thread ${id}`,
    provider: 'antigravity',
    model: 'gemini-4-hydrogen',
    mode: 'fullAccess',
    status: 'idle',
    items: [
      {
        id: `u-${id}`,
        kind: 'user',
        title: '',
        text: 'hello',
        detail: '',
        status: 'completed',
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
      },
    ],
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 1000,
    ...overrides,
  } as ExtendedChatThread;
}

describe('threadPrefetch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    clearThreadPrefetchCache();
    resetWindowVisibilityStore();
  });

  afterEach(() => {
    clearThreadPrefetchCache();
    resetWindowVisibilityStore();
    vi.useRealTimers();
  });

  it('debounces hover prefetch by 70ms and cancels on pointer leave', async () => {
    vi.mocked(invokeCommand).mockResolvedValue(makeThread('t-hover-1'));

    const handlers = getThreadPrefetchHandlers('t-hover-1');
    handlers.onPointerEnter();

    vi.advanceTimersByTime(HOVER_PREFETCH_DEBOUNCE_MS - 10);
    expect(invokeCommand).not.toHaveBeenCalled();

    handlers.onPointerLeave();
    vi.advanceTimersByTime(50);
    expect(invokeCommand).not.toHaveBeenCalled();

    scheduleHoverPrefetch('t-hover-1');
    vi.advanceTimersByTime(HOVER_PREFETCH_DEBOUNCE_MS);
    await Promise.resolve();

    expect(invokeCommand).toHaveBeenCalledTimes(1);
    expect(invokeCommand).toHaveBeenCalledWith('load_chat_thread', {
      threadId: 't-hover-1',
      tailLimit: 50,
    });
  });

  it('skips hover prefetch when window is throttled but allows explicit pointerDown', async () => {
    vi.mocked(invokeCommand).mockResolvedValue(makeThread('t-throttled'));
    setWindowVisibilityState({ hidden: true, throttleWhenHidden: true });

    scheduleHoverPrefetch('t-throttled');
    vi.advanceTimersByTime(HOVER_PREFETCH_DEBOUNCE_MS + 20);
    expect(invokeCommand).not.toHaveBeenCalled();

    await prefetchThreadImmediate('t-throttled');
    expect(invokeCommand).toHaveBeenCalledTimes(1);
    expect(readPrefetchedThread('t-throttled')?.id).toBe('t-throttled');
  });

  it('deduplicates concurrent in-flight loads for the same key', async () => {
    const resolvers: Array<(value: ExtendedChatThread) => void> = [];
    vi.mocked(invokeCommand).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        })
    );

    const p1 = loadThreadDeduplicated('t-dedup', null, { tailLimit: 50 });
    const p2 = loadThreadDeduplicated('t-dedup', null, { tailLimit: 50 });
    const p3 = loadThreadDeduplicated('t-dedup', 'agent-1', { tailLimit: 50 });

    expect(p1).toBe(p2);
    expect(p3).not.toBe(p1);
    expect(invokeCommand).toHaveBeenCalledTimes(2);

    resolvers[0](makeThread('t-dedup'));
    resolvers[1](makeThread('t-dedup', { profileId: 'agent-1' }));
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1?.id).toBe('t-dedup');
    expect(r2?.id).toBe('t-dedup');
    expect(r3?.id).toBe('t-dedup');
    cancelHoverPrefetch('t-dedup');
  });

  it('bounds warm prefetch buffer to 12 entries and expires after 60s TTL', () => {
    for (let i = 1; i <= MAX_PREFETCH_ENTRIES + 3; i += 1) {
      seedPrefetchedThread(makeThread(`t-buf-${i}`));
    }
    expect(readPrefetchedThread('t-buf-1')).toBeNull();
    expect(readPrefetchedThread('t-buf-3')).toBeNull();
    expect(readPrefetchedThread(`t-buf-${MAX_PREFETCH_ENTRIES + 3}`)?.id).toBe(
      `t-buf-${MAX_PREFETCH_ENTRIES + 3}`
    );

    vi.advanceTimersByTime(PREFETCH_TTL_MS + 1);
    expect(readPrefetchedThread(`t-buf-${MAX_PREFETCH_ENTRIES + 3}`)).toBeNull();
  });
});
