import React, { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type {
  AgentBrowserEngine,
  BloodTransportMode,
  BrowserEngineMode,
  BrowserEngineStatus,
} from '../../../types';
import {
  getBrowserEngineStatus,
  installBloodBrowserRuntime,
  isTauriEnvironment,
  setBrowserEngineMode,
  startBloodBrowserRuntime,
  stopBloodBrowserRuntime,
} from '../../../lib/ipc';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';

const ENGINE_OPTIONS: ReadonlyArray<{ id: BrowserEngineMode; label: string }> = [
  { id: 'webview2', label: 'WebView2' },
  { id: 'disabled', label: 'Off (0 RAM)' },
];

const AGENT_ENGINE_OPTIONS: ReadonlyArray<{ id: AgentBrowserEngine; label: string }> = [
  { id: 'blood', label: 'Blood Browser' },
  { id: 'webview2', label: 'WebView2' },
];

const TRANSPORT_OPTIONS: ReadonlyArray<{ id: BloodTransportMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'docker', label: 'Docker' },
  { id: 'wsl', label: 'WSL2' },
  { id: 'native', label: 'Native' },
  { id: 'external', label: 'External CDP' },
];

const TRANSPORT_LABELS: Record<BloodTransportMode, string> = {
  auto: 'Auto',
  docker: 'Docker',
  wsl: 'WSL2',
  native: 'Native',
  external: 'External CDP',
};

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
  busyAction: string | null,
  error: string | null
): LiveStatusInfo {
  const hasError = Boolean(error || status.lastError);

  if (status.engineMode === 'disabled') {
    return {
      tone: 'off',
      title: 'Browser Off · 0 RAM',
      detail: 'No browser processes running.',
    };
  }

  if (status.agentEngine === 'webview2') {
    const count = status.activeWebview2Surfaces;
    return {
      tone: hasError ? 'error' : 'running',
      title: 'WebView2 · Active',
      detail:
        count === 1
          ? 'Human & agent tabs use WebView2 (1 active surface).'
          : `Human & agent tabs use WebView2 (${count} active surfaces).`,
    };
  }

  if (busyAction === 'install') {
    return {
      tone: 'busy',
      title: 'Blood Agent Runtime · Downloading & verifying SHA-256...',
      detail: 'Preparing the official MIT runtime for AI agent tabs.',
    };
  }

  if (busyAction === 'start') {
    return {
      tone: 'busy',
      title: 'Blood Agent Runtime · Starting...',
      detail: 'Launching loopback CDP endpoint for AI agents.',
    };
  }

  if (status.bloodRunning) {
    const transportKey = status.effectiveTransport ?? status.bloodRuntime.transport;
    const transportLabel = TRANSPORT_LABELS[transportKey] ?? transportKey;
    const endpoint = status.bloodCdpUrl ?? 'loopback CDP';
    const tabs = status.activeBloodSurfaces;
    const tabLabel = tabs === 1 ? '1 agent tab' : `${tabs} agent tabs`;
    return {
      tone: 'running',
      title: 'Hybrid Mode · Blood Agents Running',
      detail: `Your tabs: WebView2 · Agents: ${transportLabel} (${endpoint}) · ${tabLabel}`,
    };
  }

  if (!status.bloodInstalled && status.bloodRuntime.transport !== 'external') {
    return {
      tone: 'standby',
      title: 'Hybrid Mode · Blood Setup Required',
      detail:
        'Your tabs use WebView2. Install Blood once for fast ~31 MiB agent tabs (auto-falls back to WebView2 until ready).',
    };
  }

  return {
    tone: hasError ? 'error' : 'standby',
    title: 'Hybrid Mode · Blood Agents Ready (Standby)',
    detail: 'Your tabs use WebView2. Blood starts automatically when an AI agent opens a page.',
  };
}

const DEFAULT_STATUS: BrowserEngineStatus = {
  engineMode: 'webview2',
  agentEngine: 'blood',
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
};

