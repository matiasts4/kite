import { describe, expect, it } from 'vitest';
import type { QuotaConsumptionReport } from '../../../lib/ipc/usage';
import type { ModQuotasProviderItem } from '../../../lib/mods/modTypes';
import {
  HEATMAP_TOTAL_DAYS,
  HEATMAP_WEEKS,
  STACKED_MODEL_WEEKS,
  buildActivityHeatmap,
  buildModelLeaderboard,
  buildPaceTickedQuotas,
  buildStackedModelChart,
  computePromptCacheCountdown,
  formatCompactTokens,
  formatSignedDelta,
  formatUsdCost,
  formatUtcDayKey,
} from './usageInsightsHelpers';

const FIXED_NOW_MS = Date.UTC(2026, 11, 16, 18, 0, 0); // 2026-12-16T18:00:00Z
const DAY_MS = 86_400_000;

function makeBaseReport(overrides: Partial<QuotaConsumptionReport> = {}): QuotaConsumptionReport {
  return {
    generatedAtMs: FIXED_NOW_MS,
    period: 'all',
    providerFilter: 'all',
    originFilter: 'all',
    availableProviders: ['anthropic', 'openai', 'google'],
    summary: {
      totalTokens: 1_000_000,
      inputTokens: 650_000,
      outputTokens: 350_000,
      cachedTokens: 420_000,
      estimatedCostUsd: 20,
      totalQuotaDeltaPct: 32,
      turnCount: 80,
      threadCount: 12,
      totalDurationMs: 120_000,
      autonomousTokens: 300_000,
      autonomousSharePct: 30,
      manualTokens: 700_000,
      manualSharePct: 70,
      exactTurnCount: 80,
      estimatedTurnCount: 0,
      activeDays: 5,
      peakDay: null,
    },
    providers: [],
    agents: [],
    threads: [],
    days: [],
    heatmapDays: [],
    ...overrides,
  };
}

