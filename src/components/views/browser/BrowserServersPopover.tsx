import React, { useEffect, useRef } from 'react';
import type { DiscoveredBrowserServer } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';

export interface BrowserServersPopoverProps {
  servers: DiscoveredBrowserServer[];
  discovering: boolean;
  onRescan: () => void;
  onSelect: (url: string) => void;
  onClose?: () => void;
}

export const BrowserServersPopover: React.FC<BrowserServersPopoverProps> = ({
  servers,
  discovering,
  onRescan,
  onSelect,
  onClose,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!onClose) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        popoverRef.current &&
        target &&
        !popoverRef.current.contains(target) &&
        !target.closest('[data-testid="browser-local-servers-btn"]')
      ) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    const onWindowBlur = () => {
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [onClose]);

  return (
    <div
      ref={popoverRef}
      className="browser-servers-popover"
      role="dialog"
      aria-label={t('browserLocalServers')}
      data-browser-overlay="true"
      data-testid="browser-servers-popover"
    >
      <div className="browser-servers-popover__header">
        <span>{t('browserLocalServersHeader')}</span>
        <button
          type="button"
          className="browser-servers-popover__refresh"
          disabled={discovering}
          onClick={onRescan}
        >
          {discovering ? t('browserScanning') : t('browserRescan')}
        </button>
      </div>
      {servers.length === 0 ? (
        <p className="browser-servers-popover__empty">
          {discovering ? t('browserProbingPorts') : t('browserNoDetectedServers')}
        </p>
      ) : (
        <ul className="browser-servers-popover__list">
          {servers.map((srv) => {
            const nodeLabel = srv.nodeName?.trim() || srv.nodeId?.trim() || null;
            const branchLabel = srv.branch?.trim() || null;
            const routeLabel =
              srv.routeName?.trim() && srv.routeName.trim() !== branchLabel
                ? srv.routeName.trim()
                : null;
            const targetUrl = srv.proxyUrl || srv.url;
            const serverTitle =
              srv.titleHint ||
              srv.frameworkHint ||
              nodeLabel ||
              t('browserLocalServerFallback');
            return (
              <li key={`${srv.nodeId ?? 'local'}:${srv.port}:${srv.routeName ?? srv.url}`}>
                <button
                  type="button"
                  className="browser-servers-popover__item"
                  onClick={() => onSelect(targetUrl)}
                >
                  <span className="browser-servers-popover__primary">
                    <span className="browser-servers-popover__url">{srv.url}</span>
                    {(nodeLabel || branchLabel || routeLabel) && (
                      <span className="browser-servers-popover__badges">
                        {nodeLabel && (
                          <span
                            className="browser-servers-popover__chip browser-servers-popover__chip--node"
                            data-testid="browser-server-node-badge"
                          >
                            {nodeLabel}
                          </span>
                        )}
                        {branchLabel && (
                          <span
                            className="browser-servers-popover__chip browser-servers-popover__chip--branch"
                            data-testid="browser-server-branch-badge"
                          >
                            {branchLabel}
                          </span>
                        )}
                        {routeLabel && (
                          <span
                            className="browser-servers-popover__chip browser-servers-popover__chip--route"
                            data-testid="browser-server-route-badge"
                          >
                            {routeLabel}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                  <span className="browser-servers-popover__meta">
                    {serverTitle} · :{srv.port}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
