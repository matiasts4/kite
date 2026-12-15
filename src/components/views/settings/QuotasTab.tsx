import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './quotas-tab.css';
import { SettingsMasterDetail } from './SettingsMasterDetail';
import { AccountVault, MULTI_ACCOUNT_PROVIDERS } from './AccountVault';
import { BrandLogo } from '../../ui/BrandLogo';
import { AddProviderModal } from '../../quota/AddProviderModal';
import { AccountSwitcherModal } from '../../quota/AccountSwitcherModal';
import { useSettingsNavigation } from './settingsNavigation';
import { ProviderConnectionPanel } from '../../quota/ProviderConnectionPanel';
import { type ProviderCategory } from '../../../lib/ipc/providers';
import {
  getProviderDescriptor,
  getProvidersByCategory,
  getQuotaProviderIds,
  useProviderRegistry,
} from '../../../lib/providers/providerRegistry';
import {
  ALL_SUPPORTED_PROVIDERS,
  PROVIDER_LABELS,
  type ProviderQuotaStatus,
  type QuotaPreferences,
  resolveEnabledProviderIds,
} from '../../../lib/quota/types';
import {
  QUOTA_PREFS_CHANGED_EVENT,
  isVerifiedQuotaEndpoint,
  listQuotaConnections,
  readQuotaPreferences,
  saveQuotaPreferences,
  subscriptionQuotaManager,
} from '../../../lib/quota/quotaManager';
import { diagnoseProvider, getQuotaRefreshNotice } from '../../../lib/quota/providerState';
import { useAccountVault } from '../../../lib/accounts/useAccountVault';
import { resolveLiveAccountEmail } from '../../../lib/accounts/accountVaultStore';
import {
  listDetectedCliAccounts,
  type ConnectionSummary,
  type DetectedCliAccount,
  type CredentialStatusItem,
} from '../../../lib/ipc';
import { getActiveAgentTerminals, type ActiveAgentTerminal } from '../../../lib/terminalRegistry';
import {
  detectAllProviderSessions,
  getAutoEnableSuggestedProviders,
} from '../../../lib/quota/sessionDetection';
import {
  fetchVaultCredentials,
  getProviderConnectionMeta,
} from '../../../lib/quota/connectionMethods';
import { SETTINGS_PROVIDER_STORAGE_KEY } from '../../../lib/settingsNav';
import { useAgentUpdates } from '../../../lib/agentUpdates';
import { StarIcon, ChevronDownIcon, ChevronUpIcon } from './icons';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

const toneFor = (pct: number) => (pct >= 45 ? 'ok' : pct >= 20 ? 'warn' : 'low');

function formatReset(ms?: number | null, resetAt?: string | null, locale?: AppLocale): string | null {
  if (ms && ms > 0) {
    const mins = Math.round(ms / 60000);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0
      ? translate(settingsRuntimeMessages, 'quotasResetsInHoursMins', { h, m }, locale)
      : translate(settingsRuntimeMessages, 'quotasResetsInMins', { m }, locale);
  }
  if (resetAt) {
    try {
      const d = new Date(resetAt);
      if (!isNaN(d.getTime())) {
        const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return translate(settingsRuntimeMessages, 'quotasResetsAtTime', { time }, locale);
      }
    } catch {
      /* fallback */
    }
    return translate(settingsRuntimeMessages, 'quotasResetsRaw', { resetAt }, locale);
  }
  return null;
}

