import React, { useCallback, useEffect, useState } from 'react';
import { Sparkline } from '../TelemetryGauges';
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
import { ContextV1EngineTab } from './ContextV1EngineTab';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';
import './ContextTab.css';

const LIST_CAP = 4;

type ContextSubTab = 'session' | 'engine' | 'models' | 'audits';
type PanelState = ContextMonitorState | { status: 'loading' };

export interface ContextTabProps {
  externalState?: PanelState;
  lastUpdatedAt?: number | null;
  load?: () => Promise<ContextMonitorState>;
  onRefresh?: () => Promise<ContextMonitorState>;
  onReset?: () => Promise<boolean>;
  intervalMs?: number;
}

function MetricLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="ctx-metric-row">
      <span className="ctx-metric-label">{label}</span>
      <span className="ctx-metric-value">{value}</span>
    </div>
  );
}

interface ExpandableListProps<T> {
  title: string;
  items: T[];
  getKey: (item: T, index: number) => string;
  renderRow: (item: T, index: number) => React.ReactNode;
  showAllLabel: (count: number) => string;
  showLessLabel: string;
  divided?: boolean;
}

function ExpandableList<T>({
  title,
  items,
  getKey,
  renderRow,
  showAllLabel,
  showLessLabel,
  divided = false,
}: ExpandableListProps<T>) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;
  const visible = expanded ? items : items.slice(0, LIST_CAP);

  return (
    <div className={divided ? 'ctx-section ctx-section--divided' : 'ctx-section'}>
      <div className="ctx-section-title">{title}</div>
      {visible.map((item, idx) => (
        <React.Fragment key={getKey(item, idx)}>{renderRow(item, idx)}</React.Fragment>
      ))}
      {items.length > LIST_CAP ? (
        <button
          type="button"
          className="ctx-expand-btn"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? showLessLabel : showAllLabel(items.length)}
        </button>
      ) : null}
    </div>
  );
}

