import React, { useEffect, useState } from 'react';
import {
  guidedLoginCoordinator,
  isSameAccountProvider,
  useGuidedLoginState,
} from '../../../lib/accounts/guidedLoginCoordinator';
import {
  formatSplitBrainDetail,
  isSplitBrainActive,
  quotaKeyForProvider,
} from '../../../lib/accounts/accountVaultStore';
import { useAccountVault } from '../../../lib/accounts/useAccountVault';
import {
  getMultiAccountProviders,
  useProviderRegistry,
} from '../../../lib/providers/providerRegistry';
import { subscriptionQuotaManager } from '../../../lib/quota/quotaManager';
import type { ProviderQuotaStatus } from '../../../lib/quota/types';
import {
  AccountConfirmDialogs,
  AccountSwitchErrorActions,
  GuidedLoginErrorActions,
  PencilIcon,
  RefreshSmallIcon,
  resolveAuthModeLabel,
  resolveCredentialHealthBadge,
} from '../../accounts/AccountVaultUI';
import { AutoSwitchSettingsPanel } from '../../accounts/AutoSwitchSettingsPanel';
import { BrandLogo } from '../../ui/BrandLogo';
import { SparklesIcon } from './icons';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

/** Providers whose local session can be snapshotted into the account vault. */
export const MULTI_ACCOUNT_PROVIDERS: { id: string; label: string }[] = getMultiAccountProviders();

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
  return resetAt ? translate(settingsRuntimeMessages, 'quotasResetsRaw', { resetAt }, locale) : null;
}

export interface AccountVaultProps {
  onChanged?: () => void;
  quotas?: Record<string, ProviderQuotaStatus>;
}

