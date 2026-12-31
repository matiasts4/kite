import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserEngineStatus } from '../../../types';
import {
  connectLocalChromeBrowser,
  disconnectLocalChromeBrowser,
  discoverLocalChromeProfiles,
  getBrowserEngineStatus,
  isTauriEnvironment,
  setBrowserEngineMode,
  type LocalChromeInstallationDto,
} from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';

type UnifiedBrowserChoice = 'built_in' | 'external' | 'off';

function resolveUnifiedChoice(status: BrowserEngineStatus): UnifiedBrowserChoice {
  if (status.engineMode === 'disabled') return 'off';
  if (status.agentEngine === 'local_chrome') return 'external';
  return 'built_in';
}

function formatErrorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

function inspectUrlForKind(kind: string | null | undefined): string {
  switch ((kind || '').toLowerCase()) {
    case 'brave':
      return 'brave://inspect/#remote-debugging';
    case 'edge':
      return 'edge://inspect/#remote-debugging';
    default:
      return 'chrome://inspect/#remote-debugging';
  }
}

const DEFAULT_STATUS: BrowserEngineStatus = {
  engineMode: 'webview2',
  agentEngine: 'built_in_isolated',
  bloodRuntime: { transport: 'auto', binaryPath: null, externalCdpUrl: null, wslDistro: null },
  effectiveTransport: null,
  bloodInstalled: false,
  bloodBinaryPath: null,
  bloodVersion: null,
  bloodRunning: false,
  bloodCdpUrl: null,
  dockerAvailable: false,
  wslDistros: [],
  nativeCdpSupported: false,
  activeWebview2Surfaces: 0,
  activeBloodSurfaces: 0,
  lastError: null,
  discardedSurfacesCount: 0,
  chromeAttachConnected: false,
  chromeAttachEndpoint: null,
  chromeAttachProfile: null,
  chromeAttachBrowserName: null,
  localChrome: {
    browserKind: null,
    executablePath: null,
    profileDirectory: null,
    userDataDir: null,
    cdpPort: null,
  },
};

