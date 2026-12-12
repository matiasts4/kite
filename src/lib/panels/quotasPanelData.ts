import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hasUsableQuotaData } from '../quota/providerState';
import {
  QUOTA_PREFS_CHANGED_EVENT,
  readQuotaCache,
  readQuotaPreferences,
  subscriptionQuotaManager,
} from '../quota/quotaManager';
import {
  PROVIDER_LABELS,
  type ProviderQuotaStatus,
  type QuotaWindow,
  resolveEnabledProviderIds,
} from '../quota/types';
import { formatTimeUntil } from '../quota/useResetCountdownClock';

export type QuotaTone = 'ok' | 'warn' | 'low';

export interface QuotaMetricWindow {
  id: string;
  label: string;
  remainingPct: number;
  usedPct: number;
  resetLabel: string | null;
  tone: QuotaTone;
}

export interface QuotaProviderSummary {
  providerId: string;
  providerLabel: string;
  connected: boolean;
  planLabel: string | null;
  windows: QuotaMetricWindow[];
  lowestRemainingPct: number;
  tone: QuotaTone;
  updatedAt: string | null;
  error: string | null;
}

export interface QuotasTelemetrySnapshot {
  providers: QuotaProviderSummary[];
  overallLowestPct: number | null;
  alertCount: number;
  lastUpdatedAt: string | null;
  loading: boolean;
  error: string | null;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function toneForRemainingPct(pct: number): QuotaTone {
  if (!Number.isFinite(pct)) return 'low';
  if (pct >= 45) return 'ok';
  if (pct >= 20) return 'warn';
  return 'low';
}

function extractPlanLabel(metadata: Record<string, unknown> | undefined): string | null {
  if (!metadata) return null;
  const candidate =
    metadata.planType ?? metadata.planName ?? metadata.plan ?? metadata.tier;
  return typeof candidate === 'string' && candidate.trim().length > 0
    ? candidate.trim()
    : null;
}

function normalizeWindow(
  providerId: string,
  win: QuotaWindow,
  index: number
): QuotaMetricWindow {
  const remainingFromFraction = Number.isFinite(win.remainingFraction)
    ? clampPct(win.remainingFraction * 100)
    : null;
  const usedFromPercent = Number.isFinite(win.usagePercent)
    ? clampPct(win.usagePercent)
    : null;

  let remainingPct =
    remainingFromFraction ??
    (usedFromPercent !== null ? clampPct(100 - usedFromPercent) : 0);
  let usedPct =
    usedFromPercent ?? clampPct(100 - remainingPct);

  if (win.isExhausted) {
    remainingPct = 0;
    usedPct = 100;
  }

  const label = win.name?.trim() || `Window ${index + 1}`;
  const resetLabel =
    formatTimeUntil(win.timeUntilResetMs) ??
    (typeof win.resetsAt === 'string' && win.resetsAt.trim().length > 0
      ? win.resetsAt.trim()
      : null);

  return {
    id: `${providerId}:${label}:${index}`,
    label,
    remainingPct,
    usedPct,
    resetLabel,
    tone: toneForRemainingPct(remainingPct),
  };
}

function normalizeProviderEntry(
  key: string,
  status: ProviderQuotaStatus
): QuotaProviderSummary {
  const providerId = status.providerId?.trim() || key;
  const providerLabel =
    PROVIDER_LABELS[providerId] ??
    (status.displayName?.trim() || providerId);
  const connected = Boolean(status.isAvailable && status.isAuth);
  const planLabel = extractPlanLabel(status.metadata);
  const rawWindows = Array.isArray(status.windows) ? status.windows : [];
  const windows = rawWindows.map((win, index) =>
    normalizeWindow(providerId, win, index)
  );

  let lowestRemainingPct = 0;
  if (windows.length > 0) {
    lowestRemainingPct = Math.min(...windows.map((w) => w.remainingPct));
  } else if (connected && Number.isFinite(status.primaryRemainingPercent)) {
    lowestRemainingPct = clampPct(status.primaryRemainingPercent);
  }

  const updatedAt =
    Number.isFinite(status.lastUpdatedMs) && status.lastUpdatedMs > 0
      ? new Date(status.lastUpdatedMs).toISOString()
      : null;
  const error =
    typeof status.error === 'string' && status.error.trim().length > 0
      ? status.error.trim()
      : null;

  return {
    providerId,
    providerLabel,
    connected,
    planLabel,
    windows,
    lowestRemainingPct,
    tone: toneForRemainingPct(lowestRemainingPct),
    updatedAt,
    error,
  };
}

export function normalizeQuotaSnapshot(
  raw: Record<string, ProviderQuotaStatus>,
  enabledProviders?: string[]
): QuotaProviderSummary[] {
  if (!raw || typeof raw !== 'object') return [];

  if (Array.isArray(enabledProviders)) {
    if (enabledProviders.length === 0) return [];
    const results: QuotaProviderSummary[] = [];
    const seen = new Set<string>();
    for (const id of enabledProviders) {
      if (seen.has(id)) continue;
      seen.add(id);
      const entry =
        raw[id] ??
        Object.values(raw).find((item) => item && item.providerId === id);
      if (entry && typeof entry === 'object') {
        results.push(normalizeProviderEntry(id, entry));
      }
    }
    return results;
  }

  return Object.entries(raw)
    .filter(([, value]) => Boolean(value && typeof value === 'object'))
    .map(([key, value]) => normalizeProviderEntry(key, value));
}

function buildTelemetrySnapshot(
  rawQuotas: Record<string, ProviderQuotaStatus>,
  enabledProviders: string[],
  loading: boolean,
  error: string | null
): QuotasTelemetrySnapshot {
  const providers = normalizeQuotaSnapshot(rawQuotas, enabledProviders);

  const connectedWithWindows = providers.filter(
    (p) => p.connected && p.windows.length > 0
  );
  const connectedFallback =
    connectedWithWindows.length > 0
      ? connectedWithWindows
      : providers.filter((p) => p.connected);

  const overallLowestPct =
    connectedFallback.length > 0
      ? Math.min(...connectedFallback.map((p) => p.lowestRemainingPct))
      : null;

  const alertCount = providers.filter(
    (p) => p.error !== null || (p.connected && p.tone !== 'ok')
  ).length;

  let latestTimestampMs = 0;
  let lastUpdatedAt: string | null = null;
  for (const provider of providers) {
    if (!provider.updatedAt) continue;
    const parsedMs = Date.parse(provider.updatedAt);
    if (Number.isFinite(parsedMs) && parsedMs > latestTimestampMs) {
      latestTimestampMs = parsedMs;
      lastUpdatedAt = provider.updatedAt;
    }
  }

  return {
    providers,
    overallLowestPct,
    alertCount,
    lastUpdatedAt,
    loading,
    error,
  };
}

const QUOTA_PANEL_FRESH_TTL_MS = 30_000;

function readInitialQuotas(): Record<string, ProviderQuotaStatus> {
  return {
    ...readQuotaCache(),
    ...subscriptionQuotaManager.getAllQuotas(),
  };
}

function needsBackgroundRefresh(
  quotas: Record<string, ProviderQuotaStatus>,
  targets: string[]
): boolean {
  if (targets.length === 0) return false;
  const now = Date.now();
  return targets.some((id) => {
    const entry = quotas[id];
    if (!entry || !hasUsableQuotaData(entry)) return true;
    if (!Number.isFinite(entry.lastUpdatedMs) || entry.lastUpdatedMs <= 0) return true;
    return now - entry.lastUpdatedMs >= QUOTA_PANEL_FRESH_TTL_MS;
  });
}

function extractAllFailedRefreshError(
  before: Record<string, ProviderQuotaStatus>,
  after: Record<string, ProviderQuotaStatus>,
  targets: string[],
  fetchStartedAt: number
): string | null {
  let latestError: string | null = null;
  let latestErrorAt = 0;
  for (const id of targets) {
    const nextEntry = after[id];
    if (!nextEntry) continue;
    const err =
      typeof nextEntry.metadata?.lastRefreshError === 'string' &&
      nextEntry.metadata.lastRefreshError.trim().length > 0
        ? nextEntry.metadata.lastRefreshError.trim()
        : null;
    const errAt = Number(nextEntry.metadata?.lastRefreshErrorAtMs ?? 0);
    if (err && errAt >= fetchStartedAt) {
      if (errAt >= latestErrorAt) {
        latestError = err;
        latestErrorAt = errAt;
      }
      continue;
    }
    const prevEntry = before[id];
    if (!prevEntry || JSON.stringify(prevEntry) !== JSON.stringify(nextEntry)) {
      // At least one target succeeded during this fetch.
      return null;
    }
  }
  return latestError;
}

export function useQuotasPanelData(): QuotasTelemetrySnapshot & {
  refresh: () => Promise<void>;
} {
  const [rawQuotas, setRawQuotas] = useState<Record<string, ProviderQuotaStatus>>(
    () => readInitialQuotas()
  );
  const [enabledProviders, setEnabledProviders] = useState<string[]>(() =>
    resolveEnabledProviderIds(readQuotaPreferences())
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const enabledRef = useRef(enabledProviders);
  enabledRef.current = enabledProviders;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Subscribe to shared SWR manager updates so background polls and Tauri push events
  // update RightDock telemetry immediately without redundant IPC calls.
  useEffect(() => {
    return subscriptionQuotaManager.subscribe((managerQuotas) => {
      if (!mountedRef.current) return;
      setRawQuotas((prev) => ({
        ...readQuotaCache(),
        ...prev,
        ...managerQuotas,
      }));
    });
  }, []);

  const runFetch = useCallback(async (force: boolean) => {
    const targets = enabledRef.current;
    if (targets.length === 0) {
      if (mountedRef.current) {
        setLoading(false);
        setError(null);
      }
      return;
    }

    const beforeSnapshot = subscriptionQuotaManager.getAllQuotas();
    if (!force && !needsBackgroundRefresh(beforeSnapshot, targets)) {
      if (mountedRef.current) {
        setLoading(false);
        setError(null);
      }
      return;
    }

    const fetchStartedAt = Date.now();
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const updated = await subscriptionQuotaManager.fetchAll(force, targets);
      if (!mountedRef.current) return;

      setRawQuotas((prev) => ({
        ...readQuotaCache(),
        ...prev,
        ...updated,
      }));
      const refreshError = extractAllFailedRefreshError(
        beforeSnapshot,
        updated,
        targets,
        fetchStartedAt
      );
      setError(refreshError);
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message.trim()
          : 'Failed to refresh subscription quotas';
      console.warn('[useQuotasPanelData] Quota refresh failed:', err);
      if (mountedRef.current) {
        setError(message);
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    await runFetch(true);
  }, [runFetch]);

  useEffect(() => {
    void runFetch(false);
  }, [runFetch]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePrefsChanged = () => {
      const nextEnabled = resolveEnabledProviderIds(readQuotaPreferences());
      enabledRef.current = nextEnabled;
      setEnabledProviders(nextEnabled);
      void runFetch(false);
    };
    window.addEventListener(QUOTA_PREFS_CHANGED_EVENT, handlePrefsChanged);
    return () => {
      window.removeEventListener(QUOTA_PREFS_CHANGED_EVENT, handlePrefsChanged);
    };
  }, [runFetch]);

  const snapshot = useMemo(
    () => buildTelemetrySnapshot(rawQuotas, enabledProviders, loading, error),
    [rawQuotas, enabledProviders, loading, error]
  );

  return {
    ...snapshot,
    refresh,
  };
}
