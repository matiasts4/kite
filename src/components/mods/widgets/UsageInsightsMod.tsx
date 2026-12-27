import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  ExternalLink,
  Gauge,
  Minimize2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { getQuotaConsumptionReport, type QuotaConsumptionReport } from '../../../lib/ipc/usage';
import { useExtensionSharedState } from '../../../lib/extensions/extensionSharedBus';
import { MOD_INSERT_PROMPT_EVENT, dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import {
  InstrumentEmpty,
  InstrumentRow,
  InstrumentShell,
  InstrumentTabs,
  type InstrumentTabItem,
} from '../kit/InstrumentPrimitives';
import {
  DEFAULT_PROMPT_CACHE_TTL_SECONDS,
  buildActivityHeatmap,
  buildModelLeaderboard,
  buildPaceTickedQuotas,
  buildStackedModelChart,
  computePromptCacheCountdown,
  formatCompactTokens,
  formatSignedDelta,
  formatUsdCost,
  type ActivityHeatmapMatrix,
  type HeatmapCell,
  type StackedModelSeries,
  type StackedModelWeek,
} from './usageInsightsHelpers';
import { isWindowVisiblyActive, subscribeWindowResume } from '../../app/windowVisibility';
import './usage-insights-mod.css';

type UsageInsightsTabId = 'overview' | 'heatmap-models' | 'quotas-cache';

const ACTIVE_TAB_SHARED_KEY = 'usage-insights:active-tab';
const HEATMAP_CELL_SIZE = 11;
const HEATMAP_CELL_GAP = 3;
const HEATMAP_STEP = HEATMAP_CELL_SIZE + HEATMAP_CELL_GAP;
const HEATMAP_LEFT_OFFSET = 28;
const HEATMAP_TOP_OFFSET = 18;
const STACKED_VIEW_W = 540;
const STACKED_VIEW_H = 156;
const STACKED_LEFT_OFFSET = 32;
const STACKED_PLOT_TOP = 12;
const STACKED_PLOT_BOTTOM = 132;
const STACKED_PLOT_H = STACKED_PLOT_BOTTOM - STACKED_PLOT_TOP;
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const DASHBOARD_TABS: readonly InstrumentTabItem[] = [
  { id: 'overview', label: 'Overview', icon: <Activity size={14} strokeWidth={1.5} /> },
  { id: 'heatmap-models', label: 'Heatmap & Models', icon: <BarChart3 size={14} strokeWidth={1.5} /> },
  { id: 'quotas-cache', label: 'Quotas & Cache', icon: <Gauge size={14} strokeWidth={1.5} /> },
];

function formatWeekdayLabel(isoDate: string | undefined): string {
  if (!isoDate) return '';
  const utc = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(utc)) return '';
  return WEEKDAY_SHORT[new Date(utc).getUTCDay()] ?? '';
}

function getVisibleMonthLabels(matrix: ActivityHeatmapMatrix) {
  const result: Array<{ weekIndex: number; label: string }> = [];
  for (let i = 0; i < matrix.monthLabels.length; i += 1) {
    const current = matrix.monthLabels[i];
    const next = matrix.monthLabels[i + 1];
    if (i === 0 && next && next.weekIndex - current.weekIndex < 3) {
      continue;
    }
    const prev = result[result.length - 1];
    if (prev && current.weekIndex - prev.weekIndex < 3) {
      continue;
    }
    result.push(current);
  }
  return result;
}

