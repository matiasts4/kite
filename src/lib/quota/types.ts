import {
  getProviderDescriptors,
  getSettingsConfigurableProviderIds,
  subscribeProviderRegistry,
} from '../providers/providerRegistry';

export interface QuotaWindow {
  name: string;
  usagePercent: number;
  remainingFraction: number;
  resetsAt: string | null;
  timeUntilResetMs: number | null;
  isExhausted: boolean;
}

export interface ProviderQuotaStatus {
  providerId: string;
  displayName: string;
  isAvailable: boolean;
  isAuth: boolean;
  primaryUsagePercent: number;
  primaryRemainingPercent: number;
  primaryResetAt: string | null;
  timeUntilResetMs: number | null;
  windows: QuotaWindow[];
  metadata?: Record<string, any>;
  lastUpdatedMs: number;
  error?: string | null;
}

export const PROVIDERS = {
  ANTIGRAVITY: 'antigravity',
  QODER: 'qoder',
  CLAUDE: 'claude',
  CODEX: 'codex',
  OPENCODE: 'opencode',
  GROK: 'grok',
  GEMINI: 'gemini',
  CURSOR: 'cursor',
  DROID: 'droid',
  COPILOT: 'copilot',
  DEEPSEEK: 'deepseek',
  KIMI: 'kimi',
  VERCEL: 'vercel',
  CLOUDFLARE: 'cloudflare',
} as const;

export type ProviderId = (typeof PROVIDERS)[keyof typeof PROVIDERS];

export const PROVIDER_LABELS: Record<string, string> = {};
export const SHORT_PROVIDER_LABELS: Record<string, string> = {};
export const PROVIDER_ICONS: Record<string, string> = {};
export const ALL_SUPPORTED_PROVIDERS: string[] = [];

function syncProviderMapsFromRegistry(): void {
  const descriptors = getProviderDescriptors();
  const configurableIds = getSettingsConfigurableProviderIds();

  for (const key of Object.keys(PROVIDER_LABELS)) delete PROVIDER_LABELS[key];
  for (const key of Object.keys(SHORT_PROVIDER_LABELS)) delete SHORT_PROVIDER_LABELS[key];
  for (const key of Object.keys(PROVIDER_ICONS)) delete PROVIDER_ICONS[key];

  for (const desc of descriptors) {
    PROVIDER_LABELS[desc.id] = desc.displayName;
    SHORT_PROVIDER_LABELS[desc.id] = desc.shortLabel;
    if (desc.logoAsset) {
      PROVIDER_ICONS[desc.id] = desc.logoAsset;
    }
  }

  ALL_SUPPORTED_PROVIDERS.splice(0, ALL_SUPPORTED_PROVIDERS.length, ...configurableIds);
}

syncProviderMapsFromRegistry();
subscribeProviderRegistry(syncProviderMapsFromRegistry);

export interface QuotaPreferences {
  enabled: boolean;
  pinnedProvider: string | null;
  autoDetectActive: boolean;
  providerOrder: string[];
  enabledProviders: string[];
  /** Providers explicitly hidden from the bottom status bar strip. */
  statusBarHiddenProviders?: string[];
  displayMode: 'percent_remaining' | 'percent_used' | 'compact';
  /**
   * 1 = legacy install where every supported provider was enabled implicitly.
   * 2 = explicit onboarding: only providers the user added are enabled.
   */
  setupVersion?: number;
}

export const QUOTA_SETUP_VERSION = 2;

export const DEFAULT_QUOTA_PREFERENCES: QuotaPreferences = {
  enabled: true,
  pinnedProvider: null,
  autoDetectActive: true,
  providerOrder: [...ALL_SUPPORTED_PROVIDERS],
  enabledProviders: [],
  displayMode: 'percent_remaining',
  setupVersion: QUOTA_SETUP_VERSION,
};

/** Keeps only supported provider ids, preserving the given order. */
export function normalizeProviderIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const supported = getSettingsConfigurableProviderIds();
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !supported.includes(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** Full catalog order: stored order first, then any provider missing from it. */
export function normalizeProviderOrder(order: unknown): string[] {
  const supported = getSettingsConfigurableProviderIds();
  const known = normalizeProviderIds(order);
  const missing = supported.filter((id) => !known.includes(id));
  return [...known, ...missing];
}

/** Providers the user explicitly added, in the order their tabs should appear. */
export function resolveEnabledProviderIds(
  prefs: Pick<QuotaPreferences, 'enabledProviders' | 'providerOrder'>
): string[] {
  const enabled = new Set(normalizeProviderIds(prefs.enabledProviders));
  if (enabled.size === 0) return [];
  return normalizeProviderOrder(prefs.providerOrder).filter((id) => enabled.has(id));
}
