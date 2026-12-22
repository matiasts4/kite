import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { formatTimeUntil, useResetCountdownClock } from '../../lib/quota/useResetCountdownClock';
import {
  PROVIDER_LABELS,
  type ProviderQuotaStatus,
  type QuotaPreferences,
  type QuotaWindow,
  resolveEnabledProviderIds,
} from '../../lib/quota/types';
import { diagnoseProvider, getQuotaRefreshNotice } from '../../lib/quota/providerState';
import { isWindowExhausted } from '../../lib/quota/modelQuota';
import { saveQuotaPreferences } from '../../lib/quota/quotaManager';
import { openSettingsTab } from '../../lib/settingsNav';
import { guidedLoginCoordinator } from '../../lib/accounts/guidedLoginCoordinator';
import { useAccountVault } from '../../lib/accounts/useAccountVault';
import { AccountConfirmDialogs } from '../accounts/AccountVaultUI';
import { BrandLogo } from '../views/agents/engineMetadata';
import { QuotaAccountSwitcher } from './QuotaAccountSwitcher';
import { MOTION_EXIT_MS } from '../../motion/contract';
import { surfaceMotion } from '../../motion/standard/surfaces';
import { useBrowserOverlayOcclusion } from '../../lib/browserOcclusion';
import { AlertTriangleIcon, RefreshIcon, UserVaultIcon } from '../titlebar/TopbarPopoverIcons';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import '../titlebar/topbar-popovers.css';
import './quota-popover.css';

export type QuotaPopoverDensity = 'detailed' | 'compact';
export type QuotaPopoverMetricMode = 'left' | 'used';

export interface SubscriptionQuotaPopoverProps {
  allQuotas: Record<string, ProviderQuotaStatus>;
  selectedProvider: string;
  onSelectProvider: (providerId: string) => void;
  onRefresh: () => void;
  isRefreshing?: boolean;
  onClose: () => void;
  onOpenTokenUsage?: () => void;
  onOpenUsage?: () => void;
  prefs: QuotaPreferences;
  anchorRect?: DOMRect | null;
  phase?: 'in' | 'out';
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right' | 'auto';
  triggerSelector?: string;
}

const QUOTA_POPOVER_WIDTH = 400;
const DENSITY_STORAGE_KEY = 'kite_quota_popover_density';
const DEFAULT_TRIGGER_SELECTOR = '[data-quota-trigger], .subscription-quota-badge';
const ACCOUNT_TOGGLE_SELECTOR = '[data-quota-account-toggle], .subscription-quota-account-toggle';

type MeterTone = 'neutral' | 'warn' | 'danger';

function readInitialDensity(): QuotaPopoverDensity {
  if (typeof window === 'undefined') return 'detailed';
  try {
    return window.localStorage.getItem(DENSITY_STORAGE_KEY) === 'compact' ? 'compact' : 'detailed';
  } catch {
    return 'detailed';
  }
}

function persistDensity(density: QuotaPopoverDensity): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DENSITY_STORAGE_KEY, density);
  } catch {
    // Ignore storage errors
  }
}

function getMeterTone(remPct: number, usedPct: number, isExhausted: boolean): MeterTone {
  if (isExhausted || remPct <= 5 || usedPct >= 95) return 'danger';
  if (remPct <= 20 || usedPct >= 80) return 'warn';
  return 'neutral';
}

