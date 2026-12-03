import { type ProviderQuotaStatus, type QuotaWindow, PROVIDERS } from './types';

const EFFORT_SUFFIX_RE = /-(?:xhigh|high|medium|low|max|minimal|ultra|fast)$/i;
const STOP_TOKENS = new Set([
  'model',
  'models',
  'limit',
  'weekly',
  'five',
  'hour',
  '5h',
  '7d',
  'remaining',
  'credits',
  'credit',
  'quota',
  'usage',
  'window',
  'session',
  'thinking',
  'high',
  'medium',
  'low',
  'and',
  'or',
  'for',
  'the',
]);

export function canonicalQuotaProviderId(provider: string | null | undefined): string {
  const norm = (provider || '').trim().toLowerCase();
  if (norm === 'agy') return PROVIDERS.ANTIGRAVITY;
  if (norm === 'claude-code') return PROVIDERS.CLAUDE;
  if (norm === 'open-code') return PROVIDERS.OPENCODE;
  return norm;
}

export function isWindowExhausted(win: QuotaWindow | null | undefined): boolean {
  if (!win) return false;
  return Boolean(win.isExhausted || win.remainingFraction <= 0 || win.usagePercent >= 100);
}

export function getWindowRemainingPercent(win: QuotaWindow): number {
  const pct = Math.round((win.remainingFraction ?? 0) * 100);
  return Math.max(0, Math.min(100, pct));
}

export function isWindowLow(win: QuotaWindow | null | undefined, thresholdPercent = 10): boolean {
  if (!win || isWindowExhausted(win)) return false;
  return getWindowRemainingPercent(win) <= thresholdPercent;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length > 0 && !STOP_TOKENS.has(tok));
}

function normalizeModelBase(modelId: string): string {
  let base = modelId.trim();
  while (EFFORT_SUFFIX_RE.test(base)) {
    base = base.replace(EFFORT_SUFFIX_RE, '');
  }
  return base;
}

function modelFamilyOf(tokens: string[]): 'gemini' | 'claude_gpt' | null {
  if (tokens.includes('gemini')) return 'gemini';
  if (
    tokens.includes('claude') ||
    tokens.includes('gpt') ||
    tokens.includes('openai') ||
    tokens.some((t) => /^o[134]$/.test(t))
  ) {
    return 'claude_gpt';
  }
  return null;
}

function windowFamilyOf(windowName: string): 'gemini' | 'claude_gpt' | null {
  const lower = windowName.toLowerCase();
  if (lower.includes('gemini')) return 'gemini';
  if (lower.includes('claude') || lower.includes('gpt')) return 'claude_gpt';
  return null;
}

function pickMostConstrainedWindow(windows: QuotaWindow[]): QuotaWindow | null {
  if (windows.length === 0) return null;
  let best = windows[0]!;
  for (let i = 1; i < windows.length; i += 1) {
    const candidate = windows[i]!;
    const candExhausted = isWindowExhausted(candidate);
    const bestExhausted = isWindowExhausted(best);
    if (candExhausted !== bestExhausted) {
      if (candExhausted) best = candidate;
      continue;
    }
    if (candidate.remainingFraction < best.remainingFraction) {
      best = candidate;
    }
  }
  return best;
}

