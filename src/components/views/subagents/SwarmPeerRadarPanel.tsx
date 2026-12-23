import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Layers, RefreshCw } from 'lucide-react';
import {
  getWorkspacePeerRadar,
  type KiteSpaceStrategy,
  type WorkspacePeerRadarSnapshot,
} from '../../../lib/ipc/workspaceBackend';
import type { SwarmMember } from '../../../types';
import './swarm-peer-radar.css';

export interface SwarmPeerRadarPanelProps {
  threadId?: string | null;
  workspacePath?: string | null;
  workingCount: number;
  postCount: number;
  members: SwarmMember[];
  onInspectWorker?: (member: SwarmMember) => void;
}

function shortStrategy(strategy?: KiteSpaceStrategy | null): string {
  switch (strategy) {
    case 'cow-reflink':
      return 'CoW Reflink';
    case 'overlayfs':
      return 'OverlayFS';
    case 'warm-pool':
      return 'Warm Pool';
    case 'plain-worktree':
      return 'Worktree';
    default:
      return '';
  }
}

export const SwarmPeerRadarPanel: React.FC<SwarmPeerRadarPanelProps> = ({
  threadId = null,
  workspacePath = null,
  workingCount,
  postCount,
  members,
  onInspectWorker,
}) => {
  const [snapshot, setSnapshot] = useState<WorkspacePeerRadarSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<boolean | null>(null);

  const memberLookup = useMemo(() => {
    const map = new Map<string, SwarmMember>();
    for (const member of members) {
      map.set(member.name.toLowerCase(), member);
      if (member.subagentId) {
        map.set(member.subagentId.toLowerCase(), member);
      }
    }
    return map;
  }, [members]);

  const fetchRadar = useCallback(async () => {
    if (!threadId && !workspacePath) return;
    setLoading(true);
    try {
      const next = await getWorkspacePeerRadar({ threadId, workspacePath, maxTokens: 250 });
      if (next) {
        setSnapshot(next);
      }
    } catch (err) {
      console.warn('[SwarmPeerRadarPanel] getWorkspacePeerRadar failed:', err);
    } finally {
      setLoading(false);
    }
  }, [threadId, workspacePath]);

  useEffect(() => {
    void fetchRadar();
  }, [fetchRadar, workingCount, postCount]);

  useEffect(() => {
    if (workingCount <= 0 || (!threadId && !workspacePath)) return;
    const timer = window.setInterval(() => {
      void fetchRadar();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [fetchRadar, workingCount, threadId, workspacePath]);

  if (!snapshot) return null;

  const isKiteSpaceActive = snapshot.activeBackend === 'kite_space';
  const peerCount = snapshot.peers.length;
  const overlapCount = snapshot.overlaps.length;
  if (!isKiteSpaceActive && peerCount === 0 && overlapCount === 0) {
    return null;
  }

  const isExpanded = expanded ?? overlapCount > 0;
  const strategyLabel = shortStrategy(snapshot.probe?.recommendedStrategy);

  const resolveMember = (agentId: string): SwarmMember | undefined => {
    const clean = agentId.trim().replace(/^@/, '').toLowerCase();
    return memberLookup.get(clean);
  };

  return (
    <section
      className={`swarm-radar${overlapCount > 0 ? ' swarm-radar--alert' : ''}`}
      data-testid="swarm-peer-radar"
      aria-label="KiteSpace Peer Radar"
    >
      <div className="swarm-radar__bar">
        <div className="swarm-radar__summary">
          <button
            type="button"
            className="swarm-radar__toggle"
            aria-expanded={isExpanded}
            data-testid="swarm-peer-radar-toggle"
            onClick={() => setExpanded(!isExpanded)}
          >
            {isExpanded ? (
              <ChevronDown size={12} strokeWidth={1.9} aria-hidden="true" />
            ) : (
              <ChevronRight size={12} strokeWidth={1.9} aria-hidden="true" />
            )}
            <Layers size={12} strokeWidth={1.8} aria-hidden="true" />
            <span>Peer Radar</span>
          </button>

          <span className="swarm-radar__pill swarm-radar__pill--accent">
            {isKiteSpaceActive ? 'KiteSpace' : 'Native Git'}
            {strategyLabel ? ` · ${strategyLabel}` : ''}
          </span>

          <span
            className={`swarm-radar__pill${peerCount > 0 ? ' swarm-radar__pill--active' : ''}`}
            data-testid="swarm-peer-radar-count"
          >
            {peerCount} {peerCount === 1 ? 'tx' : 'txs'}
          </span>

          {snapshot.estimatedTokens > 0 && (
            <span className="swarm-radar__pill">~{snapshot.estimatedTokens} tok</span>
          )}

          {overlapCount > 0 && (
            <span
              className="swarm-radar__pill swarm-radar__pill--danger"
              data-testid="swarm-peer-radar-overlap-badge"
            >
              <AlertTriangle size={11} strokeWidth={2} aria-hidden="true" />
              <span>
                {overlapCount} {overlapCount === 1 ? 'overlap' : 'overlaps'}
              </span>
            </span>
          )}
        </div>

        <div className="swarm-radar__actions">
          <button
            type="button"
            className="swarm-radar__refresh"
            aria-label="Refresh Peer Radar"
            title="Refresh Peer Radar"
            disabled={loading}
            data-testid="swarm-peer-radar-refresh"
            onClick={() => void fetchRadar()}
          >
            <RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </div>

      {isExpanded && (
        <div className="swarm-radar__body" data-testid="swarm-peer-radar-body">
          {overlapCount > 0 && (
            <div className="swarm-radar__overlaps" role="alert" data-testid="swarm-peer-radar-overlaps">
              {snapshot.overlaps.map((alert) => (
                <div key={alert.txId} className="swarm-radar__overlap-row">
                  <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                  <strong>@{alert.agentId}</strong>
                  <span
                    className={`swarm-radar__pill ${
                      alert.severity === 'conflict_likely'
                        ? 'swarm-radar__pill--danger'
                        : 'swarm-radar__pill--warn'
                    }`}
                  >
                    {alert.severity === 'conflict_likely' ? 'conflict likely' : 'advisory'}
                  </span>
                  {alert.pathOverlaps.map((po, idx) => (
                    <span key={`${po.path}-${idx}`} className="swarm-radar__mono">
                      {po.path} ↔ @{po.peerAgentId}
                    </span>
                  ))}
                  {alert.contractOverlaps.map((co, idx) => (
                    <span key={`${co.target}-${idx}`} className="swarm-radar__mono">
                      contract:{co.target} ↔ @{co.peerAgentId}
                    </span>
                  ))}
                  {alert.symbolConflicts.map((sc, idx) => (
                    <span
                      key={`sym-${idx}`}
                      className="swarm-radar__mono"
                      data-testid="swarm-peer-radar-symbol-conflict"
                    >
                      {sc}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          )}

          {peerCount === 0 ? (
            <p className="swarm-radar__empty">
              No active KiteSpace peer transactions in this repository yet.
            </p>
          ) : (
            <div className="swarm-radar__peers">
              {snapshot.peers.map((peer) => {
                const matched = resolveMember(peer.agentId);
                return (
                  <div
                    key={peer.txId}
                    className="swarm-radar__peer"
                    data-testid={`swarm-peer-row-${peer.txId}`}
                  >
                    <div className="swarm-radar__peer-head">
                      <span className="swarm-radar__peer-title">
                        {matched && onInspectWorker ? (
                          <button
                            type="button"
                            className="swarm-radar__peer-link"
                            onClick={() => onInspectWorker(matched)}
                          >
                            @{peer.agentId}
                          </button>
                        ) : (
                          <span>@{peer.agentId}</span>
                        )}
                        <span className="swarm-radar__mono">{peer.txId}</span>
                      </span>
                      <span
                        className={`swarm-radar__pill${
                          peer.overlapWarning
                            ? ' swarm-radar__pill--danger'
                            : ' swarm-radar__pill--active'
                        }`}
                      >
                        {peer.state}
                      </span>
                    </div>

                    {peer.intent && <div className="swarm-radar__intent">{peer.intent}</div>}

                    {(peer.claims.length > 0 ||
                      peer.publicDeltas.length > 0 ||
                      peer.topPaths.length > 0) && (
                      <div className="swarm-radar__chips">
                        {peer.claims.map((claim) => (
                          <span key={claim} className="swarm-radar__pill swarm-radar__pill--accent">
                            claim: {claim}
                          </span>
                        ))}
                        {peer.publicDeltas.slice(0, 3).map((delta) => (
                          <span
                            key={delta}
                            className="swarm-radar__pill swarm-radar__pill--warn"
                            data-testid="swarm-peer-radar-public-delta"
                          >
                            {delta}
                          </span>
                        ))}
                        {peer.topPaths.slice(0, 4).map((p) => (
                          <span key={p} className="swarm-radar__pill">
                            {p}
                          </span>
                        ))}
                        {peer.touchedCount > 4 && (
                          <span className="swarm-radar__pill">+{peer.touchedCount - 4} more</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
