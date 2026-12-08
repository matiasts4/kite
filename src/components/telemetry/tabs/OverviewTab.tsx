import React from 'react';
import {
  type SystemMetricsSnapshot,
  formatBytes,
} from '../../../lib/systemMetrics';
import { type RuntimeTransportMetrics } from '../../../lib/ipc/chat';
import { formatPercent, formatTokenCount } from '../../../lib/contextMonitor';
import { Sparkline } from '../TelemetryGauges';
import {
  ActivityPulseIcon,
  ArrowRightIcon,
  HardDriveIcon,
} from '../../titlebar/TopbarPopoverIcons';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

export interface OverviewTabProps {
  snapshot: SystemMetricsSnapshot;
  appCpuHistory: number[];
  cpuColor: string;
  diskColor: string;
  uiFps: number;
  contextSummary?: {
    tokensSaved: number;
    savingsPercent: number;
    requests: number;
    wastedTurn0Tokens?: number;
  } | null;
  transportMetrics?: RuntimeTransportMetrics | null;
  onSelectTab: (tab: 'cpu' | 'disk' | 'context') => void;
}

export const OverviewTab: React.FC<OverviewTabProps> = React.memo(({
  snapshot,
  appCpuHistory,
  cpuColor,
  diskColor,
  uiFps,
  contextSummary,
  transportMetrics,
  onSelectTab,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const activeMuxDaemons = transportMetrics?.activeMuxDaemons ?? 0;
  const muxSessionsTotal =
    (transportMetrics?.agyAcp?.sessions ?? 0) +
    (transportMetrics?.opencode?.leases ?? 0) +
    (transportMetrics?.grok?.sessions ?? 0);
  const pooledStdioServers = transportMetrics?.mcpHub?.pooledStdioServers ?? 0;
  const mcpHttpRunning = Boolean(transportMetrics?.mcpHub?.httpRunning);
  const mcpPort = transportMetrics?.mcpHub?.port ?? null;
  const mcpRequestCount = transportMetrics?.mcpHub?.requestCount ?? 0;
  const fastLaneSessions = transportMetrics?.activeFastLaneSessions ?? 0;
  const fastLaneEnabled = Boolean(transportMetrics?.settings?.fastLaneEnabled);
  const heavyActive = transportMetrics?.governor?.heavyActive ?? 0;
  const heavyLimit = transportMetrics?.governor?.heavyLimit ?? 0;
  const heavyQueued = transportMetrics?.governor?.heavyQueued ?? 0;

  return (
    <>
      {/* OVERVIEW GRID: CPU & Disk Instrument Cards */}
      <div className="tm-bento-grid">
        {/* CPU Card */}
        <button
          type="button"
          className="tm-bento-card"
          onClick={() => onSelectTab('cpu')}
        >
          <div className="tm-bento-card__head">
            <span className="tm-hero-kicker">{t('processorCpuTitle')}</span>
            <span style={{ color: cpuColor }}>
              <ActivityPulseIcon size={13} />
            </span>
          </div>
          <div className="tm-bento-card__body">
            <div>
              <div className="tm-bento-card__val">
                {snapshot.cpu.appUsagePercent.toFixed(1)}%
              </div>
              <div className="tm-bento-card__sub">
                {t('appSystemCpuSub', { pct: snapshot.cpu.systemUsagePercent.toFixed(1) })}
              </div>
            </div>
            <Sparkline values={appCpuHistory} maxVal={100} color={cpuColor} width={66} height={24} />
          </div>
          <div className="tp-meter">
            <div
              className="tp-meter__fill"
              style={{
                width: `${Math.max(3, Math.min(100, snapshot.cpu.systemUsagePercent))}%`,
                backgroundColor: cpuColor,
              }}
            />
          </div>
        </button>

        {/* Disk Card */}
        <button
          type="button"
          className="tm-bento-card"
          onClick={() => onSelectTab('disk')}
        >
          <div className="tm-bento-card__head">
            <span className="tm-hero-kicker">{t('diskMountTitle', { mount: snapshot.disk.mountPoint })}</span>
            <span style={{ color: diskColor }}>
              <HardDriveIcon size={13} />
            </span>
          </div>
          <div>
            <div className="tm-bento-card__val">
              {t('diskFreeVal', { val: formatBytes(snapshot.disk.availableBytes, 0) })}
            </div>
            <div className="tm-bento-card__sub">
              {t('diskUsedOfTotal', {
                pct: snapshot.disk.usagePercent,
                total: formatBytes(snapshot.disk.totalBytes, 0),
              })}
            </div>
          </div>
          <div className="tp-meter">
            <div
              className="tp-meter__fill"
              style={{
                width: `${Math.max(3, Math.min(100, snapshot.disk.usagePercent))}%`,
                backgroundColor: diskColor,
              }}
            />
          </div>
        </button>
      </div>

      {/* RUNTIME & UI DIAGNOSTICS STRIP */}
      <div className="tm-diag-strip">
        <div className="tm-diag-cell">
          <div className="tm-diag-cell__label">{t('ptyTerminalsLabel')}</div>
          <div className="tm-diag-cell__val">
            {t('countActive', { count: snapshot.runtime.activeTerminals })}
          </div>
        </div>
        <div className="tm-diag-cell">
          <div className="tm-diag-cell__label">{t('aiAgentsLabel')}</div>
          <div className="tm-diag-cell__val tm-diag-cell__val--accent">
            {formatBytes(snapshot.memory.appAgentsBytes ?? snapshot.memory.appTerminalsBytes)}
          </div>
        </div>
        <div className="tm-diag-cell">
          <div className="tm-diag-cell__label">{t('mcpServersLabel')}</div>
          <div className="tm-diag-cell__val tm-diag-cell__val--violet">
            {snapshot.memory.appMcpsBytes ? formatBytes(snapshot.memory.appMcpsBytes) : '0 B'}
          </div>
        </div>
        <div className="tm-diag-cell">
          <div className="tm-diag-cell__label">{t('uiFrameRateLabel')}</div>
          <div className="tm-diag-cell__val tm-diag-cell__val--success">{uiFps} FPS</div>
        </div>
      </div>

      {/* RUNTIME TRANSPORT & GOVERNOR SUMMARY */}
      <section aria-label={t('transportArchitecture')} className="ctx-card">
        <div className="tp-eyebrow">{t('transportArchitecture')}</div>
        <div className="ctx-health-grid">
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('multiplexedDaemons')}</span>
            <span className="ctx-health-tile-value">{activeMuxDaemons}</span>
            <span className="ctx-health-tile-sub">
              {t('muxSessionsCount', { count: muxSessionsTotal })}
            </span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('mcpPool')}</span>
            <span className="ctx-health-tile-value">
              {t('mcpServersHttpState', {
                count: pooledStdioServers,
                state: mcpHttpRunning ? t('stateActive') : t('stateIdle'),
              })}
            </span>
            <span className="ctx-health-tile-sub">
              {mcpPort != null
                ? t('mcpPortRequests', { port: mcpPort, count: mcpRequestCount })
                : t('mcpRequestsOnly', { count: mcpRequestCount })}
            </span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('fastLane')}</span>
            <span className="ctx-health-tile-value">
              {t('sessionsCount', { count: fastLaneSessions })}
            </span>
            <span className="ctx-health-tile-sub">
              {fastLaneEnabled ? t('enabledApiGo') : t('standbyIdle')}
            </span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('heavyConcurrency')}</span>
            <span className="ctx-health-tile-value">
              {heavyActive}/{heavyLimit}
            </span>
            <span className="ctx-health-tile-sub">
              {heavyQueued > 0
                ? t('queuedCount', { count: heavyQueued })
                : t('noQueuedProcesses')}
            </span>
          </div>
        </div>
      </section>

      {/* CONTEXT ENGINE SUMMARY SHORTCUT */}
      <button
        type="button"
        className="tm-nav-row"
        onClick={() => onSelectTab('context')}
      >
        <span className="tm-spec-label">
          {t('contextEngineColon')}{' '}
          <strong className="tm-hero-sub--accent">
            {contextSummary && contextSummary.requests > 0
              ? t('tokensSavedSummary', {
                  tokens: formatTokenCount(contextSummary.tokensSaved),
                  pct: formatPercent(contextSummary.savingsPercent),
                })
              : t('noActivityYet')}
          </strong>
          {(contextSummary?.wastedTurn0Tokens ?? 0) > 0 ? (
            <span className="ctx-overview-turn0">
              {t('turn0RedundantHint', {
                tokens: formatTokenCount(contextSummary?.wastedTurn0Tokens ?? 0),
              })}
            </span>
          ) : null}
        </span>
        <span className="tm-nav-row__cta">
          <span>{t('byFeature')}</span>
          <ArrowRightIcon size={12} />
        </span>
      </button>
    </>
  );
});
