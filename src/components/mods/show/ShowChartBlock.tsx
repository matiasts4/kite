import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import {
  computeNiceTicks,
  computeZoomWindow,
  createUnitFormatter,
  prepareChartSeries,
  tableToCsv,
  type PreparedChartData,
  type PreparedDonutSlice,
} from '../../../lib/show/chartUtils';
import type { ShowChartBlock as ShowChartBlockType, ShowTableCell } from '../../../lib/show/types';
import './show-blocks-data.css';

type CartesianChartMode = 'line' | 'area' | 'bar';
type ModsPrimaryKey = keyof typeof modsPrimaryMessages.en;

const CARTESIAN_MODES: ReadonlyArray<{ mode: CartesianChartMode; labelKey: ModsPrimaryKey }> = [
  { mode: 'line', labelKey: 'showChartModeLine' },
  { mode: 'area', labelKey: 'showChartModeArea' },
  { mode: 'bar', labelKey: 'showChartModeBar' },
];

function toCsvCell(val: unknown): ShowTableCell {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
  return String(val);
}

export interface ShowChartBlockProps {
  block: ShowChartBlockType;
}

const SVG_W = 560;

function pickSparseIndices(length: number, maxLabels = 7): Set<number> {
  const result = new Set<number>();
  if (length <= 0) return result;
  if (length <= maxLabels) {
    for (let i = 0; i < length; i += 1) result.add(i);
    return result;
  }
  const step = Math.ceil((length - 1) / (maxLabels - 1));
  for (let i = 0; i < length; i += step) result.add(i);
  result.add(length - 1);
  return result;
}

function buildLineSegments(points: Array<{ x: number; y: number } | null>): string[] {
  const paths: string[] = [];
  let current: Array<{ x: number; y: number }> = [];
  for (const pt of points) {
    if (pt) {
      current.push(pt);
    } else if (current.length > 0) {
      paths.push(
        current.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
      );
      current = [];
    }
  }
  if (current.length > 0) {
    paths.push(
      current.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
    );
  }
  return paths;
}

function buildAreaSegments(
  points: Array<{ x: number; y: number } | null>,
  baselineY: number
): string[] {
  const paths: string[] = [];
  let current: Array<{ x: number; y: number }> = [];
  const flush = () => {
    if (current.length < 2) {
      current = [];
      return;
    }
    const line = current
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const last = current[current.length - 1];
    const first = current[0];
    paths.push(`${line} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`);
    current = [];
  };
  for (const pt of points) {
    if (pt) current.push(pt);
    else flush();
  }
  flush();
  return paths;
}

function describeDonutArc(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startDeg: number,
  endDeg: number
): string {
  const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const x1 = cx + outerR * Math.cos(toRad(startDeg));
  const y1 = cy + outerR * Math.sin(toRad(startDeg));
  const x2 = cx + outerR * Math.cos(toRad(endDeg));
  const y2 = cy + outerR * Math.sin(toRad(endDeg));
  const x3 = cx + innerR * Math.cos(toRad(endDeg));
  const y3 = cy + innerR * Math.sin(toRad(endDeg));
  const x4 = cx + innerR * Math.cos(toRad(startDeg));
  const y4 = cy + innerR * Math.sin(toRad(startDeg));
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ');
}

