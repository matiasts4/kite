import React from 'react';
import type { BrowserCostSummaryView } from '../../../types';
import { formatPercent, formatUsdCompact } from '../../../lib/contextMonitor';

export interface BrowserCostStripProps {
  summary: BrowserCostSummaryView | null;
  visible: boolean;
  ariaLabel?: string;
  onRefresh?: () => void;
  onOpenSettings?: () => void;
}

export const BrowserCostStrip: React.FC<BrowserCostStripProps> = ({
  summary,
  visible,
  ariaLabel = 'Browser Cost Telemetry',
  onRefresh,
  onOpenSettings,
}) => {
  if (!visible || !summary) return null;

  const activeTotals =
    summary.session.actionCount > 0 ? summary.session : summary.lifetime;
  const scopeLabel = summary.session.actionCount > 0 ? 'Session' : 'Lifetime';
  const latestRun = summary.recentRuns[0];

  return (
    <div
      className="browser-cost-strip"
      data-testid="browser-cost-strip"
      role="region"
      aria-label={ariaLabel}
    >
      <div className="browser-cost-strip__metrics">
        <span className="browser-cost-strip__primary">
          {scopeLabel}: {formatUsdCompact(activeTotals.actualUsd)} actual
        </span>
        <span>vs {formatUsdCompact(activeTotals.baselineUsd)} baseline</span>
        <span className="browser-cost-strip__saved">
          {formatPercent(activeTotals.costReductionPct)} saved
        </span>
        {latestRun?.model ? (
          <span className="browser-cost-strip__pill">{latestRun.model}</span>
        ) : null}
        <span className="browser-cost-strip__pill">
          {activeTotals.actionCount} ops · {activeTotals.axDiffs} diffs ·{' '}
          {activeTotals.axStubs} stubs · {activeTotals.recipeReplays} replays ·{' '}
          {activeTotals.screenshotDedupHits} dedups
        </span>
      </div>
      <div className="browser-cost-strip__actions">
        {onRefresh ? (
          <button
            type="button"
            className="browser-cost-strip__btn"
            data-testid="browser-cost-refresh-btn"
            onClick={onRefresh}
          >
            Refresh
          </button>
        ) : null}
        {onOpenSettings ? (
          <button
            type="button"
            className="browser-cost-strip__btn"
            data-testid="browser-cost-pricing-btn"
            onClick={onOpenSettings}
          >
            Pricing
          </button>
        ) : null}
      </div>
    </div>
  );
};
