import React, { useMemo, useState } from 'react';
import type { QuotaConsumptionReport, UsagePeriod } from '../../../../lib/ipc/usage';
import type { ProviderQuotaStatus } from '../../../../lib/quota/types';
import { BrandLogo } from '../../agents/engineMetadata';
import { useMessages } from '../../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../../lib/i18n/messages/ticketsPromptsWorkspaces';
import {
  compactTokenLabel,
  formatDateKey,
  formatDurationMs,
  formatPct,
  getPastDate,
  providerDisplayLabel,
  usageIntensity,
} from './usageFormat';

export interface UsageOverviewTabProps {
  report: QuotaConsumptionReport;
  period: UsagePeriod;
  liveQuotas: Record<string, ProviderQuotaStatus>;
  onSelectProviderFilter?: (provider: string) => void;
}

type DailyChartMode = 'origin' | 'provider';

function formatEfficiencyAlertMetric(kind: string, metric: string | number): string {
  if (typeof metric === 'string') return metric;
  if (!Number.isFinite(metric)) return '0';
  if (kind === 'low_cache_hit') return formatPct(metric);
  if (kind === 'subagent_cold_churn') return `${metric.toFixed(1)} t/th`;
  if (kind === 'high_effort_autonomous') return `${Math.round(metric)}`;
  return String(metric);
}

function resolveProviderSeriesClass(provider: string): string {
  switch (provider) {
    case 'claude':
      return 'usage-dash__seg--claude';
    case 'antigravity':
      return 'usage-dash__seg--antigravity';
    case 'codex':
      return 'usage-dash__seg--codex';
    case 'gemini':
      return 'usage-dash__seg--gemini';
    case 'opencode':
      return 'usage-dash__seg--opencode';
    case 'cursor':
      return 'usage-dash__seg--cursor';
    case 'grok':
      return 'usage-dash__seg--grok';
    case 'droid':
      return 'usage-dash__seg--droid';
    default:
      return 'usage-dash__seg--other';
  }
}