function resolvePlanLabel(quota: ProviderQuotaStatus | null): string | null {
  const meta = quota?.metadata;
  const raw = meta?.planType ?? meta?.planName ?? meta?.plan ?? meta?.tier;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

function sortProvidersByTightestWindow(
  providerIds: string[],
  allQuotas: Record<string, ProviderQuotaStatus>
): string[] {
  return [...providerIds].sort((a, b) => {
    const qa = allQuotas[a] ?? null;
    const qb = allQuotas[b] ?? null;
    const aLive = Boolean(qa && diagnoseProvider(qa).state === 'ok');
    const bLive = Boolean(qb && diagnoseProvider(qb).state === 'ok');
    if (aLive !== bLive) return aLive ? -1 : 1;
    if (aLive && bLive) {
      const aRem = qa?.primaryRemainingPercent ?? 100;
      const bRem = qb?.primaryRemainingPercent ?? 100;
      if (aRem !== bRem) return aRem - bRem;
    }
    return 0;
  });
}

function resolveStatusShortLabel(state: ReturnType<typeof diagnoseProvider>['state']): string | null {
  if (state === 'signed_out') return 'Sign in';
  if (state === 'error') return 'Error';
  if (state === 'detected') return 'Local';
  if (state === 'not_installed') return 'Offline';
  return null;
}

function computeWindowValues(win: QuotaWindow) {
  const rem = Math.max(0, Math.min(100, Math.round(win.remainingFraction * 100)));
  const used = Math.max(0, Math.min(100, Math.round(win.usagePercent)));
  const exhausted = isWindowExhausted(win);
  const tone = getMeterTone(rem, used, exhausted);
  return { rem, used, exhausted, tone };
}

export const SubscriptionQuotaPopover: React.FC<SubscriptionQuotaPopoverProps> = ({
  allQuotas,
  selectedProvider,
  onSelectProvider,
  onRefresh,
  isRefreshing = false,
  onClose,
  onOpenTokenUsage,
  onOpenUsage,
  prefs,
  anchorRect,
  phase = 'in',
  placement = 'bottom',
  align = 'right',
  triggerSelector = DEFAULT_TRIGGER_SELECTOR,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const popoverRef = useRef<HTMLDivElement>(null);
  const accountsDropdownRef = useRef<HTMLDivElement>(null);

  const [isAccountsExpanded, setIsAccountsExpanded] = useState(false);
  const [density, setDensity] = useState<QuotaPopoverDensity>(readInitialDensity);
  const [metricMode, setMetricMode] = useState<QuotaPopoverMetricMode>(() =>
    prefs.displayMode === 'percent_used' ? 'used' : 'left'
  );
  const [, setViewportTick] = useState(0);

  useEffect(() => {
    setMetricMode(prefs.displayMode === 'percent_used' ? 'used' : 'left');
  }, [prefs.displayMode]);

  useBrowserOverlayOcclusion(phase === 'in', 'quota-popover', {
    elementRef: popoverRef,
    radius: 14,
  });

  const vault = useAccountVault(selectedProvider, { autoLoad: phase === 'in' });
  const hasSubDialogOpen = Boolean(
    vault.busyConfirm || vault.deleteConfirmProfile || vault.overwritePrompt
  );

  const handleOpenSettings = (providerId?: string) => {
    onClose();
    openSettingsTab('quotas', providerId);
  };

  const handleOpenUsage = onOpenUsage ?? onOpenTokenUsage;

  const handleChangeDensity = (next: QuotaPopoverDensity) => {
    setDensity(next);
    persistDensity(next);
  };

  const handleChangeMetricMode = (next: QuotaPopoverMetricMode) => {
    setMetricMode(next);
    saveQuotaPreferences({
      displayMode: next === 'used' ? 'percent_used' : 'percent_remaining',
    });
  };

  const handleSelectAndPinProvider = (providerId: string) => {
    onSelectProvider(providerId);
    saveQuotaPreferences({ pinnedProvider: providerId });
  };

  const hiddenInBarSet = useMemo(
    () => new Set(prefs.statusBarHiddenProviders ?? []),
    [prefs.statusBarHiddenProviders]
  );

  const handleToggleShowInBar = (providerId: string) => {
    const nextHidden = new Set(hiddenInBarSet);
    const currentlyVisible = !nextHidden.has(providerId);
    if (currentlyVisible) {
      const remainingVisible = activeIds.filter((id) => id !== providerId && !nextHidden.has(id));
      if (remainingVisible.length === 0) return;
      nextHidden.add(providerId);
    } else {
      nextHidden.delete(providerId);
    }
    saveQuotaPreferences({ statusBarHiddenProviders: Array.from(nextHidden) });
  };

  const toggleAccountsExpanded = () => {
    setIsAccountsExpanded((prev) => !prev);
  };

  useEffect(() => {
    vault.clearFeedback();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProvider]);

  const handleSwitchAccount = async (profileId: string) => {
    const res = await vault.switchAccount(profileId);
    if (res.success) void onRefresh();
  };

  const handleCloseResidualProcesses = async () => {
    const res = await vault.closeResidualProcesses();
    if (res.success) void onRefresh();
    return res;
  };

  const handleSaveCurrent = async (label?: string) => {
    const res = await vault.saveCurrentAccount(label, { source: 'popover' });
    if (res.success) void onRefresh();
    return res.success;
  };

  const handleRenameProfile = async (profileId: string, label: string) => {
    const res = await vault.renameProfile(profileId, label);
    return res.success;
  };

  const activeIds = useMemo(
    () => resolveEnabledProviderIds(prefs),
    [prefs]
  );
  const sortedIds = useMemo(
    () => sortProvidersByTightestWindow(activeIds, allQuotas),
    [activeIds, allQuotas]
  );

  const selectedQuota = allQuotas[selectedProvider] || null;
  const selectedCountdown = useResetCountdownClock(selectedQuota?.timeUntilResetMs);

  const activeNativeSessionLabel = t('activeNativeSession');
  const resolvedActiveEmail =
    vault.profiles.find((a) => a.isActive)?.email ||
    vault.unregisteredLiveSession?.email ||
    vault.authTelemetry?.cliEmail ||
    vault.authTelemetry?.credEmail ||
    (selectedQuota?.metadata?.email ? String(selectedQuota.metadata.email) : null) ||
    activeNativeSessionLabel;

  useEffect(() => {
    const onResize = () => setViewportTick((v) => v + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1366;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 840;
  const useLeftAlign =
    align === 'left' || (align === 'auto' && anchorRect != null && anchorRect.left < vw / 2);
  const maxHorizontalOffset = Math.max(12, vw - QUOTA_POPOVER_WIDTH - 12);
  const horizontalStyle: React.CSSProperties = anchorRect
    ? useLeftAlign
      ? { left: `${Math.max(12, Math.min(Math.round(anchorRect.left), maxHorizontalOffset))}px` }
      : { right: `${Math.max(12, Math.min(Math.round(vw - anchorRect.right), maxHorizontalOffset))}px` }
    : useLeftAlign
      ? { left: '16px' }
      : { right: '16px' };
  const popoverPositionStyle: React.CSSProperties =
    placement === 'top'
      ? {
          ...horizontalStyle,
          bottom: `${anchorRect ? Math.max(32, Math.round(vh - anchorRect.top + 6)) : 32}px`,
          transformOrigin: useLeftAlign ? 'bottom left' : 'bottom right',
        }
      : {
          ...horizontalStyle,
          top: `${anchorRect ? Math.round(anchorRect.bottom + 6) : 44}px`,
          transformOrigin: useLeftAlign ? 'top left' : 'top right',
        };

  // Close on outside click or Escape with decoupled trigger selectors
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (hasSubDialogOpen) return;
      const target = e.target as HTMLElement;
      if (
        isAccountsExpanded &&
        accountsDropdownRef.current &&
        !accountsDropdownRef.current.contains(target)
      ) {
        if (!target.closest(ACCOUNT_TOGGLE_SELECTOR)) {
          setIsAccountsExpanded(false);
          return;
        }
      }
      if (popoverRef.current && !popoverRef.current.contains(target)) {
        if (!target.closest(triggerSelector)) {
          onClose();
        }
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (hasSubDialogOpen) return;
      if (e.key === 'Escape') {
        if (isAccountsExpanded) {
          setIsAccountsExpanded(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, isAccountsExpanded, hasSubDialogOpen, triggerSelector]);

  const baseMotion = surfaceMotion('popover', { exitMs: MOTION_EXIT_MS });
  const motionYOffset = placement === 'top' ? 6 : -6;
  const popoverMotion = {
    ...baseMotion,
    initial: { ...(baseMotion.initial as Record<string, unknown>), y: motionYOffset },
    exit: { ...(baseMotion.exit as Record<string, unknown>), y: motionYOffset },
  };

  const popoverNode = (
    <motion.div
      {...popoverMotion}
      ref={popoverRef}
      role="dialog"
      aria-label={t('aiSubscriptionQuotas')}
      data-testid="subscription-quota-popover"
      data-placement={placement}
      data-density={density}
      data-metric-mode={metricMode}
      className="tp-popover subscription-quota-popover"
      style={popoverPositionStyle}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Minimalist Header */}
      <div className="qt-min-header">
        <h3 className="qt-min-title">Usage</h3>

        <div className="qt-min-controls">
          <div
            className="tp-segmented tp-segmented--inline qt-header-seg"
            role="group"
            aria-label="Density mode"
            data-testid="quota-density-toggle"
          >
            <button
              type="button"
              className={`tp-segmented__item${density === 'detailed' ? ' tp-segmented__item--active' : ''}`}
              aria-pressed={density === 'detailed'}
              data-testid="quota-density-detailed"
              onClick={() => handleChangeDensity('detailed')}
            >
              Detailed
            </button>
            <button
              type="button"
              className={`tp-segmented__item${density === 'compact' ? ' tp-segmented__item--active' : ''}`}
              aria-pressed={density === 'compact'}
              data-testid="quota-density-compact"
              onClick={() => handleChangeDensity('compact')}
            >
              Compact
            </button>
          </div>

          <div
            className="tp-segmented tp-segmented--inline qt-header-seg"
            role="group"
            aria-label="Value mode"
            data-testid="quota-metric-toggle"
          >
            <button
              type="button"
              className={`tp-segmented__item${metricMode === 'left' ? ' tp-segmented__item--active' : ''}`}
              aria-pressed={metricMode === 'left'}
              data-testid="quota-metric-left"
              onClick={() => handleChangeMetricMode('left')}
            >
              Left
            </button>
            <button
              type="button"
              className={`tp-segmented__item${metricMode === 'used' ? ' tp-segmented__item--active' : ''}`}
              aria-pressed={metricMode === 'used'}
              data-testid="quota-metric-used"
              onClick={() => handleChangeMetricMode('used')}
            >
              Used
            </button>
          </div>

          <button
            type="button"
            className="tp-icon-btn"
            data-testid="quota-popover-refresh"
            onClick={onRefresh}
            title={t('refreshQuotas')}
            aria-label={t('refreshQuotas')}
          >
            <RefreshIcon size={13} className={isRefreshing ? 'tp-spin' : undefined} />
          </button>
        </div>
      </div>

      {/* Multi-Provider Roster */}
      <div className="qt-pop-body scroll-quiet">
        {sortedIds.length === 0 ? (
          <div className="qt-min-empty">
            <strong className="qt-min-empty__title">{t('noProvidersAddedYet')}</strong>
            <p className="qt-min-empty__desc">{t('noProvidersAddedDesc')}</p>
            <button
              type="button"
              className="tp-btn tp-btn--sm tp-btn--primary"
              onClick={() => handleOpenSettings()}
            >
              {t('addProvider')}
            </button>
          </div>
        ) : (
          sortedIds.map((id) => {
            const quota = allQuotas[id] ?? null;
            const diagnostic = diagnoseProvider(quota);
            const staleNotice = getQuotaRefreshNotice(quota);
            const isSelected = id === selectedProvider;
            const isPinned = prefs.pinnedProvider === id;
            const hasData = diagnostic.state === 'ok' && quota != null;
            const remPct = hasData
              ? Math.max(0, Math.min(100, Math.round(quota.primaryRemainingPercent ?? 100)))
              : null;
            const usedPct = hasData
              ? Math.max(
                  0,
                  Math.min(100, Math.round(quota.primaryUsagePercent ?? 100 - (remPct ?? 100)))
                )
              : null;
            const isLimited =
              (hasData && (remPct ?? 100) <= 0) ||
              diagnostic.state === 'error' ||
              diagnostic.state === 'signed_out';
            const tone: MeterTone = hasData
              ? getMeterTone(remPct ?? 100, usedPct ?? 0, (remPct ?? 100) <= 0)
              : diagnostic.state === 'error'
                ? 'danger'
                : diagnostic.state === 'signed_out' || staleNotice
                  ? 'warn'
                  : 'neutral';
            const displayPct = hasData
              ? metricMode === 'used'
                ? usedPct ?? 0
                : remPct ?? 0
              : null;
            const countdown = isSelected
              ? selectedCountdown
              : formatTimeUntil(quota?.timeUntilResetMs);
            const planLabel = resolvePlanLabel(quota);
            const label = PROVIDER_LABELS[id] || quota?.displayName || id;
            const shortStatus = !hasData ? resolveStatusShortLabel(diagnostic.state) : null;
            const showAccountBar =
              isSelected &&
              density === 'detailed' &&
              (hasData || vault.profiles.length > 0 || Boolean(vault.unregisteredLiveSession));
            const isShownInBar = !hiddenInBarSet.has(id);
            const isOnlyVisibleInBar =
              isShownInBar && activeIds.filter((pid) => !hiddenInBarSet.has(pid)).length <= 1;

            return (
              <div
                key={id}
                className={`qt-roster-group${isSelected ? ' qt-roster-group--selected' : ''}`}
                data-testid={`quota-provider-row-${id}`}
                data-provider-id={id}
                data-tone={tone}
                data-selected={isSelected ? 'true' : undefined}
                data-pinned={isPinned ? 'true' : undefined}
                data-limited={isLimited ? 'true' : undefined}
              >
                <button
                  type="button"
                  className="qt-roster-row"
                  aria-expanded={density === 'detailed' ? isSelected : undefined}
                  aria-current={isPinned ? 'true' : undefined}
                  onClick={() => handleSelectAndPinProvider(id)}
                >
                  <span className="qt-roster-row__id">
                    <span className="qt-row__icon" aria-hidden="true">
                      <BrandLogo engine={id} size={13} />
                    </span>
                    <span className="qt-row__label-wrap">
                      <span className="qt-row__name">{label}</span>
                      {planLabel && density === 'detailed' && (
                        <span className="qt-row__plan">{planLabel}</span>
                      )}
                      {shortStatus && (
                        <span
                          className={`qt-row__status${
                            tone === 'danger'
                              ? ' qt-row__status--danger'
                              : tone === 'warn'
                                ? ' qt-row__status--warn'
                                : ''
                          }`}
                        >
                          {shortStatus}
                        </span>
                      )}
                    </span>
                  </span>

                  <span className="qt-roster-row__metrics">
                    <span
                      className="qt-bar"
                      data-tone={tone}
                      aria-hidden="true"
                    >
                      <span
                        className={`qt-bar__fill${
                          tone === 'danger'
                            ? ' qt-bar__fill--danger'
                            : tone === 'warn'
                              ? ' qt-bar__fill--warn'
                              : ''
                        }`}
                        style={{ width: `${displayPct ?? 0}%` }}
                      />
                    </span>

                    <span
                      className={`qt-row__value${
                        displayPct == null
                          ? ' qt-row__value--muted'
                          : tone === 'danger'
                            ? ' qt-row__value--danger'
                            : tone === 'warn'
                              ? ' qt-row__value--warn'
                              : ''
                      }`}
                    >
                      {displayPct != null ? `${displayPct}%` : '—'}
                    </span>

                    <span className="qt-row__reset">
                      {countdown || '—'}
                    </span>
                  </span>
                </button>

                {density === 'detailed' && hasData && quota.windows && quota.windows.length > 0 && (
                  <div className="qt-subwindows">
                    {quota.windows.map((win, idx) => {
                      const { rem, used, exhausted, tone: winTone } = computeWindowValues(win);
                      const winPct = metricMode === 'used' ? used : rem;
                      const winReset = formatTimeUntil(win.timeUntilResetMs);

                      return (
                        <div
                          key={`${win.name}-${idx}`}
                          className="qt-subwin-row"
                          data-limited={exhausted ? 'true' : undefined}
                        >
                          <span className="qt-subwin-row__name" title={win.name}>
                            {win.name}
                          </span>
                          <span className="qt-subwin-row__metrics">
                            <span
                              className="qt-bar qt-bar--sub"
                              data-tone={winTone}
                              aria-hidden="true"
                            >
                              <span
                                className={`qt-bar__fill${
                                  winTone === 'danger'
                                    ? ' qt-bar__fill--danger'
                                    : winTone === 'warn'
                                      ? ' qt-bar__fill--warn'
                                      : ''
                                }`}
                                style={{ width: `${winPct}%` }}
                              />
                            </span>
                            <span
                              className={`qt-subwin-row__stat${
                                winTone === 'danger'
                                  ? ' qt-subwin-row__stat--danger'
                                  : winTone === 'warn'
                                    ? ' qt-subwin-row__stat--warn'
                                    : ''
                              }`}
                            >
                              {winPct}%{' '}
                              <span className="qt-subwin-row__unit">
                                {metricMode === 'used' ? 'used' : 'left'}
                              </span>
                            </span>
                            <span className="qt-subwin-row__reset">{winReset || '—'}</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {density === 'detailed' && isSelected && (staleNotice || showAccountBar || !hasData || activeIds.length > 1) && (
                  <div className="qt-detail-panel">
                    {activeIds.length > 1 && (
                      <div className="qt-bar-pref-row">
                        <span className="qt-bar-pref-row__label">Show in status bar</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isShownInBar}
                          aria-label={`Show ${label} in status bar`}
                          data-testid={`quota-show-in-bar-${id}`}
                          disabled={isOnlyVisibleInBar}
                          className={`qt-switch${isShownInBar ? ' qt-switch--on' : ''}`}
                          onClick={() => handleToggleShowInBar(id)}
                        >
                          <span className="qt-switch__thumb" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    {staleNotice && (
                      <div
                        data-testid="quota-stale-notice"
                        role="status"
                        title={staleNotice.detail}
                        className="qt-stale-banner"
                      >
                        <AlertTriangleIcon size={13} />
                        <span>{staleNotice.message}</span>
                      </div>
                    )}

                    {!hasData && diagnostic.detail && (
                      <div
                        className="qt-diag-note"
                        data-tone={
                          diagnostic.state === 'error'
                            ? 'danger'
                            : diagnostic.state === 'signed_out'
                              ? 'warn'
                              : 'neutral'
                        }
                      >
                        <span className="qt-diag-note__text">{diagnostic.detail}</span>
                        <button
                          type="button"
                          className="qt-text-link"
                          onClick={() => handleOpenSettings(id)}
                        >
                          {t('configure')}
                        </button>
                      </div>
                    )}

                    {showAccountBar && (
                      <div className="qt-account-bar">
                        <div className="qt-account-bar__row">
                          <div className="qt-account-bar__id">
                            <UserVaultIcon size={12} />
                            <span className="qt-account-bar__email" title={resolvedActiveEmail}>
                              {resolvedActiveEmail}
                            </span>
                            {vault.autoSwitchPolicy?.enabled && (
                              <span
                                className="qt-plan-pill"
                                data-tone={vault.autoSwitchRuntimeStatus?.paused ? 'warn' : 'neutral'}
                              >
                                {vault.autoSwitchRuntimeStatus?.paused
                                  ? 'Auto 0%: Paused'
                                  : 'Auto 0%: Active'}
                              </span>
                            )}
                          </div>
                          <QuotaAccountSwitcher
                            isAccountsExpanded={isAccountsExpanded}
                            accountsDropdownRef={accountsDropdownRef}
                            unregisteredLiveSession={vault.unregisteredLiveSession}
                            authTelemetry={vault.authTelemetry}
                            switchFeedback={vault.error || vault.notice}
                            isErrorFeedback={Boolean(vault.error)}
                            loadingAccounts={vault.loading}
                            savedAccounts={vault.profiles}
                            switchingAccountId={vault.switchingId}
                            saving={vault.saving}
                            renamingId={vault.renamingId}
                            closingProcesses={vault.closingProcesses}
                            lastFailedSwitch={vault.lastFailedSwitch}
                            onSwitchAccount={handleSwitchAccount}
                            onSaveCurrent={handleSaveCurrent}
                            onRenameProfile={handleRenameProfile}
                            onCloseResidualProcesses={handleCloseResidualProcesses}
                            onAlignIde={vault.alignIde}
                            onReauth={() => {
                              void guidedLoginCoordinator.start(id);
                            }}
                            onOpenSettings={handleOpenSettings}
                            selectedProvider={id}
                            onToggleAccounts={toggleAccountsExpanded}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Clean 2-link Footer */}
      <div className="qt-min-footer">
        {handleOpenUsage ? (
          <button
            type="button"
            className="qt-min-footer__link"
            data-testid="quota-popover-usage-btn"
            onClick={() => {
              onClose();
              handleOpenUsage();
            }}
          >
            Usage details &amp; history
          </button>
        ) : (
          <span />
        )}

        <button
          type="button"
          className="qt-min-footer__link"
          data-testid="quota-popover-manage-accounts-btn"
          onClick={() => handleOpenSettings(selectedProvider)}
        >
          Manage accounts…
        </button>
      </div>
    </motion.div>
  );

  return (
    <>
      {createPortal(
        <AnimatePresence>{phase === 'in' && popoverNode}</AnimatePresence>,
        document.body
      )}
      <AccountConfirmDialogs
        busyConfirm={vault.busyConfirm}
        deleteConfirmProfile={vault.deleteConfirmProfile}
        overwritePrompt={vault.overwritePrompt}
        saving={vault.saving}
        deletingId={vault.deletingId}
        switchingId={vault.switchingId}
        onConfirmBusy={async () => {
          const res = await vault.confirmBusySwitch();
          if (res?.success) void onRefresh();
        }}
        onCancelBusy={vault.cancelBusySwitch}
        onConfirmDelete={vault.confirmDeleteProfile}
        onCancelDelete={vault.cancelDeleteProfile}
        onConfirmOverwriteUpdate={async () => {
          const res = await vault.confirmOverwriteUpdate();
          if (res.success) void onRefresh();
        }}
        onConfirmOverwriteRename={async () => {
          const res = await vault.confirmOverwriteRename();
          if (res.success) void onRefresh();
        }}
        onCancelOverwrite={vault.cancelOverwritePrompt}
      />
    </>
  );
};
