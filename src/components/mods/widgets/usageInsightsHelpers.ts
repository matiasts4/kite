import type {
  DailyConsumptionEntry,
  HeatmapConsumptionDay,
  QuotaConsumptionReport,
} from '../../../lib/ipc/usage';
import type { ModQuotasProviderItem, ModTone } from '../../../lib/mods/modTypes';

export const HEATMAP_WEEKS = 53;
export const HEATMAP_DAYS_PER_WEEK = 7;
export const HEATMAP_TOTAL_DAYS = HEATMAP_WEEKS * HEATMAP_DAYS_PER_WEEK; // 371 days
export const STACKED_MODEL_WEEKS = 26;
export const DEFAULT_PROMPT_CACHE_TTL_SECONDS = 300;

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;
const FIVE_HOURS_MS = 5 * MS_PER_HOUR;
const ONE_DAY_MS = 24 * MS_PER_HOUR;
const SEVEN_DAYS_MS = 7 * MS_PER_DAY;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export type HeatmapIntensityLevel = 0 | 1 | 2 | 3 | 4;
export type SeriesColorSlot = 0 | 1 | 2 | 3 | 4;
export type QuotaPaceStatus = 'on-pace' | 'ahead' | 'hot';
export type CacheCountdownTone = 'ok' | 'warn' | 'danger';

export interface HeatmapCell {
  date: string;
  weekIndex: number;
  dayOfWeek: number;
  totalTokens: number;
  estimatedCostUsd: number;
  autonomousTokens: number;
  manualTokens: number;
  level: HeatmapIntensityLevel;
}

export interface HeatmapMonthLabel {
  weekIndex: number;
  label: string;
}

export interface ActivityHeatmapMatrix {
  cells: HeatmapCell[];
  weeks: HeatmapCell[][];
  monthLabels: HeatmapMonthLabel[];
  totalTokens: number;
  totalCostUsd: number;
  activeDays: number;
  currentStreakDays: number;
  longestStreakDays: number;
  peakDay: { date: string; totalTokens: number } | null;
  maxDayTokens: number;
}

export interface StackedModelSegment {
  model: string;
  colorSlot: SeriesColorSlot;
  tokens: number;
  sharePct: number;
}

export interface StackedModelWeek {
  weekStart: string;
  weekLabel: string;
  totalTokens: number;
  segments: StackedModelSegment[];
}

export interface StackedModelLegendItem {
  model: string;
  colorSlot: SeriesColorSlot;
  totalTokens: number;
  sharePct: number;
}

export interface StackedModelSeries {
  weeks: StackedModelWeek[];
  models: StackedModelLegendItem[];
  maxWeekTokens: number;
  totalTokens: number;
}

export interface PaceTickedQuotaItem {
  provider: string;
  label: string;
  usedPct: number;
  remainingPct: number;
  elapsedWindowPct: number;
  paceDeltaPct: number;
  paceStatus: QuotaPaceStatus;
  resetLabel: string | null;
  tone: ModTone;
}

export interface ModelLeaderboardEntry {
  model: string;
  provider: string;
  colorSlot: SeriesColorSlot;
  totalTokens: number;
  cachedTokens: number;
  cacheHitPct: number;
  estimatedCostUsd: number;
  sharePct: number;
  wowDeltaPct: number | null;
  turnCount: number;
}

