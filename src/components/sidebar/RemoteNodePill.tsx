import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import {
  ArrowLeftRight,
  LayoutGrid,
  Plug,
  RefreshCw,
  Server,
  Settings2,
  Terminal,
  Unplug,
  X,
} from 'lucide-react';
import { useRemoteNodes } from '../../hooks/useRemoteNodes';
import { openRemoteWorkspace } from '../../lib/remoteNodeNav';
import { openSettingsTab } from '../../lib/settingsNav';
import type {
  ConfigSyncCounts,
  RemoteNodeConfigSyncResult,
  RemoteNodeInfo,
} from '../../lib/ipc/remote';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import './remote-node-pill.css';

export interface RemoteNodePillProps {
  onOpenSettings: () => void;
}

type RemoteNodePresenceView = RemoteNodeInfo & {
  autoConnect?: boolean;
  workspaceCount?: number | null;
  agentCount?: number | null;
  liveRunCount?: number | null;
  pendingApprovalCount?: number | null;
  lastSyncedAtUnixMs?: number | null;
};

const STATUS_PRIORITY: Record<string, number> = {
  connected: 0,
  reconnecting: 1,
  connecting: 2,
  error: 3,
  disconnected: 4,
};

function sumCountsObject(counts: ConfigSyncCounts | null | undefined): number {
  if (!counts || typeof counts !== 'object') return 0;
  const values = [
    counts.agentsAdded,
    counts.agentsUpdated,
    counts.playbooksAdded,
    counts.playbooksUpdated,
    counts.campaignsAdded,
    counts.campaignsUpdated,
    counts.preferencesUpdated,
  ];
  let sum = 0;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      sum += value;
    }
  }
  return sum;
}

function summarizeSyncResult(
  result: RemoteNodeConfigSyncResult | null | undefined
): { total: number; dryRun: boolean } {
  if (!result || typeof result !== 'object') {
    return { total: 0, dryRun: false };
  }
  const dryRun = Boolean(result.dryRun);
  const total = sumCountsObject(result.localApplied) + sumCountsObject(result.remoteApplied);
  return { total, dryRun };
}

function selectPrimaryNode(nodes: RemoteNodePresenceView[]): RemoteNodePresenceView {
  return [...nodes].sort((a, b) => {
    const pa = STATUS_PRIORITY[a.status] ?? 5;
    const pb = STATUS_PRIORITY[b.status] ?? 5;
    return pa - pb;
  })[0];
}

