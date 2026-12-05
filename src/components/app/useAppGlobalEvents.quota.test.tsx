import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';
import type { ProviderQuotaStatus } from '../../lib/quota/types';

const { listenMock, tauriListeners, fetchAllSpy, toastActionSpy } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  tauriListeners: new Map<string, (event: { payload: any }) => void>(),
  fetchAllSpy: vi.fn().mockResolvedValue({}),
  toastActionSpy: vi.fn().mockReturnValue('toast-1'),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: any[]) => listenMock(...args),
}));

vi.mock('../../lib/toast', () => ({
  registerToastNavigator: vi.fn(() => () => {}),
  toast: {
    action: (...args: any[]) => toastActionSpy(...args),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock('../../lib/quota/quotaManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/quota/quotaManager')>();
  actual.subscriptionQuotaManager.fetchAll = fetchAllSpy;
  return actual;
});

import { useAppGlobalEvents } from './useAppGlobalEvents';
import { subscriptionQuotaManager } from '../../lib/quota/quotaManager';

function makeAntigravityStatus(
  fiveHourRemaining: number,
  resetsAt: string | null = '2026-11-28T21:50:50Z',
  lastUpdatedMs = Date.now()
): ProviderQuotaStatus {
  return {
    providerId: 'antigravity',
    displayName: 'Antigravity',
    isAvailable: true,
    isAuth: true,
    primaryUsagePercent: 10,
    primaryRemainingPercent: 90,
    primaryResetAt: '2026-11-29T00:26:21Z',
    timeUntilResetMs: 600_000,
    windows: [
      {
        name: 'Gemini Models (Five Hour)',
        usagePercent: 10,
        remainingFraction: 0.9,
        resetsAt: '2026-11-29T00:26:21Z',
        timeUntilResetMs: 600_000,
        isExhausted: false,
      },
      {
        name: 'Claude and GPT models (Five Hour)',
        usagePercent: Math.round((1 - fiveHourRemaining) * 100),
        remainingFraction: fiveHourRemaining,
        resetsAt,
        timeUntilResetMs: 300_000,
        isExhausted: fiveHourRemaining <= 0,
      },
    ],
    metadata: {},
    lastUpdatedMs,
    error: null,
  };
}

function TestHarness() {
  useAppGlobalEvents({
    setWorkMode: vi.fn(),
    setSettingsOpen: vi.fn(),
    setRoutinesOpen: vi.fn(),
    setSelectedWorkspaceId: vi.fn(),
    setSelectedAgentId: vi.fn(),
    setSelectedThreadId: vi.fn(),
    setRightDockVisible: vi.fn(),
    loadBootstrap: vi.fn().mockResolvedValue(undefined),
    loadThreads: vi.fn().mockResolvedValue(undefined),
    setAgents: vi.fn(),
    selectedAgentId: null,
  });
  return null;
}

describe('useAppGlobalEvents — Model Quota Alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    tauriListeners.clear();
    subscriptionQuotaManager.applyExternalQuotas({
      antigravity: makeAntigravityStatus(0.5, '2026-11-28T21:50:50Z', 1_000),
    });
    listenMock.mockImplementation(async (eventName: string, handler: (event: { payload: any }) => void) => {
      tauriListeners.set(eventName, handler);
      return () => {
        tauriListeners.delete(eventName);
      };
    });
  });

  it('forces quota refresh and deduplicates runtime usage-limit and backend model-exhaustion toasts', async () => {
    render(<TestHarness />);

    await act(async () => {
      await Promise.resolve();
    });

    // Runtime usage limit forces immediate backend quota refresh + toast.action once per failure signature
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:usage-limit-detected', {
          detail: {
            provider: 'agy',
            message: 'Individual quota reached on Gemini 4 Argon.',
            resetAtUnixMs: 1_800_000_000_000,
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('kite:usage-limit-detected', {
          detail: {
            provider: 'agy',
            message: 'Individual quota reached on Gemini 4 Argon.',
            resetAtUnixMs: 1_800_000_000_000,
          },
        })
      );
    });

    expect(fetchAllSpy).toHaveBeenCalledWith(true, ['antigravity']);
    expect(toastActionSpy).toHaveBeenCalledTimes(1);
    expect(toastActionSpy.mock.calls[0]?.[0]).toContain('Antigravity');

    const exhaustedListener = tauriListeners.get('kite://model-quota-exhausted');
    expect(exhaustedListener).toBeDefined();

    // Backend model-quota-exhausted event fires toast once per (provider, window, resetsAt)
    act(() => {
      exhaustedListener?.({
        payload: {
          providerId: 'antigravity',
          displayName: 'Antigravity',
          windowName: 'Gemini 4 Argon (Gemini 4 Argon Weekly Limit)',
          remainingPercent: 0,
          resetsAt: '2026-11-22T05:16:50Z',
          dedupKey: 'antigravity:Gemini 4 Argon:2026-11-22T05:16:50Z',
        },
      });
      exhaustedListener?.({
        payload: {
          providerId: 'antigravity',
          displayName: 'Antigravity',
          windowName: 'Gemini 4 Argon (Gemini 4 Argon Weekly Limit)',
          remainingPercent: 0,
          resetsAt: '2026-11-22T05:16:50Z',
          dedupKey: 'antigravity:Gemini 4 Argon:2026-11-22T05:16:50Z',
        },
      });
    });

    expect(toastActionSpy).toHaveBeenCalledTimes(2);
    expect(toastActionSpy.mock.calls[1]?.[0]).toContain('Gemini 4 Argon');
  });

  it('persists exhausted model alert across remounts, polls, and reset-timestamp drift until genuine recovery', async () => {
    const firstRender = render(<TestHarness />);

    await act(async () => {
      await Promise.resolve();
    });

    const exhaustedListener = tauriListeners.get('kite://model-quota-exhausted');
    expect(exhaustedListener).toBeDefined();

    // 1. Initial drop to 0% alerts exactly once
    act(() => {
      exhaustedListener?.({
        payload: {
          providerId: 'antigravity',
          displayName: 'Antigravity',
          windowName: 'Claude and GPT models (Five Hour)',
          remainingPercent: 0,
          resetsAt: '2026-11-28T21:50:50Z',
        },
      });
    });
    expect(toastActionSpy).toHaveBeenCalledTimes(1);

    // 2. Subsequent poll updates with same 0% window and shifted resetsAt do NOT re-alert
    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        antigravity: makeAntigravityStatus(0, '2026-11-28T21:51:02Z', 2_000),
      });
    });
    expect(toastActionSpy).toHaveBeenCalledTimes(1);

    // 3. Simulating app restart / reload with already-exhausted window in cache must NOT re-alert
    firstRender.unmount();
    const secondRender = render(<TestHarness />);
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        antigravity: makeAntigravityStatus(0, '2026-11-28T21:52:15Z', 3_000),
      });
      tauriListeners.get('kite://model-quota-exhausted')?.({
        payload: {
          providerId: 'antigravity',
          displayName: 'Antigravity',
          windowName: 'Claude and GPT models (Five Hour)',
          remainingPercent: 0,
          resetsAt: '2026-11-28T21:52:15Z',
        },
      });
    });
    expect(toastActionSpy).toHaveBeenCalledTimes(1);

    // 4. Genuine recovery (>0%) disarms, so a future exhaustion alerts once again
    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        antigravity: makeAntigravityStatus(1, '2026-11-29T02:50:50Z', 4_000),
      });
    });
    expect(toastActionSpy).toHaveBeenCalledTimes(1);

    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        antigravity: makeAntigravityStatus(0, '2026-11-29T02:50:50Z', 5_000),
      });
    });
    expect(toastActionSpy).toHaveBeenCalledTimes(2);
    secondRender.unmount();
  });

  it('does not alert when opening the app with a window already at 0% and deduplicates runtime countdown text across remounts', async () => {
    subscriptionQuotaManager.applyExternalQuotas({
      antigravity: makeAntigravityStatus(0, '2026-11-28T21:50:50Z', 10_000),
    });

    const firstRender = render(<TestHarness />);
    await act(async () => {
      await Promise.resolve();
    });

    // Polling still returns 0% -> never transitioned >0% -> 0%, so zero proactive toast
    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        antigravity: makeAntigravityStatus(0, '2026-11-28T21:50:50Z', 11_000),
      });
    });
    expect(toastActionSpy).not.toHaveBeenCalled();

    // Runtime usage-limit with countdown fires once even if countdown text changes or component remounts
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:usage-limit-detected', {
          detail: {
            provider: 'agy',
            message: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 1h30m5s.',
            resetAtUnixMs: 1_900_000_000_000,
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('kite:usage-limit-detected', {
          detail: {
            provider: 'agy',
            message: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 1h15m0s.',
            resetAtUnixMs: 1_900_000_000_000,
          },
        })
      );
    });
    expect(toastActionSpy).toHaveBeenCalledTimes(1);

    firstRender.unmount();
    const secondRender = render(<TestHarness />);
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:usage-limit-detected', {
          detail: {
            provider: 'agy',
            message: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 1h00m0s.',
            resetAtUnixMs: 1_900_000_000_000,
          },
        })
      );
    });
    expect(toastActionSpy).toHaveBeenCalledTimes(1);
    secondRender.unmount();
  });
});