export const BrowserEngineCard: React.FC = () => {
  const { t } = useMessages(settingsRuntimeMessages);
  const [status, setStatus] = useState<BrowserEngineStatus>(DEFAULT_STATUS);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installs, setInstalls] = useState<LocalChromeInstallationDto[]>([]);
  const [selectedKind, setSelectedKind] = useState<string>('');
  const [profileDirInput, setProfileDirInput] = useState<string>('');
  const [cdpPortInput, setCdpPortInput] = useState<string>('');
  const [copiedInspect, setCopiedInspect] = useState<boolean>(false);

  const refreshInstalls = useCallback(async () => {
    if (!isTauriEnvironment() || typeof discoverLocalChromeProfiles !== 'function') return;
    try {
      const res = await discoverLocalChromeProfiles();
      if (Array.isArray(res?.installations)) {
        setInstalls(res.installations);
      }
    } catch {
      /* Ignore discovery errors in non-desktop/test environments. */
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!isTauriEnvironment() || typeof getBrowserEngineStatus !== 'function') return;
    try {
      const res = await getBrowserEngineStatus();
      if (res?.status) {
        setStatus(res.status);
        setSelectedKind(res.status.localChrome?.browserKind ?? '');
        setProfileDirInput(res.status.localChrome?.profileDirectory ?? '');
        setCdpPortInput(
          res.status.localChrome?.cdpPort ? String(res.status.localChrome.cdpPort) : ''
        );
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    void refreshInstalls();
    if (!isTauriEnvironment()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void Promise.resolve()
      .then(() =>
        listen<BrowserEngineStatus>('browser:engine-changed', (event) => {
          if (!disposed && event.payload) {
            setStatus(event.payload);
          }
        })
      )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* jsdom tests without __TAURI_INTERNALS__ */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshStatus, refreshInstalls]);

  const selectedInstall = useMemo(() => {
    if (installs.length === 0) return null;
    if (selectedKind) {
      const match = installs.find(
        (i) => i.kind.toLowerCase() === selectedKind.toLowerCase()
      );
      if (match) return match;
    }
    return installs.find((i) => Boolean(i.executablePath)) ?? installs[0];
  }, [installs, selectedKind]);

  const activeChoice = resolveUnifiedChoice(status);
  const displayBrowserName =
    status.chromeAttachBrowserName ||
    selectedInstall?.browserName ||
    'Chrome / Brave / Edge';

  const modeOptions = useMemo<ReadonlyArray<{ id: UnifiedBrowserChoice; label: string }>>(
    () => [
      { id: 'built_in', label: t('browserEngineOptionBuiltin') },
      { id: 'external', label: t('browserEngineOptionExternal') },
      { id: 'off', label: t('browserEngineOptionOff') },
    ],
    [t]
  );

  const modeDescription =
    activeChoice === 'off'
      ? t('browserEngineModeDescOff')
      : activeChoice === 'external'
        ? t('browserEngineModeDescExternal')
        : t('browserEngineModeDescBuiltin');

  const liveStatus = useMemo(() => {
    if (activeChoice === 'off') {
      return {
        tone: 'off' as const,
        title: t('browserEngineStatusOffTitle'),
        detail: t('browserEngineStatusOffDetail'),
      };
    }
    if (activeChoice === 'external') {
      if (busyAction === 'connect') {
        return {
          tone: 'busy' as const,
          title: t('browserEngineConnectingBtn'),
          detail: displayBrowserName,
        };
      }
      if (status.chromeAttachConnected) {
        return {
          tone: 'running' as const,
          title: t('browserEngineStatusExternalConnectedTitle', { browser: displayBrowserName }),
          detail: t('browserEngineStatusExternalConnectedDetail', { browser: displayBrowserName }),
        };
      }
      return {
        tone: error ? ('error' as const) : ('standby' as const),
        title: t('browserEngineStatusExternalReadyTitle', { browser: displayBrowserName }),
        detail: t('browserEngineStatusExternalReadyDetail'),
      };
    }
    const live = status.activeWebview2Surfaces;
    const sleeping = status.discardedSurfacesCount ?? 0;
    const detail =
      live === 0 && sleeping === 0
        ? t('browserEngineStatusBuiltinDetailIdle')
        : `${
            live === 1
              ? t('browserEngineStatusBuiltinDetailActiveOne')
              : t('browserEngineStatusBuiltinDetailActiveMany', { count: live })
          }${
            sleeping > 0
              ? t('browserEngineStatusBuiltinDetailDiscarded', { count: sleeping })
              : ''
          }`;
    return {
      tone: live > 0 ? ('running' as const) : ('standby' as const),
      title:
        live > 0
          ? t('browserEngineStatusBuiltinActiveTitle')
          : t('browserEngineStatusBuiltinIdleTitle'),
      detail,
    };
  }, [activeChoice, busyAction, displayBrowserName, error, status, t]);

  const handleSelectMode = async (choice: UnifiedBrowserChoice) => {
    if (busyAction || choice === activeChoice) return;
    setBusyAction('mode');
    setError(null);
    setFeedback(null);
    try {
      const payload =
        choice === 'off'
          ? ({ engineMode: 'disabled' } as const)
          : choice === 'external'
            ? ({ engineMode: 'webview2', agentEngine: 'local_chrome' } as const)
            : ({ engineMode: 'webview2', agentEngine: 'built_in_isolated' } as const);
      const res = await setBrowserEngineMode(payload);
      if (res?.status) setStatus(res.status);
      if (choice === 'off') {
        const closed = res?.closedWebview2Surfaces ?? 0;
        if (closed > 0) {
          setFeedback(t('browserEngineSwitchedOffClosed', { count: closed }));
        }
      } else if (choice === 'external') {
        void refreshInstalls();
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePickBrowser = (inst: LocalChromeInstallationDto) => {
    setSelectedKind(inst.kind);
    const defaultProf = inst.profiles.find((p) => p.isDefault)?.directory ?? inst.profiles[0]?.directory ?? '';
    setProfileDirInput(defaultProf);
    setError(null);
    setFeedback(null);
  };

  const parsePortInput = (): { ok: true; port: number | null } | { ok: false } => {
    const trimmed = cdpPortInput.trim();
    if (!trimmed) return { ok: true, port: null };
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      setError(t('browserEngineInvalidPortError'));
      return { ok: false };
    }
    return { ok: true, port: parsed };
  };

  const handleConnect = async () => {
    if (busyAction) return;
    setError(null);
    setFeedback(null);
    const portCheck = parsePortInput();
    if (!portCheck.ok) return;

    setBusyAction('connect');
    try {
      const res = await connectLocalChromeBrowser({
        browserKind: selectedInstall?.kind ?? (selectedKind || null),
        executablePath: selectedInstall?.executablePath ?? null,
        userDataDir: selectedInstall?.userDataDir ?? null,
        profileDirectory: profileDirInput.trim() || null,
        cdpPort: portCheck.port,
        launchIfNeeded: true,
      });
      if (res?.engineStatus) setStatus(res.engineStatus);
      if (Array.isArray(res?.installations)) setInstalls(res.installations);
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    if (busyAction) return;
    setBusyAction('disconnect');
    setError(null);
    setFeedback(null);
    try {
      const res = await disconnectLocalChromeBrowser({ closeOwnedTabs: true });
      if (res?.engineStatus) setStatus(res.engineStatus);
      setFeedback(t('browserEngineDisconnectedNotice'));
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveAdvanced = async () => {
    if (busyAction) return;
    setError(null);
    setFeedback(null);
    const portCheck = parsePortInput();
    if (!portCheck.ok) return;

    setBusyAction('save');
    try {
      const res = await setBrowserEngineMode({
        engineMode: 'webview2',
        agentEngine: 'local_chrome',
        localChrome: {
          browserKind: selectedInstall?.kind ?? (selectedKind || null),
          executablePath: selectedInstall?.executablePath ?? null,
          userDataDir: selectedInstall?.userDataDir ?? null,
          profileDirectory: profileDirInput.trim() || null,
          cdpPort: portCheck.port,
        },
      });
      if (res?.status) setStatus(res.status);
      setFeedback(t('browserEngineSavedNotice'));
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const inspectUrl = inspectUrlForKind(selectedInstall?.kind ?? selectedKind);
  const handleCopyInspectUrl = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(inspectUrl).catch(() => undefined);
    }
    setCopiedInspect(true);
    window.setTimeout(() => setCopiedInspect(false), 1800);
  };

  return (
    <section className="settings-group" aria-labelledby="settings-browser-engine-title">
      <h2 id="settings-browser-engine-title" className="settings-group__title">
        {t('browserEngineGroupTitle')}
      </h2>
      <div className="ui-card" data-testid="browser-engine-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('browserEngineModeTitle')}</h3>
            <p>{modeDescription}</p>
          </div>
          <div className="settings-row__control">
            <fieldset aria-label={t('browserEngineModeTitle')} className="ui-segmented">
              {modeOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={activeChoice === opt.id}
                  className="ui-segmented__item"
                  data-testid={`browser-mode-${opt.id}`}
                  disabled={busyAction !== null}
                  onClick={() => void handleSelectMode(opt.id)}
                >
                  {activeChoice === opt.id && (
                    <SegmentedIndicator group="settings-browser-unified-mode" />
                  )}
                  <span>{opt.label}</span>
                </button>
              ))}
            </fieldset>
          </div>
        </div>

        <div className="ui-card__row browser-settings__live-row">
          <div
            className={`browser-settings__live-status browser-settings__live-status--${liveStatus.tone}`}
            data-testid="browser-engine-live-status"
            role="status"
            aria-live="polite"
          >
            <span
              className={`browser-settings__status-dot browser-settings__status-dot--${liveStatus.tone}`}
              aria-hidden="true"
            />
            <div className="browser-settings__live-copy">
              <span className="browser-settings__live-title">{liveStatus.title}</span>
              <span className="browser-settings__live-detail">{liveStatus.detail}</span>
            </div>
          </div>
        </div>

        {activeChoice === 'external' && (
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserEnginePickTitle')}</h3>
              <p>{t('browserEnginePickDesc')}</p>
            </div>

            {installs.length === 0 ? (
              <p className="browser-settings__empty">{t('browserEngineNoDetected')}</p>
            ) : (
              <div className="browser-settings__browser-row" data-testid="browser-local-chrome-profiles">
                <div className="browser-settings__browser-list">
                  {installs.map((inst) => {
                    const isSelected = selectedInstall?.kind === inst.kind;
                    return (
                      <button
                        key={inst.kind}
                        type="button"
                        aria-pressed={isSelected}
                        className={`browser-settings__browser-btn${
                          isSelected ? ' browser-settings__browser-btn--selected' : ''
                        }`}
                        data-testid={`browser-pick-${inst.kind}`}
                        disabled={busyAction !== null}
                        onClick={() => handlePickBrowser(inst)}
                      >
                        {inst.browserName}
                      </button>
                    );
                  })}
                </div>

                <div className="browser-settings__engine-actions">
                  {status.chromeAttachConnected ? (
                    <button
                      type="button"
                      className="secondary-button browser-settings__action-btn"
                      data-testid="browser-local-chrome-disconnect-btn"
                      disabled={busyAction !== null}
                      onClick={() => void handleDisconnect()}
                    >
                      {t('browserEngineDisconnectBtn')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary-button browser-settings__action-btn"
                      data-testid="browser-local-chrome-connect-btn"
                      disabled={busyAction !== null}
                      onClick={() => void handleConnect()}
                    >
                      {busyAction === 'connect'
                        ? t('browserEngineConnectingBtn')
                        : t('browserEngineConnectBtn')}
                    </button>
                  )}
                </div>
              </div>
            )}

            <details className="browser-settings__advanced" data-testid="browser-external-advanced">
              <summary className="browser-settings__advanced-summary">
                {t('browserEngineAdvancedSummary')}
              </summary>
              <div className="browser-settings__advanced-body">
                {selectedInstall && selectedInstall.profiles.length > 1 && (
                  <div className="browser-settings__chips">
                    {selectedInstall.profiles.map((prof) => (
                      <button
                        key={prof.directory}
                        type="button"
                        className="browser-settings__chip"
                        onClick={() => setProfileDirInput(prof.directory)}
                      >
                        {prof.displayName} ({prof.directory})
                      </button>
                    ))}
                  </div>
                )}

                <div className="browser-settings__rule-form">
                  <input
                    type="text"
                    className="ui-field browser-settings__input"
                    aria-label={t('browserEngineAdvancedProfileLabel')}
                    data-testid="browser-local-chrome-profile-input"
                    placeholder={t('browserEngineAdvancedProfilePlaceholder')}
                    value={profileDirInput}
                    disabled={busyAction !== null}
                    onChange={(e) => setProfileDirInput(e.target.value)}
                  />
                  <input
                    type="text"
                    className="ui-field browser-settings__input browser-settings__input--compact"
                    aria-label={t('browserEngineAdvancedPortLabel')}
                    data-testid="browser-local-chrome-port-input"
                    placeholder={t('browserEngineAdvancedPortPlaceholder')}
                    value={cdpPortInput}
                    disabled={busyAction !== null}
                    onChange={(e) => setCdpPortInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="secondary-button browser-settings__action-btn"
                    data-testid="browser-local-chrome-save-btn"
                    disabled={busyAction !== null}
                    onClick={() => void handleSaveAdvanced()}
                  >
                    {t('browserEngineAdvancedSaveBtn')}
                  </button>
                </div>

                <div className="browser-settings__tip-row">
                  <span className="browser-settings__tip-text">
                    {t('browserEngineExistingSessionTip', {
                      browser: displayBrowserName,
                      url: inspectUrl,
                    })}
                  </span>
                  <button
                    type="button"
                    className="secondary-button browser-settings__rm-btn"
                    onClick={handleCopyInspectUrl}
                  >
                    {copiedInspect ? t('browserEngineCopiedUrlBtn') : t('browserEngineCopyUrlBtn')}
                  </button>
                </div>
              </div>
            </details>
          </div>
        )}

        {error && (
          <div className="ui-card__row">
            <div className="browser-settings__banner browser-settings__banner--error" role="alert">
              <span>{error}</span>
            </div>
          </div>
        )}
        {feedback && !error && (
          <div className="ui-card__row">
            <div
              className="browser-settings__banner"
              role="status"
              data-testid="browser-engine-feedback"
            >
              <span>{feedback}</span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
