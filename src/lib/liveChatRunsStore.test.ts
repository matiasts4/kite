import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchSharedLiveChatRuns,
  resetLiveChatRunsStoreForTest,
  subscribeLiveChatRuns,
  type SharedLiveChatRun,
} from './liveChatRunsStore';
import { invokeCommand } from './ipc';

vi.mock('./ipc', () => ({
  invokeCommand: vi.fn(),
}));

describe('liveChatRunsStore', () => {
  afterEach(() => {
    resetLiveChatRunsStoreForTest();
    vi.clearAllMocks();
  });

  it('notifies listeners on initial load and real changes, but suppresses no-op polls', async () => {
    const runA: SharedLiveChatRun = {
      runId: 'run-1',
      threadId: 'thread-1',
      workspaceId: 'ws-1',
      provider: 'antigravity',
      title: 'Worker Run',
      startedAtUnixMs: 1_700_000_000_000,
      line: null,
      nextSequence: 10,
      profileId: 'default',
      agentId: 'agent-1',
      status: 'running',
      needsYou: false,
    };

    const mockInvoke = vi.mocked(invokeCommand);
    mockInvoke.mockResolvedValueOnce([runA]);

    const listener = vi.fn();
    const unsubscribe = subscribeLiveChatRuns(listener);

    // 1. Initial fetch notifies listener
    await fetchSharedLiveChatRuns(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith([runA]);

    // 2. Identical poll (new array/object references, same field values) must NOT notify listener
    mockInvoke.mockResolvedValueOnce([{ ...runA }]);
    await fetchSharedLiveChatRuns(true);
    expect(listener).toHaveBeenCalledTimes(1);

    // 3. Real change (nextSequence incremented) MUST notify listener
    const runAUpdated: SharedLiveChatRun = { ...runA, nextSequence: 11 };
    mockInvoke.mockResolvedValueOnce([runAUpdated]);
    await fetchSharedLiveChatRuns(true);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith([runAUpdated]);

    unsubscribe();
  });
});
