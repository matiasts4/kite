import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Gauge, Minimize2, RefreshCw } from 'lucide-react';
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
import { publishModHostSlice } from '../../../lib/mods/modHostContext';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import { isWindowVisiblyActive, subscribeWindowResume } from '../../app/windowVisibility';
import './high-utility-mods.css';
import '../titlebar-mod-pills.css';

const IDLE_REFRESH_MS = 20_000;

function pickActiveTotals(view: ContextMonitorView | null): ContextTotals | null {
  if (!view) return null;
  if (view.session && view.session.requests > 0) return view.session;
  return view.lifetime ?? view.session ?? null;
}

export async function refreshContextRadarTelemetry(opts?: {
  forceRefresh?: boolean;
  threadContextPct?: number | null;
  activeThreadId?: string | null;
}): Promise<{ view: ContextMonitorView | null; economyEnabled: boolean | null }> {
  const [monitorState, economyCfg] = await Promise.all([
    (opts?.forceRefresh ? refreshContextMonitor() : loadContextMonitor()).catch((err) => {
      console.warn('[ContextRadarMiniMod] Failed to load context monitor:', err);
      return {
        status: 'offline' as const,
        message: '',
      };
    }),
    typeof getCtxEconomyConfig === 'function'
      ? getCtxEconomyConfig().catch((err) => {
          console.warn('[ContextRadarMiniMod] Failed to load ctx economy config:', err);
          return null;
        })
      : Promise.resolve(null),
  ]);

  const view = monitorState.status === 'online' ? monitorState.view : null;
  const totals = pickActiveTotals(view);
  const rawTokens = totals?.rawTokens ?? 0;
  const compressedTokens = totals?.compressedTokens ?? 0;
  const savedTokens = totals?.tokensSaved ?? Math.max(0, rawTokens - compressedTokens);
  const savedPct = Math.round(totals?.savingsPercent ?? 0);
  const occupancyPct =
    typeof opts?.threadContextPct === 'number' && Number.isFinite(opts.threadContextPct)
      ? Math.max(0, Math.min(100, Math.round(opts.threadContextPct)))
      : 0;

  publishModHostSlice('context', {
    usedTokens: compressedTokens > 0 ? compressedTokens : rawTokens,
    maxTokens: rawTokens,
    occupancyPct,
    savedTokens,
    savedPct,
    activeThreadId: opts?.activeThreadId ?? null,
    updatedAtMs: Date.now(),
  });

  const economyEnabled =
    economyCfg && typeof economyCfg === 'object' && 'config' in economyCfg
      ? Boolean((economyCfg as { config?: { enabled?: boolean } }).config?.enabled)
      : null;

  return { view, economyEnabled };
}

