import React from 'react';
import type { BrowserCostSummaryView } from '../../../types';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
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
  ariaLabel,
  onRefresh,
  onOpenSettings,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  if (!visible || !summary) return null;

  const activeTotals =
    summary.session.actionCount > 0 ? summary.session : summary.lifetime;
  const scopeLabel =
    summary.session.actionCount > 0
      ? t('browserCostScopeSession')
      : t('browserCostScopeLifetime');
  const latestRun = summary.recentRuns[0];

  return (
    <div
      className="browser-cost-strip"
      data-testid="browser-cost-strip"
      role="region"
      aria-label={ariaLabel ?? t('browserCostAriaDefault')}
    >
      <div className="browser-cost-strip__metrics">
        <span className="browser-cost-strip__primary">
          {t('browserCostActual', {
            scope: scopeLabel,
            amount: formatUsdCompact(activeTotals.actualUsd),
          })}
        </span>
        <span>
          {t('browserCostBaseline', { amount: formatUsdCompact(activeTotals.baselineUsd) })}
        </span>
        <span className="browser-cost-strip__saved">
          {t('browserCostSaved', { pct: formatPercent(activeTotals.costReductionPct) })}
        </span>
        {latestRun?.model ? (
          <span className="browser-cost-strip__pill">{latestRun.model}</span>
        ) : null}
        <span className="browser-cost-strip__pill">
          {t('browserCostStats', {
            actions: activeTotals.actionCount,
            diffs: activeTotals.axDiffs,
            stubs: activeTotals.axStubs,
            replays: activeTotals.recipeReplays,
            dedups: activeTotals.screenshotDedupHits,
          })}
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
            {t('commonRefresh')}
          </button>
        ) : null}
        {onOpenSettings ? (
          <button
            type="button"
            className="browser-cost-strip__btn"
            data-testid="browser-cost-pricing-btn"
            onClick={onOpenSettings}
          >
            {t('browserCostPricing')}
          </button>
        ) : null}
      </div>
    </div>
  );
};
