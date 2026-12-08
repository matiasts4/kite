import React, { useId } from 'react';
import { useLocale, type AppLocale } from '../../../lib/i18n';
import type { ShowStatItem, ShowStatsBlock as ShowStatsBlockType } from '../../../lib/show/types';
import './show-blocks-data.css';

export interface ShowStatsBlockProps {
  block: ShowStatsBlockType;
}

interface SparkGeometry {
  linePath: string;
  areaPath: string;
  endX: number;
  endY: number;
}

function buildSparkGeometry(rawValues: number[], width = 120, height = 32): SparkGeometry | null {
  const values = rawValues.filter((v) => Number.isFinite(v));
  if (values.length < 2) return null;

  const padX = 4;
  const padY = 5;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;

  const points = values.map((val, idx) => {
    const x = padX + (idx / (values.length - 1)) * innerW;
    const norm = span === 0 ? 0.5 : (val - min) / span;
    const y = padY + (1 - norm) * innerH;
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
  });

  let linePath = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const midX = Number(((prev.x + curr.x) / 2).toFixed(2));
    linePath += ` C ${midX} ${prev.y}, ${midX} ${curr.y}, ${curr.x} ${curr.y}`;
  }

  const last = points[points.length - 1];
  const baseY = height - 1;
  const areaPath = `${linePath} L ${last.x} ${baseY} L ${points[0].x} ${baseY} Z`;

  return {
    linePath,
    areaPath,
    endX: last.x,
    endY: last.y,
  };
}

function resolveTileClass(good?: boolean): string {
  if (good === true) return 'show-stats__tile show-stats__tile--good';
  if (good === false) return 'show-stats__tile show-stats__tile--bad';
  return 'show-stats__tile show-stats__tile--neutral';
}

function resolveDeltaClass(good?: boolean): string {
  if (good === true) return 'show-stats__delta show-stats__delta--good';
  if (good === false) return 'show-stats__delta show-stats__delta--bad';
  return 'show-stats__delta show-stats__delta--neutral';
}

function resolveSparkClass(good?: boolean): string {
  if (good === true) return 'show-stats__spark show-stats__spark--good';
  if (good === false) return 'show-stats__spark show-stats__spark--bad';
  return 'show-stats__spark';
}

const StatTile: React.FC<{ item: ShowStatItem; gradId: string; locale: AppLocale }> = ({
  item,
  gradId,
  locale,
}) => {
  const spark = Array.isArray(item.spark) ? buildSparkGeometry(item.spark) : null;
  const displayValue =
    typeof item.value === 'number' && Number.isFinite(item.value)
      ? item.value.toLocaleString(locale)
      : String(item.value);

  return (
    <article className={resolveTileClass(item.good)} data-testid="show-stat-tile">
      <div className="show-stats__top">
        <span className="show-stats__label" title={item.label}>
          {item.label}
        </span>
        {item.delta ? (
          <span className={resolveDeltaClass(item.good)} data-testid="show-stat-delta">
            {item.delta}
          </span>
        ) : null}
      </div>

      <div className="show-stats__value" title={displayValue}>
        {displayValue}
      </div>

      {item.note ? <p className="show-stats__note">{item.note}</p> : null}

      {spark ? (
        <svg
          className={resolveSparkClass(item.good)}
          viewBox="0 0 120 32"
          preserveAspectRatio="none"
          aria-hidden="true"
          data-testid="show-stat-sparkline"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.32" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={spark.areaPath} fill={`url(#${gradId})`} />
          <path d={spark.linePath} className="show-stats__spark-line" />
          <circle cx={spark.endX} cy={spark.endY} r="4" className="show-stats__spark-halo" />
          <circle cx={spark.endX} cy={spark.endY} r="2.2" className="show-stats__spark-dot" />
        </svg>
      ) : null}
    </article>
  );
};

export const ShowStatsBlock: React.FC<ShowStatsBlockProps> = ({ block }) => {
  const [locale] = useLocale();
  const uid = useId().replace(/:/g, '');
  const items = Array.isArray(block.items) ? block.items : [];

  return (
    <section className="show-block show-stats" data-testid="show-stats-block">
      {block.title ? (
        <header className="show-block__header">
          <div className="show-block__title-row">
            <h3 className="show-block__title">{block.title}</h3>
          </div>
        </header>
      ) : null}

      <div className="show-stats__grid">
        {items.map((item, idx) => (
          <StatTile key={`${item.label}-${idx}`} item={item} gradId={`${uid}-sp-${idx}`} locale={locale} />
        ))}
      </div>
    </section>
  );
};
