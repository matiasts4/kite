import React from 'react';
import type { ProviderQuotaStatus } from '../../../lib/quota/types';
import {
  PROVIDER_LABELS,
  SHORT_PROVIDER_LABELS,
} from '../../../lib/quota/types';
import { BrandLogo } from '../../views/agents/engineMetadata';
import { diagnoseProvider, getQuotaRefreshNotice } from '../../../lib/quota/providerState';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  RefreshIcon,
  SettingsGearIcon,
  UserVaultIcon,
} from '../../titlebar/TopbarPopoverIcons';

export interface QuotaPopoverHeaderProps {
  activeIds: string[];
  selectedProvider: string;
  onSelectProvider: (providerId: string) => void;
  allQuotas: Record<string, ProviderQuotaStatus>;
  tabsRef: React.RefObject<any>;
  canScrollLeft: boolean;
  canScrollRight: boolean;
  onScrollTabs: (direction: number) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  isAccountsExpanded?: boolean;
  onOpenAccounts: () => void;
  onOpenSettings: (providerId?: string) => void;
  onClose: () => void;
}

export const QuotaPopoverHeader: React.FC<QuotaPopoverHeaderProps> = ({
  activeIds,
  selectedProvider,
  onSelectProvider,
  allQuotas,
  tabsRef,
  canScrollLeft,
  canScrollRight,
  onScrollTabs,
  onRefresh,
  isRefreshing,
  isAccountsExpanded = false,
  onOpenAccounts,
  onOpenSettings,
  onClose,
}) => {
  const showScrollButtons = canScrollLeft || canScrollRight;

  return (
    <div className="qt-pop-header">
      <div className="qt-provider-rail">
        {activeIds.length === 0 ? (
          <h3 className="tp-popover__title">Quotas</h3>
        ) : (
          <>
            {showScrollButtons && (
              <button
                type="button"
                className="tp-icon-btn"
                aria-label="Previous providers"
                title="Previous providers"
                disabled={!canScrollLeft}
                onClick={() => onScrollTabs(-1)}
              >
                <ChevronLeftIcon size={12} />
              </button>
            )}

            <div
              ref={tabsRef}
              className="qt-provider-tabs"
              onWheel={(e) => {
                const el = tabsRef.current;
                if (!el || el.scrollWidth <= el.clientWidth) return;
                el.scrollLeft += e.deltaY;
              }}
            >
              {activeIds.map((id) => {
                const shortLabel = SHORT_PROVIDER_LABELS[id] || PROVIDER_LABELS[id] || id;
                const fullLabel = PROVIDER_LABELS[id] || id;
                const q = allQuotas[id];
                const d = diagnoseProvider(q);
                const staleNotice = getQuotaRefreshNotice(q);
                const isActive = id === selectedProvider;
                const isWarn = Boolean(staleNotice) || d.state === 'signed_out' || d.state === 'error';

                return (
                  <button
                    key={id}
                    type="button"
                    data-provider-tab={id}
                    onClick={() => onSelectProvider(id)}
                    className={`qt-provider-tab${isActive ? ' qt-provider-tab--active' : ''}${
                      isWarn ? ' qt-provider-tab--warn' : ''
                    }`}
                    title={
                      staleNotice
                        ? `${fullLabel} (Unresponsive · ${staleNotice.lastUpdatedLabel})`
                        : `${fullLabel} (${d.statusLabel})`
                    }
                  >
                    <BrandLogo engine={id} size={13} />
                    <span>{shortLabel}</span>
                    {d.state === 'ok' && (
                      <span
                        className={`qt-provider-dot ${
                          staleNotice ? 'qt-provider-dot--warn' : 'qt-provider-dot--ok'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    {(d.state === 'signed_out' || d.state === 'error') && (
                      <span className="qt-provider-dot qt-provider-dot--warn" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>

            {showScrollButtons && (
              <button
                type="button"
                className="tp-icon-btn"
                aria-label="Next providers"
                title="Next providers"
                disabled={!canScrollRight}
                onClick={() => onScrollTabs(1)}
              >
                <ChevronRightIcon size={12} />
              </button>
            )}
          </>
        )}
      </div>

      {/* Action icons */}
      <div className="tp-popover__actions">
        <button
          type="button"
          className="tp-icon-btn"
          onClick={onRefresh}
          title="Refresh quotas"
          aria-label="Refresh quotas"
        >
          <RefreshIcon size={13} className={isRefreshing ? 'tp-spin' : undefined} />
        </button>

        <button
          type="button"
          className={`tp-icon-btn${isAccountsExpanded ? ' tp-icon-btn--active' : ''}`}
          onClick={onOpenAccounts}
          title="Switch accounts / Multi-account vault"
          aria-label="Switch accounts / Multi-account vault"
          aria-expanded={isAccountsExpanded}
        >
          <UserVaultIcon size={14} />
        </button>

        <button
          type="button"
          className="tp-icon-btn"
          onClick={() => onOpenSettings(selectedProvider)}
          title="Provider and quota settings"
          aria-label="Provider and quota settings"
        >
          <SettingsGearIcon size={13} />
        </button>

        <button
          type="button"
          className="tp-icon-btn"
          onClick={onClose}
          title="Close"
          aria-label="Close"
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );
};
