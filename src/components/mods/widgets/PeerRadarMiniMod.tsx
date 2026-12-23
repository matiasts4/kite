import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Layers, Radar, RefreshCw } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import {
  getWorkspacePeerRadar,
  type KiteSpaceStrategy,
  type WorkspacePeerRadarSnapshot,
} from '../../../lib/ipc/workspaceBackend';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import '../titlebar-mod-pills.css';

const IDLE_REFRESH_MS = 15_000;
const DEFAULT_MAX_TOKENS = 250;

export interface PeerRadarMiniSnapshot {
  radar: WorkspacePeerRadarSnapshot | null;
  updatedAtMs: number;
  error: string | null;
}

const DEFAULT_SNAPSHOT: PeerRadarMiniSnapshot = {
  radar: null,
  updatedAtMs: 0,
  error: null,
};

let storeSnapshot: PeerRadarMiniSnapshot = DEFAULT_SNAPSHOT;
const storeListeners = new Set<() => void>();

function emitSnapshot(next: PeerRadarMiniSnapshot): void {
  storeSnapshot = next;
  for (const listener of storeListeners) {
    listener();
  }
}

function subscribePeerRadarMini(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function getPeerRadarMiniSnapshot(): PeerRadarMiniSnapshot {
  return storeSnapshot;
}

export function resetPeerRadarMiniStoreForTests(): void {
  storeSnapshot = DEFAULT_SNAPSHOT;
  for (const listener of storeListeners) {
    listener();
  }
}

export function usePeerRadarMiniSnapshot(): PeerRadarMiniSnapshot {
  return useSyncExternalStore(
    subscribePeerRadarMini,
    getPeerRadarMiniSnapshot,
    getPeerRadarMiniSnapshot
  );
}

export async function refreshPeerRadarMiniTelemetry(params?: {
  workspacePath?: string | null;
  threadId?: string | null;
  maxTokens?: number;
}): Promise<WorkspacePeerRadarSnapshot | null> {
  const maxTokens =
    typeof params?.maxTokens === 'number' &&
    Number.isFinite(params.maxTokens) &&
    params.maxTokens > 0
      ? Math.round(params.maxTokens)
      : DEFAULT_MAX_TOKENS;

  try {
    const next = await getWorkspacePeerRadar({
      workspacePath: params?.workspacePath ?? null,
      threadId: params?.threadId ?? null,
      maxTokens,
    });
    const radar = next ?? null;
    emitSnapshot({
      radar,
      updatedAtMs: Date.now(),
      error: radar?.error ?? null,
    });
    return radar;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn('[PeerRadarMiniMod] Failed to load peer radar:', err);
    emitSnapshot({
      ...storeSnapshot,
      updatedAtMs: Date.now(),
      error: message,
    });
    return null;
  }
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

function computeTone(radar: WorkspacePeerRadarSnapshot | null): ModTone {
  if (!radar) return 'neutral';
  const hasConflictLikely = radar.overlaps.some(
    (alert) => alert.severity === 'conflict_likely' || alert.symbolConflicts.length > 0
  );
  if (hasConflictLikely) return 'danger';

  const hasAdvisory =
    radar.overlaps.some((alert) => alert.severity === 'advisory') ||
    radar.peers.some((peer) => peer.overlapWarning);
  if (hasAdvisory) return 'warn';

  if (radar.peers.length > 0 || radar.activeBackend === 'kite_space') {
    return 'ok';
  }
  return 'neutral';
}

export const PeerRadarMiniMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  threadId,
  config,
  onOpenInDock,
}) => {
  const { locale } = useMessages(modsSecondaryAndArgosUiMessages);
  const snapshot = usePeerRadarMiniSnapshot();
  const session = useModHostSlice('session');
  const threads = useModHostSlice('threads');
  const git = useModHostSlice('git');

  const [refreshing, setRefreshing] = useState(false);

  const maxTokens =
    typeof config?.maxTokens === 'number' &&
    Number.isFinite(config.maxTokens) &&
    config.maxTokens > 0
      ? Math.round(config.maxTokens)
      : DEFAULT_MAX_TOKENS;

  const propThreadId =
    typeof threadId === 'string' && threadId.trim() ? threadId.trim() : null;

  const configThreadId =
    typeof config?.threadId === 'string' && config.threadId.trim()
      ? config.threadId.trim()
      : null;

  const resolvedThreadId = useMemo(
    () =>
      propThreadId ??
      configThreadId ??
      session.activeThreadId ??
      threads.find((t) => t.isActive)?.id ??
      null,
    [propThreadId, configThreadId, session.activeThreadId, threads]
  );

  const resolvedWorkspacePath = useMemo(
    () => git.worktrees.find((w) => w.isMain)?.path ?? git.worktrees[0]?.path ?? null,
    [git.worktrees]
  );

  const loadTelemetry = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshPeerRadarMiniTelemetry({
        workspacePath: resolvedWorkspacePath,
        threadId: resolvedThreadId,
        maxTokens,
      });
    } finally {
      setRefreshing(false);
    }
  }, [resolvedWorkspacePath, resolvedThreadId, maxTokens]);

  useEffect(() => {
    void loadTelemetry();
    const interval = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void loadTelemetry();
      }
    }, IDLE_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [loadTelemetry]);

  const radar = snapshot.radar;
  const peers = radar?.peers ?? [];
  const overlaps = radar?.overlaps ?? [];
  const estimatedTokens = radar?.estimatedTokens ?? 0;
  const tokenPct =
    maxTokens > 0 ? Math.max(0, Math.min(100, Math.round((estimatedTokens / maxTokens) * 100))) : 0;
  const tone = computeTone(radar);
  const meterTone: ModTone = radar?.truncated || tokenPct >= 90 ? 'warn' : tone === 'danger' ? 'danger' : 'ok';

  const isKiteSpaceActive = radar?.activeBackend === 'kite_space';
  const strategyLabel = shortStrategy(radar?.probe?.recommendedStrategy);
  const backendLabel = isKiteSpaceActive ? 'KiteSpace' : 'Native Git';

  const isEs = locale === 'es';
  const copy = {
    title: isEs ? 'Radar de Pares' : 'Peer Radar',
    txLabel: isEs ? 'Transacciones activas' : 'Active transactions',
    budgetLabel: isEs ? 'Presupuesto' : 'Token budget',
    truncated: isEs ? 'Truncado' : 'Truncated',
    overlapsTitle: isEs ? 'Alertas de solapamiento' : 'Overlap alerts',
    peersTitle: isEs ? 'Pares activos' : 'Active peers',
    empty: isEs
      ? 'Sin transacciones activas ni solapamientos de pares.'
      : 'No active peer transactions or overlaps.',
    refresh: isEs ? 'Actualizar' : 'Refresh',
    refreshAria: isEs ? 'Actualizar radar de pares' : 'Refresh peer radar',
    more: (n: number) => (isEs ? `+${n} más` : `+${n} more`),
  };

  if (region === 'status-bar' && slot !== 'titlebar.pill') {
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${tone}`}
        data-testid="peer-radar-mini-statusbar"
        onClick={onOpenInDock ?? (() => void loadTelemetry())}
        title={`${copy.title} · ${peers.length} tx · ${overlaps.length} overlaps`}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          TX {peers.length}
          {overlaps.length > 0 ? ` · ${overlaps.length}!` : ''}
        </span>
      </button>
    );
  }

  const body = (
    <div className="minimod-stack" data-testid="peer-radar-mini-content">
      <div className="minimod-context-head">
        <span className="hum-badge hum-tone--accent">
          <Layers size={10} aria-hidden="true" />
          <span>
            {backendLabel}
            {strategyLabel ? ` · ${strategyLabel}` : ''}
          </span>
        </span>
        <span
          className={`hum-badge hum-tone--${tone}`}
          data-testid="peer-radar-mini-tx-count"
        >
          {peers.length} {peers.length === 1 ? 'tx' : 'txs'}
        </span>
      </div>

      {snapshot.error && (
        <div
          className="hum-item"
          role="alert"
          data-testid="peer-radar-mini-error"
        >
          <span className="minimod-server-row__error">{snapshot.error}</span>
        </div>
      )}

      <div className="minimod-summary-bar">
        <span>{copy.budgetLabel}</span>
        <span className="hum-mono" data-testid="peer-radar-mini-tokens">
          ~{estimatedTokens} / {maxTokens} tok
          {radar?.truncated ? ` · ${copy.truncated}` : ''}
        </span>
      </div>

      <div
        className="minimod-meter"
        role="progressbar"
        aria-valuenow={tokenPct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="minimod-meter__fill"
          data-tone={meterTone}
          style={{ width: `${estimatedTokens > 0 ? Math.max(4, tokenPct) : 0}%` }}
        />
      </div>

      {overlaps.length > 0 && (
        <div
          className="hum-list"
          role="alert"
          aria-label={copy.overlapsTitle}
          data-testid="peer-radar-mini-overlaps"
        >
          {overlaps.map((alert) => {
            const isConflictLikely =
              alert.severity === 'conflict_likely' || alert.symbolConflicts.length > 0;
            const alertTone: ModTone = isConflictLikely ? 'danger' : 'warn';
            return (
              <div key={alert.txId} className="hum-item">
                <div className="hum-item__top">
                  <span className="hum-item__title">
                    <AlertTriangle size={11} aria-hidden="true" /> @{alert.agentId}
                  </span>
                  <span className={`hum-badge hum-tone--${alertTone}`}>
                    {alert.severity === 'conflict_likely' ? 'conflict likely' : 'advisory'}
                  </span>
                </div>
                <div className="hum-item__meta">
                  {alert.pathOverlaps.map((po, idx) => (
                    <span key={`${po.path}-${idx}`} className="hum-badge hum-tone--neutral hum-mono">
                      {po.path} ↔ @{po.peerAgentId}
                    </span>
                  ))}
                  {alert.contractOverlaps.map((co, idx) => (
                    <span key={`${co.target}-${idx}`} className="hum-badge hum-tone--accent hum-mono">
                      contract:{co.target} ↔ @{co.peerAgentId}
                    </span>
                  ))}
                  {alert.symbolConflicts.map((sc, idx) => (
                    <span
                      key={`sym-${idx}`}
                      className="hum-badge hum-tone--danger hum-mono"
                      data-testid="peer-radar-mini-symbol-conflict"
                    >
                      {sc}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {peers.length === 0 && overlaps.length === 0 ? (
        <div className="minimod-empty" data-testid="peer-radar-mini-empty">
          {copy.empty}
        </div>
      ) : peers.length > 0 ? (
        <ul className="hum-list" aria-label={copy.peersTitle}>
          {peers.map((peer) => (
            <li
              key={peer.txId}
              className="hum-item"
              data-testid={`peer-radar-mini-peer-${peer.txId}`}
            >
              <div className="hum-item__top">
                <span className="hum-item__title">
                  @{peer.agentId}{' '}
                  <span className="hum-mono hum-clock">{peer.txId}</span>
                </span>
                <span
                  className={`hum-badge hum-tone--${peer.overlapWarning ? 'warn' : 'ok'}`}
                >
                  {peer.state}
                </span>
              </div>

              {(peer.claims.length > 0 ||
                peer.publicDeltas.length > 0 ||
                peer.topPaths.length > 0) && (
                <div className="hum-item__meta">
                  {peer.claims.map((claim) => (
                    <span key={claim} className="hum-badge hum-tone--accent hum-mono">
                      claim: {claim}
                    </span>
                  ))}
                  {peer.publicDeltas.slice(0, 3).map((delta) => (
                    <span
                      key={delta}
                      className="hum-badge hum-tone--warn hum-mono"
                      data-testid="peer-radar-mini-public-delta"
                    >
                      {delta}
                    </span>
                  ))}
                  {peer.topPaths.slice(0, 3).map((path) => (
                    <span key={path} className="hum-badge hum-tone--neutral hum-mono">
                      {path}
                    </span>
                  ))}
                  {peer.touchedCount > 3 && (
                    <span className="hum-badge hum-tone--neutral">
                      {copy.more(peer.touchedCount - 3)}
                    </span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="minimod-footer">
        <span className="hum-badge hum-tone--neutral">
          <span>{copy.txLabel}: {peers.length}</span>
        </span>
        <div className="minimod-footer__actions">
          <button
            type="button"
            className="minimod-action-btn"
            aria-label={copy.refreshAria}
            data-testid="peer-radar-mini-refresh-btn"
            disabled={refreshing}
            onClick={() => void loadTelemetry()}
          >
            <RefreshCw size={11} className={refreshing ? 'tp-spin' : undefined} aria-hidden="true" />
            <span>{copy.refresh}</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (slot === 'titlebar.pill') {
    return body;
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section
        className="hum-sidebar-card"
        data-testid="peer-radar-mini-sidebar"
        aria-label={copy.title}
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={onOpenInDock ?? (() => void loadTelemetry())}
          >
            <Radar size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{copy.title}</span>
          </button>
          <span className={`hum-badge hum-tone--${tone}`}>{peers.length} tx</span>
        </div>
        {body}
      </section>
    );
  }

  return (
    <PanelShell surface="nested" padded className="hum-panel" data-testid="peer-radar-mini-dock">
      <PanelHeader
        compact
        icon={<Radar size={14} aria-hidden="true" />}
        title={copy.title}
        subtitle={`${backendLabel} · ${peers.length} ${peers.length === 1 ? 'tx' : 'txs'}`}
      />
      <div className="hum-body">{body}</div>
    </PanelShell>
  );
};

export default PeerRadarMiniMod;
