import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './remote-tab.css';
import {
  configureRemoteGateway,
  configureRemoteTailscale,
  createRemotePairing,
  getRemoteGatewayStatus,
  getRemoteTailscaleStatus,
  listRemoteDevices,
  revokeRemoteDevice,
  type MobileUpdateStatus,
  type RemoteBindMode,
  type RemoteGatewayStatus,
  type RemotePairedDevice,
  type RemotePairingSession,
  type RemoteTailscaleMode,
  type RemoteTailscaleStatus,
} from '../../../lib/ipc/remote';
import { generateQrSvgData } from '../../../lib/remote/qrSvg';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

const DEFAULT_MOBILE_UPDATE: MobileUpdateStatus = {
  available: false,
  feedDir: '',
  versionName: null,
  versionCode: null,
  filename: null,
  sha256: null,
  sizeBytes: null,
  releaseNotes: null,
  publishedAtUnixMs: null,
  downloadPath: '/mobile/app/latest.apk',
};

const DEFAULT_TAILSCALE_STATUS: RemoteTailscaleStatus = {
  installed: false,
  cliPath: null,
  backendState: 'NotInstalled',
  running: false,
  ipv4: null,
  dnsName: null,
  magicDnsSuffix: null,
  funnelCapable: false,
  configuredMode: 'off',
  activeMode: 'off',
  httpsUrl: null,
  directIpUrl: null,
  approvalUrl: null,
  lastError: null,
};

const DEFAULT_GATEWAY_STATUS: RemoteGatewayStatus = {
  enabled: false,
  running: false,
  port: 17420,
  bindMode: 'lan',
  autoStart: false,
  publicUrl: null,
  tailscaleMode: 'off',
  connectedClients: 0,
  mobileUpdate: DEFAULT_MOBILE_UPDATE,
};

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatPlatformLabel(platform: string, locale?: AppLocale): string {
  const normalized = platform.trim().toLowerCase();
  if (normalized === 'android') return 'Android';
  if (normalized === 'ios') return 'iOS';
  if (normalized === 'web') return 'Web';
  return platform || translate(settingsRuntimeMessages, 'remoteDeviceFallback', undefined, locale);
}

function formatLocaleDateTime(unixMs: number, locale?: AppLocale): string {
  try {
    const tag = locale === 'es' ? 'es-ES' : 'en-US';
    return new Intl.DateTimeFormat(tag, { dateStyle: 'short', timeStyle: 'short' }).format(
      new Date(unixMs)
    );
  } catch (err) {
    console.warn('[RemoteTab] Failed to format timestamp:', err);
    return new Date(unixMs).toLocaleString();
  }
}

function formatLastSeen(unixMs: number, locale?: AppLocale): string {
  if (!Number.isFinite(unixMs) || unixMs <= 0) {
    return translate(settingsRuntimeMessages, 'remoteJustPaired', undefined, locale);
  }
  return formatLocaleDateTime(unixMs, locale);
}

function formatPublishedAt(unixMs: number | null | undefined, locale?: AppLocale): string | null {
  if (unixMs == null || !Number.isFinite(unixMs) || unixMs <= 0) return null;
  return formatLocaleDateTime(unixMs, locale);
}