export function resolveModelQuotaWindow(
  providerId: string | null | undefined,
  modelId: string | null | undefined,
  status: ProviderQuotaStatus | null | undefined,
  modelLabel?: string | null
): QuotaWindow | null {
  const cleanModel = (modelId || '').trim();
  if (!cleanModel || cleanModel === 'automatic' || !status || !status.isAvailable) {
    return null;
  }

  const windows = status.windows ?? [];
  if (windows.length === 0) {
    if (status.primaryRemainingPercent <= 0) {
      return {
        name: status.displayName || canonicalQuotaProviderId(providerId) || 'Quota',
        usagePercent: 100,
        remainingFraction: 0,
        resetsAt: status.primaryResetAt,
        timeUntilResetMs: status.timeUntilResetMs,
        isExhausted: true,
      };
    }
    return null;
  }

  const baseModel = normalizeModelBase(cleanModel);
  const modelTokens = new Set([
    ...tokenize(baseModel),
    ...(modelLabel ? tokenize(modelLabel) : []),
  ]);

  // Pass 1: Specific dedicated model/variant windows (e.g., "Gemini 4 Argon (...)", "Gemini 3.8 Flash")
  const specificMatches: QuotaWindow[] = [];
  for (const win of windows) {
    const lower = win.name.toLowerCase();
    if (lower.includes('models')) continue;
    const head = win.name.split('(')[0] ?? win.name;
    const winDistinctive = tokenize(head).filter(
      (tok) => tok !== 'gemini' && tok !== 'claude' && tok !== 'gpt'
    );
    if (
      winDistinctive.length > 0 &&
      winDistinctive.every((tok) => modelTokens.has(tok))
    ) {
      specificMatches.push(win);
    }
  }
  if (specificMatches.length > 0) {
    return pickMostConstrainedWindow(specificMatches);
  }

  // Pass 2: Shared family pool windows (e.g., "Gemini Models", "Claude and GPT models")
  const modelFamily = modelFamilyOf(Array.from(modelTokens));
  if (modelFamily) {
    const poolMatches = windows.filter((win) => {
      const lower = win.name.toLowerCase();
      if (!lower.includes('models')) return false;
      return windowFamilyOf(win.name) === modelFamily;
    });
    if (poolMatches.length > 0) {
      return pickMostConstrainedWindow(poolMatches);
    }
  }

  // Pass 3: Generic provider-wide windows without conflicting family tags
  const genericMatches = windows.filter((win) => {
    const winFamily = windowFamilyOf(win.name);
    if (!winFamily) return true;
    return modelFamily !== null && winFamily === modelFamily;
  });
  return pickMostConstrainedWindow(genericMatches);
}

export interface ExhaustedModelWindow {
  providerId: string;
  displayName: string;
  window: QuotaWindow;
}

export function collectExhaustedModelWindows(
  quotas: Record<string, ProviderQuotaStatus>
): ExhaustedModelWindow[] {
  const hits: ExhaustedModelWindow[] = [];
  for (const status of Object.values(quotas)) {
    if (!status?.isAvailable || !status.isAuth) continue;
    for (const win of status.windows ?? []) {
      if (isWindowExhausted(win)) {
        hits.push({
          providerId: status.providerId,
          displayName: status.displayName || status.providerId,
          window: win,
        });
      }
    }
  }
  return hits;
}

export const QUOTA_ALERTS_STORAGE_KEY = 'kite_quota_alerted_state_v1';

export interface PersistedQuotaAlertState {
  windows: string[];
  runtimes: Record<string, number | null>;
}

const RUNTIME_DURATION_RE =
  /\b(?:\d+\s*(?:days?|hrs?|hours?|mins?|minutes?|secs?|seconds?)\b|\d+d(?:\s*\d+h)?|\d+h(?:\s*\d+m)?(?:\s*\d+s)?|\d+m(?:\s*\d+s)?|\d+s)\b/gi;
const RUNTIME_ISO_TS_RE =
  /\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?/gi;

export function quotaAlertWindowKey(
  providerId: string | null | undefined,
  windowName: string
): string {
  const canon = canonicalQuotaProviderId(providerId) || (providerId || '').trim().toLowerCase();
  return `${canon}|${windowName.trim()}`;
}

