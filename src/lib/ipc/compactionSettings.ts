import { invokeFlatCommand, isTauriEnvironment } from './core';

export const COMPACTION_SETTINGS_CHANGED_EVENT = 'kite:compaction-settings-changed';
export const DEFAULT_AUTO_COMPACTION_THRESHOLD_TOKENS = 200_000;
export const DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT = 80;

export interface CompactionSettings {
  autoCompactionEnabled: boolean;
  autoCompactionThresholdTokens: number;
  autoCompactionThresholdPercent: number;
  idleCompactionEnabled: boolean;
  backgroundCompactionEnabled: boolean;
  idleCompactionThresholdTokens?: number;
  idleCompactionMinutes?: number;
}

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
  autoCompactionEnabled: true,
  autoCompactionThresholdTokens: DEFAULT_AUTO_COMPACTION_THRESHOLD_TOKENS,
  autoCompactionThresholdPercent: DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT,
  idleCompactionEnabled: false,
  backgroundCompactionEnabled: false,
  idleCompactionThresholdTokens: 120_000,
  idleCompactionMinutes: 15,
};

let cachedSettings: CompactionSettings = { ...DEFAULT_COMPACTION_SETTINGS };

function normalizeCompactionSettings(
  raw: Partial<CompactionSettings> | null | undefined
): CompactionSettings {
  const autoTokens =
    typeof raw?.autoCompactionThresholdTokens === 'number' &&
    Number.isFinite(raw.autoCompactionThresholdTokens) &&
    raw.autoCompactionThresholdTokens >= 0
      ? Math.round(raw.autoCompactionThresholdTokens)
      : DEFAULT_AUTO_COMPACTION_THRESHOLD_TOKENS;
  const autoPct =
    typeof raw?.autoCompactionThresholdPercent === 'number' &&
    Number.isFinite(raw.autoCompactionThresholdPercent)
      ? Math.max(40, Math.min(95, Math.round(raw.autoCompactionThresholdPercent)))
      : DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT;
  return {
    autoCompactionEnabled:
      typeof raw?.autoCompactionEnabled === 'boolean' ? raw.autoCompactionEnabled : true,
    autoCompactionThresholdTokens: autoTokens,
    autoCompactionThresholdPercent: autoPct,
    idleCompactionEnabled: Boolean(raw?.idleCompactionEnabled),
    backgroundCompactionEnabled: Boolean(raw?.backgroundCompactionEnabled),
    ...(typeof raw?.idleCompactionThresholdTokens === 'number'
      ? { idleCompactionThresholdTokens: raw.idleCompactionThresholdTokens }
      : {}),
    ...(typeof raw?.idleCompactionMinutes === 'number'
      ? { idleCompactionMinutes: raw.idleCompactionMinutes }
      : {}),
  };
}

export function getCachedCompactionSettings(): CompactionSettings {
  return cachedSettings;
}

/**
 * Computes the effective post-turn auto-compaction token ceiling for a model context window:
 * `min(thresholdTokens, floor(window * pct / 100))` when a token ceiling is set, or
 * `floor(window * pct / 100)` when `thresholdTokens === 0` (window-percentage-only mode).
 * Returns `0` when auto-compaction is disabled or window size is unknown.
 */
export function computeAutoCompactThresholdTokens(
  windowTokens: number,
  settings: Pick<
    CompactionSettings,
    'autoCompactionEnabled' | 'autoCompactionThresholdTokens' | 'autoCompactionThresholdPercent'
  > | null | undefined
): number {
  if (!settings?.autoCompactionEnabled || !Number.isFinite(windowTokens) || windowTokens <= 0) {
    return 0;
  }
  const pct = Math.max(
    40,
    Math.min(95, Math.round(settings.autoCompactionThresholdPercent || DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT))
  );
  const pctLimit = Math.floor((windowTokens * pct) / 100);
  if (pctLimit <= 0) return 0;
  const cap =
    typeof settings.autoCompactionThresholdTokens === 'number' &&
    Number.isFinite(settings.autoCompactionThresholdTokens) &&
    settings.autoCompactionThresholdTokens > 0
      ? Math.round(settings.autoCompactionThresholdTokens)
      : 0;
  return cap > 0 ? Math.min(cap, pctLimit) : pctLimit;
}

export async function getCompactionSettings(): Promise<CompactionSettings> {
  if (!isTauriEnvironment()) {
    return { ...cachedSettings };
  }
  try {
    const result = await invokeFlatCommand<Partial<CompactionSettings>>(
      'get_compaction_settings',
      {}
    );
    cachedSettings = normalizeCompactionSettings(result);
    return cachedSettings;
  } catch {
    return { ...cachedSettings };
  }
}

export async function setCompactionSettings(
  patch: Partial<CompactionSettings>
): Promise<CompactionSettings> {
  const result = await invokeFlatCommand<Partial<CompactionSettings>>(
    'set_compaction_settings',
    { ...patch }
  );
  cachedSettings = normalizeCompactionSettings({ ...cachedSettings, ...patch, ...result });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<CompactionSettings>(COMPACTION_SETTINGS_CHANGED_EVENT, {
        detail: cachedSettings,
      })
    );
  }
  return cachedSettings;
}
