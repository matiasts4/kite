import React from 'react';
import { type SystemMetricsSnapshot } from '../../../lib/systemMetrics';
import { CircularGauge, Sparkline } from '../TelemetryGauges';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

export interface CpuTabProps {
  snapshot: SystemMetricsSnapshot;
  sysCpuHistory: number[];
  cpuColor: string;
  uiFps: number;
}

export const CpuTab: React.FC<CpuTabProps> = React.memo(({
  snapshot,
  sysCpuHistory,
  cpuColor,
  uiFps,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  return (
    <div className="tm-hero-card">
      <div className="tm-hero-top">
        <div className="tm-hero-left">
          <CircularGauge
            percentage={snapshot.cpu.systemUsagePercent}
            color={cpuColor}
            label={`${Math.round(snapshot.cpu.systemUsagePercent)}%`}
          />
          <div>
            <div className="tm-hero-kicker">{t('processorLoadCpu')}</div>
            <div className="tm-hero-value">
              {t('appCpuValue', { pct: snapshot.cpu.appUsagePercent.toFixed(1) })}
            </div>
            <div className="tm-hero-sub">
              {t('systemTotalThreads', {
                pct: snapshot.cpu.systemUsagePercent.toFixed(1),
                cores: snapshot.cpu.logicalCores,
              })}
            </div>
          </div>
        </div>
        <Sparkline values={sysCpuHistory} maxVal={100} color={cpuColor} width={114} height={36} />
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
          <span className="tm-spec-label">{t('uiRenderIpcLatencyColon')}</span>
          <span className="tm-spec-val">
            {uiFps} FPS · {snapshot.ipcLatencyMs} ms
          </span>
        </div>
      </div>
    </div>
  );
});
