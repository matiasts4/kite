import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import {
  normalizeQuotaSnapshot,
  toneForRemainingPct,
  useQuotasPanelData,
} from './quotasPanelData';
import type { ProviderQuotaStatus } from '../quota/types';
import { getSubscriptionQuotas } from '../ipc';
import {
  QUOTA_PREFS_CHANGED_EVENT,
  saveQuotaCache,
  saveQuotaPreferences,
  subscriptionQuotaManager,
} from '../quota/quotaManager';

vi.mock('../ipc', () => ({
  getSubscriptionQuotas: vi.fn(),
  listConnections: vi.fn().mockResolvedValue([]),
}));

function makeStatus(
  overrides: Partial<ProviderQuotaStatus> = {}
): ProviderQuotaStatus {
  return {
    providerId: 'claude',
    displayName: 'Claude Code',
    isAvailable: true,
    isAuth: true,
    primaryUsagePercent: 25,
    primaryRemainingPercent: 75,
    primaryResetAt: null,
    timeUntilResetMs: 3_600_000,
    windows: [
      {
        name: '5h',
        usagePercent: 25,
        remainingFraction: 0.75,
        resetsAt: null,
        timeUntilResetMs: 3_600_000,
        isExhausted: false,
      },
    ],
    metadata: { planType: 'Max' },
    lastUpdatedMs: 1_700_000_000_000,
    error: null,
    ...overrides,
  };
}

