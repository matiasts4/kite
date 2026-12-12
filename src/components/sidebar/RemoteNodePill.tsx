import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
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

const STATUS_DOT_CLASS: Record<string, string> = {
  connected: 'bg-emerald-500',
  reconnecting: 'bg-amber-500',
  connecting: 'bg-amber-500',
  error: 'bg-rose-500',
  disconnected: 'bg-[var(--text-faint)]',
};

const STATUS_BADGE_CLASS: Record<string, string> = {
  connected: 'bg-emerald-500/15 text-emerald-400',
  reconnecting: 'bg-amber-500/15 text-amber-400',
  connecting: 'bg-amber-500/15 text-amber-400',
  error: 'bg-rose-500/15 text-rose-400',
  disconnected: 'bg-[var(--chip-fill)] text-[var(--text-secondary)]',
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
  const containerRef = useRef<HTMLDivElement>(null);

  const nodes = useMemo(
    () => (Array.isArray(rawNodes) ? (rawNodes as RemoteNodePresenceView[]) : []),
    [rawNodes]
  );

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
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
  const primaryDotClass = STATUS_DOT_CLASS[primaryStatus] ?? STATUS_DOT_CLASS.disconnected;
  const connectedCount = nodes.filter((n) => n.status === 'connected').length;
  const totalApprovals = nodes.reduce((acc, n) => acc + (n.pendingApprovalCount ?? 0), 0);
  const totalLiveRuns = nodes.reduce((acc, n) => acc + (n.liveRunCount ?? 0), 0);

  return (
    <div ref={containerRef} className="relative mb-1.5">
      {isOpen && (
        <div
          role="dialog"
          aria-label={t('remoteNodesTitle')}
          data-testid="remote-node-popover"
          className="absolute bottom-full left-0 right-0 mb-1.5 z-40 rounded-card border border-[var(--glass-border,var(--vl-stroke))] bg-[var(--menu-plate,var(--pane))] shadow-[var(--vl-shadow-overlay)] p-2.5 flex flex-col gap-2 text-[var(--text-primary)]"
        >
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--separator)]">
            <div className="flex items-center gap-1.5 min-w-0">
              <Server size={13} aria-hidden="true" className="flex-none text-[var(--accent)]" />
              <span className="text-xs font-semibold truncate">{t('remoteNodesTitle')}</span>
            </div>
            <div className="flex items-center gap-1.5 flex-none">
              <span className="text-[10px] font-medium tabular-nums text-[var(--text-secondary)]">
                {t('remoteNodesSummaryCount', { connected: connectedCount, total: nodes.length })}
              </span>
              <button
                type="button"
                aria-label={t('remoteNodesClosePopoverAria')}
                onClick={() => setIsOpen(false)}
                className="h-[var(--vl-control-sm)] w-[var(--vl-control-sm)] rounded-control inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--hover-fill)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-control border border-rose-500/30 bg-rose-500/10 px-2 py-1.5 text-[11px] text-rose-300 break-words"
            >
              {error}
            </div>
          )}

          <div className="flex flex-col gap-2 max-h-64 overflow-y-auto scroll-quiet">
            {nodes.map((node) => {
              const status = node.status;
              const isConnected = status === 'connected';
              const canDisconnect =
                status === 'connected' || status === 'reconnecting' || status === 'connecting';
              const isBusy = busyNodeId === node.id;
              const dotClass = STATUS_DOT_CLASS[status] ?? STATUS_DOT_CLASS.disconnected;
              const badgeClass = STATUS_BADGE_CLASS[status] ?? STATUS_BADGE_CLASS.disconnected;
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
                  className="rounded-control border border-[var(--block-stroke)] bg-[var(--block-fill)] p-2 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-1.5 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        aria-hidden="true"
                        className={`w-2 h-2 rounded-full flex-none ${dotClass}`}
                      />
                      <span className="text-xs font-medium truncate">{node.name}</span>
                    </div>
                    <div className="flex items-center gap-1 flex-none">
                      <span className={`px-1.5 py-0.5 rounded-xs text-[10px] font-semibold ${badgeClass}`}>
                        {getStatusLabel(status)}
                      </span>
                      {node.latencyMs != null && (
                        <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                          {t('remoteNodesLatencyMs', { ms: node.latencyMs })}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                    {hostDisplay}
                  </div>

                  {node.lastError && (
                    <div className="text-[11px] text-rose-400 break-words">
                      {node.lastError}
                    </div>
                  )}

                  {hasCounters && (
                    <div className="grid grid-cols-2 gap-1 rounded-sm bg-[var(--chip-fill)] px-2 py-1 text-[10px] tabular-nums">
                      {node.workspaceCount != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[var(--text-secondary)]">
                            {t('remoteNodesWorkspacesLabel')}
                          </span>
                          <strong className="font-semibold text-[var(--text-primary)]">
                            {node.workspaceCount}
                          </strong>
                        </div>
                      )}
                      {node.agentCount != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[var(--text-secondary)]">
                            {t('remoteNodesAgentsLabel')}
                          </span>
                          <strong className="font-semibold text-[var(--text-primary)]">
                            {node.agentCount}
                          </strong>
                        </div>
                      )}
                      {node.liveRunCount != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[var(--text-secondary)]">
                            {t('remoteNodesRunsLabel')}
                          </span>
                          <strong className="font-semibold text-[var(--text-primary)]">
                            {node.liveRunCount}
                          </strong>
                        </div>
                      )}
                      {node.pendingApprovalCount != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[var(--text-secondary)]">
                            {t('remoteNodesApprovalsLabel')}
                          </span>
                          <strong className="font-semibold text-[var(--text-primary)]">
                            {node.pendingApprovalCount}
                          </strong>
                        </div>
                      )}
                    </div>
                  )}

                  {syncSummary && (
                    <div
                      data-testid={`remote-node-sync-summary-${node.id}`}
                      className="text-[10px] font-medium text-emerald-400"
                    >
                      {syncSummary.dryRun
                        ? t('remoteNodesSyncDryRunSummary', { count: syncSummary.total })
                        : syncSummary.total === 1
                          ? t('remoteNodesSyncSummaryOne')
                          : t('remoteNodesSyncSummary', { count: syncSummary.total })}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <button
                      type="button"
                      aria-label={t('remoteNodesOpenWorkspaceAria', { name: node.name })}
                      onClick={() => {
                        setIsOpen(false);
                        openRemoteWorkspace({ nodeId: node.id });
                      }}
                      className="h-[var(--vl-control-sm)] px-2 rounded-control border border-[var(--accent-tint-strong,var(--control-stroke))] bg-[var(--accent-tint,var(--control-fill))] hover:bg-[var(--control-fill-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Terminal size={11} aria-hidden="true" />
                      <span>{t('remoteNodesOpenWorkspaceBtn')}</span>
                    </button>

                    <button
                      type="button"
                      disabled={Boolean(busyNodeId)}
                      aria-label={
                        isConnected
                          ? t('remoteNodesRefreshAria', { name: node.name })
                          : t('remoteNodesConnectAria', { name: node.name })
                      }
                      onClick={() => void connect(node.id)}
                      className="h-[var(--vl-control-sm)] px-2 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] hover:bg-[var(--control-fill-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer"
                    >
                      {isConnected ? (
                        <RefreshCw size={11} aria-hidden="true" />
                      ) : (
                        <Plug size={11} aria-hidden="true" />
                      )}
                      <span>
                        {isBusy && busyAction === 'connect'
                          ? t('remoteNodesConnectingBtn')
                          : isConnected
                            ? t('remoteNodesRefreshBtn')
                            : t('remoteNodesConnectBtn')}
                      </span>
                    </button>

                    {canDisconnect && (
                      <button
                        type="button"
                        disabled={Boolean(busyNodeId)}
                        aria-label={t('remoteNodesDisconnectAria', { name: node.name })}
                        onClick={() => void disconnect(node.id)}
                        className="h-[var(--vl-control-sm)] px-2 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] hover:bg-[var(--control-fill-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer"
                      >
                        <Unplug size={11} aria-hidden="true" />
                        <span>
                          {isBusy && busyAction === 'disconnect'
                            ? t('remoteNodesDisconnectingBtn')
                            : t('remoteNodesDisconnectBtn')}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={Boolean(busyNodeId)}
                      aria-label={t('remoteNodesSyncAria', { name: node.name })}
                      onClick={() => void syncConfig(node.id, 'merge')}
                      className="h-[var(--vl-control-sm)] px-2 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] hover:bg-[var(--control-fill-hover)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer"
                    >
                      <ArrowLeftRight size={11} aria-hidden="true" />
                      <span>
                        {isBusy && busyAction === 'sync'
                          ? t('remoteNodesSyncingBtn')
                          : t('remoteNodesSyncBtn')}
                      </span>
                    </button>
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
            className="w-full h-[var(--vl-control-md)] min-h-[var(--vl-control-md)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] hover:bg-[var(--control-fill-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Settings2 size={12} aria-hidden="true" />
            <span>{t('remoteNodesManageBtn')}</span>
          </button>
        </div>
      )}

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
        className="w-full h-[var(--control-row)] min-h-[var(--control-row)] px-2 rounded-control border border-[var(--shell-seam,var(--block-stroke))] bg-[var(--chip-fill)] hover:bg-[var(--hover-fill)] text-[var(--text-primary)] flex items-center justify-between gap-1.5 cursor-pointer transition-colors"
      >
        <span className="flex items-center gap-1.5 min-w-0">
          <span
            aria-hidden="true"
            data-testid="remote-node-pill-dot"
            data-status={primaryStatus}
            className={`w-2 h-2 rounded-full flex-none ${primaryDotClass}`}
          />
          <Server size={13} aria-hidden="true" className="flex-none text-[var(--text-secondary)]" />
          <span className="text-xs font-medium truncate">{primaryNode.name}</span>
          {nodes.length > 1 && (
            <span
              data-testid="remote-node-pill-extra"
              className="flex-none px-1 py-0.5 rounded-xs bg-[var(--selected-fill)] text-[var(--text-secondary)] text-[10px] font-semibold tabular-nums leading-none"
            >
              {t('remoteNodesExtraCount', { count: nodes.length - 1 })}
            </span>
          )}
        </span>

        <span className="flex items-center gap-1 flex-none">
          {primaryNode.latencyMs != null && (
            <span
              data-testid="remote-node-pill-latency"
              className="text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {t('remoteNodesLatencyMs', { ms: primaryNode.latencyMs })}
            </span>
          )}
          {totalApprovals > 0 ? (
            <span
              data-testid="remote-node-pill-approvals"
              className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-400 text-[10px] font-semibold tabular-nums leading-none"
            >
              {totalApprovals === 1
                ? t('remoteNodesApprovalsShortOne')
                : t('remoteNodesApprovalsShort', { count: totalApprovals })}
            </span>
          ) : totalLiveRuns > 0 ? (
            <span
              data-testid="remote-node-pill-runs"
              className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[10px] font-semibold tabular-nums leading-none"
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