const Switch: React.FC<{ checked: boolean; label: string; onChange: () => void }> = ({
  checked,
  label,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    className="ui-switch"
    aria-checked={checked}
    aria-label={label}
    onClick={onChange}
  >
    <span aria-hidden="true" className="ui-switch__knob" />
  </button>
);

const QUOTAS_TAB_SWR_KEY = 'kite_quotas_tab_swr_v1';

interface QuotasTabSwrCache {
  cliAccounts?: DetectedCliAccount[];
  verifiedConnections?: ConnectionSummary[];
  vaultCredentials?: Record<string, CredentialStatusItem>;
}

function readQuotasTabSwrCache(): QuotasTabSwrCache {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(QUOTAS_TAB_SWR_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function patchQuotasTabSwrCache(patch: Partial<QuotasTabSwrCache>): void {
  if (typeof window === 'undefined') return;
  try {
    const next = { ...readQuotasTabSwrCache(), ...patch };
    const serialized = JSON.stringify(next);
    if (localStorage.getItem(QUOTAS_TAB_SWR_KEY) !== serialized) {
      localStorage.setItem(QUOTAS_TAB_SWR_KEY, serialized);
    }
  } catch {
    /* ignore storage errors */
  }
}

export const QuotasTab: React.FC = () => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const { descriptors } = useProviderRegistry();
  const [swrInitial] = useState<QuotasTabSwrCache>(() => readQuotasTabSwrCache());
  const displayModes = useMemo<{ id: QuotaPreferences['displayMode']; label: string }[]>(
    () => [
      { id: 'percent_remaining', label: t('quotasDisplayPercentRemaining') },
      { id: 'percent_used', label: t('quotasDisplayPercentUsed') },
      { id: 'compact', label: t('quotasDisplayCompact') },
    ],
    [t]
  );
  const [prefs, setPrefs] = useState<QuotaPreferences>(() => readQuotaPreferences());
  const { summary: updatesSummary, isEngineTracked } = useAgentUpdates();
  const [quotas, setQuotas] = useState<Record<string, ProviderQuotaStatus>>(() =>
    typeof subscriptionQuotaManager?.getAllQuotas === 'function'
      ? subscriptionQuotaManager.getAllQuotas()
      : {}
  );
  const [cliAccounts, setCliAccounts] = useState<DetectedCliAccount[]>(
    () => swrInitial.cliAccounts ?? []
  );
  const [activeTerminals, setActiveTerminals] = useState<ActiveAgentTerminal[]>(() => {
    try {
      return getActiveAgentTerminals();
    } catch {
      return [];
    }
  });
  const [expandedWindows, setExpandedWindows] = useState<Record<string, boolean>>({});
  const [refreshing, setRefreshing] = useState(false);
  const settingsNav = useSettingsNavigation();
  const [localAddProviderOpen, setLocalAddProviderOpen] = useState(false);
  const [localSwitcherProvider, setLocalSwitcherProvider] = useState<{ id: string; label: string } | null>(null);

  const addProviderOpen = settingsNav.isInSettings
    ? settingsNav.activeSubviewKey === 'add-provider'
    : localAddProviderOpen;

  const switcherProvider: { id: string; label: string } | null = settingsNav.isInSettings
    ? settingsNav.activeSubviewKey?.startsWith('account-switcher:')
      ? (() => {
          const id = settingsNav.activeSubviewKey.slice('account-switcher:'.length);
          return { id, label: PROVIDER_LABELS[id] || id };
        })()
      : null
    : localSwitcherProvider;
  const [verifiedConnections, setVerifiedConnections] = useState<ConnectionSummary[]>(
    () => swrInitial.verifiedConnections ?? []
  );
  const [vaultCredentials, setVaultCredentials] = useState<Record<string, CredentialStatusItem>>(
    () => swrInitial.vaultCredentials ?? {}
  );
  const prewarmedProvidersRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshCredentials = useCallback(async () => {
    try {
      const creds = await fetchVaultCredentials();
      patchQuotasTabSwrCache({ vaultCredentials: creds });
      if (mountedRef.current) setVaultCredentials(creds);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshCliAccounts = useCallback(async () => {
    try {
      const accounts = await listDetectedCliAccounts();
      patchQuotasTabSwrCache({ cliAccounts: accounts });
      if (mountedRef.current) setCliAccounts(accounts);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    void refreshCredentials();
    void refreshCliAccounts();
    let cancelled = false;
    void listQuotaConnections().then((connections) => {
      patchQuotasTabSwrCache({ verifiedConnections: connections });
      if (!cancelled) setVerifiedConnections(connections);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshCredentials, refreshCliAccounts]);

  useEffect(() => {
    if (typeof subscriptionQuotaManager?.subscribe !== 'function') return;
    return subscriptionQuotaManager.subscribe((data) => setQuotas(data));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let scheduled = false;
    const onAccountsChanged = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (cancelled) return;
        void refreshCliAccounts();
        void refreshCredentials();
      });
    };
    window.addEventListener('kite:accounts-changed', onAccountsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:accounts-changed', onAccountsChanged);
    };
  }, [refreshCliAccounts, refreshCredentials]);

  useEffect(() => {
    const handleTerminalUpdate = () => {
      try {
        setActiveTerminals(getActiveAgentTerminals());
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('kite:terminal-agent-update', handleTerminalUpdate);
    return () => window.removeEventListener('kite:terminal-agent-update', handleTerminalUpdate);
  }, []);

  useEffect(() => {
    const handler = (e: any) => {
      if (e?.detail) setPrefs(e.detail);
    };
    window.addEventListener(QUOTA_PREFS_CHANGED_EVENT, handler);
    return () => window.removeEventListener(QUOTA_PREFS_CHANGED_EVENT, handler);
  }, []);

  const detectedSessions = useMemo(
    () =>
      detectAllProviderSessions(
        cliAccounts,
        activeTerminals,
        quotas,
        Object.values(vaultCredentials)
      ),
    [cliAccounts, activeTerminals, quotas, vaultCredentials]
  );

  // Auto-seed detected sessions if the user has never configured providers yet
  useEffect(() => {
    if (prefs.enabledProviders && prefs.enabledProviders.length > 0) return;
    const suggested = getAutoEnableSuggestedProviders(detectedSessions);
    if (suggested.length > 0) {
      saveQuotaPreferences({ enabledProviders: suggested });
      setSelectedProviderId((prev) => prev ?? suggested[0]);
    }
  }, [detectedSessions, prefs.enabledProviders]);

  const enabledIds = useMemo(() => resolveEnabledProviderIds(prefs), [prefs]);
  const quotaCapableSet = useMemo(() => new Set(getQuotaProviderIds()), [descriptors]);
  const quotaEnabledIds = useMemo(
    () => enabledIds.filter((id) => quotaCapableSet.has(id)),
    [enabledIds, quotaCapableSet],
  );
  const sidebarCategoryGroups = useMemo(() => {
    const grouped = getProvidersByCategory(enabledIds);
    const order: ProviderCategory[] = ['cli_agent', 'api_inference', 'infra', 'speech_media'];
    return order
      .map((category) => ({ category, ids: grouped[category].map((d) => d.id) }))
      .filter((g) => g.ids.length > 0);
  }, [enabledIds, descriptors]);

  const prewarmTargetIds = useMemo(() => {
    const targets = new Set<string>(enabledIds);
    for (const providerId of ALL_SUPPORTED_PROVIDERS) {
      const meta = getProviderConnectionMeta(providerId);
      const credKey = meta?.apiKeyProviderKey ?? providerId;
      if (vaultCredentials[credKey]?.isConfigured) {
        targets.add(providerId);
      }
    }
    return Array.from(targets);
  }, [enabledIds, vaultCredentials]);

  useEffect(() => {
    // Prewarm only enabled/configured providers instead of probing all 12 supported providers
    const missing = prewarmTargetIds.filter((id) => !prewarmedProvidersRef.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) {
      prewarmedProvidersRef.current.add(id);
    }
    void subscriptionQuotaManager.fetchAll(false, missing).catch(() => undefined);
  }, [prewarmTargetIds]);

  const fullOrder = useMemo(() => {
    const order = prefs.providerOrder?.length ? prefs.providerOrder : ALL_SUPPORTED_PROVIDERS;
    const known = order.filter((id) => ALL_SUPPORTED_PROVIDERS.includes(id));
    const missing = ALL_SUPPORTED_PROVIDERS.filter((id) => !known.includes(id));
    return [...known, ...missing];
  }, [prefs.providerOrder]);

  const enabledIdSet = useMemo(() => new Set(enabledIds), [enabledIds]);

  const availableProviders = useMemo(
    () => fullOrder.filter((id) => !enabledIdSet.has(id)),
    [fullOrder, enabledIdSet]
  );

  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(() => {
    try {
      const stored = localStorage.getItem(SETTINGS_PROVIDER_STORAGE_KEY);
      if (stored && enabledIds.includes(stored)) return stored;
    } catch {
      /* ignore */
    }
    return enabledIds[0] ?? null;
  });

  useEffect(() => {
    if (!selectedProviderId || !enabledIds.includes(selectedProviderId)) {
      setSelectedProviderId(enabledIds[0] ?? null);
    }
  }, [enabledIds, selectedProviderId]);

  const handleSelectProvider = (id: string) => {
    setSelectedProviderId(id);
    try {
      localStorage.setItem(SETTINGS_PROVIDER_STORAGE_KEY, id);
    } catch {
      /* ignore */
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      await subscriptionQuotaManager.fetchAll(true);
      await refreshCliAccounts();
    } finally {
      setRefreshing(false);
    }
  };

  const removeProvider = (id: string) => {
    const next = enabledIds.filter((providerId) => providerId !== id);
    saveQuotaPreferences({
      enabledProviders: next,
      pinnedProvider: prefs.pinnedProvider === id ? null : prefs.pinnedProvider,
    });
  };

  const togglePin = (id: string) => {
    saveQuotaPreferences({ pinnedProvider: prefs.pinnedProvider === id ? null : id });
  };

  const moveProvider = (id: string, direction: 'up' | 'down') => {
    const index = enabledIds.indexOf(id);
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (index === -1 || targetIndex < 0 || targetIndex >= enabledIds.length) return;

    const targetId = enabledIds[targetIndex];
    const order = [...fullOrder];
    const from = order.indexOf(id);
    const to = order.indexOf(targetId);
    if (from === -1 || to === -1) return;
    [order[from], order[to]] = [order[to], order[from]];
    saveQuotaPreferences({ providerOrder: order });
  };

  const openAddProvider = () => {
    if (settingsNav.isInSettings) {
      settingsNav.pushSubview('add-provider', t('quotasAddProvider'));
    } else {
      setLocalAddProviderOpen(true);
    }
  };

  const openSwitcherProvider = (id: string, label: string) => {
    if (settingsNav.isInSettings) {
      settingsNav.pushSubview(`account-switcher:${id}`, label);
    } else {
      setLocalSwitcherProvider({ id, label });
    }
  };

  const handleConfirmAddProviders = (ids: string[]) => {
    if (ids.length === 0) return;
    const next = [...enabledIds];
    for (const id of ids) {
      if (!next.includes(id)) next.push(id);
    }
    saveQuotaPreferences({ enabledProviders: next });
    if (ids[0]) {
      handleSelectProvider(ids[0]);
    }
  };

  const activeProvider = selectedProviderId ? selectedProviderId : null;
  const handleCredentialChanged = async () => {
    await refreshCredentials();
    const targets = activeProvider ? [activeProvider] : undefined;
    void subscriptionQuotaManager.fetchAll(true, targets);
  };
  const selectedVault = useAccountVault(activeProvider || 'antigravity', { autoLoad: false });
  const vaultLiveEmail = selectedVault.hasLoadedOnce
    ? resolveLiveAccountEmail(selectedVault)
    : null;
  const activeQuota = activeProvider ? quotas[activeProvider] : undefined;
  const activeSession = activeProvider ? detectedSessions[activeProvider] : undefined;
  const activeDiag = diagnoseProvider(activeQuota);
  const activeDescriptor = activeProvider ? getProviderDescriptor(activeProvider) : undefined;
  const activeIndex = activeProvider ? enabledIds.indexOf(activeProvider) : -1;
  const activePinned = activeProvider ? prefs.pinnedProvider === activeProvider : false;
  const activePct =
    activeDiag.state === 'ok' && activeQuota
      ? Math.round(activeQuota.primaryRemainingPercent ?? 0)
      : null;

  return (
    <>
      {/* ── 1. TOP SECTION: PROVIDERS (T3 Code-inspired Master-Detail) ─────── */}
      <section className="settings-group">
        <div className="qt-group-head">
          <div>
            <h2 className="settings-group__title">{t('quotasProvidersTitle')}</h2>
            <p className="qt-lead" style={{ margin: '3px 0 0' }}>
              {t('quotasProvidersLead')}
            </p>
          </div>
          <div className="qt-group-head__actions">
            <button
              type="button"
              className="qt-button"
              disabled={refreshing || enabledIds.length === 0}
              onClick={refresh}
            >
              {refreshing ? t('commonRefreshing') : t('commonRefresh')}
            </button>
            <button
              type="button"
              className="qt-button qt-button--primary"
              onClick={openAddProvider}
            >
              {t('quotasAddProviderPlus')}
            </button>
          </div>
        </div>

        {enabledIds.length === 0 ? (
          <div className="qt-empty" style={{ margin: '14px 0' }}>
            <span
              style={{
                width: '40px',
                height: '40px',
                borderRadius: '50%',
                background: 'var(--chip-fill)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent)',
                marginBottom: '4px',
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </span>
            <strong>{t('quotasEmptyProvidersTitle')}</strong>
            <span>{t('quotasEmptyProvidersDesc')}</span>
            <button
              type="button"
              className="qt-button qt-button--primary"
              onClick={openAddProvider}
              style={{ marginTop: '8px' }}
            >
              {t('quotasAddProviderPlus')}
            </button>
          </div>
        ) : (
          <SettingsMasterDetail
            label={t('quotasConnectedProvidersLabel')}
            detailKey={activeProvider ?? 'none'}
            style={{ marginTop: '12px' }}
            sidebar={
              <>
              <div className="qt-providers-sidebar__scroll">
                {sidebarCategoryGroups.map((group) => {
                  const categoryLabel =
                    group.category === 'cli_agent'
                      ? t('quotasCategoryCliAgent')
                      : group.category === 'api_inference'
                        ? t('quotasCategoryApiInference')
                        : group.category === 'infra'
                          ? t('quotasCategoryInfra')
                          : t('quotasCategorySpeechMedia');

                  return (
                    <React.Fragment key={group.category}>
                      {sidebarCategoryGroups.length > 1 ? (
                        <div className="qt-providers-sidebar__category">{categoryLabel}</div>
                      ) : null}
                      {group.ids.map((id) => {
                        const q = quotas[id];
                        const s = detectedSessions[id];
                        const diag = diagnoseProvider(q);
                        const isSelected = selectedProviderId === id;
                        const isPinned = prefs.pinnedProvider === id;
                        const pct = diag.state === 'ok' && q ? Math.round(q.primaryRemainingPercent ?? 0) : null;

                        return (
                          <button
                            key={id}
                            type="button"
                            className="qt-providers-sidebar__item"
                            data-selected={isSelected ? '' : undefined}
                            onClick={() => handleSelectProvider(id)}
                          >
                            <BrandLogo engine={id} size={18} />
                            <span className="qt-providers-sidebar__name">
                              {PROVIDER_LABELS[id] || id}
                            </span>
                            {isPinned ? (
                              <span
                                title={t('quotasPinnedTopBarTitle')}
                                style={{ color: 'var(--accent)', display: 'inline-flex', alignItems: 'center' }}
                              >
                                <StarIcon size={12} filled />
                              </span>
                            ) : null}
                            {(isEngineTracked ? isEngineTracked(id) : true) &&
                            updatesSummary?.advisories[id]?.state === 'outdated' ? (
                              <span
                                className="qt-chip"
                                data-tone="warn"
                                title={t('quotasVersionAvailableTitle', {
                                  version: updatesSummary.advisories[id].latestVersion ?? '',
                                })}
                                style={{ padding: '0 4px', fontSize: '9px', height: '15px' }}
                              >
                                {t('quotasUpdateChip')}
                              </span>
                            ) : null}
                            {pct !== null ? (
                              <span className="qt-provider__pct" data-tone={toneFor(pct)}>
                                {pct}%
                              </span>
                            ) : (
                              <span
                                className="qt-chip"
                                data-tone={
                                  s?.statusTone ??
                                  (diag.state === 'ok' || diag.state === 'detected'
                                    ? 'ok'
                                    : diag.state === 'not_installed'
                                    ? 'idle'
                                    : 'warn')
                                }
                                style={{ padding: '0 5px', fontSize: '9.5px', height: '16px' }}
                              >
                                {s?.sessionType === 'terminal_agent'
                                  ? 'Term'
                                  : s?.sessionType === 'cli_authenticated'
                                  ? 'CLI'
                                  : diag.state === 'ok' || diag.state === 'detected'
                                  ? 'OK'
                                  : diag.state === 'not_installed'
                                  ? 'Login'
                                  : '!'}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </div>

              {/* Exact T3 Code location: "+ Add provider" at the bottom of the list */}
              <button
                type="button"
                className="qt-add-provider-trigger"
                onClick={openAddProvider}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>{t('quotasAddProvider')}</span>
              </button>
              </>
            }
            detail={activeProvider ? (
                <>
                  <div className="qt-providers-detail__header">
                    <div className="qt-providers-detail__brand">
                      <div className="qt-providers-detail__icon-box">
                        <BrandLogo engine={activeProvider} size={30} />
                      </div>
                      <div className="qt-providers-detail__title-col">
                        <h3>
                          <span>{activeDescriptor?.displayName || PROVIDER_LABELS[activeProvider] || activeProvider}</span>
                          {activeDescriptor ? (
                            <span className="qt-chip" data-tone="idle">
                              {activeDescriptor.category === 'cli_agent'
                                ? t('quotasCategoryCliAgent')
                                : activeDescriptor.category === 'api_inference'
                                  ? t('quotasCategoryApiInference')
                                  : activeDescriptor.category === 'infra'
                                    ? t('quotasCategoryInfra')
                                    : t('quotasCategorySpeechMedia')}
                            </span>
                          ) : null}
                          {activePinned ? (
                            <span className="qt-chip" data-tone="ok">{t('quotasInTopBarChip')}</span>
                          ) : null}
                          {activePct !== null ? (
                            <span className="qt-chip" data-tone={toneFor(activePct)}>
                              {t('quotasPercentAvailable', { pct: activePct })}
                            </span>
                          ) : null}
                        </h3>
                        <div className="qt-providers-detail__vendor">
                          {activeDescriptor?.vendor ? `${activeDescriptor.vendor} · ` : ''}
                          {activeDescriptor?.defaultSourceHint || t('quotasProviderFallbackTitle')}
                        </div>
                      </div>
                    </div>

                    <div className="qt-providers-detail__actions">
                      <button
                        type="button"
                        className="qt-button"
                        data-active={activePinned ? '' : undefined}
                        onClick={() => togglePin(activeProvider)}
                        title={activePinned ? t('quotasUnpinTitle') : t('quotasPinTitle')}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                      >
                        <StarIcon size={13} filled={Boolean(activePinned)} />
                        <span>{activePinned ? t('quotasPinnedLabel') : t('quotasPinLabel')}</span>
                      </button>

                      <button
                        type="button"
                        className="qt-icon-button"
                        title={t('quotasMoveUpTitle')}
                        disabled={activeIndex === 0}
                        onClick={() => moveProvider(activeProvider, 'up')}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="6 15 12 9 18 15" />
                        </svg>
                      </button>

                      <button
                        type="button"
                        className="qt-icon-button"
                        title={t('quotasMoveDownTitle')}
                        disabled={activeIndex === enabledIds.length - 1}
                        onClick={() => moveProvider(activeProvider, 'down')}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </button>

                      {MULTI_ACCOUNT_PROVIDERS.some((p) => p.id === activeProvider) && (
                        <button
                          type="button"
                          className="qt-button"
                          onClick={() =>
                            openSwitcherProvider(
                              activeProvider,
                              PROVIDER_LABELS[activeProvider] || activeProvider
                            )
                          }
                          title={t('quotasVaultAccountsTitle')}
                        >
                          {t('quotasVaultAccountsLabel')}
                        </button>
                      )}

                      <button
                        type="button"
                        className="qt-button qt-button--ghost"
                        onClick={() => removeProvider(activeProvider)}
                        title={t('quotasRemoveProviderTitle')}
                        style={{ color: 'var(--status-failed)' }}
                      >
                        {t('commonRemove')}
                      </button>
                    </div>
                  </div>

                  {/* Spec Grid */}
                  <div className="qt-providers-detail__grid">
                    <div className="qt-spec-card">
                      <span className="qt-spec-card__label">{t('quotasConnectionStatusLabel')}</span>
                      <span className="qt-spec-card__value">
                        <span
                          className="qt-chip"
                          data-tone={
                            activeSession?.statusTone ??
                            (activeDiag.state === 'ok' || activeDiag.state === 'detected'
                              ? 'ok'
                              : activeDiag.state === 'not_installed'
                              ? 'idle'
                              : 'warn')
                          }
                        >
                          <span
                            className="qt-status-dot"
                            data-tone={
                              activeSession?.statusTone ??
                              (activeDiag.state === 'ok' || activeDiag.state === 'detected'
                                ? 'ok'
                                : activeDiag.state === 'not_installed'
                                ? 'idle'
                                : 'warn')
                            }
                          />
                          {activeSession?.statusLabel ?? activeDiag.statusLabel}
                        </span>
                      </span>
                    </div>

                    <div className="qt-spec-card">
                      <span className="qt-spec-card__label">{t('quotasDetectedAccountLabel')}</span>
                      <span className="qt-spec-card__value">
                        {vaultLiveEmail
                          ? vaultLiveEmail
                          : activeSession?.email
                          ? activeSession.email
                          : activeSession?.accountLabel
                          ? activeSession.accountLabel
                          : activeQuota?.metadata?.email
                          ? String(activeQuota.metadata.email)
                          : activeSession?.hasSession
                          ? t('quotasLocalSessionDetected')
                          : t('quotasSystemLocalSession')}
                      </span>
                    </div>

                    <div className="qt-spec-card">
                      <span className="qt-spec-card__label">{t('quotasDataSourceLabel')}</span>
                      <span className="qt-spec-card__value">
                        <code>{activeSession?.details || activeDescriptor?.defaultSourceHint || t('quotasLocalCliFallback')}</code>
                      </span>
                    </div>

                    <div className="qt-spec-card">
                      <span className="qt-spec-card__label">{t('quotasSessionTypeLabel')}</span>
                      <span className="qt-spec-card__value">
                        {activeSession?.sessionType === 'terminal_agent'
                          ? t('quotasSessionTerminalAgent')
                          : activeSession?.sessionType === 'cli_authenticated'
                          ? activeSession.planName || t('quotasSessionCliAuthenticated')
                          : activeSession?.sessionType === 'api_key_vault' || activeSession?.sessionType === 'api_key_env'
                          ? activeSession.planName || t('quotasSessionSystemConfig')
                          : activeDescriptor?.authModes.includes('local_rpc')
                          ? t('quotasSessionLocalRpc')
                          : activeDescriptor?.authModes.includes('cli_oauth')
                          ? t('quotasSessionLegacyOauth')
                          : t('quotasSessionSystemConfig')}
                      </span>
                    </div>
                  </div>

                  {/* Multi-Method Connection Panel (CLI Terminal, API Key in Vault, Web Console) */}
                  <ProviderConnectionPanel
                    providerId={activeProvider}
                    detectedSession={activeSession}
                    vaultCredential={
                      vaultCredentials[
                        getProviderConnectionMeta(activeProvider)?.apiKeyProviderKey ?? activeProvider
                      ]
                    }
                    onCredentialChanged={handleCredentialChanged}
                  />
                </>
              ) : (
                <div className="qt-empty" style={{ margin: 'auto' }}>
                  <strong>{t('quotasSelectProviderTitle')}</strong>
                  <span>{t('quotasSelectProviderDesc')}</span>
                </div>
              )
            }
          />
        )}
      </section>

      {/* ── 2. USAGE PROVIDERS ────────────────────────────────────────────── */}
      <section className="settings-group">
        <div className="qt-group-head">
          <div>
            <h2 className="settings-group__title">{t('quotasLimitsTitle')}</h2>
            <p className="qt-lead" style={{ margin: '3px 0 0' }}>
              {t('quotasLimitsLead')}
            </p>
          </div>
        </div>

        {quotaEnabledIds.length === 0 ? (
          <p className="qt-hint">{t('quotasLimitsEmpty')}</p>
        ) : (
          <div className="qt-usage-grid" style={{ marginTop: '12px' }}>
            {quotaEnabledIds.map((id) => {
              const q = quotas[id];
              const s = detectedSessions[id];
              const diag = diagnoseProvider(q);
              const staleNotice = getQuotaRefreshNotice(q);
              const pct = diag.state === 'ok' && q ? Math.round(q.primaryRemainingPercent ?? 0) : null;
              const resetLabel = formatReset(q?.timeUntilResetMs, q?.primaryResetAt, locale);
              const isWindowsExpanded = expandedWindows[id] ?? false;
              const hasWindows = Boolean(q?.windows && q.windows.length > 0);

              return (
                <div key={id} className="qt-usage-card">
                  <div className="qt-usage-card__head">
                    <div className="qt-usage-card__brand">
                      <BrandLogo engine={id} size={22} />
                      <span className="qt-usage-card__name">
                        {PROVIDER_LABELS[id] || id}
                      </span>
                    </div>
                    {pct !== null ? (
                      <span className="qt-usage-card__pct" data-tone={toneFor(pct)}>
                        {pct}%
                      </span>
                    ) : (
                      <span
                        className="qt-chip"
                        data-tone={
                          s?.statusTone ??
                          (diag.state === 'ok' || diag.state === 'detected'
                            ? 'ok'
                            : diag.state === 'not_installed'
                            ? 'idle'
                            : 'warn')
                        }
                      >
                        {s?.statusLabel ?? diag.statusLabel}
                      </span>
                    )}
                  </div>

                  <div className="qt-usage-card__meter-container">
                    {pct !== null ? (
                      <>
                        <div className="qt-meter" data-tone={toneFor(pct)}>
                          <span style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                          <span className="qt-hint">
                            {s?.email ||
                              s?.accountLabel ||
                              (q?.metadata?.email ? String(q.metadata.email) : t('quotasActiveAccountFallback'))}
                          </span>
                          {resetLabel ? <span className="qt-hint">{resetLabel}</span> : null}
                        </div>
                      </>
                    ) : (
                      <span className="qt-hint">
                        {s?.hasSession ? s.details : (diag.detail || t('quotasNoDataAvailable'))}
                      </span>
                    )}
                  </div>

                  {staleNotice ? (
                    <div
                      data-testid="quota-stale-notice"
                      className="qt-banner"
                      data-tone="warn"
                      role="status"
                      title={staleNotice.detail}
                      style={{ fontSize: '11px', padding: '5px 8px' }}
                    >
                      {staleNotice.message}
                    </div>
                  ) : null}

                  {/* Collapsible Sub-windows for models to prevent vertical explosion */}
                  {hasWindows ? (
                    <div className="qt-usage-card__windows-wrapper">
                      <button
                        type="button"
                        className="qt-usage-card__toggle-btn"
                        onClick={() =>
                          setExpandedWindows((prev) => ({
                            ...prev,
                            [id]: !isWindowsExpanded,
                          }))
                        }
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                      >
                        {isWindowsExpanded ? (
                          <>
                            <ChevronUpIcon size={12} />
                            <span>{t('quotasHideModelsBreakdown')}</span>
                          </>
                        ) : (
                          <>
                            <ChevronDownIcon size={12} />
                            <span>{t('quotasViewModelsBreakdown', { count: q!.windows.length })}</span>
                          </>
                        )}
                      </button>

                      {isWindowsExpanded ? (
                        <div className="qt-usage-card__windows-scroll">
                          {q!.windows.map((win, wIdx) => {
                            const winPct = Math.round((win.remainingFraction ?? 0) * 100);
                            const winReset = formatReset(win.timeUntilResetMs, win.resetsAt, locale);
                            return (
                              <div key={wIdx} className="qt-usage-card__window-row">
                                <div className="qt-usage-card__window-head">
                                  <span>{win.name}</span>
                                  <span data-tone={toneFor(winPct)} style={{ fontWeight: 600 }}>
                                    {winPct}%
                                  </span>
                                </div>
                                <div className="qt-meter" data-tone={toneFor(winPct)} style={{ height: '4px' }}>
                                  <span style={{ width: `${Math.max(2, Math.min(100, winPct))}%` }} />
                                </div>
                                {winReset ? (
                                  <span className="qt-hint" style={{ fontSize: '10.5px' }}>
                                    {winReset}
                                  </span>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Verified connections from shared registry ───────────────────────── */}
      {verifiedConnections.length > 0 ? (
        <section className="settings-group">
          <h2 className="settings-group__title">{t('quotasVerifiedTitle')}</h2>
          <p className="qt-lead">{t('quotasVerifiedLead')}</p>
          <div className="ui-card">
            {verifiedConnections.map((connection) => {
              const verifiedCount = connection.endpoints.filter(
                (endpoint) => endpoint.ok && isVerifiedQuotaEndpoint(endpoint.endpointId)
              ).length;
              return (
                <div key={connection.connectionId} className="ui-card__row settings-row">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{connection.displayName}</h3>
                    <p>
                      {connection.driverKind} · {connection.authMethod}
                      {connection.accountIdentity.email
                        ? ` · ${connection.accountIdentity.email}`
                        : ''}
                    </p>
                  </div>
                  <div className="settings-row__control">
                    <span className="qt-chip" data-tone="ok">
                      {t('quotasVerifiedChip')}
                    </span>
                    <span className="qt-hint" style={{ marginLeft: 8 }}>
                      {verifiedCount === 1
                        ? t('quotasEndpointsOne', { count: verifiedCount })
                        : t('quotasEndpointsMany', { count: verifiedCount })}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* ── 3. TOP BAR METER PREFERENCES ───────────────────────────────────── */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('quotasMeterTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('quotasShowMeterTitle')}</h3>
              <p>{t('quotasShowMeterDesc')}</p>
            </div>
            <div className="settings-row__control">
              <Switch
                checked={prefs.enabled}
                label={t('quotasShowMeterTitle')}
                onChange={() => saveQuotaPreferences({ enabled: !prefs.enabled })}
              />
            </div>
          </div>
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('quotasAutoDetectTitle')}</h3>
              <p>{t('quotasAutoDetectDesc')}</p>
            </div>
            <div className="settings-row__control">
              <Switch
                checked={prefs.autoDetectActive}
                label={t('quotasAutoDetectTitle')}
                onChange={() => saveQuotaPreferences({ autoDetectActive: !prefs.autoDetectActive })}
              />
            </div>
          </div>
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('quotasFormatTitle')}</h3>
              <p>{t('quotasFormatDesc')}</p>
            </div>
            <div className="settings-row__control">
              <div className="qt-segment qt-segment--compact" role="radiogroup" aria-label={t('quotasFormatTitle')}>
                {displayModes.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={prefs.displayMode === m.id}
                    className="qt-segment__item"
                    data-active={prefs.displayMode === m.id ? '' : undefined}
                    onClick={() => saveQuotaPreferences({ displayMode: m.id })}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── 4. ACCOUNT VAULT ─────────────────────────────────────────────── */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('quotasVaultTitle')}</h2>
        <p className="qt-lead">{t('quotasVaultLead')}</p>
        <AccountVault quotas={quotas} />
      </section>

      {/* ── Cohesive Modals / Inline Settings Subviews ─────────────────── */}
      <AddProviderModal
        isOpen={addProviderOpen}
        presentation={settingsNav.isInSettings ? 'inline' : 'modal'}
        onClose={() => {
          if (settingsNav.isInSettings) {
            settingsNav.exitSubview();
          } else {
            setLocalAddProviderOpen(false);
          }
        }}
        availableProviders={availableProviders}
        quotas={quotas}
        detectedSessions={detectedSessions}
        onAdd={handleConfirmAddProviders}
      />

      {switcherProvider && (
        <AccountSwitcherModal
          provider={switcherProvider.id}
          providerLabel={switcherProvider.label}
          isOpen={!!switcherProvider}
          presentation={settingsNav.isInSettings ? 'inline' : 'modal'}
          onClose={() => {
            if (settingsNav.isInSettings) {
              settingsNav.exitSubview();
            } else {
              setLocalSwitcherProvider(null);
            }
          }}
        />
      )}
    </>
  );
};
