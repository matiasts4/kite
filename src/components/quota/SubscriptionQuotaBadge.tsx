import React, { useState, useEffect, useRef } from 'react';
import { CirclePlus } from 'lucide-react';
import { QuotaProgressRing } from './QuotaProgressRing';
import { SubscriptionQuotaPopover } from './SubscriptionQuotaPopover';
import {
  subscriptionQuotaManager,
  readQuotaPreferences,
  detectProviderFromSession,
  resolveDisplayProvider,
  QUOTA_PREFS_CHANGED_EVENT,
} from '../../lib/quota/quotaManager';
import {
  type ProviderQuotaStatus,
  PROVIDERS,
  PROVIDER_LABELS,
  resolveEnabledProviderIds,
} from '../../lib/quota/types';
import { isWindowExhausted } from '../../lib/quota/modelQuota';
import { getQuotaRefreshNotice } from '../../lib/quota/providerState';
import { BrandLogo } from '../views/agents/engineMetadata';
import { usePresence } from '../../motion/usePresence';
import { Icon } from '../ui/Icon';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';

export interface SubscriptionQuotaBadgeProps {
  activeSessionTitle?: string | null;
  activeEngine?: string | null;
  onOpenTokenUsage?: () => void;
  className?: string;
  placement?: 'top' | 'bottom';
  surface?: 'default' | 'status-bar';
}

