import React, { useState, useEffect, useMemo } from 'react';
import { ArrowUp } from 'lucide-react';
import {
  getProviderConnectionMeta,
  openProviderPortal,
  saveVaultApiKey,
  removeVaultApiKey,
} from '../../lib/quota/connectionMethods';
import { openExternalLink } from '../../lib/terminalLinkNav';
import {
  getToolJobForEngine,
  isUpdateSupportedEngine,
  useAgentUpdates,
} from '../../lib/agentUpdates';
import { type ProviderDetectedSession } from '../../lib/quota/sessionDetection';
import { type CredentialStatusItem } from '../../lib/ipc';
import { useProviderRegistry } from '../../lib/providers/providerRegistry';
import { Icon } from '../ui/Icon';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import {
  TerminalIcon,
  KeyIcon,
  GlobeIcon,
  CopyIcon,
  CheckIcon,
  TrashIcon,
  ExternalLinkIcon,
  CheckCircleIcon,
  AlertCircleIcon,
} from '../views/settings/icons';

export interface ProviderConnectionPanelProps {
  providerId: string;
  detectedSession?: ProviderDetectedSession;
  vaultCredential?: CredentialStatusItem;
  onCredentialChanged?: () => void;
}

export const ProviderConnectionPanel: React.FC<ProviderConnectionPanelProps> = ({
  providerId,
  detectedSession,
  vaultCredential,
  onCredentialChanged,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const { descriptors } = useProviderRegistry();
  const meta = useMemo(
    () => getProviderConnectionMeta(providerId),
    [providerId, descriptors],
  );
  const [activeTab, setActiveTab] = useState<'cli' | 'apikey' | 'portal'>('cli');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const {
    summary: updatesSummary,
    activeJobs = {},
    triggerJob,
    refresh: refreshUpdates,
    isEngineUpdateDetectionEnabled,
    setEngineUpdateTracking,
  } = useAgentUpdates();
  const [isUpdating, setIsUpdating] = useState(false);
  const [jobStartError, setJobStartError] = useState<string | null>(null);

  // Switch default tab if provider only supports API Key (e.g. DeepSeek)
  useEffect(() => {
    if (meta && !meta.supportsCli && meta.supportsApiKey) {
      setActiveTab('apikey');
    } else {
      setActiveTab('cli');
    }
    setApiKeyInput('');
    setStatusMessage(null);
    setJobStartError(null);
  }, [providerId, meta]);

  if (!meta) return null;

  const handleCopy = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd(null), 2500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const handleCopyAndNavigateTerminal = async (cmd: string) => {
    await handleCopy(cmd);
    window.dispatchEvent(new CustomEvent('kite:navigate-mode', { detail: 'code' }));
  };

  const handleSaveApiKey = async () => {
    if (!apiKeyInput.trim()) return;
    setIsSaving(true);
    setStatusMessage(null);
    try {
      const ok = await saveVaultApiKey(providerId, apiKeyInput.trim());
      if (ok) {
        setStatusMessage({ text: t('apiKeySavedSuccess'), tone: 'ok' });
        setApiKeyInput('');
        onCredentialChanged?.();
      } else {
        setStatusMessage({ text: t('apiKeySaveFailed'), tone: 'error' });
      }
    } catch (err: any) {
      setStatusMessage({ text: err?.message || t('apiKeySaveError'), tone: 'error' });
    } finally {
      setIsSaving(false);
      setTimeout(() => setStatusMessage(null), 4000);
    }
  };

  const handleRemoveApiKey = async () => {
    setIsSaving(true);
    try {
      const ok = await removeVaultApiKey(providerId);
      if (ok) {
        setStatusMessage({ text: t('apiKeyRemovedSuccess'), tone: 'ok' });
        onCredentialChanged?.();
      } else {
        setStatusMessage({ text: t('apiKeyRemoveFailed'), tone: 'error' });
      }
    } catch (err: any) {
      setStatusMessage({ text: err?.message || t('apiKeyRemoveError'), tone: 'error' });
    } finally {
      setIsSaving(false);
      setTimeout(() => setStatusMessage(null), 3500);
    }
  };

  const isCliActive = detectedSession?.sessionType === 'cli_authenticated' || detectedSession?.sessionType === 'terminal_agent';
  const isVaultConfigured = vaultCredential?.isConfigured;

  return (
    <div className="qt-conn-panel">
      <div className="qt-conn-panel__header">
        <div>
          <h4 className="qt-conn-panel__title">{t('connectionOptionsFor', { name: meta.name })}</h4>
          <p className="qt-hint" style={{ margin: '2px 0 0' }}>
            {t('connectionOptionsDesc')}
          </p>
        </div>
      </div>

      {/* Tabs / Method Selector */}
      <div className="qt-conn-panel__tabs" role="tablist" aria-label={t('connectionMethodsAria')}>
        {meta.supportsCli ? (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'cli'}
            className="qt-conn-panel__tab-btn"
            data-active={activeTab === 'cli' ? '' : undefined}
            onClick={() => setActiveTab('cli')}
          >
            <TerminalIcon size={14} />
            <span>{t('cliTerminalSessionTab')}</span>
            {isCliActive ? (
              <span className="qt-chip" data-tone="ok" style={{ padding: '0 4px', fontSize: '9px', height: '14px' }}>
                <span className="qt-status-dot" data-tone="ok" />
                {t('active')}
              </span>
            ) : null}
          </button>
        ) : null}

        {meta.supportsApiKey ? (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'apikey'}
            className="qt-conn-panel__tab-btn"
            data-active={activeTab === 'apikey' ? '' : undefined}
            onClick={() => setActiveTab('apikey')}
          >
            <KeyIcon size={14} />
            <span>{t('apiKeyInVaultTab')}</span>
            {isVaultConfigured ? (
              <span className="qt-chip" data-tone="ok" style={{ padding: '0 4px', fontSize: '9px', height: '14px' }}>
                <span className="qt-status-dot" data-tone="ok" />
                {t('inVaultChip')}
              </span>
            ) : null}
          </button>
        ) : null}

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'portal'}
          className="qt-conn-panel__tab-btn"
          data-active={activeTab === 'portal' ? '' : undefined}
          onClick={() => setActiveTab('portal')}
        >
          <GlobeIcon size={14} />
          <span>{t('consoleAndLinksTab')}</span>
        </button>
      </div>

      {/* Feedback banner */}
      {statusMessage ? (
        <div
          className="qt-banner"
          data-tone={statusMessage.tone === 'ok' ? 'ok' : 'error'}
          style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}
        >
          {statusMessage.tone === 'ok' ? (
            <CheckCircleIcon size={14} />
          ) : (
            <AlertCircleIcon size={14} />
          )}
          <span>{statusMessage.text}</span>
        </div>
      ) : null}

      {/* ── 1. CLI Tab ─────────────────────────────────────────────────── */}
      {activeTab === 'cli' && meta.supportsCli ? (
        <div className="qt-conn-panel__body">
          <div className="qt-spec-card">
            {/* Version & Update Lifecycle Section */}
            {(() => {
              const supportsUpdateChecks =
                typeof isUpdateSupportedEngine === 'function' && isUpdateSupportedEngine(providerId);
              const adv = updatesSummary?.advisories?.[providerId];
              if (!adv && !supportsUpdateChecks) return null;
              const isTrackingUpdates = isEngineUpdateDetectionEnabled
                ? isEngineUpdateDetectionEnabled(providerId)
                : true;
              const job =
                typeof getToolJobForEngine === 'function'
                  ? getToolJobForEngine(activeJobs, providerId)
                  : undefined;
              const isRunning = isUpdating || job?.status === 'running';
              const isSucceeded = !isRunning && job?.status === 'succeeded';
              const isFailed = !isRunning && (job?.status === 'failed' || Boolean(jobStartError));
              const failureMessage =
                jobStartError ||
                (job?.status === 'failed'
                  ? job.error || t('couldNotCompleteOperation')
                  : null);

              const runToolJob = async (action: 'update' | 'install') => {
                setJobStartError(null);
                setIsUpdating(true);
                try {
                  const started = await triggerJob(providerId, action);
                  if (started?.status === 'failed' && started.error) {
                    setJobStartError(started.error);
                  }
                } catch (err) {
                  const message =
                    err instanceof Error
                      ? err.message
                      : String(err || t('couldNotStartProcess'));
                  setJobStartError(message);
                } finally {
                  setIsUpdating(false);
                }
              };

              return (
                <div className="qt-lifecycle">
                  <div className="qt-lifecycle__head">
                    <span className="qt-spec-card__label qt-lifecycle__title">
                      {t('cliAgentStatus')}
                    </span>

                    {!isTrackingUpdates && adv?.state !== 'not_installed' ? (
                      <span className="qt-chip" data-tone="idle">
                        <span className="qt-status-dot" data-tone="idle" />
                        {t('updatesDetectionOff')}
                      </span>
                    ) : adv?.state === 'outdated' ? (
                      <span className="qt-chip" data-tone="warn">
                        <span className="qt-status-dot" data-tone="warn" />
                        {t('updateAvailable')}
                      </span>
                    ) : adv?.state === 'up_to_date' ? (
                      <span className="qt-chip" data-tone="ok">
                        <span className="qt-status-dot" data-tone="ok" />
                        {t('upToDate')}
                      </span>
                    ) : adv?.state === 'not_installed' ? (
                      <span className="qt-chip" data-tone="idle">
                        <span className="qt-status-dot" data-tone="idle" />
                        {t('notInstalled')}
                      </span>
                    ) : null}
                  </div>

                  {adv?.state === 'outdated' && isTrackingUpdates && (
                    <div className="qt-lifecycle__body">
                      <p className="qt-lifecycle__desc">
                        {t('newVersionAvailableFor')} <strong>{meta.name}</strong>.
                        {adv.currentVersion && adv.latestVersion ? (
                          <span className="qt-lifecycle__ver">
                            {t('installedColon')} <code>v{adv.currentVersion}</code> → {t('newColon')}{' '}
                            <strong className="qt-lifecycle__ver-next">v{adv.latestVersion}</strong>
                          </span>
                        ) : null}
                      </p>

                      <div className="qt-lifecycle__actions">
                        <button
                          type="button"
                          className="qt-button qt-button--primary"
                          disabled={isRunning}
                          onClick={() => void runToolJob('update')}
                        >
                          {isRunning ? (
                            <>
                              <span className="qt-lifecycle__spinner" aria-hidden="true" />
                              <span>{t('updatingInBackground')}</span>
                            </>
                          ) : isSucceeded ? (
                            <>
                              <CheckIcon size={13} />
                              <span>{t('updatedSuccessfully')}</span>
                            </>
                          ) : isFailed ? (
                            <>
                              <AlertCircleIcon size={13} />
                              <span>{t('retryUpdate')}</span>
                            </>
                          ) : (
                            <>
                              <Icon icon={ArrowUp} size={13} strokeWidth={2.2} />
                              <span>{t('updateToVersion', { version: adv.latestVersion })}</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          className="qt-button qt-button--ghost"
                          onClick={() => handleCopy(adv.updateCommand)}
                          title={t('copyUpdateCommand')}
                        >
                          {copiedCmd === adv.updateCommand ? (
                            <>
                              <CheckIcon size={13} />
                              <span>{t('copied')}</span>
                            </>
                          ) : (
                            <>
                              <CopyIcon size={13} />
                              <span>{t('copyCommandWithText', { cmd: adv.updateCommand })}</span>
                            </>
                          )}
                        </button>
                      </div>

                      {job?.lastLine && isRunning && (
                        <div className="qt-lifecycle__log">{job.lastLine}</div>
                      )}

                      {isFailed && failureMessage && (
                        <div className="qt-banner qt-lifecycle__error" data-tone="error" role="alert">
                          <AlertCircleIcon size={14} />
                          <span>{failureMessage}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {adv && adv.state !== 'not_installed' && (!isTrackingUpdates || adv.state === 'up_to_date') && (
                    <div className="qt-lifecycle__uptodate">
                      <span className="qt-lifecycle__uptodate-ver">
                        {t('installedVersionColon')} <strong>v{adv.currentVersion || t('detectedFallback')}</strong>
                      </span>
                      {isTrackingUpdates && (
                        <button
                          type="button"
                          className="qt-button qt-button--ghost qt-lifecycle__check-btn"
                          onClick={() => refreshUpdates(true)}
                        >
                          {t('checkForUpdates')}
                        </button>
                      )}
                    </div>
                  )}

                  {adv?.state === 'not_installed' && (
                    <div className="qt-lifecycle__body">
                      <p className="qt-lifecycle__install-copy">
                        {t('binaryNotDetectedBefore')} <strong>{meta.name}</strong> {t('binaryNotDetectedAfter')}
                      </p>
                      <button
                        type="button"
                        className="qt-button qt-button--primary"
                        disabled={isRunning}
                        onClick={() => void runToolJob('install')}
                      >
                        {isRunning ? (
                          <>
                            <span className="qt-lifecycle__spinner" aria-hidden="true" />
                            <span>{t('installingInBackground')}</span>
                          </>
                        ) : isFailed ? (
                          <span>{t('retryInstallation')}</span>
                        ) : (
                          <span>{t('installProviderCli', { name: meta.name })}</span>
                        )}
                      </button>

                      {job?.lastLine && isRunning && (
                        <div className="qt-lifecycle__log">{job.lastLine}</div>
                      )}

                      {isFailed && failureMessage && (
                        <div className="qt-banner qt-lifecycle__error" data-tone="error" role="alert">
                          <AlertCircleIcon size={14} />
                          <span>{failureMessage}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {supportsUpdateChecks && (
                    <div className="qt-lifecycle__tracking">
                      <div className="qt-lifecycle__tracking-copy">
                        <span className="qt-lifecycle__tracking-title">{t('detectUpdatesTitle')}</span>
                        <span className="qt-lifecycle__tracking-desc">{t('detectUpdatesDesc')}</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        className="ui-switch"
                        aria-checked={isTrackingUpdates}
                        aria-label={t('detectUpdatesAria', { name: meta.name })}
                        data-testid={`provider-update-tracking-${providerId}`}
                        onClick={() => setEngineUpdateTracking?.(providerId, !isTrackingUpdates)}
                      >
                        <span aria-hidden="true" className="ui-switch__knob" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="qt-cli-row">
              <span className="qt-spec-card__label">{t('signInCommand')}</span>
              {isCliActive ? (
                <span className="qt-chip" data-tone="ok">
                  <span className="qt-status-dot" data-tone="ok" />
                  {t('sessionDetected')}
                </span>
              ) : (
                <span className="qt-chip" data-tone="idle">
                  <span className="qt-status-dot" data-tone="idle" />
                  {t('notSignedIn')}
                </span>
              )}
            </div>

            <p style={{ margin: '6px 0 8px', fontSize: '12px', color: 'var(--text-secondary)' }}>
              {t('runCommandToSignIn', { name: meta.name })}
            </p>

            <div className="qt-cmd">
              <code>{meta.cliCommand}</code>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  className="qt-button qt-button--primary"
                  onClick={() => handleCopy(meta.cliCommand!)}
                >
                  {copiedCmd === meta.cliCommand ? (
                    <>
                      <CheckIcon size={13} />
                      <span>{t('copied')}</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon size={13} />
                      <span>{t('copyCommand')}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="qt-button qt-button--ghost"
                  onClick={() => handleCopyAndNavigateTerminal(meta.cliCommand!)}
                  title={t('copyAndGoToTerminalTitle')}
                >
                  <TerminalIcon size={13} />
                  <span>{t('copyAndGoToTerminal')}</span>
                </button>
              </div>
            </div>
          </div>

          {meta.cliInstallCommand ? (
            <div className="qt-spec-card" style={{ marginTop: '8px' }}>
              <span className="qt-spec-card__label">{t('dontHaveInstalled', { name: meta.name })}</span>
              <p style={{ margin: '4px 0 8px', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                {t('installWithPowershell')}
              </p>
              <div className="qt-cmd">
                <code>{meta.cliInstallCommand}</code>
                <button
                  type="button"
                  className="qt-button qt-button--ghost"
                  onClick={() => handleCopy(meta.cliInstallCommand!)}
                >
                  {copiedCmd === meta.cliInstallCommand ? (
                    <>
                      <CheckIcon size={13} />
                      <span>{t('copied')}</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon size={13} />
                      <span>{t('copyInstallCommand')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ── 2. API Key Tab ──────────────────────────────────────────────── */}
      {activeTab === 'apikey' && meta.supportsApiKey ? (
        <div className="qt-conn-panel__body">
          <div className="qt-spec-card">
            <span className="qt-spec-card__label">{t('apiKeySavedInKiteVault')}</span>
            <p style={{ margin: '4px 0 8px', fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {meta.apiKeyHelp} {t('apiKeyVaultHelpSuffix')}
            </p>

            {isVaultConfigured ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 12px',
                  borderRadius: 'var(--control-radius, 8px)',
                  background: 'var(--glass-field-bg, var(--vl-surface-canvas))',
                  border: '1px solid var(--glass-inner-border, var(--block-stroke))',
                  marginBottom: '10px',
                }}
              >
                <div>
                  <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                    {t('sourceColon')} {vaultCredential?.source === 'vault' ? t('kiteLocalVault') : t('environmentVariable')}
                  </div>
                  <code style={{ fontSize: '12px', fontWeight: 600 }}>
                    {vaultCredential?.preview || '••••••••••••••••'}
                  </code>
                </div>
                {vaultCredential?.source === 'vault' ? (
                  <button
                    type="button"
                    className="qt-button qt-button--ghost"
                    onClick={handleRemoveApiKey}
                    disabled={isSaving}
                    style={{ color: 'var(--status-failed)' }}
                  >
                    <TrashIcon size={13} />
                    <span>{t('delete')}</span>
                  </button>
                ) : (
                  <span className="qt-chip" data-tone="ok">
                    <span className="qt-status-dot" data-tone="ok" />
                    {t('definedOnSystem')}
                  </span>
                )}
              </div>
            ) : null}

            <div className="qt-form">
              <input
                className="qt-input"
                type="password"
                autoComplete="off"
                placeholder={meta.apiKeyPlaceholder}
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
              />
              <div className="qt-form__actions" style={{ marginTop: '8px' }}>
                <button
                  type="button"
                  className="qt-button qt-button--primary"
                  onClick={handleSaveApiKey}
                  disabled={isSaving || !apiKeyInput.trim()}
                >
                  <KeyIcon size={13} />
                  <span>
                    {isSaving ? t('saving') : isVaultConfigured ? t('updateKey') : t('saveKeyToVault')}
                  </span>
                </button>
                <button
                  type="button"
                  className="qt-button qt-button--ghost"
                  onClick={() => openProviderPortal(providerId)}
                  title={t('getKeyFromOfficialPortal')}
                >
                  <span>{t('getKeyInPortal', { portal: meta.portalLabel })}</span>
                  <ExternalLinkIcon size={13} />
                </button>
              </div>
            </div>
          </div>

          {meta.envVars && meta.envVars.length > 0 ? (
            <div className="qt-spec-card" style={{ marginTop: '8px' }}>
              <span className="qt-spec-card__label">{t('recognizedEnvVars')}</span>
              <p style={{ margin: '4px 0 6px', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                {t('envVarsHintBefore')} <code>.env</code> {t('envVarsHintAfter')}
              </p>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {meta.envVars.map((v) => (
                  <code key={v} style={{ fontSize: '11px', padding: '2px 6px', borderRadius: '4px', background: 'var(--chip-fill)' }}>
                    {v}
                  </code>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ── 3. Portal Tab ───────────────────────────────────────────────── */}
      {activeTab === 'portal' ? (
        <div className="qt-conn-panel__body">
          <div className="qt-spec-card">
            <span className="qt-spec-card__label">{t('officialConsolePortal')}</span>
            <p style={{ margin: '4px 0 10px', fontSize: '12px', color: 'var(--text-secondary)' }}>
              {t('officialPortalDesc', { name: meta.name, vendor: meta.vendor })}
            </p>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="qt-button qt-button--primary"
                onClick={() => openProviderPortal(providerId)}
              >
                <span>{t('openPortal', { portal: meta.portalLabel })}</span>
                <ExternalLinkIcon size={13} />
              </button>
              {meta.cliDocUrl ? (
                <button
                  type="button"
                  className="qt-button qt-button--ghost"
                  onClick={() => openExternalLink(meta.cliDocUrl!)}
                >
                  <span>{t('viewOfficialDocs')}</span>
                  <ExternalLinkIcon size={13} />
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
