import React, { useCallback, useId, useRef, useState } from 'react';
import { Laptop, Server } from 'lucide-react';
import { CURRENT_APP_VERSION } from '../../hooks/useAppUpdater';
import { useRemoteNodes } from '../../hooks/useRemoteNodes';
import { StatusBarHostsPopover } from './StatusBarHostsPopover';
import './status-bar-hosts.css';

export interface StatusBarHostSegmentProps {
  onOpenHosts?: () => void;
  onOpenRemoteNodes?: () => void;
  className?: string;
}

export const StatusBarHostSegment: React.FC<StatusBarHostSegmentProps> = ({
  onOpenHosts,
  onOpenRemoteNodes,
  className = '',
}) => {
  const {
    nodes,
    connectedNodes,
    loading,
    error,
    busyNodeId,
    busyAction,
    refresh,
    connect,
    syncConfig,
  } = useRemoteNodes();
  const [open, setOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  const totalCount = nodes.length;
  const connectedCount = connectedNodes.length;
  const hasError = nodes.some((node) => node.status === 'error');
  const isLocal = totalCount === 0;

  const statusTone = isLocal
    ? 'online'
    : connectedCount > 0
      ? 'online'
      : hasError
        ? 'error'
        : 'offline';

  const hostLabel = isLocal ? 'Local' : totalCount === 1 ? '1 host' : `${totalCount} hosts`;
  const titleText = isLocal
    ? 'Local machine — click to view hosts and SSH connections'
    : connectedCount > 0
      ? `${connectedCount} of ${totalCount} remote ${totalCount === 1 ? 'host' : 'hosts'} online — click to manage hosts`
      : `${totalCount} remote ${totalCount === 1 ? 'host' : 'hosts'} configured (offline) — click to manage hosts`;

  const handleClose = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const handleToggle = useCallback(() => {
    if (open) {
      setOpen(false);
      return;
    }
    setAnchorRect(triggerRef.current?.getBoundingClientRect() ?? null);
    setOpen(true);
  }, [open]);

  const handleRefresh = useCallback(async () => {
    if (typeof refresh === 'function') {
      await refresh();
    }
  }, [refresh]);

  const handleConnectNode = useCallback(
    async (nodeId: string) => {
      if (typeof connect === 'function') {
        await connect(nodeId);
      }
    },
    [connect]
  );

  const handleSyncNodeConfig = useCallback(
    async (nodeId: string) => {
      if (typeof syncConfig === 'function') {
        return await syncConfig(nodeId, 'merge');
      }
      return null;
    },
    [syncConfig]
  );

  const activeClass = open ? ' kite-statusbar-btn--active' : '';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`kite-statusbar-btn kite-statusbar-host kite-statusbar-tabular${activeClass} ${className}`.trim()}
        data-testid="statusbar-host-segment"
        data-host-mode={isLocal ? 'local' : 'remote'}
        data-host-status={isLocal ? undefined : statusTone}
        data-connected-count={isLocal ? undefined : connectedCount}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? popoverId : undefined}
        aria-label={isLocal ? 'Local host — open hosts popover' : titleText}
        title={titleText}
        onClick={handleToggle}
      >
        <span
          className={`kite-statusbar-host__dot kite-statusbar-host__dot--${statusTone}`}
          aria-hidden="true"
        />
        {isLocal ? (
          <Laptop size={12} className="kite-statusbar-host__icon" aria-hidden="true" />
        ) : (
          <Server size={12} className="kite-statusbar-host__icon" aria-hidden="true" />
        )}
        <span className="kite-statusbar-host__label kite-statusbar-tabular">{hostLabel}</span>
      </button>

      {open && (
        <StatusBarHostsPopover
          id={popoverId}
          anchorRect={anchorRect}
          triggerRef={triggerRef}
          nodes={nodes}
          desktopAppVersion={CURRENT_APP_VERSION}
          loading={loading}
          error={error}
          busyNodeId={busyNodeId}
          busyAction={busyAction}
          onRefresh={handleRefresh}
          onConnectNode={handleConnectNode}
          onSyncNodeConfig={handleSyncNodeConfig}
          onClose={handleClose}
          onOpenHosts={onOpenHosts}
          onOpenRemoteNodes={onOpenRemoteNodes}
        />
      )}
    </>
  );
};
