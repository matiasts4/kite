import React, { useEffect, useState } from 'react';
import type {
  RemoteRelayStatus,
  RemoteTailscaleMode,
  RemoteTailscaleStatus,
} from '../../../lib/ipc/remote';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';

function formatRelayBadge(
  relay: RemoteRelayStatus,
  locale?: AppLocale
): {
  label: string;
  tone: 'running' | 'accent' | 'warning' | 'failed' | 'neutral';
} {
  if (relay.state === 'connected') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteRelayStatusActive', undefined, locale),
      tone: 'running',
    };
  }
  if (relay.state === 'connecting') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteRelayStatusConnecting', undefined, locale),
      tone: 'accent',
    };
  }
  if (relay.state === 'error') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteRelayStatusError', undefined, locale),
      tone: 'failed',
    };
  }
  return {
    label: translate(settingsRuntimeMessages, 'remoteRelayStatusDisconnected', undefined, locale),
    tone: 'neutral',
  };
}

function formatTailscaleBadge(
  ts: RemoteTailscaleStatus,
  locale?: AppLocale
): {
  label: string;
  tone: 'running' | 'warning' | 'neutral';
} {
  if (!ts.installed) {
    return {
      label: translate(settingsRuntimeMessages, 'remoteTsNotInstalled', undefined, locale),
      tone: 'warning',
    };
  }
  if (!ts.running) {
    return {
      label: translate(settingsRuntimeMessages, 'remoteTsPendingLogin', undefined, locale),
      tone: 'warning',
    };
  }
  if (ts.activeMode === 'funnel') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteTsFunnelPublic', undefined, locale),
      tone: 'running',
    };
  }
  if (ts.activeMode === 'serve') {
    return {
      label: translate(settingsRuntimeMessages, 'remoteTsServeHttps', undefined, locale),
      tone: 'running',
    };
  }
  return {
    label: translate(settingsRuntimeMessages, 'remoteTsPrivateVpn', undefined, locale),
    tone: 'running',
  };
}

export interface RemoteExternalAccessSectionProps {
  relay: RemoteRelayStatus;
  tailscale: RemoteTailscaleStatus;
  selectedTailscaleMode: RemoteTailscaleMode;
  tailscaleBusy: boolean;
  tailscaleError: string | null;
  publicUrlInput: string;
  publicUrlSavedNotice: boolean;
  saving: boolean;
  loading: boolean;
  copiedTarget: string | null;
  onPublicUrlChange: (value: string) => void;
  onSavePublicUrl: () => void;
  onRefreshTailscale: () => void;
  onSelectTailscaleMode: (mode: RemoteTailscaleMode) => void;
  onCopyValue: (value: string, targetKey?: string) => void;
}

