import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Laptop } from 'lucide-react';
import { useRemoteNodes } from '../../../../hooks/useRemoteNodes';
import type { RemoteNodeInfo, RemoteNodeStatus } from '../../../../lib/ipc/remote';
import { CheckIcon } from '../ChatIcons';
import { ComposerControl, ComposerControlChevron } from './ComposerControl';
import { composerMenuStyle } from './composerMenu';
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  type PopoverCoords,
} from './anchoredPosition';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

type ChatViewCoreKey = keyof typeof chatViewCoreMessages.en;

export interface HostSelectorPillProps {
  selectedNodeId: string | null;
  onSelectNodeId: (nodeId: string | null) => void;
  disabled?: boolean;
  /** Optional override list of nodes; defaults to `useRemoteNodes().nodes`. */
  nodes?: RemoteNodeInfo[];
}

const PANEL_WIDTH = 264;
const PANEL_HEIGHT = 200;

function getDotClass(status: RemoteNodeStatus | 'offline'): string {
  if (status === 'connected') return 'kite-host-selector__dot--connected';
  if (status === 'connecting' || status === 'reconnecting') {
    return 'kite-host-selector__dot--connecting';
  }
  if (status === 'error') return 'kite-host-selector__dot--error';
  return '';
}

function getStatusLabelKey(status: RemoteNodeStatus): ChatViewCoreKey {
  switch (status) {
    case 'connected':
      return 'hostStatusConnected';
    case 'connecting':
      return 'hostStatusConnecting';
    case 'reconnecting':
      return 'hostStatusReconnecting';
    case 'error':
      return 'hostStatusError';
    default:
      return 'hostStatusDisconnected';
  }
}

const HostSelectorPillView: React.FC<{
  selectedNodeId: string | null;
  onSelectNodeId: (nodeId: string | null) => void;
  disabled?: boolean;
  nodes: RemoteNodeInfo[];
}> = ({ selectedNodeId, onSelectNodeId, disabled = false, nodes }) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [nodes, selectedNodeId]
  );

  const isSelectedOffline =
    selectedNodeId !== null && (!selectedNode || selectedNode.status !== 'connected');

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    setCoords(getAnchoredPopoverCoords(triggerRef.current, PANEL_WIDTH, PANEL_HEIGHT, 8, 'top'));
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
    } else {
      setCoords(null);
    }
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        panelRef.current &&
        !panelRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  if (nodes.length === 0) {
    return null;
  }

  const displayLabel = selectedNode
    ? selectedNode.name
    : selectedNodeId
      ? selectedNodeId
      : t('hostLocalLabel');

  return (
    <div className="kite-host-selector">
      <ComposerControl
        ref={triggerRef}
        role="combobox"
        aria-label={t('hostSelectorAria')}
        aria-expanded={isOpen}
        title={t('hostSelectorTitle', { host: displayLabel })}
        disabled={disabled}
        active={selectedNodeId !== null && !isSelectedOffline}
        data-testid="host-selector-trigger"
        data-state={isOpen ? 'open' : 'closed'}
        onClick={() => {
          if (!disabled) setIsOpen((prev) => !prev);
        }}
      >
        {selectedNodeId === null ? (
          <Laptop size={12} aria-hidden="true" />
        ) : (
          <span
            className={`kite-host-selector__dot ${getDotClass(
              selectedNode?.status ?? 'disconnected'
            )}`.trim()}
            aria-hidden="true"
          />
        )}
        <span className="kite-composer-control-label">{displayLabel}</span>
        {selectedNode?.hostProfile?.os && (
          <span className="kite-host-selector__os">{selectedNode.hostProfile.os}</span>
        )}
        <ComposerControlChevron />
      </ComposerControl>

      {isSelectedOffline && (
        <span
          className="kite-host-selector__offline-notice"
          role="status"
          data-testid="host-offline-notice"
        >
          {t('hostOfflineFallbackNotice')}
        </span>
      )}

      {isOpen &&
        coords &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t('hostSelectorHeading')}
            className="kite-floating-card kite-context-menu kite-host-selector__menu"
            style={composerMenuStyle(anchoredPopoverPositionStyle(coords, PANEL_WIDTH))}
          >
            <div className="kite-host-selector__heading">{t('hostSelectorHeading')}</div>
            <div
              className="kite-context-menu-list"
              role="listbox"
              aria-label={t('hostSelectorHeading')}
            >
              <button
                type="button"
                role="option"
                aria-selected={selectedNodeId === null}
                data-testid="host-option-local"
                className={`kite-context-menu-item kite-host-selector__item ${
                  selectedNodeId === null ? 'kite-context-menu-item--selected' : ''
                }`.trim()}
                onClick={() => {
                  onSelectNodeId(null);
                  setIsOpen(false);
                }}
              >
                <Laptop size={13} aria-hidden="true" />
                <div className="kite-host-selector__item-main">
                  <div className="kite-host-selector__item-row">
                    <span className="kite-host-selector__item-name">
                      {t('hostLocalLabel')}
                    </span>
                  </div>
                  <span className="kite-host-selector__item-detail">
                    {t('hostLocalDetail')}
                  </span>
                </div>
                {selectedNodeId === null && (
                  <CheckIcon size={14} className="shrink-0 text-primary" />
                )}
              </button>

              {nodes.map((node) => {
                const isSelected = node.id === selectedNodeId;
                const isOffline = node.status !== 'connected';
                return (
                  <button
                    key={node.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-testid={`host-option-${node.id}`}
                    className={`kite-context-menu-item kite-host-selector__item ${
                      isSelected ? 'kite-context-menu-item--selected' : ''
                    }`.trim()}
                    onClick={() => {
                      onSelectNodeId(node.id);
                      setIsOpen(false);
                    }}
                  >
                    <span
                      className={`kite-host-selector__dot ${getDotClass(node.status)}`.trim()}
                      aria-hidden="true"
                    />
                    <div className="kite-host-selector__item-main">
                      <div className="kite-host-selector__item-row">
                        <span className="kite-host-selector__item-name">{node.name}</span>
                        {node.hostProfile?.os && (
                          <span className="kite-host-selector__os">
                            {node.hostProfile.os}
                          </span>
                        )}
                      </div>
                      <span
                        className={`kite-host-selector__item-detail${
                          isOffline ? ' kite-host-selector__item-detail--warn' : ''
                        }`}
                      >
                        {isOffline
                          ? t('hostOfflineFallbackNotice')
                          : t(getStatusLabelKey(node.status))}
                      </span>
                    </div>
                    {isSelected && (
                      <CheckIcon size={14} className="shrink-0 text-primary" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

const HostSelectorPillConnected: React.FC<Omit<HostSelectorPillProps, 'nodes'>> = (props) => {
  const { nodes } = useRemoteNodes();
  return <HostSelectorPillView {...props} nodes={nodes} />;
};

export const HostSelectorPill: React.FC<HostSelectorPillProps> = ({ nodes, ...rest }) => {
  if (nodes !== undefined) {
    return <HostSelectorPillView {...rest} nodes={nodes} />;
  }
  return <HostSelectorPillConnected {...rest} />;
};