export interface PromptCacheCountdown {
  remainingSeconds: number;
  totalTtlSeconds: number;
  remainingRatio: number;
  expired: boolean;
  hasActivity: boolean;
  label: string;
  compactLabel: string;
  tone: CacheCountdownTone;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function toUtcDayStartMs(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function formatUtcDayKey(ms: number): string {
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseUtcDayKey(dayKey: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const utc = Date.UTC(year, month, day);
  return Number.isFinite(utc) ? utc : null;
}

function formatShortMonthDay(utcMs: number): string {
  const d = new Date(utcMs);
  return `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function toColorSlot(index: number): SeriesColorSlot {
  if (index <= 0) return 0;
  if (index === 1) return 1;
  if (index === 2) return 2;
  if (index === 3) return 3;
  return 4;
}

function computeIntensityLevel(tokens: number, maxTokens: number): HeatmapIntensityLevel {
  if (tokens <= 0 || maxTokens <= 0) return 0;
  const ratio = tokens / maxTokens;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

export function formatCompactTokens(tokens: number): string {
  const safe = Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
  if (safe >= 1_000_000_000) return `${(safe / 1_000_000_000).toFixed(1)}B`;
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}K`;
  return String(Math.round(safe));
}

export function formatUsdCost(usd: number): string {
  const safe = Number.isFinite(usd) ? Math.max(0, usd) : 0;
  if (safe === 0) return '$0.00';
  if (safe < 0.01) return '<$0.01';
  if (safe >= 100) return `$${safe.toFixed(0)}`;
  return `$${safe.toFixed(2)}`;
}

export function formatSignedDelta(deltaPct: number | null): string {
  if (deltaPct === null || !Number.isFinite(deltaPct)) return '—';
  const rounded = Math.round(deltaPct);
  if (rounded > 0) return `+${rounded}%`;
  return `${rounded}%`;
}

/**
 * Builds a deterministic 53-week x 7-day (371-day) local token activity heatmap
 * with intensity buckets 0..4, streaks, active day count, and month headers.
 */
export function buildActivityHeatmap(
  report: QuotaConsumptionReport | null | undefined,
  options?: { nowMs?: number }
): ActivityHeatmapMatrix {
  const nowMs = options?.nowMs ?? Date.now();
  const todayUtcMs = toUtcDayStartMs(nowMs);
  const startUtcMs = todayUtcMs - (HEATMAP_TOTAL_DAYS - 1) * MS_PER_DAY;

  const byDay = new Map<
    string,
    { totalTokens: number; autonomousTokens: number; manualTokens: number }
  >();

  const ingest = (entry: Pick<HeatmapConsumptionDay, 'day' | 'totalTokens' | 'autonomousTokens' | 'manualTokens'>) => {
    const key = entry.day.slice(0, 10);
    if (!parseUtcDayKey(key)) return;
    const prev = byDay.get(key);
    const total = Math.max(0, Number(entry.totalTokens) || 0);
    const auto = Math.max(0, Number(entry.autonomousTokens) || 0);
    const manual = Math.max(0, Number(entry.manualTokens) || 0);
    if (!prev || total > prev.totalTokens) {
      byDay.set(key, {
        totalTokens: total,
        autonomousTokens: auto,
        manualTokens: manual,
      });
    }
  };

  if (report?.days) {
    for (const day of report.days) ingest(day);
  }
  if (report?.heatmapDays) {
    for (const day of report.heatmapDays) ingest(day);
  }

  const summaryTokens = Math.max(0, report?.summary?.totalTokens ?? 0);
  const summaryCost = Math.max(0, report?.summary?.estimatedCostUsd ?? 0);
  const usdPerToken = summaryTokens > 0 && summaryCost > 0 ? summaryCost / summaryTokens : 0;

  let maxDayTokens = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let activeDays = 0;
  let peakDay: { date: string; totalTokens: number } | null = null;

  const rawCells: Array<Omit<HeatmapCell, 'level'>> = [];

  for (let i = 0; i < HEATMAP_TOTAL_DAYS; i += 1) {
    const dayUtcMs = startUtcMs + i * MS_PER_DAY;
    const date = formatUtcDayKey(dayUtcMs);
    const weekIndex = Math.floor(i / HEATMAP_DAYS_PER_WEEK);
    const dayOfWeek = i % HEATMAP_DAYS_PER_WEEK;
    const record = byDay.get(date);
    const tokens = record?.totalTokens ?? 0;
    const autonomousTokens = record?.autonomousTokens ?? 0;
    const manualTokens = record?.manualTokens ?? Math.max(0, tokens - autonomousTokens);
    const estimatedCostUsd = tokens * usdPerToken;

    if (tokens > 0) {
      activeDays += 1;
      totalTokens += tokens;
      totalCostUsd += estimatedCostUsd;
      if (tokens > maxDayTokens) {
        maxDayTokens = tokens;
        peakDay = { date, totalTokens: tokens };
      }
    }

    rawCells.push({
      date,
      weekIndex,
      dayOfWeek,
      totalTokens: tokens,
      estimatedCostUsd,
      autonomousTokens,
      manualTokens,
    });
  }

  const cells: HeatmapCell[] = rawCells.map((cell) => ({
    ...cell,
    level: computeIntensityLevel(cell.totalTokens, maxDayTokens),
  }));

  const weeks: HeatmapCell[][] = Array.from({ length: HEATMAP_WEEKS }, () => []);
  for (const cell of cells) {
    weeks[cell.weekIndex].push(cell);
  }

  const monthLabels: HeatmapMonthLabel[] = [];
  let lastMonth = -1;
  for (let w = 0; w < HEATMAP_WEEKS; w += 1) {
    const firstCell = weeks[w][0];
    if (!firstCell) continue;
    const utcMs = parseUtcDayKey(firstCell.date);
    if (utcMs === null) continue;
    const month = new Date(utcMs).getUTCMonth();
    if (month !== lastMonth) {
      monthLabels.push({ weekIndex: w, label: MONTH_NAMES[month] });
      lastMonth = month;
    }
  }

  let longestStreakDays = 0;
  let runningStreak = 0;
  for (const cell of cells) {
    if (cell.totalTokens > 0) {
      runningStreak += 1;
      if (runningStreak > longestStreakDays) longestStreakDays = runningStreak;
    } else {
      runningStreak = 0;
    }
  }

  let currentStreakDays = 0;
  let cursor = cells.length - 1;
  if (cursor >= 0 && cells[cursor].totalTokens === 0 && cursor > 0 && cells[cursor - 1].totalTokens > 0) {
    cursor -= 1;
  }
  while (cursor >= 0 && cells[cursor].totalTokens > 0) {
    currentStreakDays += 1;
    cursor -= 1;
  }

  return {
    cells,
    weeks,
    monthLabels,
    totalTokens,
    totalCostUsd,
    activeDays,
    currentStreakDays,
    longestStreakDays,
    peakDay,
    maxDayTokens,
  };
}

/**
 * Builds a 26-week stacked model chart segmented by the top 4 models/providers + Other.
 */
export function buildStackedModelChart(
  report: QuotaConsumptionReport | null | undefined,
  options?: { nowMs?: number; maxModels?: number }
): StackedModelSeries {
  const nowMs = options?.nowMs ?? Date.now();
  const maxModels = Math.max(1, Math.min(4, options?.maxModels ?? 4));
  const todayUtcMs = toUtcDayStartMs(nowMs);
  const windowStartUtcMs = todayUtcMs - (STACKED_MODEL_WEEKS * 7 - 1) * MS_PER_DAY;

  const weekBuckets: Array<{
    weekStartUtcMs: number;
    byModel: Map<string, number>;
  }> = Array.from({ length: STACKED_MODEL_WEEKS }, (_, idx) => ({
    weekStartUtcMs: windowStartUtcMs + idx * 7 * MS_PER_DAY,
    byModel: new Map<string, number>(),
  }));

  const addToBucket = (utcMs: number, modelName: string, tokens: number) => {
    if (tokens <= 0 || !Number.isFinite(tokens)) return;
    const diffDays = Math.floor((toUtcDayStartMs(utcMs) - windowStartUtcMs) / MS_PER_DAY);
    if (diffDays < 0 || diffDays >= STACKED_MODEL_WEEKS * 7) return;
    const weekIdx = Math.floor(diffDays / 7);
    const bucket = weekBuckets[weekIdx];
    if (!bucket) return;
    const key = modelName.trim() || 'Unknown';
    bucket.byModel.set(key, (bucket.byModel.get(key) ?? 0) + tokens);
  };

  let ingestedFromThreads = false;
  if (report?.threads && report.threads.length > 0) {
    for (const thread of report.threads) {
      const ts = thread.lastActiveAtMs || thread.firstActiveAtMs;
      const tokens = Math.max(0, Number(thread.totalTokens) || 0);
      if (ts > 0 && tokens > 0) {
        const label = thread.model?.trim() || thread.provider?.trim() || 'Unknown';
        addToBucket(ts, label, tokens);
        ingestedFromThreads = true;
      }
    }
  }

  if (!ingestedFromThreads && report?.days && report.days.length > 0) {
    for (const day of report.days as DailyConsumptionEntry[]) {
      const utcMs = parseUtcDayKey(day.day.slice(0, 10));
      if (utcMs === null) continue;
      const entries = Object.entries(day.byProvider ?? {});
      if (entries.length > 0) {
        for (const [provider, tokens] of entries) {
          addToBucket(utcMs, provider, Math.max(0, Number(tokens) || 0));
        }
      } else if (day.totalTokens > 0) {
        addToBucket(utcMs, 'Local', day.totalTokens);
      }
    }
  }

  const totalsByModel = new Map<string, number>();
  for (const bucket of weekBuckets) {
    for (const [model, tokens] of bucket.byModel.entries()) {
      totalsByModel.set(model, (totalsByModel.get(model) ?? 0) + tokens);
    }
  }

  const rankedModels = Array.from(totalsByModel.entries()).sort((a, b) => b[1] - a[1]);
  const topModels = rankedModels.slice(0, maxModels).map(([name]) => name);
  const topModelSet = new Set(topModels);
  const hasOther = rankedModels.length > maxModels;

  const grandTotalTokens = rankedModels.reduce((acc, [, t]) => acc + t, 0);
  const legendModels: StackedModelLegendItem[] = topModels.map((model, idx) => {
    const tokens = totalsByModel.get(model) ?? 0;
    return {
      model,
      colorSlot: toColorSlot(idx),
      totalTokens: tokens,
      sharePct: grandTotalTokens > 0 ? Math.round((tokens / grandTotalTokens) * 100) : 0,
    };
  });

  if (hasOther) {
    const otherTokens = rankedModels
      .slice(maxModels)
      .reduce((acc, [, tokens]) => acc + tokens, 0);
    legendModels.push({
      model: 'Other',
      colorSlot: 4,
      totalTokens: otherTokens,
      sharePct: grandTotalTokens > 0 ? Math.round((otherTokens / grandTotalTokens) * 100) : 0,
    });
  }

  let maxWeekTokens = 0;
  const weeks: StackedModelWeek[] = weekBuckets.map((bucket) => {
    let weekTotal = 0;
    const consolidated = new Map<string, number>();
    for (const [model, tokens] of bucket.byModel.entries()) {
      weekTotal += tokens;
      const targetKey = topModelSet.has(model) ? model : 'Other';
      consolidated.set(targetKey, (consolidated.get(targetKey) ?? 0) + tokens);
    }
    if (weekTotal > maxWeekTokens) maxWeekTokens = weekTotal;

    const segments: StackedModelSegment[] = [];
    for (const legendItem of legendModels) {
      const tokens = consolidated.get(legendItem.model) ?? 0;
      if (tokens > 0) {
        segments.push({
          model: legendItem.model,
          colorSlot: legendItem.colorSlot,
          tokens,
          sharePct: weekTotal > 0 ? Math.round((tokens / weekTotal) * 100) : 0,
        });
      }
    }

    return {
      weekStart: formatUtcDayKey(bucket.weekStartUtcMs),
      weekLabel: formatShortMonthDay(bucket.weekStartUtcMs),
      totalTokens: weekTotal,
      segments,
    };
  });

  return {
    weeks,
    models: legendModels,
    maxWeekTokens,
    totalTokens: grandTotalTokens,
  };
}

function inferQuotaWindowMs(remainingMs: number, fallbackMs?: number): number {
  if (typeof fallbackMs === 'number' && fallbackMs > 0) return fallbackMs;
  if (remainingMs > ONE_DAY_MS) return SEVEN_DAYS_MS;
  if (remainingMs > FIVE_HOURS_MS) return ONE_DAY_MS;
  return FIVE_HOURS_MS;
}

/**
 * Computes elapsed window ratio vs consumed quota ratio so each quota bar
 * renders a vertical pace tick and semantic pace classification.
 */
export function buildPaceTickedQuotas(
  providers: readonly ModQuotasProviderItem[],
  options?: { nowMs?: number; defaultWindowMs?: number }
): PaceTickedQuotaItem[] {
  const nowMs = options?.nowMs ?? Date.now();

  return providers.map((item) => {
    const remainingPct =
      typeof item.remainingPct === 'number' && Number.isFinite(item.remainingPct)
        ? clamp(Math.round(item.remainingPct), 0, 100)
        : typeof item.usedPct === 'number' && Number.isFinite(item.usedPct)
          ? clamp(Math.round(100 - item.usedPct), 0, 100)
          : 100;

    const usedPct =
      typeof item.usedPct === 'number' && Number.isFinite(item.usedPct)
        ? clamp(Math.round(item.usedPct), 0, 100)
        : clamp(100 - remainingPct, 0, 100);

    let elapsedWindowPct = 50;
    if (typeof item.resetAtMs === 'number' && Number.isFinite(item.resetAtMs) && item.resetAtMs > 0) {
      const remainingMs = Math.max(0, item.resetAtMs - nowMs);
      const windowMs = inferQuotaWindowMs(remainingMs, options?.defaultWindowMs);
      const elapsedMs = clamp(windowMs - remainingMs, 0, windowMs);
      elapsedWindowPct = Math.round((elapsedMs / windowMs) * 100);
    }

    const paceDeltaPct = Math.round(usedPct - elapsedWindowPct);
    const paceStatus: QuotaPaceStatus =
      usedPct >= 85 || paceDeltaPct >= 15
        ? 'hot'
        : paceDeltaPct > 5
          ? 'ahead'
          : 'on-pace';

    const tone: ModTone =
      paceStatus === 'hot' ? 'danger' : paceStatus === 'ahead' ? 'warn' : 'ok';

    return {
      provider: item.provider,
      label: item.label || item.provider,
      usedPct,
      remainingPct,
      elapsedWindowPct,
      paceDeltaPct,
      paceStatus,
      resetLabel: item.resetLabel ?? null,
      tone,
    };
  });
}

/**
 * Ranks models by total tokens & USD cost and computes week-over-week delta %.
 */
export function buildModelLeaderboard(
  report: QuotaConsumptionReport | null | undefined,
  options?: { nowMs?: number }
): ModelLeaderboardEntry[] {
  if (!report) return [];
  const nowMs = options?.nowMs ?? Date.now();
  const currentWeekStart = nowMs - SEVEN_DAYS_MS;
  const priorWeekStart = nowMs - 2 * SEVEN_DAYS_MS;

  const map = new Map<
    string,
    {
      model: string;
      provider: string;
      totalTokens: number;
      cachedTokens: number;
      estimatedCostUsd: number;
      turnCount: number;
      currWeekTokens: number;
      prevWeekTokens: number;
    }
  >();

  if (report.threads && report.threads.length > 0) {
    for (const thread of report.threads) {
      const model = thread.model?.trim() || thread.provider?.trim() || 'Unknown';
      const existing = map.get(model) ?? {
        model,
        provider: thread.provider || 'local',
        totalTokens: 0,
        cachedTokens: 0,
        estimatedCostUsd: 0,
        turnCount: 0,
        currWeekTokens: 0,
        prevWeekTokens: 0,
      };
      const tokens = Math.max(0, Number(thread.totalTokens) || 0);
      existing.totalTokens += tokens;
      existing.cachedTokens += Math.max(0, Number(thread.cachedTokens) || 0);
      existing.estimatedCostUsd += Math.max(0, Number(thread.estimatedCostUsd) || 0);
      existing.turnCount += Math.max(0, Number(thread.turnCount) || 0);

      const ts = thread.lastActiveAtMs || thread.firstActiveAtMs;
      if (ts >= currentWeekStart && ts <= nowMs + MS_PER_DAY) {
        existing.currWeekTokens += tokens;
      } else if (ts >= priorWeekStart && ts < currentWeekStart) {
        existing.prevWeekTokens += tokens;
      }
      map.set(model, existing);
    }
  } else if (report.providers && report.providers.length > 0) {
    for (const prov of report.providers) {
      map.set(prov.provider, {
        model: prov.provider,
        provider: prov.provider,
        totalTokens: Math.max(0, Number(prov.totalTokens) || 0),
        cachedTokens: Math.max(0, Number(prov.cachedTokens) || 0),
        estimatedCostUsd: Math.max(0, Number(prov.estimatedCostUsd) || 0),
        turnCount: Math.max(0, Number(prov.turnCount) || 0),
        currWeekTokens: 0,
        prevWeekTokens: 0,
      });
    }
  }

  const entries = Array.from(map.values()).sort((a, b) => {
    if (b.estimatedCostUsd !== a.estimatedCostUsd) {
      return b.estimatedCostUsd - a.estimatedCostUsd;
    }
    return b.totalTokens - a.totalTokens;
  });

  const grandTotalTokens = entries.reduce((acc, item) => acc + item.totalTokens, 0);

  return entries.map((item, idx) => {
    const wowDeltaPct =
      item.prevWeekTokens > 0
        ? Math.round(((item.currWeekTokens - item.prevWeekTokens) / item.prevWeekTokens) * 100)
        : null;
    const cacheHitPct =
      item.totalTokens > 0 ? Math.min(100, Math.round((item.cachedTokens / item.totalTokens) * 100)) : 0;

    return {
      model: item.model,
      provider: item.provider,
      colorSlot: toColorSlot(idx),
      totalTokens: item.totalTokens,
      cachedTokens: item.cachedTokens,
      cacheHitPct,
      estimatedCostUsd: item.estimatedCostUsd,
      sharePct: grandTotalTokens > 0 ? Math.round((item.totalTokens / grandTotalTokens) * 100) : 0,
      wowDeltaPct,
      turnCount: item.turnCount,
    };
  });
}

/**
 * Computes remaining prompt-cache TTL seconds from the last active turn timestamp
 * (default 300s Anthropic/provider window), returning formatted `'4m 18s'` or `'expired'`
 * along with semantic tone (`ok | warn | danger`).
 */
export function computePromptCacheCountdown(
  lastActiveAtMs: number | null | undefined,
  options?: { nowMs?: number; ttlSeconds?: number }
): PromptCacheCountdown {
  const ttlSeconds = Math.max(1, Math.round(options?.ttlSeconds ?? DEFAULT_PROMPT_CACHE_TTL_SECONDS));
  const nowMs = options?.nowMs ?? Date.now();

  if (typeof lastActiveAtMs !== 'number' || !Number.isFinite(lastActiveAtMs) || lastActiveAtMs <= 0) {
    return {
      remainingSeconds: 0,
      totalTtlSeconds: ttlSeconds,
      remainingRatio: 0,
      expired: true,
      hasActivity: false,
      label: 'expired',
      compactLabel: 'exp',
      tone: 'danger',
    };
  }

  const elapsedSeconds = Math.max(0, Math.floor((nowMs - lastActiveAtMs) / 1000));
  const remainingSeconds = Math.max(0, ttlSeconds - elapsedSeconds);
  const expired = remainingSeconds <= 0;

  if (expired) {
    return {
      remainingSeconds: 0,
      totalTtlSeconds: ttlSeconds,
      remainingRatio: 0,
      expired: true,
      hasActivity: true,
      label: 'expired',
      compactLabel: 'exp',
      tone: 'danger',
    };
  }

  const mins = Math.floor(remainingSeconds / 60);
  const secs = remainingSeconds % 60;
  const label = mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
  const compactLabel = mins > 0 ? `${mins}m` : `${secs}s`;
  const tone: CacheCountdownTone = remainingSeconds < 60 ? 'warn' : 'ok';

  return {
    remainingSeconds,
    totalTtlSeconds: ttlSeconds,
    remainingRatio: clamp(remainingSeconds / ttlSeconds, 0, 1),
    expired: false,
    hasActivity: true,
    label,
    compactLabel,
    tone,
  };
}