export const RemoteExternalAccessSection: React.FC<RemoteExternalAccessSectionProps> = ({
  relay,
  tailscale,
  selectedTailscaleMode,
  tailscaleBusy,
  tailscaleError,
  publicUrlInput,
  publicUrlSavedNotice,
  saving,
  loading,
  copiedTarget,
  onPublicUrlChange,
  onSavePublicUrl,
  onRefreshTailscale,
  onSelectTailscaleMode,
  onCopyValue,
}) => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const [tailscaleExpanded, setTailscaleExpanded] = useState<boolean>(
    () => tailscale.activeMode !== 'off'
  );

  useEffect(() => {
    if (tailscale.activeMode !== 'off') {
      setTailscaleExpanded(true);
    }
  }, [tailscale.activeMode]);

  const relayBadge = formatRelayBadge(relay, locale);
  const tailscaleBadge = formatTailscaleBadge(tailscale, locale);
  const hubLabel = relay.hubNodeName?.trim() || relay.hubBaseUrl?.trim() || null;
  const activeStreamsLabel =
    relay.activeStreams === 1
      ? t('remoteRelayStreamsOne')
      : relay.activeStreams > 1
        ? t('remoteRelayStreamsMany', { count: relay.activeStreams })
        : null;

  return (
    <section className="settings-group" aria-labelledby="remote-external-access-heading">
      <div className="remote-tab__group-head">
        <h2 id="remote-external-access-heading" className="settings-group__title">
          {t('remoteExternalAccessTitle')}
        </h2>
      </div>

      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">
              <span>{t('remoteRelayTitle')}</span>
              <span className="settings-badge" data-tone={relayBadge.tone}>
                {relayBadge.label}
              </span>
            </h3>
            {hubLabel || activeStreamsLabel ? (
              <div className="remote-tab__relay-meta">
                {hubLabel && (
                  <p>{t('remoteRelayHubLabel', { hub: hubLabel })}</p>
                )}
                {activeStreamsLabel && (
                  <span className="settings-badge" data-tone="accent">
                    {activeStreamsLabel}
                  </span>
                )}
              </div>
            ) : relay.state === 'connecting' ? (
              <p>{t('remoteRelayConnectingHint')}</p>
            ) : relay.state === 'error' ? (
              <p data-tone="failed">{relay.lastError || t('remoteRelayErrorFallback')}</p>
            ) : (
              <p>{t('remoteRelayDisconnectedHint')}</p>
            )}
          </div>
        </div>

        {(relay.publicRelayUrl || (relay.state === 'error' && relay.lastError && hubLabel)) && (
          <div className="remote-tab__relay-details">
            {relay.publicRelayUrl && (
              <div className="remote-tab__urls">
                <h4 className="remote-tab__urls-title">{t('remoteRelayPublicUrlTitle')}</h4>
                <div className="remote-tab__url-row">
                  <code className="remote-tab__url">{relay.publicRelayUrl}</code>
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    onClick={() => onCopyValue(relay.publicRelayUrl!)}
                  >
                    {copiedTarget === relay.publicRelayUrl ? t('commonCopied') : t('commonCopy')}
                  </button>
                </div>
              </div>
            )}

            {relay.state === 'error' && relay.lastError && hubLabel && (
              <p className="remote-tab__hint" data-tone="failed">
                {relay.lastError}
              </p>
            )}
          </div>
        )}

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
                onChange={(e) => onPublicUrlChange(e.target.value)}
              />
              <button
                type="button"
                className="secondary-button remote-tab__btn"
                disabled={saving || loading || tailscaleBusy}
                onClick={onSavePublicUrl}
              >
                {t('remoteSaveUrl')}
              </button>
              {publicUrlSavedNotice && (
                <span className="remote-tab__save-feedback">{t('commonSaved')}</span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          className="remote-tab__disclosure-trigger"
          aria-expanded={tailscaleExpanded}
          aria-controls="remote-tailscale-advanced-panel"
          onClick={() => setTailscaleExpanded((prev) => !prev)}
        >
          <span className="remote-tab__disclosure-copy">
            <span className="remote-tab__disclosure-title">
              <span>{t('remoteTsAdvancedTitle')}</span>
              <span className="settings-badge" data-tone={tailscaleBadge.tone}>
                {tailscaleBadge.label}
              </span>
            </span>
            {!tailscaleExpanded && (
              <span className="remote-tab__hint">{t('remoteTsAdvancedExpandHint')}</span>
            )}
          </span>
          <span
            aria-hidden="true"
            className="remote-tab__disclosure-chevron"
            data-open={tailscaleExpanded ? 'true' : 'false'}
          >
            ▸
          </span>
        </button>

        {tailscaleExpanded && (
          <div id="remote-tailscale-advanced-panel">
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">
                  <span>{t('remoteTailscaleTunnelTitle')}</span>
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
              <div className="settings-row__control">
                <div className="remote-tab__nodes-head-actions">
                  {tailscale.installed && tailscale.running && (
                    <fieldset aria-label={t('remoteTailscaleModeAria')} className="ui-segmented">
                      <button
                        type="button"
                        aria-pressed={selectedTailscaleMode === 'off'}
                        className="ui-segmented__item"
                        disabled={tailscaleBusy || saving || loading}
                        onClick={() => onSelectTailscaleMode('off')}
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
                        onClick={() => onSelectTailscaleMode('serve')}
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
                        onClick={() => onSelectTailscaleMode('funnel')}
                      >
                        {selectedTailscaleMode === 'funnel' && (
                          <SegmentedIndicator group="settings-remote-tailscale-mode" />
                        )}
                        <span>{t('remoteTailscaleModeFunnel')}</span>
                      </button>
                    </fieldset>
                  )}
                  <button
                    type="button"
                    className="secondary-button remote-tab__copy-btn"
                    disabled={tailscaleBusy || loading}
                    onClick={onRefreshTailscale}
                  >
                    {tailscaleBusy ? t('remoteChecking') : t('remoteCheck')}
                  </button>
                </div>
              </div>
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
                      onClick={() => onCopyValue('winget install Tailscale.Tailscale')}
                    >
                      {copiedTarget === 'winget install Tailscale.Tailscale'
                        ? t('commonCopied')
                        : t('commonCopy')}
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
                      onClick={() => onCopyValue(tailscale.httpsUrl!)}
                    >
                      {copiedTarget === tailscale.httpsUrl ? t('commonCopied') : t('commonCopy')}
                    </button>
                  </div>
                </div>
              )}

              {tailscale.installed && tailscale.running && (
                <p className="remote-tab__hint">{t('remoteTailscaleFunnelHint')}</p>
              )}

              {tailscale.approvalUrl && (
                <div className="remote-tab__callout" data-tone="warning">
                  <p className="remote-tab__hint">{t('remoteTailscaleApprovalHint')}</p>
                  <div className="remote-tab__url-row">
                    <code className="remote-tab__url">{tailscale.approvalUrl}</code>
                    <button
                      type="button"
                      className="secondary-button remote-tab__copy-btn"
                      onClick={() => onCopyValue(tailscale.approvalUrl!)}
                    >
                      {copiedTarget === tailscale.approvalUrl
                        ? t('remoteLinkCopied')
                        : t('remoteCopyLink')}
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
          </div>
        )}
      </div>
    </section>
  );
};
