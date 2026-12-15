import React from 'react';
import type { ProviderQuotaStatus } from '../../../lib/quota/types';
import { PROVIDER_LABELS } from '../../../lib/quota/types';
import { BrandLogo } from '../../views/agents/engineMetadata';
import { QuotaProgressRing } from '../QuotaProgressRing';
import { QuotaAccountSwitcher } from '../QuotaAccountSwitcher';
import { formatDetailedReset } from '../../../lib/quota/useResetCountdownClock';
import { getQuotaRefreshNotice, type QuotaRefreshNotice } from '../../../lib/quota/providerState';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  ClockIcon,
  LayersIcon,
  PlusIcon,
  SettingsGearIcon,
  UserVaultIcon,
} from '../../titlebar/TopbarPopoverIcons';
import type {
  AntigravityAuthTelemetry,
  AutoSwitchPolicy,
  AutoSwitchRuntimeStatus,
  PendingAutoSwitchConfirmation,
  SavedAccountProfile,
} from '../../../types';
import type { FailedSwitchState } from '../../../lib/accounts/accountVaultStore';
import { AutoSwitchStatusBanner } from '../../accounts/AutoSwitchSettingsPanel';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

const QuotaStaleBanner: React.FC<{ notice: QuotaRefreshNotice | null }> = ({ notice }) => {
  if (!notice) return null;
  return (
    <div
      data-testid="quota-stale-notice"
      role="status"
      title={notice.detail}
      className="qt-stale-banner"
    >
      <AlertTriangleIcon size={13} />
      <span>{notice.message}</span>
    </div>
  );
};

export interface QuotaPopoverContentProps {
  activeIdsCount: number;
  selectedProvider: string;
  currentQuota: ProviderQuotaStatus | null;
  diagnostic: {
    state: 'ok' | 'detected' | 'signed_out' | 'error' | 'not_installed';
    statusLabel: string;
    detail?: string | null;
  };
  remPct: number | null;
  resetCountdown: string | null;
  savedAccounts: SavedAccountProfile[];
  unregisteredLiveSession: { email: string; planName?: string | null } | null;
  authTelemetry?: AntigravityAuthTelemetry | null;
  isAccountsExpanded: boolean;
  accountsDropdownRef: React.RefObject<HTMLDivElement | null>;
  switchFeedback: string | null;
  isErrorFeedback?: boolean;
  loadingAccounts: boolean;
  switchingAccountId: string | null;
  saving?: boolean;
  renamingId?: string | null;
  closingProcesses?: boolean;
  lastFailedSwitch?: FailedSwitchState | null;
  autoSwitchPolicy?: AutoSwitchPolicy;
  autoSwitchRuntimeStatus?: AutoSwitchRuntimeStatus;
  pendingAutoSwitchConfirmations?: PendingAutoSwitchConfirmation[];
  autoSwitchResuming?: boolean;
  onSwitchAccount: (profileId: string) => Promise<void>;
  onSaveCurrent?: (label?: string) => Promise<boolean>;
  onRenameProfile?: (profileId: string, label: string) => Promise<boolean>;
  onCloseResidualProcesses?: () => void | Promise<unknown>;
  onResumeAutoSwitch?: () => void | Promise<unknown>;
  onAlignIde?: () => Promise<void>;
  onReauth?: () => void;
  onOpenSettings: (providerId?: string) => void;
  onToggleAccounts: () => void;
}

