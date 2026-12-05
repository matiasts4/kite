import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Globe, Radio } from 'lucide-react';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModPortItem } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';

const SOURCE_LABELS: Record<NonNullable<ModPortItem['source']>, string> = {
  terminal: 'Terminal',
  sidecar: 'Sidecar',
  probe: 'Detectado',
};

function formatHostPort(port: ModPortItem): string {
  const host = port.host?.trim() || 'localhost';
  return `${host}:${port.port}`;
}

export const LocalPortsWatcherMod: React.FC<ModRendererProps> = ({
  region,
  workspaceId,
  config,
  onAction,
  onOpenInDock,
}) => {
  const ports = useModHostSlice('ports');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const workspaceOnly = config?.workspaceOnly === true;

  const visiblePorts = useMemo(() => {
    const filtered =
      workspaceOnly && workspaceId
        ? ports.filter((p) => !p.workspaceId || p.workspaceId === workspaceId)
        : ports;
    return [...filtered].sort((a, b) => a.port - b.port);
  }, [ports, workspaceId, workspaceOnly]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleOpenInBrowser = (port: ModPortItem) => {
    dispatchModIntent(
      { type: 'url.openBrowser', url: port.url },
      {
        explicitUserGesture: true,
        sourceModId: 'local-ports-watcher',
        onLegacyAction: onAction,
      }
    );
  };

  const handleCopyUrl = async (port: ModPortItem) => {
    const key = formatHostPort(port);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(port.url);
      }
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
    setCopiedKey(key);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1800);
  };

  const openDockView = () => {
    if (onOpenInDock) {
      onOpenInDock();
      return;
    }
    dispatchModIntent(
      { type: 'mod.openDock', modId: 'local-ports-watcher' },
      {
        explicitUserGesture: true,
        sourceModId: 'local-ports-watcher',
        onLegacyAction: onAction,
      }
    );
  };

  if (region === 'status-bar') {
    if (visiblePorts.length === 0) return null;
    const primary = visiblePorts[0];
    const extra = visiblePorts.length > 1 ? `+${visiblePorts.length - 1}` : '';
    return (
      <button
        type="button"
        className="hum-status-chip hum-tone--ok"
        data-testid="local-ports-watcher-statusbar"
        onClick={() => handleOpenInBrowser(primary)}
        title={`Abrir ${primary.url} en Kite Browser`}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span className="hum-mono">
          :{primary.port}
          {extra}
        </span>
      </button>
    );
  }

  if (region === 'sidebar') {
    if (visiblePorts.length === 0) return null;
    return (
      <section
        className="hum-sidebar-card hum-tone--ok"
        data-testid="local-ports-watcher-sidebar"
        aria-label="Monitor de Puertos Locales"
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={openDockView}
            title="Abrir Monitor de Puertos Locales en Dock"
          >
            <Radio size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">Puertos Locales</span>
          </button>
          <span className="hum-badge hum-tone--ok">{visiblePorts.length}</span>
        </div>

        <ul className="hum-list" data-testid="local-ports-list">
          {visiblePorts.slice(0, 5).map((port) => {
            const key = formatHostPort(port);
            const isCopied = copiedKey === key;
            return (
              <li key={key} className="hum-port-row" data-testid={`local-port-row-${port.port}`}>
                <div className="hum-port-info">
                  <span className="hum-node-name hum-mono">{key}</span>
                  {(port.label || port.processName) && (
                    <span className="hum-node-sub">{port.label || port.processName}</span>
                  )}
                </div>
                <div className="hum-port-actions">
                  <button
                    type="button"
                    className="hum-icon-btn"
                    data-testid={`local-port-open-${port.port}`}
                    aria-label={`Abrir ${key} en Kite Browser`}
                    title="Abrir en Kite Browser"
                    onClick={() => handleOpenInBrowser(port)}
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="hum-icon-btn"
                    data-testid={`local-port-copy-${port.port}`}
                    aria-label={isCopied ? `URL ${key} copiada` : `Copiar URL ${key}`}
                    title={isCopied ? 'Copiado' : 'Copiar URL'}
                    onClick={() => void handleCopyUrl(port)}
                  >
                    {isCopied ? (
                      <Check size={12} aria-hidden="true" />
                    ) : (
                      <Copy size={12} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }

  return (
    <PanelShell
      surface="nested"
      padded
      className="hum-panel"
      data-testid="local-ports-watcher-dock"
    >
      <PanelHeader
        compact
        icon={<Globe size={14} aria-hidden="true" />}
        title="Monitor de Puertos Locales"
        subtitle={
          visiblePorts.length === 0
            ? 'Sin servidores locales escuchando'
            : `${visiblePorts.length} ${visiblePorts.length === 1 ? 'servidor activo' : 'servidores activos'}`
        }
      />

      <div className="hum-body">
        {visiblePorts.length === 0 ? (
          <div className="hum-empty" data-testid="local-ports-empty">
            <Radio size={18} aria-hidden="true" />
            <span>No hay puertos locales activos en este workspace.</span>
          </div>
        ) : (
          <ul className="hum-list" data-testid="local-ports-list">
            {visiblePorts.map((port) => {
              const key = formatHostPort(port);
              const isCopied = copiedKey === key;
              return (
                <li
                  key={key}
                  className="hum-item hum-tone--ok"
                  data-testid={`local-port-row-${port.port}`}
                >
                  <div className="hum-item__top">
                    <div className="hum-item__titles">
                      <span className="hum-item__title hum-mono">{key}</span>
                      <div className="hum-item__meta">
                        <span>{port.label || port.processName || port.url}</span>
                        {port.pid != null && <span className="hum-mono">· PID {port.pid}</span>}
                      </div>
                    </div>
                    {port.source && (
                      <span className="hum-badge hum-tone--ok">
                        {SOURCE_LABELS[port.source]}
                      </span>
                    )}
                  </div>

                  <div className="hum-item__actions">
                    <button
                      type="button"
                      className="hum-btn hum-btn--accent"
                      data-testid={`local-port-open-${port.port}`}
                      onClick={() => handleOpenInBrowser(port)}
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      <span>Abrir en Kite Browser</span>
                    </button>
                    <button
                      type="button"
                      className="hum-btn"
                      data-testid={`local-port-copy-${port.port}`}
                      onClick={() => void handleCopyUrl(port)}
                    >
                      {isCopied ? (
                        <Check size={12} aria-hidden="true" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                      <span>{isCopied ? 'Copiado' : 'Copiar URL'}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </PanelShell>
  );
};

export default LocalPortsWatcherMod;