export function normalizeUsageLimitMessage(message: string | null | undefined): string {
  return (message || '')
    .toLowerCase()
    .replace(RUNTIME_ISO_TS_RE, '<ts>')
    .replace(RUNTIME_DURATION_RE, '<duration>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function runtimeLimitAlertKey(
  providerId: string | null | undefined,
  message?: string | null
): string {
  const canon = canonicalQuotaProviderId(providerId) || 'provider';
  return `runtime|${canon}|${normalizeUsageLimitMessage(message)}`;
}

function resolveAlertStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readQuotaAlertedState(
  nowMs = Date.now(),
  storage?: Storage | null
): PersistedQuotaAlertState {
  const store = resolveAlertStorage(storage);
  if (!store) return { windows: [], runtimes: {} };
  try {
    const raw = store.getItem(QUOTA_ALERTS_STORAGE_KEY);
    if (!raw) return { windows: [], runtimes: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedQuotaAlertState> | null;
    const windows = Array.isArray(parsed?.windows)
      ? Array.from(
          new Set(parsed.windows.filter((k): k is string => typeof k === 'string' && k.length > 0))
        )
      : [];
    const runtimes: Record<string, number | null> = {};
    if (parsed?.runtimes && typeof parsed.runtimes === 'object') {
      for (const [k, exp] of Object.entries(parsed.runtimes)) {
        if (!k) continue;
        if (typeof exp === 'number' && Number.isFinite(exp)) {
          if (exp > nowMs) {
            runtimes[k] = exp;
          }
        } else if (exp === null) {
          runtimes[k] = null;
        }
      }
    }
    return { windows, runtimes };
  } catch {
    return { windows: [], runtimes: {} };
  }
}

function writeQuotaAlertedState(
  state: PersistedQuotaAlertState,
  storage?: Storage | null
): void {
  const store = resolveAlertStorage(storage);
  if (!store) return;
  try {
    store.setItem(QUOTA_ALERTS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota/security errors
  }
}

export function tryArmQuotaWindowAlert(
  providerId: string | null | undefined,
  windowName: string,
  nowMs = Date.now(),
  storage?: Storage | null
): boolean {
  const key = quotaAlertWindowKey(providerId, windowName);
  const state = readQuotaAlertedState(nowMs, storage);
  if (state.windows.includes(key)) {
    return false;
  }
  state.windows.push(key);
  writeQuotaAlertedState(state, storage);
  return true;
}

export function tryArmRuntimeUsageLimitAlert(
  providerId: string | null | undefined,
  message?: string | null,
  resetAtUnixMs?: number | null,
  nowMs = Date.now(),
  storage?: Storage | null
): boolean {
  const key = runtimeLimitAlertKey(providerId, message);
  const state = readQuotaAlertedState(nowMs, storage);
  if (Object.prototype.hasOwnProperty.call(state.runtimes, key)) {
    return false;
  }
  const expiresAt =
    typeof resetAtUnixMs === 'number' && Number.isFinite(resetAtUnixMs) && resetAtUnixMs > nowMs
      ? resetAtUnixMs
      : null;
  state.runtimes[key] = expiresAt;
  writeQuotaAlertedState(state, storage);
  return true;
}

/**
 * Collects window alert keys and provider IDs whose current usable quota status
 * explicitly shows recovery (`> 0%` and not exhausted). Windows absent from the
 * payload (such as during a fallback probe) are omitted so they stay armed.
 */
export function collectRecoveredQuotaStatus(
  quotas: Record<string, ProviderQuotaStatus>
): { recoveredWindowKeys: Set<string>; healthyProviders: Set<string> } {
  const recoveredWindowKeys = new Set<string>();
  const healthyProviders = new Set<string>();

  for (const [provKey, status] of Object.entries(quotas)) {
    if (!status?.isAvailable || !status.isAuth || status.error) continue;
    const canon = canonicalQuotaProviderId(status.providerId || provKey) || provKey;
    const windows = status.windows ?? [];
    if (windows.length === 0) {
      if (status.primaryRemainingPercent > 0) {
        recoveredWindowKeys.add(
          quotaAlertWindowKey(canon, status.displayName || canon || 'Quota')
        );
        healthyProviders.add(canon);
      }
      continue;
    }

    let anyExhausted = false;
    for (const win of windows) {
      if (isWindowExhausted(win)) {
        anyExhausted = true;
      } else {
        recoveredWindowKeys.add(quotaAlertWindowKey(canon, win.name));
      }
    }
    if (!anyExhausted) {
      healthyProviders.add(canon);
    }
  }

  return { recoveredWindowKeys, healthyProviders };
}

/**
 * Clears persisted armed keys only when an exact window is observed recovered
 * (`> 0%` and `!isExhausted`) in usable quota data. Missing windows (e.g.
 * fallback probes) stay armed so transient probe changes never re-trigger toasts.
 */
export function disarmRecoveredQuotaAlerts(
  quotas: Record<string, ProviderQuotaStatus>,
  nowMs = Date.now(),
  storage?: Storage | null
): Set<string> {
  const { recoveredWindowKeys, healthyProviders } = collectRecoveredQuotaStatus(quotas);
  const state = readQuotaAlertedState(nowMs, storage);
  if (state.windows.length === 0 && Object.keys(state.runtimes).length === 0) {
    return recoveredWindowKeys;
  }

  let changed = false;
  const nextWindows = state.windows.filter((key) => {
    if (recoveredWindowKeys.has(key)) {
      changed = true;
      return false;
    }
    return true;
  });

  const nextRuntimes: Record<string, number | null> = {};
  for (const [key, exp] of Object.entries(state.runtimes)) {
    const parts = key.split('|');
    const prov = parts[1] || '';
    if (prov && healthyProviders.has(prov)) {
      changed = true;
      continue;
    }
    nextRuntimes[key] = exp;
  }

  if (changed) {
    writeQuotaAlertedState({ windows: nextWindows, runtimes: nextRuntimes }, storage);
  }
  return recoveredWindowKeys;
}