export const SubscriptionQuotaBadge: React.FC<SubscriptionQuotaBadgeProps> = ({
  activeSessionTitle = null,
  activeEngine = null,
  onOpenTokenUsage,
  className = '',
  placement = 'bottom',
  surface = 'default',
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const [quotas, setQuotas] = useState<Record<string, ProviderQuotaStatus>>({});
  const [prefs, setPrefs] = useState(() => readQuotaPreferences());
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const popoverPresence = usePresence(isOpen);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Subscribe to quota manager updates
  useEffect(() => {
    const unsub = subscriptionQuotaManager.subscribe((data) => {
      setQuotas(data);
    });
    return () => unsub();
  }, []);

  // Listen to preference changes
  useEffect(() => {
    const handler = (e: any) => {
      if (e?.detail) setPrefs(e.detail);
    };
    window.addEventListener(QUOTA_PREFS_CHANGED_EVENT, handler);
    return () => window.removeEventListener(QUOTA_PREFS_CHANGED_EVENT, handler);
  }, []);

  if (!prefs.enabled) {
    return null;
  }

  const enabledProviderIds = resolveEnabledProviderIds(prefs);

  const detected = detectProviderFromSession(activeEngine || activeSessionTitle);
  const displayProvider =
    selectedProvider && enabledProviderIds.includes(selectedProvider)
      ? selectedProvider
      : resolveDisplayProvider(prefs, detected, quotas);

  // Keep the pill visible even with zero providers: it is the entry point to
  // add them from the quota popover.
  const popoverProvider = displayProvider || PROVIDERS.ANTIGRAVITY;

  const currentQuota = displayProvider ? quotas[displayProvider] || null : null;

  const hasData = Boolean(
    currentQuota &&
    currentQuota.isAvailable &&
    currentQuota.windows &&
    currentQuota.windows.length > 0
  );

  const remPct = hasData ? currentQuota?.primaryRemainingPercent ?? 100 : null;
  const usedPct = hasData ? currentQuota?.primaryUsagePercent ?? (100 - (remPct ?? 100)) : null;
  const label = displayProvider ? PROVIDER_LABELS[displayProvider] || displayProvider : t('quotasLabel');

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await subscriptionQuotaManager.fetchAll(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleToggle = () => {
    if (!isOpen && buttonRef.current) {
      setAnchorRect(buttonRef.current.getBoundingClientRect());
    }
    setIsOpen((prev) => !prev);
  };

  const windowLabel =
    currentQuota?.metadata?.primaryWindowLabel ||
    (currentQuota?.metadata?.primaryWindow === '5h' ? '5h' : null);
  const staleNotice = getQuotaRefreshNotice(currentQuota);
  const exhaustedWindows = hasData
    ? (currentQuota?.windows ?? []).filter(isWindowExhausted)
    : [];
  const hasPartialExhaustion =
    hasData && remPct !== null && remPct > 0 && exhaustedWindows.length > 0;
  const exhaustedNote =
    exhaustedWindows.length > 0
      ? t('exhaustedQuotaForWindows', { windows: exhaustedWindows.map((w) => w.name).join(', ') })
      : '';
  const staleNote = staleNotice ? ` ${staleNotice.message}` : '';
  const badgeTitle = !displayProvider
    ? t('quotaBadgeEmptyTitle')
    : hasData
    ? t('quotaBadgeTooltip', {
        label,
        windowLabel: windowLabel ? ` (${windowLabel})` : '',
        remPct: remPct ?? 100,
        exhaustedNote,
        staleNote,
        errorNote: currentQuota?.error ? ` (${currentQuota.error})` : '',
      })
    : staleNotice
    ? `${label}: ${staleNotice.message}`
    : currentQuota?.error || t('checkingAiQuota');

  const isUsedMode = prefs.displayMode === 'percent_used';

  const isStatusBar = surface === 'status-bar';

  return (
    <div
      ref={containerRef}
      data-surface={surface}
      className={`subscription-quota-container ${className}`}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={handleToggle}
        title={badgeTitle}
        aria-label={badgeTitle}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        data-surface={surface}
        className="subscription-quota-pill subscription-quota-badge"
        style={
          isStatusBar
            ? {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '0 6px',
                height: '20px',
                width: 'auto',
                borderRadius: 'var(--vl-radius-xs, 4px)',
                border: 'none',
                backgroundColor: isOpen ? 'var(--hover-fill)' : 'transparent',
                color: 'var(--text-primary)',
                fontSize: '11px',
                fontWeight: 500,
                fontVariantNumeric: 'tabular-nums',
                cursor: 'pointer',
                transition: 'background-color 120ms ease',
                outline: 'none',
                whiteSpace: 'nowrap',
                flexShrink: 0,
                lineHeight: 1,
              }
            : {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '0 10px',
                height: '24px',
                width: 'auto',
                borderRadius: 'var(--pill-radius, 9999px)',
                border: '1px solid var(--block-stroke)',
                backgroundColor: isOpen ? 'var(--block-stroke)' : 'var(--block-fill)',
                color: 'var(--text-primary, var(--text-primary))',
                fontSize: '11px',
                fontWeight: 500,
                cursor: 'pointer',
                transition: 'all 120ms ease',
                outline: 'none',
                whiteSpace: 'nowrap',
                flexShrink: 0,
                lineHeight: 1,
              }
        }
      >
        {/* Brand Logo Icon */}
        {displayProvider ? (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              animation: isRefreshing ? 'spin 1s linear infinite' : 'none',
            }}
          >
            <BrandLogo engine={displayProvider} size={13} />
          </span>
        ) : (
          <Icon
            icon={CirclePlus}
            size={13}
            strokeWidth={1.75}
            style={{ color: 'var(--text-secondary)' }}
          />
        )}

        {displayProvider ? (
          <QuotaProgressRing
            percentage={remPct ?? 100}
            size={13}
            strokeWidth={2}
            dimmed={!hasData}
          />
        ) : null}

        {!displayProvider ? (
          <span
            style={{
              fontWeight: 600,
              fontSize: '10px',
              color: 'var(--text-secondary)',
              whiteSpace: 'nowrap',
            }}
          >
            {t('quotasLabel')}
          </span>
        ) : hasData && remPct != null ? (
          <span
            style={{
              fontWeight: 700,
              fontSize: '11px',
              fontVariantNumeric: 'tabular-nums',
              whiteSpace: 'nowrap',
              color:
                remPct < 20
                  ? 'var(--status-failed)'
                  : remPct < 45
                  ? 'var(--warning-text)'
                  : 'var(--accent)',
            }}
          >
            {isUsedMode ? t('percentUsedShort', { pct: usedPct ?? 0 }) : `${remPct}%`}
          </span>
        ) : (
          <span
            style={{
              fontWeight: 600,
              fontSize: '11px',
              color: 'var(--text-muted, var(--text-secondary))',
            }}
          >
            --
          </span>
        )}
        {hasPartialExhaustion && (
          <span
            data-testid="quota-partial-exhausted-dot"
            aria-hidden="true"
            style={{
              width: '6px',
              height: '6px',
              borderRadius: '9999px',
              backgroundColor: 'var(--status-failed, #ef4444)',
              flexShrink: 0,
            }}
          />
        )}
        {staleNotice && (
          <span
            data-testid="quota-stale-warning-dot"
            aria-hidden="true"
            style={{
              width: '6px',
              height: '6px',
              borderRadius: '9999px',
              backgroundColor: 'var(--warning-text, #f59e0b)',
              flexShrink: 0,
            }}
          />
        )}
      </button>

      {popoverPresence.mounted && (
        <SubscriptionQuotaPopover
          allQuotas={quotas}
          selectedProvider={popoverProvider}
          onSelectProvider={(id) => setSelectedProvider(id)}
          onRefresh={handleRefresh}
          isRefreshing={isRefreshing}
          onClose={() => setIsOpen(false)}
          onOpenTokenUsage={onOpenTokenUsage}
          prefs={prefs}
          anchorRect={anchorRect}
          phase={popoverPresence.phase}
          placement={placement}
        />
      )}
    </div>
  );
};
