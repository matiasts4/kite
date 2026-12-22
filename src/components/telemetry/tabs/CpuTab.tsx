import React from 'react';
import { type SystemMetricsSnapshot, formatUptime } from '../../../lib/systemMetrics';
import { CircularGauge, Sparkline } from '../TelemetryGauges';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

export interface CpuTabProps {
  snapshot: SystemMetricsSnapshot;
  sysCpuHistory: number[];
  appCpuHistory?: number[];
  cpuColor: string;
  uiFps: number;
  refreshIntervalMs?: number;
}

export const CpuTab: React.FC<CpuTabProps> = React.memo(({
  snapshot,
  sysCpuHistory,
  cpuColor,
  uiFps,
  refreshIntervalMs,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const appPct = snapshot.cpu.appUsagePercent;
  const sysPct = snapshot.cpu.systemUsagePercent;
  const hasHistory = sysCpuHistory.length >= 2;
  const sysAvg = hasHistory
    ? Math.round(sysCpuHistory.reduce((acc, v) => acc + v, 0) / sysCpuHistory.length)
    : Math.round(sysPct);
  const sysPeak = hasHistory
    ? Math.round(Math.max(...sysCpuHistory, sysPct))
    : Math.round(sysPct);
  const appShareOfSys =
    sysPct > 0 ? Math.min(100, Math.round((appPct / sysPct) * 100)) : 0;
  const workspaceCount = snapshot.runtime.workspaces?.length ?? 0;

  return (
    <>
      <div className="tm-hero-card">
        <div className="tm-hero-top">
          <div className="tm-hero-left">
            <CircularGauge
              percentage={sysPct}
              size={58}
              strokeWidth={4.5}
              color={cpuColor}
              label={`${Math.round(sysPct)}%`}
              caption={t('tabCpu')}
            />
            <div>
              <div className="tm-hero-kicker">{t('processorLoadCpu')}</div>
              <div className="tm-hero-value">
                {t('appCpuValue', { pct: appPct.toFixed(1) })}
              </div>
              <div className="tm-hero-sub">
                {t('systemTotalThreads', {
                  pct: sysPct.toFixed(1),
                  cores: snapshot.cpu.logicalCores,
                })}
              </div>
            </div>
          </div>
          <div className="tm-hero-spark">
            <Sparkline
              values={sysCpuHistory}
              maxVal={100}
              color={cpuColor}
              width={116}
              height={32}
              label="System CPU utilization trend"
            />
            <div className="tm-trend-stats" data-testid="cpu-trend-stats">
              <span>
                {t('trendNow')} <strong>{Math.round(sysPct)}%</strong>
              </span>
              <span>
                Avg <strong>{sysAvg}%</strong>
              </span>
              <span>
                {t('trendPeak')} <strong>{sysPeak}%</strong>
              </span>
            </div>
          </div>
        </div>

        <div className="tm-dual-bars" data-testid="cpu-dual-bars">
          <div className="tm-bar-row">
            <div className="tm-bar-row__head">
              <span className="tm-bar-row__label">App CPU Share</span>
              <span className="tm-bar-row__val">
                {appPct.toFixed(1)}%
                {sysPct > 0 ? ` (${appShareOfSys}% of active)` : ''}
              </span>
            </div>
            <div className="tp-meter">
              <div
                className="tp-meter__fill"
                style={{
                  width: `${Math.max(2, Math.min(100, appPct))}%`,
                  backgroundColor: 'var(--accent)',
                }}
              />
            </div>
          </div>

          <div className="tm-bar-row">
            <div className="tm-bar-row__head">
              <span className="tm-bar-row__label">Total System CPU</span>
              <span className="tm-bar-row__val">{sysPct.toFixed(1)}%</span>
            </div>
            <div className="tp-meter">
              <div
                className="tp-meter__fill"
                style={{
                  width: `${Math.max(2, Math.min(100, sysPct))}%`,
                  backgroundColor: cpuColor,
                }}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="tm-kpi-tiles" data-testid="cpu-kpi-tiles">
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">App CPU</span>
          <strong className="tm-kpi-tile__val tm-diag-cell__val--accent">
            {appPct.toFixed(1)}%
          </strong>
        </div>
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">System CPU</span>
          <strong className="tm-kpi-tile__val">{sysPct.toFixed(1)}%</strong>
        </div>
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">Logical Cores</span>
          <strong className="tm-kpi-tile__val">{snapshot.cpu.logicalCores} threads</strong>
        </div>
        <div className="tm-kpi-tile">
          <span className="tm-kpi-tile__label">UI FPS · IPC</span>
          <strong className="tm-kpi-tile__val tm-diag-cell__val--success">
            {uiFps} FPS · {snapshot.ipcLatencyMs} ms
          </strong>
        </div>
      </div>

      <div className="tm-spec-sheet">
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('archModelColon')}</span>
          <span className="tm-spec-val" title={snapshot.cpu.model}>
            {snapshot.cpu.model}
          </span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('kiteProcessTreeColon')}</span>
          <span className="tm-spec-val">
            {t('processesWithPid', {
              count: snapshot.runtime.processCount,
              pid: snapshot.pid,
            })}
          </span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('conptyAgentSessionsColon')}</span>
          <span className="tm-spec-val">
            {t('countActive', { count: snapshot.runtime.activeTerminals })}
          </span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">Workspaces</span>
          <span className="tm-spec-val">{workspaceCount}</span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">{t('uiRenderIpcLatencyColon')}</span>
          <span className="tm-spec-val">
            {uiFps} FPS · {snapshot.ipcLatencyMs} ms
          </span>
        </div>
        <div className="tm-spec-row">
          <span className="tm-spec-label">Session Uptime · Cadence</span>
          <span className="tm-spec-val">
            {formatUptime(snapshot.uptimeSeconds)}
            {refreshIntervalMs ? ` · ${refreshIntervalMs / 1000}s` : ''}
          </span>
        </div>
      </div>
    </>
  );
});
