import React, { useMemo, useState } from 'react';
import '../views/settings/quotas-tab.css';
import type {
  AutoSwitchPolicy,
  AutoSwitchRuntimeStatus,
  PendingAutoSwitchConfirmation,
  SavedAccountProfile,
} from '../../types';
import { resolveOrderedAutoSwitchProfiles } from '../../lib/accounts/accountVaultStore';
import { formatTimeUntil } from '../../lib/quota/useResetCountdownClock';
import { translate, useMessages, type AppLocale } from '../../lib/i18n';
import { settingsRuntimeMessages } from '../../lib/i18n/messages/settingsRuntime';

export interface AutoSwitchPauseSummary {
  title: string;
  detail?: string;
  tone: 'warn' | 'error';
}

export function formatAutoSwitchPauseMessage(
  status: AutoSwitchRuntimeStatus,
  locale?: AppLocale
): AutoSwitchPauseSummary {
  switch (status.pauseReason) {
    case 'ALL_ACCOUNTS_EXHAUSTED': {
      const resetMs =
        typeof status.nextResetMs === 'number' && Number.isFinite(status.nextResetMs)
          ? status.nextResetMs
          : status.nextResetAt
            ? Date.parse(status.nextResetAt) - Date.now()
            : null;
      const resetCountdown =
        resetMs != null && Number.isFinite(resetMs) ? formatTimeUntil(resetMs) : null;
      return {
        title: translate(settingsRuntimeMessages, 'autoSwitchPauseExhaustedTitle', undefined, locale),
        detail: resetCountdown
          ? translate(
              settingsRuntimeMessages,
              'autoSwitchPauseExhaustedCountdown',
              { countdown: resetCountdown },
              locale
            )
          : status.nextResetAt
            ? translate(
                settingsRuntimeMessages,
                'autoSwitchPauseExhaustedAt',
                { date: status.nextResetAt },
                locale
              )
            : translate(settingsRuntimeMessages, 'autoSwitchPauseExhaustedDetail', undefined, locale),
        tone: 'warn',
      };
    }
    case 'CIRCUIT_BREAKER_PAUSED':
      return {
        title: translate(settingsRuntimeMessages, 'autoSwitchPauseCircuitTitle', undefined, locale),
        detail: translate(
          settingsRuntimeMessages,
          'autoSwitchPauseCircuitDetail',
          { count: status.recentSwitchCount },
          locale
        ),
        tone: 'error',
      };
    case 'IDE_PROCESS_BUSY':
      return {
        title: translate(settingsRuntimeMessages, 'autoSwitchPauseIdeTitle', undefined, locale),
        detail: status.baseAppTitles?.length
          ? translate(
              settingsRuntimeMessages,
              'autoSwitchPauseIdeApps',
              { apps: status.baseAppTitles.join(', ') },
              locale
            )
          : translate(settingsRuntimeMessages, 'autoSwitchPauseIdeDetail', undefined, locale),
        tone: 'error',
      };
    case 'RESIDUAL_PROCESSES_BLOCKING':
      return {
        title: translate(settingsRuntimeMessages, 'autoSwitchPauseResidualTitle', undefined, locale),
        detail:
          status.residualProcessCount && status.residualProcessCount > 0
            ? translate(
                settingsRuntimeMessages,
                'autoSwitchPauseResidualCount',
                { count: status.residualProcessCount },
                locale
              )
            : translate(settingsRuntimeMessages, 'autoSwitchPauseResidualDetail', undefined, locale),
        tone: 'error',
      };
    case 'BUSY_TERMINALS_DEFERRED':
      return {
        title: translate(settingsRuntimeMessages, 'autoSwitchPauseBusyTitle', undefined, locale),
        detail: translate(settingsRuntimeMessages, 'autoSwitchPauseBusyDetail', undefined, locale),
        tone: 'warn',
      };
    default:
      return {
        title: translate(settingsRuntimeMessages, 'autoSwitchPauseDefaultTitle', undefined, locale),
        detail:
          status.pauseReason ||
          translate(settingsRuntimeMessages, 'autoSwitchPauseDefaultDetail', undefined, locale),
        tone: 'warn',
      };
  }
}

export interface AutoSwitchStatusBannerProps {
  status: AutoSwitchRuntimeStatus;
  resuming?: boolean;
  closingProcesses?: boolean;
  pendingCount?: number;
  compact?: boolean;
  onResume?: () => void | Promise<unknown>;
  onCloseResidualProcesses?: () => void | Promise<unknown>;
}

