import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CircularGauge, Sparkline } from '../TelemetryGauges';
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
import { ContextAuditsTab } from './ContextAuditsTab';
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

function SheetMetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="tm-spec-row">
      <span className="tm-spec-label ctx-metric-label">{label}</span>
      <span className="tm-spec-val ctx-metric-value">{value}</span>
    </div>
  );
}

interface ExpandableSheetProps<T> {
  title: string;
  items: T[];
  getKey: (item: T, index: number) => string;
  renderRow: (item: T, index: number) => React.ReactNode;
  showAllLabel: (count: number) => string;
  showLessLabel: string;
}

function ExpandableSheet<T>({
  title,
  items,
  getKey,
  renderRow,
  showAllLabel,
  showLessLabel,
}: ExpandableSheetProps<T>) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;
  const visible = expanded ? items : items.slice(0, LIST_CAP);

  return (
    <div className="ctx-sheet-card">
      <div className="ctx-sheet-card__head">
        <span className="ctx-section-title">{title}</span>
        <span className="ctx-sheet-card__count">{items.length}</span>
      </div>
      <div className="tm-spec-sheet">
        {visible.map((item, idx) => (
          <React.Fragment key={getKey(item, idx)}>{renderRow(item, idx)}</React.Fragment>
        ))}
      </div>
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

function ContextPanel({
  view,
  onScrollToTop,
}: {
  view: ContextMonitorView;
  onScrollToTop: () => void;
}) {
  const { t } = useMessages(rightDockChromeMessages);
  const [subTab, setSubTab] = useState<ContextSubTab>('session');

  const selectSubTab = useCallback(
    (next: ContextSubTab) => {
      setSubTab(next);
      onScrollToTop();
    },
    [onScrollToTop]
  );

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

  return (
    <div className="ctx-panel-stack">
      {/* Top Segmented Rail — controls 100% of the visible panel immediately above the fold */}
      <div
        role="tablist"
        aria-label={t('ctxSegmentedAria')}
        className="ctx-segmented"
        data-testid="ctx-subtab-rail"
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
            onClick={() => selectSubTab(item.id)}
          >
            <span className="ctx-segmented__label">{item.label}</span>
            {item.id === 'audits' && hasAnyAlert ? (
              <span className="ctx-segmented__dot" aria-hidden="true" />
            ) : null}
          </button>
        ))}
      </div>

      {subTab === 'engine' ? (
        <ContextV1EngineTab v1={view.v1Engine} engineVersion={view.engineVersion} />
      ) : null}

      {subTab === 'session' ? (
        <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-session">
          {/* Card 1: Net Savings Hero with CircularGauge & Progress Meter */}
          <div className="tm-hero-card">
            <div className="tm-hero-top">
              <div className="tm-hero-left">
                <CircularGauge
                  percentage={view.lifetime.savingsPercent}
                  size={58}
                  strokeWidth={4.5}
                  color="var(--accent)"
                  label={`${Math.round(view.lifetime.savingsPercent)}%`}
                  caption={t('ctxNetBadge')}
                />
                <div className="ctx-hero-main">
                  <div className="ctx-hero-label-row">
                    <span className="tm-hero-kicker">{t('ctxNetSavings')}</span>
                    {view.engineVersion ? (
                      <span className="ctx-version">kite-ctx v{view.engineVersion}</span>
                    ) : null}
                  </div>
                  <div className="tm-hero-value ctx-hero-value--accent">
                    {t('ctxTokensUnit', { count: formatTokenCount(view.lifetime.tokensSaved) })}
                  </div>
                  <div className="tm-hero-sub">
                    <strong>{formatPercent(view.lifetime.savingsPercent)}</strong> ·{' '}
                    <strong>{formatUsd(view.lifetime.estimatedUsdSaved)}</strong>
                    <span className="ctx-hero-sub-hint">
                      {view.lifetime.weightedUsdSaved > 0 &&
                      Math.abs(view.lifetime.weightedUsdSaved - view.lifetime.estimatedUsdSaved) >=
                        0.005
                        ? t('ctxCacheWeighted', { usd: formatUsd(view.lifetime.weightedUsdSaved) })
                        : t('ctxEstimated')}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="ctx-hero-status-row">
              {view.v1Engine ? (
                <button
                  type="button"
                  className={`ctx-daemon-pill${
                    view.v1Engine.daemon.online ? ' ctx-daemon-pill--online' : ''
                  }`}
                  data-testid="ctx-daemon-status-pill"
                  onClick={() => selectSubTab('engine')}
                >
                  <span className="ctx-daemon-dot" aria-hidden="true" />
                  <span>
                    {view.v1Engine.daemon.online
                      ? t('ctxV1DaemonPillLive')
                      : t('ctxV1DaemonPillStandby')}
                  </span>
                </button>
              ) : null}
              <span className="ctx-version">
                {t('ctxOperations')}: {formatTokenCount(view.lifetime.requests)}
              </span>
            </div>

            <div className="tp-meter tp-meter--md">
              <div
                className="tp-meter__fill"
                style={{
                  width: `${Math.max(2, Math.min(100, view.lifetime.savingsPercent))}%`,
                  backgroundColor: 'var(--accent)',
                }}
              />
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

            {view.sparkline.length > 1 ? (
              <div className="ctx-sparkline-wrap">
                <Sparkline
                  values={view.sparkline}
                  color="var(--accent)"
                  width={356}
                  height={28}
                  label="Context savings trend"
                />
              </div>
            ) : null}
          </div>

          {/* Actionable Alert Strip */}
          {hasAnyAlert ? (
            <div className="ctx-alert-strip" data-testid="ctx-action-badges">
              {hasTurn0Alert ? (
                <button
                  type="button"
                  className="ctx-alert-pill ctx-alert-pill--warn"
                  data-testid="ctx-badge-turn0"
                  onClick={() => selectSubTab('audits')}
                >
                  {t('ctxBadgeTurn0Waste', { tokens: formatTokenCount(view.audit.wastedTokens) })}
                </button>
              ) : null}
              {hasMedia180kAlert && view.benchmark ? (
                <button
                  type="button"
                  className="ctx-alert-pill ctx-alert-pill--warn"
                  data-testid="ctx-badge-media180k"
                  onClick={() => selectSubTab('audits')}
                >
                  {t('ctxBadgeMedia180k', {
                    count: formatTokenCount(view.benchmark.multimodal180kTurns),
                  })}
                </button>
              ) : null}
              {hasMissedCmdsAlert ? (
                <button
                  type="button"
                  className="ctx-alert-pill"
                  data-testid="ctx-badge-missed"
                  onClick={() => selectSubTab('audits')}
                >
                  {t('ctxBadgeMissedCmds', {
                    count: formatTokenCount(view.discovery.missedCommands),
                  })}
                </button>
              ) : null}
              {pendingPruneCount > 0 ? (
                <button
                  type="button"
                  className="ctx-alert-pill"
                  data-testid="ctx-badge-economy"
                  onClick={() => selectSubTab('audits')}
                >
                  {t('ctxBadgePendingPrune', { count: formatTokenCount(pendingPruneCount) })}
                </button>
              ) : fallbackPricedSessions > 0 ? (
                <button
                  type="button"
                  className="ctx-alert-pill ctx-alert-pill--warn"
                  data-testid="ctx-badge-economy"
                  onClick={() => selectSubTab('models')}
                >
                  {t('ctxBadgeFallbackPricing', {
                    count: formatTokenCount(fallbackPricedSessions),
                  })}
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Card 2: Symmetric 2x2 Engine Health KPI Grid */}
          <div className="ctx-sheet-card">
            <div className="ctx-sheet-card__head">
              <span className="ctx-section-title">{t('ctxEngineHealth')}</span>
            </div>
            <div className="tm-kpi-tiles">
              <div className="tm-kpi-tile">
                <span className="tm-kpi-tile__label">{t('ctxRealCache')}</span>
                <strong className="tm-kpi-tile__val tm-diag-cell__val--accent">
                  {formatTokenCount(view.lifetime.cacheHits)} (
                  {formatPercent(view.lifetime.cacheHitRate)})
                </strong>
                <span className="ctx-health-tile-sub">{t('ctxReadsPlusCommands')}</span>
              </div>
              <div className="tm-kpi-tile">
                <span className="tm-kpi-tile__label">{t('ctxKvPrefixHits')}</span>
                <strong className="tm-kpi-tile__val tm-diag-cell__val--success">
                  {formatTokenCount(view.kvPrefixHits)}
                </strong>
                <span className="ctx-health-tile-sub">
                  {t('sessionsCount', { count: formatTokenCount(view.kvSessions) })}
                </span>
              </div>
              <div className="tm-kpi-tile">
                <span className="tm-kpi-tile__label">{t('ctxCcrFts5')}</span>
                <strong className="tm-kpi-tile__val">
                  {t('ctxEntriesCount', { count: formatTokenCount(view.ccrEntries) })}
                </strong>
                <span className="ctx-health-tile-sub">
                  {t('ctxQueriesCount', { count: formatTokenCount(view.ccrRetrieveCalls) })}
                </span>
              </div>
              <div className="tm-kpi-tile">
                <span className="tm-kpi-tile__label">{t('ctxToolCache')}</span>
                <strong className="tm-kpi-tile__val tm-diag-cell__val--violet">
                  {t('ctxEntriesCount', { count: formatTokenCount(view.toolCacheEntries) })}
                </strong>
                <span className="ctx-health-tile-sub">
                  {t('ctxAvgOverheadSub', { ms: formatMs(view.avgOverheadMs) })}
                </span>
              </div>
            </div>
          </div>

          {/* Card 3: Active Session Summary & Quota Preservation */}
          <div className="ctx-sheet-card">
            <div className="ctx-sheet-card__head">
              <span className="ctx-section-title">{t('ctxThisSession')}</span>
              <span className="ctx-muted-note">
                {t('ctxSessionOpsCached', {
                  ops: formatTokenCount(view.session.requests),
                  cached: formatTokenCount(view.session.cacheHits),
                })}
              </span>
            </div>
            <div className="ctx-session-headline">
              {t('ctxTokensUnit', { count: formatTokenCount(view.session.tokensSaved) })} ·{' '}
              {formatPercent(view.session.savingsPercent)} ·{' '}
              {formatUsd(view.session.estimatedUsdSaved)}
            </div>
            <div className="tm-spec-sheet">
              <SheetMetricRow
                label={t('ctxQuotaPreserved')}
                value={`${formatPercent(view.quotaPreservation.proEquivalentPct)} · ${formatPercent(
                  view.quotaPreservation.tier5xPct
                )}`}
              />
              {view.session.mechanismOverheadTokens > 0 ? (
                <SheetMetricRow
                  label={t('ctxMechanismOverhead')}
                  value={`${formatTokenCount(view.session.mechanismOverheadTokens)} (${formatPercent(
                    view.session.mechanismOverheadFrac * 100
                  )})`}
                />
              ) : null}
            </div>
            {view.features.length === 0 && view.categories.length === 0 ? (
              <div className="tm-kpi-tiles">
                <div className="tm-kpi-tile">
                  <span className="tm-kpi-tile__label">Raw Input</span>
                  <strong className="tm-kpi-tile__val">
                    {formatTokenCount(view.session.rawTokens)}
                  </strong>
                  <span className="ctx-health-tile-sub">Session total</span>
                </div>
                <div className="tm-kpi-tile">
                  <span className="tm-kpi-tile__label">Delivered</span>
                  <strong className="tm-kpi-tile__val">
                    {formatTokenCount(view.session.compressedTokens)}
                  </strong>
                  <span className="ctx-health-tile-sub">Compressed output</span>
                </div>
              </div>
            ) : null}
          </div>

          {/* Card 4: KV-Cache Grand Ledger */}
          {view.cacheLedger && (view.cacheLedger.requests > 0 || view.cacheLedger.inputTokens > 0) ? (
            <div className="ctx-sheet-card" data-testid="ctx-cache-ledger">
              <div className="ctx-sheet-card__head">
                <span className="ctx-section-title">{t('ctxCacheLedgerTitle')}</span>
                <span className="tm-status-pill tm-status-pill--healthy">
                  {formatPercent(view.cacheLedger.cacheHitPct)}
                </span>
              </div>
              <div className="tp-meter">
                <div
                  className="tp-meter__fill"
                  style={{
                    width: `${Math.max(2, Math.min(100, view.cacheLedger.cacheHitPct))}%`,
                    backgroundColor: 'var(--status-running)',
                  }}
                />
              </div>
              <div className="tm-spec-sheet">
                <SheetMetricRow
                  label={t('ctxCacheLedgerKvHit')}
                  value={`${formatPercent(view.cacheLedger.cacheHitPct)} (${formatTokenCount(
                    view.cacheLedger.cachedTokens
                  )} / ${formatTokenCount(view.cacheLedger.inputTokens)})`}
                />
                <SheetMetricRow
                  label={t('ctxCacheLedgerCompRepay')}
                  value={`${formatTokenCount(
                    view.cacheLedger.compRepayTokens
                  )} · TTL ${formatTokenCount(view.cacheLedger.ttlRepayTokens)}`}
                />
                <SheetMetricRow
                  label={t('ctxCacheLedgerFoldPayback')}
                  value={
                    view.cacheLedger.foldCount > 0
                      ? `${view.cacheLedger.foldsPaidBack}/${view.cacheLedger.foldCount} (${formatPercent(
                          view.cacheLedger.foldPaybackRatio * 100
                        )})`
                      : t('ctxCacheLedgerNoFolds')
                  }
                />
                <SheetMetricRow
                  label={t('ctxCacheLedgerTopCause')}
                  value={view.cacheLedger.topAttributionCause ?? t('ctxCacheLedgerNoCause')}
                />
              </div>
            </div>
          ) : null}

          <ExpandableSheet
            title={t('ctxByFeature')}
            items={view.features}
            getKey={(row) => row.feature}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            renderRow={(row) => (
              <SheetMetricRow
                label={formatContextFeatureLabel(row.feature)}
                value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(
                  row.savingsPercent
                )}) · ${row.requests} ops`}
              />
            )}
          />

          <ExpandableSheet
            title={t('ctxByChannel')}
            items={view.categories}
            getKey={(row) => row.category}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            renderRow={(row) => (
              <SheetMetricRow
                label={formatContextCategoryLabel(row.category)}
                value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)})`}
              />
            )}
          />
        </div>
      ) : null}

      {subTab === 'models' ? (
        <div className="ctx-subpanel" role="tabpanel" data-testid="ctx-panel-models">
          {view.models.length > 0 || view.agents.length > 0 ? (
            <div className="tm-kpi-tiles">
              <div className="tm-kpi-tile">
                <span className="tm-kpi-tile__label">{t('ctxByModel')}</span>
                <strong className="tm-kpi-tile__val tm-diag-cell__val--accent">
                  {formatTokenCount(view.models.length)}
                </strong>
                <span className="ctx-health-tile-sub">
                  {formatUsd(view.lifetime.estimatedUsdSaved)}
                </span>
              </div>
              <div className="tm-kpi-tile">
                <span className="tm-kpi-tile__label">{t('ctxByAgent')}</span>
                <strong className="tm-kpi-tile__val tm-diag-cell__val--violet">
                  {formatTokenCount(view.agents.length)}
                </strong>
                <span className="ctx-health-tile-sub">
                  {t('ctxTokensUnit', { count: formatTokenCount(view.lifetime.tokensSaved) })}
                </span>
              </div>
            </div>
          ) : null}

          <ExpandableSheet
            title={t('ctxByModel')}
            items={view.models}
            getKey={(row) => row.model}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            renderRow={(row) => (
              <SheetMetricRow
                label={row.model}
                value={`${formatTokenCount(row.tokensSaved)} · ${formatUsd(row.savingsUsd)}`}
              />
            )}
          />

          <ExpandableSheet
            title={t('ctxByAgent')}
            items={view.agents}
            getKey={(row) => row.agent}
            showAllLabel={(count) => t('ctxShowAllCount', { count })}
            showLessLabel={t('ctxShowLess')}
            renderRow={(row) => (
              <SheetMetricRow
                label={row.agent}
                value={`${formatTokenCount(row.tokensSaved)} (${formatPercent(row.savingsPercent)})`}
              />
            )}
          />

          {fallbackPricedSessions > 0 ? (
            <div className="tm-callout" data-testid="ctx-fallback-pricing-note">
              <span>
                {t('ctxFallbackPricingNote', { count: formatTokenCount(fallbackPricedSessions) })}
              </span>
            </div>
          ) : null}

          {view.models.length === 0 && view.agents.length === 0 ? (
            <div className="ctx-sheet-card ctx-empty-panel">
              <div className="ctx-muted-note">{t('ctxNoModelsOrAgents')}</div>
            </div>
          ) : null}
        </div>
      ) : null}

      {subTab === 'audits' ? <ContextAuditsTab view={view} /> : null}

      <div className="ctx-footer-meta" data-testid="ctx-footer-meta">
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
  const rootRef = useRef<HTMLElement>(null);
  const isControlled = externalState !== undefined;
  const [internalState, setInternalState] = useState<PanelState>({ status: 'loading' });
  const [internalUpdatedAt, setInternalUpdatedAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const isCustomLoader = load !== loadContextMonitor;
  const effectiveRefresh = onRefresh ?? (isCustomLoader ? load : refreshContextMonitor);
  const effectiveState = isControlled ? externalState : internalState;
  const effectiveUpdatedAt = lastUpdatedAt !== undefined ? lastUpdatedAt : internalUpdatedAt;

  const scrollToTop = useCallback(() => {
    const scrollParent = rootRef.current?.closest('.system-resource-popover__scroll');
    if (scrollParent) {
      scrollParent.scrollTop = 0;
    }
  }, []);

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
    <section ref={rootRef} aria-label={t('ctxMonitorAria')} className="ctx-tab-root">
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
              Metrics populate automatically once a session executes reads, commands, or compressed
              context queries.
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
      {effectiveState.status === 'online' ? (
        <ContextPanel view={effectiveState.view} onScrollToTop={scrollToTop} />
      ) : null}
    </section>
  );
};