const DonutView: React.FC<{
  slices: PreparedDonutSlice[];
  unit: string | undefined;
  hoverSlice: number | null;
  onHoverSlice: (idx: number | null) => void;
}> = ({ slices, unit, hoverSlice, onHoverSlice }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  const formatter = useMemo(() => createUnitFormatter(unit, total), [unit, total]);
  const active = hoverSlice !== null ? slices[hoverSlice] ?? null : null;

  let cursorDeg = 0;
  const arcs = slices.map((slice, idx) => {
    const sweep = total > 0 ? (slice.value / total) * 360 : 0;
    const start = cursorDeg;
    const end = cursorDeg + sweep;
    cursorDeg = end;
    return { slice, idx, start, end, sweep };
  });

  return (
    <div className="show-chart__donut-wrap" data-testid="show-chart-donut">
      <svg className="show-chart__donut-svg" viewBox="0 0 180 180" role="img" aria-label={t('showChartDonutAria')}>
        {arcs.map(({ slice, idx, start, end, sweep }) => {
          const dimmed = hoverSlice !== null && hoverSlice !== idx;
          const cls = `show-chart__donut-arc show-series--${slice.colorIndex % 8}${dimmed ? ' show-chart__donut-arc--dim' : ''}`;
          if (sweep >= 359.5) {
            return (
              <path
                key={slice.label}
                d={`${describeDonutArc(90, 90, 74, 48, 0, 180)} ${describeDonutArc(90, 90, 74, 48, 180, 359.99)}`}
                className={cls}
                data-testid="show-donut-slice"
                onMouseEnter={() => onHoverSlice(idx)}
                onMouseLeave={() => onHoverSlice(null)}
              />
            );
          }
          return (
            <path
              key={slice.label}
              d={describeDonutArc(90, 90, 74, 48, start, end)}
              className={cls}
              data-testid="show-donut-slice"
              onMouseEnter={() => onHoverSlice(idx)}
              onMouseLeave={() => onHoverSlice(null)}
            />
          );
        })}
        <text x="90" y="87" className="show-chart__donut-center-val" data-testid="show-donut-center-val">
          {active ? `${active.percent.toFixed(1)}%` : formatter.format(total)}
        </text>
        <text x="90" y="103" className="show-chart__donut-center-lbl">
          {active ? active.label.slice(0, 16) : t('total')}
        </text>
      </svg>

      <div className="show-chart__donut-list">
        {slices.map((slice, idx) => (
          <button
            key={slice.label}
            type="button"
            className={`show-chart__donut-row${hoverSlice === idx ? ' show-chart__donut-row--active' : ''}`}
            onMouseEnter={() => onHoverSlice(idx)}
            onMouseLeave={() => onHoverSlice(null)}
            onFocus={() => onHoverSlice(idx)}
            onBlur={() => onHoverSlice(null)}
          >
            <span className="show-chart__donut-name">
              <span className={`show-chart__swatch show-series--${slice.colorIndex % 8}`} />
              <span>{slice.label}</span>
            </span>
            <span className="show-chart__donut-metrics">
              <span>{formatter.format(slice.value)}</span>
              <span>{slice.percent.toFixed(1)}%</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

export const ShowChartBlock: React.FC<ShowChartBlockProps> = ({ block }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const uid = useId().replace(/:/g, '');
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(() => new Set());
  const [windowRange, setWindowRange] = useState<[number, number] | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverSlice, setHoverSlice] = useState<number | null>(null);
  const [overrideKind, setOverrideKind] = useState<CartesianChartMode | null>(null);
  const [copiedCsv, setCopiedCsv] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setOverrideKind(null);
  }, [block]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const canSwitchCartesianMode = block.kind !== 'donut' && !block.horizontal;
  const effectiveBlock = useMemo<ShowChartBlockType>(
    () =>
      canSwitchCartesianMode && overrideKind
        ? { ...block, kind: overrideKind }
        : block,
    [block, canSwitchCartesianMode, overrideKind]
  );

  const prepared: PreparedChartData = useMemo(
    () => prepareChartSeries(effectiveBlock, hiddenSeries, windowRange),
    [effectiveBlock, hiddenSeries, windowRange]
  );

  const handleCopyCsv = async () => {
    const xCol = block.x || 'x';
    const cols = [xCol, ...prepared.allSeriesKeys];
    const rawRows = Array.isArray(block.rows) ? block.rows : [];
    const csvRows: ShowTableCell[][] = rawRows.map((row) => [
      toCsvCell(row?.[xCol]),
      ...prepared.allSeriesKeys.map((key) => toCsvCell(row?.[key])),
    ]);
    const csv = tableToCsv(cols, csvRows);
    try {
      await navigator.clipboard?.writeText(csv);
      setCopiedCsv(true);
    } catch (err) {
      console.warn('[ShowChartBlock] Failed copying CSV to clipboard:', err);
      setCopiedCsv(true);
    }
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedCsv(false), 1800);
  };

  const ticks = useMemo(
    () => (prepared.ticks.length >= 2 ? prepared.ticks : computeNiceTicks(prepared.yMin, prepared.yMax, 4)),
    [prepared]
  );

  const toggleSeries = (key: string) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const canZoom = prepared.kind !== 'donut' && prepared.totalPoints >= 4;
  const svgHeight = Math.max(180, Math.min(360, block.height ?? (prepared.horizontal ? 240 : 220)));

  const padL = prepared.horizontal ? 96 : 52;
  const padR = prepared.horizontal && prepared.showValues ? 46 : 16;
  const padT = 16;
  const padB = 28;
  const plotW = Math.max(120, SVG_W - padL - padR);
  const plotH = Math.max(90, svgHeight - padT - padB);

  const yMin = ticks[0] ?? prepared.yMin;
  const yMax = ticks[ticks.length - 1] ?? prepared.yMax;
  const ySpan = yMax - yMin || 1;
  const mapY = (val: number) => padT + plotH - ((val - yMin) / ySpan) * plotH;
  const mapHorizX = (val: number) => padL + ((val - yMin) / ySpan) * plotW;

  const catCount = prepared.categories.length;
  const sparseX = useMemo(() => pickSparseIndices(catCount), [catCount]);
  const visibleSeries = prepared.series.filter((s) => !s.hidden);

  const xForIndex = (idx: number) => {
    if (catCount <= 1) return padL + plotW / 2;
    if (prepared.kind === 'bar') {
      const slot = plotW / catCount;
      return padL + slot * (idx + 0.5);
    }
    return padL + (idx / (catCount - 1)) * plotW;
  };

  const tooltipLeftPct =
    hoverIdx !== null && catCount > 0
      ? Math.max(16, Math.min(84, ((xForIndex(hoverIdx) / SVG_W) * 100)))
      : 50;

  return (
    <section className="show-block show-chart" data-testid="show-chart-block">
      <header className="show-chart__toolbar">
        <div className="show-block__title-row">
          {block.title ? <h3 className="show-block__title">{block.title}</h3> : null}
          {prepared.percent ? <span className="show-block__badge">100%</span> : null}
        </div>

        <div className="show-chart__legend">
          {prepared.kind !== 'donut' &&
            prepared.allSeriesKeys.map((key, idx) => {
              const isHidden = hiddenSeries.has(key);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={!isHidden}
                  className={`show-chart__legend-pill${isHidden ? ' show-chart__legend-pill--hidden' : ''}`}
                  onClick={() => toggleSeries(key)}
                  data-testid={`show-chart-legend-${key}`}
                >
                  <span className={`show-chart__swatch show-series--${idx % 8}`} />
                  <span>{key}</span>
                </button>
              );
            })}

          {canSwitchCartesianMode ? (
            <div className="show-segmented" role="group" aria-label={t('showChartTypeAria')}>
              {CARTESIAN_MODES.map(({ mode, labelKey }) => (
                <button
                  key={mode}
                  type="button"
                  className="show-segmented__item"
                  aria-pressed={prepared.kind === mode}
                  onClick={() => setOverrideKind(mode)}
                  data-testid={`show-chart-mode-${mode}`}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
          ) : null}

          {canZoom ? (
            <div className="show-zoom-group" role="group" aria-label={t('showChartZoomAria')}>
              <button
                type="button"
                className="show-zoom-btn"
                onClick={() => setWindowRange((cur) => computeZoomWindow(cur, prepared.totalPoints, false))}
                disabled={windowRange === null}
                aria-label={t('showChartZoomOut')}
              >
                −
              </button>
              <button
                type="button"
                className="show-zoom-btn"
                onClick={() => setWindowRange((cur) => computeZoomWindow(cur, prepared.totalPoints, true))}
                aria-label={t('showChartZoomIn')}
              >
                +
              </button>
              <button
                type="button"
                className="show-zoom-btn"
                onClick={() => setWindowRange(null)}
                disabled={windowRange === null}
              >
                {t('reset')}
              </button>
            </div>
          ) : null}

          <button
            type="button"
            className={`show-table__btn show-chart__csv-btn${copiedCsv ? ' show-table__btn--ok' : ''}`}
            onClick={() => void handleCopyCsv()}
            disabled={!Array.isArray(block.rows) || block.rows.length === 0}
            data-testid="show-chart-copy-csv"
          >
            {copiedCsv ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            <span>{copiedCsv ? t('copied') : t('copyCsv')}</span>
          </button>
        </div>
      </header>

      {prepared.kind === 'donut' ? (
        <div className="show-chart__stage">
          {prepared.donutSlices.length === 0 ? (
            <div className="show-blueprint__meta">{t('showChartNoPositiveData')}</div>
          ) : (
            <DonutView
              slices={prepared.donutSlices}
              unit={block.unit}
              hoverSlice={hoverSlice}
              onHoverSlice={setHoverSlice}
            />
          )}
        </div>
      ) : (
        <div
          className="show-chart__stage"
          onMouseLeave={() => setHoverIdx(null)}
        >
          {hoverIdx !== null && prepared.categories[hoverIdx] !== undefined ? (
            <div
              className="show-chart__tooltip"
              style={{ '--show-tip-left': `${tooltipLeftPct.toFixed(1)}%` } as React.CSSProperties}
              data-testid="show-chart-tooltip"
            >
              <div className="show-chart__tooltip-title">{prepared.categories[hoverIdx]}</div>
              {visibleSeries.map((s) => {
                const rawVal = s.values[hoverIdx];
                const plotVal = prepared.percent ? s.plotValues[hoverIdx] : rawVal;
                return (
                  <div key={s.key} className="show-chart__tooltip-row">
                    <span className="show-chart__tooltip-series">
                      <span className={`show-chart__swatch show-series--${s.colorIndex % 8}`} />
                      <span>{s.key}</span>
                    </span>
                    <span className="show-chart__tooltip-val">
                      {plotVal === null || plotVal === undefined
                        ? '—'
                        : prepared.unitFormatter.format(plotVal)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}

          <svg
            className="show-chart__svg"
            viewBox={`0 0 ${SVG_W} ${svgHeight}`}
            role="img"
            aria-label={block.title || t('showChartKindAria', { kind: prepared.kind })}
            data-testid={`show-chart-svg-${prepared.kind}`}
          >
            <defs>
              {visibleSeries.map((s) => (
                <linearGradient
                  key={s.key}
                  id={`${uid}-grad-${s.colorIndex}`}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop offset="0%" stopColor="currentColor" stopOpacity="0.34" />
                  <stop offset="58%" stopColor="currentColor" stopOpacity="0.1" />
                  <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              ))}
            </defs>

            {prepared.kind === 'bar' && prepared.horizontal ? (
              <g>
                {ticks.map((tick) => {
                  const tx = mapHorizX(tick);
                  return (
                    <g key={tick}>
                      <line x1={tx} y1={padT} x2={tx} y2={padT + plotH} className="show-chart__grid-line" />
                      <text x={tx} y={padT + plotH + 16} textAnchor="middle" className="show-chart__tick-label">
                        {prepared.unitFormatter.format(tick)}
                      </text>
                    </g>
                  );
                })}
                <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} className="show-chart__axis-line" />
                {prepared.categories.map((cat, cIdx) => {
                  const slotH = plotH / Math.max(1, catCount);
                  const groupPad = Math.max(4, slotH * 0.16);
                  const usableH = Math.max(8, slotH - groupPad * 2);
                  const yTop = padT + cIdx * slotH + groupPad;
                  const zeroX = mapHorizX(Math.max(yMin, Math.min(yMax, 0)));
                  let stackAcc = 0;

                  return (
                    <g
                      key={`${cat}-${cIdx}`}
                      onMouseEnter={() => setHoverIdx(cIdx)}
                    >
                      <text
                        x={padL - 8}
                        y={padT + (cIdx + 0.5) * slotH + 3.5}
                        textAnchor="end"
                        className="show-chart__tick-label"
                      >
                        {cat.length > 13 ? `${cat.slice(0, 12)}…` : cat}
                      </text>
                      {prepared.stacked
                        ? visibleSeries.map((s) => {
                            const val = Math.max(0, s.plotValues[cIdx] ?? 0);
                            const xStart = mapHorizX(stackAcc);
                            stackAcc += val;
                            const xEnd = mapHorizX(stackAcc);
                            const barW = Math.max(0, xEnd - xStart);
                            const dimmed = hoverIdx !== null && hoverIdx !== cIdx;
                            return (
                              <rect
                                key={s.key}
                                x={xStart}
                                y={yTop}
                                width={barW}
                                height={usableH}
                                rx="3"
                                className={`show-chart__bar show-series--${s.colorIndex % 8}${dimmed ? ' show-chart__bar--dim' : ''}`}
                                data-testid="show-chart-bar"
                              />
                            );
                          })
                        : visibleSeries.map((s, sIdx) => {
                            const val = s.values[cIdx] ?? 0;
                            const subH = usableH / Math.max(1, visibleSeries.length);
                            const barY = yTop + sIdx * subH + 1;
                            const valX = mapHorizX(val);
                            const bx = Math.min(zeroX, valX);
                            const bw = Math.max(2, Math.abs(valX - zeroX));
                            const dimmed = hoverIdx !== null && hoverIdx !== cIdx;
                            return (
                              <g key={s.key}>
                                <rect
                                  x={bx}
                                  y={barY}
                                  width={bw}
                                  height={Math.max(4, subH - 2)}
                                  rx="4"
                                  className={`show-chart__bar show-series--${s.colorIndex % 8}${dimmed ? ' show-chart__bar--dim' : ''}`}
                                  data-testid="show-chart-bar"
                                />
                                {prepared.showValues ? (
                                  <text
                                    x={bx + bw + 5}
                                    y={barY + Math.max(4, subH - 2) / 2 + 3.5}
                                    className="show-chart__value-label"
                                  >
                                    {prepared.unitFormatter.format(val)}
                                  </text>
                                ) : null}
                              </g>
                            );
                          })}
                      <rect
                        x={padL}
                        y={padT + cIdx * slotH}
                        width={plotW}
                        height={slotH}
                        className="show-chart__hit"
                      />
                    </g>
                  );
                })}
              </g>
            ) : (
              <g>
                {ticks.map((tick) => {
                  const ty = mapY(tick);
                  return (
                    <g key={tick}>
                      <line x1={padL} y1={ty} x2={padL + plotW} y2={ty} className="show-chart__grid-line" />
                      <text x={padL - 8} y={ty + 3.5} textAnchor="end" className="show-chart__tick-label">
                        {prepared.unitFormatter.format(tick)}
                      </text>
                    </g>
                  );
                })}

                <line
                  x1={padL}
                  y1={padT + plotH}
                  x2={padL + plotW}
                  y2={padT + plotH}
                  className="show-chart__axis-line"
                />

                {prepared.categories.map((cat, idx) =>
                  sparseX.has(idx) ? (
                    <text
                      key={`${cat}-${idx}`}
                      x={xForIndex(idx)}
                      y={padT + plotH + 17}
                      textAnchor="middle"
                      className="show-chart__tick-label"
                    >
                      {cat.length > 10 ? `${cat.slice(0, 9)}…` : cat}
                    </text>
                  ) : null
                )}

                {prepared.kind === 'bar'
                  ? prepared.categories.map((cat, cIdx) => {
                      const slotW = plotW / Math.max(1, catCount);
                      const groupPad = Math.max(4, slotW * 0.18);
                      const usableW = Math.max(8, slotW - groupPad * 2);
                      const xLeft = padL + cIdx * slotW + groupPad;
                      const zeroY = mapY(Math.max(yMin, Math.min(yMax, 0)));
                      let stackAcc = 0;

                      return (
                        <g key={`${cat}-${cIdx}`}>
                          {prepared.stacked
                            ? visibleSeries.map((s) => {
                                const val = Math.max(0, s.plotValues[cIdx] ?? 0);
                                const yBot = mapY(stackAcc);
                                stackAcc += val;
                                const yTop = mapY(stackAcc);
                                const dimmed = hoverIdx !== null && hoverIdx !== cIdx;
                                return (
                                  <rect
                                    key={s.key}
                                    x={xLeft}
                                    y={yTop}
                                    width={usableW}
                                    height={Math.max(0, yBot - yTop)}
                                    rx="3"
                                    className={`show-chart__bar show-series--${s.colorIndex % 8}${dimmed ? ' show-chart__bar--dim' : ''}`}
                                    data-testid="show-chart-bar"
                                  />
                                );
                              })
                            : visibleSeries.map((s, sIdx) => {
                                const val = s.values[cIdx] ?? 0;
                                const subW = usableW / Math.max(1, visibleSeries.length);
                                const bx = xLeft + sIdx * subW + 1;
                                const valY = mapY(val);
                                const by = Math.min(zeroY, valY);
                                const bh = Math.max(2, Math.abs(zeroY - valY));
                                const dimmed = hoverIdx !== null && hoverIdx !== cIdx;
                                return (
                                  <g key={s.key}>
                                    <rect
                                      x={bx}
                                      y={by}
                                      width={Math.max(4, subW - 2)}
                                      height={bh}
                                      rx="4"
                                      className={`show-chart__bar show-series--${s.colorIndex % 8}${dimmed ? ' show-chart__bar--dim' : ''}`}
                                      data-testid="show-chart-bar"
                                    />
                                    {prepared.showValues ? (
                                      <text
                                        x={bx + Math.max(4, subW - 2) / 2}
                                        y={by - 4}
                                        textAnchor="middle"
                                        className="show-chart__value-label"
                                      >
                                        {prepared.unitFormatter.format(val)}
                                      </text>
                                    ) : null}
                                  </g>
                                );
                              })}
                        </g>
                      );
                    })
                  : visibleSeries.map((s) => {
                      const pts = s.values.map((val, idx) =>
                        val === null ? null : { x: xForIndex(idx), y: mapY(val) }
                      );
                      const linePaths = buildLineSegments(pts);
                      const areaPaths =
                        prepared.kind === 'area' ? buildAreaSegments(pts, padT + plotH) : [];

                      return (
                        <g key={s.key} className={`show-series--${s.colorIndex % 8}`}>
                          {areaPaths.map((d, pIdx) => (
                            <path
                              key={`area-${pIdx}`}
                              d={d}
                              fill={`url(#${uid}-grad-${s.colorIndex})`}
                            />
                          ))}
                          {linePaths.map((d, pIdx) => (
                            <path
                              key={`line-${pIdx}`}
                              d={d}
                              className="show-chart__line"
                              data-testid="show-chart-line"
                            />
                          ))}
                        </g>
                      );
                    })}

                {hoverIdx !== null && catCount > 0 ? (
                  <g>
                    <line
                      x1={xForIndex(hoverIdx)}
                      y1={padT}
                      x2={xForIndex(hoverIdx)}
                      y2={padT + plotH}
                      className="show-chart__crosshair"
                    />
                    {prepared.kind !== 'bar' &&
                      visibleSeries.map((s) => {
                        const val = s.values[hoverIdx];
                        if (val === null || val === undefined) return null;
                        const cx = xForIndex(hoverIdx);
                        const cy = mapY(val);
                        return (
                          <g key={s.key} className={`show-series--${s.colorIndex % 8}`}>
                            <circle cx={cx} cy={cy} r="7.5" className="show-chart__point-halo" />
                            <circle cx={cx} cy={cy} r="4" className="show-chart__point-ring" />
                          </g>
                        );
                      })}
                  </g>
                ) : null}

                {prepared.categories.map((_, idx) => {
                  const colW = plotW / Math.max(1, catCount);
                  const hitX =
                    prepared.kind === 'bar'
                      ? padL + idx * colW
                      : catCount <= 1
                        ? padL
                        : xForIndex(idx) - colW / 2;
                  return (
                    <rect
                      key={`hit-${idx}`}
                      x={Math.max(padL, hitX)}
                      y={padT}
                      width={colW}
                      height={plotH}
                      className="show-chart__hit"
                      data-testid={`show-chart-hit-${idx}`}
                      onMouseEnter={() => setHoverIdx(idx)}
                    />
                  );
                })}
              </g>
            )}
          </svg>
        </div>
      )}
    </section>
  );
};
