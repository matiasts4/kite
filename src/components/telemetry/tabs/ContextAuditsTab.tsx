import React, { useState } from 'react';
import {
  formatPercent,
  formatTokenCount,
  type ContextMonitorView,
} from '../../../lib/contextMonitor';
import { BrowserEconomicsSection } from './BrowserEconomicsSection';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

const LIST_CAP = 4;

interface ContextAuditsTabProps {
  view: ContextMonitorView;
}

function SheetMetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="tm-spec-row">
      <span className="tm-spec-label ctx-metric-label">{label}</span>
      <span className="tm-spec-val ctx-metric-value">{value}</span>
    </div>
  );
}

export const ContextAuditsTab: React.FC<ContextAuditsTabProps> = ({ view }) => {
  const { t } = useMessages(rightDockChromeMessages);
  const [auditFindingsExpanded, setAuditFindingsExpanded] = useState(false);
  const [candidatesExpanded, setCandidatesExpanded] = useState(false);

  const visibleFindings = auditFindingsExpanded
    ? view.audit.findings
    : view.audit.findings.slice(0, LIST_CAP);
  const visibleCandidates = candidatesExpanded
    ? view.discovery.topCandidates
    : view.discovery.topCandidates.slice(0, LIST_CAP);

  const hasEconomy =
    Boolean(view.economy) &&
    (view.economy?.activeEnvFacts ?? 0) +
      (view.economy?.candidateEnvFacts ?? 0) +
      (view.economy?.prunedToolsCount ?? 0) +
      (view.economy?.pendingPruneCount ?? 0) +
      (view.economy?.loopNudges ?? 0) +
      (view.economy?.loopAborts ?? 0) >
      0;

  return (
    <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-audits">
      <BrowserEconomicsSection
        browserCost={view.browserCost}
        androidCost={view.androidCost}
      />

      {view.quotaEconomy ? (
        <div className="ctx-sheet-card" data-testid="ctx-quota-economy">
          <div className="ctx-sheet-card__head">
            <span className="ctx-section-title">{t('ctxQuotaEconomyTitle')}</span>
            <span
              className={`tm-status-pill ${
                view.quotaEconomy.duplicateRulesCount > 0
                  ? 'tm-status-pill--high'
                  : 'tm-status-pill--healthy'
              }`}
              data-testid="ctx-quota-hygiene-badge"
            >
              {view.quotaEconomy.duplicateRulesCount > 0
                ? t('ctxQuotaHygieneDup', { count: view.quotaEconomy.duplicateRulesCount })
                : t('ctxQuotaHygieneClean')}
            </span>
          </div>
          <div className="tp-meter">
            <div
              className="tp-meter__fill"
              style={{
                width: `${Math.max(2, Math.min(100, view.quotaEconomy.cacheHitPct))}%`,
                backgroundColor: 'var(--status-running)',
              }}
            />
          </div>
          <div className="tm-spec-sheet">
            <SheetMetricRow
              label={t('ctxQuotaCacheHit')}
              value={formatPercent(view.quotaEconomy.cacheHitPct)}
            />
            <SheetMetricRow
              label={t('ctxQuotaSubagentReuse')}
              value={t('ctxQuotaSubagentReuseVal', {
                turns: view.quotaEconomy.avgTurnsPerSubagent.toFixed(1),
                share: formatPercent(view.quotaEconomy.subagentSharePct),
              })}
            />
            <SheetMetricRow
              label={t('ctxQuotaHighEffort')}
              value={formatPercent(view.quotaEconomy.highEffortSharePct)}
            />
            <div className="tm-spec-row">
              <span className="tm-spec-label ctx-metric-label">{t('ctxQuotaPrefixHygiene')}</span>
              <span className="tm-spec-val ctx-metric-value">
                {view.quotaEconomy.duplicateRulesCount > 0
                  ? t('ctxQuotaHygieneDup', { count: view.quotaEconomy.duplicateRulesCount })
                  : t('ctxQuotaHygieneClean')}
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {hasEconomy && view.economy ? (
        <div className="ctx-sheet-card" data-testid="ctx-economy-summary">
          <div className="ctx-sheet-card__head">
            <span className="ctx-section-title">{t('ctxCrossSessionEconomy')}</span>
          </div>
          <div className="tm-spec-sheet">
            <SheetMetricRow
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
        </div>
      ) : null}

      {view.benchmark && view.benchmark.sessions > 0 ? (
        <div className="ctx-sheet-card">
          <div className="ctx-sheet-card__head">
            <span className="ctx-section-title">
              {t('ctxEmpiricalSessionHealth', { count: view.benchmark.sessions })}
            </span>
          </div>
          <div className="tm-kpi-tiles">
            <div className="tm-kpi-tile">
              <span className="tm-kpi-tile__label">{t('ctxPromptCache')}</span>
              <strong className="tm-kpi-tile__val tm-diag-cell__val--success">
                {formatPercent(view.benchmark.avgCacheHitRate)}
              </strong>
              <span className="ctx-health-tile-sub">
                {t('ctxMissesWithCause', {
                  misses: view.benchmark.totalCacheMisses,
                  cause: view.benchmark.topCacheMissCause,
                })}
              </span>
            </div>
            <div className="tm-kpi-tile">
              <span className="tm-kpi-tile__label">{t('ctxTurnsPer10Ops')}</span>
              <strong className="tm-kpi-tile__val">
                {view.benchmark.turnsPer10LogicalOps.toFixed(2)}
              </strong>
              <span className="ctx-health-tile-sub">
                {t('ctxPackSuffix', {
                  tps: view.benchmark.effectiveTps.toFixed(1),
                  pack: view.benchmark.avgBatchPacking.toFixed(2),
                })}
              </span>
            </div>
            <div className="tm-kpi-tile">
              <span className="tm-kpi-tile__label">{t('ctxTurn1Context')}</span>
              <strong className="tm-kpi-tile__val">
                {formatTokenCount(view.benchmark.turn1MedianTokens)}
              </strong>
              <span className="ctx-health-tile-sub">
                {formatPercent(view.benchmark.turnsGe150kPct)} &gt;=150k
              </span>
            </div>
            <div className="tm-kpi-tile">
              <span className="tm-kpi-tile__label">{t('ctxMedia180k')}</span>
              <strong className="tm-kpi-tile__val">
                {t('ctxTurnsCount', {
                  count: formatTokenCount(view.benchmark.multimodal180kTurns),
                })}
              </strong>
              <span className="ctx-health-tile-sub">
                {view.benchmark.multimodal180kTurns > 0
                  ? t('ctxDelegateQaImages')
                  : t('ctxCleanTextContext')}
              </span>
            </div>
          </div>
          {view.benchmark.multimodal180kTurns > 0 ? (
            <div className="ctx-audit-banner">
              <span>
                {t('ctxHighContextMediaBanner', {
                  count: view.benchmark.multimodal180kTurns,
                })}
              </span>
              <code className="ctx-audit-hint">kite ctx benchmark</code>
            </div>
          ) : null}
        </div>
      ) : null}

      {view.audit.totalFiles > 0 ? (
        <div className="ctx-sheet-card">
          <div className="ctx-sheet-card__head">
            <span className="ctx-section-title">{t('ctxTurn0Audit')}</span>
            <span
              className={`tm-status-pill ${
                view.audit.wastedTokens > 0
                  ? 'tm-status-pill--high'
                  : 'tm-status-pill--healthy'
              }`}
            >
              {view.audit.wastedTokens > 0
                ? `~${formatTokenCount(view.audit.wastedTokens)}`
                : t('ctxQuotaHygieneClean')}
            </span>
          </div>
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
          <div className="tm-spec-sheet">
            <SheetMetricRow
              label={t('ctxTurn0FilesTokens')}
              value={`${formatTokenCount(view.audit.totalFiles)} / ~${formatTokenCount(view.audit.totalTokens)}`}
            />
            {visibleFindings.map((finding, idx) => (
              <SheetMetricRow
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
          </div>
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
        <div className="ctx-sheet-card">
          <div className="ctx-sheet-card__head">
            <span className="ctx-section-title">{t('ctxInterceptionAudit')}</span>
          </div>
          <div className="tm-spec-sheet">
            <SheetMetricRow
              label={t('ctxScannedOptimized')}
              value={`${formatTokenCount(view.discovery.scannedCommands)} / ${formatTokenCount(view.discovery.alreadyOptimized)}`}
            />
            {view.discovery.missedCommands > 0 ? (
              <>
                <SheetMetricRow
                  label={t('ctxMissedPotentialSavings')}
                  value={t('ctxMissedCmdsValue', {
                    tokens: formatTokenCount(view.discovery.estimatedMissedTokens),
                    count: view.discovery.missedCommands,
                  })}
                />
                {visibleCandidates.map((cand) => (
                  <SheetMetricRow
                    key={cand.command}
                    label={`↳ ${cand.command}`}
                    value={`${cand.count}x · ~${formatTokenCount(cand.estimatedMissedTokens)}`}
                  />
                ))}
              </>
            ) : null}
          </div>
          {view.discovery.missedCommands === 0 ? (
            <div className="ctx-muted-note">{t('ctxAllCommandsIntercepted')}</div>
          ) : view.discovery.topCandidates.length > LIST_CAP ? (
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
        </div>
      ) : null}
    </div>
  );
};