const ActivityHeatmapSvg: React.FC<{
  matrix: ActivityHeatmapMatrix;
  hoveredCell: HeatmapCell | null;
  onHoverCell: (cell: HeatmapCell | null) => void;
}> = ({ matrix, hoveredCell, onHoverCell }) => {
  const width = HEATMAP_LEFT_OFFSET + matrix.weeks.length * HEATMAP_STEP + 2;
  const height = HEATMAP_TOP_OFFSET + 7 * HEATMAP_STEP + 2;
  const visibleMonths = useMemo(() => getVisibleMonthLabels(matrix), [matrix]);
  const weekdayRows = useMemo(
    () =>
      [1, 3, 5].map((rowIndex) => ({
        rowIndex,
        label: formatWeekdayLabel(matrix.weeks[0]?.[rowIndex]?.date),
      })),
    [matrix.weeks]
  );

  return (
    <div className="ui-chart-card" data-testid="usage-insights-heatmap-card">
      <div className="ui-card-header">
        <h3 className="ui-card-title">53-week token activity</h3>
        <span className="ui-hover-pill" data-testid="usage-insights-heatmap-tooltip">
          {hoveredCell
            ? `${hoveredCell.date} · ${formatCompactTokens(hoveredCell.totalTokens)} tokens · ${formatUsdCost(hoveredCell.estimatedCostUsd)}`
            : matrix.peakDay
              ? `Peak ${matrix.peakDay.date} · ${formatCompactTokens(matrix.peakDay.totalTokens)} tokens`
              : 'Hover a day cell to inspect'}
        </span>
      </div>

      <div className="ui-heatmap-wrap">
        <svg
          className="ui-heatmap-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="53-week local token activity heatmap"
          data-testid="usage-insights-heatmap-svg"
          onMouseLeave={() => onHoverCell(null)}
        >
          {visibleMonths.map((m) => (
            <text
              key={`${m.label}-${m.weekIndex}`}
              x={HEATMAP_LEFT_OFFSET + m.weekIndex * HEATMAP_STEP}
              y={11}
              className="ui-heatmap-month-text"
            >
              {m.label}
            </text>
          ))}
          {weekdayRows.map((row) =>
            row.label ? (
              <text
                key={row.rowIndex}
                x={0}
                y={HEATMAP_TOP_OFFSET + row.rowIndex * HEATMAP_STEP + HEATMAP_CELL_SIZE - 2}
                className="ui-heatmap-weekday-text"
              >
                {row.label}
              </text>
            ) : null
          )}
          {matrix.cells.map((cell) => (
            <rect
              key={cell.date}
              x={HEATMAP_LEFT_OFFSET + cell.weekIndex * HEATMAP_STEP}
              y={HEATMAP_TOP_OFFSET + cell.dayOfWeek * HEATMAP_STEP}
              width={HEATMAP_CELL_SIZE}
              height={HEATMAP_CELL_SIZE}
              rx={2}
              ry={2}
              className="ui-heatmap-cell"
              data-level={cell.level}
              data-active={hoveredCell?.date === cell.date ? 'true' : undefined}
              data-date={cell.date}
              onMouseEnter={() => onHoverCell(cell)}
            >
              <title>{`${cell.date}: ${formatCompactTokens(cell.totalTokens)} tokens (${formatUsdCost(cell.estimatedCostUsd)})`}</title>
            </rect>
          ))}
        </svg>
      </div>

      <div className="ui-heatmap-footer">
        <span className="ui-heatmap-summary">
          <span className="ui-chart-meta__strong">{formatCompactTokens(matrix.totalTokens)}</span>
          <span>tokens ·</span>
          <span className="ui-chart-meta__strong">{matrix.activeDays}</span>
          <span>active days · Streak</span>
          <span className="ui-chart-meta__strong">{matrix.currentStreakDays}d</span>
          <span>(best {matrix.longestStreakDays}d)</span>
        </span>
        <span className="ui-heatmap-legend" aria-label="Intensity scale">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((lvl) => (
            <span key={lvl} className="ui-heatmap-swatch" data-level={lvl} aria-hidden="true" />
          ))}
          <span>More</span>
        </span>
      </div>
    </div>
  );
};