describe('quotasPanelData', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(getSubscriptionQuotas).mockResolvedValue({});
  });

  it('classifies remaining quota percentages into ok, warn, and low tones', () => {
    expect(toneForRemainingPct(100)).toBe('ok');
    expect(toneForRemainingPct(45)).toBe('ok');
    expect(toneForRemainingPct(44)).toBe('warn');
    expect(toneForRemainingPct(20)).toBe('warn');
    expect(toneForRemainingPct(19)).toBe('low');
    expect(toneForRemainingPct(0)).toBe('low');
    expect(toneForRemainingPct(Number.NaN)).toBe('low');
  });

  it('normalizes ProviderQuotaStatus records, windows, plan labels, and enabled provider order', () => {
    const raw: Record<string, ProviderQuotaStatus> = {
      claude: makeStatus({
        providerId: 'claude',
        windows: [
          {
            name: 'Session (5h)',
            usagePercent: 62,
            remainingFraction: 0.38,
            resetsAt: null,
            timeUntilResetMs: 5_400_000,
            isExhausted: false,
          },
          {
            name: 'Weekly',
            usagePercent: 85,
            remainingFraction: 0.15,
            resetsAt: '2026-12-05T00:00:00Z',
            timeUntilResetMs: null,
            isExhausted: false,
          },
        ],
      }),
      codex: makeStatus({
        providerId: 'codex',
        displayName: 'Codex',
        isAvailable: true,
        isAuth: false,
        primaryUsagePercent: 0,
        primaryRemainingPercent: 0,
        windows: [],
        metadata: undefined,
        error: 'Login required',
      }),
      antigravity: makeStatus({
        providerId: 'antigravity',
        displayName: 'Antigravity',
        windows: [
          {
            name: 'Gemini',
            usagePercent: 100,
            remainingFraction: 0.2,
            resetsAt: null,
            timeUntilResetMs: 120_000,
            isExhausted: true,
          },
        ],
        metadata: { planName: 'Pro' },
      }),
    };

    const filtered = normalizeQuotaSnapshot(raw, ['antigravity', 'claude']);
    expect(filtered.map((p) => p.providerId)).toEqual(['antigravity', 'claude']);

    expect(filtered[0]).toMatchObject({
      providerId: 'antigravity',
      providerLabel: 'Antigravity',
      connected: true,
      planLabel: 'Pro',
      lowestRemainingPct: 0,
      tone: 'low',
    });
    expect(filtered[0].windows[0]).toMatchObject({
      label: 'Gemini',
      remainingPct: 0,
      usedPct: 100,
      resetLabel: '2m 0s',
      tone: 'low',
    });

    expect(filtered[1]).toMatchObject({
      providerId: 'claude',
      providerLabel: 'Claude Code',
      connected: true,
      planLabel: 'Max',
      lowestRemainingPct: 15,
      tone: 'low',
      error: null,
    });
    expect(filtered[1].windows[0]).toMatchObject({
      label: 'Session (5h)',
      remainingPct: 38,
      usedPct: 62,
      resetLabel: '1h 30m',
      tone: 'warn',
    });
    expect(filtered[1].windows[1]).toMatchObject({
      label: 'Weekly',
      remainingPct: 15,
      usedPct: 85,
      resetLabel: '2026-12-05T00:00:00Z',
      tone: 'low',
    });

    const all = normalizeQuotaSnapshot(raw);
    expect(all).toHaveLength(3);
    const codex = all.find((p) => p.providerId === 'codex');
    expect(codex).toMatchObject({
      connected: false,
      lowestRemainingPct: 0,
      error: 'Login required',
    });
    expect(normalizeQuotaSnapshot(raw, [])).toEqual([]);
  });

  it('hydrates from cache/prefs immediately, refreshes via IPC, and reacts to preference changes', async () => {
    saveQuotaPreferences({ enabledProviders: ['claude'] });
    const initialClaude = makeStatus({
      providerId: 'claude',
      windows: [
        {
          name: '5h',
          usagePercent: 70,
          remainingFraction: 0.3,
          resetsAt: null,
          timeUntilResetMs: 1_800_000,
          isExhausted: false,
        },
      ],
    });
    saveQuotaCache({ claude: initialClaude });
    subscriptionQuotaManager.applyExternalQuotas({ claude: initialClaude });

    vi.mocked(getSubscriptionQuotas).mockResolvedValueOnce({
      claude: makeStatus({
        providerId: 'claude',
        windows: [
          {
            name: '5h',
            usagePercent: 20,
            remainingFraction: 0.8,
            resetsAt: null,
            timeUntilResetMs: 3_600_000,
            isExhausted: false,
          },
        ],
        lastUpdatedMs: 1_700_000_100_000,
      }),
    });

    const { result } = renderHook(() => useQuotasPanelData());

    expect(result.current.providers).toHaveLength(1);
    expect(result.current.providers[0].lowestRemainingPct).toBe(30);
    expect(result.current.alertCount).toBe(1);

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.providers[0].lowestRemainingPct).toBe(80);
    });
    expect(result.current.overallLowestPct).toBe(80);
    expect(result.current.alertCount).toBe(0);
    expect(result.current.error).toBeNull();

    vi.mocked(getSubscriptionQuotas).mockResolvedValueOnce({
      codex: makeStatus({
        providerId: 'codex',
        displayName: 'Codex',
        windows: [
          {
            name: 'Daily',
            usagePercent: 90,
            remainingFraction: 0.1,
            resetsAt: null,
            timeUntilResetMs: 600_000,
            isExhausted: false,
          },
        ],
      }),
    });

    act(() => {
      saveQuotaPreferences({ enabledProviders: ['claude', 'codex'] });
      window.dispatchEvent(new CustomEvent(QUOTA_PREFS_CHANGED_EVENT));
    });

    await waitFor(() => {
      expect(result.current.providers).toHaveLength(2);
    });
    expect(result.current.overallLowestPct).toBe(10);
    expect(result.current.alertCount).toBe(1);
  });

  it('surfaces explicit error state when refresh fails instead of swallowing errors', async () => {
    saveQuotaPreferences({ enabledProviders: ['claude'] });
    subscriptionQuotaManager.applyExternalQuotas({
      claude: makeStatus({ providerId: 'claude' }),
    });
    vi.mocked(getSubscriptionQuotas).mockRejectedValueOnce(
      new Error('Quota daemon unreachable')
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useQuotasPanelData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBe('Quota daemon unreachable');
    });

    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();

    vi.mocked(getSubscriptionQuotas).mockResolvedValueOnce({
      claude: makeStatus({ providerId: 'claude' }),
    });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.providers).toHaveLength(1);
  });

  it('does not poll all providers when enabledProviders is empty and protects usable cache on SWR updates', async () => {
    saveQuotaPreferences({ enabledProviders: [] });
    subscriptionQuotaManager.applyExternalQuotas({
      claude: makeStatus({ providerId: 'claude', primaryRemainingPercent: 75 }),
    });

    const { result, unmount } = renderHook(() => useQuotasPanelData());
    expect(result.current.providers).toEqual([]);
    expect(getSubscriptionQuotas).not.toHaveBeenCalled();
    unmount();

    // Now enable claude with fresh cached data and verify SWR background pushes update hook
    // without triggering redundant IPC calls or overwriting usable data with error payloads.
    saveQuotaPreferences({ enabledProviders: ['claude'] });
    const freshClaude = makeStatus({
      providerId: 'claude',
      lastUpdatedMs: Date.now(),
      windows: [
        {
          name: '5h',
          usagePercent: 40,
          remainingFraction: 0.6,
          resetsAt: null,
          timeUntilResetMs: 3_600_000,
          isExhausted: false,
        },
      ],
    });
    subscriptionQuotaManager.applyExternalQuotas({ claude: freshClaude });

    const { result: liveResult } = renderHook(() => useQuotasPanelData());
    expect(liveResult.current.providers).toHaveLength(1);
    expect(liveResult.current.providers[0].lowestRemainingPct).toBe(60);
    expect(getSubscriptionQuotas).not.toHaveBeenCalled();

    // Background SWR pushes new valid usage -> reflected immediately
    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        claude: makeStatus({
          providerId: 'claude',
          lastUpdatedMs: Date.now(),
          windows: [
            {
              name: '5h',
              usagePercent: 15,
              remainingFraction: 0.85,
              resetsAt: null,
              timeUntilResetMs: 3_600_000,
              isExhausted: false,
            },
          ],
        }),
      });
    });
    expect(liveResult.current.providers[0].lowestRemainingPct).toBe(85);

    // Unusable failure update does NOT wipe cached 85% window
    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        claude: makeStatus({
          providerId: 'claude',
          isAvailable: false,
          isAuth: false,
          windows: [],
          error: 'Temporary timeout',
        }),
      });
    });
    expect(liveResult.current.providers[0].lowestRemainingPct).toBe(85);
    expect(liveResult.current.providers[0].windows).toHaveLength(1);
  });
});
