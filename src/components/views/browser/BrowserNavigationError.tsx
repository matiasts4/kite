import React from 'react';
import type { BrowserNavigationError as BrowserNavigationErrorData } from '../../../types';
import type { DiscoveredBrowserServer } from '../../../lib/ipc';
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
            <span>Retry</span>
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
              <span>Back</span>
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
              <span>Open externally</span>
            </button>
          )}
        </div>

        {error.isLocalhost && (
          <div className="browser-nav-error__servers">
            <div className="browser-nav-error__servers-header">
              <span className="browser-nav-error__servers-label">
                <ServerIcon size={11} />
                <span>Running local servers</span>
              </span>
              <button
                type="button"
                className="browser-nav-error__rescan"
                disabled={discoveringServers}
                onClick={onRescanServers}
              >
                {discoveringServers ? 'Scanning…' : 'Rescan'}
              </button>
            </div>
            {discoveredServers.length > 0 ? (
              <div className="browser-nav-error__server-list">
                {discoveredServers.map((srv) => (
                  <button
                    key={srv.url}
                    type="button"
                    className="browser-nav-error__server-chip"
                    disabled={busy}
                    onClick={() => onOpenServer(srv.url)}
                  >
                    {srv.frameworkHint || 'Local'} :{srv.port}
                  </button>
                ))}
              </div>
            ) : (
              <p className="browser-nav-error__servers-empty">
                {discoveringServers
                  ? 'Probing loopback dev ports…'
                  : 'No active local servers detected right now.'}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
