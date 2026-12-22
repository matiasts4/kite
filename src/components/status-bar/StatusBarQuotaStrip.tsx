import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CirclePlus, Gauge } from 'lucide-react';
import {
  QUOTA_PREFS_CHANGED_EVENT,
  detectProviderFromSession,
  readQuotaPreferences,
  resolveDisplayProvider,
  subscriptionQuotaManager,
} from '../../lib/quota/quotaManager';
import {
  PROVIDER_LABELS,
  PROVIDERS,
  resolveEnabledProviderIds,
  type ProviderQuotaStatus,
  type QuotaPreferences,
} from '../../lib/quota/types';
import { isWindowExhausted } from '../../lib/quota/modelQuota';
import { getQuotaRefreshNotice } from '../../lib/quota/providerState';
import { useResetCountdownClock } from '../../lib/quota/useResetCountdownClock';
import { BrandLogo } from '../views/agents/engineMetadata';
import { SubscriptionQuotaPopover } from '../quota/SubscriptionQuotaPopover';
import { usePresence } from '../../motion/usePresence';
import '../quota/quota-popover.css';

export type QuotaCompactionLevel = 0 | 1 | 2;

export interface StatusBarQuotaStripProps {
  activeSessionTitle?: string | null;
  activeEngine?: string | null;
  onOpenUsage?: () => void;
  className?: string;
}

function resolveCompactionLevel(widthPx: number, providerCount: number): QuotaCompactionLevel {
  if (providerCount <= 1) return widthPx > 0 && widthPx < 108 ? 1 : 0;
  if (widthPx <= 0 || widthPx >= providerCount * 96) return 0;
  return widthPx >= providerCount * 54 ? 1 : 2;
}

function getQuotaSeverity(remPct: number | null): 'critical' | 'warning' | 'normal' {
  if (remPct == null) return 'normal';
  return remPct <= 5 ? 'critical' : remPct <= 20 ? 'warning' : 'normal';
}

function pickPriorityProvider(
  providerIds: string[],
  quotas: Record<string, ProviderQuotaStatus>,
  fallbackProvider: string | null
): string {
  let lowestId: string | null = null;
  let lowestRemaining = Number.POSITIVE_INFINITY;
  for (const id of providerIds) {
    const q = quotas[id];
    if (!q?.isAvailable || !q.windows?.length) continue;
    const rem = q.primaryRemainingPercent ?? 100;
    if (rem < lowestRemaining) {
      lowestRemaining = rem;
      lowestId = id;
    }
  }
  return lowestId ?? fallbackProvider ?? providerIds[0];
}

interface QuotaProviderChipProps {
  providerId: string;
  quota: ProviderQuotaStatus | null;
  displayMode: QuotaPreferences['displayMode'];
  showMiniMeter: boolean;
  showCountdown: boolean;
  isActive: boolean;
  isPinned: boolean;
  isRefreshing: boolean;
  onSelect: (providerId: string, rect: DOMRect) => void;
}