export const AutoSwitchStatusBanner: React.FC<AutoSwitchStatusBannerProps> = ({
  status,
  resuming = false,
  closingProcesses = false,
  pendingCount = 0,
  compact = false,
  onResume,
  onCloseResidualProcesses,
}) => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const inCooldown =
    !status.paused &&
    typeof status.cooldownUntilMs === 'number' &&
    status.cooldownUntilMs > Date.now();
  const cooldownSeconds = inCooldown
    ? Math.max(1, Math.ceil((status.cooldownUntilMs! - Date.now()) / 1000))
    : 0;

  if (!status.paused && !inCooldown && pendingCount === 0) {
    return null;
  }

  const pauseCopy = status.paused ? formatAutoSwitchPauseMessage(status, locale) : null;
  const showCloseResidual =
    status.paused &&
    status.pauseReason === 'RESIDUAL_PROCESSES_BLOCKING' &&
    Boolean(onCloseResidualProcesses);

  return (
    <div className={`qt-auto-banners${compact ? ' qt-auto-banners--compact' : ''}`}>
      {pauseCopy ? (
        <div
          className="qt-banner qt-auto-banner"
          data-tone={pauseCopy.tone}
          role="status"
        >
          <div className="qt-auto-banner__copy">
            <strong>{pauseCopy.title}</strong>
            {pauseCopy.detail ? (
              <span className="qt-auto-banner__detail">{pauseCopy.detail}</span>
            ) : null}
          </div>
          <div className="qt-auto-banner__actions">
            {showCloseResidual ? (
              <button
                type="button"
                className="qt-button qt-button--sm qt-button--danger"
                disabled={closingProcesses || resuming}
                onClick={() => void onCloseResidualProcesses?.()}
              >
                {closingProcesses ? t('autoSwitchClosing') : t('autoSwitchCloseAntigravity')}
              </button>
            ) : null}
            {onResume ? (
              <button
                type="button"
                className="qt-button qt-button--sm qt-button--primary"
                disabled={resuming || closingProcesses}
                onClick={() => void onResume()}
              >
                {resuming ? t('autoSwitchResuming') : t('autoSwitchResume')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {inCooldown ? (
        <div className="qt-banner qt-auto-banner" data-tone="warn">
          <div className="qt-auto-banner__copy">
            <strong>{t('autoSwitchCooldownTitle', { seconds: cooldownSeconds })}</strong>
            <span className="qt-auto-banner__detail">
              {t('autoSwitchCooldownDesc')}
            </span>
          </div>
        </div>
      ) : null}

      {pendingCount > 0 ? (
        <div className="qt-banner qt-auto-banner" data-tone="warn">
          <div className="qt-auto-banner__copy">
            <strong>
              {pendingCount === 1
                ? t('autoSwitchPendingOne')
                : t('autoSwitchPendingMany', { count: pendingCount })}
            </strong>
            <span className="qt-auto-banner__detail">
              {t('autoSwitchPendingDesc')}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export interface AutoSwitchSettingsPanelProps {
  variant?: 'full' | 'compact';
  provider: string;
  profiles: SavedAccountProfile[];
  policy: AutoSwitchPolicy;
  status: AutoSwitchRuntimeStatus;
  pendingConfirmations?: PendingAutoSwitchConfirmation[];
  saving?: boolean;
  resuming?: boolean;
  closingProcesses?: boolean;
  onUpdatePolicy: (patch: Partial<AutoSwitchPolicy>) => void | Promise<unknown>;
  onToggleAccountEligibility: (accountId: string) => void | Promise<unknown>;
  onMoveAccountPriority: (
    accountId: string,
    direction: 'up' | 'down'
  ) => void | Promise<unknown>;
  onResume: () => void | Promise<unknown>;
  onCloseResidualProcesses?: () => void | Promise<unknown>;
  onConfirmPending?: (
    confirmation: PendingAutoSwitchConfirmation,
    selectedModelId?: string
  ) => void | Promise<unknown>;
  onDismissPending?: (confirmationId: string) => void | Promise<unknown>;
}

export const AutoSwitchSettingsPanel: React.FC<AutoSwitchSettingsPanelProps> = ({
  variant = 'full',
  provider: _provider,
  profiles,
  policy,
  status,
  pendingConfirmations = [],
  saving = false,
  resuming = false,
  closingProcesses = false,
  onUpdatePolicy,
  onToggleAccountEligibility,
  onMoveAccountPriority,
  onResume,
  onCloseResidualProcesses,
  onConfirmPending,
  onDismissPending,
}) => {
  const { t } = useMessages(settingsRuntimeMessages);
  const [compactExpanded, setCompactExpanded] = useState(false);
  const [fullExpanded, setFullExpanded] = useState(false);
  const isCompact = variant === 'compact';
  const showBody = isCompact
    ? compactExpanded
    : policy.enabled ||
      status.paused ||
      pendingConfirmations.length > 0 ||
      fullExpanded;

  const orderedProfiles = useMemo(
    () => resolveOrderedAutoSwitchProfiles(profiles, policy.priorityOrder),
    [profiles, policy.priorityOrder]
  );

  const excludedSet = useMemo(
    () => new Set(policy.excludedAccountIds || []),
    [policy.excludedAccountIds]
  );

  const eligibleCount = useMemo(
    () => orderedProfiles.filter((prof) => !excludedSet.has(prof.id)).length,
    [orderedProfiles, excludedSet]
  );

  const stateChip = status.paused
    ? { label: t('autoSwitchChipPaused'), tone: 'warn' as const }
    : pendingConfirmations.length > 0
      ? { label: t('autoSwitchChipConfirm'), tone: 'warn' as const }
      : policy.enabled
        ? { label: t('autoSwitchChipActive'), tone: 'ok' as const }
        : { label: t('autoSwitchChipInactive'), tone: undefined };

  return (
    <section
      className={`qt-auto-panel${isCompact ? ' qt-auto-panel--compact' : ''}`}
      aria-label={t('autoSwitchPanelAria')}
    >
      <header className="qt-auto-panel__header">
        <div className="qt-auto-panel__heading">
          <div className="qt-auto-panel__title-row">
            <h4 className="qt-auto-panel__title">{t('autoSwitchTitle')}</h4>
            <span className="qt-chip" data-tone={stateChip.tone}>
              {stateChip.label}
            </span>
          </div>
          <p className="qt-auto-panel__subtitle">
            {policy.enabled
              ? eligibleCount === 1
                ? t('autoSwitchEnabledOne')
                : t('autoSwitchEnabledMany', { count: eligibleCount })
              : t('autoSwitchDisabledDesc')}
          </p>
        </div>

        <div className="qt-auto-panel__header-actions">
          {isCompact ? (
            <button
              type="button"
              className="qt-button qt-button--sm"
              aria-expanded={compactExpanded}
              onClick={() => setCompactExpanded((prev) => !prev)}
            >
              {t('autoSwitchOptions')}
            </button>
          ) : !policy.enabled && !status.paused && pendingConfirmations.length === 0 ? (
            <button
              type="button"
              className="qt-button qt-button--sm"
              aria-expanded={fullExpanded}
              onClick={() => setFullExpanded((prev) => !prev)}
            >
              {t('autoSwitchConfigureRules')}
            </button>
          ) : null}
          <button
            type="button"
            role="switch"
            aria-checked={policy.enabled}
            aria-label={t('autoSwitchTitle')}
            className="ui-switch"
            disabled={saving}
            onClick={() => void onUpdatePolicy({ enabled: !policy.enabled })}
          >
            <span aria-hidden="true" className="ui-switch__knob" />
          </button>
        </div>
      </header>

      <AutoSwitchStatusBanner
        status={status}
        resuming={resuming}
        closingProcesses={closingProcesses}
        pendingCount={pendingConfirmations.length}
        compact={isCompact}
        onResume={onResume}
        onCloseResidualProcesses={onCloseResidualProcesses}
      />

      {showBody ? (
        <div className="qt-auto-panel__body">
          <div className="qt-auto-grid">
            <label className="qt-auto-field">
              <span>{t('autoSwitchStrategyLabel')}</span>
              <select
                aria-label={t('autoSwitchStrategyLabel')}
                className="qt-input qt-auto-select"
                value={policy.selectionStrategy}
                disabled={saving}
                onChange={(e) =>
                  void onUpdatePolicy({
                    selectionStrategy: e.target
                      .value as AutoSwitchPolicy['selectionStrategy'],
                  })
                }
              >
                <option value="highest_quota">{t('autoSwitchStrategyHighestQuota')}</option>
                <option value="priority_order">{t('autoSwitchStrategyPriorityOrder')}</option>
              </select>
            </label>

            <label className="qt-auto-field">
              <span>{t('autoSwitchMismatchLabel')}</span>
              <select
                aria-label={t('autoSwitchMismatchLabel')}
                className="qt-input qt-auto-select"
                value={policy.modelMismatchPolicy}
                disabled={saving}
                onChange={(e) =>
                  void onUpdatePolicy({
                    modelMismatchPolicy: e.target
                      .value as AutoSwitchPolicy['modelMismatchPolicy'],
                  })
                }
              >
                <option value="confirm_notification">
                  {t('autoSwitchMismatchConfirm')}
                </option>
                <option value="auto_fallback">
                  {t('autoSwitchMismatchFallback')}
                </option>
              </select>
            </label>

            <label className="qt-auto-field">
              <span>{t('autoSwitchBusyTerminalsLabel')}</span>
              <select
                aria-label={t('autoSwitchBusyTerminalsLabel')}
                className="qt-input qt-auto-select"
                value={policy.busyTerminalsPolicy}
                disabled={saving}
                onChange={(e) =>
                  void onUpdatePolicy({
                    busyTerminalsPolicy: e.target
                      .value as AutoSwitchPolicy['busyTerminalsPolicy'],
                  })
                }
              >
                <option value="wait_idle">{t('autoSwitchBusyWaitIdle')}</option>
                <option value="ask">{t('autoSwitchBusyAsk')}</option>
                <option value="interrupt">{t('autoSwitchBusyInterrupt')}</option>
              </select>
            </label>
          </div>

          <label className="qt-auto-checkbox">
            <input
              type="checkbox"
              checked={policy.autoContinueChatTurn}
              disabled={saving}
              onChange={(e) =>
                void onUpdatePolicy({ autoContinueChatTurn: e.target.checked })
              }
            />
            <span>{t('autoSwitchResumeTurn')}</span>
          </label>

          {orderedProfiles.length > 0 ? (
            <div className="qt-auto-accounts">
              <div className="qt-auto-accounts__head">
                <span className="qt-auto-accounts__label">
                  {t('autoSwitchEligibleHead')}
                </span>
                {policy.selectionStrategy !== 'priority_order' ? (
                  <span className="qt-hint">
                    {t('autoSwitchOrderOnlyManual')}
                  </span>
                ) : null}
              </div>

              <div className="qt-auto-accounts__list">
                {orderedProfiles.map((prof, idx) => {
                  const isExcluded = excludedSet.has(prof.id);
                  const disableReorder =
                    saving || policy.selectionStrategy !== 'priority_order';
                  return (
                    <div
                      key={prof.id}
                      className="qt-auto-account-row"
                      data-excluded={isExcluded ? 'true' : undefined}
                    >
                      <label className="qt-auto-account-row__toggle">
                        <input
                          type="checkbox"
                          aria-label={t('autoSwitchIncludeAria', { label: prof.label })}
                          checked={!isExcluded}
                          disabled={saving}
                          onChange={() => void onToggleAccountEligibility(prof.id)}
                        />
                        <span className="qt-auto-account-row__order">#{idx + 1}</span>
                        <span className="qt-auto-account-row__name">{prof.label}</span>
                        {prof.email ? (
                          <span className="qt-auto-account-row__email">{prof.email}</span>
                        ) : null}
                      </label>

                      <div className="qt-auto-account-row__controls">
                        {prof.planName ? (
                          <span className="qt-chip">{prof.planName}</span>
                        ) : null}
                        <button
                          type="button"
                          className="qt-button qt-button--sm"
                          aria-label={t('autoSwitchMoveUpAria', { label: prof.label })}
                          disabled={disableReorder || idx === 0}
                          onClick={() => void onMoveAccountPriority(prof.id, 'up')}
                          title={t('autoSwitchMoveUpTitle')}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="qt-button qt-button--sm"
                          aria-label={t('autoSwitchMoveDownAria', { label: prof.label })}
                          disabled={disableReorder || idx === orderedProfiles.length - 1}
                          onClick={() => void onMoveAccountPriority(prof.id, 'down')}
                          title={t('autoSwitchMoveDownTitle')}
                        >
                          ↓
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {pendingConfirmations.length > 0 && (onConfirmPending || onDismissPending) ? (
            <div className="qt-auto-pending-list">
              {pendingConfirmations.map((item) => {
                const targetModel =
                  item.suggestedFallbackModel || item.availableTargetModels[0];
                return (
                  <div key={item.confirmationId} className="qt-auto-pending-item">
                    <div className="qt-auto-pending-item__copy">
                      <strong>
                        {t('autoSwitchPendingItemTitle', {
                          from: item.fromAccountLabel || t('autoSwitchPendingCurrentFallback'),
                          to: item.toAccountLabel || item.toAccountId,
                        })}
                      </strong>
                      <span>
                        {targetModel
                          ? t('autoSwitchSuggestedModel', { model: targetModel })
                          : t('autoSwitchNeedsConfirmation')}
                      </span>
                    </div>
                    <div className="qt-auto-pending-item__actions">
                      {onConfirmPending ? (
                        <button
                          type="button"
                          className="qt-button qt-button--sm qt-button--primary"
                          onClick={() => void onConfirmPending(item, targetModel)}
                        >
                          {t('autoSwitchConfirmSwitch')}
                        </button>
                      ) : null}
                      {onDismissPending ? (
                        <button
                          type="button"
                          className="qt-button qt-button--sm"
                          onClick={() => void onDismissPending(item.confirmationId)}
                        >
                          {t('commonDismiss')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};