export const UsageOverviewTab: React.FC<UsageOverviewTabProps> = ({
  report,
  period,
  liveQuotas,
  onSelectProviderFilter,
}) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [chartMode, setChartMode] = useState<DailyChartMode>('origin');
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);

  const { summary, providers, days, heatmapDays } = report;

  const dayMap = useMemo(() => {
    const map = new Map<string, (typeof days)[number]>();
    for (const d of days) {
      map.set(d.day, d);
    }
    return map;
  }, [days]);

  const chartDays = useMemo(() => {
    const span = period === 'today' ? 1 : period === '7d' ? 7 : 30;
    if (period === 'all' && days.length > 30) {
      return days.slice(-30);
    }
    return Array.from({ length: span }, (_, idx) => {
      const dayKey = formatDateKey(getPastDate(span - 1 - idx));
      const found = dayMap.get(dayKey);
      return (
        found ?? {
          day: dayKey,
          totalTokens: 0,
          manualTokens: 0,
          autonomousTokens: 0,
          quotaDeltaPct: 0,
          turnCount: 0,
          byProvider: {},
        }
      );
    });
  }, [days, dayMap, period]);

  const peakChartDay = useMemo(
    () => Math.max(1, ...chartDays.map((d) => d.totalTokens)),
    [chartDays]
  );

  const activeDayEntry = useMemo(() => {
    if (hoveredDay) {
      return chartDays.find((d) => d.day === hoveredDay) ?? null;
    }
    if (summary.peakDay) {
      return (
        chartDays.find((d) => d.day === summary.peakDay?.day) ??
        chartDays[chartDays.length - 1] ??
        null
      );
    }
    return null;
  }, [chartDays, hoveredDay, summary.peakDay]);

  const heatmapMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of heatmapDays) {
      map.set(entry.day, entry.totalTokens);
    }
    return map;
  }, [heatmapDays]);

  const maxHeatVal = useMemo(
    () => Math.max(0, ...Array.from(heatmapMap.values())),
    [heatmapMap]
  );

  const heatmapCols = useMemo(() => {
    const offset = 175 + new Date().getDay();
    return Array.from({ length: 26 }, (_, colIdx) =>
      Array.from({ length: 7 }, (_, rowIdx) => {
        const daysAgo = offset - (colIdx * 7 + rowIdx);
        if (daysAgo < 0) return null;
        const dayStr = formatDateKey(getPastDate(daysAgo));
        return {
          day: dayStr,
          total: heatmapMap.get(dayStr) ?? 0,
        };
      })
    );
  }, [heatmapMap]);

  const chartProviders = useMemo(() => {
    const set = new Set<string>();
    for (const p of providers) set.add(p.provider);
    return Array.from(set);
  }, [providers]);

  const hasAnyTokens = summary.totalTokens > 0;

  return (
    <div className="usage-dash__tab-stack" data-testid="usage-tab-overview">
      {/* 4 Primary KPI Tiles */}
      <div className="usage-dash__tiles">
        <div className="usage-dash__tile">
          <span className="usage-dash__tile-label">{t('usageTileTotalBurn')}</span>
          <span className="usage-dash__tile-value" data-testid="usage-kpi-total">
            {compactTokenLabel(summary.totalTokens)}
          </span>
          <span className="usage-dash__tile-detail">
            {summary.totalQuotaDeltaPct > 0
              ? t('usageTileQuotaDetail', {
                  pct: formatPct(summary.totalQuotaDeltaPct),
                  turns: summary.turnCount,
                })
              : t('usageTileTurnsOnly', {
                  turns: summary.turnCount,
                  threads: summary.threadCount,
                })}
          </span>
        </div>

        <div className="usage-dash__tile">
          <span className="usage-dash__tile-label">{t('usageTileAutonomous')}</span>
          <span className="usage-dash__tile-value" data-testid="usage-kpi-autonomous">
            {formatPct(summary.autonomousSharePct)}
          </span>
          <span className="usage-dash__tile-detail">
            {t('usageTileAutonomousDetail', {
              auto: compactTokenLabel(summary.autonomousTokens),
              manual: compactTokenLabel(summary.manualTokens),
            })}
          </span>
        </div>

        <div className="usage-dash__tile">
          <span className="usage-dash__tile-label">{t('usageTilePeakDay')}</span>
          <span className="usage-dash__tile-value" data-testid="usage-kpi-peak">
            {summary.peakDay ? compactTokenLabel(summary.peakDay.totalTokens) : '0'}
          </span>
          <span className="usage-dash__tile-detail">
            {summary.peakDay
              ? t('usageTilePeakDetail', {
                  day: summary.peakDay.day,
                  turns: summary.peakDay.turnCount,
                })
              : t('usageNoUsageYet')}
          </span>
        </div>

        <div className="usage-dash__tile">
          <span className="usage-dash__tile-label">{t('usageTileDuration')}</span>
          <span className="usage-dash__tile-value" data-testid="usage-kpi-duration">
            {formatDurationMs(summary.totalDurationMs)}
          </span>
          <span className="usage-dash__tile-detail">
            {t('usageTileDurationDetail', {
              threads: summary.threadCount,
              days: summary.activeDays,
            })}
          </span>
        </div>
      </div>

      {/* Cache & Efficiency Strip */}
      {(typeof summary.cacheHitPct === 'number' ||
        typeof summary.effectiveTokens === 'number' ||
        typeof summary.subagentAvgTurnsPerThread === 'number' ||
        typeof summary.avgFreshTokensPerTurn === 'number' ||
        typeof summary.highEffortSharePct === 'number') && (
        <section className="usage-dash__card" data-testid="usage-efficiency-strip">
          <h2>
            {t('usageEfficiencyTitle')} <span>{t('usageEfficiencySub')}</span>
          </h2>
          <div className="usage-dash__providers-grid">
            {typeof summary.cacheHitPct === 'number' && (
              <div className="usage-dash__tile">
                <span className="usage-dash__tile-label">{t('usageEfficiencyCacheHit')}</span>
                <span className="usage-dash__provider-share">
                  {formatPct(summary.cacheHitPct)}
                </span>
              </div>
            )}
            {typeof summary.effectiveTokens === 'number' && (
              <div className="usage-dash__tile">
                <span className="usage-dash__tile-label">{t('usageEfficiencyEffectiveTokens')}</span>
                <span className="usage-dash__provider-share">
                  {compactTokenLabel(summary.effectiveTokens)}
                </span>
              </div>
            )}
            {typeof summary.subagentAvgTurnsPerThread === 'number' && (
              <div className="usage-dash__tile">
                <span className="usage-dash__tile-label">{t('usageEfficiencySubagentReuse')}</span>
                <span className="usage-dash__provider-share">
                  {summary.subagentAvgTurnsPerThread.toFixed(1)}
                </span>
              </div>
            )}
            {typeof summary.avgFreshTokensPerTurn === 'number' && (
              <div className="usage-dash__tile">
                <span className="usage-dash__tile-label">{t('usageEfficiencyAvgFresh')}</span>
                <span className="usage-dash__provider-share">
                  {compactTokenLabel(summary.avgFreshTokensPerTurn)}
                </span>
              </div>
            )}
            {typeof summary.highEffortSharePct === 'number' && (
              <div className="usage-dash__tile">
                <span className="usage-dash__tile-label">{t('usageEfficiencyHighEffort')}</span>
                <span className="usage-dash__provider-share">
                  {formatPct(summary.highEffortSharePct)}
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Efficiency Alerts */}
      {report.efficiencyAlerts && report.efficiencyAlerts.length > 0 && (
        <section className="usage-dash__card" data-testid="usage-efficiency-alerts">
          <h2>{t('usageEfficiencyAlertsTitle')}</h2>
          <div className="usage-dash__split-legend">
            {report.efficiencyAlerts.map((alert, idx) => (
              <div key={`${alert.kind}-${idx}`} className="usage-dash__legend-item">
                <span
                  className={`usage-dash__chip ${
                    alert.severity === 'warning'
                      ? 'usage-dash__chip--warn'
                      : 'usage-dash__chip--muted'
                  }`}
                >
                  {formatEfficiencyAlertMetric(alert.kind, alert.metric)}
                </span>
                <span>{alert.detail}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Autonomous vs Manual Split Bar */}
      <section className="usage-dash__card">
        <div className="usage-dash__card-head">
          <h2>
            {t('usageSplitTitle')} <span>{t('usageSplitSubtitle')}</span>
          </h2>
        </div>

        <div className="usage-dash__split-bar" role="img" aria-label={t('usageSplitTitle')}>
          <div
            className="usage-dash__split-seg usage-dash__split-seg--auto"
            style={{ width: `${hasAnyTokens ? summary.autonomousSharePct : 0}%` }}
          />
          <div
            className="usage-dash__split-seg usage-dash__split-seg--manual"
            style={{ width: `${hasAnyTokens ? summary.manualSharePct : 0}%` }}
          />
        </div>

        <div className="usage-dash__split-legend">
          <span className="usage-dash__legend-item">
            <i className="usage-dash__legend-dot usage-dash__split-seg--auto" />
            {t('usageAutonomousLabel')}: <strong>{compactTokenLabel(summary.autonomousTokens)}</strong> (
            {formatPct(summary.autonomousSharePct)})
          </span>
          <span className="usage-dash__legend-item">
            <i className="usage-dash__legend-dot usage-dash__split-seg--manual" />
            {t('usageManualLabel')}: <strong>{compactTokenLabel(summary.manualTokens)}</strong> (
            {formatPct(summary.manualSharePct)})
          </span>
        </div>
      </section>

      {/* Daily Stacked Consumption Chart */}
      <section className="usage-dash__card">
        <div className="usage-dash__card-head">
          <h2>
            {t('usageDailyBreakdownTitle')}{' '}
            <span>
              {activeDayEntry && activeDayEntry.totalTokens > 0
                ? `${t('usageDayDetailSummary', {
                    day: activeDayEntry.day,
                    tokens: compactTokenLabel(activeDayEntry.totalTokens),
                    turns: activeDayEntry.turnCount,
                    auto: compactTokenLabel(activeDayEntry.autonomousTokens),
                    manual: compactTokenLabel(activeDayEntry.manualTokens),
                  })}${
                    activeDayEntry.quotaDeltaPct > 0
                      ? t('usageDayQuotaSuffix', { pct: formatPct(activeDayEntry.quotaDeltaPct) })
                      : ''
                  }`
                : t('usageDailyEmpty')}
            </span>
          </h2>

          <div className="usage-dash__seg-toggle" role="group" aria-label={t('usageDailyBreakdownTitle')}>
            <button
              type="button"
              className={`usage-dash__seg-btn${chartMode === 'origin' ? ' usage-dash__seg-btn--active' : ''}`}
              onClick={() => setChartMode('origin')}
            >
              {t('usageDailyModeOrigin')}
            </button>
            <button
              type="button"
              className={`usage-dash__seg-btn${chartMode === 'provider' ? ' usage-dash__seg-btn--active' : ''}`}
              onClick={() => setChartMode('provider')}
            >
              {t('usageDailyModeProvider')}
            </button>
          </div>
        </div>

        <div className="usage-dash__chart-wrap">
          <div className="usage-dash__chart" role="img" aria-label={t('usageChartAria')}>
            {chartDays.map((d) => {
              const isSelected = activeDayEntry?.day === d.day;
              const providerSegments =
                chartMode === 'provider'
                  ? Object.entries(d.byProvider)
                      .filter(([, v]) => v > 0)
                      .sort((a, b) => b[1] - a[1])
                  : [];

              return (
                <div
                  key={d.day}
                  className={`usage-dash__bar${isSelected ? ' usage-dash__bar--active' : ''}`}
                  onMouseEnter={() => setHoveredDay(d.day)}
                  onMouseLeave={() => setHoveredDay(null)}
                  title={t('usageDayTokensTitle', {
                    day: d.day,
                    tokens: compactTokenLabel(d.totalTokens),
                  })}
                >
                  {chartMode === 'origin' ? (
                    <>
                      {d.manualTokens > 0 && (
                        <i
                          className="usage-dash__bar-seg usage-dash__split-seg--manual"
                          style={{ height: `${(d.manualTokens / peakChartDay) * 100}%` }}
                        />
                      )}
                      {d.autonomousTokens > 0 && (
                        <i
                          className="usage-dash__bar-seg usage-dash__split-seg--auto"
                          style={{ height: `${(d.autonomousTokens / peakChartDay) * 100}%` }}
                        />
                      )}
                    </>
                  ) : (
                    providerSegments.map(([prov, val]) => (
                      <i
                        key={prov}
                        className={`usage-dash__bar-seg ${resolveProviderSeriesClass(prov)}`}
                        style={{ height: `${(val / peakChartDay) * 100}%` }}
                      />
                    ))
                  )}
                </div>
              );
            })}
          </div>

          <div className="usage-dash__chart-meta">
            <span>{chartDays[0]?.day ?? '—'}</span>
            <span className="usage-dash__chart-max">
              {t('usagePeakLabel', { value: compactTokenLabel(peakChartDay) })}
            </span>
            <span>{chartDays[chartDays.length - 1]?.day ?? '—'}</span>
          </div>

          {chartMode === 'provider' && chartProviders.length > 0 && (
            <div className="usage-dash__legend">
              {chartProviders.map((prov) => (
                <span key={prov} className="usage-dash__legend-item">
                  <i className={`usage-dash__legend-dot ${resolveProviderSeriesClass(prov)}`} />
                  {providerDisplayLabel(prov)}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Provider Share & Live Quota Strip */}
      {providers.length > 0 && (
        <section className="usage-dash__card">
          <h2>
            {t('usageByProviderTitle')} <span>{t('usageByProviderSub')}</span>
          </h2>
          <div className="usage-dash__providers-grid">
            {providers.map((entry) => {
              const live = liveQuotas[entry.provider];
              const liveRemaining =
                live && live.isAvailable && live.windows && live.windows.length > 0
                  ? Math.round(live.primaryRemainingPercent)
                  : null;
              return (
                <button
                  key={entry.provider}
                  type="button"
                  className="usage-dash__provider-pill-card"
                  onClick={() => onSelectProviderFilter?.(entry.provider)}
                >
                  <div className="usage-dash__provider-head">
                    <span className="usage-dash__provider-id">
                      <BrandLogo engine={entry.provider} size={15} />
                      <span>{providerDisplayLabel(entry.provider)}</span>
                    </span>
                    <span className="usage-dash__provider-share">{formatPct(entry.sharePct)}</span>
                  </div>
                  <div className="usage-dash__agent-track">
                    <i
                      className={`usage-dash__agent-fill ${resolveProviderSeriesClass(entry.provider)}`}
                      style={{ width: `${Math.min(100, entry.sharePct)}%` }}
                    />
                  </div>
                  <div className="usage-dash__provider-foot">
                    <span>{compactTokenLabel(entry.totalTokens)}</span>
                    <span className="usage-dash__provider-badges">
                      {entry.quotaDeltaPct > 0 && (
                        <span className="usage-dash__chip usage-dash__chip--accent">
                          {t('usageQuotaBurnChip', { pct: formatPct(entry.quotaDeltaPct) })}
                        </span>
                      )}
                      {liveRemaining !== null && (
                        <span className="usage-dash__chip">
                          {t('usageRemainingLive', { pct: liveRemaining })}
                        </span>
                      )}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* 26 Weeks Activity Heatmap */}
      <section className="usage-dash__card">
        <h2>
          {t('usageDailyActivity')} <span>{t('usageLast26Weeks')}</span>
        </h2>
        <div className="usage-dash__heatmap-wrap">
          <div className="usage-dash__heatmap" role="img" aria-label={t('usageHeatmapAria')}>
            {heatmapCols.map((col, colIdx) => (
              <div key={colIdx} className="usage-dash__heat-col">
                {col.map((cell, rowIdx) =>
                  cell === null ? (
                    <i key={rowIdx} className="usage-dash__heat-cell usage-dash__heat-cell--void" />
                  ) : (
                    <i
                      key={cell.day}
                      className={`usage-dash__heat-cell usage-dash__heat-cell--${usageIntensity(
                        cell.total,
                        maxHeatVal
                      )}`}
                      title={t('usageDayTokensTitle', {
                        day: cell.day,
                        tokens: compactTokenLabel(cell.total),
                      })}
                    />
                  )
                )}
              </div>
            ))}
          </div>

          <div aria-hidden="true" className="usage-dash__heat-legend">
            {t('usageLegendLess')}
            {[0, 1, 2, 3, 4].map((lvl) => (
              <i key={lvl} className={`usage-dash__heat-cell usage-dash__heat-cell--${lvl}`} />
            ))}
            {t('usageLegendMore')}
          </div>
        </div>
      </section>
    </div>
  );
};
