import React from 'react';
import { CircularGauge } from '../TelemetryGauges';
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
  engineVersion?: string | null;
}

function SheetMetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="tm-spec-row">
      <span className="tm-spec-label ctx-metric-label">{label}</span>
      <span className="tm-spec-val ctx-metric-value">{value}</span>
    </div>
  );
}

export const ContextV1EngineTab: React.FC<ContextV1EngineTabProps> = ({ v1, engineVersion }) => {
  const { t } = useMessages(rightDockChromeMessages);

  if (!v1) {
    return (
      <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-engine">
        <div className="ctx-sheet-card">
          <div className="ctx-muted-note">{t('ctxV1Unavailable')}</div>
        </div>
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

  const totalDbBytes = Math.max(0, storage.ctxDbBytes + storage.memoryDbBytes);
  const ctxDbPct =
    totalDbBytes > 0 ? Math.max(4, Math.min(96, Math.round((storage.ctxDbBytes / totalDbBytes) * 100))) : 50;
  const memDbPct = storage.splitActive ? Math.max(4, 100 - ctxDbPct) : 0;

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

  const gaugePct = daemon.online ? 100 : storage.splitActive ? 38 : 12;
  const gaugeColor = daemon.online ? 'var(--status-running)' : 'var(--accent)';
  const gaugeLabel = daemon.online ? 'LIVE' : 'IDLE';
  const versionCaption = engineVersion ? `v${engineVersion}` : 'v1.0';

  return (
    <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-engine">
      {/* 1. Resident Daemon & Split Storage Hero Card */}
      <div className="tm-hero-card" data-testid="ctx-v1-daemon-storage">
        <div className="tm-hero-top">
          <div className="tm-hero-left">
            <CircularGauge
              percentage={gaugePct}
              size={56}
              strokeWidth={4.5}
              color={gaugeColor}
              label={gaugeLabel}
              caption={versionCaption}
            />
            <div className="ctx-hero-main">
              <div className="ctx-hero-label-row">
                <span className="tm-hero-kicker">{t('ctxV1DaemonStorageTitle')}</span>
                <span
                  className={`tm-status-pill ${
                    daemon.online ? 'tm-status-pill--healthy' : ''
                  }`}
                >
                  {daemon.online ? t('ctxV1DaemonPillLive') : t('ctxV1DaemonPillStandby')}
                </span>
              </div>
              <div className="tm-hero-value ctx-hero-value--compact">{daemonStatusValue}</div>
              <div className="tm-hero-sub">{daemonSub}</div>
            </div>
          </div>
        </div>

        <div className="tm-kpi-tiles">
          <div className="tm-kpi-tile">
            <span className="tm-kpi-tile__label">{t('ctxV1DaemonLabel')}</span>
            <strong
              className={`tm-kpi-tile__val ${
                daemon.online ? 'tm-diag-cell__val--success' : ''
              }`}
            >
              {daemon.online ? t('ctxV1DaemonPillLive') : t('ctxV1Standby')}
            </strong>
            <span className="ctx-health-tile-sub">
              {daemon.online && daemon.pid ? `PID ${daemon.pid}` : daemonSub}
            </span>
          </div>
          <div className="tm-kpi-tile">
            <span className="tm-kpi-tile__label">{t('ctxV1StorageLabel')}</span>
            <strong className="tm-kpi-tile__val tm-diag-cell__val--accent">{storageValue}</strong>
            <span className="ctx-health-tile-sub">{storageSub}</span>
          </div>
        </div>

        {totalDbBytes > 0 ? (
          <div className="ctx-storage-bar-wrap">
            <div className="tm-alloc-bar tm-alloc-bar--thin">
              <div
                className="tm-alloc-seg tm-alloc-seg--core"
                style={{ width: `${ctxDbPct}%` }}
              />
              {storage.splitActive && memDbPct > 0 ? (
                <div
                  className="tm-alloc-seg tm-alloc-seg--mcps"
                  style={{ width: `${memDbPct}%` }}
                />
              ) : null}
            </div>
            <div className="tm-meter-markers">
              <span>ctx.db {formatBytesCompact(storage.ctxDbBytes)}</span>
              <span>
                {storage.splitActive
                  ? `memory.db ${formatBytesCompact(storage.memoryDbBytes)}`
                  : storageSub}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {/* 2. Native Semantic Graph & Epistemic Memory */}
      <div className="ctx-sheet-card" data-testid="ctx-v1-graph-epistemic">
        <div className="ctx-sheet-card__head">
          <span className="ctx-section-title">{t('ctxV1GraphEpistemicTitle')}</span>
        </div>
        <div className="tm-kpi-tiles">
          <div className="tm-kpi-tile">
            <span className="tm-kpi-tile__label">{t('ctxV1GraphFootprint')}</span>
            <strong className="tm-kpi-tile__val">
              {formatBytesCompact(graph.diskBytes)}
            </strong>
            <span className="ctx-health-tile-sub">
              {formatBytesCompact(graph.ramBytes)} RAM
            </span>
          </div>
          <div className="tm-kpi-tile">
            <span className="tm-kpi-tile__label">{t('ctxV1EpistemicLedger')}</span>
            <strong className="tm-kpi-tile__val tm-diag-cell__val--violet">
              {formatTokenCount(graph.epistemicTrackedSymbols)}
            </strong>
            <span className="ctx-health-tile-sub">
              {t('sessionsCount', { count: formatTokenCount(graph.epistemicSessions) })}
            </span>
          </div>
        </div>
        <div className="tm-spec-sheet">
          <SheetMetricRow
            label={t('ctxV1GraphRepos')}
            value={t('ctxV1GraphReposVal', {
              loaded: formatTokenCount(graph.reposLoaded),
              snapshots: formatTokenCount(graph.snapshotsOnDisk),
              updates: formatTokenCount(graph.incrementalUpdates),
            })}
          />
          <SheetMetricRow
            label={t('ctxV1GraphIndex')}
            value={t('ctxV1GraphIndexVal', {
              files: formatTokenCount(graph.filesIndexed),
              symbols: formatTokenCount(graph.symbolsIndexed),
              edges: formatTokenCount(graph.edgesIndexed),
            })}
          />
          <SheetMetricRow
            label={t('ctxV1GraphFootprint')}
            value={t('ctxV1GraphFootprintVal', {
              disk: formatBytesCompact(graph.diskBytes),
              ram: formatBytesCompact(graph.ramBytes),
            })}
          />
          <SheetMetricRow
            label={t('ctxV1EpistemicLedger')}
            value={t('ctxV1EpistemicLedgerVal', {
              symbols: formatTokenCount(graph.epistemicTrackedSymbols),
              sessions: formatTokenCount(graph.epistemicSessions),
            })}
          />
        </div>
      </div>

      {/* 3. Hermetic Check Cache, Shadow Verify & Swarm Singleflight */}
      <div className="ctx-sheet-card" data-testid="ctx-v1-speculative">
        <div className="ctx-sheet-card__head">
          <span className="ctx-section-title">{t('ctxV1SpeculativeTitle')}</span>
          {hermeticTotal > 0 ? (
            <span className="tm-status-pill tm-status-pill--moderate">
              {formatPercent(speculative.hermeticHitRatePct)}
            </span>
          ) : null}
        </div>
        {hermeticTotal > 0 ? (
          <div className="tp-meter">
            <div
              className="tp-meter__fill"
              style={{
                width: `${Math.max(2, Math.min(100, speculative.hermeticHitRatePct))}%`,
                backgroundColor: 'var(--accent)',
              }}
            />
          </div>
        ) : null}
        <div className="tm-spec-sheet">
          <SheetMetricRow label={t('ctxV1HermeticCache')} value={hermeticValue} />
          <SheetMetricRow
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
          <SheetMetricRow
            label={t('ctxV1Singleflight')}
            value={t('ctxV1SingleflightVal', {
              coalesced: formatTokenCount(speculative.singleflightCoalesced),
              runs: formatTokenCount(speculative.singleflightExecutions),
              saved: formatMs(speculative.singleflightWaitMsSaved),
            })}
          />
        </div>
      </div>

      {/* 4. KV-Plane, Free-Ride & Loopback Wire Proxy */}
      <div className="ctx-sheet-card" data-testid="ctx-v1-kv-plane">
        <div className="ctx-sheet-card__head">
          <span className="ctx-section-title">{t('ctxV1KvPlaneTitle')}</span>
          {kvPlane.wireProxyLoopbackReady ? (
            <span className="tm-status-pill tm-status-pill--healthy">127.0.0.1</span>
          ) : null}
        </div>
        {swarmTotal > 0 ? (
          <div className="tp-meter">
            <div
              className="tp-meter__fill"
              style={{
                width: `${Math.max(2, Math.min(100, kvPlane.swarmAvgTurn1HitPct))}%`,
                backgroundColor: 'var(--status-running)',
              }}
            />
          </div>
        ) : null}
        <div className="tm-spec-sheet">
          <SheetMetricRow label={t('ctxV1SwarmPrefix')} value={swarmValue} />
          <SheetMetricRow
            label={t('ctxV1FreeRide')}
            value={t('ctxV1FreeRideVal', {
              freeRide: formatTokenCount(kvPlane.freeRideFolds),
              total: formatTokenCount(kvPlane.totalFolds),
              repay: formatTokenCount(kvPlane.compRepayTokens),
            })}
          />
          <SheetMetricRow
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
    </div>
  );
};