export const BrowserEngineCard: React.FC = () => {
  const [status, setStatus] = useState<BrowserEngineStatus>(DEFAULT_STATUS);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [externalUrl, setExternalUrl] = useState<string>('');

  const refreshStatus = useCallback(async () => {
    if (!isTauriEnvironment() || typeof getBrowserEngineStatus !== 'function') return;
    try {
      const res = await getBrowserEngineStatus();
      if (res?.status) {
        setStatus(res.status);
        setExternalUrl(res.status.bloodRuntime?.externalCdpUrl ?? '');
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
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
            ? `Embedded browser disabled. Closed ${closed} WebView2 surface(s) to free memory.`
            : 'Embedded browser disabled. Zero browser processes active.'
        );
      } else {
        setFeedback('Embedded WebView2 browser enabled.');
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAgentEngineChange = async (agentEngine: AgentBrowserEngine) => {
    if (busyAction || agentEngine === status.agentEngine) return;
    setBusyAction('agent');
    setError(null);
    setFeedback(null);
    try {
      const res = await setBrowserEngineMode({ agentEngine });
      const nextStatus = res?.status;
      if (nextStatus) setStatus(nextStatus);

      if (agentEngine === 'blood') {
        const canAutoStart =
          Boolean(nextStatus) &&
          (nextStatus!.bloodInstalled || nextStatus!.bloodRuntime.transport === 'external') &&
          !nextStatus!.bloodRunning;

        if (canAutoStart) {
          setBusyAction('start');
          try {
            const startRes = await startBloodBrowserRuntime();
            if (startRes?.status) setStatus(startRes.status);
            const endpoint = startRes?.status?.bloodCdpUrl ?? 'loopback';
            setFeedback(`AI agents now use Blood Browser (CDP ready at ${endpoint}). Your tabs stay on WebView2.`);
          } catch (startErr) {
            setError(formatErrorMessage(startErr));
          }
        } else {
          setFeedback(
            'AI agents configured for Blood Browser (falls back to WebView2 until installed).'
          );
        }
      } else {
        setFeedback('AI agents switched to WebView2 (shares your browser session).');
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleTransportChange = async (transport: BloodTransportMode) => {
    if (busyAction) return;
    setBusyAction('transport');
    setError(null);
    setFeedback(null);
    try {
      const res = await setBrowserEngineMode({ bloodTransport: transport });
      if (res?.status) setStatus(res.status);
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveExternalUrl = async () => {
    if (busyAction) return;
    setBusyAction('external');
    setError(null);
    setFeedback(null);
    try {
      const res = await setBrowserEngineMode({
        bloodTransport: 'external',
        externalCdpUrl: externalUrl.trim() || null,
      });
      if (res?.status) setStatus(res.status);
      setFeedback('Saved external Blood CDP endpoint.');
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallBlood = async () => {
    if (busyAction) return;
    setBusyAction('install');
    setError(null);
    setFeedback(null);
    const shouldAutoStartAfterInstall = !status.bloodInstalled;
    try {
      const res = await installBloodBrowserRuntime({ transport: status.bloodRuntime.transport });
      if (res?.status) setStatus(res.status);
      const installedMessage = `Installed Blood Browser ${res?.version ?? ''} (SHA-256 verified).`.trim();

      if (shouldAutoStartAfterInstall && res?.ok !== false && !res?.status?.bloodRunning) {
        setBusyAction('start');
        try {
          const startRes = await startBloodBrowserRuntime();
          if (startRes?.status) setStatus(startRes.status);
          const endpoint = startRes?.status?.bloodCdpUrl ?? 'loopback';
          setFeedback(`${installedMessage} Agent CDP ready at ${endpoint}.`);
        } catch (startErr) {
          setFeedback(installedMessage);
          setError(formatErrorMessage(startErr));
        }
      } else {
        setFeedback(installedMessage);
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartStopDaemon = async (start: boolean) => {
    if (busyAction) return;
    setBusyAction(start ? 'start' : 'stop');
    setError(null);
    setFeedback(null);
    try {
      const res = start
        ? await startBloodBrowserRuntime()
        : await stopBloodBrowserRuntime();
      if (res?.status) setStatus(res.status);
      setFeedback(
        start
          ? `Blood Agent Runtime ready at ${res?.status?.bloodCdpUrl ?? 'loopback'}.`
          : 'Stopped Blood Agent Runtime.'
      );
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const hostCapabilities = [
    status.nativeCdpSupported ? 'Native' : null,
    status.wslDistros.length > 0 ? `WSL2 (${status.wslDistros[0]})` : null,
    status.dockerAvailable ? 'Docker Desktop' : null,
  ].filter(Boolean);

  const liveStatus = getLiveStatus(status, busyAction, error);
  const showBloodControls = status.engineMode !== 'disabled' && status.agentEngine === 'blood';
  const needsInstall =
    showBloodControls &&
    !status.bloodInstalled &&
    status.bloodRuntime.transport !== 'external';

  return (
    <section className="settings-group" aria-labelledby="settings-browser-engine-title">
      <h2 id="settings-browser-engine-title" className="settings-group__title">
        Browser Engine
      </h2>
      <div className="ui-card" data-testid="browser-engine-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Embedded browser</h3>
            <p>
              Your tabs always render in native WebView2 (60 FPS GPU). Switch Off to close all
              browser surfaces and reclaim 100% of browser memory.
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
              <h3 className="settings-row__title">AI agent browser engine</h3>
              <p>
                Blood Browser runs <code>kite_browser</code> agent tabs at ~31 MiB RAM with full{' '}
                <code>kite-ctx</code> parity, live tab watching, and automatic WebView2 fallback.
              </p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label="AI agent browser engine" className="ui-segmented">
                {AGENT_ENGINE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={status.agentEngine === opt.id}
                    className="ui-segmented__item"
                    data-testid={`browser-agent-engine-${opt.id}`}
                    disabled={busyAction !== null}
                    onClick={() => void handleAgentEngineChange(opt.id)}
                  >
                    {status.agentEngine === opt.id && (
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
              WebView2: {status.activeWebview2Surfaces} active
            </span>
            <span
              className={`browser-settings__badge ${
                status.bloodRunning
                  ? 'browser-settings__badge--allow'
                  : 'browser-settings__badge--ask'
              }`}
              data-testid="browser-engine-blood-state"
            >
              Blood Agents:{' '}
              {status.bloodRunning
                ? `Running (${status.bloodCdpUrl ?? 'CDP'})`
                : status.bloodInstalled
                  ? `Installed (${status.bloodVersion ?? 'ready'})`
                  : 'Not installed'}
            </span>
            <span className="browser-settings__chip">
              Host runtimes: {hostCapabilities.length > 0 ? hostCapabilities.join(' · ') : 'External CDP only'}
            </span>
          </div>
        </div>

        {showBloodControls && (
          <>
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">Blood agent transport</h3>
                <p>
                  Upstream MIT runtime (`context-dot-dev/blood-browser`). Auto prefers Native on
                  Linux/macOS and WSL2 or Docker Desktop on Windows.
                </p>
              </div>
              <div className="settings-row__control">
                <fieldset aria-label="Blood Browser transport" className="ui-segmented">
                  {TRANSPORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={status.bloodRuntime.transport === opt.id}
                      className="ui-segmented__item"
                      data-testid={`browser-blood-transport-${opt.id}`}
                      disabled={busyAction !== null}
                      onClick={() => void handleTransportChange(opt.id)}
                    >
                      {status.bloodRuntime.transport === opt.id && (
                        <SegmentedIndicator group="settings-browser-blood-transport" />
                      )}
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </fieldset>
              </div>
            </div>

            {status.bloodRuntime.transport === 'external' && (
              <div className="ui-card__row settings-row">
                <div className="browser-settings__rule-form">
                  <input
                    type="text"
                    className="ui-field browser-settings__input"
                    aria-label="External Blood CDP URL"
                    placeholder="http://127.0.0.1:9222"
                    value={externalUrl}
                    onChange={(e) => setExternalUrl(e.target.value)}
                  />
                  <button
                    type="button"
                    className="secondary-button browser-settings__action-btn"
                    disabled={busyAction !== null}
                    onClick={() => void handleSaveExternalUrl()}
                  >
                    Save URL
                  </button>
                </div>
              </div>
            )}

            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">Agent runtime lifecycle</h3>
                <p>
                  Downloads official MIT release binaries with SHA-256 verification. Notice stored
                  in THIRD_PARTY_NOTICES.md.
                </p>
              </div>
              <div className="browser-settings__engine-actions">
                {status.bloodRuntime.transport !== 'external' && (
                  <button
                    type="button"
                    className={
                      needsInstall
                        ? 'primary-button browser-settings__action-btn'
                        : 'secondary-button browser-settings__action-btn'
                    }
                    data-testid="browser-blood-install-btn"
                    disabled={busyAction !== null}
                    onClick={() => void handleInstallBlood()}
                  >
                    {busyAction === 'install'
                      ? 'Installing...'
                      : busyAction === 'start' && needsInstall
                        ? 'Starting...'
                        : status.bloodInstalled
                          ? 'Reinstall / Update'
                          : 'Install & Start Blood Runtime'}
                  </button>
                )}
                <button
                  type="button"
                  className={
                    status.bloodRunning || needsInstall
                      ? 'secondary-button browser-settings__action-btn'
                      : 'primary-button browser-settings__action-btn'
                  }
                  data-testid="browser-blood-toggle-btn"
                  disabled={busyAction !== null || (!status.bloodInstalled && status.bloodRuntime.transport !== 'external')}
                  onClick={() => void handleStartStopDaemon(!status.bloodRunning)}
                >
                  {busyAction === 'start'
                    ? 'Starting...'
                    : busyAction === 'stop'
                      ? 'Stopping...'
                      : status.bloodRunning
                        ? 'Stop Runtime'
                        : 'Start Runtime'}
                </button>
              </div>
            </div>
          </>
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
            <div className="browser-settings__banner" role="status" data-testid="browser-engine-feedback">
              <span>{feedback}</span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
