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
          {servers.map((srv) => (
            <li key={srv.url}>
              <button
                type="button"
                className="browser-servers-popover__item"
                onClick={() => onSelect(srv.url)}
              >
                <span className="browser-servers-popover__url">{srv.url}</span>
                <span className="browser-servers-popover__meta">
                  {srv.titleHint || srv.frameworkHint || t('browserLocalServerFallback')} · :{srv.port}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