function ContextPanel({ view }: { view: ContextMonitorView }) {
  const { t } = useMessages(rightDockChromeMessages);
  const [subTab, setSubTab] = useState<ContextSubTab>('session');
  const [auditFindingsExpanded, setAuditFindingsExpanded] = useState(false);
  const [candidatesExpanded, setCandidatesExpanded] = useState(false);

  const grossSaved = Math.max(view.lifetime.grossTokensSaved, view.lifetime.tokensSaved);
  const ccrRetrieved = view.lifetime.ccrRetrievedTokens || view.ccrRetrieveTokens;
  const overheadTokens = view.lifetime.mechanismOverheadTokens;
  const effectiveTokens = view.lifetime.effectiveTokens;
  const fallbackPricedSessions =
    view.economy?.fallbackPricedSessions ?? view.lifetime.fallbackPricedSessions;
  const pendingPruneCount = view.economy?.pendingPruneCount ?? 0;

  const hasTurn0Alert = view.audit.wastedTokens > 0;
  const hasMedia180kAlert = (view.benchmark?.multimodal180kTurns ?? 0) > 0;
  const hasMissedCmdsAlert = view.discovery.missedCommands > 0;
  const hasEconomyAlert = pendingPruneCount > 0 || fallbackPricedSessions > 0;
  const hasAnyAlert = hasTurn0Alert || hasMedia180kAlert || hasMissedCmdsAlert || hasEconomyAlert;

  const visibleFindings = auditFindingsExpanded
    ? view.audit.findings
    : view.audit.findings.slice(0, LIST_CAP);
  const visibleCandidates = candidatesExpanded
    ? view.discovery.topCandidates
    : view.discovery.topCandidates.slice(0, LIST_CAP);

  return (
    <div className="ctx-card ctx-card--online">
      {/* BLOCK 1: Live Hero + Engine Health 2x2 */}
      <div className="ctx-hero">
        <div className="ctx-hero-main">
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
          <div className="ctx-hero-breakdown" data-testid="ctx-hero-breakdown">
            {ccrRetrieved > 0 && overheadTokens > 0
              ? t('ctxGrossMinusCcrOverhead', {
                  gross: formatTokenCount(grossSaved),
                  ccr: formatTokenCount(ccrRetrieved),
                  overhead: formatTokenCount(overheadTokens),
                })
              : overheadTokens > 0
                ? t('ctxGrossMinusOverhead', {
                    gross: formatTokenCount(grossSaved),
                    overhead: formatTokenCount(overheadTokens),
                  })
                : ccrRetrieved > 0
                  ? t('ctxGrossMinusCcr', {
                      gross: formatTokenCount(grossSaved),
                      ccr: formatTokenCount(ccrRetrieved),
                    })
                  : t('ctxGrossOnly', { gross: formatTokenCount(grossSaved) })}
            {effectiveTokens > 0
              ? t('ctxEffectiveNetHint', { tokens: formatTokenCount(effectiveTokens) })
              : null}
          </div>
        </div>
        <div className="ctx-hero-meta">
          {view.engineVersion ? (
            <div className="ctx-version">kite-ctx v{view.engineVersion}</div>
          ) : null}
          {view.v1Engine ? (
            <button
              type="button"
              className={`ctx-daemon-pill${view.v1Engine.daemon.online ? ' ctx-daemon-pill--online' : ''}`}
              data-testid="ctx-daemon-status-pill"
              onClick={() => setSubTab('engine')}
            >
              <span className="ctx-daemon-dot" aria-hidden="true" />
              <span>
                {view.v1Engine.daemon.online ? t('ctxV1DaemonPillLive') : t('ctxV1DaemonPillStandby')}
              </span>
            </button>
          ) : null}
          <div className="ctx-version">
            {t('ctxOperations')}: {formatTokenCount(view.lifetime.requests)}
          </div>
        </div>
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
            <span className="ctx-health-tile-sub">
              {t('ctxAvgOverheadSub', { ms: formatMs(view.avgOverheadMs) })}
            </span>
          </div>
        </div>
      </div>

      {/* INLINE ACTIONABLE BADGES STRIP */}
      {hasAnyAlert ? (
        <div className="ctx-alert-strip" data-testid="ctx-action-badges">
          {hasTurn0Alert ? (
            <button
              type="button"
              className="ctx-alert-pill ctx-alert-pill--warn"
              data-testid="ctx-badge-turn0"
              onClick={() => setSubTab('audits')}
            >
              {t('ctxBadgeTurn0Waste', { tokens: formatTokenCount(view.audit.wastedTokens) })}
            </button>
          ) : null}
          {hasMedia180kAlert && view.benchmark ? (
            <button
              type="button"
              className="ctx-alert-pill ctx-alert-pill--warn"
              data-testid="ctx-badge-media180k"
              onClick={() => setSubTab('audits')}
            >
              {t('ctxBadgeMedia180k', { count: formatTokenCount(view.benchmark.multimodal180kTurns) })}
            </button>
          ) : null}
          {hasMissedCmdsAlert ? (
            <button
              type="button"
              className="ctx-alert-pill"
              data-testid="ctx-badge-missed"
              onClick={() => setSubTab('audits')}
            >
              {t('ctxBadgeMissedCmds', { count: formatTokenCount(view.discovery.missedCommands) })}
            </button>
          ) : null}
          {pendingPruneCount > 0 ? (
            <button
              type="button"
              className="ctx-alert-pill"
              data-testid="ctx-badge-economy"
              onClick={() => setSubTab('audits')}
            >
              {t('ctxBadgePendingPrune', { count: formatTokenCount(pendingPruneCount) })}
            </button>
          ) : fallbackPricedSessions > 0 ? (
            <button
              type="button"
              className="ctx-alert-pill ctx-alert-pill--warn"
              data-testid="ctx-badge-economy"
              onClick={() => setSubTab('models')}
            >
              {t('ctxBadgeFallbackPricing', { count: formatTokenCount(fallbackPricedSessions) })}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* BLOCK 2: Segmented Breakdown (Session | Engine | Models & Agents | Audits & QA) */}
      <div className="ctx-section ctx-section--divided">
        <div
          role="tablist"
          aria-label={t('ctxSegmentedAria')}
          className="ctx-segmented"
        >
          {(
            [
              { id: 'session', label: t('ctxTabSession') },
              { id: 'engine', label: t('ctxTabEngine') },
              { id: 'models', label: t('ctxTabModelsAgents') },
              { id: 'audits', label: t('ctxTabAuditsQa') },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={subTab === item.id}
              className={`ctx-segmented__btn${subTab === item.id ? ' ctx-segmented__btn--active' : ''}`}
              onClick={() => setSubTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === 'engine' ? <ContextV1EngineTab v1={view.v1Engine} /> : null}

      {subTab === 'session' ? (
        <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-session">
          <div className="ctx-section">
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
            <Sparkline values={view.sparkline} color="var(--accent, #5c8fff)" width={340} height={32} />
          ) : null}

          <div className="ctx-section">
            <MetricLine
              label={t('ctxQuotaPreserved')}
              value={`${formatPercent(view.quotaPreservation.proEquivalentPct)} · ${formatPercent(view.quotaPreservation.tier5xPct)}`}
            />
            {view.session.mechanismOverheadTokens > 0 ? (
              <MetricLine
                label={t('ctxMechanismOverhead')}
                value={`${formatTokenCount(view.session.mechanismOverheadTokens)} (${formatPercent(view.session.mechanismOverheadFrac * 100)})`}
              />
            ) : null}
          </div>

          {view.cacheLedger && (view.cacheLedger.requests > 0 || view.cacheLedger.inputTokens > 0) ? (
            <div className="ctx-section ctx-section--divided" data-testid="ctx-cache-ledger">
              <div className="ctx-section-title">{t('ctxCacheLedgerTitle')}</div>
              <MetricLine
                label={t('ctxCacheLedgerKvHit')}
                value={`${formatPercent(view.cacheLedger.cacheHitPct)} (${formatTokenCount(view.cacheLedger.cachedTokens)} / ${formatTokenCount(view.cacheLedger.inputTokens)})`}
              />
              <MetricLine
                label={t('ctxCacheLedgerCompRepay')}
                value={`${formatTokenCount(view.cacheLedger.compRepayTokens)} · TTL ${formatTokenCount(view.cacheLedger.ttlRepayTokens)}`}
              />
              <MetricLine
                label={t('ctxCacheLedgerFoldPayback')}
                value={
                  view.cacheLedger.foldCount > 0
                    ? `${view.cacheLedger.foldsPaidBack}/${view.cacheLedger.foldCount} (${formatPercent(view.cacheLedger.foldPaybackRatio * 100)})`
                    : t('ctxCacheLedgerNoFolds')
                }
              />
              <MetricLine
                label={t('ctxCacheLedgerTopCause')}
                value={view.cacheLedger.topAttributionCause ?? t('ctxCacheLedgerNoCause')}
              />
            </div>
          ) : null}

          {view.features.length === 0 && view.categories.length === 0 ? (
            <div className="ctx-section ctx-section--divided">
              <div className="ctx-health-grid">
                <div className="ctx-health-tile">
                  <span className="ctx-health-tile-label">Raw Input</span>
                  <span className="ctx-health-tile-value">
                    {formatTokenCount(view.session.rawTokens)}
                  </span>
                  <span className="ctx-health-tile-sub">Session total</span>
                </div>
                <div className="ctx-health-tile">
                  <span className="ctx-health-tile-label">Delivered</span>
                  <span className="ctx-health-tile-value">
                    {formatTokenCount(view.session.compressedTokens)}
                  </span>
                  <span className="ctx-health-tile-sub">Compressed output</span>
                </div>
              </div>
            </div>
          ) : null}

          <ExpandableList
            title={t('ctxByFeature')}
            items={view.features}
            getKey={(row) => row.feature}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            divided
            renderRow={(row) => (
              <MetricLine
                label={formatContextFeatureLabel(row.feature)}
                value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)}) · ${row.requests} ops`}
              />
            )}
          />

          <ExpandableList
            title={t('ctxByChannel')}
            items={view.categories}
            getKey={(row) => row.category}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            divided
            renderRow={(row) => (
              <MetricLine
                label={formatContextCategoryLabel(row.category)}
                value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)})`}
              />
            )}
          />
        </div>
      ) : null}

      {subTab === 'models' ? (
        <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-models">
          <ExpandableList
            title={t('ctxByModel')}
            items={view.models}
            getKey={(row) => row.model}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            renderRow={(row) => (
              <MetricLine
                label={row.model}
                value={`${formatTokenCount(row.tokensSaved)} · ${formatUsd(row.savingsUsd)}`}
              />
            )}
          />

          <ExpandableList
            title={t('ctxByAgent')}
            items={view.agents}
            getKey={(row) => row.agent}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            divided={view.models.length > 0}
            renderRow={(row) => (
              <MetricLine
                label={row.agent}
                value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)})`}
              />
            )}
          />

          {fallbackPricedSessions > 0 ? (
            <div className="ctx-muted-note" data-testid="ctx-fallback-pricing-note">
              {t('ctxFallbackPricingNote', { count: formatTokenCount(fallbackPricedSessions) })}
            </div>
          ) : null}

          {view.models.length === 0 && view.agents.length === 0 ? (
            <div className="ctx-muted-note">{t('ctxNoModelsOrAgents')}</div>
          ) : null}
        </div>
      ) : null}

      {subTab === 'audits' ? (
        <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-audits">
          <BrowserEconomicsSection
            browserCost={view.browserCost}
            androidCost={view.androidCost}
          />

          {view.quotaEconomy ? (
            <div className="ctx-section ctx-section--divided" data-testid="ctx-quota-economy">
              <div className="ctx-section-title">{t('ctxQuotaEconomyTitle')}</div>
              <MetricLine
                label={t('ctxQuotaCacheHit')}
                value={formatPercent(view.quotaEconomy.cacheHitPct)}
              />
              <MetricLine
                label={t('ctxQuotaSubagentReuse')}
                value={t('ctxQuotaSubagentReuseVal', {
                  turns: view.quotaEconomy.avgTurnsPerSubagent.toFixed(1),
                  share: formatPercent(view.quotaEconomy.subagentSharePct),
                })}
              />
              <MetricLine
                label={t('ctxQuotaHighEffort')}
                value={formatPercent(view.quotaEconomy.highEffortSharePct)}
              />
              <div className="ctx-metric-row">
                <span className="ctx-metric-label">{t('ctxQuotaPrefixHygiene')}</span>
                <span
                  className={
                    view.quotaEconomy.duplicateRulesCount > 0
                      ? 'ctx-alert-pill ctx-alert-pill--warn'
                      : 'ctx-alert-pill'
                  }
                  data-testid="ctx-quota-hygiene-badge"
                >
                  {view.quotaEconomy.duplicateRulesCount > 0
                    ? t('ctxQuotaHygieneDup', { count: view.quotaEconomy.duplicateRulesCount })
                    : t('ctxQuotaHygieneClean')}
                </span>
              </div>
            </div>
          ) : null}

          {view.economy &&
          view.economy.activeEnvFacts +
            view.economy.candidateEnvFacts +
            view.economy.prunedToolsCount +
            view.economy.pendingPruneCount +
            view.economy.loopNudges +
            view.economy.loopAborts >
            0 ? (
            <div className="ctx-section ctx-section--divided" data-testid="ctx-economy-summary">
              <div className="ctx-section-title">{t('ctxCrossSessionEconomy')}</div>
              <MetricLine
                label={t('ctxEconomySummaryRow')}
                value={t('ctxEconomySummaryVal', {
                  facts: formatTokenCount(view.economy.activeEnvFacts),
                  candidates: formatTokenCount(view.economy.candidateEnvFacts),
                  pruned: formatTokenCount(view.economy.prunedToolsCount),
                  pending: formatTokenCount(view.economy.pendingPruneCount),
                  nudges: formatTokenCount(view.economy.loopNudges),
                  aborts: formatTokenCount(view.economy.loopAborts),
                })}
              />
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
              {visibleFindings.map((finding, idx) => (
                <MetricLine
                  key={`${finding.kind}:${finding.path}:${idx}`}
                  label={`${finding.fixable ? '↳ ' : '• '}${finding.agent} · ${finding.label}`}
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
              {view.audit.findings.length > LIST_CAP ? (
                <button
                  type="button"
                  className="ctx-expand-btn"
                  onClick={() => setAuditFindingsExpanded((prev) => !prev)}
                >
                  {auditFindingsExpanded
                    ? t('ctxShowLess')
                    : t('ctxShowAllCount', { count: view.audit.findings.length })}
                </button>
              ) : null}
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
                  {visibleCandidates.map((cand) => (
                    <MetricLine
                      key={cand.command}
                      label={`↳ ${cand.command}`}
                      value={`${cand.count}x · ~${formatTokenCount(cand.estimatedMissedTokens)}`}
                    />
                  ))}
                  {view.discovery.topCandidates.length > LIST_CAP ? (
                    <button
                      type="button"
                      className="ctx-expand-btn"
                      onClick={() => setCandidatesExpanded((prev) => !prev)}
                    >
                      {candidatesExpanded
                        ? t('ctxShowLess')
                        : t('ctxShowAllCount', { count: view.discovery.topCandidates.length })}
                    </button>
                  ) : null}
                </>
              ) : (
                <div className="ctx-muted-note">{t('ctxAllCommandsIntercepted')}</div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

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
  externalState,
  lastUpdatedAt,
  load = loadContextMonitor,
  onRefresh,
  onReset = resetContextMonitorStats,
  intervalMs = 5000,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const isControlled = externalState !== undefined;
  const [internalState, setInternalState] = useState<PanelState>({ status: 'loading' });
  const [internalUpdatedAt, setInternalUpdatedAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const isCustomLoader = load !== loadContextMonitor;
  const effectiveRefresh = onRefresh ?? (isCustomLoader ? load : refreshContextMonitor);
  const effectiveState = isControlled ? externalState : internalState;
  const effectiveUpdatedAt = lastUpdatedAt !== undefined ? lastUpdatedAt : internalUpdatedAt;

  const refresh = useCallback(async () => {
    const next = await effectiveRefresh();
    if (!isControlled) {
      setInternalState(next);
      setInternalUpdatedAt(Date.now());
    }
  }, [effectiveRefresh, isControlled]);

  const handleReset = useCallback(async () => {
    const ok = await onReset();
    if (ok && !isControlled) {
      const next = await load();
      setInternalState(next);
      setInternalUpdatedAt(Date.now());
    }
  }, [isControlled, load, onReset]);

  useEffect(() => {
    if (isControlled) return;
    let active = true;
    const runFetch = () => {
      void load().then((next) => {
        if (active) {
          setInternalState(next);
          setInternalUpdatedAt(Date.now());
        }
      });
    };

    runFetch();
    const onLiveUpdate = () => {
      if (active) runFetch();
    };
    window.addEventListener('kite:context-monitor-updated', onLiveUpdate);

    const timer = intervalMs > 0 ? window.setInterval(runFetch, intervalMs) : null;
    return () => {
      active = false;
      window.removeEventListener('kite:context-monitor-updated', onLiveUpdate);
      if (timer !== null) {
        window.clearInterval(timer);
      }
    };
  }, [intervalMs, isControlled, load]);

  useEffect(() => {
    setNowMs(Date.now());
    const tick = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(tick);
  }, []);

  const liveLabel = (() => {
    if (effectiveUpdatedAt == null) return t('ctxLiveWaiting');
    const seconds = Math.max(0, Math.floor((nowMs - effectiveUpdatedAt) / 1000));
    if (seconds < 2) return t('ctxLiveJustNow');
    return t('ctxLiveSecondsAgo', { seconds });
  })();

  return (
    <section aria-label={t('ctxMonitorAria')} className="ctx-tab-root">
      <div className="ctx-tab-toolbar">
        <span className="ctx-live-pill" data-testid="ctx-live-indicator">
          <span className="ctx-live-dot" aria-hidden="true" />
          <span>{liveLabel}</span>
        </span>
        <div className="ctx-tab-toolbar-actions">
          <button type="button" onClick={() => void handleReset()} className="ctx-tab-btn">
            {t('reset')}
          </button>
          <button type="button" onClick={() => void refresh()} className="ctx-tab-btn">
            {t('refresh')}
          </button>
        </div>
      </div>
      {effectiveState.status === 'loading' ? (
        <div
          role="status"
          className="ctx-card ctx-card--muted ctx-state-card"
          data-testid="ctx-state-loading"
        >
          <div className="ctx-state-card__center">
            <div className="ctx-section-title">kite-ctx Telemetry</div>
            <div className="ctx-state-card__title">{t('ctxReadingMetrics')}</div>
            <div className="ctx-state-card__desc">
              Querying context compression, KV-cache hits, and session savings ledger.
            </div>
          </div>
          <div className="ctx-health-grid">
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Poll Cadence</span>
              <span className="ctx-health-tile-value">
                {intervalMs > 0 ? `${intervalMs / 1000}s` : 'Manual'}
              </span>
              <span className="ctx-health-tile-sub">Auto-sync</span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Feed Status</span>
              <span className="ctx-health-tile-value">Connecting</span>
              <span className="ctx-health-tile-sub">{liveLabel}</span>
            </div>
          </div>
        </div>
      ) : null}
      {effectiveState.status === 'offline' ? (
        <div
          role="status"
          className="ctx-card ctx-card--muted ctx-state-card"
          data-testid="ctx-state-offline"
        >
          <div className="ctx-state-card__center">
            <div className="ctx-section-title">Context Engine Standby</div>
            <div className="ctx-state-card__title">
              {effectiveState.message || CONTEXT_OFFLINE_MESSAGE}
            </div>
            <div className="ctx-state-card__desc">
              Metrics populate automatically once a session executes reads, commands, or compressed context queries.
            </div>
            <div className="ctx-state-card__actions">
              <button type="button" onClick={() => void refresh()} className="ctx-tab-btn">
                Check again
              </button>
            </div>
          </div>
          <div className="ctx-health-grid">
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Engine State</span>
              <span className="ctx-health-tile-value">Standby</span>
              <span className="ctx-health-tile-sub">No active records</span>
            </div>
            <div className="ctx-health-tile">
              <span className="ctx-health-tile-label">Poll Cadence</span>
              <span className="ctx-health-tile-value">
                {intervalMs > 0 ? `${intervalMs / 1000}s` : 'Manual'}
              </span>
              <span className="ctx-health-tile-sub">{liveLabel}</span>
            </div>
          </div>
        </div>
      ) : null}
      {effectiveState.status === 'online' ? <ContextPanel view={effectiveState.view} /> : null}
    </section>
  );
};
