import React from 'react';
import { formatMs, formatPercent, formatTokenCount } from '../../../lib/contextMonitor';
import {
  formatBytesCompact,
  formatUptimeCompact,
  type ContextV1EngineView,
} from '../../../lib/contextMonitorV1';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

interface ContextV1EngineTabProps {
  v1: ContextV1EngineView | undefined;
}

function MetricLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="ctx-metric-row">
      <span className="ctx-metric-label">{label}</span>
      <span className="ctx-metric-value">{value}</span>
    </div>
  );
}

export const ContextV1EngineTab: React.FC<ContextV1EngineTabProps> = ({ v1 }) => {
  const { t } = useMessages(rightDockChromeMessages);

  if (!v1) {
    return (
      <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-engine">
        <div className="ctx-muted-note">{t('ctxV1Unavailable')}</div>
      </div>
    );
  }

  const { daemon, storage, graph, speculative, kvPlane } = v1;

  const daemonStatusValue = daemon.online
    ? t('ctxV1DaemonOnlineVal', {
        uptime: formatUptimeCompact(daemon.uptimeSecs),
        reqs: formatTokenCount(daemon.requestsServed),
      })
    : t('ctxV1Standby');

  const daemonSub = daemon.online
    ? t('ctxV1DaemonWarmSub', {
        roots: formatTokenCount(daemon.watchedRoots),
        files: formatTokenCount(daemon.cachedFiles),
      })
    : t('ctxV1DaemonStandbySub');

  const storageValue = storage.splitActive
    ? `${formatBytesCompact(storage.ctxDbBytes)} / ${formatBytesCompact(storage.memoryDbBytes)}`
    : formatBytesCompact(storage.ctxDbBytes);

  const storageSub = storage.splitActive
    ? t('ctxV1StorageSplitSub')
    : t('ctxV1StorageSingleSub');

  const hermeticTotal = speculative.hermeticHits + speculative.hermeticMisses;
  const hermeticValue =
    hermeticTotal > 0
      ? `${formatPercent(speculative.hermeticHitRatePct)} (${formatTokenCount(speculative.hermeticHits)}/${formatTokenCount(hermeticTotal)})`
      : t('ctxV1PersistedOnly', { count: formatTokenCount(speculative.hermeticPersistedEntries) });

  const swarmTotal = kvPlane.swarmTurn1Hits + kvPlane.swarmTurn1Misses;
  const swarmValue =
    swarmTotal > 0
      ? `${formatPercent(kvPlane.swarmAvgTurn1HitPct)} (${formatTokenCount(kvPlane.swarmTurn1Hits)}/${formatTokenCount(swarmTotal)})`
      : t('ctxV1SwarmIdle');

  return (
    <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-engine">
      {/* 1. Resident Daemon & Split DB */}
      <div className="ctx-section" data-testid="ctx-v1-daemon-storage">
        <div className="ctx-section-title">{t('ctxV1DaemonStorageTitle')}</div>
        <div className="ctx-health-grid">
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('ctxV1DaemonLabel')}</span>
            <span className="ctx-health-tile-value">{daemonStatusValue}</span>
            <span className="ctx-health-tile-sub">{daemonSub}</span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('ctxV1StorageLabel')}</span>
            <span className="ctx-health-tile-value">{storageValue}</span>
            <span className="ctx-health-tile-sub">{storageSub}</span>
          </div>
        </div>
      </div>

      {/* 2. Native Semantic Graph & Epistemic Memory */}
      <div className="ctx-section ctx-section--divided" data-testid="ctx-v1-graph-epistemic">
        <div className="ctx-section-title">{t('ctxV1GraphEpistemicTitle')}</div>
        <MetricLine
          label={t('ctxV1GraphRepos')}
          value={t('ctxV1GraphReposVal', {
            loaded: formatTokenCount(graph.reposLoaded),
            snapshots: formatTokenCount(graph.snapshotsOnDisk),
            updates: formatTokenCount(graph.incrementalUpdates),
          })}
        />
        <MetricLine
          label={t('ctxV1GraphIndex')}
          value={t('ctxV1GraphIndexVal', {
            files: formatTokenCount(graph.filesIndexed),
            symbols: formatTokenCount(graph.symbolsIndexed),
            edges: formatTokenCount(graph.edgesIndexed),
          })}
        />
        <MetricLine
          label={t('ctxV1GraphFootprint')}
          value={t('ctxV1GraphFootprintVal', {
            disk: formatBytesCompact(graph.diskBytes),
            ram: formatBytesCompact(graph.ramBytes),
          })}
        />
        <MetricLine
          label={t('ctxV1EpistemicLedger')}
          value={t('ctxV1EpistemicLedgerVal', {
            symbols: formatTokenCount(graph.epistemicTrackedSymbols),
            sessions: formatTokenCount(graph.epistemicSessions),
          })}
        />
      </div>

      {/* 3. Hermetic Check Cache, Shadow Verify & Swarm Singleflight */}
      <div className="ctx-section ctx-section--divided" data-testid="ctx-v1-speculative">
        <div className="ctx-section-title">{t('ctxV1SpeculativeTitle')}</div>
        <MetricLine label={t('ctxV1HermeticCache')} value={hermeticValue} />
        <MetricLine
          label={t('ctxV1ShadowVerify')}
          value={
            speculative.shadowEnabled
              ? t('ctxV1ShadowVal', {
                  done: formatTokenCount(speculative.shadowCompleted),
                  writes: formatTokenCount(speculative.shadowCacheWrites),
                  diags: formatTokenCount(speculative.shadowDiagnosticsDelivered),
                })
              : t('ctxV1Disabled')
          }
        />
        <MetricLine
          label={t('ctxV1Singleflight')}
          value={t('ctxV1SingleflightVal', {
            coalesced: formatTokenCount(speculative.singleflightCoalesced),
            runs: formatTokenCount(speculative.singleflightExecutions),
            saved: formatMs(speculative.singleflightWaitMsSaved),
          })}
        />
      </div>

      {/* 4. KV-Plane, Free-Ride & Loopback Wire Proxy */}
      <div className="ctx-section ctx-section--divided" data-testid="ctx-v1-kv-plane">
        <div className="ctx-section-title">{t('ctxV1KvPlaneTitle')}</div>
        <MetricLine label={t('ctxV1SwarmPrefix')} value={swarmValue} />
        <MetricLine
          label={t('ctxV1FreeRide')}
          value={t('ctxV1FreeRideVal', {
            freeRide: formatTokenCount(kvPlane.freeRideFolds),
            total: formatTokenCount(kvPlane.totalFolds),
            repay: formatTokenCount(kvPlane.compRepayTokens),
          })}
        />
        <MetricLine
          label={t('ctxV1WireProxy')}
          value={
            kvPlane.wireProxyLoopbackReady
              ? t('ctxV1WireProxyReadyVal', {
                  providers: formatTokenCount(kvPlane.wireProxyProviders),
                })
              : t('ctxV1Disabled')
          }
        />
      </div>
    </div>
  );
};
