import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceCallReceipt } from '../operator/voice/voiceCallReceipts';
import {
  invalidateVoiceReceiptCache,
  resetVoiceReceiptCacheForTests,
  useThreadVoiceReceipt,
} from './voiceReceiptCache';

const mocks = vi.hoisted(() => ({
  listVoiceCallReceipts: vi.fn<() => Promise<VoiceCallReceipt[]>>(),
}));

vi.mock('../operator/voice/voiceCallReceipts', () => ({
  listVoiceCallReceipts: mocks.listVoiceCallReceipts,
}));

function makeReceipt(
  callId: string,
  boundThreadId: string,
  endedAt = 1000,
): VoiceCallReceipt {
  return {
    callId,
    startedAt: endedAt - 500,
    endedAt,
    durationMs: 500,
    turnCount: 2,
    toolsExecuted: [],
    boundThreadId,
    transport: 'realtime',
  };
}

describe('voiceReceiptCache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetVoiceReceiptCacheForTests();
  });

  afterEach(() => {
    resetVoiceReceiptCacheForTests();
  });

  it('fetches listVoiceCallReceipts(15) at most once across 5 thread switches', async () => {
    mocks.listVoiceCallReceipts.mockResolvedValue([
      makeReceipt('c1', 'thread-1', 100),
      makeReceipt('c3', 'thread-3', 300),
      makeReceipt('c5', 'thread-5', 500),
    ]);

    const { result, rerender } = renderHook(
      ({ threadId }: { threadId: string }) => useThreadVoiceReceipt(threadId, null),
      { initialProps: { threadId: 'thread-1' } },
    );

    await waitFor(() => {
      expect(result.current?.callId).toBe('c1');
    });

    rerender({ threadId: 'thread-2' });
    expect(result.current).toBeNull();

    rerender({ threadId: 'thread-3' });
    expect(result.current?.callId).toBe('c3');

    rerender({ threadId: 'thread-4' });
    expect(result.current).toBeNull();

    rerender({ threadId: 'thread-5' });
    expect(result.current?.callId).toBe('c5');

    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(1);
    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledWith(15);
  });

  it('deduplicates concurrent in-flight fetches', async () => {
    let resolveFetch!: (value: VoiceCallReceipt[]) => void;
    mocks.listVoiceCallReceipts.mockReturnValue(
      new Promise<VoiceCallReceipt[]>((resolve) => {
        resolveFetch = resolve;
      }),
    );

    const hookA = renderHook(() => useThreadVoiceReceipt('thread-a', null));
    const hookB = renderHook(() => useThreadVoiceReceipt('thread-b', null));

    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFetch([
        makeReceipt('ca', 'thread-a', 100),
        makeReceipt('cb', 'thread-b', 200),
      ]);
    });

    await waitFor(() => {
      expect(hookA.result.current?.callId).toBe('ca');
      expect(hookB.result.current?.callId).toBe('cb');
    });
  });

  it('updates immediately on kite:voice-receipt-updated custom events', async () => {
    mocks.listVoiceCallReceipts.mockResolvedValue([
      makeReceipt('c1', 'thread-1', 100),
    ]);

    const { result } = renderHook(() => useThreadVoiceReceipt('thread-1', null));
    await waitFor(() => {
      expect(result.current?.callId).toBe('c1');
    });

    const updated = makeReceipt('c1-updated', 'thread-1', 900);
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:voice-receipt-updated', { detail: updated }),
      );
    });

    expect(result.current?.callId).toBe('c1-updated');
    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(1);
  });

  it('refreshes only when voiceSessionEndedAt advances to a newer non-null timestamp', async () => {
    mocks.listVoiceCallReceipts
      .mockResolvedValueOnce([makeReceipt('c1', 'thread-1', 100)])
      .mockResolvedValueOnce([makeReceipt('c2', 'thread-1', 2000)]);

    const { result, rerender } = renderHook(
      ({ endedAt }: { endedAt: number | null }) =>
        useThreadVoiceReceipt('thread-1', endedAt),
      { initialProps: { endedAt: null as number | null } },
    );

    await waitFor(() => {
      expect(result.current?.callId).toBe('c1');
    });
    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(1);

    // Same or null timestamp does not re-fetch
    rerender({ endedAt: null });
    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(1);

    // Newer non-null timestamp triggers refresh
    rerender({ endedAt: 2000 });
    await waitFor(() => {
      expect(result.current?.callId).toBe('c2');
    });
    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(2);

    // Older or equal timestamp does not re-fetch
    rerender({ endedAt: 2000 });
    rerender({ endedAt: 1500 });
    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(2);
  });

  it('refreshes active subscribers when invalidateVoiceReceiptCache is called', async () => {
    mocks.listVoiceCallReceipts
      .mockResolvedValueOnce([makeReceipt('c1', 'thread-1', 100)])
      .mockResolvedValueOnce([makeReceipt('c3', 'thread-1', 300)]);

    const { result } = renderHook(() => useThreadVoiceReceipt('thread-1', null));
    await waitFor(() => {
      expect(result.current?.callId).toBe('c1');
    });

    await act(async () => {
      invalidateVoiceReceiptCache();
    });

    await waitFor(() => {
      expect(result.current?.callId).toBe('c3');
    });
    expect(mocks.listVoiceCallReceipts).toHaveBeenCalledTimes(2);
  });
});
