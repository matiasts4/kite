import { invokeCommand } from './core';

export type UsagePeriod = 'today' | '7d' | '30d' | 'all';
export type UsageOriginFilter = 'all' | 'autonomous' | 'manual';
export type TurnOriginKind = 'manual' | 'routine' | 'subagent' | 'swarm' | 'autonomous';

export interface QuotaConsumptionReportRequest {
  period?: UsagePeriod;
  provider?: string;
  origin?: UsageOriginFilter;
  tzOffsetMinutes?: number;
}

export interface UsagePeakDay {
  day: string;
  totalTokens: number;
  manualTokens: number;
  autonomousTokens: number;
  quotaDeltaPct: number;
  turnCount: number;
}

export interface UsageSummaryMetrics {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
  totalQuotaDeltaPct: number;
  turnCount: number;
  threadCount: number;
  totalDurationMs: number;
  autonomousTokens: number;
  autonomousSharePct: number;
  manualTokens: number;
  manualSharePct: number;
  exactTurnCount: number;
  estimatedTurnCount: number;
  activeDays: number;
  peakDay: UsagePeakDay | null;
  cacheHitPct?: number;
  effectiveTokens?: number;
  avgFreshTokensPerTurn?: number;
  subagentAvgTurnsPerThread?: number;
  highEffortSharePct?: number;
  unattributedQuotaPct?: number;
}

export interface ProviderConsumptionEntry {
  provider: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  sharePct: number;
  quotaDeltaPct: number;
  estimatedCostUsd: number;
  turnCount: number;
  threadCount: number;
}

export interface AgentConsumptionEntry {
  agentId: string | null;
  agentName: string | null;
  engine: string;
  avatar: string | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  sharePct: number;
  quotaDeltaPct: number;
  estimatedCostUsd: number;
  autonomousTokens: number;
  manualTokens: number;
  routineTokens: number;
  subagentTokens: number;
  autonomousSharePct: number;
  turnCount: number;
  threadCount: number;
  routineCount: number;
  totalDurationMs: number;
  avgTokensPerTurn: number;
  topProvider: string;
  isEstimatedOnly: boolean;
  activeDays: number;
  lastActiveAtMs: number;
  efficiencyTag: 'high_burn' | 'autonomous_heavy' | 'normal';
}

export interface ThreadConsumptionEntry {
  threadId: string;
  title: string;
  workspaceId: string | null;
  agentId: string | null;
  agentName: string | null;
  routineId: string | null;
  origin: TurnOriginKind | string;
  provider: string;
  model: string | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  sharePct: number;
  quotaDeltaPct: number;
  estimatedCostUsd: number;
  turnCount: number;
  durationMs: number;
  isEstimated: boolean;
  firstActiveAtMs: number;
  lastActiveAtMs: number;
  heavyReason: 'autonomous_loop' | 'long_duration' | 'high_tokens' | null;
  effort?: string | null;
  cacheHitPct?: number;
  effectiveTokens?: number;
}

export interface UsageEfficiencyAlert {
  kind: string;
  severity: 'warning' | 'info';
  metric: string | number;
  detail: string;
}

export interface DailyConsumptionEntry {
  day: string;
  totalTokens: number;
  manualTokens: number;
  autonomousTokens: number;
  quotaDeltaPct: number;
  turnCount: number;
  byProvider: Record<string, number>;
}

export interface HeatmapConsumptionDay {
  day: string;
  totalTokens: number;
  quotaDeltaPct: number;
  autonomousTokens: number;
  manualTokens: number;
}

export interface QuotaConsumptionReport {
  generatedAtMs: number;
  period: UsagePeriod;
  providerFilter: string;
  originFilter: UsageOriginFilter;
  availableProviders: string[];
  summary: UsageSummaryMetrics;
  providers: ProviderConsumptionEntry[];
  agents: AgentConsumptionEntry[];
  threads: ThreadConsumptionEntry[];
  days: DailyConsumptionEntry[];
  heatmapDays: HeatmapConsumptionDay[];
  efficiencyAlerts?: UsageEfficiencyAlert[];
}

export async function getQuotaConsumptionReport(
  request: QuotaConsumptionReportRequest = {}
): Promise<QuotaConsumptionReport> {
  const tzOffsetMinutes =
    typeof request.tzOffsetMinutes === 'number'
      ? request.tzOffsetMinutes
      : new Date().getTimezoneOffset();
  return invokeCommand<QuotaConsumptionReport>('quota_consumption_report', {
    period: request.period ?? '30d',
    provider: request.provider ?? 'all',
    origin: request.origin ?? 'all',
    tzOffsetMinutes,
  });
}

export async function saveUsageShareCard(period: 'today' | 'week'): Promise<unknown> {
  return invokeCommand('agent_usage_save_card', { period });
}
