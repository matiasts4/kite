import React, { useId, useMemo, useState } from 'react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { requestInsertComposerText } from '../../lib/surfaces/surfaceIpc';
import type { ChartPoint, ChartSeries, SurfaceColor } from '../../lib/surfaces/types';
import { SurfaceCardFrame } from './SurfaceCardFrame';
import { resolveTintCssVar } from './surfaceIconMap';
import type { InteractiveSurfaceProps } from './TableSurface';
import './surfaces-panels.css';

const SERIES_PALETTE: SurfaceColor[] = [
  'blue',
  'green',
  'purple',
  'teal',
  'pink',
  'yellow',
  'red',
  'gold',
];

interface TooltipInfo {
  title: string;
  detail: string;
}

function seriesColorVar(series: ChartSeries, idx: number): string {
  const fallback = SERIES_PALETTE[idx % SERIES_PALETTE.length];
  return resolveTintCssVar(series.color, fallback);
}

function pointValue(entry: number | ChartPoint | undefined): number {
  if (typeof entry === 'number') return Number.isFinite(entry) ? entry : 0;
  if (entry && typeof entry.y === 'number' && Number.isFinite(entry.y)) return entry.y;
  return 0;
}

function pointX(entry: number | ChartPoint | undefined, fallbackIdx: number): number {
  if (entry && typeof entry === 'object' && typeof entry.x === 'number' && Number.isFinite(entry.x)) {
    return entry.x;
  }
  return fallbackIdx;
}

