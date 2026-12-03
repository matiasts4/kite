import React, { useState, useEffect } from 'react';
import { ArrowUp } from 'lucide-react';
import {
  getProviderConnectionMeta,
  openProviderPortal,
  saveVaultApiKey,
  removeVaultApiKey,
} from '../../lib/quota/connectionMethods';
import { openExternalLink } from '../../lib/terminalLinkNav';
import { getToolJobForEngine, useAgentUpdates } from '../../lib/agentUpdates';
import { type ProviderDetectedSession } from '../../lib/quota/sessionDetection';
import { type CredentialStatusItem } from '../../lib/ipc';
import { Icon } from '../ui/Icon';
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
  const meta = getProviderConnectionMeta(providerId);
  const [activeTab, setActiveTab] = useState<'cli' | 'apikey' | 'portal'>('cli');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const { summary: updatesSummary, activeJobs, triggerJob, refresh: refreshUpdates } = useAgentUpdates();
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
        setStatusMessage({ text: 'API key saved and encrypted in your vault.', tone: 'ok' });
        setApiKeyInput('');
        onCredentialChanged?.();
      } else {
        setStatusMessage({ text: 'Could not save the key.', tone: 'error' });
      }
    } catch (err: any) {
      setStatusMessage({ text: err?.message || 'Error saving key.', tone: 'error' });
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
        setStatusMessage({ text: 'Key removed from vault.', tone: 'ok' });
        onCredentialChanged?.();
      } else {
        setStatusMessage({ text: 'Could not remove the key.', tone: 'error' });
      }
    } catch (err: any) {
      setStatusMessage({ text: err?.message || 'Error removing key.', tone: 'error' });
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
          <h4 className="qt-conn-panel__title">Connection options for {meta.name}</h4>
          <p className="qt-hint" style={{ margin: '2px 0 0' }}>
            You can connect this provider via a local session or save an API key directly.
          </p>
        </div>
      </div>

      {/* Tabs / Method Selector */}
      <div className="qt-conn-panel__tabs" role="tablist" aria-label="Connection methods">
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
            <span>CLI / Terminal Session</span>
            {isCliActive ? (
              <span className="qt-chip" data-tone="ok" style={{ padding: '0 4px', fontSize: '9px', height: '14px' }}>
                <span className="qt-status-dot" data-tone="ok" />
                Active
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
            <span>API Key in Vault</span>
            {isVaultConfigured ? (
              <span className="qt-chip" data-tone="ok" style={{ padding: '0 4px', fontSize: '9px', height: '14px' }}>
                <span className="qt-status-dot" data-tone="ok" />
                In Vault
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
          <span>Console & Links</span>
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
            {updatesSummary?.advisories[providerId] && (() => {
              const adv = updatesSummary.advisories[providerId];
              const job = getToolJobForEngine(activeJobs, providerId);
              const isRunning = isUpdating || job?.status === 'running';
              const isSucceeded = !isRunning && job?.status === 'succeeded';
              const isFailed = !isRunning && (job?.status === 'failed' || Boolean(jobStartError));
              const failureMessage =
                jobStartError ||
                (job?.status === 'failed'
                  ? job.error || 'Could not complete operation.'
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
                      : String(err || 'Could not start process.');
                  setJobStartError(message);
                } finally {
                  setIsUpdating(false);
                }
              };

              return (
                <div className="qt-lifecycle">
                  <div className="qt-lifecycle__head">
                    <span className="qt-spec-card__label qt-lifecycle__title">
                      CLI / Agent Status
                    </span>

                    {adv.state === 'outdated' ? (
                      <span className="qt-chip" data-tone="warn">
                        <span className="qt-status-dot" data-tone="warn" />
                        Update available
                      </span>
                    ) : adv.state === 'up_to_date' ? (
                      <span className="qt-chip" data-tone="ok">
                        <span className="qt-status-dot" data-tone="ok" />
                        Up to date
                      </span>
                    ) : adv.state === 'not_installed' ? (
                      <span className="qt-chip" data-tone="idle">
                        <span className="qt-status-dot" data-tone="idle" />
                        Not installed
                      </span>
                    ) : null}
                  </div>

                  {adv.state === 'outdated' && (
                    <div className="qt-lifecycle__body">
                      <p className="qt-lifecycle__desc">
                        New version available for <strong>{meta.name}</strong>.
                        {adv.currentVersion && adv.latestVersion ? (
                          <span className="qt-lifecycle__ver">
                            Installed: <code>v{adv.currentVersion}</code> → New:{' '}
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
                              <span>Updating in background...</span>
                            </>
                          ) : isSucceeded ? (
                            <>
                              <CheckIcon size={13} />
                              <span>Updated successfully!</span>
                            </>
                          ) : isFailed ? (
                            <>
                              <AlertCircleIcon size={13} />
                              <span>Retry update</span>
                            </>
                          ) : (
                            <>
                              <Icon icon={ArrowUp} size={13} strokeWidth={2.2} />
                              <span>Update to v{adv.latestVersion}</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          className="qt-button qt-button--ghost"
                          onClick={() => handleCopy(adv.updateCommand)}
                          title="Copy update command"
                        >
                          {copiedCmd === adv.updateCommand ? (
                            <>
                              <CheckIcon size={13} />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <CopyIcon size={13} />
                              <span>Copy command ({adv.updateCommand})</span>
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

                  {adv.state === 'up_to_date' && (
                    <div className="qt-lifecycle__uptodate">
                      <span className="qt-lifecycle__uptodate-ver">
                        Installed version: <strong>v{adv.currentVersion || 'detected'}</strong>
                      </span>
                      <button
                        type="button"
                        className="qt-button qt-button--ghost qt-lifecycle__check-btn"
                        onClick={() => refreshUpdates(true)}
                      >
                        Check for updates
                      </button>
                    </div>
                  )}

                  {adv.state === 'not_installed' && (
                    <div className="qt-lifecycle__body">
                      <p className="qt-lifecycle__install-copy">
                        The <strong>{meta.name}</strong> binary was not detected on your system. You can install it in one click:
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
                            <span>Installing in background...</span>
                          </>
                        ) : isFailed ? (
                          <span>Retry installation</span>
                        ) : (
                          <span>Install {meta.name} CLI</span>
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
                </div>
              );
            })()}

            <div className="qt-cli-row">
              <span className="qt-spec-card__label">Sign-in command</span>
              {isCliActive ? (
                <span className="qt-chip" data-tone="ok">
                  <span className="qt-status-dot" data-tone="ok" />
                  Session detected
                </span>
              ) : (
                <span className="qt-chip" data-tone="idle">
                  <span className="qt-status-dot" data-tone="idle" />
                  Not signed in
                </span>
              )}
            </div>

            <p style={{ margin: '6px 0 8px', fontSize: '12px', color: 'var(--text-secondary)' }}>
              Run the following command in your terminal to sign in with your {meta.name} account:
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
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon size={13} />
                      <span>Copy command</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="qt-button qt-button--ghost"
                  onClick={() => handleCopyAndNavigateTerminal(meta.cliCommand!)}
                  title="Copies the command and switches to Kite terminal view"
                >
                  <TerminalIcon size={13} />
                  <span>Copy & go to Terminal</span>
                </button>
              </div>
            </div>
          </div>

          {meta.cliInstallCommand ? (
            <div className="qt-spec-card" style={{ marginTop: '8px' }}>
              <span className="qt-spec-card__label">Don&apos;t have {meta.name} installed?</span>
              <p style={{ margin: '4px 0 8px', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                Install it with PowerShell by running:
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
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon size={13} />
                      <span>Copy install command</span>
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
            <span className="qt-spec-card__label">API key saved in Kite vault</span>
            <p style={{ margin: '4px 0 8px', fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {meta.apiKeyHelp} Encrypted locally on your machine and used to check limits or run agents.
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
                    Source: {vaultCredential?.source === 'vault' ? 'Kite local vault' : 'Environment variable'}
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
                    <span>Delete</span>
                  </button>
                ) : (
                  <span className="qt-chip" data-tone="ok">
                    <span className="qt-status-dot" data-tone="ok" />
                    Defined on system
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
                    {isSaving ? 'Saving…' : isVaultConfigured ? 'Update key' : 'Save key to vault'}
                  </span>
                </button>
                <button
                  type="button"
                  className="qt-button qt-button--ghost"
                  onClick={() => openProviderPortal(providerId)}
                  title="Get key from official portal"
                >
                  <span>Get key in {meta.portalLabel}</span>
                  <ExternalLinkIcon size={13} />
                </button>
              </div>
            </div>
          </div>

          {meta.envVars && meta.envVars.length > 0 ? (
            <div className="qt-spec-card" style={{ marginTop: '8px' }}>
              <span className="qt-spec-card__label">Recognized environment variables</span>
              <p style={{ margin: '4px 0 6px', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                If you prefer setting variables on your OS or <code>.env</code> file:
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
            <span className="qt-spec-card__label">Official Console & Portal</span>
            <p style={{ margin: '4px 0 10px', fontSize: '12px', color: 'var(--text-secondary)' }}>
              Go directly to the {meta.name} ({meta.vendor}) portal to manage your subscription, check billing, or generate access keys.
            </p>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="qt-button qt-button--primary"
                onClick={() => openProviderPortal(providerId)}
              >
                <span>Open {meta.portalLabel}</span>
                <ExternalLinkIcon size={13} />
              </button>
              {meta.cliDocUrl ? (
                <button
                  type="button"
                  className="qt-button qt-button--ghost"
                  onClick={() => openExternalLink(meta.cliDocUrl!)}
                >
                  <span>View official documentation</span>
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
