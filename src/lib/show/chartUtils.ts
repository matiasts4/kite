import type { ShowChartBlock, ShowChartDatum, ShowTableCell } from './types';

export interface UnitFormatter {
  format: (v: number) => string;
  suffix: string;
}

export interface PreparedSeries {
  key: string;
  colorIndex: number;
  hidden: boolean;
  values: Array<number | null>;
  plotValues: number[];
}

export interface PreparedDonutSlice {
  label: string;
  value: number;
  percent: number;
  colorIndex: number;
  isOther: boolean;
}

export interface PreparedChartData {
  kind: ShowChartBlock['kind'];
  horizontal: boolean;
  stacked: boolean;
  percent: boolean;
  showValues: boolean;
  allSeriesKeys: string[];
  visibleSeriesKeys: string[];
  categories: string[];
  totalPoints: number;
  windowRange: [number, number];
  series: PreparedSeries[];
  stackedTotals: number[];
  yMin: number;
  yMax: number;
  ticks: number[];
  unitFormatter: UnitFormatter;
  donutSlices: PreparedDonutSlice[];
}

function trimDecimalZero(value: string): string {
  return value.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
}

function formatScaled(num: number, decimals = 1): string {
  if (!Number.isFinite(num)) return '0';
  if (Math.abs(num) < 1e-9) return '0';
  if (Number.isInteger(num)) return String(num);
  return trimDecimalZero(num.toFixed(decimals));
}