function formatMetric(value: number, unit?: string): string {
  const rounded =
    Math.abs(value) >= 1000
      ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`
      : Number.isInteger(value)
        ? String(value)
        : value.toFixed(1);
  return unit ? `${rounded} ${unit}` : rounded;
}

function buildTicks(minVal: number, maxVal: number, count = 4): number[] {
  const span = maxVal - minVal || 1;
  const ticks: number[] = [];
  for (let i = 0; i <= count; i += 1) {
    ticks.push(minVal + (span * i) / count);
  }
  return ticks;
}

function describeArcPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const fullCircle = endAngle - startAngle >= Math.PI * 1.999;
  const end = fullCircle ? startAngle + Math.PI * 1.999 : endAngle;
  const largeArc = end - startAngle > Math.PI ? 1 : 0;
  const x1 = cx + outerR * Math.cos(startAngle);
  const y1 = cy + outerR * Math.sin(startAngle);
  const x2 = cx + outerR * Math.cos(end);
  const y2 = cy + outerR * Math.sin(end);

  if (innerR <= 0) {
    return `M ${cx} ${cy} L ${x1} ${y1} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2} Z`;
  }
  const ix1 = cx + innerR * Math.cos(end);
  const iy1 = cy + innerR * Math.sin(end);
  const ix2 = cx + innerR * Math.cos(startAngle);
  const iy2 = cy + innerR * Math.sin(startAngle);
  return `M ${x1} ${y1} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2} L ${ix1} ${iy1} A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2} Z`;
}

export const ChartSurface: React.FC<InteractiveSurfaceProps<'chart'>> = ({
  snapshot,
  workspacePath,
  pinned,
  expanded,
  presentation,
  onTogglePin,
  onToggleExpand,
}) => {
  const { t } = useMessages(surfacesMessages);
  const gradPrefix = useId().replace(/:/g, '');
  const [hiddenIndices, setHiddenIndices] = useState<Set<number>>(() => new Set());
  const [tooltip, setTooltip] = useState<TooltipInfo | null>(null);

  const spec = snapshot.spec;
  const visibleSeries = useMemo(
    () =>
      spec.series
        .map((s, idx) => ({ series: s, idx, color: seriesColorVar(s, idx) }))
        .filter((item) => !hiddenIndices.has(item.idx)),
    [spec.series, hiddenIndices]
  );

  const categories = useMemo(() => {
    if (spec.categories && spec.categories.length > 0) return spec.categories;
    const maxLen = Math.max(0, ...spec.series.map((s) => s.data.length));
    return Array.from({ length: maxLen }, (_, idx) => {
      const first = spec.series[0]?.data[idx];
      if (first && typeof first === 'object') return first.label ?? String(first.x);
      return String(idx + 1);
    });
  }, [spec.categories, spec.series]);

  const toggleSeries = (idx: number) => {
    setHiddenIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const askAbout = (label: string, valueText: string) => {
    requestInsertComposerText({
      threadId: snapshot.threadId,
      text: `Regarding "${snapshot.title}" (${label}: ${valueText}): `,
    });
  };

  const svgWidth = 560;
  const svgHeight = Math.min(420, Math.max(210, spec.height ?? 250));
  const padLeft = 52;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const plotW = svgWidth - padLeft - padRight;
  const plotH = svgHeight - padTop - padBottom;

  const renderCartesian = () => {
    const count = Math.max(1, categories.length);
    let maxY = 0;
    if (spec.stacked && (spec.chartType === 'bar' || spec.chartType === 'area')) {
      for (let i = 0; i < count; i += 1) {
        const sum = visibleSeries.reduce((acc, s) => acc + Math.max(0, pointValue(s.series.data[i])), 0);
        if (sum > maxY) maxY = sum;
      }
    } else {
      for (const s of visibleSeries) {
        for (const d of s.series.data) {
          const v = pointValue(d);
          if (v > maxY) maxY = v;
        }
      }
    }
    maxY = maxY <= 0 ? 10 : maxY * 1.1;
    const yTicks = buildTicks(0, maxY, 4);
    const toY = (v: number) => padTop + plotH - (v / maxY) * plotH;

    return (
      <svg
        className="ksp-chart__svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        role="img"
        aria-label={`${snapshot.title} (${spec.chartType} chart)`}
        onMouseLeave={() => setTooltip(null)}
      >
        <defs>
          {visibleSeries.map((s) => (
            <linearGradient
              key={s.idx}
              id={`${gradPrefix}-area-${s.idx}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={s.color} stopOpacity="0.34" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0.03" />
            </linearGradient>
          ))}
        </defs>

        {yTicks.map((tick, idx) => {
          const y = toY(tick);
          return (
            <g key={idx}>
              <line x1={padLeft} y1={y} x2={padLeft + plotW} y2={y} className="ksp-chart__grid-line" />
              <text x={padLeft - 8} y={y + 3} textAnchor="end" className="ksp-chart__axis-label">
                {formatMetric(tick, spec.unit)}
              </text>
            </g>
          );
        })}

        <line
          x1={padLeft}
          y1={padTop + plotH}
          x2={padLeft + plotW}
          y2={padTop + plotH}
          className="ksp-chart__axis-line"
        />

        {categories.map((cat, idx) => {
          const x =
            spec.chartType === 'bar'
              ? padLeft + ((idx + 0.5) * plotW) / count
              : count === 1
                ? padLeft + plotW / 2
                : padLeft + (idx * plotW) / (count - 1);
          return (
            <text
              key={`${cat}-${idx}`}
              x={x}
              y={svgHeight - 10}
              textAnchor="middle"
              className="ksp-chart__axis-label"
            >
              {cat.length > 12 ? `${cat.slice(0, 11)}…` : cat}
            </text>
          );
        })}

        {spec.chartType === 'bar'
          ? categories.map((cat, catIdx) => {
              const slotW = plotW / count;
              const groupPad = Math.min(12, slotW * 0.16);
              const usableW = Math.max(8, slotW - groupPad * 2);
              let stackedAcc = 0;

              return visibleSeries.map((s, sPos) => {
                const val = Math.max(0, pointValue(s.series.data[catIdx]));
                const barW = spec.stacked
                  ? usableW
                  : Math.max(4, usableW / Math.max(1, visibleSeries.length) - 2);
                const x = spec.stacked
                  ? padLeft + catIdx * slotW + groupPad
                  : padLeft + catIdx * slotW + groupPad + sPos * (barW + 2);
                const yBottom = spec.stacked ? toY(stackedAcc) : padTop + plotH;
                stackedAcc += val;
                const yTop = spec.stacked ? toY(stackedAcc) : toY(val);
                const barH = Math.max(1, yBottom - yTop);
                const metricText = formatMetric(val, spec.unit);

                return (
                  <rect
                    key={`${s.idx}-${catIdx}`}
                    x={x}
                    y={yTop}
                    width={barW}
                    height={barH}
                    rx={3}
                    fill={s.color}
                    className="ksp-chart__interactive"
                    data-testid={`chart-bar-${s.idx}-${catIdx}`}
                    onMouseEnter={() =>
                      setTooltip({ title: `${s.series.name} · ${cat}`, detail: metricText })
                    }
                    onClick={() => askAbout(`${s.series.name} · ${cat}`, metricText)}
                  />
                );
              });
            })
          : (() => {
              const baselines = new Array<number>(count).fill(0);
              return visibleSeries.map((s) => {
                const pts = categories.map((cat, idx) => {
                  const val = pointValue(s.series.data[idx]);
                  const yVal = spec.stacked && spec.chartType === 'area' ? baselines[idx] + val : val;
                  const baseVal = spec.stacked && spec.chartType === 'area' ? baselines[idx] : 0;
                  if (spec.stacked && spec.chartType === 'area') baselines[idx] = yVal;
                  const x =
                    count === 1 ? padLeft + plotW / 2 : padLeft + (idx * plotW) / (count - 1);
                  return {
                    cat,
                    val,
                    x,
                    y: toY(yVal),
                    yBase: toY(baseVal),
                  };
                });
                const linePath = pts
                  .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
                  .join(' ');
                const areaPath =
                  pts.length > 0
                    ? `${linePath} ${[...pts]
                        .reverse()
                        .map((p) => `L ${p.x.toFixed(1)} ${p.yBase.toFixed(1)}`)
                        .join(' ')} Z`
                    : '';

                return (
                  <g key={s.idx}>
                    {spec.chartType === 'area' && areaPath ? (
                      <path d={areaPath} fill={`url(#${gradPrefix}-area-${s.idx})`} />
                    ) : null}
                    {linePath ? (
                      <path d={linePath} fill="none" stroke={s.color} strokeWidth={2.25} />
                    ) : null}
                    {pts.map((p, pIdx) => {
                      const metricText = formatMetric(p.val, spec.unit);
                      return (
                        <circle
                          key={`${s.idx}-${pIdx}`}
                          cx={p.x}
                          cy={p.y}
                          r={4}
                          fill={s.color}
                          className="ksp-chart__interactive"
                          data-testid={`chart-point-${s.idx}-${pIdx}`}
                          onMouseEnter={() =>
                            setTooltip({
                              title: `${s.series.name} · ${p.cat}`,
                              detail: metricText,
                            })
                          }
                          onClick={() => askAbout(`${s.series.name} · ${p.cat}`, metricText)}
                        />
                      );
                    })}
                  </g>
                );
              });
            })()}
      </svg>
    );
  };

  const renderScatter = () => {
    const allPts = visibleSeries.flatMap((s) =>
      s.series.data.map((d, idx) => ({
        x: pointX(d, idx),
        y: pointValue(d),
        label: typeof d === 'object' && d.label ? d.label : `(${pointX(d, idx)}, ${pointValue(d)})`,
        seriesName: s.series.name,
        color: s.color,
        sIdx: s.idx,
        pIdx: idx,
      }))
    );
    const maxX = Math.max(1, ...allPts.map((p) => p.x)) * 1.1;
    const minX = Math.min(0, ...allPts.map((p) => p.x));
    const maxY = Math.max(1, ...allPts.map((p) => p.y)) * 1.1;
    const minY = Math.min(0, ...allPts.map((p) => p.y));
    const yTicks = buildTicks(minY, maxY, 4);
    const xTicks = buildTicks(minX, maxX, 4);
    const toX = (x: number) => padLeft + ((x - minX) / (maxX - minX || 1)) * plotW;
    const toY = (y: number) => padTop + plotH - ((y - minY) / (maxY - minY || 1)) * plotH;

    return (
      <svg
        className="ksp-chart__svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        role="img"
        aria-label={`${snapshot.title} (scatter chart)`}
        onMouseLeave={() => setTooltip(null)}
      >
        {yTicks.map((tick, idx) => {
          const y = toY(tick);
          return (
            <g key={`y-${idx}`}>
              <line x1={padLeft} y1={y} x2={padLeft + plotW} y2={y} className="ksp-chart__grid-line" />
              <text x={padLeft - 8} y={y + 3} textAnchor="end" className="ksp-chart__axis-label">
                {formatMetric(tick, spec.unit)}
              </text>
            </g>
          );
        })}
        {xTicks.map((tick, idx) => (
          <text
            key={`x-${idx}`}
            x={toX(tick)}
            y={svgHeight - 10}
            textAnchor="middle"
            className="ksp-chart__axis-label"
          >
            {formatMetric(tick)}
          </text>
        ))}
        <line
          x1={padLeft}
          y1={padTop + plotH}
          x2={padLeft + plotW}
          y2={padTop + plotH}
          className="ksp-chart__axis-line"
        />
        {allPts.map((p) => {
          const valText = formatMetric(p.y, spec.unit);
          return (
            <circle
              key={`${p.sIdx}-${p.pIdx}`}
              cx={toX(p.x)}
              cy={toY(p.y)}
              r={5}
              fill={p.color}
              className="ksp-chart__interactive"
              data-testid={`chart-scatter-${p.sIdx}-${p.pIdx}`}
              onMouseEnter={() =>
                setTooltip({ title: `${p.seriesName} · ${p.label}`, detail: valText })
              }
              onClick={() => askAbout(`${p.seriesName} · ${p.label}`, valText)}
            />
          );
        })}
      </svg>
    );
  };

  const renderPieOrDonut = () => {
    const primary = visibleSeries[0];
    const slices = primary
      ? primary.series.data.map((d, idx) => {
          const val = Math.max(0, pointValue(d));
          const label =
            (typeof d === 'object' && (d.label ?? String(d.x))) ||
            categories[idx] ||
            `Slice ${idx + 1}`;
          const color =
            typeof d === 'object' && d.color
              ? resolveTintCssVar(d.color, SERIES_PALETTE[idx % SERIES_PALETTE.length])
              : resolveTintCssVar(undefined, SERIES_PALETTE[idx % SERIES_PALETTE.length]);
          return { val, label, color, idx };
        })
      : [];

    const total = slices.reduce((acc, s) => acc + s.val, 0);
    const cx = svgWidth / 2;
    const cy = svgHeight / 2;
    const outerR = Math.min(svgWidth, svgHeight) * 0.38;
    const innerR = spec.chartType === 'donut' ? outerR * 0.56 : 0;
    let angle = -Math.PI / 2;

    return (
      <svg
        className="ksp-chart__svg"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        role="img"
        aria-label={`${snapshot.title} (${spec.chartType} chart)`}
        onMouseLeave={() => setTooltip(null)}
      >
        {slices.map((slice) => {
          const sweep = total > 0 ? (slice.val / total) * Math.PI * 2 : 0;
          const path = describeArcPath(cx, cy, outerR, innerR, angle, angle + sweep);
          angle += sweep;
          const pct = total > 0 ? Math.round((slice.val / total) * 100) : 0;
          const metricText = `${formatMetric(slice.val, spec.unit)} (${pct}%)`;

          return (
            <path
              key={slice.idx}
              d={path}
              fill={slice.color}
              className="ksp-chart__interactive"
              data-testid={`chart-slice-${slice.idx}`}
              onMouseEnter={() => setTooltip({ title: slice.label, detail: metricText })}
              onClick={() => askAbout(slice.label, metricText)}
            />
          );
        })}
        {spec.chartType === 'donut' ? (
          <g textAnchor="middle">
            <text
              x={cx}
              y={cy - 2}
              className="ksp-chart__axis-label"
              style={{ fontSize: '15px', fontWeight: 700, fill: 'var(--text-primary)' }}
              data-testid="chart-donut-total"
            >
              {formatMetric(total, spec.unit)}
            </text>
            <text x={cx} y={cy + 15} className="ksp-chart__axis-label">
              Total
            </text>
          </g>
        ) : null}
      </svg>
    );
  };

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="chart"
      title={snapshot.title}
      version={snapshot.version}
      spec={spec}
      workspacePath={workspacePath}
      metaText={`${spec.chartType} · ${spec.series.length} series`}
      bodyVariant="panel"
      guideText={t('chartAskHint')}
      pinned={pinned}
      expanded={expanded}
      presentation={presentation}
      onTogglePin={onTogglePin}
      onToggleExpand={onToggleExpand}
    >
      <div className="ksp-panel ksp-chart">
        {spec.showLegend !== false && spec.series.length > 0 ? (
          <div className="ksp-chart__legend">
            {spec.series.map((s, idx) => {
              const hidden = hiddenIndices.has(idx);
              return (
                <button
                  key={s.id ?? `${s.name}-${idx}`}
                  type="button"
                  className={`ksp-chart__legend-btn${hidden ? ' ksp-chart__legend-btn--hidden' : ''}`}
                  aria-pressed={!hidden}
                  onClick={() => toggleSeries(idx)}
                >
                  <span
                    className="ksp-chart__swatch"
                    style={{ backgroundColor: seriesColorVar(s, idx) }}
                    aria-hidden="true"
                  />
                  <span>{s.name}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="ksp-chart__stage">
          {tooltip ? (
            <div className="ksp-chart__tooltip" role="status" data-testid="chart-tooltip">
              <div className="ksp-chart__tooltip-title">{tooltip.title}</div>
              <div className="ksp-chart__tooltip-val">{tooltip.detail}</div>
            </div>
          ) : null}

          {spec.chartType === 'pie' || spec.chartType === 'donut'
            ? renderPieOrDonut()
            : spec.chartType === 'scatter'
              ? renderScatter()
              : renderCartesian()}
        </div>
      </div>
    </SurfaceCardFrame>
  );
};
