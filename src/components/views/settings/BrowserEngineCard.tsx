import React, { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type {
  AgentBrowserEngine,
  BrowserEngineMode,
  BrowserEngineStatus,
} from '../../../types';
import {
  connectLocalChromeBrowser,
  disconnectLocalChromeBrowser,
  discoverLocalChromeProfiles,
  getBrowserEngineStatus,
  isTauriEnvironment,
  setBrowserEngineMode,
  type LocalChromeInstallationDto,
} from '../../../lib/ipc';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';

const ENGINE_OPTIONS: ReadonlyArray<{ id: BrowserEngineMode; label: string }> = [
  { id: 'webview2', label: 'Active' },
  { id: 'disabled', label: 'Off (0 RAM)' },
];

type CleanAgentEngine = 'built_in_isolated' | 'local_chrome';

const AGENT_ENGINE_OPTIONS: ReadonlyArray<{ id: CleanAgentEngine; label: string }> = [
  { id: 'built_in_isolated', label: 'Built-in Isolated' },
  { id: 'local_chrome', label: 'Local Chrome Profile' },
];

function normalizeAgentEngine(raw: AgentBrowserEngine | undefined): CleanAgentEngine {
  return raw === 'local_chrome' ? 'local_chrome' : 'built_in_isolated';
}

function formatErrorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

type LiveStatusTone = 'running' | 'busy' | 'standby' | 'error' | 'off';

interface LiveStatusInfo {
  tone: LiveStatusTone;
  title: string;
  detail: string;
}

function getLiveStatus(
  status: BrowserEngineStatus,
  error: string | null
): LiveStatusInfo {
  const hasError = Boolean(error || status.lastError);

  if (status.engineMode === 'disabled') {
    return {
      tone: 'off',
      title: 'Browser Off · 0 RAM',
      detail: 'No embedded browser processes running.',
    };
  }

  const normalizedAgent = normalizeAgentEngine(status.agentEngine);
  if (normalizedAgent === 'local_chrome') {
    if (status.chromeAttachConnected) {
      const profile = status.chromeAttachProfile || status.localChrome?.profileDirectory || 'Default';
      const endpoint = status.chromeAttachEndpoint || '127.0.0.1';
      return {
        tone: hasError ? 'error' : 'running',
        title: 'Local Chrome Profile · Connected',
        detail: `Attached over loopback CDP (${endpoint}) · Profile: ${profile} · 0 MB extra browser RAM inside Kite.`,
      };
    }
    return {
      tone: hasError ? 'error' : 'standby',
      title: 'Local Chrome Profile · Standby',
      detail:
        'Connects to your installed Chrome/Chromium profile over loopback DevToolsActivePort (127.0.0.1) on demand.',
    };
  }

  const count = status.activeWebview2Surfaces;
  const discarded = status.discardedSurfacesCount ?? 0;
  const tabCopy =
    count === 1 ? '1 live tab' : `${count} live tabs`;
  const discardCopy =
    discarded > 0 ? ` · ${discarded} discarded (0 renderer RAM)` : '';
  return {
    tone: hasError ? 'error' : count > 0 ? 'running' : 'standby',
    title: count > 0 ? 'Built-in Isolated · Active' : 'Built-in Isolated · Standby (0 RAM)',
    detail: `Dedicated WebView2 host profile with native occlusion throttling & automatic tab discarding (${tabCopy}${discardCopy}).`,
  };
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
  localChrome: { profileDirectory: null, userDataDir: null, cdpPort: null },
};

export const BrowserEngineCard: React.FC = () => {
  const [status, setStatus] = useState<BrowserEngineStatus>(DEFAULT_STATUS);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [profileDirInput, setProfileDirInput] = useState<string>('');
  const [cdpPortInput, setCdpPortInput] = useState<string>('');
  const [chromeInstalls, setChromeInstalls] = useState<LocalChromeInstallationDto[]>([]);

  const refreshChromeProfiles = useCallback(async () => {
    if (!isTauriEnvironment() || typeof discoverLocalChromeProfiles !== 'function') return;
    try {
      const res = await discoverLocalChromeProfiles();
      if (Array.isArray(res?.installations)) {
        setChromeInstalls(res.installations);
      }
    } catch (err) {
      console.warn('[BrowserEngineCard] Failed to discover local Chrome profiles:', err);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!isTauriEnvironment() || typeof getBrowserEngineStatus !== 'function') return;
    try {
      const res = await getBrowserEngineStatus();
      if (res?.status) {
        setStatus(res.status);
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
    void refreshChromeProfiles();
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
  }, [refreshStatus]);

  const handleEngineChange = async (mode: BrowserEngineMode) => {
    if (busyAction || mode === status.engineMode) return;
    setBusyAction('engine');
    setError(null);
    setFeedback(null);
    try {
      const res = await setBrowserEngineMode({ engineMode: mode });
      if (res?.status) setStatus(res.status);
      const closed = res?.closedWebview2Surfaces ?? 0;
      if (mode === 'disabled') {
        setFeedback(
          closed > 0
            ? `Embedded browser disabled. Closed ${closed} live surface(s) to reclaim memory.`
            : 'Embedded browser disabled. Zero browser processes active.'
        );
      } else {
        setFeedback('Built-in Isolated Browser enabled.');
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAgentEngineChange = async (agentEngine: CleanAgentEngine) => {
    const currentNormalized = normalizeAgentEngine(status.agentEngine);
    if (busyAction || agentEngine === currentNormalized) return;
    setBusyAction('agent');
    setError(null);
    setFeedback(null);
    try {
      const res = await setBrowserEngineMode({ agentEngine });
      if (res?.status) setStatus(res.status);
      if (agentEngine === 'local_chrome') {
        setFeedback(
          'Switched to Local Chrome Profile mode. Kite will attach over loopback DevToolsActivePort (127.0.0.1).'
        );
      } else {
        setFeedback(
          'Switched to Built-in Isolated Browser (native occlusion throttling + automatic tab discarding).'
        );
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveLocalChrome = async () => {
    if (busyAction) return;
    setBusyAction('chrome');
    setError(null);
    setFeedback(null);
    const trimmedPort = cdpPortInput.trim();
    const parsedPort = trimmedPort ? Number(trimmedPort) : null;
    if (
      trimmedPort &&
      (!Number.isInteger(parsedPort) || (parsedPort as number) < 1 || (parsedPort as number) > 65535)
    ) {
      setError('CDP port must be a valid TCP port (1–65535) on 127.0.0.1.');
      setBusyAction(null);
      return;
    }
    try {
      const res = await setBrowserEngineMode({
        agentEngine: 'local_chrome',
        localChrome: {
          profileDirectory: profileDirInput.trim() || null,
          cdpPort: parsedPort,
        },
      });
      if (res?.status) setStatus(res.status);
      setFeedback('Saved Local Chrome profile attach configuration.');
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectLocalChrome = async (launchIfNeeded = false) => {
    if (busyAction) return;
    setBusyAction('chrome-connect');
    setError(null);
    setFeedback(null);
    const trimmedPort = cdpPortInput.trim();
    const parsedPort = trimmedPort ? Number(trimmedPort) : null;
    if (
      trimmedPort &&
      (!Number.isInteger(parsedPort) || (parsedPort as number) < 1 || (parsedPort as number) > 65535)
    ) {
      setError('CDP port must be a valid TCP port (1–65535) on 127.0.0.1.');
      setBusyAction(null);
      return;
    }
    try {
      const res = await connectLocalChromeBrowser({
        profileDirectory: profileDirInput.trim() || null,
        cdpPort: parsedPort,
        launchIfNeeded,
      });
      if (res?.engineStatus) setStatus(res.engineStatus);
      if (Array.isArray(res?.installations)) setChromeInstalls(res.installations);
      setFeedback('Connected to Local Chrome over loopback DevToolsActivePort (127.0.0.1).');
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnectLocalChrome = async () => {
    if (busyAction) return;
    setBusyAction('chrome-disconnect');
    setError(null);
    setFeedback(null);
    try {
      const res = await disconnectLocalChromeBrowser({ closeOwnedTabs: true });
      if (res?.engineStatus) setStatus(res.engineStatus);
      setFeedback('Disconnected from Local Chrome and closed Kite-owned tabs.');
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const activeAgentMode = normalizeAgentEngine(status.agentEngine);
  const discoveredProfiles = chromeInstalls.flatMap((inst) =>
    inst.profiles.map((prof) => ({
      key: `${inst.browserName}:${prof.directory}`,
      browserName: inst.browserName,
      ...prof,
    }))
  );
  const liveStatus = getLiveStatus(status, error);
  const showLocalChromeConfig =
    status.engineMode !== 'disabled' && activeAgentMode === 'local_chrome';

  return (
    <section className="settings-group" aria-labelledby="settings-browser-engine-title">
      <h2 id="settings-browser-engine-title" className="settings-group__title">
        Browser Runtime
      </h2>
      <div className="ui-card" data-testid="browser-engine-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Embedded browser</h3>
            <p>
              Keep the isolated browser ready on demand, or switch Off to close all browser
              surfaces and reclaim 100% of browser memory.
            </p>
          </div>
          <div className="settings-row__control">
            <fieldset aria-label="Embedded browser state" className="ui-segmented">
              {ENGINE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={status.engineMode === opt.id}
                  className="ui-segmented__item"
                  data-testid={`browser-engine-mode-${opt.id}`}
                  disabled={busyAction !== null}
                  onClick={() => void handleEngineChange(opt.id)}
                >
                  {status.engineMode === opt.id && (
                    <SegmentedIndicator group="settings-browser-engine-mode" />
                  )}
                  <span>{opt.label}</span>
                </button>
              ))}
            </fieldset>
          </div>
        </div>

        {status.engineMode !== 'disabled' && (
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Browser mode</h3>
              <p>
                Choose <strong>Built-in Isolated</strong> for a fast, aggressively discarded
                embedded WebView2 runtime, or <strong>Local Chrome Profile</strong> to attach to
                your installed Chrome over loopback CDP with zero extra RAM inside Kite.
              </p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label="Browser execution mode" className="ui-segmented">
                {AGENT_ENGINE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={activeAgentMode === opt.id}
                    className="ui-segmented__item"
                    data-testid={`browser-agent-engine-${opt.id}`}
                    disabled={busyAction !== null}
                    onClick={() => void handleAgentEngineChange(opt.id)}
                  >
                    {activeAgentMode === opt.id && (
                      <SegmentedIndicator group="settings-browser-agent-engine" />
                    )}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          </div>
        )}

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

        <div className="ui-card__row settings-row browser-settings__engine-meta">
          <div className="browser-settings__chips">
            <span
              className={`browser-settings__badge ${
                status.activeWebview2Surfaces === 0
                  ? 'browser-settings__badge--allow'
                  : 'browser-settings__badge--ask'
              }`}
              data-testid="browser-engine-webview2-count"
            >
              Live tabs: {status.activeWebview2Surfaces}
            </span>
            <span
              className="browser-settings__badge browser-settings__badge--allow"
              data-testid="browser-engine-discarded-count"
            >
              Discarded: {status.discardedSurfacesCount ?? 0}
            </span>
            <span
              className={`browser-settings__badge ${
                status.chromeAttachConnected
                  ? 'browser-settings__badge--allow'
                  : 'browser-settings__badge--ask'
              }`}
              data-testid="browser-engine-chrome-state"
            >
              Local Chrome: {status.chromeAttachConnected ? 'Connected' : 'Standby'}
            </span>
          </div>
        </div>

        {showLocalChromeConfig && (
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Local Chrome Profile &amp; Loopback Port</h3>
              <p>
                Auto-discovers <code>DevToolsActivePort</code> strictly on <code>127.0.0.1</code>.
                Optionally pin a Chrome profile directory (e.g. <code>Default</code>,{' '}
                <code>Profile 1</code>) or explicit loopback debugging port.
              </p>
            </div>
            <div className="browser-settings__rule-form">
              <input
                type="text"
                className="ui-field browser-settings__input"
                aria-label="Chrome profile directory"
                data-testid="browser-local-chrome-profile-input"
                placeholder="Profile directory (e.g. Default)"
                value={profileDirInput}
                disabled={busyAction !== null}
                onChange={(e) => setProfileDirInput(e.target.value)}
              />
              <input
                type="text"
                className="ui-field browser-settings__input"
                aria-label="Loopback CDP port"
                data-testid="browser-local-chrome-port-input"
                placeholder="Port (auto DevToolsActivePort)"
                value={cdpPortInput}
                disabled={busyAction !== null}
                onChange={(e) => setCdpPortInput(e.target.value)}
              />
              <button
                type="button"
                className="primary-button browser-settings__action-btn"
                data-testid="browser-local-chrome-connect-btn"
                disabled={busyAction !== null}
                onClick={() => void handleConnectLocalChrome(false)}
              >
                {busyAction === 'chrome-connect'
                  ? 'Connecting...'
                  : status.chromeAttachConnected
                    ? 'Reconnect Chrome'
                    : 'Connect to Local Chrome'}
              </button>
              {status.chromeAttachConnected && (
                <button
                  type="button"
                  className="secondary-button browser-settings__action-btn"
                  data-testid="browser-local-chrome-disconnect-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleDisconnectLocalChrome()}
                >
                  Disconnect
                </button>
              )}
              <button
                type="button"
                className="secondary-button browser-settings__action-btn"
                data-testid="browser-local-chrome-save-btn"
                disabled={busyAction !== null}
                onClick={() => void handleSaveLocalChrome()}
              >
                Save Chrome Config
              </button>
            </div>
            {discoveredProfiles.length > 0 && (
              <div className="browser-settings__chips" data-testid="browser-local-chrome-profiles">
                {discoveredProfiles.map((prof) => (
                  <button
                    key={prof.key}
                    type="button"
                    className="browser-settings__chip"
                    onClick={() => setProfileDirInput(prof.directory)}
                  >
                    {prof.browserName} · {prof.displayName} ({prof.directory})
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {(error || status.lastError) && (
          <div className="ui-card__row">
            <div className="browser-settings__banner browser-settings__banner--error" role="alert">
              <span>{error || status.lastError}</span>
            </div>
          </div>
        )}
        {feedback && (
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