const QuotaProviderChip: React.FC<QuotaProviderChipProps> = ({
  providerId,
  quota,
  displayMode,
  showMiniMeter,
  showCountdown,
  isActive,
  isPinned,
  isRefreshing,
  onSelect,
}) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const resetCountdown = useResetCountdownClock(quota?.timeUntilResetMs);

  const hasData = Boolean(quota && quota.isAvailable && quota.windows && quota.windows.length > 0);
  const remPct = hasData ? quota?.primaryRemainingPercent ?? 100 : null;
  const usedPct = hasData ? quota?.primaryUsagePercent ?? 100 - (remPct ?? 100) : null;
  const severity = getQuotaSeverity(remPct);
  const label = PROVIDER_LABELS[providerId] || providerId;
  const staleNotice = getQuotaRefreshNotice(quota);
  const exhaustedWindows = hasData ? (quota?.windows ?? []).filter(isWindowExhausted) : [];
  const hasPartialExhaustion = hasData && remPct !== null && remPct > 0 && exhaustedWindows.length > 0;

  const pctText = hasData && remPct != null
    ? displayMode === 'percent_used'
      ? `${usedPct ?? 0}%`
      : `${remPct}%`
    : '--';

  const tooltip = hasData
    ? `${label}: ${remPct}% remaining${resetCountdown ? ` · resets in ${resetCountdown}` : ''}`
    : staleNotice
      ? `${label}: ${staleNotice.message}`
      : quota?.error
        ? `${label}: ${quota.error}`
        : `${label}: Checking quota`;

  const meterFillPct = hasData
    ? Math.max(
        0,
        Math.min(100, displayMode === 'percent_used' ? (usedPct ?? 0) : (remPct ?? 100))
      )
    : 0;

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`kite-statusbar-btn kite-statusbar-quota-item subscription-quota-badge${
        isActive ? ' kite-statusbar-btn--active' : ''
      }`}
      data-testid={`statusbar-quota-provider-${providerId}`}
      data-quota-trigger="true"
      data-provider-id={providerId}
      data-severity={severity}
      data-pinned={isPinned ? 'true' : undefined}
      aria-label={tooltip}
      aria-expanded={isActive}
      aria-haspopup="dialog"
      title={tooltip}
      onClick={() => {
        const rect = buttonRef.current?.getBoundingClientRect();
        if (rect) onSelect(providerId, rect);
      }}
    >
      <span
        className={`kite-statusbar-quota-item__logo${
          isRefreshing ? ' kite-statusbar-quota-item__logo--spinning' : ''
        }`}
        aria-hidden="true"
      >
        <BrandLogo engine={providerId} size={12} />
      </span>

      {showMiniMeter && hasData && (
        <span
          className="kite-quota-mini-meter"
          data-testid={`statusbar-quota-meter-${providerId}`}
          data-provider-id={providerId}
          data-severity={severity}
          aria-hidden="true"
        >
          <span
            className="kite-quota-mini-meter__fill"
            style={{ width: `${meterFillPct}%` }}
          />
        </span>
      )}

      <span
        className={`kite-statusbar-quota-item__pct kite-statusbar-tabular${
          !hasData ? ' kite-statusbar-quota-item__pct--muted' : ''
        }`}
      >
        {pctText}
      </span>

      {showCountdown && hasData && resetCountdown && (
        <span
          className="kite-statusbar-quota-item__reset kite-statusbar-tabular"
          data-testid={`statusbar-quota-reset-${providerId}`}
        >
          {resetCountdown}
        </span>
      )}

      {hasPartialExhaustion && (
        <span className="kite-statusbar-quota-item__dot kite-statusbar-quota-item__dot--danger" aria-hidden="true" />
      )}
      {staleNotice && !hasPartialExhaustion && (
        <span className="kite-statusbar-quota-item__dot kite-statusbar-quota-item__dot--warning" aria-hidden="true" />
      )}
    </button>
  );
};

