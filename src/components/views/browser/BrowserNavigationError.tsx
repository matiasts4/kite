import React from 'react';
import type { BrowserNavigationError as BrowserNavigationErrorData } from '../../../types';
import type { DiscoveredBrowserServer } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  RotateCwIcon,
  ServerIcon,
  WifiOffIcon,
} from './browserIcons';

export interface BrowserNavigationErrorProps {
  error: BrowserNavigationErrorData;
  canGoBack: boolean;
  busy: boolean;
  discoveredServers: DiscoveredBrowserServer[];
  discoveringServers: boolean;
  onRetry: () => void;
  onBack: () => void;
  onOpenExternal: (url: string) => void;
  onRescanServers: () => void;
  onOpenServer: (url: string) => void;
}

export const BrowserNavigationError: React.FC<BrowserNavigationErrorProps> = ({
  error,
  canGoBack,
  busy,
  discoveredServers,
  discoveringServers,
  onRetry,
  onBack,
  onOpenExternal,
  onRescanServers,
  onOpenServer,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const failedPort = (() => {
    if (!error.url) return null;
    try {
      const parsed = new URL(error.url);
      if (parsed.port) {
        const numeric = Number.parseInt(parsed.port, 10);
        return Number.isFinite(numeric) ? numeric : null;
      }
      if (parsed.protocol === 'https:') return 443;
      if (parsed.protocol === 'http:') return 80;
    } catch {
      return null;
    }
    return null;
  })();
  const visibleServers = failedPort === null
    ? discoveredServers
    : discoveredServers.filter((srv) => srv.port !== failedPort);
  return (
    <div
      className="browser-nav-error"
      data-testid="browser-navigation-error"
      role="alert"
    >
      <div className="browser-nav-error__card">
        <div className="browser-nav-error__icon" aria-hidden="true">
          <WifiOffIcon size={24} />
        </div>
        <span className="browser-nav-error__code">{error.code}</span>
        <h3 className="browser-nav-error__title">{error.title}</h3>
        <p className="browser-nav-error__message">{error.message}</p>
        {error.url && (
          <code className="browser-nav-error__url" title={error.url}>
            {error.url}
          </code>
        )}

        <div className="browser-nav-error__actions">
          <button
            type="button"
            className="browser-nav-error__btn browser-nav-error__btn--primary"
            data-testid="browser-nav-error-retry"
            disabled={busy}
            onClick={onRetry}
          >
            <RotateCwIcon size={12} />
            <span>{t('commonRetry')}</span>
          </button>
          {canGoBack && (
            <button
              type="button"
              className="browser-nav-error__btn"
              data-testid="browser-nav-error-back"
              disabled={busy}
              onClick={onBack}
            >
              <ArrowLeftIcon size={12} />
              <span>{t('commonBack')}</span>
            </button>
          )}
          {error.url && (
            <button
              type="button"
              className="browser-nav-error__btn"
              data-testid="browser-nav-error-external"
              onClick={() => onOpenExternal(error.url)}
            >
              <ExternalLinkIcon size={12} />
              <span>{t('browserNavOpenExternally')}</span>
            </button>
          )}
        </div>

        {error.isLocalhost && (
          <div className="browser-nav-error__servers">
            <div className="browser-nav-error__servers-header">
              <span className="browser-nav-error__servers-label">
                <ServerIcon size={11} />
                <span>{t('browserNavRunningServers')}</span>
              </span>
              <button
                type="button"
                className="browser-nav-error__rescan"
                disabled={discoveringServers}
                onClick={onRescanServers}
              >
                {discoveringServers ? t('browserScanning') : t('browserRescan')}
              </button>
            </div>
            {visibleServers.length > 0 ? (
              <div className="browser-nav-error__server-list">
                {visibleServers.map((srv) => (
                  <button
                    key={srv.url}
                    type="button"
                    className="browser-nav-error__server-chip"
                    disabled={busy}
                    onClick={() => onOpenServer(srv.url)}
                  >
                    {srv.frameworkHint || t('browserLocalChipFallback')} :{srv.port}
                  </button>
                ))}
              </div>
            ) : (
              <p className="browser-nav-error__servers-empty">
                {discoveringServers
                  ? t('browserProbingPorts')
                  : t('browserNoActiveServers')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
