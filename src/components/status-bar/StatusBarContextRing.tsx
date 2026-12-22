import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Minimize2, RotateCcw } from 'lucide-react';
import { formatTokenCount } from '../../lib/contextMonitor';
import { useMessages } from '../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../lib/i18n/messages/chatComposerTools';
import {
  formatContextTokenCount,
  type ContextBreakdownRow,
} from '../views/chat/contextUsageModel';
import './status-bar.css';
import './context-ring.css';

export interface ContextUsageBreakdown {
  messages: number;
  tools: number;
  memory: number;
  files: number;
  system?: number;
  totalUsedTokens?: number;
  windowTokens?: number;
  autoCompactAtTokens?: number;
  sessionSavedTokens?: number;
  savedRatio?: number;
  foldCount?: number;
}

export interface StatusBarContextRingProps {
  known?: boolean;
  showWhenUnknown?: boolean;
  postCompaction?: boolean;
  usedTokens: number;
  usedTokensExact?: number | null;
  contextWindowTokens: number;
  windowTokensExact?: number | null;
  percentageUnclamped?: number;
  critical?: boolean;
  estimated?: boolean;
  rows?: ContextBreakdownRow[];
  breakdown?: ContextUsageBreakdown;
  autoCompactAtTokens?: number;
  savedTokens?: number;
  savedPercent?: number;
  foldCount?: number;
  placement?: 'top' | 'bottom';
  size?: 'compact' | 'composer';
  source?: 'exact' | 'estimated';
  windowSource?: 'provider' | 'model-fallback';
  cachedTokens?: number;
  cacheHitPct?: number;
  hasSessionCtxData?: boolean;
  breakdownEstimated?: boolean;
  compactSupported?: boolean;
  compactionMode?: 'native' | 'deterministic';
  isCompacting?: boolean;
  compactDisabledReason?: string;
  compactLabel?: string;
  onCompact?: () => void;
  onFreshContext?: () => void;
  freshContextArmed?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  label?: string;
}

const RING_SIZE = 20;
const RING_STROKE = 2.4;
const COMPOSER_RING_SIZE = 16;
const COMPOSER_RING_STROKE = 2;
const POPOVER_WIDTH = 340;
const POPOVER_MARGIN = 12;
const HOVER_OPEN_DELAY_MS = 150;
const HOVER_CLOSE_DELAY_MS = 100;

const TONAL_SHADE_COUNT = 5;

type Severity = 'normal' | 'warning' | 'danger';
const resolveSeverity = (pct: number, critical?: boolean): Severity =>
  critical || pct >= 90 ? 'danger' : pct >= 75 ? 'warning' : 'normal';
const severityStrokeVar = (s: Severity): string =>
  s === 'danger' ? 'var(--danger)' : s === 'warning' ? 'var(--warning)' : 'var(--accent)';
const clampPct = (v: number): number =>
  Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;

