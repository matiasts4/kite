import React, { useCallback, useEffect, useState } from 'react';
import { Sparkline } from '../TelemetryGauges';
import { saveModelPricing } from '../../../lib/ipc';
import {
  CONTEXT_OFFLINE_MESSAGE,
  formatContextCategoryLabel,
  formatContextFeatureLabel,
  formatMs,
  formatPercent,
  formatTokenCount,
  formatUsd,
  loadContextMonitor,
  refreshContextMonitor,
  resetContextMonitorStats,
  type ContextMonitorState,
  type ContextMonitorView,
} from '../../../lib/contextMonitor';
import { BrowserEconomicsSection } from './BrowserEconomicsSection';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

export interface ContextTabProps {
  load?: () => Promise<ContextMonitorState>;
  onRefresh?: () => Promise<ContextMonitorState>;
  onReset?: () => Promise<boolean>;
  onSaveModelPricing?: typeof saveModelPricing;
  intervalMs?: number;
}

type PanelState = ContextMonitorState | { status: 'loading' };

function MetricLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="ctx-metric-row">
      <span className="ctx-metric-label">{label}</span>
      <span className="ctx-metric-value">{value}</span>
    </div>
  );
}

function ContextPanel({
  view,
  onSaveModelPricing,
  onAfterSave,
}: {
  view: ContextMonitorView;
  onSaveModelPricing?: typeof saveModelPricing;
  onAfterSave: () => void;
}) {
  const { t } = useMessages(rightDockChromeMessages);
  const grossSaved = Math.max(view.lifetime.grossTokensSaved, view.lifetime.tokensSaved);
  const ccrRetrieved = view.lifetime.ccrRetrievedTokens || view.ccrRetrieveTokens;

  return (
    <div className="ctx-card">
      <div className="ctx-hero">
        <div>
          <div className="ctx-hero-label-row">
            <div className="ctx-section-title">{t('ctxNetSavings')}</div>
            <span className="ctx-badge-net">{t('ctxNetBadge')}</span>
          </div>
          <div className="ctx-hero-value">
            {t('ctxTokensUnit', { count: formatTokenCount(view.lifetime.tokensSaved) })}
          </div>
          <div className="ctx-hero-sub">
            {formatPercent(view.lifetime.savingsPercent)} · {formatUsd(view.lifetime.estimatedUsdSaved)}
            <span className="ctx-hero-sub-hint">
              {view.lifetime.weightedUsdSaved > 0 &&
              Math.abs(view.lifetime.weightedUsdSaved - view.lifetime.estimatedUsdSaved) >= 0.005
                ? t('ctxCacheWeighted', { usd: formatUsd(view.lifetime.weightedUsdSaved) })
                : t('ctxEstimated')}
            </span>
          </div>
          <div className="ctx-hero-breakdown">
            {ccrRetrieved > 0
              ? t('ctxGrossMinusCcr', {
                  gross: formatTokenCount(grossSaved),
                  ccr: formatTokenCount(ccrRetrieved),
                })
              : t('ctxGrossOnly', { gross: formatTokenCount(grossSaved) })}
          </div>
        </div>
        {view.engineVersion ? (
          <div className="ctx-version">kite-ctx v{view.engineVersion}</div>
        ) : null}
      </div>

      <div className="ctx-section">
        <MetricLine label={t('ctxOperations')} value={formatTokenCount(view.lifetime.requests)} />
        <MetricLine
          label={t('ctxQuotaPreserved')}
          value={`${formatPercent(view.quotaPreservation.proEquivalentPct)} · ${formatPercent(view.quotaPreservation.tier5xPct)}`}
        />
      </div>

      <div className="ctx-section ctx-section--divided">
        <div className="ctx-section-title">{t('ctxEngineHealth')}</div>
        <div className="ctx-health-grid">
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('ctxRealCache')}</span>
            <span className="ctx-health-tile-value">
              {formatTokenCount(view.lifetime.cacheHits)} ({formatPercent(view.lifetime.cacheHitRate)})
            </span>
            <span className="ctx-health-tile-sub">{t('ctxReadsPlusCommands')}</span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('ctxKvPrefixHits')}</span>
            <span className="ctx-health-tile-value">{formatTokenCount(view.kvPrefixHits)}</span>
            <span className="ctx-health-tile-sub">
              {t('sessionsCount', { count: formatTokenCount(view.kvSessions) })}
            </span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('ctxCcrFts5')}</span>
            <span className="ctx-health-tile-value">
              {t('ctxEntriesCount', { count: formatTokenCount(view.ccrEntries) })}
            </span>
            <span className="ctx-health-tile-sub">
              {t('ctxQueriesCount', { count: formatTokenCount(view.ccrRetrieveCalls) })}
            </span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">{t('ctxToolCache')}</span>
            <span className="ctx-health-tile-value">
              {t('ctxEntriesCount', { count: formatTokenCount(view.toolCacheEntries) })}
            </span>
            <span className="ctx-health-tile-sub">{t('ctxImmutableGit')}</span>
          </div>
        </div>
      </div>

      <div className="ctx-section ctx-section--divided">
        <div className="ctx-section-title">{t('ctxThisSession')}</div>
        <div className="ctx-session-headline">
          {t('ctxTokensUnit', { count: formatTokenCount(view.session.tokensSaved) })} ·{' '}
          {formatPercent(view.session.savingsPercent)} · {formatUsd(view.session.estimatedUsdSaved)}
        </div>
        <div className="ctx-muted-note">
          {t('ctxSessionOpsCached', {
            ops: formatTokenCount(view.session.requests),
            cached: formatTokenCount(view.session.cacheHits),
          })}
        </div>
      </div>

      {view.sparkline.length > 1 ? (
        <Sparkline values={view.sparkline} color="var(--accent, #5c8fff)" width={340} height={36} />
      ) : null}

      {view.agents.length > 0 ? (
        <div className="ctx-section">
          <div className="ctx-section-title">{t('ctxByAgent')}</div>
          {view.agents.map((row) => (
            <MetricLine
              key={row.agent}
              label={row.agent}
              value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)})`}
            />
          ))}
        </div>
      ) : null}

      {view.models.length > 0 ? (
        <div className="ctx-section">
          <div className="ctx-section-title">{t('ctxByModel')}</div>
          {view.models.map((row) => (
            <MetricLine
              key={row.model}
              label={row.model}
              value={`${formatTokenCount(row.tokensSaved)} · ${formatUsd(row.savingsUsd)}`}
            />
          ))}
        </div>
      ) : null}

      {view.features.length > 0 ? (
        <div className="ctx-section">
          <div className="ctx-section-title">{t('ctxByFeature')}</div>
          {view.features.map((row) => (
            <MetricLine
              key={row.feature}
              label={formatContextFeatureLabel(row.feature)}
              value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)}) · ${row.requests} ops`}
            />
          ))}
        </div>
      ) : null}

      {view.categories.length > 0 ? (
        <div className="ctx-section">
          <div className="ctx-section-title">{t('ctxByChannel')}</div>
          {view.categories.map((row) => (
            <MetricLine
              key={row.category}
              label={formatContextCategoryLabel(row.category)}
              value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)})`}
            />
          ))}
        </div>
      ) : null}

      {view.benchmark && view.benchmark.sessions > 0 ? (
        <div className="ctx-section ctx-section--divided">
          <div className="ctx-section-title">
            {t('ctxEmpiricalSessionHealth', { count: view.benchmark.sessions })}
          </div>
          <div className="ctx-health-grid">
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">{t('ctxPromptCache')}</span>
              <span className="ctx-health-tile-value">
                {formatPercent(view.benchmark.avgCacheHitRate)}
              </span>
              <span className="ctx-health-tile-sub">
                {t('ctxMissesWithCause', {
                  misses: view.benchmark.totalCacheMisses,
                  cause: view.benchmark.topCacheMissCause,
                })}
              </span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">{t('ctxTurnsPer10Ops')}</span>
              <span className="ctx-health-tile-value">
                {view.benchmark.turnsPer10LogicalOps.toFixed(2)}
              </span>
              <span className="ctx-health-tile-sub">
                {t('ctxPackSuffix', {
                  tps: view.benchmark.effectiveTps.toFixed(1),
                  pack: view.benchmark.avgBatchPacking.toFixed(2),
                })}
              </span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">{t('ctxTurn1Context')}</span>
              <span className="ctx-health-tile-value">
                {formatTokenCount(view.benchmark.turn1MedianTokens)}
              </span>
              <span className="ctx-health-tile-sub">
                {formatPercent(view.benchmark.turnsGe150kPct)} &gt;=150k
              </span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">{t('ctxMedia180k')}</span>
              <span className="ctx-health-tile-value">
                {t('ctxTurnsCount', { count: formatTokenCount(view.benchmark.multimodal180kTurns) })}
              </span>
              <span className="ctx-health-tile-sub">
                {view.benchmark.multimodal180kTurns > 0
                  ? t('ctxDelegateQaImages')
                  : t('ctxCleanTextContext')}
              </span>
            </div>
          </div>
          {view.benchmark.multimodal180kTurns > 0 ? (
            <div className="ctx-audit-banner">
              <span>{t('ctxHighContextMediaBanner', { count: view.benchmark.multimodal180kTurns })}</span>
              <code className="ctx-audit-hint">kite ctx benchmark</code>
            </div>
          ) : null}
        </div>
      ) : null}

      {view.audit.totalFiles > 0 ? (
        <div className="ctx-section ctx-section--divided">
          <div className="ctx-section-title">{t('ctxTurn0Audit')}</div>
          <MetricLine
            label={t('ctxTurn0FilesTokens')}
            value={`${formatTokenCount(view.audit.totalFiles)} / ~${formatTokenCount(view.audit.totalTokens)}`}
          />
          {view.audit.wastedTokens > 0 ? (
            <div className="ctx-audit-banner">
              <span>
                {t('ctxTurn0RedundantBanner', {
                  tokens: formatTokenCount(view.audit.wastedTokens),
                  dup: view.audit.duplicateBlocks,
                  stale: view.audit.staleBlocks,
                  large: view.audit.oversizedFiles,
                })}
              </span>
              <code className="ctx-audit-hint">kite ctx audit --fix</code>
            </div>
          ) : (
            <div className="ctx-muted-note">{t('ctxTurn0Clean')}</div>
          )}
          {view.audit.findings.slice(0, 3).map((finding, idx) => (
            <MetricLine
              key={`${finding.kind}:${finding.path}:${idx}`}
              label={`${finding.fixable ? '↳ ' : 'ℹ '}${finding.agent} · ${finding.label}`}
              value={
                finding.fixable
                  ? `~${formatTokenCount(finding.wastedTokens)} (${t('ctxFixableSuffix')})`
                  : `~${formatTokenCount(finding.wastedTokens)} (${
                      finding.kind === 'cross_host_overlap'
                        ? t('ctxSharedSuffix')
                        : t('ctxLargeSuffix')
                    })`
              }
            />
          ))}
        </div>
      ) : null}

      {view.discovery && view.discovery.scannedCommands > 0 ? (
        <div className="ctx-section ctx-section--divided">
          <div className="ctx-section-title">{t('ctxInterceptionAudit')}</div>
          <MetricLine
            label={t('ctxScannedOptimized')}
            value={`${formatTokenCount(view.discovery.scannedCommands)} / ${formatTokenCount(view.discovery.alreadyOptimized)}`}
          />
          {view.discovery.missedCommands > 0 ? (
            <>
              <MetricLine
                label={t('ctxMissedPotentialSavings')}
                value={t('ctxMissedCmdsValue', {
                  tokens: formatTokenCount(view.discovery.estimatedMissedTokens),
                  count: view.discovery.missedCommands,
                })}
              />
              {view.discovery.topCandidates.slice(0, 3).map((cand) => (
                <MetricLine
                  key={cand.command}
                  label={`↳ ${cand.command}`}
                  value={`${cand.count}x · ~${formatTokenCount(cand.estimatedMissedTokens)}`}
                />
              ))}
            </>
          ) : (
            <div className="ctx-muted-note">{t('ctxAllCommandsIntercepted')}</div>
          )}
        </div>
      ) : null}

      <BrowserEconomicsSection
        browserCost={view.browserCost}
        onSaveModelPricing={onSaveModelPricing}
        onAfterSave={onAfterSave}
      />

      <div className="ctx-footer-meta">
        {t('ctxFooterMeta', {
          overhead: formatMs(view.avgOverheadMs),
          ccr: formatTokenCount(view.ccrEntries),
          handoffs: formatTokenCount(view.sharedEntries),
          reads: formatTokenCount(view.readRecords),
        })}
      </div>
    </div>
  );
}

export const ContextTab: React.FC<ContextTabProps> = ({
  load = loadContextMonitor,
  onRefresh,
  onReset = resetContextMonitorStats,
  onSaveModelPricing = saveModelPricing,
  intervalMs = 5000,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  const isCustomLoader = load !== loadContextMonitor;
  const effectiveRefresh = onRefresh ?? (isCustomLoader ? load : refreshContextMonitor);

  const refresh = useCallback(async () => {
    const next = await effectiveRefresh();
    setState(next);
  }, [effectiveRefresh]);

  const handleReset = useCallback(async () => {
    const ok = await onReset();
    if (ok) {
      const next = await load();
      setState(next);
    }
  }, [load, onReset]);

  useEffect(() => {
    let active = true;
    void load().then((next) => {
      if (active) setState(next);
    });
    if (intervalMs <= 0) {
      return () => {
        active = false;
      };
    }
    const timer = window.setInterval(() => {
      void load().then((next) => {
        if (active) setState(next);
      });
    }, intervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [intervalMs, load]);

  return (
    <section aria-label={t('ctxMonitorAria')}>
      <div className="ctx-tab-toolbar">
        <button type="button" onClick={() => void handleReset()} className="ctx-tab-btn">
          {t('reset')}
        </button>
        <button type="button" onClick={() => void refresh()} className="ctx-tab-btn">
          {t('refresh')}
        </button>
      </div>
      {state.status === 'loading' ? (
        <div role="status" className="ctx-card ctx-card--muted">
          {t('ctxReadingMetrics')}
        </div>
      ) : null}
      {state.status === 'offline' ? (
        <div role="status" className="ctx-card ctx-card--muted">
          {state.message || CONTEXT_OFFLINE_MESSAGE}
        </div>
      ) : null}
      {state.status === 'online' ? (
        <ContextPanel
          view={state.view}
          onSaveModelPricing={onSaveModelPricing}
          onAfterSave={() => void refresh()}
        />
      ) : null}
    </section>
  );
};
