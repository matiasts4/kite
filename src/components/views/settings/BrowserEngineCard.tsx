import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserEngineStatus } from '../../../types';
import {
  getBrowserEngineStatus,
  isTauriEnvironment,
  setBrowserEngineMode,
} from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

function formatErrorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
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
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    if (!isTauriEnvironment() || typeof getBrowserEngineStatus !== 'function') return;
    try {
      const res = await getBrowserEngineStatus();
      if (res?.status) {
        setStatus(res.status);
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

  const browserEnabled = status.engineMode !== 'disabled';

  const liveStatus = useMemo(() => {
    if (!browserEnabled) {
      return {
        tone: 'off' as const,
        title: t('browserEngineStatusOffTitle'),
        detail: t('browserEngineStatusOffDetail'),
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
  }, [browserEnabled, status.activeWebview2Surfaces, status.discardedSurfacesCount, t]);

  const handleToggleEnabled = async () => {
    if (busy) return;
    const nextEnabled = !browserEnabled;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const payload = nextEnabled
        ? ({ engineMode: 'webview2', agentEngine: 'built_in_isolated' } as const)
        : ({ engineMode: 'disabled' } as const);
      const res = await setBrowserEngineMode(payload);
      if (res?.status) {
        setStatus(res.status);
      }
      if (!nextEnabled) {
        const closed = res?.closedWebview2Surfaces ?? 0;
        if (closed > 0) {
          setFeedback(t('browserEngineSwitchedOffClosed', { count: closed }));
        }
      }
    } catch (err) {
      setError(formatErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-group" aria-labelledby="settings-browser-engine-title">
      <h2 id="settings-browser-engine-title" className="settings-group__title">
        {t('browserEngineGroupTitle')}
      </h2>
      <div className="ui-card" data-testid="browser-engine-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('browserEngineMasterTitle')}</h3>
            <p>
              {browserEnabled
                ? t('browserEngineModeDescBuiltin')
                : t('browserEngineModeDescOff')}
            </p>
          </div>
          <div className="settings-row__control">
            <button
              type="button"
              role="switch"
              aria-checked={browserEnabled}
              aria-label={t('browserEngineMasterTitle')}
              className="ui-switch"
              data-testid="browser-master-switch"
              disabled={busy}
              onClick={() => void handleToggleEnabled()}
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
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