export const QuotaPopoverContent: React.FC<QuotaPopoverContentProps> = ({
  activeIdsCount,
  selectedProvider,
  currentQuota,
  diagnostic,
  remPct,
  resetCountdown,
  savedAccounts,
  unregisteredLiveSession,
  authTelemetry = null,
  isAccountsExpanded,
  accountsDropdownRef,
  switchFeedback,
  isErrorFeedback = false,
  loadingAccounts,
  switchingAccountId,
  saving = false,
  renamingId = null,
  closingProcesses = false,
  lastFailedSwitch = null,
  autoSwitchPolicy,
  autoSwitchRuntimeStatus,
  pendingAutoSwitchConfirmations = [],
  autoSwitchResuming = false,
  onSwitchAccount,
  onSaveCurrent,
  onRenameProfile,
  onCloseResidualProcesses,
  onResumeAutoSwitch,
  onAlignIde,
  onReauth,
  onOpenSettings,
  onToggleAccounts,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const activeNativeSessionLabel = t('activeNativeSession');
  const resolvedActiveEmail =
    savedAccounts.find((a) => a.isActive)?.email ||
    unregisteredLiveSession?.email ||
    authTelemetry?.cliEmail ||
    authTelemetry?.credEmail ||
    (currentQuota?.metadata?.email ? String(currentQuota.metadata.email) : null) ||
    activeNativeSessionLabel;

  const staleNotice = getQuotaRefreshNotice(currentQuota);

  const hasAutoSwitchStrip = Boolean(
    autoSwitchPolicy?.enabled ||
      autoSwitchRuntimeStatus?.paused ||
      pendingAutoSwitchConfirmations.length > 0
  );

  const heroTone =
    remPct != null && remPct < 20
      ? 'danger'
      : remPct != null && remPct < 45
        ? 'warn'
        : 'ok';

  const accountSwitcherBar = (
    <div className="qt-account-bar">
      <div className="qt-account-bar__row">
        <div className="qt-account-bar__id">
          <UserVaultIcon size={13} />
          <span className="qt-account-bar__label">{t('activeAccountColon')}</span>
          <span className="qt-account-bar__email" title={resolvedActiveEmail}>
            {resolvedActiveEmail}
          </span>
        </div>
        <QuotaAccountSwitcher
          isAccountsExpanded={isAccountsExpanded}
          accountsDropdownRef={accountsDropdownRef}
          unregisteredLiveSession={unregisteredLiveSession}
          authTelemetry={authTelemetry}
          switchFeedback={switchFeedback}
          isErrorFeedback={isErrorFeedback}
          loadingAccounts={loadingAccounts}
          savedAccounts={savedAccounts}
          switchingAccountId={switchingAccountId}
          saving={saving}
          renamingId={renamingId}
          closingProcesses={closingProcesses}
          lastFailedSwitch={lastFailedSwitch}
          onSwitchAccount={onSwitchAccount}
          onSaveCurrent={onSaveCurrent}
          onRenameProfile={onRenameProfile}
          onCloseResidualProcesses={onCloseResidualProcesses}
          onAlignIde={onAlignIde}
          onReauth={onReauth}
          onOpenSettings={onOpenSettings}
          selectedProvider={selectedProvider}
          onToggleAccounts={onToggleAccounts}
        />
      </div>

      {hasAutoSwitchStrip ? (
        <div className="qt-autoswitch-strip">
          <div className="qt-autoswitch-strip__head">
            <span
              className="qt-chip"
              data-tone={
                autoSwitchRuntimeStatus?.paused
                  ? 'warn'
                  : pendingAutoSwitchConfirmations.length > 0
                    ? 'warn'
                    : 'ok'
              }
            >
              {autoSwitchRuntimeStatus?.paused
                ? t('autoZeroPaused')
                : pendingAutoSwitchConfirmations.length > 0
                  ? t('autoZeroConfirm')
                  : t('autoZeroActive')}
            </span>
            <button
              type="button"
              className="qt-text-link"
              onClick={() => onOpenSettings(selectedProvider)}
            >
              {t('configure')}
            </button>
          </div>
          {autoSwitchRuntimeStatus ? (
            <AutoSwitchStatusBanner
              status={autoSwitchRuntimeStatus}
              resuming={autoSwitchResuming}
              closingProcesses={closingProcesses}
              pendingCount={pendingAutoSwitchConfirmations.length}
              compact
              onResume={onResumeAutoSwitch}
              onCloseResidualProcesses={onCloseResidualProcesses}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const resolvedPlanLabel = (() => {
    const meta = currentQuota?.metadata;
    const raw = meta?.planType ?? meta?.planName ?? meta?.plan ?? meta?.tier;
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
  })();

  const showHeroMeta = Boolean(
    resolvedPlanLabel ||
      currentQuota?.metadata?.email ||
      resolvedActiveEmail !== activeNativeSessionLabel
  );

  return (
    <div className="qt-pop-body scroll-quiet">
      {activeIdsCount === 0 ? (
        <div className="tp-empty">
          <span className="tp-empty__halo" aria-hidden="true">
            <LayersIcon size={18} />
          </span>
          <strong className="tp-empty__title">{t('noProvidersAddedYet')}</strong>
          <p className="tp-empty__desc">
            {t('noProvidersAddedDesc')}
          </p>
          <button
            type="button"
            className="tp-btn tp-btn--primary"
            onClick={() => onOpenSettings()}
          >
            <PlusIcon size={13} />
            <span>{t('addProvider')}</span>
          </button>
        </div>
      ) : (
        <>
          {/* Case 1: Active with real live quota windows */}
          {diagnostic.state === 'ok' && currentQuota && (
            <>
              <div className="qt-hero-card" data-tone={heroTone}>
                <div className="qt-hero-card__top">
                  <div className="qt-hero-identity">
                    <div className="qt-hero-ring">
                      <QuotaProgressRing
                        percentage={remPct ?? 100}
                        size={44}
                        strokeWidth={3.5}
                      />
                      <div className="qt-hero-ring__logo">
                        <BrandLogo engine={selectedProvider} size={17} />
                      </div>
                    </div>

                    <div className="qt-hero-copy">
                      <div className="qt-hero-title-row">
                        <span className="qt-hero-name">{currentQuota.displayName}</span>
                        <span
                          className={`tp-pill ${
                            staleNotice ? 'tp-pill--warning' : 'tp-pill--accent'
                          }`}
                        >
                          {staleNotice ? t('unresponsive') : t('online')}
                        </span>
                      </div>
                      <div className="qt-hero-reset">
                        <ClockIcon size={11} />
                        <span>
                          {resetCountdown
                            ? t('resetsInCountdown', { countdown: resetCountdown })
                            : formatDetailedReset(currentQuota.timeUntilResetMs)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="qt-hero-metric">
                    <div className="qt-hero-pct">{remPct}%</div>
                    <div className="qt-hero-window-label">
                      {currentQuota.metadata?.primaryWindowLabel
                        ? String(currentQuota.metadata.primaryWindowLabel)
                        : currentQuota.metadata?.primaryWindow === '5h'
                          ? t('fiveHourLimit')
                          : t('remaining')}
                    </div>
                  </div>
                </div>

                {showHeroMeta && (
                  <div className="qt-hero-meta">
                    {resolvedPlanLabel && (
                      <span className="tp-pill tp-pill--chip tp-pill--accent">
                        {t('planLabel', { plan: resolvedPlanLabel })}
                      </span>
                    )}
                    {(currentQuota.metadata?.email || resolvedActiveEmail !== activeNativeSessionLabel) && (
                      <span className="qt-hero-email">
                        {resolvedActiveEmail !== activeNativeSessionLabel
                          ? resolvedActiveEmail
                          : String(currentQuota.metadata?.email)}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <QuotaStaleBanner notice={staleNotice} />

              {/* Account Switcher Bar */}
              {accountSwitcherBar}

              {/* Individual windows breakdown */}
              {currentQuota.windows && currentQuota.windows.length > 0 && (
                <div className="qt-windows">
                  <div className="tp-eyebrow">{t('modelWindowsAndLimits')}</div>

                  {currentQuota.windows.map((win, idx) => {
                    const rem = Math.round(win.remainingFraction * 100);
                    const used = Math.round(win.usagePercent);
                    const statClass =
                      rem < 20
                        ? 'qt-window-row__stat qt-window-row__stat--danger'
                        : rem < 45
                          ? 'qt-window-row__stat qt-window-row__stat--warn'
                          : 'qt-window-row__stat';
                    const fillClass =
                      used > 80
                        ? 'tp-meter__fill qt-window-fill--danger'
                        : used > 55
                          ? 'tp-meter__fill qt-window-fill--warn'
                          : 'tp-meter__fill qt-window-fill--ok';

                    return (
                      <div key={idx} className="qt-window-row">
                        <div className="qt-window-row__head">
                          <span className="qt-window-row__name" title={win.name}>
                            {win.name}
                          </span>
                          <span className={statClass}>
                            {t('remainingUsedRow', { rem, used })}
                          </span>
                        </div>

                        <div className="tp-meter">
                          <div className={fillClass} style={{ width: `${used}%` }} />
                        </div>

                        {win.timeUntilResetMs != null && win.timeUntilResetMs > 0 && (
                          <div className="qt-window-row__reset">
                            <ClockIcon size={10} />
                            <span>{formatDetailedReset(win.timeUntilResetMs)}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Case 2: Detected locally */}
          {diagnostic.state === 'detected' && (
            <div className="qt-diag-card" data-tone="info">
              <div className="qt-diag-card__head">
                <div className="qt-diag-card__pedestal">
                  <BrandLogo engine={selectedProvider} size={18} />
                </div>
                <div className="qt-diag-card__copy">
                  <div className="qt-hero-title-row">
                    <span className="qt-hero-name">
                      {PROVIDER_LABELS[selectedProvider] || selectedProvider}
                    </span>
                    <span className="tp-pill tp-pill--accent">{t('activeLocalSession')}</span>
                  </div>
                  <div className="tp-popover__subtitle">
                    {currentQuota?.metadata?.source
                      ? String(currentQuota.metadata.source)
                      : t('detectedCliTool')}
                  </div>
                </div>
              </div>

              <div className="qt-diag-card__callout">
                {t('noLiveQuotaApiCallout')}
              </div>

              <QuotaStaleBanner notice={staleNotice} />

              <button
                type="button"
                className="qt-text-link"
                onClick={() => onOpenSettings(selectedProvider)}
              >
                <span>{t('viewConfigurationDetails')}</span>
                <ArrowRightIcon size={12} />
              </button>
            </div>
          )}

          {/* Case 3: Error / Session Required / Not configured */}
          {(diagnostic.state === 'signed_out' ||
            diagnostic.state === 'error' ||
            diagnostic.state === 'not_installed') && (
            <div
              className="qt-diag-card"
              data-tone={
                diagnostic.state === 'error'
                  ? 'danger'
                  : diagnostic.state === 'signed_out'
                    ? 'warn'
                    : 'neutral'
              }
            >
              <div className="qt-diag-card__head">
                <div className="qt-diag-card__pedestal">
                  <BrandLogo engine={selectedProvider} size={18} />
                </div>

                <div className="qt-diag-card__copy">
                  <div className="qt-hero-title-row">
                    <span className="qt-hero-name">
                      {PROVIDER_LABELS[selectedProvider] || selectedProvider}
                    </span>
                    <span
                      className={`tp-pill ${
                        diagnostic.state === 'error'
                          ? 'tp-pill--danger'
                          : diagnostic.state === 'signed_out'
                            ? 'tp-pill--warning'
                            : ''
                      }`}
                    >
                      {diagnostic.statusLabel}
                    </span>
                  </div>

                  <p className="qt-diag-card__detail">{diagnostic.detail}</p>
                </div>
              </div>

              <div>
                <button
                  type="button"
                  className="tp-btn tp-btn--primary"
                  onClick={() => onOpenSettings(selectedProvider)}
                >
                  <SettingsGearIcon size={12} />
                  <span>{t('configureProvider', { provider: PROVIDER_LABELS[selectedProvider] || selectedProvider })}</span>
                </button>
              </div>
            </div>
          )}

          {diagnostic.state !== 'ok' &&
            (savedAccounts.length > 0 || Boolean(unregisteredLiveSession)) &&
            accountSwitcherBar}
        </>
      )}
    </div>
  );
};