export const StatusBarQuotaStrip: React.FC<StatusBarQuotaStripProps> = ({
  activeSessionTitle = null,
  activeEngine = null,
  onOpenUsage,
  className = '',
}) => {
  const [quotas, setQuotas] = useState<Record<string, ProviderQuotaStatus>>({});
  const [prefs, setPrefs] = useState<QuotaPreferences>(() => readQuotaPreferences());
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);

  const stripRef = useRef<HTMLDivElement>(null);
  const emptyButtonRef = useRef<HTMLButtonElement>(null);
  const popoverPresence = usePresence(isOpen);

  useEffect(() => subscriptionQuotaManager.subscribe(setQuotas), []);

  useEffect(() => {
    const handlePrefsChange = (event: Event) => {
      const detail = (event as CustomEvent<QuotaPreferences>).detail;
      setPrefs(detail ?? readQuotaPreferences());
    };
    window.addEventListener(QUOTA_PREFS_CHANGED_EVENT, handlePrefsChange);
    return () => window.removeEventListener(QUOTA_PREFS_CHANGED_EVENT, handlePrefsChange);
  }, []);

  useEffect(() => {
    const el = stripRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      if (entries[0]) setContainerWidth(Math.round(entries[0].contentRect.width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const enabledProviderIds = useMemo(() => resolveEnabledProviderIds(prefs), [prefs]);
  const detectedProvider = useMemo(
    () => detectProviderFromSession(activeEngine || activeSessionTitle),
    [activeEngine, activeSessionTitle]
  );
  const fallbackProvider = useMemo(
    () => resolveDisplayProvider(prefs, detectedProvider, quotas),
    [prefs, detectedProvider, quotas]
  );

  if (!prefs.enabled) {
    return (
      <div
        ref={stripRef}
        className={`kite-statusbar-quota-strip ${className}`.trim()}
        data-testid="statusbar-quota-strip"
      >
        <button
          type="button"
          className="kite-statusbar-btn"
          data-testid="statusbar-tokens-trigger"
          title="Open token usage"
          aria-label="Open token usage"
          onClick={() => onOpenUsage?.()}
        >
          <Gauge size={12} aria-hidden="true" />
          <span>Tokens</span>
        </button>
      </div>
    );
  }

  const compactionLevel = resolveCompactionLevel(containerWidth, enabledProviderIds.length);
  const hiddenSet = new Set(prefs.statusBarHiddenProviders ?? []);
  const pinnedProvider =
    prefs.pinnedProvider && enabledProviderIds.includes(prefs.pinnedProvider)
      ? prefs.pinnedProvider
      : null;
  const priorityProvider =
    enabledProviderIds.length > 0
      ? pinnedProvider ?? pickPriorityProvider(enabledProviderIds, quotas, fallbackProvider)
      : null;

  const userVisibleIds = enabledProviderIds.filter((id) => !hiddenSet.has(id));
  const visibleProviderIds =
    userVisibleIds.length > 0
      ? userVisibleIds
      : priorityProvider
        ? [priorityProvider]
        : [];
  const popoverProvider =
    (selectedProvider && enabledProviderIds.includes(selectedProvider) ? selectedProvider : null) ??
    priorityProvider ??
    PROVIDERS.ANTIGRAVITY;

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await subscriptionQuotaManager.fetchAll(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSelectProvider = (providerId: string, rect: DOMRect) => {
    if (isOpen && selectedProvider === providerId) {
      setIsOpen(false);
      return;
    }
    setSelectedProvider(providerId);
    setAnchorRect(rect);
    setIsOpen(true);
  };

  const handleOpenFromButton = (button: HTMLButtonElement | null, providerId: string) => {
    if (isOpen) {
      setIsOpen(false);
      return;
    }
    if (button) setAnchorRect(button.getBoundingClientRect());
    setSelectedProvider(providerId);
    setIsOpen(true);
  };

  return (
    <div
      ref={stripRef}
      className={`kite-statusbar-quota-strip ${className}`.trim()}
      data-testid="statusbar-quota-strip"
      data-compaction-level={compactionLevel}
    >
      {enabledProviderIds.length === 0 ? (
        <button
          ref={emptyButtonRef}
          type="button"
          className="kite-statusbar-btn subscription-quota-badge"
          data-testid="statusbar-quotas-empty"
          data-quota-trigger="true"
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          title="Configure AI subscription quotas"
          onClick={() => handleOpenFromButton(emptyButtonRef.current, PROVIDERS.ANTIGRAVITY)}
        >
          <CirclePlus size={12} aria-hidden="true" />
          <span>Quotas</span>
        </button>
      ) : (
        <>
          {visibleProviderIds.map((providerId) => (
            <QuotaProviderChip
              key={providerId}
              providerId={providerId}
              quota={quotas[providerId] ?? null}
              displayMode={prefs.displayMode}
              showMiniMeter={true}
              showCountdown={compactionLevel === 0}
              isActive={isOpen && popoverProvider === providerId}
              isPinned={pinnedProvider === providerId}
              isRefreshing={isRefreshing}
              onSelect={handleSelectProvider}
            />
          ))}
        </>
      )}

      {popoverPresence.mounted && (
        <SubscriptionQuotaPopover
          allQuotas={quotas}
          selectedProvider={popoverProvider}
          onSelectProvider={(id) => setSelectedProvider(id)}
          onRefresh={handleRefresh}
          isRefreshing={isRefreshing}
          onClose={() => setIsOpen(false)}
          onOpenTokenUsage={onOpenUsage}
          prefs={prefs}
          anchorRect={anchorRect}
          phase={popoverPresence.phase}
          placement="top"
          align="right"
        />
      )}
    </div>
  );
};
