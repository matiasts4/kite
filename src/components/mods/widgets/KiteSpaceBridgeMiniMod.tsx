import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Activity, Layers, RefreshCw } from 'lucide-react';
import {
  formatTokenCount,
  loadContextMonitor,
  refreshContextMonitor,
  type ContextMonitorView,
  type ContextTotals,
} from '../../../lib/contextMonitor';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { getCtxEconomyConfig } from '../../../lib/ipc/browser';
import {
  getWorkspaceBackendStatus,
  type KiteSpaceStrategy,
  type WorkspaceBackendStatus,
} from '../../../lib/ipc/workspaceBackend';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import '../titlebar-mod-pills.css';

const IDLE_REFRESH_MS = 20_000;

export interface KiteSpaceBridgeSnapshot {
  backendStatus: WorkspaceBackendStatus | null;
  contextView: ContextMonitorView | null;
  ctxOnline: boolean;
  economyEnabled: boolean | null;
  updatedAtMs: number;
  error: string | null;
}

function createEmptySnapshot(): KiteSpaceBridgeSnapshot {
  return {
    backendStatus: null,
    contextView: null,
    ctxOnline: false,
    economyEnabled: null,
    updatedAtMs: 0,
    error: null,
  };
}

let bridgeSnapshot: KiteSpaceBridgeSnapshot = createEmptySnapshot();
const bridgeListeners = new Set<() => void>();

function emitSnapshot(next: KiteSpaceBridgeSnapshot): void {
  bridgeSnapshot = next;
  for (const listener of bridgeListeners) {
    listener();
  }
}

function subscribeBridgeSnapshot(listener: () => void): () => void {
  bridgeListeners.add(listener);
  return () => {
    bridgeListeners.delete(listener);
  };
}

function getBridgeSnapshot(): KiteSpaceBridgeSnapshot {
  return bridgeSnapshot;
}

export function useKiteSpaceBridgeSnapshot(): KiteSpaceBridgeSnapshot {
  return useSyncExternalStore(
    subscribeBridgeSnapshot,
    getBridgeSnapshot,
    getBridgeSnapshot
  );
}

export function resetKiteSpaceBridgeStoreForTests(): void {
  emitSnapshot(createEmptySnapshot());
}

function pickActiveTotals(view: ContextMonitorView | null): ContextTotals | null {
  if (!view) return null;
  if (view.session && view.session.requests > 0) return view.session;
  return view.lifetime ?? view.session ?? null;
}

function formatStrategyLabel(
  strategy: KiteSpaceStrategy | undefined,
  isEs: boolean
): string {
  switch (strategy) {
    case 'cow-reflink':
      return 'CoW Reflink';
    case 'overlayfs':
      return 'OverlayFS';
    case 'warm-pool':
      return isEs ? 'Pool tibio' : 'Warm Pool';
    case 'plain-worktree':
      return 'Worktree';
    default:
      return isEs ? 'Estándar' : 'Standard';
  }
}

export async function refreshKiteSpaceBridgeTelemetry(opts?: {
  forceRefresh?: boolean;
  workspacePath?: string | null;
}): Promise<KiteSpaceBridgeSnapshot> {
  const errors: string[] = [];
  const workspacePath = opts?.workspacePath ?? null;

  const [backendStatus, monitorState, economyCfg] = await Promise.all([
    getWorkspaceBackendStatus(workspacePath).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[KiteSpaceBridgeMiniMod] Failed to load workspace backend status:', err);
      errors.push(msg);
      return null;
    }),
    (opts?.forceRefresh ? refreshContextMonitor() : loadContextMonitor()).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[KiteSpaceBridgeMiniMod] Failed to load context monitor:', err);
      errors.push(msg);
      return {
        status: 'offline' as const,
        message: msg,
      };
    }),
    typeof getCtxEconomyConfig === 'function'
      ? getCtxEconomyConfig().catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn('[KiteSpaceBridgeMiniMod] Failed to load ctx economy config:', err);
          errors.push(msg);
          return null;
        })
      : Promise.resolve(null),
  ]);

  const ctxOnline = monitorState.status === 'online';
  const contextView = ctxOnline ? monitorState.view : null;
  const economyEnabled =
    economyCfg && typeof economyCfg === 'object' && 'config' in economyCfg
      ? Boolean((economyCfg as { config?: { enabled?: boolean } }).config?.enabled)
      : null;

  const next: KiteSpaceBridgeSnapshot = {
    backendStatus,
    contextView,
    ctxOnline,
    economyEnabled,
    updatedAtMs: Date.now(),
    error: errors.length > 0 ? errors.join(' | ') : backendStatus?.probeError ?? null,
  };

  emitSnapshot(next);
  return next;
}

export const KiteSpaceBridgeMiniMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  onOpenInDock,
}) => {
  const { locale } = useMessages(modsSecondaryAndArgosUiMessages);
  const gitSlice = useModHostSlice('git');
  const snapshot = useKiteSpaceBridgeSnapshot();
  const [refreshing, setRefreshing] = useState(false);

  const workspacePath = useMemo(() => {
    const worktrees = gitSlice.worktrees;
    if (!Array.isArray(worktrees) || worktrees.length === 0) return null;
    const main = worktrees.find((wt) => wt.isMain);
    return (main ?? worktrees[0])?.path ?? null;
  }, [gitSlice.worktrees]);

  const loadTelemetry = useCallback(
    async (forceRefresh = false) => {
      setRefreshing(true);
      try {
        await refreshKiteSpaceBridgeTelemetry({ forceRefresh, workspacePath });
      } finally {
        setRefreshing(false);
      }
    },
    [workspacePath]
  );

  useEffect(() => {
    void loadTelemetry(false);
    const interval = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void loadTelemetry(false);
      }
    }, IDLE_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [loadTelemetry]);

  const isEs = locale === 'es';
  const { backendStatus, contextView, ctxOnline, economyEnabled } = snapshot;

  const warm = backendStatus?.poolStatus?.warm ?? backendStatus?.probe?.warmSlots ?? 0;
  const leased = backendStatus?.poolStatus?.leased ?? 0;
  const dirty = backendStatus?.poolStatus?.dirty ?? 0;
  const broken = backendStatus?.poolStatus?.broken ?? 0;
  const activeBackend = backendStatus?.activeBackend ?? null;
  const isKiteSpace = activeBackend === 'kite_space';

  const totals = pickActiveTotals(contextView);
  const rawTokens = totals?.rawTokens ?? 0;
  const compressedTokens = totals?.compressedTokens ?? 0;
  const savedTokens = totals?.tokensSaved ?? Math.max(0, rawTokens - compressedTokens);
  const savedPct = Math.round(totals?.savingsPercent ?? 0);
  const cacheHitPct = Math.max(
    0,
    Math.min(
      100,
      Math.round(totals?.cacheHitRate ?? contextView?.cacheLedger?.cacheHitPct ?? 0)
    )
  );
  const toolCacheEntries = contextView?.toolCacheEntries ?? 0;
  const sharedEntries = contextView?.sharedEntries ?? 0;
  const engineVersion = contextView?.engineVersion ?? null;

  const tone: ModTone =
    broken > 0
      ? 'danger'
      : !ctxOnline || dirty > 0
        ? 'warn'
        : ctxOnline && isKiteSpace
          ? 'ok'
          : ctxOnline
            ? 'accent'
            : 'neutral';

  const backendLabel = isKiteSpace
    ? 'KiteSpace'
    : activeBackend === 'native_git'
      ? 'Native Git'
      : isEs
        ? 'Espacio'
        : 'Space';
  const strategyLabel = formatStrategyLabel(
    backendStatus?.probe?.recommendedStrategy,
    isEs
  );

  const daemonStatusText = ctxOnline
    ? engineVersion
      ? `${isEs ? 'En línea' : 'Online'} · v${engineVersion}`
      : isEs
        ? 'En línea'
        : 'Online'
    : isEs
      ? 'Desconectado'
      : 'Offline';

  const footerDaemonLabel = !ctxOnline
    ? isEs
      ? 'kite-ctx desconectado'
      : 'kite-ctx offline'
    : economyEnabled === false
      ? isEs
        ? 'kite-ctx en espera'
        : 'kite-ctx standby'
      : isEs
        ? 'kite-ctx en línea'
        : 'kite-ctx online';

  const copy = {
    title: isEs ? 'Puente Space × Context' : 'Space × Context Pulse',
    slotsLabel: isEs ? 'Ranuras' : 'Slots',
    savingsLabel: isEs ? 'Ahorro ctx' : 'Token saved',
    cacheLabel: isEs ? 'Caché' : 'Cache hit',
    meterAria: isEs ? 'Eficiencia de caché' : 'Cache efficiency',
    cacheEntries: isEs ? 'caché' : 'cache',
    sharedEntries: isEs ? 'comp.' : 'shared',
    savedSuffix: isEs ? 'ahorrados' : 'saved',
    refreshAria: isEs
      ? 'Actualizar pulso Space × Context'
      : 'Refresh Space × Context pulse',
    refreshBtn: isEs ? 'Actualizar' : 'Refresh',
    slotsBreakdown: isEs
      ? `${warm} tibias / ${leased} activas / ${dirty} sucias`
      : `${warm} warm / ${leased} leased / ${dirty} dirty`,
  };

  if (region === 'status-bar' && slot !== 'titlebar.pill') {
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${tone}`}
        data-testid="kitespace-bridge-statusbar"
        onClick={onOpenInDock}
        title={`${copy.title} · ${backendLabel} · ${daemonStatusText}`}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          {isKiteSpace ? 'KS' : 'GIT'} {warm}w/{leased}l · {ctxOnline ? `-${savedPct}%` : 'ctx off'}
        </span>
      </button>
    );
  }

  const body = (
    <div className="minimod-stack" data-testid="kitespace-bridge-content">
      <div className="minimod-context-head">
        <span
          className="minimod-server-row__meta"
          data-testid="kitespace-bridge-backend"
          title={`${backendLabel} · ${strategyLabel}`}
        >
          {backendLabel} · {strategyLabel}
        </span>
        <span
          className={`hum-badge hum-tone--${ctxOnline ? 'ok' : 'warn'}`}
          data-testid="kitespace-bridge-daemon"
        >
          {daemonStatusText}
        </span>
      </div>

      <div className="minimod-summary-bar">
        <span data-testid="kitespace-bridge-slots">{copy.slotsBreakdown}</span>
        {broken > 0 && (
          <span className="hum-badge hum-tone--danger">
            {broken} {isEs ? 'rota' : 'broken'}
          </span>
        )}
      </div>

      <div className="minimod-meter" role="progressbar" aria-label={copy.meterAria} aria-valuenow={cacheHitPct} aria-valuemin={0} aria-valuemax={100}>
        <div
          className="minimod-meter__fill"
          data-tone={tone}
          style={{ width: `${Math.max(ctxOnline ? 4 : 0, cacheHitPct)}%` }}
        />
      </div>

      <div className="minimod-kpi-row">
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.slotsLabel}</span>
          <span className="minimod-kpi__val" data-testid="kitespace-bridge-slots-kpi">
            {`${warm}w / ${leased}l`}
          </span>
        </div>
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.savingsLabel}</span>
          <span className="minimod-kpi__val" data-testid="kitespace-bridge-savings">
            {savedPct > 0 ? `-${savedPct}%` : formatTokenCount(savedTokens)}
          </span>
        </div>
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.cacheLabel}</span>
          <span className="minimod-kpi__val" data-testid="kitespace-bridge-cache">
            {cacheHitPct}%
          </span>
        </div>
      </div>

      <div className="minimod-summary-bar" data-testid="kitespace-bridge-cache-details">
        <span>
          {toolCacheEntries} {copy.cacheEntries} · {sharedEntries} {copy.sharedEntries}
        </span>
        <span>
          {formatTokenCount(savedTokens)} {copy.savedSuffix}
        </span>
      </div>

      <div className="minimod-footer">
        <span
          className={`hum-badge hum-tone--${
            !ctxOnline ? 'warn' : economyEnabled === false ? 'neutral' : 'ok'
          }`}
        >
          <Activity size={10} aria-hidden="true" />
          <span>{footerDaemonLabel}</span>
        </span>

        <div className="minimod-footer__actions">
          <button
            type="button"
            className="minimod-action-btn"
            data-testid="kitespace-bridge-refresh-btn"
            aria-label={copy.refreshAria}
            disabled={refreshing}
            onClick={() => void loadTelemetry(true)}
          >
            <RefreshCw
              size={11}
              className={refreshing ? 'tp-spin' : undefined}
              aria-hidden="true"
            />
            <span>{copy.refreshBtn}</span>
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
        data-testid="kitespace-bridge-sidebar"
        aria-label={copy.title}
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={onOpenInDock}
          >
            <Layers size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{copy.title}</span>
          </button>
          <span className={`hum-badge hum-tone--${tone}`}>{cacheHitPct}%</span>
        </div>
        {body}
      </section>
    );
  }

  return (
    <PanelShell
      surface="nested"
      padded
      className="hum-panel"
      data-testid="kitespace-bridge-dock"
    >
      <PanelHeader
        compact
        icon={<Layers size={14} aria-hidden="true" />}
        title={copy.title}
        subtitle={`${backendLabel} · ${footerDaemonLabel}`}
      />
      <div className="hum-body">{body}</div>
    </PanelShell>
  );
};

export default KiteSpaceBridgeMiniMod;