function formatBytes(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatSha256Preview(sha256: string | null | undefined): string | null {
  const trimmed = sha256?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 12)}…${trimmed.slice(-6)}`;
}

function formatMobileVersion(update: MobileUpdateStatus): string | null {
  const version = update.versionName?.trim();
  const code = update.versionCode;
  if (version && code != null) return `v${version} (build ${code})`;
  if (version) return `v${version}`;
  if (code != null) return `Build ${code}`;
  return null;
}

function formatTailscaleBadge(
  ts: RemoteTailscaleStatus,
  locale?: AppLocale
): {
  label: string;
  tone: 'running' | 'warning' | 'neutral';
} {
  if (!ts.installed) {
    return { label: translate(settingsRuntimeMessages, 'remoteTsNotInstalled', undefined, locale), tone: 'warning' };
  }
  if (!ts.running) {
    return { label: translate(settingsRuntimeMessages, 'remoteTsPendingLogin', undefined, locale), tone: 'warning' };
  }
  if (ts.activeMode === 'funnel') {
    return { label: translate(settingsRuntimeMessages, 'remoteTsFunnelPublic', undefined, locale), tone: 'running' };
  }
  if (ts.activeMode === 'serve') {
    return { label: translate(settingsRuntimeMessages, 'remoteTsServeHttps', undefined, locale), tone: 'running' };
  }
  return { label: translate(settingsRuntimeMessages, 'remoteTsPrivateVpn', undefined, locale), tone: 'running' };
}

export const RemoteTab: React.FC = () => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const [status, setStatus] = useState<RemoteGatewayStatus>(DEFAULT_GATEWAY_STATUS);
  const [devices, setDevices] = useState<RemotePairedDevice[]>([]);
  const [bindMode, setBindMode] = useState<RemoteBindMode>('lan');
  const [portInput, setPortInput] = useState<string>('17420');
  const [publicUrlInput, setPublicUrlInput] = useState<string>('');
  const [tailscaleOverride, setTailscaleOverride] = useState<RemoteTailscaleStatus | null>(null);
  const [tailscaleBusy, setTailscaleBusy] = useState<boolean>(false);
  const [tailscaleError, setTailscaleError] = useState<string | null>(null);
  const [publicUrlSavedNotice, setPublicUrlSavedNotice] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);
  const [pairing, setPairing] = useState<RemotePairingSession | null>(null);
  const [pairingLoading, setPairingLoading] = useState<boolean>(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
  const [pairedNotice, setPairedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const publicUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pairedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousDeviceIdsRef = useRef<Set<string>>(new Set());
  const pairingRef = useRef<RemotePairingSession | null>(null);
  pairingRef.current = pairing;

  const applyStatusSnapshot = useCallback((next: RemoteGatewayStatus, syncInputs = true) => {
    setStatus(next);
    if (next.tailscale) {
      setTailscaleOverride(next.tailscale);
    }
    if (syncInputs) {
      setBindMode(next.bindMode);
      setPortInput(String(next.port));
      setPublicUrlInput(next.publicUrl ?? '');
    }
  }, []);

  const loadSnapshot = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoading(true);
      }
      try {
        const [gatewayRes, devicesRes] = await Promise.all([
          getRemoteGatewayStatus(),
          listRemoteDevices(),
        ]);
        const prevIds = previousDeviceIdsRef.current;
        const newlyPaired = devicesRes.find((d) => !prevIds.has(d.id));
        previousDeviceIdsRef.current = new Set(devicesRes.map((d) => d.id));

        if (silent && pairingRef.current && gatewayRes.pairingActive === false && newlyPaired) {
          setPairing(null);
          setPairedNotice(
            translate(settingsRuntimeMessages, 'remoteDevicePairedSuccess', { name: newlyPaired.name })
          );
          if (pairedTimerRef.current) clearTimeout(pairedTimerRef.current);
          pairedTimerRef.current = setTimeout(() => setPairedNotice(null), 5000);
        }

        applyStatusSnapshot(gatewayRes, !silent);
        setDevices(devicesRes);
        setError(null);
      } catch (err) {
        console.warn('[RemoteTab] Failed to load remote gateway snapshot:', err);
        if (!silent) {
          setError(
            extractErrorMessage(
              err,
              translate(settingsRuntimeMessages, 'remoteStatusLoadError')
            )
          );
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [applyStatusSnapshot]
  );

  useEffect(() => {
    void loadSnapshot();
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      if (publicUrlTimerRef.current) clearTimeout(publicUrlTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (pairedTimerRef.current) clearTimeout(pairedTimerRef.current);
    };
  }, [loadSnapshot]);

  const isActive = status.running ?? status.enabled;

  useEffect(() => {
    if (!isActive && !pairing) return;
    const poll = setInterval(() => {
      void loadSnapshot({ silent: true });
    }, 3000);
    return () => clearInterval(poll);
  }, [isActive, pairing, loadSnapshot]);

  useEffect(() => {
    if (!pairing) {
      setRemainingSeconds(0);
      return;
    }
    const updateRemaining = () => {
      const diffSec = Math.max(
        0,
        Math.ceil((pairing.expiresAtUnixMs - Date.now()) / 1000)
      );
      setRemainingSeconds(diffSec);
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 1000);
    return () => clearInterval(timer);
  }, [pairing]);

  const updateGatewayConfig = useCallback(
    async (
      patch: Parameters<typeof configureRemoteGateway>[0],
      fallbackError: string,
      notifySaved = false
    ) => {
      if (saving || loading) return;
      setSaving(true);
      setError(null);
      try {
        const updated = await configureRemoteGateway(patch);
        applyStatusSnapshot(updated);
        if (notifySaved) {
          setSavedNotice(true);
          if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
          savedTimerRef.current = setTimeout(() => setSavedNotice(false), 2500);
        }
      } catch (err) {
        console.warn('[RemoteTab] Failed to configure remote gateway:', err);
        setError(extractErrorMessage(err, fallbackError));
      } finally {
        setSaving(false);
      }
    },
    [applyStatusSnapshot, loading, saving]
  );

  const handleToggleEnabled = () => {
    const nextEnabled = !status.enabled;
    if (!nextEnabled) {
      setPairing(null);
      setPairedNotice(null);
    }
    void updateGatewayConfig(
      { enabled: nextEnabled },
      t('remoteToggleError')
    );
  };

  const handleToggleAutoStart = () =>
    void updateGatewayConfig({ autoStart: !status.autoStart }, t('remoteAutoStartError'));

  const handleSaveNetworkConfig = () => {
    if (saving || loading) return;
    const parsedPort = Number(portInput);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      setError(t('remotePortValidationError'));
      return;
    }
    void updateGatewayConfig(
      { port: parsedPort, bindMode, autoStart: status.autoStart },
      t('remoteNetworkSaveError'),
      true
    );
  };

  const handleRefreshTailscale = async () => {
    if (tailscaleBusy || loading) return;
    setTailscaleBusy(true);
    setTailscaleError(null);
    try {
      const probed = await getRemoteTailscaleStatus(true);
      setTailscaleOverride(probed);
      await loadSnapshot({ silent: true });
    } catch (err) {
      setTailscaleError(extractErrorMessage(err, t('remoteTailscaleCheckError')));
    } finally {
      setTailscaleBusy(false);
    }
  };

  const handleSelectTailscaleMode = async (nextMode: RemoteTailscaleMode) => {
    if (tailscaleBusy || saving || loading) return;
    const currentMode = (tailscaleOverride ?? status.tailscale)?.activeMode ?? status.tailscaleMode ?? 'off';
    if (nextMode === currentMode) return;
    setTailscaleBusy(true);
    setTailscaleError(null);
    try {
      const updated = await configureRemoteTailscale(nextMode);
      applyStatusSnapshot(updated, false);
    } catch (err) {
      setTailscaleError(extractErrorMessage(err, t('remoteTailscaleModeError')));
      try {
        setTailscaleOverride(await getRemoteTailscaleStatus(true));
      } catch {
        // Best effort refresh to capture approvalUrl if CLI emitted one
      }
    } finally {
      setTailscaleBusy(false);
    }
  };

  const handleSavePublicUrl = async () => {
    if (saving || loading || tailscaleBusy) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await configureRemoteGateway({ publicUrl: publicUrlInput.trim() });
      applyStatusSnapshot(updated, true);
      setPublicUrlSavedNotice(true);
      if (publicUrlTimerRef.current) clearTimeout(publicUrlTimerRef.current);
      publicUrlTimerRef.current = setTimeout(() => setPublicUrlSavedNotice(false), 2500);
    } catch (err) {
      setError(extractErrorMessage(err, t('remotePublicUrlSaveError')));
    } finally {
      setSaving(false);
    }
  };

  const tailscale = tailscaleOverride ?? status.tailscale ?? DEFAULT_TAILSCALE_STATUS;
  const tailscaleBadge = formatTailscaleBadge(tailscale, locale);
  const selectedTailscaleMode: RemoteTailscaleMode =
    tailscale.activeMode !== 'off'
      ? tailscale.activeMode
      : status.tailscaleMode ?? tailscale.configuredMode ?? 'off';

  const handleGeneratePairing = async () => {
    if (pairingLoading || loading || saving) return;
    setPairingLoading(true);
    setPairedNotice(null);
    setError(null);
    try {
      if (!isActive) {
        const updated = await configureRemoteGateway({ enabled: true });
        applyStatusSnapshot(updated);
        if (updated.running === false || updated.enabled === false) {
          throw new Error(updated.lastError || t('remotePairingStartError'));
        }
      }
      setPairing(await createRemotePairing());
    } catch (err) {
      console.warn('[RemoteTab] Failed to create pairing QR session:', err);
      setError(extractErrorMessage(err, t('remotePairingCreateError')));
    } finally {
      setPairingLoading(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    if (revokingId) return;
    setRevokingId(deviceId);
    setError(null);
    try {
      setDevices(await revokeRemoteDevice(deviceId));
      try {
        applyStatusSnapshot(await getRemoteGatewayStatus());
      } catch (statusErr) {
        console.warn('[RemoteTab] Failed to refresh gateway status after revoke:', statusErr);
      }
    } catch (err) {
      console.warn('[RemoteTab] Failed to revoke remote device:', err);
      setError(extractErrorMessage(err, t('remoteRevokeError')));
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopyValue = async (value: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopiedTarget(value);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedTarget(null), 2000);
    } catch (err) {
      console.warn('[RemoteTab] Clipboard copy failed:', err);
      setError(t('remoteCopyError'));
    }
  };

  const qrRenderState = useMemo(() => {
    if (!pairing?.uri) return { qr: null, qrError: null };
    try {
      return { qr: generateQrSvgData(pairing.uri), qrError: null };
    } catch (err) {
      console.warn('[RemoteTab] Failed to encode pairing URI into QR:', err);
      return {
        qr: null,
        qrError: extractErrorMessage(err, t('remoteQrEncodeError')),
      };
    }
  }, [pairing, t]);

  const candidateUrls = useMemo(() => {
    if (!pairing) return [];
    if (Array.isArray(pairing.candidateUrls) && pairing.candidateUrls.length > 0) {
      return pairing.candidateUrls;
    }
    return (pairing.hosts ?? []).map((host) => `http://${host}:${pairing.port}`);
  }, [pairing]);

  const statusCandidateUrls = useMemo(() => {
    if (Array.isArray(status.candidateUrls) && status.candidateUrls.length > 0) {
      return status.candidateUrls;
    }
    return (status.candidateHosts ?? []).map((host) => `http://${host}:${status.port}`);
  }, [status]);

  const clientsCount = status.connectedClients ?? 0;
  const clientsLabel =
    clientsCount === 1
      ? t('remoteClientsOne')
      : t('remoteClientsMany', { count: clientsCount });

  const emuPairCommand = pairing ? `npm run emu:pair "${pairing.uri}"` : '';

  const mobileUpdate = status.mobileUpdate;
  const mobileUpdateAvailable = Boolean(mobileUpdate?.available);
  const mobileFeedDir = mobileUpdate?.feedDir?.trim() ?? '';
  const mobileDownloadPath = mobileUpdate?.downloadPath?.trim() ?? '';
  const mobileVersionLabel = mobileUpdate ? formatMobileVersion(mobileUpdate) : null;
  const mobileSizeLabel = mobileUpdate ? formatBytes(mobileUpdate.sizeBytes) : null;
  const mobileShaPreview = mobileUpdate ? formatSha256Preview(mobileUpdate.sha256) : null;
  const mobilePublishedLabel = mobileUpdate
    ? formatPublishedAt(mobileUpdate.publishedAtUnixMs, locale)
    : null;
  const mobileReleaseNotes = mobileUpdate?.releaseNotes?.trim() || null;
  const mobileMetaParts = [
    mobileVersionLabel,
    mobileUpdate?.filename?.trim() || null,
    mobileSizeLabel,
    mobilePublishedLabel ? t('remotePublishedLabel', { date: mobilePublishedLabel }) : null,
  ].filter((part): part is string => Boolean(part));

  return (
    <>
      {error && (
        <div className="remote-tab__alert" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="ghost-button remote-tab__alert-dismiss"
            onClick={() => setError(null)}
          >
            {t('commonDismiss')}
          </button>
        </div>
      )}

      {pairedNotice && (
        <div className="remote-tab__success" role="status">
          <span>{pairedNotice}</span>
          <button
            type="button"
            className="ghost-button remote-tab__alert-dismiss"
            onClick={() => setPairedNotice(null)}
          >
            {t('commonHide')}
          </button>
        </div>
      )}

      <section className="settings-group" aria-labelledby="remote-gateway-status-heading">
        <h2 id="remote-gateway-status-heading" className="settings-group__title">{t('remoteGatewayTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <span>{t('remoteServerStatusTitle')}</span>
                <span className="settings-badge" data-tone={isActive ? 'running' : 'warning'}>
                  {isActive ? t('remoteStatusActive') : t('remoteStatusStopped')}
                </span>
              </h3>
              <p>
                {isActive
                  ? t('remoteRunningSummary', {
                      port: status.port,
                      clients: clientsLabel,
                      host: status.hostName ? ` · ${status.hostName}` : '',
                    })
                  : t('remoteStoppedSummary', { port: status.port, clients: clientsLabel })}
              </p>
              {status.lastError && <p data-tone="failed">{status.lastError}</p>}
            </div>
            <div className="settings-row__control">
              <button type="button" role="switch" aria-checked={status.enabled} aria-label={t('remoteEnableGatewayAria')} className="ui-switch" disabled={saving || loading} onClick={handleToggleEnabled}>
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          {isActive && statusCandidateUrls.length > 0 && (
            <div className="remote-tab__status-urls">
              <h4 className="remote-tab__urls-title">{t('remoteListeningUrlsTitle')}</h4>
              {statusCandidateUrls.map((url) => (
                <div key={url} className="remote-tab__url-row">
                  <code className="remote-tab__url">{url}</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue(url)}
                  >
                    {copiedTarget === url ? t('commonCopied') : t('commonCopy')}
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('remoteAutoStartTitle')}</h3>
              <p>{t('remoteAutoStartDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button type="button" role="switch" aria-checked={status.autoStart} aria-label={t('remoteAutoStartAria')} className="ui-switch" disabled={saving || loading} onClick={handleToggleAutoStart}>
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-network-heading">
        <h2 id="remote-network-heading" className="settings-group__title">{t('remoteNetworkTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('remoteListenModeTitle')}</h3>
              <p>{t('remoteListenModeDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('remoteListenModeAria')} className="ui-segmented">
                <button type="button" aria-pressed={bindMode === 'lan'} className="ui-segmented__item" disabled={saving || loading} onClick={() => setBindMode('lan')}>
                  {bindMode === 'lan' && <SegmentedIndicator group="settings-remote-bind-mode" />}
                  <span>{t('remoteBindLan')}</span>
                </button>
                <button type="button" aria-pressed={bindMode === 'loopback'} className="ui-segmented__item" disabled={saving || loading} onClick={() => setBindMode('loopback')}>
                  {bindMode === 'loopback' && <SegmentedIndicator group="settings-remote-bind-mode" />}
                  <span>{t('remoteBindLoopback')}</span>
                </button>
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <label htmlFor="remote-gateway-port">{t('remoteTcpPortLabel')}</label>
              </h3>
              <p>{t('remoteTcpPortDesc')}</p>
            </div>
            <div className="settings-row__control">
              <div className="remote-tab__port-actions">
                <input
                  id="remote-gateway-port"
                  type="number"
                  min={1024}
                  max={65535}
                  className="ui-field remote-tab__port-input"
                  value={portInput}
                  disabled={saving || loading}
                  onChange={(e) => setPortInput(e.target.value)}
                />
                <button
                  type="button"
                  className="primary-button remote-tab__btn"
                  disabled={saving || loading}
                  onClick={handleSaveNetworkConfig}
                >
                  {t('remoteSaveSettings')}
                </button>
                {savedNotice && <span className="remote-tab__save-feedback">{t('commonSaved')}</span>}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-tailscale-heading">
        <div className="remote-tab__group-head">
          <h2 id="remote-tailscale-heading" className="settings-group__title">
            {t('remoteExternalAccessTitle')}
          </h2>
          <button
            type="button"
            className="secondary-button remote-tab__copy-btn"
            disabled={tailscaleBusy || loading}
            onClick={() => void handleRefreshTailscale()}
          >
            {tailscaleBusy ? t('remoteChecking') : t('remoteCheck')}
          </button>
        </div>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <span>{t('remoteTailscaleTunnelTitle')}</span>
                <span className="settings-badge" data-tone={tailscaleBadge.tone}>
                  {tailscaleBadge.label}
                </span>
              </h3>
              <p>
                {!tailscale.installed
                  ? t('remoteTailscaleNotInstalledDesc')
                  : !tailscale.running
                    ? t('remoteTailscalePendingDesc', { state: tailscale.backendState })
                    : [
                        tailscale.ipv4 ? `IP: ${tailscale.ipv4}` : null,
                        tailscale.dnsName ? `Host: ${tailscale.dnsName}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || t('remoteTailscaleConnectedFallback')}
              </p>
            </div>
            {tailscale.installed && tailscale.running && (
              <div className="settings-row__control">
                <fieldset aria-label={t('remoteTailscaleModeAria')} className="ui-segmented">
                  <button
                    type="button"
                    aria-pressed={selectedTailscaleMode === 'off'}
                    className="ui-segmented__item"
                    disabled={tailscaleBusy || saving || loading}
                    onClick={() => void handleSelectTailscaleMode('off')}
                  >
                    {selectedTailscaleMode === 'off' && (
                      <SegmentedIndicator group="settings-remote-tailscale-mode" />
                    )}
                    <span>{t('remoteTailscaleModeOff')}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={selectedTailscaleMode === 'serve'}
                    className="ui-segmented__item"
                    disabled={tailscaleBusy || saving || loading}
                    onClick={() => void handleSelectTailscaleMode('serve')}
                  >
                    {selectedTailscaleMode === 'serve' && (
                      <SegmentedIndicator group="settings-remote-tailscale-mode" />
                    )}
                    <span>{t('remoteTailscaleModeServe')}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={selectedTailscaleMode === 'funnel'}
                    className="ui-segmented__item"
                    disabled={tailscaleBusy || saving || loading}
                    onClick={() => void handleSelectTailscaleMode('funnel')}
                  >
                    {selectedTailscaleMode === 'funnel' && (
                      <SegmentedIndicator group="settings-remote-tailscale-mode" />
                    )}
                    <span>{t('remoteTailscaleModeFunnel')}</span>
                  </button>
                </fieldset>
              </div>
            )}
          </div>

          <div className="remote-tab__tailscale-details">
            {!tailscale.installed && (
              <div className="remote-tab__urls">
                <h4 className="remote-tab__urls-title">{t('remoteTailscaleInstallTitle')}</h4>
                <div className="remote-tab__url-row">
                  <code className="remote-tab__url">winget install Tailscale.Tailscale</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue('winget install Tailscale.Tailscale')}
                  >
                    {copiedTarget === 'winget install Tailscale.Tailscale' ? t('commonCopied') : t('commonCopy')}
                  </button>
                </div>
              </div>
            )}

            {tailscale.installed && tailscale.running && tailscale.httpsUrl && (
              <div className="remote-tab__urls">
                <h4 className="remote-tab__urls-title">{t('remoteTailscaleHttpsTitle')}</h4>
                <div className="remote-tab__url-row">
                  <code className="remote-tab__url">{tailscale.httpsUrl}</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue(tailscale.httpsUrl!)}
                  >
                    {copiedTarget === tailscale.httpsUrl ? t('commonCopied') : t('commonCopy')}
                  </button>
                </div>
              </div>
            )}

            {tailscale.installed && tailscale.running && (
              <p className="remote-tab__hint">
                {t('remoteTailscaleFunnelHint')}
              </p>
            )}

            {tailscale.approvalUrl && (
              <div className="remote-tab__callout" data-tone="warning">
                <p className="remote-tab__hint">
                  {t('remoteTailscaleApprovalHint')}
                </p>
                <div className="remote-tab__url-row">
                  <code className="remote-tab__url">{tailscale.approvalUrl}</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => void handleCopyValue(tailscale.approvalUrl!)}
                  >
                    {copiedTarget === tailscale.approvalUrl ? t('remoteLinkCopied') : t('remoteCopyLink')}
                  </button>
                </div>
              </div>
            )}

            {(tailscaleError || tailscale.lastError) && (
              <p className="remote-tab__hint" data-tone="failed">
                {tailscaleError || tailscale.lastError}
              </p>
            )}
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <label htmlFor="remote-public-url">{t('remotePublicUrlLabel')}</label>
              </h3>
              <p>{t('remotePublicUrlDesc')}</p>
            </div>
            <div className="settings-row__control">
              <div className="remote-tab__public-url-actions">
                <input
                  id="remote-public-url"
                  type="url"
                  className="ui-field remote-tab__public-url-input"
                  placeholder={t('remotePublicUrlPlaceholder')}
                  value={publicUrlInput}
                  disabled={saving || loading || tailscaleBusy}
                  onChange={(e) => setPublicUrlInput(e.target.value)}
                />
                <button
                  type="button"
                  className="secondary-button remote-tab__btn"
                  disabled={saving || loading || tailscaleBusy}
                  onClick={() => void handleSavePublicUrl()}
                >
                  {t('remoteSaveUrl')}
                </button>
                {publicUrlSavedNotice && (
                  <span className="remote-tab__save-feedback">{t('commonSaved')}</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-pairing-heading">
        <h2 id="remote-pairing-heading" className="settings-group__title">
          {t('remotePairingTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('remoteQrTitle')}</h3>
              <p>{t('remoteQrDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                className="primary-button remote-tab__btn"
                disabled={pairingLoading || loading}
                onClick={handleGeneratePairing}
              >
                {pairingLoading ? t('remoteGenerating') : t('remoteGenerateQr')}
              </button>
            </div>
          </div>

          {pairing && (
            <div className="remote-tab__pairing-panel">
              {qrRenderState.qr ? (
                <div className="remote-tab__qr-col">
                  <div
                    className="remote-tab__qr-frame"
                    data-expired={remainingSeconds <= 0 ? 'true' : 'false'}
                  >
                    <svg
                      role="img"
                      aria-label={t('remoteQrAria')}
                      className="remote-tab__qr-svg"
                      viewBox={`-4 -4 ${qrRenderState.qr.size + 8} ${qrRenderState.qr.size + 8}`}
                      shapeRendering="crispEdges"
                    >
                      <path d={qrRenderState.qr.svgPath} fill="currentColor" />
                    </svg>
                  </div>
                  <div className="remote-tab__uri-actions">
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(pairing.uri)}
                    >
                      {copiedTarget === pairing.uri ? t('remoteLinkCopied') : t('remoteCopyLink')}
                    </button>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      disabled={pairingLoading || loading}
                      onClick={() => void handleGeneratePairing()}
                    >
                      {t('remoteNewCode')}
                    </button>
                  </div>
                </div>
              ) : (
                qrRenderState.qrError && (
                  <p className="settings-note" data-tone="failed">{qrRenderState.qrError}</p>
                )
              )}

              <div className="remote-tab__pairing-meta">
                <div className="remote-tab__code-box">
                  <div>
                    <div className="remote-tab__code-label">{t('remoteSixDigitCode')}</div>
                    <code className="remote-tab__code">{pairing.code}</code>
                  </div>
                  <span className="remote-tab__ttl" data-expired={remainingSeconds <= 0 ? 'true' : 'false'}>
                    {remainingSeconds > 0
                      ? t('remoteExpiresIn', { time: formatCountdown(remainingSeconds) })
                      : t('remoteCodeExpired')}
                  </span>
                </div>

                {candidateUrls.length > 0 && (
                  <div className="remote-tab__urls">
                    <h4 className="remote-tab__urls-title">{t('remoteCandidateUrlsTitle')}</h4>
                    {candidateUrls.map((url) => (
                      <div key={url} className="remote-tab__url-row">
                        <code className="remote-tab__url">{url}</code>
                        <button
                          type="button"
                          className="secondary-button remote-tab__copy-btn"
                          onClick={() => void handleCopyValue(url)}
                        >
                          {copiedTarget === url ? t('commonCopied') : t('commonCopy')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {pairing.secret && (
                  <div className="remote-tab__urls">
                    <h4 className="remote-tab__urls-title">{t('remoteSecretTitle')}</h4>
                    <div className="remote-tab__url-row">
                      <code className="remote-tab__url">{pairing.secret}</code>
                      <button
                        type="button"
                        className="secondary-button remote-tab__copy-btn"
                        onClick={() => void handleCopyValue(pairing.secret)}
                      >
                        {copiedTarget === pairing.secret ? t('commonCopied') : t('commonCopy')}
                      </button>
                    </div>
                  </div>
                )}

                <div className="remote-tab__urls">
                  <h4 className="remote-tab__urls-title">{t('remoteEmulatorTitle')}</h4>
                  <div className="remote-tab__url-row">
                    <code className="remote-tab__url">{emuPairCommand}</code>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(emuPairCommand)}
                    >
                      {copiedTarget === emuPairCommand ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-devices-heading">
        <div className="remote-tab__group-head">
          <h2 id="remote-devices-heading" className="settings-group__title">
            {t('remoteDevicesTitle', { count: devices.length })}
          </h2>
          <button
            type="button"
            className="secondary-button remote-tab__copy-btn"
            disabled={loading}
            onClick={() => void loadSnapshot()}
          >
            {t('commonRefresh')}
          </button>
        </div>
        <div className="ui-card">
          {devices.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('remoteDevicesEmptyTitle')}</h3>
                <p>{t('remoteDevicesEmptyDesc')}</p>
              </div>
            </div>
          ) : (
            devices.map((device) => (
              <div key={device.id} className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title remote-tab__device-title">
                    <span>{device.name}</span>
                    <span className="settings-badge" data-tone="accent">
                      {formatPlatformLabel(device.platform, locale)}
                    </span>
                    {device.connected && (
                      <span className="settings-badge" data-tone="running">{t('remoteConnectedBadge')}</span>
                    )}
                  </h3>
                  <p>{t('remoteLastActivity', { time: formatLastSeen(device.lastSeenUnixMs, locale) })}</p>
                </div>
                <div className="settings-row__control">
                  <button
                    type="button"
                    className="danger-button remote-tab__btn"
                    disabled={revokingId === device.id}
                    aria-label={t('remoteRevokeAria', { name: device.name })}
                    onClick={() => void handleRevokeDevice(device.id)}
                  >
                    {revokingId === device.id ? t('remoteRevoking') : t('remoteRevoke')}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="remote-mobile-update-heading">
        <div className="remote-tab__group-head">
          <h2 id="remote-mobile-update-heading" className="settings-group__title">
            {t('remoteMobileUpdatesTitle')}
          </h2>
          <button
            type="button"
            className="secondary-button remote-tab__copy-btn"
            disabled={loading}
            onClick={() => void loadSnapshot()}
          >
            {t('commonRefresh')}
          </button>
        </div>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                <span>{t('remotePublishedApkTitle')}</span>
                <span
                  className="settings-badge"
                  data-tone={mobileUpdateAvailable ? 'running' : 'neutral'}
                >
                  {mobileUpdateAvailable ? t('remotePublishedBadge') : t('remoteNoApkBadge')}
                </span>
              </h3>
              {mobileUpdateAvailable && mobileUpdate ? (
                <>
                  {mobileMetaParts.length > 0 && <p>{mobileMetaParts.join(' · ')}</p>}
                  {mobileShaPreview && (
                    <p>
                      SHA-256:{' '}
                      <code title={mobileUpdate.sha256 ?? undefined}>{mobileShaPreview}</code>
                    </p>
                  )}
                  {mobileReleaseNotes && <p>{mobileReleaseNotes}</p>}
                </>
              ) : (
                <p>
                  {t('remoteNoApkBefore')}
                  <code>npm run release:local</code> {t('remoteNoApkAfter')}
                </p>
              )}
            </div>
          </div>

          {((mobileUpdateAvailable && mobileDownloadPath) || mobileFeedDir) && (
            <div className="remote-tab__status-urls">
              {mobileUpdateAvailable && mobileDownloadPath && (
                <div className="remote-tab__urls">
                  <h4 className="remote-tab__urls-title">{t('remoteDownloadEndpointTitle')}</h4>
                  <div className="remote-tab__url-row">
                    <code className="remote-tab__url">{mobileDownloadPath}</code>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(mobileDownloadPath)}
                    >
                      {copiedTarget === mobileDownloadPath ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </div>
                </div>
              )}

              {mobileFeedDir && (
                <div className="remote-tab__urls">
                  <h4 className="remote-tab__urls-title">{t('remoteFeedDirTitle')}</h4>
                  <div className="remote-tab__url-row">
                    <code className="remote-tab__url" title={mobileFeedDir}>
                      {mobileFeedDir}
                    </code>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => void handleCopyValue(mobileFeedDir)}
                    >
                      {copiedTarget === mobileFeedDir ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </>
  );
};