export const RemoteNodePill: React.FC<RemoteNodePillProps> = ({ onOpenSettings }) => {
  const { t } = useMessages(sidebarNavigationMessages);
  const {
    nodes: rawNodes,
    error,
    busyNodeId,
    busyAction,
    lastSyncByNodeId,
    connect,
    disconnect,
    syncConfig,
  } = useRemoteNodes();
  const [isOpen, setIsOpen] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const nodes = useMemo(
    () => (Array.isArray(rawNodes) ? (rawNodes as RemoteNodePresenceView[]) : []),
    [rawNodes]
  );

  const updatePopoverPosition = useCallback(() => {
    if (typeof window === 'undefined' || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const width = Math.min(316, Math.max(220, vw - 16));

    if (rect.width === 0 && rect.height === 0) {
      setPopoverStyle({ left: 8, bottom: 56 });
      return;
    }

    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const spaceAbove = rect.top - 16;
    const spaceBelow = vh - rect.bottom - 16;

    if (spaceAbove >= 220 || spaceAbove >= spaceBelow) {
      setPopoverStyle({
        left,
        bottom: Math.max(8, vh - rect.top + 8),
        maxHeight: Math.max(180, Math.min(440, spaceAbove)),
      });
    } else {
      setPopoverStyle({
        left,
        top: Math.min(vh - 16, rect.bottom + 8),
        maxHeight: Math.max(180, Math.min(440, spaceBelow)),
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePopoverPosition();
    if (typeof window === 'undefined') return;
    window.addEventListener('resize', updatePopoverPosition);
    window.addEventListener('scroll', updatePopoverPosition, true);
    return () => {
      window.removeEventListener('resize', updatePopoverPosition);
      window.removeEventListener('scroll', updatePopoverPosition, true);
    };
  }, [isOpen, nodes.length, updatePopoverPosition]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        !containerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen]);

  if (nodes.length === 0) {
    return null;
  }

  const getStatusLabel = (status: string): string => {
    switch (status) {
      case 'connected':
        return t('remoteNodesStatusConnected');
      case 'connecting':
        return t('remoteNodesStatusConnecting');
      case 'reconnecting':
        return t('remoteNodesStatusReconnecting');
      case 'error':
        return t('remoteNodesStatusError');
      default:
        return t('remoteNodesStatusDisconnected');
    }
  };

  const primaryNode = selectPrimaryNode(nodes);
  const primaryStatus = primaryNode.status;
  const connectedCount = nodes.filter((n) => n.status === 'connected').length;
  const totalApprovals = nodes.reduce((acc, n) => acc + (n.pendingApprovalCount ?? 0), 0);
  const totalLiveRuns = nodes.reduce((acc, n) => acc + (n.liveRunCount ?? 0), 0);

  const popoverElement = isOpen ? (
    <motion.div
      ref={popoverRef}
      role="dialog"
      aria-label={t('remoteNodesTitle')}
      data-testid="remote-node-popover"
      className="remote-node-pill__popover"
      style={popoverStyle}
      initial={{ opacity: 0, y: 4, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
    >
      <div className="remote-node-pill__popover-head">
        <div className="remote-node-pill__popover-title-wrap">
          <Server size={13} aria-hidden="true" className="remote-node-pill__popover-icon" />
          <span className="remote-node-pill__popover-title">{t('remoteNodesTitle')}</span>
        </div>
        <div className="remote-node-pill__popover-meta">
          <span className="remote-node-pill__popover-count">
            {t('remoteNodesSummaryCount', { connected: connectedCount, total: nodes.length })}
          </span>
          <button
            type="button"
            aria-label={t('remoteNodesClosePopoverAria')}
            onClick={() => setIsOpen(false)}
            className="remote-node-pill__close-btn"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="remote-node-pill__error">
          {error}
        </div>
      )}

      <div className="remote-node-pill__list scroll-quiet">
        {nodes.map((node) => {
          const status = node.status;
          const isConnected = status === 'connected';
          const canDisconnect =
            status === 'connected' || status === 'reconnecting' || status === 'connecting';
          const isBusy = busyNodeId === node.id;
          const hasCounters =
            node.workspaceCount != null ||
            node.agentCount != null ||
            node.liveRunCount != null ||
            node.pendingApprovalCount != null;
          const syncEntry = lastSyncByNodeId[node.id];
          const syncSummary = syncEntry ? summarizeSyncResult(syncEntry) : null;
          const hostDisplay = node.hostName ? `${node.hostName} · ${node.baseUrl}` : node.baseUrl;

          return (
            <div
              key={node.id}
              data-testid={`remote-node-card-${node.id}`}
              className="remote-node-pill__card"
            >
              <div className="remote-node-pill__card-head">
                <div className="remote-node-pill__card-identity">
                  <span
                    aria-hidden="true"
                    data-status={status}
                    className="remote-node-pill__dot"
                  />
                  <span className="remote-node-pill__card-name">{node.name}</span>
                </div>
                <div className="remote-node-pill__card-status-wrap">
                  <span data-status={status} className="remote-node-pill__badge">
                    {getStatusLabel(status)}
                  </span>
                  {node.latencyMs != null && (
                    <span className="remote-node-pill__latency">
                      {t('remoteNodesLatencyMs', { ms: node.latencyMs })}
                    </span>
                  )}
                </div>
              </div>

              <div className="remote-node-pill__host" title={hostDisplay}>
                {hostDisplay}
              </div>

              {node.lastError && (
                <div className="remote-node-pill__node-error">{node.lastError}</div>
              )}

              {hasCounters && (
                <div className="remote-node-pill__metrics">
                  {node.workspaceCount != null && (
                    <div className="remote-node-pill__metric">
                      <span className="remote-node-pill__metric-label">
                        {t('remoteNodesWorkspacesLabel')}
                      </span>
                      <strong className="remote-node-pill__metric-value">
                        {node.workspaceCount}
                      </strong>
                    </div>
                  )}
                  {node.agentCount != null && (
                    <div className="remote-node-pill__metric">
                      <span className="remote-node-pill__metric-label">
                        {t('remoteNodesAgentsLabel')}
                      </span>
                      <strong className="remote-node-pill__metric-value">
                        {node.agentCount}
                      </strong>
                    </div>
                  )}
                  {node.liveRunCount != null && (
                    <div className="remote-node-pill__metric">
                      <span className="remote-node-pill__metric-label">
                        {t('remoteNodesRunsLabel')}
                      </span>
                      <strong className="remote-node-pill__metric-value">
                        {node.liveRunCount}
                      </strong>
                    </div>
                  )}
                  {node.pendingApprovalCount != null && (
                    node.pendingApprovalCount > 0 ? (
                      <button
                        type="button"
                        aria-label={t('remoteNodesOpenApprovalsAria', { name: node.name })}
                        onClick={() => {
                          setIsOpen(false);
                          openRemoteWorkspace({
                            nodeId: node.id,
                            tab: 'approvals',
                            mode: 'node-ops',
                          });
                        }}
                        className="remote-node-pill__metric remote-node-pill__metric--btn"
                      >
                        <span className="remote-node-pill__metric-label">
                          {t('remoteNodesApprovalsLabel')}
                        </span>
                        <strong className="remote-node-pill__metric-value remote-node-pill__metric-value--amber">
                          {node.pendingApprovalCount}
                        </strong>
                      </button>
                    ) : (
                      <div className="remote-node-pill__metric">
                        <span className="remote-node-pill__metric-label">
                          {t('remoteNodesApprovalsLabel')}
                        </span>
                        <strong className="remote-node-pill__metric-value">
                          {node.pendingApprovalCount}
                        </strong>
                      </div>
                    )
                  )}
                </div>
              )}

              {syncSummary && (
                <div
                  data-testid={`remote-node-sync-summary-${node.id}`}
                  className="remote-node-pill__sync-summary"
                >
                  {syncSummary.dryRun
                    ? t('remoteNodesSyncDryRunSummary', { count: syncSummary.total })
                    : syncSummary.total === 1
                      ? t('remoteNodesSyncSummaryOne')
                      : t('remoteNodesSyncSummary', { count: syncSummary.total })}
                </div>
              )}

              <div className="remote-node-pill__primary-row">
                <button
                  type="button"
                  aria-label={t('remoteNodesOpenWorkspaceAria', { name: node.name })}
                  onClick={() => {
                    setIsOpen(false);
                    openRemoteWorkspace({ nodeId: node.id, mode: 'node-ops' });
                  }}
                  className="remote-node-pill__action-btn remote-node-pill__action-btn--primary"
                >
                  <Terminal size={12} strokeWidth={1.7} aria-hidden="true" />
                  <span>{t('remoteNodesOpenWorkspaceBtn')}</span>
                </button>

                <button
                  type="button"
                  aria-label={t('remoteNodesOpenOverviewAria', { name: node.name })}
                  title={t('remoteNodesOpenOverviewBtn')}
                  onClick={() => {
                    setIsOpen(false);
                    openRemoteWorkspace({
                      nodeId: node.id,
                      tab: 'overview',
                      mode: 'node-ops',
                    });
                  }}
                  className="remote-node-pill__action-btn remote-node-pill__action-btn--overview"
                >
                  <LayoutGrid size={12} strokeWidth={1.7} aria-hidden="true" />
                  <span>{t('remoteNodesOpenOverviewBtn')}</span>
                </button>
              </div>

              <div className="remote-node-pill__utility-row">
                <button
                  type="button"
                  disabled={Boolean(busyNodeId)}
                  aria-label={
                    isConnected
                      ? t('remoteNodesRefreshAria', { name: node.name })
                      : t('remoteNodesConnectAria', { name: node.name })
                  }
                  onClick={() => void connect(node.id)}
                  className="remote-node-pill__util-btn"
                >
                  {isConnected ? (
                    <RefreshCw size={11} strokeWidth={1.7} aria-hidden="true" />
                  ) : (
                    <Plug size={11} strokeWidth={1.7} aria-hidden="true" />
                  )}
                  <span>
                    {isBusy && busyAction === 'connect'
                      ? t('remoteNodesConnectingBtn')
                      : isConnected
                        ? t('remoteNodesRefreshBtn')
                        : t('remoteNodesConnectBtn')}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(busyNodeId)}
                  aria-label={t('remoteNodesSyncAria', { name: node.name })}
                  onClick={() => void syncConfig(node.id, 'merge')}
                  className="remote-node-pill__util-btn"
                >
                  <ArrowLeftRight size={11} strokeWidth={1.7} aria-hidden="true" />
                  <span>
                    {isBusy && busyAction === 'sync'
                      ? t('remoteNodesSyncingBtn')
                      : t('remoteNodesSyncBtn')}
                  </span>
                </button>

                {canDisconnect && (
                  <button
                    type="button"
                    disabled={Boolean(busyNodeId)}
                    aria-label={t('remoteNodesDisconnectAria', { name: node.name })}
                    onClick={() => void disconnect(node.id)}
                    className="remote-node-pill__util-btn"
                  >
                    <Unplug size={11} strokeWidth={1.7} aria-hidden="true" />
                    <span>
                      {isBusy && busyAction === 'disconnect'
                        ? t('remoteNodesDisconnectingBtn')
                        : t('remoteNodesDisconnectBtn')}
                    </span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => {
          setIsOpen(false);
          openSettingsTab('remote');
          onOpenSettings();
        }}
        className="remote-node-pill__manage-btn"
      >
        <Settings2 size={12} aria-hidden="true" />
        <span>{t('remoteNodesManageBtn')}</span>
      </button>
    </motion.div>
  ) : null;

  return (
    <div ref={containerRef} className="remote-node-pill-host">
      {popoverElement
        ? typeof document !== 'undefined'
          ? createPortal(popoverElement, document.body)
          : popoverElement
        : null}

      <button
        type="button"
        data-testid="remote-node-pill"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={t('remoteNodesPillAria', {
          name: primaryNode.name,
          status: getStatusLabel(primaryStatus),
        })}
        onClick={() => setIsOpen((prev) => !prev)}
        className="remote-node-pill"
      >
        <span className="remote-node-pill__lead">
          <span
            aria-hidden="true"
            data-testid="remote-node-pill-dot"
            data-status={primaryStatus}
            className="remote-node-pill__dot"
          />
          <Server size={13} aria-hidden="true" className="remote-node-pill__server-icon" />
          <span className="remote-node-pill__name">{primaryNode.name}</span>
          {nodes.length > 1 && (
            <span data-testid="remote-node-pill-extra" className="remote-node-pill__extra">
              {t('remoteNodesExtraCount', { count: nodes.length - 1 })}
            </span>
          )}
        </span>

        <span className="remote-node-pill__trail">
          {primaryNode.latencyMs != null && (
            <span data-testid="remote-node-pill-latency" className="remote-node-pill__latency">
              {t('remoteNodesLatencyMs', { ms: primaryNode.latencyMs })}
            </span>
          )}
          {totalApprovals > 0 ? (
            <span
              data-testid="remote-node-pill-approvals"
              className="remote-node-pill__counter remote-node-pill__counter--approvals"
            >
              {totalApprovals === 1
                ? t('remoteNodesApprovalsShortOne')
                : t('remoteNodesApprovalsShort', { count: totalApprovals })}
            </span>
          ) : totalLiveRuns > 0 ? (
            <span
              data-testid="remote-node-pill-runs"
              className="remote-node-pill__counter remote-node-pill__counter--runs"
            >
              {totalLiveRuns === 1
                ? t('remoteNodesRunsShortOne')
                : t('remoteNodesRunsShort', { count: totalLiveRuns })}
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );
};