const StackedModelChartSvg: React.FC<{
  series: StackedModelSeries;
  hoveredWeek: StackedModelWeek | null;
  onHoverWeek: (week: StackedModelWeek | null) => void;
}> = ({ series, hoveredWeek, onHoverWeek }) => {
  const plotW = STACKED_VIEW_W - STACKED_LEFT_OFFSET;
  const barStep = plotW / Math.max(1, series.weeks.length);
  const barWidth = Math.max(6, Math.floor(barStep - 5));
  const maxVal = Math.max(1, series.maxWeekTokens);

  return (
    <div className="ui-chart-card" data-testid="usage-insights-stacked-card">
      <div className="ui-card-header">
        <h3 className="ui-card-title">26-week model usage</h3>
        {series.models.length > 0 ? (
          <div className="ui-series-legend" data-testid="usage-insights-model-legend">
            {series.models.map((item) => (
              <span key={item.model} className="ui-series-legend__item">
                <span className="ui-series-dot" data-slot={item.colorSlot} aria-hidden="true" />
                <span>{item.model}</span>
                <span className="ui-chart-meta__strong">{item.sharePct}%</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="ui-heatmap-wrap">
        <svg
          className="ui-stacked-svg"
          viewBox={`0 0 ${STACKED_VIEW_W} ${STACKED_VIEW_H}`}
          role="img"
          aria-label="26-week stacked model token usage chart"
          data-testid="usage-insights-stacked-svg"
          onMouseLeave={() => onHoverWeek(null)}
        >
          {[0.25, 0.5, 0.75, 1].map((ratio) => (
            <line
              key={ratio}
              x1={STACKED_LEFT_OFFSET}
              x2={STACKED_VIEW_W}
              y1={STACKED_PLOT_BOTTOM - ratio * STACKED_PLOT_H}
              y2={STACKED_PLOT_BOTTOM - ratio * STACKED_PLOT_H}
              className="ui-stacked-gridline"
            />
          ))}
          {[0, 0.5, 1].map((ratio) => (
            <text
              key={`y-${ratio}`}
              x={STACKED_LEFT_OFFSET - 6}
              y={STACKED_PLOT_BOTTOM - ratio * STACKED_PLOT_H + 3}
              textAnchor="end"
              className="ui-stacked-axis-label"
            >
              {series.maxWeekTokens > 0 && ratio > 0
                ? formatCompactTokens(series.maxWeekTokens * ratio)
                : '0'}
            </text>
          ))}
          <line
            x1={STACKED_LEFT_OFFSET}
            x2={STACKED_VIEW_W}
            y1={STACKED_PLOT_BOTTOM}
            y2={STACKED_PLOT_BOTTOM}
            className="ui-stacked-baseline"
          />
          {series.weeks.map((week, idx) => {
            const x = STACKED_LEFT_OFFSET + idx * barStep + (barStep - barWidth) / 2;
            const centerX = x + barWidth / 2;
            let currentBottom = STACKED_PLOT_BOTTOM;
            const showTick = idx % 6 === 0 || idx === series.weeks.length - 1;
            return (
              <g key={week.weekStart} onMouseEnter={() => onHoverWeek(week)}>
                <rect x={x} y={STACKED_PLOT_TOP} width={barWidth} height={STACKED_PLOT_H} fill="transparent" />
                <line
                  x1={centerX}
                  x2={centerX}
                  y1={STACKED_PLOT_BOTTOM}
                  y2={STACKED_PLOT_BOTTOM + 3}
                  className="ui-stacked-tick"
                />
                {week.segments.map((seg) => {
                  const segH = Math.max(2, (seg.tokens / maxVal) * STACKED_PLOT_H);
                  const y = Math.max(STACKED_PLOT_TOP, currentBottom - segH);
                  const actualH = Math.max(0, currentBottom - y);
                  currentBottom = y;
                  return (
                    <rect
                      key={`${week.weekStart}-${seg.model}`}
                      x={x}
                      y={y}
                      width={barWidth}
                      height={actualH}
                      rx={1.5}
                      className="ui-stacked-bar"
                      data-slot={seg.colorSlot}
                    >
                      <title>{`${week.weekLabel} · ${seg.model}: ${formatCompactTokens(seg.tokens)} (${seg.sharePct}%)`}</title>
                    </rect>
                  );
                })}
                {showTick ? (
                  <text x={centerX} y={STACKED_VIEW_H - 6} textAnchor="middle" className="ui-stacked-axis-label">
                    {week.weekLabel}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="ui-stacked-footer">
        <span>Weekly mix across top models</span>
        <span className="ui-chart-meta__strong" data-testid="usage-insights-stacked-tooltip">
          {hoveredWeek
            ? `${hoveredWeek.weekLabel}: ${formatCompactTokens(hoveredWeek.totalTokens)} tokens`
            : `${formatCompactTokens(series.totalTokens)} total tokens`}
        </span>
      </div>
    </div>
  );
};

export const UsageInsightsMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const quotasSlice = useModHostSlice('quotas');
  const contextSlice = useModHostSlice('context');
  const sessionSlice = useModHostSlice('session');
  const threadsSlice = useModHostSlice('threads');

  const [activeTabRaw, setActiveTabRaw] = useExtensionSharedState<string>(
    ACTIVE_TAB_SHARED_KEY,
    'overview'
  );
  const activeTab: UsageInsightsTabId =
    activeTabRaw === 'heatmap-models' || activeTabRaw === 'quotas-cache' ? activeTabRaw : 'overview';

  const [report, setReport] = useState<QuotaConsumptionReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);
  const [hoveredWeek, setHoveredWeek] = useState<StackedModelWeek | null>(null);
  const [pillPopoverOpen, setPillPopoverOpen] = useState(false);

  const cacheTtlSeconds =
    typeof config?.cacheTtlSeconds === 'number' && Number.isFinite(config.cacheTtlSeconds)
      ? Math.max(30, Math.round(config.cacheTtlSeconds))
      : DEFAULT_PROMPT_CACHE_TTL_SECONDS;
  const ctxWarnPct =
    typeof config?.warnThresholdPct === 'number' && Number.isFinite(config.warnThresholdPct)
      ? Math.max(50, Math.min(95, Math.round(config.warnThresholdPct)))
      : 75;

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getQuotaConsumptionReport({ period: 'all' });
      setReport(next);
    } catch (err) {
      console.warn('[UsageInsightsMod] Failed to load usage consumption report:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (
      slot === 'titlebar.pill' ||
      region === 'status-bar' ||
      region === 'sidebar' ||
      slot === 'sidebar.mod-dock'
    ) {
      return;
    }
    void loadReport();
  }, [loadReport, region, slot]);

  useEffect(() => {
    const tick = () => {
      if (!isWindowVisiblyActive()) return;
      setNowMs(Date.now());
    };
    const interval = window.setInterval(tick, 1000);
    const unsubResume = subscribeWindowResume(tick);
    return () => {
      window.clearInterval(interval);
      unsubResume();
    };
  }, []);

  const activeThread = useMemo(
    () =>
      threadsSlice.find((th) => th.id === sessionSlice.activeThreadId) ??
      threadsSlice.find((th) => th.isActive) ??
      null,
    [sessionSlice.activeThreadId, threadsSlice]
  );

  const occupancyPct = useMemo(() => {
    if (typeof activeThread?.contextPct === 'number' && Number.isFinite(activeThread.contextPct)) {
      return Math.max(0, Math.min(100, Math.round(activeThread.contextPct)));
    }
    return Math.max(0, Math.min(100, Math.round(contextSlice.occupancyPct)));
  }, [activeThread?.contextPct, contextSlice.occupancyPct]);

  const savedPct = Math.max(0, Math.min(100, Math.round(contextSlice.savedPct)));
  const headroomPct = Math.max(0, 100 - occupancyPct);
  const lastTurnAtMs = activeThread?.updatedAtMs ?? contextSlice.updatedAtMs ?? sessionSlice.startedAtMs;

  const cacheCountdown = useMemo(
    () => computePromptCacheCountdown(lastTurnAtMs, { nowMs, ttlSeconds: cacheTtlSeconds }),
    [cacheTtlSeconds, lastTurnAtMs, nowMs]
  );

  const heatmap = useMemo(() => buildActivityHeatmap(report, { nowMs }), [nowMs, report]);
  const stackedSeries = useMemo(() => buildStackedModelChart(report, { nowMs }), [nowMs, report]);
  const paceQuotas = useMemo(
    () => buildPaceTickedQuotas(quotasSlice.providers, { nowMs }),
    [nowMs, quotasSlice.providers]
  );
  const leaderboard = useMemo(() => buildModelLeaderboard(report, { nowMs }), [nowMs, report]);

  const combinedTone: ModTone = useMemo(() => {
    if (occupancyPct >= 90) return 'danger';
    if (occupancyPct > ctxWarnPct || cacheCountdown.tone === 'warn') return 'warn';
    if (cacheCountdown.expired && occupancyPct > 0) return 'warn';
    return 'ok';
  }, [cacheCountdown.expired, cacheCountdown.tone, ctxWarnPct, occupancyPct]);

  const handleClearAndRecap = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(MOD_INSERT_PROMPT_EVENT, {
          detail: {
            text: '/compact',
            submit: true,
            source: 'usage-insights',
            sourceModId: 'usage-insights',
          },
        })
      );
    }
    setPillPopoverOpen(false);
  }, []);

  const handleOpenDashboard = useCallback(() => {
    setPillPopoverOpen(false);
    if (onOpenInDock) {
      onOpenInDock();
      return;
    }
    dispatchModIntent(
      { type: 'mod.openDock', modId: 'usage-insights', region: 'right-dock' },
      { explicitUserGesture: true, sourceModId: 'usage-insights', onLegacyAction: onAction }
    );
  }, [onAction, onOpenInDock]);

  // 1. Compact `titlebar.pill` mode
  if (slot === 'titlebar.pill') {
    return (
      <div className="usage-insights ui-titlebar-wrap" data-testid="usage-insights-titlebar-pill">
        <button
          type="button"
          className="ui-titlebar-pill"
          data-tone={combinedTone}
          aria-expanded={pillPopoverOpen}
          data-testid="usage-insights-pill-trigger"
          onClick={() => setPillPopoverOpen((open) => !open)}
          title={`Context ${occupancyPct}% · Prompt cache exp. ${cacheCountdown.label}`}
        >
          <span className="ui-titlebar-pill__dot" aria-hidden="true" />
          <span>{`ctx ${occupancyPct}% · exp. ${cacheCountdown.compactLabel}`}</span>
        </button>

        {pillPopoverOpen ? (
          <div
            className="ui-titlebar-popover"
            role="dialog"
            aria-label="Cache Radar quick actions"
            data-testid="usage-insights-pill-popover"
          >
            <div className="ui-compact-card__row">
              <span className="ui-compact-card__title">Cache Radar</span>
              <span className="ui-cache-ttl" data-tone={cacheCountdown.tone}>
                exp. {cacheCountdown.label}
              </span>
            </div>
            <div className="ui-kpi-grid">
              <div className="ui-kpi-card ui-kpi-card--compact">
                <span className="ui-kpi-card__label">Context</span>
                <span className="ui-kpi-card__value">{occupancyPct}%</span>
              </div>
              <div className="ui-kpi-card ui-kpi-card--compact">
                <span className="ui-kpi-card__label">Saved</span>
                <span className="ui-kpi-card__value">{savedPct}%</span>
              </div>
            </div>
            <div className="ui-compact-card__row">
              <button
                type="button"
                className="ui-btn ui-btn--primary"
                data-testid="usage-insights-pill-recap-btn"
                onClick={handleClearAndRecap}
              >
                <Minimize2 size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>Recap</span>
              </button>
              <button
                type="button"
                className="ui-btn"
                data-testid="usage-insights-pill-open-btn"
                onClick={handleOpenDashboard}
              >
                <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>Open Dashboard</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // 2. Compact `status-bar` mode
  if (region === 'status-bar') {
    return (
      <button
        type="button"
        className="usage-insights ui-compact-strip"
        data-tone={combinedTone}
        data-testid="usage-insights-status-bar"
        onClick={handleOpenDashboard}
        title="Open Usage Insights & Cache Radar dashboard"
      >
        <span className="ui-titlebar-pill__dot" aria-hidden="true" />
        <span>{`ctx ${occupancyPct}% · exp. ${cacheCountdown.compactLabel}`}</span>
      </button>
    );
  }

  // 3. Compact `sidebar` / `sidebar.mod-dock` mode
  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section
        className="usage-insights ui-compact-card"
        aria-label="Usage Insights & Cache Radar"
        data-testid="usage-insights-sidebar"
      >
        <div className="ui-compact-card__row">
          <span className="ui-compact-card__title">Usage &amp; Cache</span>
          <span className="ui-cache-ttl" data-tone={cacheCountdown.tone}>
            exp. {cacheCountdown.label}
          </span>
        </div>
        <div className="ui-kpi-grid">
          <div className="ui-kpi-card ui-kpi-card--compact">
            <span className="ui-kpi-card__label">Context</span>
            <span className="ui-kpi-card__value">{occupancyPct}%</span>
          </div>
          <div className="ui-kpi-card ui-kpi-card--compact">
            <span className="ui-kpi-card__label">Cache TTL</span>
            <span className="ui-kpi-card__value ui-cache-ttl" data-tone={cacheCountdown.tone}>
              {cacheCountdown.compactLabel}
            </span>
          </div>
        </div>
        <div className="ui-compact-card__row">
          <button
            type="button"
            className="ui-btn ui-btn--primary"
            data-testid="usage-insights-sidebar-recap-btn"
            onClick={handleClearAndRecap}
          >
            <Minimize2 size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>Recap</span>
          </button>
          <button
            type="button"
            className="ui-btn"
            data-testid="usage-insights-sidebar-open-btn"
            onClick={handleOpenDashboard}
          >
            <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>Open</span>
          </button>
        </div>
      </section>
    );
  }

  // 4. Full Dock / Overlay Dashboard (`right-dock`, `bottom-drawer`, dialog overlay)
  const kpiStrip = (
    <div className="ui-kpi-strip" data-testid="usage-insights-cache-radar">
      <div className="ui-kpi-card">
        <span className="ui-kpi-card__label">53w tokens</span>
        <span className="ui-kpi-card__value">{formatCompactTokens(heatmap.totalTokens)}</span>
        <span className="ui-kpi-card__sub">
          {formatUsdCost(report?.summary.estimatedCostUsd ?? heatmap.totalCostUsd)} est. spend
        </span>
      </div>
      <div className="ui-kpi-card">
        <span className="ui-kpi-card__label">Cache saved</span>
        <span className="ui-kpi-card__value" data-testid="usage-insights-saved-pct">
          {savedPct}%
        </span>
        <span className="ui-kpi-card__sub">
          {formatCompactTokens(contextSlice.savedTokens)} saved
        </span>
      </div>
      <div className="ui-kpi-card">
        <span className="ui-kpi-card__label">Context used</span>
        <span className="ui-kpi-card__value" data-testid="usage-insights-ctx-pct">
          {occupancyPct}%
        </span>
        <span className="ui-kpi-card__sub">
          {headroomPct}% headroom
        </span>
      </div>
      <div className="ui-kpi-card">
        <span className="ui-kpi-card__label">Cache TTL</span>
        <span
          className="ui-kpi-card__value ui-cache-ttl"
          data-tone={cacheCountdown.tone}
          data-testid="usage-insights-cache-exp"
        >
          {cacheCountdown.label}
        </span>
        <span className="ui-kpi-card__sub">
          {cacheCountdown.expired ? 'Cold prompt cache' : `${cacheTtlSeconds}s warm window`}
        </span>
      </div>
    </div>
  );

  const cacheTtlBarPct = Math.round(cacheCountdown.remainingRatio * 100);

  const quotasCard = (
    <div className="ui-panel-card">
      <div className="ui-card-header">
        <h3 className="ui-card-title">Pace-ticked quotas</h3>
      </div>

      {paceQuotas.length === 0 ? (
        <InstrumentEmpty
          icon={<Clock size={14} strokeWidth={1.5} />}
          title="No active provider quotas"
          hint="Quota pace ticks appear automatically once a provider reports reset windows."
        />
      ) : (
        <div className="ui-quota-list" data-testid="usage-insights-quotas-list">
          {paceQuotas.map((q) => (
            <div key={q.provider} className="ui-quota-item" data-testid={`usage-quota-${q.provider}`}>
              <div className="ui-quota-item__head">
                <span className="ui-quota-item__name">{q.label}</span>
                <span className="ui-quota-item__meta">
                  <span className="ui-pace-badge" data-pace={q.paceStatus}>{q.paceStatus}</span>
                  <span>{q.usedPct}%</span>
                  {q.resetLabel ? <span>· {q.resetLabel}</span> : null}
                </span>
              </div>
              <div
                className="ui-quota-track"
                role="progressbar"
                aria-label={`${q.label} quota used`}
                aria-valuenow={q.usedPct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="ui-quota-fill"
                  data-tone={q.tone}
                  style={{ width: `${Math.max(2, q.usedPct)}%` }}
                />
                <span
                  className="ui-quota-pace-tick"
                  style={{ left: `${q.elapsedWindowPct}%` }}
                  title={`Elapsed window: ${q.elapsedWindowPct}%`}
                  aria-hidden="true"
                />
              </div>
            </div>
          ))}

          <div className="ui-quota-divider" aria-hidden="true" />

          <div className="ui-quota-item">
            <div className="ui-quota-item__head">
              <span className="ui-quota-item__name">Cache TTL</span>
              <span className="ui-quota-item__meta ui-cache-ttl" data-tone={cacheCountdown.tone}>
                {cacheCountdown.label}
              </span>
            </div>
            <div
              className="ui-quota-track"
              role="progressbar"
              aria-label="Prompt cache TTL remaining"
              aria-valuenow={cacheTtlBarPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="ui-quota-fill"
                data-tone={cacheCountdown.tone === 'ok' ? 'muted' : cacheCountdown.tone}
                style={{ width: `${Math.max(cacheTtlBarPct > 0 ? 2 : 0, cacheTtlBarPct)}%` }}
              />
            </div>
          </div>
        </div>
      )}

      <p className="ui-quota-caption">Vertical tick marks expected pace</p>
    </div>
  );

  const leaderboardCard = (
    <div className="ui-panel-card">
      <div className="ui-card-header">
        <h3 className="ui-card-title">Model cost &amp; delta leaderboard</h3>
      </div>

      {leaderboard.length === 0 ? (
        <InstrumentEmpty
          icon={<Sparkles size={14} strokeWidth={1.5} />}
          title="No model telemetry yet"
          hint="Run turns across your workspace to populate local model spend and week-over-week deltas."
        />
      ) : (
        <div data-testid="usage-insights-leaderboard">
          {leaderboard.slice(0, 8).map((entry) => {
            const deltaDir =
              entry.wowDeltaPct === null
                ? 'flat'
                : entry.wowDeltaPct > 0
                  ? 'up'
                  : entry.wowDeltaPct < 0
                    ? 'down'
                    : 'flat';
            return (
              <InstrumentRow
                key={entry.model}
                leading={<span className="ui-series-dot" data-slot={entry.colorSlot} />}
                primary={entry.model}
                secondary={`${entry.provider} · ${formatCompactTokens(entry.totalTokens)} tokens · ${entry.cacheHitPct}% cache`}
                trailing={
                  <>
                    <span>{formatUsdCost(entry.estimatedCostUsd)}</span>
                    <span className="ui-delta-pill" data-dir={deltaDir}>
                      {formatSignedDelta(entry.wowDeltaPct)}
                    </span>
                  </>
                }
              />
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="usage-insights-dock-root" data-testid="usage-insights-dock">
      <InstrumentShell className="usage-insights" data-testid="usage-insights-dashboard">
        <header className="ui-header">
          <h2 className="ui-header__title">Usage Insights</h2>
          <div className="ui-header__right">
            <span className="ui-header__telemetry" data-tone={combinedTone}>
              {`ctx ${occupancyPct}% · cache ${cacheCountdown.label}`}
            </span>
            <button
              type="button"
              className={`ui-btn ${combinedTone === 'warn' || combinedTone === 'danger' ? 'ui-btn--warn' : 'ui-btn--primary'}`}
              data-testid="usage-insights-clear-recap-btn"
              onClick={handleClearAndRecap}
            >
              <span>Recap</span>
            </button>
            <button
              type="button"
              className="ui-btn ui-btn--icon"
              aria-label="Refresh usage insights"
              disabled={loading}
              onClick={() => void loadReport()}
            >
              <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </header>

        <InstrumentTabs
          tabs={DASHBOARD_TABS}
          activeId={activeTab}
          onChange={(id) => setActiveTabRaw(id)}
          ariaLabel="Usage Insights sections"
          className="ui-tabs"
        />

        <div className="ui-scroll-body">
          {activeTab === 'overview' ? (
            <>
              {kpiStrip}
              <ActivityHeatmapSvg
                matrix={heatmap}
                hoveredCell={hoveredCell}
                onHoverCell={setHoveredCell}
              />
              <div className="ui-lower-split">
                <StackedModelChartSvg
                  series={stackedSeries}
                  hoveredWeek={hoveredWeek}
                  onHoverWeek={setHoveredWeek}
                />
                {quotasCard}
              </div>
              {leaderboardCard}
            </>
          ) : null}

          {activeTab === 'heatmap-models' ? (
            <>
              <ActivityHeatmapSvg
                matrix={heatmap}
                hoveredCell={hoveredCell}
                onHoverCell={setHoveredCell}
              />
              <StackedModelChartSvg
                series={stackedSeries}
                hoveredWeek={hoveredWeek}
                onHoverWeek={setHoveredWeek}
              />
              {leaderboardCard}
            </>
          ) : null}

          {activeTab === 'quotas-cache' ? (
            <>
              {kpiStrip}
              {quotasCard}
            </>
          ) : null}
        </div>
      </InstrumentShell>
    </div>
  );
};

export default UsageInsightsMod;