function formatPct(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0';
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

interface DisplayRow {
  key: string;
  name: string;
  tokens: number;
  percentage: number;
  toneIndex: number;
}

export const StatusBarContextRing: React.FC<StatusBarContextRingProps> = ({
  known,
  showWhenUnknown = false,
  postCompaction = false,
  usedTokens,
  usedTokensExact,
  contextWindowTokens,
  windowTokensExact,
  percentageUnclamped,
  critical,
  estimated,
  rows = [],
  breakdown,
  autoCompactAtTokens,
  savedTokens = 0,
  savedPercent,
  foldCount = 0,
  placement = 'top',
  size = 'compact',
  source,
  windowSource,
  cachedTokens = 0,
  cacheHitPct,
  hasSessionCtxData,
  breakdownEstimated,
  compactSupported = true,
  compactionMode = 'native',
  isCompacting = false,
  compactDisabledReason,
  compactLabel,
  onCompact,
  onFreshContext,
  freshContextArmed = false,
  onOpenChange,
  className = '',
  label,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const [open, setOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const [, setResizeTick] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const popoverId = useId();

  const resolvedTitle = label ?? t('ctxRingTitle');
  const ringDim = size === 'composer' ? COMPOSER_RING_SIZE : RING_SIZE;
  const ringStroke = size === 'composer' ? COMPOSER_RING_STROKE : RING_STROKE;
  const ringRadius = (ringDim - ringStroke) / 2;
  const ringCircumference = 2 * Math.PI * ringRadius;

  const safeWindow =
    Number.isFinite(contextWindowTokens) && contextWindowTokens > 0
      ? contextWindowTokens
      : Math.max(breakdown?.windowTokens ?? 0, 0);
  const safeUsed = Math.max(
    0,
    Number.isFinite(usedTokens) ? usedTokens : (breakdown?.totalUsedTokens ?? 0)
  );
  const rawPct =
    typeof percentageUnclamped === 'number' && Number.isFinite(percentageUnclamped)
      ? Math.max(0, percentageUnclamped)
      : safeWindow > 0
        ? (safeUsed / safeWindow) * 100
        : 0;
  const visualPct = clampPct(rawPct);
  const displayPct = formatPct(rawPct);
  const roundedPct = Math.round(visualPct);
  const severity = resolveSeverity(rawPct, critical);
  const dashOffset = ringCircumference * (1 - visualPct / 100);
  const isEstimatedOccupancy = estimated === true || source === 'estimated';
  const approxPrefix = isEstimatedOccupancy ? '~' : '';

  const isKnown =
    known === undefined ? safeUsed > 0 || rawPct > 0 : Boolean(known);

  const safeCachedTokens =
    Number.isFinite(cachedTokens) && cachedTokens > 0 ? Math.min(Math.round(cachedTokens), safeUsed || Math.round(cachedTokens)) : 0;

  const effectiveSavedTokens = Math.max(0, breakdown?.sessionSavedTokens ?? savedTokens);
  const effectiveSavedPct = useMemo(() => {
    if (typeof savedPercent === 'number' && Number.isFinite(savedPercent)) {
      return Math.max(0, Math.min(100, Math.round(savedPercent)));
    }
    if (typeof breakdown?.savedRatio === 'number' && Number.isFinite(breakdown.savedRatio)) {
      const normalized =
        breakdown.savedRatio <= 1 ? breakdown.savedRatio * 100 : breakdown.savedRatio;
      return Math.max(0, Math.min(100, Math.round(normalized)));
    }
    return 0;
  }, [savedPercent, breakdown?.savedRatio]);

  const effectiveFoldCount = Math.max(0, breakdown?.foldCount ?? foldCount);
  const effectiveAutoCompactAt = Math.max(
    0,
    breakdown?.autoCompactAtTokens ?? autoCompactAtTokens ?? 0
  );
  const autoCompactPct =
    safeWindow > 0 && effectiveAutoCompactAt > 0
      ? clampPct((effectiveAutoCompactAt / safeWindow) * 100)
      : null;

  const { countedRows, deferredRows } = useMemo(() => {
    const counted: ContextBreakdownRow[] = [];
    const deferred: ContextBreakdownRow[] = [];
    for (const row of rows) {
      if (row.deferred) deferred.push(row);
      else counted.push(row);
    }
    return { countedRows: counted, deferredRows: deferred };
  }, [rows]);

  const { tableRows, isEstimatedTable } = useMemo<{
    tableRows: DisplayRow[];
    isEstimatedTable: boolean;
  }>(() => {
    if (countedRows.length > 0) {
      return {
        tableRows: countedRows.map((row, idx) => ({
          key: row.name,
          name: row.name,
          tokens: row.tokens,
          percentage: row.percentage,
          toneIndex: idx % TONAL_SHADE_COUNT,
        })),
        isEstimatedTable: false,
      };
    }

    if (!breakdown) {
      return { tableRows: [], isEstimatedTable: false };
    }

    const candidates: Array<{ key: string; name: string; tokens: number }> = [
      { key: 'system', name: t('ctxRingSystem'), tokens: Math.max(0, Math.round(breakdown.system ?? 0)) },
      { key: 'messages', name: t('ctxRingMessages'), tokens: Math.max(0, Math.round(breakdown.messages ?? 0)) },
      { key: 'tools', name: t('ctxRingTools'), tokens: Math.max(0, Math.round(breakdown.tools ?? 0)) },
      { key: 'memory', name: t('ctxRingMemory'), tokens: Math.max(0, Math.round(breakdown.memory ?? 0)) },
      { key: 'files', name: t('ctxRingFiles'), tokens: Math.max(0, Math.round(breakdown.files ?? 0)) },
    ]
      .filter((entry) => entry.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens);

    if (candidates.length === 0) {
      return { tableRows: [], isEstimatedTable: false };
    }

    return {
      tableRows: candidates.map((entry, idx) => ({
        key: entry.key,
        name: entry.name,
        tokens: entry.tokens,
        percentage:
          safeWindow > 0 ? Math.round((entry.tokens / safeWindow) * 1000) / 10 : 0,
        toneIndex: idx % TONAL_SHADE_COUNT,
      })),
      isEstimatedTable: breakdownEstimated !== false,
    };
  }, [countedRows, breakdown, breakdownEstimated, safeWindow, t]);

  const segmentedBarItems = useMemo(() => {
    if (severity !== 'normal' || tableRows.length === 0 || visualPct <= 0) {
      return [];
    }
    const rowTokenSum = tableRows.reduce((acc, row) => acc + Math.max(0, row.tokens), 0);
    if (rowTokenSum <= 0) return [];
    return tableRows.map((row) => ({
      key: row.key,
      toneIndex: row.toneIndex,
      widthPct: (row.tokens / rowTokenSum) * 100,
    }));
  }, [severity, tableRows, visualPct]);

  const savingsPillText =
    size !== 'composer' && effectiveSavedPct > 0
      ? `-${effectiveSavedPct}%`
      : size !== 'composer' && effectiveSavedTokens > 0
        ? `-${formatTokenCount(effectiveSavedTokens)}`
        : null;

  const clearHoverTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const setOpenState = useCallback(
    (next: boolean) => {
      setOpen((prev) => {
        if (prev === next) return prev;
        onOpenChange?.(next);
        return next;
      });
    },
    [onOpenChange]
  );

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearHoverTimers();
        setOpenState(false);
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        !target ||
        popoverRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      clearHoverTimers();
      setOpenState(false);
    };
    const onResize = () => {
      setAnchorRect(triggerRef.current?.getBoundingClientRect() ?? null);
      setResizeTick((tick) => tick + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open, clearHoverTimers, setOpenState]);

  if (!isKnown && !showWhenUnknown) {
    return null;
  }

  const handleMouseEnter = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open || openTimerRef.current !== null) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setAnchorRect(triggerRef.current?.getBoundingClientRect() ?? null);
      setOpenState(true);
    }, HOVER_OPEN_DELAY_MS);
  };

  const handleMouseLeave = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (!open || closeTimerRef.current !== null) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpenState(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  // Explicit click cancels pending timers and always opens (never toggles closed if hover just opened it).
  const handleClick = () => {
    clearHoverTimers();
    setAnchorRect(triggerRef.current?.getBoundingClientRect() ?? null);
    setOpenState(true);
  };

  const handleMouseDown = (event: React.MouseEvent) => {
    event.preventDefault();
  };

  const resolvedExactUsed =
    typeof usedTokensExact === 'number' && Number.isFinite(usedTokensExact) && usedTokensExact > 0
      ? usedTokensExact
      : usedTokensExact === null
        ? null
        : safeUsed > 0
          ? safeUsed
          : null;
  const resolvedExactWindow =
    typeof windowTokensExact === 'number' &&
    Number.isFinite(windowTokensExact) &&
    windowTokensExact > 0
      ? windowTokensExact
      : windowTokensExact === null
        ? null
        : safeWindow > 0
          ? safeWindow
          : null;

  const displayWindowTokens = resolvedExactWindow ?? (safeWindow > 0 ? safeWindow : null);
  const freeTokens =
    resolvedExactUsed !== null && displayWindowTokens !== null
      ? Math.max(0, displayWindowTokens - resolvedExactUsed)
      : !isKnown && !postCompaction && displayWindowTokens !== null
        ? displayWindowTokens
        : null;

  const renderTooltipSummary = (): string => {
    if (resolvedExactUsed !== null && displayWindowTokens !== null) {
      return `${formatContextTokenCount(resolvedExactUsed)}/${formatContextTokenCount(displayWindowTokens)} (${displayPct}%)`;
    }
    if (!isKnown && displayWindowTokens !== null) {
      return postCompaction
        ? t('ctxRingCompactedSubline', { window: formatContextTokenCount(displayWindowTokens) })
        : `0/${formatContextTokenCount(displayWindowTokens)} (0%)`;
    }
    return `${displayPct}%`;
  };

  const renderSublineText = (): string => {
    if (!isKnown && displayWindowTokens !== null) {
      if (postCompaction) {
        return t('ctxRingCompactedSubline', {
          window: formatContextTokenCount(displayWindowTokens),
        });
      }
      return t('ctxRingSubline', {
        used: '0',
        window: formatContextTokenCount(displayWindowTokens),
      });
    }
    if (resolvedExactUsed !== null && displayWindowTokens !== null) {
      const base = t('ctxRingSubline', {
        used: formatContextTokenCount(resolvedExactUsed),
        window: formatContextTokenCount(displayWindowTokens),
      });
      if (safeCachedTokens > 0) {
        return `${base} · ${t('ctxRingSublineCached', {
          tokens: formatContextTokenCount(safeCachedTokens),
        })}`;
      }
      return base;
    }
    return `${displayPct}%`;
  };

  const renderPopover = () => {
    if (!open || typeof document === 'undefined') return null;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1366;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 840;
    const preferredLeft =
      size === 'composer' && anchorRect
        ? anchorRect.right - POPOVER_WIDTH
        : (anchorRect?.left ?? POPOVER_MARGIN);
    const clampedLeft = Math.max(
      POPOVER_MARGIN,
      Math.min(preferredLeft, Math.max(POPOVER_MARGIN, vw - POPOVER_WIDTH - POPOVER_MARGIN))
    );
    const posStyle: React.CSSProperties =
      placement === 'top'
        ? {
            left: `${Math.round(clampedLeft)}px`,
            bottom: `${Math.round(Math.max(32, vh - (anchorRect?.top ?? vh - 32) + 8))}px`,
            width: `${POPOVER_WIDTH}px`,
          }
        : {
            left: `${Math.round(clampedLeft)}px`,
            top: `${Math.round(Math.min(vh - 120, Math.max(POPOVER_MARGIN, (anchorRect?.bottom ?? vh) + 8)))}px`,
            width: `${POPOVER_WIDTH}px`,
          };

    const showCompactAction = Boolean(onCompact);
    const showFreshAction = Boolean(onFreshContext);
    const compactDisabled = isCompacting || (!compactSupported && !onCompact);
    const compactTooltip = compactDisabled
      ? (compactDisabledReason ?? t('ctxRingCompactDisabledHint'))
      : compactionMode === 'deterministic'
        ? t('ctxRingCompactDeterministicHint')
        : (compactLabel ?? t('ctxRingCompactBtn'));
    const cacheDisplay =
      typeof cacheHitPct === 'number' && Number.isFinite(cacheHitPct) && cacheHitPct > 0
        ? `${Math.round(cacheHitPct)}%`
        : '0%';
    const provenanceExact = isKnown && !isEstimatedOccupancy;
    const provenanceLabel = !isKnown
      ? postCompaction
        ? t('ctxRingCompactedBadge')
        : t('ctxRingReadyBadge')
      : provenanceExact
        ? t('ctxRingExact')
        : t('ctxRingEstimated');
    const heroPctText = !isKnown ? (postCompaction ? '—' : '0%') : `${approxPrefix}${displayPct}%`;
    const showEstimatedFallbackCaption = isKnown && estimated === true && tableRows.length === 0;

    return createPortal(
      <div
        ref={popoverRef}
        id={popoverId}
        role="dialog"
        aria-label={resolvedTitle}
        data-testid="context-ring-popover"
        data-placement={placement}
        className="kite-floating-card kite-ctx-ring-popover"
        style={posStyle}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onMouseDown={handleMouseDown}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="kite-ctx-ring-popover__header">
          <span className="kite-ctx-ring-popover__title">{resolvedTitle}</span>
          <span
            data-testid="context-ring-provenance"
            data-exact={provenanceExact ? 'true' : 'false'}
            className="kite-ctx-ring-badge"
          >
            {provenanceLabel}
          </span>
        </div>

        <div className="kite-ctx-ring-hero">
          <div className="kite-ctx-ring-hero__top">
            <span
              data-testid="context-ring-hero-pct"
              data-severity={severity}
              className="kite-ctx-ring-hero__pct"
            >
              {heroPctText}
            </span>
            {freeTokens !== null && (
              <span
                data-testid="context-ring-free"
                data-severity={freeTokens === 0 ? severity : 'normal'}
                className="kite-ctx-ring-hero__free"
              >
                {t('ctxRingFree', { tokens: formatContextTokenCount(freeTokens) })}
              </span>
            )}
          </div>
          <div
            data-testid="context-ring-summary"
            data-severity={severity}
            className="kite-ctx-ring-hero__subline"
          >
            {renderSublineText()}
          </div>
          {windowSource === 'model-fallback' && (
            <p data-testid="context-ring-window-fallback" className="kite-ctx-ring-hint">
              {t('ctxRingWindowFallbackHint')}
            </p>
          )}
        </div>

        <div className="kite-ctx-ring-meter">
          <div
            className="kite-ctx-ring-meter__track"
            role="progressbar"
            aria-valuenow={roundedPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('ctxRingProgressAria')}
          >
            <div
              data-testid="context-ring-meter-fill"
              data-severity={severity}
              data-segmented={segmentedBarItems.length > 0 ? 'true' : 'false'}
              className="kite-ctx-ring-meter__fill"
              style={{ width: `${visualPct}%` }}
            >
              {segmentedBarItems.map((seg) => (
                <span
                  key={seg.key}
                  className="kite-ctx-ring-meter__segment"
                  data-tone={seg.toneIndex}
                  style={{ width: `${seg.widthPct}%` }}
                />
              ))}
            </div>
          </div>
          {autoCompactPct !== null && (
            <span
              data-testid="context-ring-autocompact-marker"
              className="kite-ctx-ring-meter__marker"
              style={{ left: `${autoCompactPct}%` }}
              title={t('ctxRingAutoCompactTitle', {
                tokens: formatContextTokenCount(effectiveAutoCompactAt),
              })}
              aria-hidden="true"
            />
          )}
          {effectiveAutoCompactAt > 0 && (
            <div className="kite-ctx-ring-meter__caption">
              <span data-testid="context-ring-autocompact-caption">
                {t('ctxRingAutoCompactInline', {
                  tokens: formatContextTokenCount(effectiveAutoCompactAt),
                })}
              </span>
            </div>
          )}
        </div>

        {tableRows.length > 0 && (
          <div className="kite-ctx-ring-section">
            <div className="kite-ctx-ring-table" data-testid="context-ring-categories">
              {tableRows.map((row) => (
                <div
                  key={row.key}
                  data-testid={`context-ring-row-${row.key}`}
                  className="kite-ctx-ring-table__row"
                >
                  <span className="kite-ctx-ring-table__label">
                    <span
                      className="kite-ctx-ring-swatch"
                      data-tone={row.toneIndex}
                      aria-hidden="true"
                    />
                    <span className="kite-ctx-ring-table__name">{row.name}</span>
                  </span>
                  <span className="kite-ctx-ring-table__tokens">
                    {formatContextTokenCount(row.tokens)}
                  </span>
                  <span className="kite-ctx-ring-table__pct">{formatPct(row.percentage)}%</span>
                </div>
              ))}
            </div>
            {isEstimatedTable && (
              <p data-testid="context-ring-breakdown-hint" className="kite-ctx-ring-hint">
                {t('ctxRingBreakdownEstimateHint')}
              </p>
            )}
          </div>
        )}

        {deferredRows.length > 0 && (
          <div className="kite-ctx-ring-deferred" data-testid="context-ring-deferred">
            <p className="kite-ctx-ring-deferred__caption">{t('ctxRingDeferredNote')}</p>
            <div className="kite-ctx-ring-table kite-ctx-ring-table--muted">
              {deferredRows.map((row) => (
                <div
                  key={`deferred-${row.name}`}
                  data-testid={`context-ring-deferred-${row.name}`}
                  className="kite-ctx-ring-table__row"
                >
                  <span className="kite-ctx-ring-table__label">
                    <span className="kite-ctx-ring-swatch kite-ctx-ring-swatch--muted" aria-hidden="true" />
                    <span className="kite-ctx-ring-table__name">{row.name}</span>
                  </span>
                  <span className="kite-ctx-ring-table__tokens">
                    {formatContextTokenCount(row.tokens)}
                  </span>
                  <span className="kite-ctx-ring-table__pct">—</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {showEstimatedFallbackCaption && (
          <p data-testid="context-ring-estimated-note" className="kite-ctx-ring-note">
            {t('ctxRingEstimatedFromLast')}
          </p>
        )}

        {hasSessionCtxData === true ? (
          <div
            data-testid="context-ring-session-row"
            className="kite-ctx-ring-telemetry"
            aria-label={t('ctxRingTelemetryLabel')}
          >
            <div className="kite-ctx-ring-telemetry__heading">{t('ctxRingTelemetryLabel')}</div>
            <div className="kite-ctx-ring-telemetry__grid">
              <div className="kite-ctx-ring-metric">
                <span className="kite-ctx-ring-metric__label">{t('ctxRingMetricSaved')}</span>
                <span className="kite-ctx-ring-metric__value" data-testid="context-ring-metric-saved">
                  {formatContextTokenCount(effectiveSavedTokens)}
                </span>
              </div>
              <div className="kite-ctx-ring-metric">
                <span className="kite-ctx-ring-metric__label">{t('ctxRingMetricFolds')}</span>
                <span className="kite-ctx-ring-metric__value" data-testid="context-ring-metric-folds">
                  {effectiveFoldCount}
                </span>
              </div>
              <div className="kite-ctx-ring-metric">
                <span className="kite-ctx-ring-metric__label">{t('ctxRingMetricCache')}</span>
                <span className="kite-ctx-ring-metric__value" data-testid="context-ring-metric-cache">
                  {cacheDisplay}
                </span>
              </div>
            </div>
          </div>
        ) : hasSessionCtxData === false ? (
          <div
            data-testid="context-ring-no-session-data"
            className="kite-ctx-ring-telemetry kite-ctx-ring-telemetry--empty"
          >
            {t('ctxRingNoSessionData')}
          </div>
        ) : null}

        {(showCompactAction || showFreshAction) && (
          <div className="kite-ctx-ring-actions">
            {showCompactAction && (
              <button
                type="button"
                data-testid="context-ring-compact-btn"
                disabled={compactDisabled}
                title={compactTooltip}
                className="kite-ctx-ring-btn kite-ctx-ring-btn--tonal"
                onMouseDown={handleMouseDown}
                onClick={() => {
                  if (compactDisabled || !onCompact) return;
                  clearHoverTimers();
                  onCompact();
                  setOpenState(false);
                }}
              >
                <Minimize2 size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{isCompacting ? t('ctxRingCompactingBtn') : t('ctxRingCompactBtn')}</span>
              </button>
            )}
            {showFreshAction && onFreshContext && (
              <button
                type="button"
                data-testid="context-ring-fresh-context-btn"
                data-armed={freshContextArmed ? 'true' : 'false'}
                title={
                  freshContextArmed
                    ? t('ctxRingFreshContextCancelTitle')
                    : t('ctxRingFreshContextTitle')
                }
                className="kite-ctx-ring-btn kite-ctx-ring-btn--ghost"
                onMouseDown={handleMouseDown}
                onClick={() => {
                  clearHoverTimers();
                  onFreshContext();
                  setOpenState(false);
                }}
              >
                <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {freshContextArmed ? t('ctxRingFreshContextArmed') : t('ctxRingFreshContextBtn')}
                </span>
              </button>
            )}
          </div>
        )}
      </div>,
      document.body
    );
  };

  const triggerClass =
    size === 'composer'
      ? `kite-ctx-ring-trigger size-7 kite-statusbar-tabular rounded-control${open ? ' kite-ctx-ring-trigger--active' : ''}${className ? ` ${className}` : ''}`
      : `kite-statusbar-btn kite-statusbar-tabular${open ? ' kite-statusbar-btn--active' : ''}${className ? ` ${className}` : ''}`;

  return (
    <span
      className="kite-ctx-ring-wrapper"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        ref={triggerRef}
        type="button"
        className={triggerClass}
        data-testid={size === 'composer' ? 'composer-context-ring' : 'statusbar-context-ring'}
        data-severity={severity}
        data-source={source}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`${resolvedTitle}: ${approxPrefix}${displayPct}%`}
        title={`${resolvedTitle}: ${renderTooltipSummary()}`}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
      >
        <svg
          width={ringDim}
          height={ringDim}
          viewBox={`0 0 ${ringDim} ${ringDim}`}
          className="shrink-0 -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx={ringDim / 2}
            cy={ringDim / 2}
            r={ringRadius}
            fill="none"
            stroke="var(--vl-stroke-strong)"
            strokeWidth={ringStroke}
          />
          <circle
            data-testid="context-ring-arc"
            cx={ringDim / 2}
            cy={ringDim / 2}
            r={ringRadius}
            fill="none"
            stroke={severityStrokeVar(severity)}
            strokeWidth={ringStroke}
            strokeLinecap="round"
            strokeDasharray={ringCircumference}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 220ms ease, stroke 220ms ease' }}
          />
        </svg>
        {size !== 'composer' && (
          <span data-testid="context-ring-pct">
            {approxPrefix}
            {roundedPct}%
          </span>
        )}
        {savingsPillText && (
          <span
            data-testid="context-ring-savings-pill"
            className="px-1.5 py-0.5 rounded-full bg-[var(--accent-tint)] text-[var(--text-primary)]"
          >
            {savingsPillText}
          </span>
        )}
      </button>
      {renderPopover()}
    </span>
  );
};

export default StatusBarContextRing;