/** Formats numbers compactly (e.g. 1200 -> 1.2k, 1500000 -> 1.5M). */
export function formatCompactNumber(v: number): string {
  if (!Number.isFinite(v)) return '0';
  if (v === 0) return '0';
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}${formatScaled(abs / 1e9)}B`;
  if (abs >= 1e6) return `${sign}${formatScaled(abs / 1e6)}M`;
  if (abs >= 1e3) return `${sign}${formatScaled(abs / 1e3)}k`;
  if (abs >= 100) return `${sign}${formatScaled(abs, 0)}`;
  if (abs >= 1) return `${sign}${formatScaled(abs, 2)}`;
  return `${sign}${formatScaled(abs, 3)}`;
}

/**
 * Creates a unit-aware formatter that scales large magnitudes cleanly
 * for `ms`, `s`, `bytes`, `%`, custom units, or plain compact numbers.
 */
export function createUnitFormatter(
  unit: string | undefined,
  maxVal: number
): UnitFormatter {
  const normalized = unit?.trim() ?? '';
  const lower = normalized.toLowerCase();
  const absMax = Number.isFinite(maxVal) ? Math.abs(maxVal) : 0;

  if (!normalized) {
    return {
      suffix: '',
      format: (v) => formatCompactNumber(v),
    };
  }

  if (lower === 'ms' || lower === 'millisecond' || lower === 'milliseconds') {
    if (absMax >= 60_000) {
      return {
        suffix: 'm',
        format: (v) => `${formatScaled(v / 60_000, 2)}m`,
      };
    }
    if (absMax >= 1_000) {
      return {
        suffix: 's',
        format: (v) => `${formatScaled(v / 1_000, 2)}s`,
      };
    }
    return {
      suffix: 'ms',
      format: (v) => `${formatCompactNumber(v)}ms`,
    };
  }

  if (lower === 's' || lower === 'sec' || lower === 'secs' || lower === 'second' || lower === 'seconds') {
    if (absMax >= 3_600) {
      return {
        suffix: 'h',
        format: (v) => `${formatScaled(v / 3_600, 2)}h`,
      };
    }
    if (absMax >= 120) {
      return {
        suffix: 'm',
        format: (v) => `${formatScaled(v / 60, 2)}m`,
      };
    }
    return {
      suffix: 's',
      format: (v) => `${formatCompactNumber(v)}s`,
    };
  }

  if (lower === 'bytes' || lower === 'byte' || lower === 'b') {
    if (absMax >= 1024 ** 3) {
      return {
        suffix: 'GB',
        format: (v) => `${formatScaled(v / 1024 ** 3, 2)} GB`,
      };
    }
    if (absMax >= 1024 ** 2) {
      return {
        suffix: 'MB',
        format: (v) => `${formatScaled(v / 1024 ** 2, 2)} MB`,
      };
    }
    if (absMax >= 1024) {
      return {
        suffix: 'KB',
        format: (v) => `${formatScaled(v / 1024, 1)} KB`,
      };
    }
    return {
      suffix: 'B',
      format: (v) => `${formatCompactNumber(v)} B`,
    };
  }

  if (normalized === '%' || lower === 'percent' || lower === 'pct') {
    return {
      suffix: '%',
      format: (v) => `${formatScaled(v, 1)}%`,
    };
  }

  return {
    suffix: normalized,
    format: (v) =>
      normalized.length === 1 && !/[a-zA-Z0-9]/.test(normalized)
        ? `${normalized}${formatCompactNumber(v)}`
        : `${formatCompactNumber(v)} ${normalized}`,
  };
}

function niceNumber(range: number, round: boolean): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const exponent = Math.floor(Math.log10(range));
  const fraction = range / Math.pow(10, exponent);
  let niceFraction: number;
  if (round) {
    if (fraction < 1.5) niceFraction = 1;
    else if (fraction < 3) niceFraction = 2;
    else if (fraction < 7) niceFraction = 5;
    else niceFraction = 10;
  } else {
    if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
  }
  return niceFraction * Math.pow(10, exponent);
}

/** Computes clean, evenly spaced axis ticks covering `[min, max]`. */
export function computeNiceTicks(min: number, max: number, count = 5): number[] {
  const safeCount = Math.max(2, Math.floor(count));
  let lo = Number.isFinite(min) ? min : 0;
  let hi = Number.isFinite(max) ? max : 1;
  if (lo > hi) {
    [lo, hi] = [hi, lo];
  }
  if (lo === hi) {
    if (lo === 0) {
      const step = 1 / (safeCount - 1);
      return Array.from({ length: safeCount }, (_, i) => Number((i * step).toFixed(4)));
    }
    const pad = Math.abs(lo) * 0.2 || 1;
    lo = lo > 0 ? Math.min(0, lo - pad) : lo - pad;
    hi = hi + pad;
  }

  const range = niceNumber(hi - lo, false);
  const step = niceNumber(range / (safeCount - 1), true);
  const niceMin = Math.floor(lo / step) * step;
  const niceMax = Math.ceil(hi / step) * step;

  const ticks: number[] = [];
  const limit = Math.max(safeCount * 3, 24);
  for (let i = 0; i <= limit; i += 1) {
    const val = niceMin + i * step;
    const rounded = Number(val.toFixed(10));
    ticks.push(Object.is(rounded, -0) ? 0 : rounded);
    if (val >= niceMax - step * 1e-6) break;
  }
  return ticks;
}

function toFiniteNumber(val: ShowChartDatum): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampWindow(
  windowRange: [number, number] | null | undefined,
  totalPoints: number
): [number, number] {
  if (totalPoints <= 0) return [0, 0];
  if (!windowRange) return [0, totalPoints];
  const rawStart = Math.max(0, Math.min(totalPoints - 1, Math.floor(windowRange[0])));
  const rawEnd = Math.max(rawStart + 1, Math.min(totalPoints, Math.ceil(windowRange[1])));
  return [rawStart, rawEnd];
}

/**
 * Prepares normalized chart series, stacked/percent projections, donut slices
 * (folding >6 slices into `Other`), axis bounds, ticks, and unit formatting.
 */
export function prepareChartSeries(
  block: ShowChartBlock,
  hiddenSeries?: ReadonlySet<string>,
  windowRange?: [number, number] | null
): PreparedChartData {
  const allRows = Array.isArray(block.rows) ? block.rows : [];
  const allSeriesKeys = (Array.isArray(block.y) ? block.y : [block.y]).filter(
    (key): key is string => typeof key === 'string' && key.length > 0
  );
  const visibleSeriesKeys = allSeriesKeys.filter((key) => !hiddenSeries?.has(key));
  const totalPoints = allRows.length;
  const clampedWindow = clampWindow(windowRange, totalPoints);
  const slicedRows = allRows.slice(clampedWindow[0], clampedWindow[1]);

  const categories = slicedRows.map((row, idx) => {
    const raw = row?.[block.x];
    if (raw === null || raw === undefined || raw === '') {
      return String(clampedWindow[0] + idx + 1);
    }
    return String(raw);
  });

  const isPercent = Boolean(block.percent);
  const isStacked = Boolean(block.stacked || isPercent);
  const isDonut = block.kind === 'donut';

  const rawSeries: PreparedSeries[] = allSeriesKeys.map((key, colorIndex) => {
    const hidden = Boolean(hiddenSeries?.has(key));
    const values = slicedRows.map((row) => toFiniteNumber(row?.[key]));
    return {
      key,
      colorIndex,
      hidden,
      values,
      plotValues: values.map((v) => v ?? 0),
    };
  });

  const pointCount = slicedRows.length;
  const stackedTotals = new Array<number>(pointCount).fill(0);

  if (isStacked || isPercent) {
    for (let i = 0; i < pointCount; i += 1) {
      let sum = 0;
      for (const s of rawSeries) {
        if (s.hidden) continue;
        sum += Math.max(0, s.values[i] ?? 0);
      }
      stackedTotals[i] = sum;
    }
  }

  if (isPercent) {
    for (const s of rawSeries) {
      if (s.hidden) {
        s.plotValues = new Array<number>(pointCount).fill(0);
        continue;
      }
      s.plotValues = s.values.map((v, idx) => {
        const total = stackedTotals[idx];
        if (!total || v === null) return 0;
        return (Math.max(0, v) / total) * 100;
      });
    }
  }

  // Build donut slices from the first visible series (or first series if all hidden)
  const donutSlices: PreparedDonutSlice[] = [];
  if (isDonut) {
    const primaryKey = visibleSeriesKeys[0] ?? allSeriesKeys[0];
    if (primaryKey) {
      const candidates = slicedRows
        .map((row, idx) => ({
          label: categories[idx] ?? String(idx + 1),
          value: Math.max(0, toFiniteNumber(row?.[primaryKey]) ?? 0),
        }))
        .filter((item) => item.value > 0)
        .sort((a, b) => b.value - a.value);

      const grandTotal = candidates.reduce((acc, item) => acc + item.value, 0);
      if (grandTotal > 0) {
        if (candidates.length > 6) {
          const top = candidates.slice(0, 5);
          const restValue = candidates.slice(5).reduce((acc, item) => acc + item.value, 0);
          top.forEach((item, idx) => {
            donutSlices.push({
              label: item.label,
              value: item.value,
              percent: (item.value / grandTotal) * 100,
              colorIndex: idx,
              isOther: false,
            });
          });
          if (restValue > 0) {
            donutSlices.push({
              label: 'Other',
              value: restValue,
              percent: (restValue / grandTotal) * 100,
              colorIndex: 5,
              isOther: true,
            });
          }
        } else {
          candidates.forEach((item, idx) => {
            donutSlices.push({
              label: item.label,
              value: item.value,
              percent: (item.value / grandTotal) * 100,
              colorIndex: idx,
              isOther: false,
            });
          });
        }
      }
    }
  }

  let yMin = 0;
  let yMax = 1;

  if (isPercent) {
    yMin = 0;
    yMax = 100;
  } else if (isDonut) {
    const maxSlice = donutSlices.reduce((m, s) => Math.max(m, s.value), 0);
    yMin = 0;
    yMax = maxSlice > 0 ? maxSlice : 1;
  } else if (isStacked) {
    const maxTotal = stackedTotals.reduce((m, val) => Math.max(m, val), 0);
    yMin = 0;
    yMax = maxTotal > 0 ? maxTotal : 1;
  } else {
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const s of rawSeries) {
      if (s.hidden) continue;
      for (const v of s.values) {
        if (v === null) continue;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
      yMin = 0;
      yMax = 1;
    } else if (block.kind === 'bar' || block.kind === 'area') {
      yMin = Math.min(0, minVal);
      yMax = Math.max(0, maxVal);
      if (yMin === yMax) yMax = yMin + 1;
    } else {
      yMin = minVal > 0 && minVal < maxVal * 0.25 ? 0 : minVal;
      yMax = maxVal;
    }
  }

  const ticks = isPercent ? [0, 25, 50, 75, 100] : computeNiceTicks(yMin, yMax, 5);
  const effectiveMin = ticks[0] ?? yMin;
  const effectiveMax = ticks[ticks.length - 1] ?? yMax;
  const unitFormatter = createUnitFormatter(isPercent ? '%' : block.unit, effectiveMax);

  return {
    kind: block.kind,
    horizontal: Boolean(block.horizontal),
    stacked: isStacked,
    percent: isPercent,
    showValues: Boolean(block.showValues),
    allSeriesKeys,
    visibleSeriesKeys,
    categories,
    totalPoints,
    windowRange: clampedWindow,
    series: rawSeries,
    stackedTotals,
    yMin: effectiveMin,
    yMax: effectiveMax,
    ticks,
    unitFormatter,
    donutSlices,
  };
}

/**
 * Computes the next `[start, end)` window when zooming in or out on a chart.
 * Returns `null` when reset to the full range.
 */
export function computeZoomWindow(
  current: [number, number] | null,
  totalPoints: number,
  zoomIn: boolean,
  focusRatio = 0.5
): [number, number] | null {
  if (totalPoints <= 2) return null;
  const clampedFocus = Math.max(0, Math.min(1, focusRatio));
  const curStart = current ? Math.max(0, current[0]) : 0;
  const curEnd = current ? Math.min(totalPoints, current[1]) : totalPoints;
  const curSpan = Math.max(2, curEnd - curStart);

  if (zoomIn) {
    if (curSpan <= 2) return [curStart, curEnd];
    const nextSpan = Math.max(2, Math.min(curSpan - 1, Math.round(curSpan * 0.7)));
    if (nextSpan >= totalPoints) return null;
    const anchor = curStart + curSpan * clampedFocus;
    let nextStart = Math.round(anchor - nextSpan * clampedFocus);
    nextStart = Math.max(0, Math.min(totalPoints - nextSpan, nextStart));
    return [nextStart, nextStart + nextSpan];
  }

  if (!current) return null;
  const nextSpan = Math.max(curSpan + 1, Math.round(curSpan / 0.7));
  if (nextSpan >= totalPoints) return null;
  const anchor = curStart + curSpan * clampedFocus;
  let nextStart = Math.round(anchor - nextSpan * clampedFocus);
  nextStart = Math.max(0, Math.min(totalPoints - nextSpan, nextStart));
  return [nextStart, nextStart + nextSpan];
}

function escapeCsvCell(cell: ShowTableCell | undefined): string {
  if (cell === null || cell === undefined) return '';
  const str = String(cell);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Serializes table columns and rows into RFC 4180 CSV text. */
export function tableToCsv(columns: string[], rows: ShowTableCell[][]): string {
  const header = columns.map(escapeCsvCell).join(',');
  const body = rows.map((row) =>
    columns.map((_, colIdx) => escapeCsvCell(row[colIdx])).join(',')
  );
  return [header, ...body].join('\n');
}
