import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ArrowLeftRight, Layers, RefreshCw, Trash2 } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import {
  getWorkspaceBackendStatus,
  pruneWorkspaceSlots,
  setWorkspaceBackend,
  type KiteSpaceStrategy,
  type WorkspaceBackendKind,
  type WorkspaceBackendStatus,
} from '../../../lib/ipc/workspaceBackend';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import '../titlebar-mod-pills.css';

const IDLE_REFRESH_MS = 20_000;

export interface KiteSpaceSlotsSnapshot {
  status: WorkspaceBackendStatus | null;
  updatedAtMs: number;
  error: string | null;
}

const INITIAL_SNAPSHOT: KiteSpaceSlotsSnapshot = {
  status: null,
  updatedAtMs: 0,
  error: null,
};

let currentSnapshot: KiteSpaceSlotsSnapshot = INITIAL_SNAPSHOT;
const storeListeners = new Set<() => void>();

function setSnapshot(next: KiteSpaceSlotsSnapshot): void {
  currentSnapshot = next;
  for (const listener of storeListeners) {
    listener();
  }
}

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function getStoreSnapshot(): KiteSpaceSlotsSnapshot {
  return currentSnapshot;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function useKiteSpaceSlotsSnapshot(): KiteSpaceSlotsSnapshot {
  return useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);
}

export function resetKiteSpaceSlotsStoreForTests(): void {
  setSnapshot({ status: null, updatedAtMs: 0, error: null });
}

export async function refreshKiteSpaceSlotsTelemetry(
  workspacePath?: string | null
): Promise<WorkspaceBackendStatus | null> {
  try {
    const status = await getWorkspaceBackendStatus(workspacePath);
    setSnapshot({
      status,
      updatedAtMs: Date.now(),
      error: status?.probeError ?? null,
    });
    return status;
  } catch (err) {
    const message = formatError(err);
    console.warn('[KiteSpaceSlotsMiniMod] Failed to load workspace backend status:', err);
    setSnapshot({
      ...currentSnapshot,
      updatedAtMs: Date.now(),
      error: message,
    });
    return null;
  }
}

function formatBackendLabel(backend: WorkspaceBackendKind | undefined | null): string {
  if (backend === 'kite_space') return 'KiteSpace';
  return 'Native Git';
}

function formatStrategyLabel(strategy: KiteSpaceStrategy | undefined | null): string {
  switch (strategy) {
    case 'warm-pool':
      return 'Warm Pool';
    case 'cow-reflink':
      return 'CoW Reflink';
    case 'overlayfs':
      return 'OverlayFS';
    case 'plain-worktree':
      return 'Plain Worktree';
    default:
      return '—';
  }
}

export const KiteSpaceSlotsMiniMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  onOpenInDock,
}) => {
  const { locale } = useMessages(modsSecondaryAndArgosUiMessages);
  const gitSlice = useModHostSlice('git');
  const snapshot = useKiteSpaceSlotsSnapshot();

  const [refreshing, setRefreshing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const workspacePath = useMemo(() => {
    const worktrees = gitSlice.worktrees;
    if (!Array.isArray(worktrees) || worktrees.length === 0) return null;
    const main = worktrees.find((wt) => wt.isMain && wt.path.trim());
    if (main) return main.path.trim();
    const first = worktrees.find((wt) => wt.path.trim());
    return first ? first.path.trim() : null;
  }, [gitSlice.worktrees]);

  const status = snapshot.status;
  const activeBackend: WorkspaceBackendKind = status?.activeBackend ?? 'native_git';
  const backendLabel = formatBackendLabel(activeBackend);
  const strategy = status?.probe?.recommendedStrategy ?? null;
  const strategyLabel = formatStrategyLabel(strategy);
  const warmCount = status?.poolStatus?.warm ?? status?.probe?.warmSlots ?? 0;
  const leasedCount = status?.poolStatus?.leased ?? 0;
  const dirtyCount = status?.poolStatus?.dirty ?? 0;
  const envOverride = status?.envOverride ?? null;

  const tone: ModTone = snapshot.error
    ? 'danger'
    : dirtyCount > 0
      ? 'warn'
      : activeBackend === 'kite_space'
        ? 'ok'
        : 'neutral';

  const loadTelemetry = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshKiteSpaceSlotsTelemetry(workspacePath);
    } finally {
      setRefreshing(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadTelemetry();
    const interval = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void loadTelemetry();
      }
    }, IDLE_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [loadTelemetry]);

  const isEs = locale === 'es';
  const copy = {
    title: isEs ? 'Slots KiteSpace' : 'KiteSpace Slots',
    strategy: isEs ? 'Estrategia' : 'Strategy',
    warm: isEs ? 'Warm' : 'Warm',
    leased: isEs ? 'En uso' : 'Leased',
    dirty: isEs ? 'Sucios' : 'Dirty',
    pruneBtn: isEs ? 'Limpiar slots' : 'Prune slots',
    switchToKite: isEs ? 'Usar KiteSpace' : 'Use KiteSpace',
    switchToNative: isEs ? 'Usar Native Git' : 'Use Native Git',
    switchedTo: (label: string) =>
      isEs ? `Backend cambiado a ${label}` : `Switched backend to ${label}`,
    envOverrideBadge: (override: WorkspaceBackendKind) =>
      isEs
        ? `Override: ${formatBackendLabel(override)}`
        : `Override: ${formatBackendLabel(override)}`,
    prunedSummary: (removed: number, recycled: number, stale: number) =>
      isEs
        ? `Limpieza lista: ${removed} eliminados, ${recycled} reciclados, ${stale} obsoletos`
        : `Pruned: ${removed} removed, ${recycled} recycled, ${stale} stale`,
    refreshAria: isEs ? 'Actualizar estado de slots' : 'Refresh slots status',
    busy: refreshing || switching || pruning,
  };

  const handleToggleBackend = async () => {
    const nextBackend: WorkspaceBackendKind =
      activeBackend === 'kite_space' ? 'native_git' : 'kite_space';
    setSwitching(true);
    setNotice(null);
    try {
      const updated = await setWorkspaceBackend(nextBackend, workspacePath);
      if (updated) {
        setSnapshot({
          status: updated,
          updatedAtMs: Date.now(),
          error: updated.probeError ?? null,
        });
        setNotice(copy.switchedTo(formatBackendLabel(updated.activeBackend)));
      }
    } catch (err) {
      const message = formatError(err);
      console.warn('[KiteSpaceSlotsMiniMod] Failed to switch workspace backend:', err);
      setSnapshot({
        ...currentSnapshot,
        updatedAtMs: Date.now(),
        error: message,
      });
    } finally {
      setSwitching(false);
    }
  };

  const handlePruneSlots = async () => {
    setPruning(true);
    setNotice(null);
    try {
      const outcome = await pruneWorkspaceSlots(workspacePath);
      if (outcome) {
        setSnapshot({
          status: outcome.status,
          updatedAtMs: Date.now(),
          error: outcome.status.probeError ?? null,
        });
        setNotice(
          copy.prunedSummary(
            outcome.prune.slotsRemoved,
            outcome.prune.slotsRecycled,
            outcome.prune.staleTransactionsMarked
          )
        );
      }
    } catch (err) {
      const message = formatError(err);
      console.warn('[KiteSpaceSlotsMiniMod] Failed to prune workspace slots:', err);
      setSnapshot({
        ...currentSnapshot,
        updatedAtMs: Date.now(),
        error: message,
      });
    } finally {
      setPruning(false);
    }
  };

  if (region === 'status-bar' && slot !== 'titlebar.pill') {
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${tone}`}
        data-testid="kitespace-slots-statusbar"
        onClick={onOpenInDock ?? (() => void loadTelemetry())}
        title={`${copy.title} · ${backendLabel} · ${warmCount}/${leasedCount}/${dirtyCount}`}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          {backendLabel} · {warmCount}w/{leasedCount}l
          {dirtyCount > 0 ? `/${dirtyCount}d` : ''}
        </span>
      </button>
    );
  }

  const body = (
    <div className="minimod-stack" data-testid="kitespace-slots-content">
      <div className="minimod-context-head">
        <span className="minimod-server-row__meta" data-testid="kitespace-slots-strategy">
          {copy.strategy}: {strategyLabel}
        </span>
        <div className="minimod-footer__actions">
          {envOverride ? (
            <span className="hum-badge hum-tone--warn" data-testid="kitespace-slots-env-override">
              {copy.envOverrideBadge(envOverride)}
            </span>
          ) : null}
          <span
            className={`hum-badge hum-tone--${activeBackend === 'kite_space' ? 'ok' : 'neutral'}`}
            data-testid="kitespace-slots-backend-badge"
          >
            {backendLabel}
          </span>
        </div>
      </div>

      <div className="minimod-kpi-row">
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.warm}</span>
          <span className="minimod-kpi__val" data-testid="kitespace-slots-warm">
            {warmCount}
          </span>
        </div>
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.leased}</span>
          <span className="minimod-kpi__val" data-testid="kitespace-slots-leased">
            {leasedCount}
          </span>
        </div>
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.dirty}</span>
          <span className="minimod-kpi__val" data-testid="kitespace-slots-dirty">
            {dirtyCount}
          </span>
        </div>
      </div>

      {notice ? (
        <div className="minimod-summary-bar" role="status" data-testid="kitespace-slots-notice">
          <span>{notice}</span>
        </div>
      ) : null}

      {snapshot.error ? (
        <div className="minimod-server-row__error" role="alert" data-testid="kitespace-slots-error">
          {snapshot.error}
        </div>
      ) : null}

      <div className="minimod-footer">
        <button
          type="button"
          className="minimod-action-btn"
          data-testid="kitespace-slots-toggle-backend-btn"
          disabled={copy.busy}
          onClick={() => void handleToggleBackend()}
        >
          <ArrowLeftRight size={11} aria-hidden="true" />
          <span>{activeBackend === 'kite_space' ? copy.switchToNative : copy.switchToKite}</span>
        </button>

        <div className="minimod-footer__actions">
          <button
            type="button"
            className="minimod-action-btn"
            data-testid="kitespace-slots-refresh-btn"
            aria-label={copy.refreshAria}
            disabled={copy.busy}
            onClick={() => void loadTelemetry()}
          >
            <RefreshCw size={11} className={refreshing ? 'tp-spin' : undefined} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="minimod-action-btn minimod-action-btn--primary"
            data-testid="kitespace-slots-prune-btn"
            disabled={copy.busy}
            onClick={() => void handlePruneSlots()}
          >
            <Trash2 size={11} aria-hidden="true" />
            <span>{copy.pruneBtn}</span>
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
        data-testid="kitespace-slots-sidebar"
        aria-label={copy.title}
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={onOpenInDock ?? (() => void loadTelemetry())}
          >
            <Layers size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{copy.title}</span>
          </button>
          <span className={`hum-badge hum-tone--${tone}`}>{backendLabel}</span>
        </div>
        {body}
      </section>
    );
  }

  return (
    <PanelShell surface="nested" padded className="hum-panel" data-testid="kitespace-slots-dock">
      <PanelHeader
        compact
        icon={<Layers size={14} aria-hidden="true" />}
        title={copy.title}
        subtitle={`${backendLabel} · ${strategyLabel}`}
      />
      <div className="hum-body">{body}</div>
    </PanelShell>
  );
};

export default KiteSpaceSlotsMiniMod;