describe('usageInsightsHelpers', () => {
  describe('buildActivityHeatmap', () => {
    it('returns an exact 53x7 (371-day) matrix with zeroed graceful fallback when report is empty', () => {
      const result = buildActivityHeatmap(null, { nowMs: FIXED_NOW_MS });
      expect(result.cells).toHaveLength(HEATMAP_TOTAL_DAYS);
      expect(result.weeks).toHaveLength(HEATMAP_WEEKS);
      expect(result.activeDays).toBe(0);
      expect(result.totalTokens).toBe(0);
      expect(result.currentStreakDays).toBe(0);
      expect(result.longestStreakDays).toBe(0);
      expect(result.peakDay).toBeNull();
      expect(result.cells.every((c) => c.level === 0)).toBe(true);
      expect(result.cells[result.cells.length - 1].date).toBe('2026-12-16');
    });

    it('buckets intensity levels 0..4, calculates streaks, active days, and cost totals', () => {
      const today = formatUtcDayKey(FIXED_NOW_MS);
      const d1 = formatUtcDayKey(FIXED_NOW_MS - 1 * DAY_MS);
      const d2 = formatUtcDayKey(FIXED_NOW_MS - 2 * DAY_MS);
      const d5 = formatUtcDayKey(FIXED_NOW_MS - 5 * DAY_MS);
      const d6 = formatUtcDayKey(FIXED_NOW_MS - 6 * DAY_MS);
      const d7 = formatUtcDayKey(FIXED_NOW_MS - 7 * DAY_MS);
      const d8 = formatUtcDayKey(FIXED_NOW_MS - 8 * DAY_MS);

      const report = makeBaseReport({
        heatmapDays: [
          { day: today, totalTokens: 100_000, quotaDeltaPct: 4, autonomousTokens: 20_000, manualTokens: 80_000 },
          { day: d1, totalTokens: 60_000, quotaDeltaPct: 2, autonomousTokens: 10_000, manualTokens: 50_000 },
          { day: d2, totalTokens: 40_000, quotaDeltaPct: 1, autonomousTokens: 0, manualTokens: 40_000 },
          { day: d5, totalTokens: 20_000, quotaDeltaPct: 1, autonomousTokens: 0, manualTokens: 20_000 },
          { day: d6, totalTokens: 15_000, quotaDeltaPct: 1, autonomousTokens: 0, manualTokens: 15_000 },
          { day: d7, totalTokens: 80_000, quotaDeltaPct: 3, autonomousTokens: 30_000, manualTokens: 50_000 },
          { day: d8, totalTokens: 10_000, quotaDeltaPct: 0.5, autonomousTokens: 0, manualTokens: 10_000 },
        ],
      });

      const result = buildActivityHeatmap(report, { nowMs: FIXED_NOW_MS });
      expect(result.activeDays).toBe(7);
      expect(result.currentStreakDays).toBe(3);
      expect(result.longestStreakDays).toBe(4);
      expect(result.peakDay).toEqual({ date: today, totalTokens: 100_000 });
      expect(result.totalTokens).toBe(325_000);
      expect(result.totalCostUsd).toBeCloseTo(6.5, 4);

      const byDate = new Map(result.cells.map((c) => [c.date, c]));
      expect(byDate.get(today)?.level).toBe(4);
      expect(byDate.get(d7)?.level).toBe(4);
      expect(byDate.get(d1)?.level).toBe(3);
      expect(byDate.get(d2)?.level).toBe(2);
      expect(byDate.get(d5)?.level).toBe(1);
      expect(result.monthLabels.length).toBeGreaterThanOrEqual(12);
    });
  });

  describe('buildStackedModelChart', () => {
    it('builds 26 weekly bars segmented by top 4 models plus Other with share percentages', () => {
      const report = makeBaseReport({
        threads: [
          {
            threadId: 't1', title: 'A', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'anthropic', model: 'claude-sonnet-4',
            totalTokens: 400_000, inputTokens: 300_000, outputTokens: 100_000, cachedTokens: 200_000,
            sharePct: 40, quotaDeltaPct: 10, estimatedCostUsd: 6, turnCount: 10, durationMs: 1000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 2 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, heavyReason: null,
          },
          {
            threadId: 't2', title: 'B', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'openai', model: 'gpt-5',
            totalTokens: 250_000, inputTokens: 150_000, outputTokens: 100_000, cachedTokens: 50_000,
            sharePct: 25, quotaDeltaPct: 8, estimatedCostUsd: 5, turnCount: 8, durationMs: 1000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 2 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, heavyReason: null,
          },
          {
            threadId: 't3', title: 'C', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'google', model: 'gemini-2.5-pro',
            totalTokens: 150_000, inputTokens: 100_000, outputTokens: 50_000, cachedTokens: 30_000,
            sharePct: 15, quotaDeltaPct: 5, estimatedCostUsd: 2, turnCount: 5, durationMs: 1000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 10 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 9 * DAY_MS, heavyReason: null,
          },
          {
            threadId: 't4', title: 'D', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'anthropic', model: 'claude-opus-4',
            totalTokens: 100_000, inputTokens: 60_000, outputTokens: 40_000, cachedTokens: 20_000,
            sharePct: 10, quotaDeltaPct: 4, estimatedCostUsd: 4, turnCount: 4, durationMs: 1000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 10 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 9 * DAY_MS, heavyReason: null,
          },
          {
            threadId: 't5', title: 'E', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'openai', model: 'o3-mini',
            totalTokens: 60_000, inputTokens: 40_000, outputTokens: 20_000, cachedTokens: 0,
            sharePct: 6, quotaDeltaPct: 2, estimatedCostUsd: 1, turnCount: 3, durationMs: 1000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, heavyReason: null,
          },
          {
            threadId: 't6', title: 'F', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'local', model: 'qwen-coder',
            totalTokens: 40_000, inputTokens: 30_000, outputTokens: 10_000, cachedTokens: 0,
            sharePct: 4, quotaDeltaPct: 0, estimatedCostUsd: 0, turnCount: 2, durationMs: 1000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, heavyReason: null,
          },
        ],
      });

      const series = buildStackedModelChart(report, { nowMs: FIXED_NOW_MS });
      expect(series.weeks).toHaveLength(STACKED_MODEL_WEEKS);
      expect(series.models.map((m) => m.model)).toEqual([
        'claude-sonnet-4',
        'gpt-5',
        'gemini-2.5-pro',
        'claude-opus-4',
        'Other',
      ]);
      expect(series.models[4].totalTokens).toBe(100_000);
      expect(series.models[4].sharePct).toBe(10);
      expect(series.totalTokens).toBe(1_000_000);

      const latestWeek = series.weeks[series.weeks.length - 1];
      expect(latestWeek.totalTokens).toBe(750_000);
      expect(latestWeek.segments.length).toBe(3);
    });

    it('returns clean empty 26-week series when report is missing', () => {
      const series = buildStackedModelChart(null, { nowMs: FIXED_NOW_MS });
      expect(series.weeks).toHaveLength(26);
      expect(series.models).toEqual([]);
      expect(series.maxWeekTokens).toBe(0);
    });
  });

  describe('buildPaceTickedQuotas', () => {
    it('classifies on-pace, ahead, and hot quota bars against elapsed window ratio', () => {
      const fiveHoursMs = 5 * 3_600_000;
      const providers: ModQuotasProviderItem[] = [
        {
          provider: 'anthropic',
          label: 'Claude 5h',
          remainingPct: 65, // 35% used vs 50% elapsed -> on-pace
          resetAtMs: FIXED_NOW_MS + 2.5 * 3_600_000,
          resetLabel: '2h 30m',
          tone: 'ok',
        },
        {
          provider: 'openai',
          label: 'Codex 5h',
          remainingPct: 40, // 60% used vs 50% elapsed (+10%) -> ahead
          resetAtMs: FIXED_NOW_MS + 2.5 * 3_600_000,
          resetLabel: '2h 30m',
          tone: 'warn',
        },
        {
          provider: 'google',
          label: 'Gemini 5h',
          remainingPct: 10, // 90% used vs 50% elapsed (+40%) -> hot
          resetAtMs: FIXED_NOW_MS + 2.5 * 3_600_000,
          resetLabel: '2h 30m',
          tone: 'danger',
        },
      ];

      const items = buildPaceTickedQuotas(providers, {
        nowMs: FIXED_NOW_MS,
        defaultWindowMs: fiveHoursMs,
      });

      expect(items[0].elapsedWindowPct).toBe(50);
      expect(items[0].paceStatus).toBe('on-pace');
      expect(items[0].tone).toBe('ok');

      expect(items[1].paceStatus).toBe('ahead');
      expect(items[1].paceDeltaPct).toBe(10);
      expect(items[1].tone).toBe('warn');

      expect(items[2].paceStatus).toBe('hot');
      expect(items[2].usedPct).toBe(90);
      expect(items[2].tone).toBe('danger');
    });
  });

  describe('buildModelLeaderboard', () => {
    it('ranks models by cost/tokens and computes week-over-week delta percentage', () => {
      const report = makeBaseReport({
        threads: [
          {
            threadId: 'cur-1', title: 'Current', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'anthropic', model: 'claude-sonnet-4',
            totalTokens: 300_000, inputTokens: 200_000, outputTokens: 100_000, cachedTokens: 150_000,
            sharePct: 60, quotaDeltaPct: 12, estimatedCostUsd: 9.5, turnCount: 14, durationMs: 2000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 2 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, heavyReason: null,
          },
          {
            threadId: 'prev-1', title: 'Prior', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'anthropic', model: 'claude-sonnet-4',
            totalTokens: 200_000, inputTokens: 140_000, outputTokens: 60_000, cachedTokens: 100_000,
            sharePct: 40, quotaDeltaPct: 8, estimatedCostUsd: 6.0, turnCount: 10, durationMs: 2000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 10 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 9 * DAY_MS, heavyReason: null,
          },
          {
            threadId: 'cur-2', title: 'GPT', workspaceId: null, agentId: null, agentName: null, routineId: null,
            origin: 'manual', provider: 'openai', model: 'gpt-5',
            totalTokens: 100_000, inputTokens: 70_000, outputTokens: 30_000, cachedTokens: 25_000,
            sharePct: 20, quotaDeltaPct: 4, estimatedCostUsd: 4.0, turnCount: 6, durationMs: 1000,
            isEstimated: false, firstActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, lastActiveAtMs: FIXED_NOW_MS - 1 * DAY_MS, heavyReason: null,
          },
        ],
      });

      const board = buildModelLeaderboard(report, { nowMs: FIXED_NOW_MS });
      expect(board).toHaveLength(2);
      expect(board[0].model).toBe('claude-sonnet-4');
      expect(board[0].estimatedCostUsd).toBeCloseTo(15.5, 4);
      expect(board[0].wowDeltaPct).toBe(50); // (300k - 200k) / 200k = +50%
      expect(board[0].cacheHitPct).toBe(50);
      expect(board[1].model).toBe('gpt-5');
      expect(board[1].wowDeltaPct).toBeNull();
    });
  });

  describe('computePromptCacheCountdown', () => {
    it('formats remaining TTL as "4m 18s" with ok tone', () => {
      const lastActiveAtMs = FIXED_NOW_MS - 42_000; // 258s remaining = 4m 18s
      const res = computePromptCacheCountdown(lastActiveAtMs, { nowMs: FIXED_NOW_MS });
      expect(res.remainingSeconds).toBe(258);
      expect(res.label).toBe('4m 18s');
      expect(res.compactLabel).toBe('4m');
      expect(res.tone).toBe('ok');
      expect(res.expired).toBe(false);
    });

    it('switches to warn tone under 60 seconds', () => {
      const lastActiveAtMs = FIXED_NOW_MS - 258_000; // 42s remaining
      const res = computePromptCacheCountdown(lastActiveAtMs, { nowMs: FIXED_NOW_MS });
      expect(res.remainingSeconds).toBe(42);
      expect(res.label).toBe('42s');
      expect(res.compactLabel).toBe('42s');
      expect(res.tone).toBe('warn');
      expect(res.expired).toBe(false);
    });

    it('returns expired with danger tone when TTL elapsed or no activity', () => {
      const expiredRes = computePromptCacheCountdown(FIXED_NOW_MS - 305_000, { nowMs: FIXED_NOW_MS });
      expect(expiredRes.expired).toBe(true);
      expect(expiredRes.label).toBe('expired');
      expect(expiredRes.tone).toBe('danger');

      const emptyRes = computePromptCacheCountdown(null, { nowMs: FIXED_NOW_MS });
      expect(emptyRes.expired).toBe(true);
      expect(emptyRes.hasActivity).toBe(false);
      expect(emptyRes.label).toBe('expired');
      expect(emptyRes.tone).toBe('danger');
    });
  });

  describe('formatters', () => {
    it('formats tokens, USD cost, and signed deltas cleanly', () => {
      expect(formatCompactTokens(1_450_000)).toBe('1.4M');
      expect(formatCompactTokens(42_500)).toBe('42.5K');
      expect(formatCompactTokens(420)).toBe('420');
      expect(formatUsdCost(0)).toBe('$0.00');
      expect(formatUsdCost(0.004)).toBe('<$0.01');
      expect(formatUsdCost(12.345)).toBe('$12.35');
      expect(formatSignedDelta(24)).toBe('+24%');
      expect(formatSignedDelta(-8)).toBe('-8%');
      expect(formatSignedDelta(null)).toBe('—');
    });
  });
});
