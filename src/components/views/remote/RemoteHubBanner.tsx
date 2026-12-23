import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowDownCircle, ArrowUpCircle, Server } from 'lucide-react';
import {
  remoteHubPromote,
  remoteHubSnapshot,
  remoteHubStatus,
  remoteHubStepDown,
  type HubSnapshotResult,
  type HubStatusResult,
} from '../../../lib/ipc/remoteHub';

export interface RemoteHubBannerProps {
  nodeId: string;
  initialStatus?: HubStatusResult | null;
  initialSnapshot?: HubSnapshotResult | null;
  onStatusChanged?: (status: HubStatusResult) => void;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}

export const RemoteHubBanner: React.FC<RemoteHubBannerProps> = ({
  nodeId,
  initialStatus = null,
  initialSnapshot = null,
  onStatusChanged,
}) => {
  const [status, setStatus] = useState<HubStatusResult | null>(initialStatus);
  const [snapshot, setSnapshot] = useState<HubSnapshotResult | null>(initialSnapshot);
  const [loading, setLoading] = useState<boolean>(!initialStatus);
  const [busyAction, setBusyAction] = useState<'promote' | 'step_down' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState<boolean>(false);

  const loadHubState = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnsupported(false);
    try {
      const [nextStatus, nextSnapshot] = await Promise.all([
        remoteHubStatus(nodeId),
        remoteHubSnapshot(nodeId),
      ]);
      setStatus(nextStatus);
      setSnapshot(nextSnapshot);
      onStatusChanged?.(nextStatus);
    } catch (err) {
      const msg = formatErrorMessage(err, 'Failed to load Hub status.');
      if (/method_not_found|unknown rpc method/i.test(msg)) {
        setUnsupported(true);
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [nodeId, onStatusChanged]);

  useEffect(() => {
    if (initialStatus) {
      return;
    }
    void loadHubState();
  }, [initialStatus, loadHubState]);

  const handlePromote = useCallback(async () => {
    setBusyAction('promote');
    setError(null);
    try {
      const roleState = await remoteHubPromote(nodeId);
      const nextStatus: HubStatusResult = {
        isHub: roleState.isHub,
        revision: roleState.revision,
        hostOs: status?.hostOs ?? 'linux',
        canHostHub: status?.canHostHub ?? true,
        promotedAtMs: roleState.promotedAtMs ?? null,
        hostMovedTo: roleState.hostMovedTo ?? null,
        sharedNodeCount: roleState.nodes.length,
      };
      setStatus(nextStatus);
      onStatusChanged?.(nextStatus);
    } catch (err) {
      setError(formatErrorMessage(err, 'Failed to promote node to Hub.'));
    } finally {
      setBusyAction(null);
    }
  }, [nodeId, onStatusChanged, status]);

  const handleStepDown = useCallback(async () => {
    setBusyAction('step_down');
    setError(null);
    try {
      const roleState = await remoteHubStepDown(nodeId);
      const nextStatus: HubStatusResult = {
        isHub: roleState.isHub,
        revision: roleState.revision,
        hostOs: status?.hostOs ?? 'linux',
        canHostHub: status?.canHostHub ?? true,
        promotedAtMs: roleState.promotedAtMs ?? null,
        hostMovedTo: roleState.hostMovedTo ?? null,
        sharedNodeCount: roleState.nodes.length,
      };
      setStatus(nextStatus);
      onStatusChanged?.(nextStatus);
    } catch (err) {
      setError(formatErrorMessage(err, 'Failed to step down from Hub role.'));
    } finally {
      setBusyAction(null);
    }
  }, [nodeId, onStatusChanged, status]);

  const chipLabel = !status
    ? loading
      ? 'Checking Hub...'
      : 'Hub Unavailable'
    : status.isHub
      ? 'Hub Active'
      : !status.canHostHub
        ? 'Windows cannot host Hub'
        : 'Standard Node';

  const connectedSummary = snapshot
    ? `${snapshot.reachableNodes}/${snapshot.totalNodes} nodes connected`
    : status
      ? `${status.sharedNodeCount} shared nodes`
      : null;

  const peerNodes = (snapshot?.nodes ?? []).filter(
    (node) => node.nodeId !== 'self' && node.nodeId !== 'local'
  );
  const peerSummary =
    peerNodes.length > 0
      ? peerNodes
          .map((peer) => `${peer.name} (${peer.reachable ? 'online' : 'offline'})`)
          .join(', ')
      : null;

  if (unsupported) {
    return null;
  }

  return (
    <section aria-label="Hub Relay Status">
      <div className="remote-ws__sync-banner remote-ws__reconnecting-copy">
        <Server size={14} aria-hidden="true" />
        <span className="remote-ov__branch-chip" data-testid="hub-status-chip">
          {chipLabel}
        </span>
        {connectedSummary && (
          <span className="remote-ws__reconnecting-meta" data-testid="hub-connected-count">
            {connectedSummary}
          </span>
        )}
        {peerSummary && (
          <span className="remote-ws__reconnecting-meta" data-testid="hub-peer-summary">
            Peers: {peerSummary}
          </span>
        )}
        {status?.hostMovedTo && !status.isHub && (
          <span className="remote-ws__reconnecting-meta">
            Moved to {status.hostMovedTo}
          </span>
        )}
        <div className="remote-ov__ws-card-actions">
          {status?.isHub ? (
            <button
              type="button"
              className="remote-ws__btn remote-ws__btn--sm"
              onClick={() => void handleStepDown()}
              disabled={busyAction !== null}
            >
              <ArrowDownCircle size={13} aria-hidden="true" />
              <span>{busyAction === 'step_down' ? 'Stepping Down...' : 'Step Down'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--primary"
              onClick={() => void handlePromote()}
              disabled={busyAction !== null || !status || !status.canHostHub}
              title={
                status && !status.canHostHub
                  ? 'Windows machines cannot host an always-on Hub'
                  : undefined
              }
            >
              <ArrowUpCircle size={13} aria-hidden="true" />
              <span>{busyAction === 'promote' ? 'Promoting...' : 'Promote to Hub'}</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="remote-ws__alert remote-ws__alert--error" role="alert">
          <div className="remote-ws__alert-content">
            <AlertCircle size={15} className="remote-ws__alert-icon" aria-hidden="true" />
            <div className="remote-ws__alert-copy">
              <div className="remote-ws__alert-title">Hub action failed</div>
              <div className="remote-ws__alert-desc">{error}</div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
