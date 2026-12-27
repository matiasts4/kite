import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listAllSubagentRunsMock = vi.hoisted(() => vi.fn());

vi.mock('../../../lib/ipc/chat', () => ({
  listAllSubagentRuns: listAllSubagentRunsMock,
}));

import { useGlobalSubagents } from './useGlobalSubagents';

describe('useGlobalSubagents visibility gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listAllSubagentRunsMock.mockResolvedValue({
      runs: [],
      totalCount: 0,
      activeCount: 0,
      waitingCount: 0,
      historyCount: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('performs 0 IPC calls while enabled=false and refreshes once on enabled=true', async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useGlobalSubagents({ enabled }),
      { initialProps: { enabled: false } },
    );

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      vi.advanceTimersByTime(500);
    });
    expect(listAllSubagentRunsMock).toHaveBeenCalledTimes(0);

    await act(async () => {
      rerender({ enabled: true });
      await Promise.resolve();
    });
    expect(listAllSubagentRunsMock).toHaveBeenCalledTimes(1);
    expect(listAllSubagentRunsMock).toHaveBeenCalledWith({
      limit: 120,
      includeHistory: false,
    });

    // Disabling again stops responding to kite:threads-changed.
    listAllSubagentRunsMock.mockClear();
    rerender({ enabled: false });
    act(() => {
      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      vi.advanceTimersByTime(500);
    });
    expect(listAllSubagentRunsMock).toHaveBeenCalledTimes(0);
  });
});