export const ContextRadarMiniMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const { locale } = useMessages(modsSecondaryAndArgosUiMessages);
  const contextSlice = useModHostSlice('context');
  const threads = useModHostSlice('threads');
  const session = useModHostSlice('session');

  const warnThresholdPct =
    typeof config?.warnThresholdPct === 'number' ? config.warnThresholdPct : 70;
  const showSavingsBadge = config?.showSavingsBadge !== false;

  const [view, setView] = useState<ContextMonitorView | null>(null);
  const [economyEnabled, setEconomyEnabled] = useState<boolean | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const activeThread = useMemo(
    () =>
      threads.find((th) => th.id === session.activeThreadId) ??
      threads.find((th) => th.isActive) ??
      null,
    [threads, session.activeThreadId]
  );

  const occupancyPct = useMemo(() => {
    if (typeof activeThread?.contextPct === 'number' && Number.isFinite(activeThread.contextPct)) {
      return Math.max(0, Math.min(100, Math.round(activeThread.contextPct)));
    }
    return Math.max(0, Math.min(100, Math.round(contextSlice.occupancyPct)));
  }, [activeThread?.contextPct, contextSlice.occupancyPct]);

  const totals = pickActiveTotals(view);
  const savedTokens = totals?.tokensSaved ?? contextSlice.savedTokens;
  const savedPct = Math.round(totals?.savingsPercent ?? contextSlice.savedPct);
  const cacheHitPct = Math.round(totals?.cacheHitRate ?? 0);
  const compressedTokens = totals?.compressedTokens ?? contextSlice.usedTokens;

  const tone: ModTone =
    occupancyPct >= 85 ? 'danger' : occupancyPct >= warnThresholdPct ? 'warn' : 'ok';

  const loadTelemetry = useCallback(
    async (forceRefresh = false) => {
      setRefreshing(true);
      try {
        const res = await refreshContextRadarTelemetry({
          forceRefresh,
          threadContextPct: activeThread?.contextPct ?? null,
          activeThreadId: activeThread?.id ?? session.activeThreadId ?? null,
        });
        setView(res.view);
        setEconomyEnabled(res.economyEnabled);
      } finally {
        setRefreshing(false);
      }
    },
    [activeThread?.contextPct, activeThread?.id, session.activeThreadId]
  );

  useEffect(() => {
    if (isWindowVisiblyActive()) {
      void loadTelemetry(false);
    }
    const poll = () => {
      if (!isWindowVisiblyActive()) return;
      void loadTelemetry(false);
    };
    const interval = window.setInterval(poll, IDLE_REFRESH_MS);
    const unsubResume = subscribeWindowResume(poll);
    return () => {
      window.clearInterval(interval);
      unsubResume();
    };
  }, [loadTelemetry]);

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'context-radar',
    onLegacyAction: onAction,
  } as const;

  const handleCompact = () => {
    dispatchModIntent(
      { type: 'prompt.insert', text: '/compact', submit: true },
      intentOpts
    );
  };

  const isEs = locale === 'es';
  const copy = {
    title: isEs ? 'Radar de Contexto' : 'Context Radar',
    occupancy: isEs ? 'Ventana usada' : 'Window used',
    saved: isEs ? 'Ahorro ctx' : 'Ctx saved',
    cacheHit: isEs ? 'Caché real' : 'Cache hit',
    compactBtn: isEs ? 'Compactar (/compact)' : 'Compact (/compact)',
    economyActive: isEs ? 'kite ctx activo' : 'kite ctx active',
    economyIdle: isEs ? 'kite ctx en espera' : 'kite ctx standby',
    activeThreadLabel: activeThread?.title || session.activeThreadTitle || (isEs ? 'Hilo actual' : 'Active thread'),
    refreshAria: isEs ? 'Actualizar telemetría de contexto' : 'Refresh context telemetry',
  };

  if (region === 'status-bar' && slot !== 'titlebar.pill') {
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${tone}`}
        data-testid="context-radar-statusbar"
        onClick={handleCompact}
        title={`${copy.title} · ${occupancyPct}%`}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          CTX {occupancyPct}%{showSavingsBadge && savedPct > 0 ? ` · -${savedPct}%` : ''}
        </span>
      </button>
    );
  }

  const body = (
    <div className="minimod-stack" data-testid="context-radar-content">
      <div className="minimod-context-head">
        <span className="minimod-server-row__meta" title={copy.activeThreadLabel}>
          {copy.activeThreadLabel}
        </span>
        <span className={`hum-badge hum-tone--${tone}`} data-testid="context-radar-pct-badge">
          {occupancyPct}%
        </span>
      </div>

      <div className="minimod-meter" role="progressbar" aria-valuenow={occupancyPct} aria-valuemin={0} aria-valuemax={100}>
        <div
          className="minimod-meter__fill"
          data-tone={tone}
          style={{ width: `${Math.max(4, occupancyPct)}%` }}
        />
      </div>

      <div className="minimod-kpi-row">
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.occupancy}</span>
          <span className="minimod-kpi__val" data-testid="context-radar-used-tokens">
            {compressedTokens > 0 ? formatTokenCount(compressedTokens) : `${occupancyPct}%`}
          </span>
        </div>
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.saved}</span>
          <span className="minimod-kpi__val" data-testid="context-radar-saved">
            {savedPct > 0 ? `-${savedPct}%` : formatTokenCount(savedTokens)}
          </span>
        </div>
        <div className="minimod-kpi">
          <span className="minimod-kpi__label">{copy.cacheHit}</span>
          <span className="minimod-kpi__val">{cacheHitPct}%</span>
        </div>
      </div>

      <div className="minimod-footer">
        <span className="hum-badge hum-tone--neutral">
          <Activity size={10} aria-hidden="true" />
          <span>{economyEnabled === false ? copy.economyIdle : copy.economyActive}</span>
        </span>

        <div className="minimod-footer__actions">
          <button
            type="button"
            className="minimod-action-btn"
            aria-label={copy.refreshAria}
            disabled={refreshing}
            onClick={() => void loadTelemetry(true)}
          >
            <RefreshCw size={11} className={refreshing ? 'tp-spin' : undefined} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="minimod-action-btn minimod-action-btn--primary"
            data-testid="context-radar-compact-btn"
            onClick={handleCompact}
          >
            <Minimize2 size={11} aria-hidden="true" />
            <span>{copy.compactBtn}</span>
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
      <section className="hum-sidebar-card" data-testid="context-radar-sidebar" aria-label={copy.title}>
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={onOpenInDock ?? handleCompact}
          >
            <Gauge size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{copy.title}</span>
          </button>
          <span className={`hum-badge hum-tone--${tone}`}>{occupancyPct}%</span>
        </div>
        {body}
      </section>
    );
  }

  return (
    <PanelShell surface="nested" padded className="hum-panel" data-testid="context-radar-dock">
      <PanelHeader
        compact
        icon={<Gauge size={14} aria-hidden="true" />}
        title={copy.title}
        subtitle={`${occupancyPct}% · ${savedPct > 0 ? `-${savedPct}%` : copy.economyActive}`}
      />
      <div className="hum-body">{body}</div>
    </PanelShell>
  );
};

export default ContextRadarMiniMod;
