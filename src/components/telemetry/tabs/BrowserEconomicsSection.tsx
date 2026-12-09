import React, { useState } from 'react';
import type { BrowserCostSummaryView } from '../../../types';
import {
  combineQaCostSummaries,
  formatPercent,
  formatTokenCount,
  formatUsdCompact,
} from '../../../lib/contextMonitor';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

const RUNS_CAP = 4;

export interface BrowserEconomicsSectionProps {
  browserCost?: BrowserCostSummaryView;
  androidCost?: BrowserCostSummaryView;
}

export const BrowserEconomicsSection: React.FC<BrowserEconomicsSectionProps> = ({
  browserCost,
  androidCost,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const [expandedRuns, setExpandedRuns] = useState(false);

  const combined = combineQaCostSummaries(browserCost, androidCost);
  const hasBrowserActivity = (browserCost?.lifetime.actionCount ?? 0) > 0;
  const hasAndroidActivity = (androidCost?.lifetime.actionCount ?? 0) > 0;
  const visibleRuns = expandedRuns
    ? combined.recentRuns
    : combined.recentRuns.slice(0, RUNS_CAP);

  return (
    <div className="ctx-section ctx-section--divided" data-testid="ctx-browser-economics">
      <div className="ctx-section-title">{t('ctxQaEconomicsTitle')}</div>
      <div className="ctx-metric-row">
        <span className="ctx-metric-label">{t('ctxLifetimeSpend')}</span>
        <span className="ctx-metric-value">
          {formatUsdCompact(combined.lifetime.actualUsd)} / {formatUsdCompact(combined.lifetime.baselineUsd)} (-
          {formatPercent(combined.lifetime.costReductionPct)})
        </span>
      </div>
      <div className="ctx-metric-row">
        <span className="ctx-metric-label">{t('ctxActiveSessionSpend')}</span>
        <span className="ctx-metric-value">
          {formatUsdCompact(combined.session.actualUsd)} ·{' '}
          {t('ctxSavedAmount', { usd: formatUsdCompact(combined.session.savedUsd) })}
        </span>
      </div>
      <div className="ctx-metric-row">
        <span className="ctx-metric-label">{t('ctxSavingsMechanisms')}</span>
        <span className="ctx-metric-value">
          {t('ctxSavingsMechanismsVal', {
            ops: formatTokenCount(combined.lifetime.actionCount),
            diffs: combined.lifetime.axDiffs,
            stubs: combined.lifetime.axStubs,
            replays: combined.lifetime.recipeReplays,
            dedups: combined.lifetime.screenshotDedupHits,
          })}
        </span>
      </div>
      {hasBrowserActivity && hasAndroidActivity && browserCost && androidCost ? (
        <div className="ctx-metric-row" data-testid="ctx-qa-surface-split">
          <span className="ctx-metric-label">{t('ctxQaSurfaceSplit')}</span>
          <span className="ctx-metric-value">
            {t('ctxQaSurfaceSplitVal', {
              browser: formatUsdCompact(browserCost.lifetime.actualUsd),
              android: formatUsdCompact(androidCost.lifetime.actualUsd),
            })}
          </span>
        </div>
      ) : null}
      {visibleRuns.map((run) => (
        <div className="ctx-metric-row" key={run.sessionId}>
          <span className="ctx-metric-label" title={run.lastOrigin || run.sessionId}>
            ↳ {run.model} · {run.lastOrigin || run.sessionId}
          </span>
          <span className="ctx-metric-value">
            {formatUsdCompact(run.actualUsd)} / {formatUsdCompact(run.baselineUsd)} (-
            {formatPercent(run.costReductionPct)})
          </span>
        </div>
      ))}
      {combined.recentRuns.length > RUNS_CAP ? (
        <button
          type="button"
          className="ctx-expand-btn"
          onClick={() => setExpandedRuns((prev) => !prev)}
        >
          {expandedRuns
            ? t('ctxShowLess')
            : t('ctxShowAllCount', { count: combined.recentRuns.length })}
        </button>
      ) : null}
      <div className="ctx-muted-note">{t('ctxQaPricingSettingsNote')}</div>
    </div>
  );
};