export const AccountVault: React.FC<AccountVaultProps> = ({ onChanged, quotas: externalQuotas }) => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const { descriptors } = useProviderRegistry();
  const multiAccountProviders = React.useMemo(() => {
    const list = getMultiAccountProviders();
    return list.length > 0 ? list : MULTI_ACCOUNT_PROVIDERS;
  }, [descriptors]);
  const [provider, setProvider] = useState<string>(multiAccountProviders[0]?.id ?? 'antigravity');
  const [label, setLabel] = useState('');
  const [manualSaveError, setManualSaveError] = useState<string | null>(null);
  const [manualSaveSucceeded, setManualSaveSucceeded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState('');
  const [refreshingQuota, setRefreshingQuota] = useState(false);
  const [liveQuotas, setLiveQuotas] = useState<Record<string, ProviderQuotaStatus>>(() =>
    externalQuotas ??
    (typeof subscriptionQuotaManager?.getAllQuotas === 'function'
      ? subscriptionQuotaManager.getAllQuotas()
      : {})
  );

  const vault = useAccountVault(provider, { autoLoad: true });
  const loginState = useGuidedLoginState();
  const matchesLoginProvider = isSameAccountProvider(loginState.provider, provider);
  const isConnectingNew =
    matchesLoginProvider &&
    (loginState.phase === 'preparing' ||
      loginState.phase === 'waiting' ||
      loginState.phase === 'saving');

  const providerLabel = multiAccountProviders.find((p) => p.id === provider)?.label ?? provider;

  useEffect(() => {
    setEditingId(null);
    setEditingLabel('');
    setManualSaveError(null);
    setManualSaveSucceeded(false);
    vault.clearFeedback();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  useEffect(() => {
    if (!vault.error) setManualSaveError(null);
  }, [vault.error]);

  useEffect(() => {
    if (!vault.notice) setManualSaveSucceeded(false);
  }, [vault.notice]);

  useEffect(() => {
    if (externalQuotas !== undefined) return;
    if (typeof subscriptionQuotaManager?.subscribe !== 'function') return;
    return subscriptionQuotaManager.subscribe((data) => setLiveQuotas(data));
  }, [externalQuotas]);

  const handleSwitch = async (id: string, opts?: { force?: boolean }) => {
    const res = await vault.switchAccount(id, opts);
    if (res.success) {
      onChanged?.();
    }
  };

  const handleCloseResidualProcesses = async () => {
    const res = await vault.closeResidualProcesses();
    if (res.success) {
      onChanged?.();
    }
    return res;
  };

  const handleSave = async (overrideLabel?: string) => {
    const isManualSave = overrideLabel === undefined;
    if (isManualSave) {
      setManualSaveError(null);
      setManualSaveSucceeded(false);
    }
    const res = await vault.saveCurrentAccount(
      overrideLabel ?? label,
      { source: overrideLabel ? 'unregistered' : 'manual' }
    );
    if (res.success) {
      if (isManualSave) {
        setLabel('');
        setManualSaveSucceeded(true);
      }
      onChanged?.();
    } else if (isManualSave && !res.prompted && res.error) {
      setManualSaveError(res.error);
    }
  };

  const handleConnectNewAccount = async () => {
    if (isConnectingNew) return;
    vault.clearFeedback();
    await guidedLoginCoordinator.start(provider);
  };

  const handleStartRename = (id: string, currentLabel: string) => {
    setEditingId(id);
    setEditingLabel(currentLabel);
  };

  const handleCommitRename = async (id: string) => {
    const res = await vault.renameProfile(id, editingLabel);
    if (res.success) {
      setEditingId(null);
      setEditingLabel('');
      onChanged?.();
    }
  };

  const handleRefreshActiveQuota = async () => {
    if (refreshingQuota) return;
    setRefreshingQuota(true);
    try {
      await vault.refreshQuota();
      onChanged?.();
    } finally {
      setRefreshingQuota(false);
    }
  };

  const effectiveQuotas = externalQuotas ?? liveQuotas;
  const activeLiveQuota = effectiveQuotas[quotaKeyForProvider(provider)];
  const authModeLabel =
    provider === 'antigravity' ? resolveAuthModeLabel(vault.authTelemetry) : null;
  const splitBrain = provider === 'antigravity' && isSplitBrainActive(vault.authTelemetry);
  const splitBrainDetail = splitBrain ? formatSplitBrainDetail(vault.authTelemetry) : null;

  return (
    <div className="qt-vault">
      <div className="qt-segment" role="tablist" aria-label={t('subagentsProviderLabel')}>
        {multiAccountProviders.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={provider === p.id}
            className="qt-segment__item"
            data-active={provider === p.id ? '' : undefined}
            onClick={() => setProvider(p.id)}
          >
            <BrandLogo engine={p.id} size={14} />
            <span>{p.label}</span>
          </button>
        ))}
      </div>

      {vault.error ? (
        <div
          className="qt-banner"
          data-tone="error"
          role="alert"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}
        >
          <span>{vault.error}</span>
          <AccountSwitchErrorActions
            lastFailedSwitch={vault.lastFailedSwitch}
            closingProcesses={vault.closingProcesses}
            onCloseResidualProcesses={handleCloseResidualProcesses}
            onReauth={() => void handleConnectNewAccount()}
            onRetry={handleSwitch}
          />
        </div>
      ) : null}
      {vault.notice ? <div className="qt-banner" data-tone="ok">{vault.notice}</div> : null}

      {matchesLoginProvider && loginState.phase === 'waiting' ? (
        <div
          className="qt-banner"
          data-tone={loginState.timedOut ? 'warn' : 'ok'}
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}
        >
          <div>
            <div>
              {loginState.timedOut
                ? loginState.notice
                : t('vaultWaitingLogin', { cmd: loginState.loginCommand || 'agy acp --login' })}
            </div>
            {!loginState.timedOut && loginState.notice ? (
              <div style={{ fontSize: '11px', opacity: 0.85, marginTop: '2px' }}>{loginState.notice}</div>
            ) : null}
          </div>
          <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
            {loginState.timedOut ? (
              <button
                type="button"
                className="qt-button qt-button--primary"
                onClick={() => void guidedLoginCoordinator.retryWaiting()}
              >
                {t('commonRetry')}
              </button>
            ) : null}
            <button
              type="button"
              className="qt-button"
              onClick={() => void guidedLoginCoordinator.cancelAndRestore()}
            >
              {t('vaultCancelAndRestore')}
            </button>
          </div>
        </div>
      ) : null}

      {matchesLoginProvider && (loginState.phase === 'done' || loginState.phase === 'cancelled') && loginState.notice ? (
        <div className="qt-banner" data-tone="ok">{loginState.notice}</div>
      ) : null}

      {matchesLoginProvider && loginState.phase === 'error' && loginState.error ? (
        <div
          className="qt-banner"
          data-tone="error"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}
        >
          <span>{loginState.error}</span>
          <GuidedLoginErrorActions
            canCloseProcesses={loginState.canCloseProcesses}
            closingProcesses={loginState.closingProcesses}
            canForceStart={loginState.canForceStart}
            onCloseResidualProcesses={() => guidedLoginCoordinator.closeResidualProcessesAndRetry(provider)}
            onForceStart={() => guidedLoginCoordinator.start(provider, { force: true })}
          />
        </div>
      ) : null}

      {vault.unregisteredLiveSession ? (
        <div className="qt-banner" data-tone="warn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <SparklesIcon size={13} />
              <span>{t('vaultUnregisteredTitle')}</span>
            </strong>{' '}
            <code>{vault.unregisteredLiveSession.email}</code>
            <div style={{ fontSize: '11px', opacity: 0.85, marginTop: '2px' }}>
              {t('vaultUnregisteredDesc', { provider: providerLabel })}
            </div>
          </div>
          <button
            type="button"
            className="qt-button qt-button--primary qt-button--md"
            style={{ whiteSpace: 'nowrap' }}
            disabled={vault.saving}
            onClick={() => void handleSave(vault.unregisteredLiveSession!.email)}
          >
            {t('vaultSaveToVault')}
          </button>
        </div>
      ) : null}

      {vault.loading && vault.profiles.length === 0 ? (
        <div className="qt-empty">{t('vaultLoadingAccounts')}</div>
      ) : vault.profiles.length === 0 ? (
        <div className="qt-empty">
          <strong>{t('vaultEmptyTitle', { provider: providerLabel })}</strong>
          <span>{t('vaultEmptyDesc')}</span>
        </div>
      ) : (
        <div className="qt-accounts">
          {vault.profiles.map((prof) => {
            const isEditing = editingId === prof.id;
            const isSwitching = vault.switchingId === prof.id;
            const health = resolveCredentialHealthBadge(prof);
            // Never copy active account's live quota onto inactive cards.
            const livePct =
              prof.isActive && activeLiveQuota?.isAvailable && activeLiveQuota.primaryRemainingPercent != null
                ? Math.round(activeLiveQuota.primaryRemainingPercent)
                : null;
            const pct =
              livePct !== null
                ? livePct
                : prof.primaryRemainingPercent != null
                ? Math.round(prof.primaryRemainingPercent)
                : null;
            const reset = formatReset(
              prof.isActive && activeLiveQuota?.timeUntilResetMs != null
                ? activeLiveQuota.timeUntilResetMs
                : prof.timeUntilResetMs,
              prof.isActive && activeLiveQuota?.primaryResetAt
                ? activeLiveQuota.primaryResetAt
                : prof.primaryResetAt,
              locale
            );

            return (
              <article key={prof.id} className="qt-account" data-active={prof.isActive ? '' : undefined}>
                <header className="qt-account__head">
                  <div className="qt-account__avatar-lockup">
                    <span className="qt-account__avatar" aria-hidden="true">
                      {(prof.label || '?').trim().charAt(0).toUpperCase()}
                    </span>
                    <span className="qt-account__provider-badge">
                      <BrandLogo engine={provider} size={13} />
                    </span>
                  </div>
                  <div className="qt-account__id">
                    {isEditing ? (
                      <form
                        className="qt-account__rename-row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleCommitRename(prof.id);
                        }}
                      >
                        <input
                          type="text"
                          className="qt-input qt-input--md"
                          aria-label={t('vaultRenameInputAria', { label: prof.label })}
                          value={editingLabel}
                          autoFocus
                          onChange={(e) => setEditingLabel(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              setEditingId(null);
                            }
                          }}
                        />
                        <button
                          type="submit"
                          className="qt-button qt-button--primary"
                          disabled={vault.renamingId === prof.id}
                        >
                          {t('commonSave')}
                        </button>
                        <button
                          type="button"
                          className="qt-button"
                          onClick={() => setEditingId(null)}
                        >
                          {t('commonCancel')}
                        </button>
                      </form>
                    ) : (
                      <div className="qt-account__name">
                        <span>{prof.label}</span>
                        <button
                          type="button"
                          className="qt-icon-button"
                          aria-label={t('vaultRenameProfileAria', { label: prof.label })}
                          title={t('vaultRenameProfileTitle')}
                          onClick={() => handleStartRename(prof.id, prof.label)}
                        >
                          <PencilIcon size={12} />
                        </button>
                        {prof.isActive ? (
                          <span className="qt-chip" data-tone="ok">{t('vaultActiveChip')}</span>
                        ) : null}
                      </div>
                    )}
                    <div className="qt-account__meta">{prof.email || t('vaultNoEmailDetected')}</div>
                  </div>
                </header>

                <div className="qt-account__badges">
                  {prof.planName ? <div className="qt-account__plan">{prof.planName}</div> : null}
                  {health ? (
                    <span className="qt-chip" data-tone={health.tone}>
                      {health.label}
                    </span>
                  ) : null}
                  {prof.isActive && authModeLabel ? (
                    <span className="qt-chip" data-tone="info">
                      {authModeLabel}
                    </span>
                  ) : null}
                  {prof.isActive && splitBrain ? (
                    <span className="qt-chip" data-tone="warn">
                      {t('vaultSplitBrainChip')}
                    </span>
                  ) : null}
                </div>

                {prof.isActive && splitBrain ? (
                  <div className="qt-account__split-box">
                    <span>{splitBrainDetail || t('vaultSplitBrainFallback')}</span>
                    <button
                      type="button"
                      className="qt-button"
                      disabled={Boolean(vault.switchingId)}
                      onClick={() => void vault.alignIde()}
                    >
                      {t('vaultAlignIde')}
                    </button>
                  </div>
                ) : null}

                <div className="qt-account__quota">
                  {pct !== null ? (
                    <>
                      <div className="qt-account__quota-row">
                        <span className="qt-account__pct" data-tone={toneFor(pct)}>{pct}%</span>
                        <span className="qt-account__hint">{t('vaultAvailableSuffix')}</span>
                        {prof.isActive ? (
                          <button
                            type="button"
                            className="qt-icon-button"
                            style={{ marginLeft: 'auto' }}
                            disabled={refreshingQuota}
                            aria-label={t('vaultRefreshQuotaAria')}
                            title={t('vaultRefreshQuotaTitle')}
                            onClick={() => void handleRefreshActiveQuota()}
                          >
                            <RefreshSmallIcon size={12} />
                          </button>
                        ) : null}
                      </div>
                      <div className="qt-meter" data-tone={toneFor(pct)}>
                        <span style={{ width: `${Math.max(2, pct)}%` }} />
                      </div>
                      {reset ? <div className="qt-account__hint">{reset}</div> : null}
                    </>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                      <span className="qt-account__hint">
                        {prof.isActive
                          ? t('vaultQuotaUnavailableActive')
                          : t('vaultQuotaActivateHint')}
                      </span>
                      {prof.isActive ? (
                        <button
                          type="button"
                          className="qt-icon-button"
                          disabled={refreshingQuota}
                          aria-label={t('vaultRefreshQuotaAria')}
                          title={t('vaultRefreshQuotaTitle')}
                          onClick={() => void handleRefreshActiveQuota()}
                        >
                          <RefreshSmallIcon size={12} />
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>

                <footer className="qt-account__actions">
                  {prof.isActive ? (
                    <span className="qt-account__hint">
                      {isSwitching ? t('vaultSwitchingAndVerifying') : t('vaultInUseNow')}
                    </span>
                  ) : (
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="qt-button qt-button--primary"
                        disabled={isSwitching || Boolean(vault.switchingId)}
                        onClick={() => void handleSwitch(prof.id)}
                      >
                        {isSwitching ? t('vaultSwitchingAndVerifying') : t('vaultActivate')}
                      </button>
                      {health?.needsReauth ? (
                        <button
                          type="button"
                          className="qt-button"
                          disabled={isConnectingNew}
                          onClick={() => void handleConnectNewAccount()}
                        >
                          {t('vaultReauthenticate')}
                        </button>
                      ) : null}
                    </div>
                  )}
                  <button
                    type="button"
                    className="qt-button qt-button--ghost"
                    onClick={() => vault.requestDeleteProfile(prof)}
                    title={t('vaultDeleteTitle')}
                  >
                    {t('commonDelete')}
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      <AutoSwitchSettingsPanel
        variant="full"
        provider={provider}
        profiles={vault.profiles}
        policy={vault.autoSwitchPolicy}
        status={vault.autoSwitchRuntimeStatus}
        pendingConfirmations={vault.pendingAutoSwitchConfirmations}
        saving={vault.autoSwitchSaving}
        resuming={vault.autoSwitchResuming}
        closingProcesses={vault.closingProcesses}
        onUpdatePolicy={vault.updateAutoSwitchPolicy}
        onToggleAccountEligibility={vault.toggleAccountAutoSwitchEligibility}
        onMoveAccountPriority={vault.moveAccountAutoSwitchPriority}
        onResume={vault.resumeAutoSwitch}
        onCloseResidualProcesses={async () => {
          const res = await vault.closeResidualProcesses();
          if (res?.success && vault.autoSwitchRuntimeStatus.paused) {
            await vault.resumeAutoSwitch();
          }
        }}
        onConfirmPending={(item, selectedModelId) =>
          vault.confirmPendingAutoSwitch({
            confirmationId: item.confirmationId,
            ...(selectedModelId ? { selectedModelId } : {}),
            ...(item.reason === 'busy_terminals_ask' ? { forceBusy: true } : {}),
          })
        }
        onDismissPending={(confirmationId) =>
          vault.dismissPendingAutoSwitch(confirmationId)
        }
      />

      <div className="qt-save">
        <div className="qt-save__copy">
          <h4>{t('vaultSaveCurrentTitle', { provider: providerLabel })}</h4>
          <p>{t('vaultSaveCurrentDesc')}</p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', width: '100%' }}>
          <input
            className="qt-input qt-input--md"
            type="text"
            style={{ flex: 1 }}
            placeholder={t('vaultAccountNamePlaceholder')}
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
              if (manualSaveError) setManualSaveError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSave();
            }}
          />
          <button
            type="button"
            className="qt-button qt-button--primary qt-button--md"
            style={{ whiteSpace: 'nowrap' }}
            disabled={vault.saving}
            onClick={() => void handleSave()}
          >
            {vault.saving ? t('commonSaving') : t('vaultSaveSession')}
          </button>
          <button
            type="button"
            className="qt-button qt-button--md"
            style={{ whiteSpace: 'nowrap' }}
            disabled={isConnectingNew}
            onClick={() => void handleConnectNewAccount()}
          >
            {isConnectingNew ? t('vaultPreparing') : t('vaultConnectNewAccount')}
          </button>
        </div>
        {manualSaveError ? (
          <div
            className="qt-banner"
            data-tone="error"
            aria-live="polite"
            style={{ gridColumn: '1 / -1' }}
          >
            {manualSaveError}
          </div>
        ) : null}
        {manualSaveSucceeded && vault.notice ? (
          <div
            className="qt-banner"
            data-tone="ok"
            aria-live="polite"
            style={{ gridColumn: '1 / -1' }}
          >
            {vault.notice}
          </div>
        ) : null}
      </div>

      {provider === 'antigravity' ? (
        <details className="qt-howto">
          <summary>{t('vaultHowtoSummary')}</summary>
          <ol>
            <li>
              {t('vaultHowtoStep1Before')} <strong>{t('vaultConnectNewAccount')}</strong>{' '}
              {t('vaultHowtoStep1Middle')} <code>agy acp --login</code>.
            </li>
            <li>{t('vaultHowtoStep2')}</li>
            <li>{t('vaultHowtoStep3')}</li>
          </ol>
          <p>{t('vaultHowtoNote')}</p>
        </details>
      ) : null}

      <AccountConfirmDialogs
        busyConfirm={vault.busyConfirm}
        deleteConfirmProfile={vault.deleteConfirmProfile}
        overwritePrompt={vault.overwritePrompt}
        saving={vault.saving}
        deletingId={vault.deletingId}
        switchingId={vault.switchingId}
        onConfirmBusy={async () => {
          const res = await vault.confirmBusySwitch();
          if (res?.success) onChanged?.();
        }}
        onCancelBusy={vault.cancelBusySwitch}
        onConfirmDelete={async () => {
          const res = await vault.confirmDeleteProfile();
          if (res.success) onChanged?.();
        }}
        onCancelDelete={vault.cancelDeleteProfile}
        onConfirmOverwriteUpdate={async () => {
          const res = await vault.confirmOverwriteUpdate();
          if (res.success) {
            setLabel('');
            onChanged?.();
          }
        }}
        onConfirmOverwriteRename={async () => {
          const res = await vault.confirmOverwriteRename();
          if (res.success) {
            setLabel('');
            onChanged?.();
          }
        }}
        onCancelOverwrite={vault.cancelOverwritePrompt}
      />
    </div>
  );
};
