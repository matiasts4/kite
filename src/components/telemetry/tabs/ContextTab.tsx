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
  const grossSaved = Math.max(view.lifetime.grossTokensSaved, view.lifetime.tokensSaved);
  const ccrRetrieved = view.lifetime.ccrRetrievedTokens || view.ccrRetrieveTokens;

  return (
    <div className="ctx-card">
      <div className="ctx-hero">
        <div>
          <div className="ctx-hero-label-row">
            <div className="ctx-section-title">Net Savings</div>
            <span className="ctx-badge-net">Net</span>
          </div>
          <div className="ctx-hero-value">
            {formatTokenCount(view.lifetime.tokensSaved)} tokens
          </div>
          <div className="ctx-hero-sub">
            {formatPercent(view.lifetime.savingsPercent)} · {formatUsd(view.lifetime.estimatedUsdSaved)}
            <span className="ctx-hero-sub-hint">
              {view.lifetime.weightedUsdSaved > 0 &&
              Math.abs(view.lifetime.weightedUsdSaved - view.lifetime.estimatedUsdSaved) >= 0.005
                ? `(${formatUsd(view.lifetime.weightedUsdSaved)} cache-weighted)`
                : 'Estimated'}
            </span>
          </div>
          <div className="ctx-hero-breakdown">
            {ccrRetrieved > 0
              ? `Gross ${formatTokenCount(grossSaved)} − CCR ${formatTokenCount(ccrRetrieved)}`
              : `Gross ${formatTokenCount(grossSaved)}`}
          </div>
        </div>
        {view.engineVersion ? (
          <div className="ctx-version">kite-ctx v{view.engineVersion}</div>
        ) : null}
      </div>

      <div className="ctx-section">
        <MetricLine label="Operations" value={formatTokenCount(view.lifetime.requests)} />
        <MetricLine
          label="Quota preserved (30d · Pro / 5x)"
          value={`${formatPercent(view.quotaPreservation.proEquivalentPct)} · ${formatPercent(view.quotaPreservation.tier5xPct)}`}
        />
      </div>

      <div className="ctx-section ctx-section--divided">
        <div className="ctx-section-title">Engine Health</div>
        <div className="ctx-health-grid">
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">Real Cache</span>
            <span className="ctx-health-tile-value">
              {formatTokenCount(view.lifetime.cacheHits)} ({formatPercent(view.lifetime.cacheHitRate)})
            </span>
            <span className="ctx-health-tile-sub">Reads + commands</span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">KV Prefix Hits</span>
            <span className="ctx-health-tile-value">{formatTokenCount(view.kvPrefixHits)}</span>
            <span className="ctx-health-tile-sub">{formatTokenCount(view.kvSessions)} sessions</span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">CCR FTS5</span>
            <span className="ctx-health-tile-value">{formatTokenCount(view.ccrEntries)} entries</span>
            <span className="ctx-health-tile-sub">
              {formatTokenCount(view.ccrRetrieveCalls)} queries
            </span>
          </div>
          <div className="ctx-health-tile">
            <span className="ctx-health-tile-label">Tool Cache</span>
            <span className="ctx-health-tile-value">{formatTokenCount(view.toolCacheEntries)} entries</span>
            <span className="ctx-health-tile-sub">immutable git</span>
          </div>
        </div>
      </div>

      <div className="ctx-section ctx-section--divided">
        <div className="ctx-section-title">This Session</div>
        <div className="ctx-session-headline">
          {formatTokenCount(view.session.tokensSaved)} tokens · {formatPercent(view.session.savingsPercent)} ·{' '}
          {formatUsd(view.session.estimatedUsdSaved)}
        </div>
        <div className="ctx-muted-note">
          {formatTokenCount(view.session.requests)} operations · {formatTokenCount(view.session.cacheHits)} cached
        </div>
      </div>

      {view.sparkline.length > 1 ? (
        <Sparkline values={view.sparkline} color="var(--accent, #5c8fff)" width={340} height={36} />
      ) : null}

      {view.agents.length > 0 ? (
        <div className="ctx-section">
          <div className="ctx-section-title">By Agent</div>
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
          <div className="ctx-section-title">By Model</div>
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
          <div className="ctx-section-title">By Feature</div>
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
          <div className="ctx-section-title">By Channel</div>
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
            Empirical Session Health ({view.benchmark.sessions} recent)
          </div>
          <div className="ctx-health-grid">
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Prompt Cache</span>
              <span className="ctx-health-tile-value">
                {formatPercent(view.benchmark.avgCacheHitRate)}
              </span>
              <span className="ctx-health-tile-sub">
                {view.benchmark.totalCacheMisses} misses · {view.benchmark.topCacheMissCause}
              </span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Turns / 10 Ops</span>
              <span className="ctx-health-tile-value">
                {view.benchmark.turnsPer10LogicalOps.toFixed(2)}
              </span>
              <span className="ctx-health-tile-sub">
                {view.benchmark.effectiveTps.toFixed(1)} tok/s · {view.benchmark.avgBatchPacking.toFixed(2)}x pack
              </span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Turn-1 Context</span>
              <span className="ctx-health-tile-value">
                {formatTokenCount(view.benchmark.turn1MedianTokens)}
              </span>
              <span className="ctx-health-tile-sub">
                {formatPercent(view.benchmark.turnsGe150kPct)} &gt;=150k
              </span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Media &gt;=180k</span>
              <span className="ctx-health-tile-value">
                {formatTokenCount(view.benchmark.multimodal180kTurns)} turns
              </span>
              <span className="ctx-health-tile-sub">
                {view.benchmark.multimodal180kTurns > 0
                  ? 'Delegate QA images'
                  : 'Clean text context'}
              </span>
            </div>
          </div>
          {view.benchmark.multimodal180kTurns > 0 ? (
            <div className="ctx-audit-banner">
              <span>
                {view.benchmark.multimodal180kTurns} high-context turns carried media (&gt;=180k).
                Delegate bulk screenshots to text-only subagents.
              </span>
              <code className="ctx-audit-hint">kite ctx benchmark</code>
            </div>
          ) : null}
        </div>
      ) : null}

      {view.audit.totalFiles > 0 ? (
        <div className="ctx-section ctx-section--divided">
          <div className="ctx-section-title">Turn-0 Audit</div>
          <MetricLine
            label="Turn-0 Files / Tokens"
            value={`${formatTokenCount(view.audit.totalFiles)} / ~${formatTokenCount(view.audit.totalTokens)}`}
          />
          {view.audit.wastedTokens > 0 ? (
            <div className="ctx-audit-banner">
              <span>
                ~{formatTokenCount(view.audit.wastedTokens)} redundant ({view.audit.duplicateBlocks} dup ·{' '}
                {view.audit.staleBlocks} stale · {view.audit.oversizedFiles} large)
              </span>
              <code className="ctx-audit-hint">kite ctx audit --fix</code>
            </div>
          ) : (
            <div className="ctx-muted-note">
              No duplicate blocks or stale rules in Turn-0.
            </div>
          )}
          {view.audit.findings.slice(0, 3).map((finding, idx) => (
            <MetricLine
              key={`${finding.kind}:${finding.path}:${idx}`}
              label={`${finding.fixable ? '↳ ' : 'ℹ '}${finding.agent} · ${finding.label}`}
              value={
                finding.fixable
                  ? `~${formatTokenCount(finding.wastedTokens)} (fixable)`
                  : `~${formatTokenCount(finding.wastedTokens)} (${
                      finding.kind === 'cross_host_overlap' ? 'shared' : 'large'
                    })`
              }
            />
          ))}
        </div>
      ) : null}

      {view.discovery && view.discovery.scannedCommands > 0 ? (
        <div className="ctx-section ctx-section--divided">
          <div className="ctx-section-title">Interception Audit</div>
          <MetricLine
            label="Scanned / optimized commands"
            value={`${formatTokenCount(view.discovery.scannedCommands)} / ${formatTokenCount(view.discovery.alreadyOptimized)}`}
          />
          {view.discovery.missedCommands > 0 ? (
            <>
              <MetricLine
                label="Missed potential savings"
                value={`~${formatTokenCount(view.discovery.estimatedMissedTokens)} (${view.discovery.missedCommands} cmds)`}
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
            <div className="ctx-muted-note">
              100% of eligible commands were intercepted by active hooks.
            </div>
          )}
        </div>
      ) : null}

      <BrowserEconomicsSection
        browserCost={view.browserCost}
        onSaveModelPricing={onSaveModelPricing}
        onAfterSave={onAfterSave}
      />

      <div className="ctx-footer-meta">
        Overhead {formatMs(view.avgOverheadMs)} · CCR {formatTokenCount(view.ccrEntries)} · Handoffs{' '}
        {formatTokenCount(view.sharedEntries)} · Reads {formatTokenCount(view.readRecords)}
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
    <section aria-label="Context Monitor">
      <div className="ctx-tab-toolbar">
        <button type="button" onClick={() => void handleReset()} className="ctx-tab-btn">
          Reset
        </button>
        <button type="button" onClick={() => void refresh()} className="ctx-tab-btn">
          Refresh
        </button>
      </div>
      {state.status === 'loading' ? (
        <div role="status" className="ctx-card ctx-card--muted">
          Reading context engine metrics.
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
