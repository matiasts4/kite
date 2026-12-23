import { invokeCommand, isTauriEnvironment } from './ipc';
import type {
  BrowserCostRunView,
  BrowserCostSummaryView,
  BrowserCostTotalsView,
  ModelPricingRowView,
} from '../types';
import {
  formatMs,
  formatPercent,
  formatTokenCount,
  formatUsd,
} from './headroomMonitor';
import {
  parseContextV1Engine,
  type ContextV1EngineView,
} from './contextMonitorV1';

export { formatMs, formatPercent, formatTokenCount, formatUsd };
export type { ContextV1EngineView };

export const CONTEXT_OFFLINE_MESSAGE = 'Context engine has no recorded activity yet.';

export interface ContextTotals {
  requests: number;
  rawTokens: number;
  compressedTokens: number;
  tokensSaved: number;
  savingsPercent: number;
  cacheHits: number;
  cacheHitRate: number;
  estimatedUsdSaved: number;
  weightedUsdSaved: number;
  grossTokensSaved: number;
  ccrRetrievedTokens: number;
  ccrRetrieveCalls: number;
  effectiveTokens: number;
  mechanismOverheadTokens: number;
  mechanismOverheadFrac: number;
  fallbackPricedSessions: number;
  overheadByKind: Record<string, number>;
}

export interface ContextEconomySummary {
  activeEnvFacts: number;
  candidateEnvFacts: number;
  prunedToolsCount: number;
  pendingPruneCount: number;
  loopNudges: number;
  loopAborts: number;
  fallbackPricedSessions: number;
}

export type FoldMode = 'off' | 'auto';

export interface CacheLedgerSummaryView {
  requests: number;
  inputTokens: number;
  cachedTokens: number;
  cacheHitPct: number;
  newContentTokens: number;
  compRepayTokens: number;
  ttlRepayTokens: number;
  residual: number;
  foldCount: number;
  foldsPaidBack: number;
  foldPaybackRatio: number;
  topAttributionCause: string | null;
}

export interface ContextQuotaEconomyView {
  cacheHitPct: number;
  subagentSharePct: number;
  avgTurnsPerSubagent: number;
  highEffortSharePct: number;
  turnCount: number;
  duplicateRulesCount: number;
}

export interface CtxEconomyConfigView {
  enabled: boolean;
  shadow: boolean;
  loop_guard: 'off' | 'on';
  loop_guard_level: 'conservative' | 'default' | 'aggressive';
  loop_guard_nudges: number;
  env_facts: 'off' | 'envfacts' | 'on';
  env_facts_propose_every: number;
  env_facts_max_facts: number;
  env_facts_max_tokens: number;
  tool_prune: 'off' | 'propose' | 'auto';
  tool_prune_evidence: number;
  tool_prune_min_sessions: number;
  tool_prune_sessions: number;
  tool_prune_quiet_minutes: number;
  history_import: boolean;
  fold_mode?: FoldMode;
  foldMode?: FoldMode;
  output_steering?: boolean;
  outputSteering?: boolean;
  verbosity_level?: number;
  verbosityLevel?: number;
  effort_routing?: boolean;
  effortRouting?: boolean;
  reasoning_drop?: boolean;
  reasoningDrop?: boolean;
  image_rescale?: boolean;
  imageRescale?: boolean;
  image_rescale_max_dim?: number;
  imageRescaleMaxDim?: number;
}

export interface ContextAgentRow {
  agent: string;
  requests: number;
  tokensSaved: number;
  savingsPercent: number;
  cacheHits: number;
}

export interface ContextModelRow {
  model: string;
  requests: number;
  tokensSaved: number;
  savingsUsd: number;
  savingsPercent: number;
}

export interface ContextCategoryRow {
  category: string;
  requests: number;
  tokensSaved: number;
  savingsPercent: number;
}

export interface ContextFeatureRow {
  feature: string;
  category: string;
  requests: number;
  rawTokens: number;
  compressedTokens: number;
  tokensSaved: number;
  savingsPercent: number;
  cacheHits: number;
  avgOverheadMs: number;
}

export interface QuotaPreservationView {
  savedTokens30d: number;
  proEquivalentPct: number;
  tier5xPct: number;
  tier20xPct: number;
}

export interface ContextDiscoverCandidate {
  command: string;
  count: number;
  estimatedMissedTokens: number;
}

export interface ContextDiscoveryView {
  scannedCommands: number;
  alreadyOptimized: number;
  missedCommands: number;
  estimatedMissedTokens: number;
  topCandidates: ContextDiscoverCandidate[];
}

export interface ContextAuditFinding {
  kind: string;
  agent: string;
  path: string;
  label: string;
  wastedTokens: number;
  fixable: boolean;
  detail: string;
}

export interface ContextPromptAuditView {
  totalFiles: number;
  totalTokens: number;
  wastedTokens: number;
  duplicateBlocks: number;
  staleBlocks: number;
  oversizedFiles: number;
  findings: ContextAuditFinding[];
}

export interface ContextBenchmarkView {
  sessions: number;
  llmTurns: number;
  logicalOps: number;
  turnsPer10LogicalOps: number;
  avgBatchPacking: number;
  effectiveTps: number;
  avgContextTokens: number;
  turn1MedianTokens: number;
  turnsGe150kPct: number;
  multimodal180kTurns: number;
  avgCacheHitRate: number;
  prefixAlignmentPct: number;
  topCacheMissCause: string;
  totalCacheMisses: number;
  sustainedCollapseRuns: number;
  weightedBillableQuotaPerOp: number;
}

export interface ContextMonitorView {
  engineVersion: string | null;
  activeSessionId: string | null;
  lifetime: ContextTotals;
  session: ContextTotals;
  agents: ContextAgentRow[];
  models: ContextModelRow[];
  categories: ContextCategoryRow[];
  features: ContextFeatureRow[];
  discovery: ContextDiscoveryView;
  audit: ContextPromptAuditView;
  benchmark?: ContextBenchmarkView;
  sparkline: number[];
  avgOverheadMs: number;
  ccrEntries: number;
  ccrRetrieveCalls: number;
  ccrRetrieveTokens: number;
  sharedEntries: number;
  readRecords: number;
  kvSessions: number;
  kvPrefixHits: number;
  toolCacheEntries: number;
  quotaPreservation: QuotaPreservationView;
  economy?: ContextEconomySummary;
  cacheLedger?: CacheLedgerSummaryView;
  quotaEconomy?: ContextQuotaEconomyView;
  browserCost?: BrowserCostSummaryView;
  androidCost?: BrowserCostSummaryView;
  v1Engine?: ContextV1EngineView;
}

export function formatContextCategoryLabel(category: string): string {
  switch (category.trim()) {
    case 'read':
      return 'Read';
    case 'exec':
    case 'cmd':
      return 'CLI Commands';
    case 'compress':
      return 'Compression';
    case 'share':
      return 'Shared Handoffs';
    case 'ccr':
      return 'CCR Retrieval';
    case 'mcp':
      return 'MCP Responses';
    case 'runtime':
      return 'In-Process Runtime';
    case 'browser':
      return 'Browser';
    default:
      return category;
  }
}

export function formatContextFeatureLabel(feature: string): string {
  const f = feature.trim();
  if (f === 'read:dedup' || f === 'read:stub') return 'Read · Dedup (cache)';
  if (f === 'read:signatures') return 'Read · Signatures';
  if (f === 'read:map') return 'Read · Structural map';
  if (f === 'read:diff') return 'Read · Diff delta';
  if (f === 'read:lines' || f.startsWith('read:lines:')) return 'Read · Line range';
  if (f === 'read:auto') return 'Read · Auto';
  if (f === 'read:full') return 'Read · Full';
  if (f === 'stage1_tabular') return 'JSON Crusher · Tabular + Dictionary';
  if (f === 'stage2_crushed') return 'JSON Crusher · Anchors + CCR';
  if (f === 'exec:json_crusher') return 'JSON Crusher · CLI';
  if (f.startsWith('cache:')) return `Command cache · ${f.slice('cache:'.length)}`;
  if (f.startsWith('lossless:')) return `Lossless compression · ${f.slice('lossless:'.length)}`;
  if (f === 'share:put') return 'Shared handoff · Write';
  if (f === 'share:get') return 'Shared handoff · Read';
  if (f === 'share:get_full') return 'Shared handoff · Full';
  if (f === 'ccr:retrieve') return 'Selective retrieval (CCR)';
  if (f === 'runtime:thread_history') return 'Runtime · Thread history';
  if (f === 'runtime:subagent_handoff') return 'Runtime · Subagent handoff';
  if (f.startsWith('runtime:')) return `Runtime · ${f.slice('runtime:'.length)}`;
  if (f === 'browser:snapshot_stub') return 'Browser · Unchanged snapshot (cache)';
  if (f === 'browser:ax_diff') return 'Browser · Semantic AX delta';
  if (f === 'browser:chrome_strip') return 'Browser · Origin chrome strip';
  if (f === 'browser:network_crush') return 'Browser · Compressed network & console';
  if (f === 'browser:screenshot_dedup') return 'Browser · Screenshot dedup';
  if (f === 'browser:recipe_replay') return 'Browser · Deterministic replay (0 tokens)';
  if (f.startsWith('browser:')) return `Browser · ${f.slice('browser:'.length)}`;
  if (f === 'kite_batch_search') return 'Batched Search (MCP/CLI)';
  if (f === 'kite_outline') return 'Batched Outline (MCP/CLI)';
  if (f === 'kite_read_slices') return 'Batched Slices (MCP/CLI)';
  if (f === 'kite_run_checks') return 'Parallel Checks (MCP/CLI)';
  if (f.startsWith('mcp:')) return `MCP Proxy · ${f.slice('mcp:'.length)}`;
  if (f.startsWith('exec:')) return `CLI Filter · ${f.slice('exec:'.length)}`;
  return f;
}

export type ContextMonitorState =
  | { status: 'online'; view: ContextMonitorView }
  | { status: 'offline'; message: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parseBrowserCostTotals(raw: Record<string, unknown> | null): BrowserCostTotalsView {
  return {
    runs: num(raw?.runs),
    actionCount: num(raw?.actionCount ?? raw?.action_count),
    rawTokens: num(raw?.rawTokens ?? raw?.raw_tokens),
    deliveredTokens: num(raw?.deliveredTokens ?? raw?.delivered_tokens),
    tokensSaved: num(raw?.tokensSaved ?? raw?.tokens_saved),
    savingsPercent: num(raw?.savingsPercent ?? raw?.savings_percent),
    screenshotCount: num(raw?.screenshotCount ?? raw?.screenshot_count),
    screenshotDedupHits: num(raw?.screenshotDedupHits ?? raw?.screenshot_dedup_hits),
    recipeReplays: num(raw?.recipeReplays ?? raw?.recipe_replays),
    axStubs: num(raw?.axStubs ?? raw?.ax_stubs),
    axDiffs: num(raw?.axDiffs ?? raw?.ax_diffs),
    chromeStrips: num(raw?.chromeStrips ?? raw?.chrome_strips),
    baselineUsd: num(raw?.baselineUsd ?? raw?.baseline_usd),
    actualUsd: num(raw?.actualUsd ?? raw?.actual_usd),
    savedUsd: num(raw?.savedUsd ?? raw?.saved_usd),
    costReductionPct: num(raw?.costReductionPct ?? raw?.cost_reduction_pct),
  };
}

export function emptyBrowserCostSummary(): BrowserCostSummaryView {
  return {
    lifetime: parseBrowserCostTotals(null),
    session: parseBrowserCostTotals(null),
    recentRuns: [],
    pricing: [],
  };
}

function combineQaCostTotals(
  a: BrowserCostTotalsView,
  b: BrowserCostTotalsView
): BrowserCostTotalsView {
  const rawTokens = a.rawTokens + b.rawTokens;
  const deliveredTokens = a.deliveredTokens + b.deliveredTokens;
  const tokensSaved = a.tokensSaved + b.tokensSaved;
  const baselineUsd = a.baselineUsd + b.baselineUsd;
  const actualUsd = a.actualUsd + b.actualUsd;
  const savedUsd = a.savedUsd + b.savedUsd;
  const savingsPercent = rawTokens > 0 ? (tokensSaved / rawTokens) * 100 : 0;
  const costReductionPct = baselineUsd > 0 ? (savedUsd / baselineUsd) * 100 : 0;

  return {
    runs: a.runs + b.runs,
    actionCount: a.actionCount + b.actionCount,
    rawTokens,
    deliveredTokens,
    tokensSaved,
    savingsPercent,
    screenshotCount: a.screenshotCount + b.screenshotCount,
    screenshotDedupHits: a.screenshotDedupHits + b.screenshotDedupHits,
    recipeReplays: a.recipeReplays + b.recipeReplays,
    axStubs: a.axStubs + b.axStubs,
    axDiffs: a.axDiffs + b.axDiffs,
    chromeStrips: a.chromeStrips + b.chromeStrips,
    baselineUsd,
    actualUsd,
    savedUsd,
    costReductionPct,
  };
}

export function combineQaCostSummaries(
  browserCost?: BrowserCostSummaryView,
  androidCost?: BrowserCostSummaryView
): BrowserCostSummaryView {
  if (!browserCost && !androidCost) return emptyBrowserCostSummary();
  if (browserCost && !androidCost) return browserCost;
  if (!browserCost && androidCost) return androidCost;

  const b = browserCost!;
  const a = androidCost!;
  const recentRuns = [...b.recentRuns, ...a.recentRuns].sort(
    (left, right) => right.updatedAt - left.updatedAt
  );
  const pricing = b.pricing.length > 0 ? b.pricing : a.pricing;

  return {
    lifetime: combineQaCostTotals(b.lifetime, a.lifetime),
    session: combineQaCostTotals(b.session, a.session),
    recentRuns,
    pricing,
  };
}

export function parseBrowserCostSummary(rawInput: unknown): BrowserCostSummaryView {
  const root = asRecord(rawInput);
  if (!root) return emptyBrowserCostSummary();
  const recentRaw = Array.isArray(root.recentRuns ?? root.recent_runs)
    ? ((root.recentRuns ?? root.recent_runs) as unknown[])
    : [];
  const pricingRaw = Array.isArray(root.pricing) ? root.pricing : [];

  const recentRuns: BrowserCostRunView[] = recentRaw
    .map((item): BrowserCostRunView | null => {
      const r = asRecord(item);
      const sessionId = text(r?.sessionId ?? r?.session_id);
      if (!r || !sessionId) return null;
      return {
        sessionId,
        threadId: text(r.threadId ?? r.thread_id),
        agent: text(r.agent) ?? 'browser-agent',
        provider: text(r.provider) ?? 'local',
        model: text(r.model) ?? 'default',
        lastOrigin: text(r.lastOrigin ?? r.last_origin) ?? '',
        actionCount: num(r.actionCount ?? r.action_count),
        rawTokens: num(r.rawTokens ?? r.raw_tokens),
        deliveredTokens: num(r.deliveredTokens ?? r.delivered_tokens),
        tokensSaved: num(r.tokensSaved ?? r.tokens_saved),
        screenshotCount: num(r.screenshotCount ?? r.screenshot_count),
        screenshotDedupHits: num(r.screenshotDedupHits ?? r.screenshot_dedup_hits),
        recipeReplays: num(r.recipeReplays ?? r.recipe_replays),
        axStubs: num(r.axStubs ?? r.ax_stubs),
        axDiffs: num(r.axDiffs ?? r.ax_diffs),
        chromeStrips: num(r.chromeStrips ?? r.chrome_strips),
        baselineUsd: num(r.baselineUsd ?? r.baseline_usd),
        actualUsd: num(r.actualUsd ?? r.actual_usd),
        savedUsd: num(r.savedUsd ?? r.saved_usd),
        costReductionPct: num(r.costReductionPct ?? r.cost_reduction_pct),
        startedAt: num(r.startedAt ?? r.started_at),
        updatedAt: num(r.updatedAt ?? r.updated_at),
      };
    })
    .filter((row): row is BrowserCostRunView => row != null);

  const pricing: ModelPricingRowView[] = pricingRaw
    .map((item): ModelPricingRowView | null => {
      const p = asRecord(item);
      const modelPattern = text(p?.modelPattern ?? p?.model_pattern);
      if (!p || !modelPattern) return null;
      return {
        modelPattern,
        inputUsdPer1m: num(p.inputUsdPer1m ?? p.input_usd_per_1m),
        cachedInputUsdPer1m: num(p.cachedInputUsdPer1m ?? p.cached_input_usd_per_1m),
        outputUsdPer1m: num(p.outputUsdPer1m ?? p.output_usd_per_1m),
        imageTokensPerShot: num(p.imageTokensPerShot ?? p.image_tokens_per_shot),
        updatedAt: num(p.updatedAt ?? p.updated_at),
      };
    })
    .filter((row): row is ModelPricingRowView => row != null);

  return {
    lifetime: parseBrowserCostTotals(asRecord(root.lifetime)),
    session: parseBrowserCostTotals(asRecord(root.session)),
    recentRuns,
    pricing,
  };
}

export function formatUsdCompact(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function parseOverheadByKind(raw: unknown): Record<string, number> {
  const rec = asRecord(raw);
  if (!rec) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec)) {
    const parsed = num(v, -1);
    if (parsed >= 0) out[k] = parsed;
  }
  return out;
}

function parseTotals(raw: Record<string, unknown> | null): ContextTotals {
  const tokensSaved = num(raw?.tokens_saved);
  return {
    requests: num(raw?.requests),
    rawTokens: num(raw?.raw_tokens),
    compressedTokens: num(raw?.compressed_tokens),
    tokensSaved,
    savingsPercent: num(raw?.savings_percent),
    cacheHits: num(raw?.cache_hits),
    cacheHitRate: num(raw?.cache_hit_rate),
    estimatedUsdSaved: num(raw?.estimated_usd_saved),
    weightedUsdSaved: num(raw?.weighted_usd_saved, num(raw?.estimated_usd_saved)),
    grossTokensSaved:
      raw?.gross_tokens_saved !== undefined && raw?.gross_tokens_saved !== null
        ? num(raw.gross_tokens_saved, tokensSaved)
        : tokensSaved,
    ccrRetrievedTokens: num(raw?.ccr_retrieved_tokens),
    ccrRetrieveCalls: num(raw?.ccr_retrieve_calls),
    effectiveTokens: num(raw?.effective_tokens ?? raw?.effectiveTokens),
    mechanismOverheadTokens: num(raw?.mechanism_overhead_tokens ?? raw?.mechanismOverheadTokens),
    mechanismOverheadFrac: num(raw?.mechanism_overhead_frac ?? raw?.mechanismOverheadFrac),
    fallbackPricedSessions: num(raw?.fallback_priced_sessions ?? raw?.fallbackPricedSessions),
    overheadByKind: parseOverheadByKind(raw?.overhead_by_kind ?? raw?.overheadByKind),
  };
}

export function parseContextMonitorEnvelope(payload: unknown): ContextMonitorState {
  const root = asRecord(payload);
  if (!root || root.ok !== true) {
    return { status: 'offline', message: CONTEXT_OFFLINE_MESSAGE };
  }

  const lifetime = parseTotals(asRecord(root.lifetime));
  const session = parseTotals(asRecord(root.session));

  const agents = Array.isArray(root.agents)
    ? root.agents
        .map((item) => {
          const row = asRecord(item);
          const agent = text(row?.agent);
          if (!row || !agent) return null;
          return {
            agent,
            requests: num(row.requests),
            tokensSaved: num(row.tokens_saved),
            savingsPercent: num(row.savings_percent),
            cacheHits: num(row.cache_hits),
          };
        })
        .filter((r): r is ContextAgentRow => r != null)
    : [];

  const models = Array.isArray(root.models)
    ? root.models
        .map((item) => {
          const row = asRecord(item);
          const model = text(row?.model);
          if (!row || !model) return null;
          return {
            model,
            requests: num(row.requests),
            tokensSaved: num(row.tokens_saved),
            savingsUsd: num(row.savings_usd),
            savingsPercent: num(row.savings_percent),
          };
        })
        .filter((r): r is ContextModelRow => r != null)
    : [];

  const categories = Array.isArray(root.categories)
    ? root.categories
        .map((item) => {
          const row = asRecord(item);
          const category = text(row?.category);
          if (!row || !category) return null;
          return {
            category,
            requests: num(row.requests),
            tokensSaved: num(row.tokens_saved),
            savingsPercent: num(row.savings_percent),
          };
        })
        .filter((r): r is ContextCategoryRow => r != null)
    : [];

  const features = Array.isArray(root.features)
    ? root.features
        .map((item) => {
          const row = asRecord(item);
          const feature = text(row?.feature);
          if (!row || !feature) return null;
          return {
            feature,
            category: text(row.category) ?? 'other',
            requests: num(row.requests),
            rawTokens: num(row.raw_tokens),
            compressedTokens: num(row.compressed_tokens),
            tokensSaved: num(row.tokens_saved),
            savingsPercent: num(row.savings_percent),
            cacheHits: num(row.cache_hits),
            avgOverheadMs: num(row.avg_overhead_ms),
          };
        })
        .filter((r): r is ContextFeatureRow => r != null)
    : [];

  const sparkline = Array.isArray(root.recent_sparkline)
    ? root.recent_sparkline
        .map((v) => num(v, -1))
        .filter((v) => v >= 0)
    : [];

  const quotaRaw = asRecord(root.quota_preservation);
  const discoveryRaw = asRecord(root.discovery);
  const topCandidates = Array.isArray(discoveryRaw?.top_candidates)
    ? discoveryRaw.top_candidates
        .map((item) => {
          const row = asRecord(item);
          const command = text(row?.command);
          if (!row || !command) return null;
          return {
            command,
            count: num(row.count),
            estimatedMissedTokens: num(row.estimated_missed_tokens),
          };
        })
        .filter((r): r is ContextDiscoverCandidate => r != null)
    : [];

  const auditRaw = asRecord(root.audit);
  const auditFindings = Array.isArray(auditRaw?.findings)
    ? auditRaw.findings
        .map((item) => {
          const row = asRecord(item);
          const kind = text(row?.kind);
          if (!row || !kind) return null;
          return {
            kind,
            agent: text(row.agent) ?? 'host',
            path: text(row.path) ?? '',
            label: text(row.label) ?? kind,
            wastedTokens: num(row.wasted_tokens),
            fixable: bool(row.fixable),
            detail: text(row.detail) ?? '',
          };
        })
        .filter((r): r is ContextAuditFinding => r != null)
    : [];

  const ccrRetrieveCalls = num(root.ccr_retrieve_calls, lifetime.ccrRetrieveCalls);
  const ccrRetrieveTokens = num(root.ccr_retrieve_tokens, lifetime.ccrRetrievedTokens);

  const benchRaw = asRecord(root.benchmark);
  const missRaw = asRecord(benchRaw?.cache_misses);
  const benchmark: ContextBenchmarkView | undefined =
    benchRaw && num(benchRaw.sessions) > 0
      ? {
          sessions: num(benchRaw.sessions),
          llmTurns: num(benchRaw.llm_turns),
          logicalOps: num(benchRaw.logical_ops),
          turnsPer10LogicalOps: num(benchRaw.turns_per_10_logical_ops),
          avgBatchPacking: num(benchRaw.avg_batch_packing),
          effectiveTps: num(benchRaw.effective_tps),
          avgContextTokens: num(benchRaw.avg_context_tokens),
          turn1MedianTokens: num(benchRaw.turn1_median_tokens),
          turnsGe150kPct: num(benchRaw.turns_ge_150k_pct),
          multimodal180kTurns: num(benchRaw.multimodal_180k_turns),
          avgCacheHitRate: num(benchRaw.avg_cache_hit_rate),
          prefixAlignmentPct: num(benchRaw.prefix_alignment_pct),
          topCacheMissCause: text(benchRaw.top_cache_miss_cause) ?? 'none',
          totalCacheMisses: num(missRaw?.total_misses),
          sustainedCollapseRuns: num(missRaw?.sustained_collapse_runs),
          weightedBillableQuotaPerOp: num(benchRaw.weighted_billable_quota_per_op),
        }
      : undefined;

  return {
    status: 'online',
    view: {
      engineVersion: text(root.engine_version),
      activeSessionId: text(root.active_session_id),
      lifetime,
      session,
      agents,
      models,
      categories,
      features,
      discovery: {
        scannedCommands: num(discoveryRaw?.scanned_commands),
        alreadyOptimized: num(discoveryRaw?.already_optimized),
        missedCommands: num(discoveryRaw?.missed_commands),
        estimatedMissedTokens: num(discoveryRaw?.estimated_missed_tokens),
        topCandidates,
      },
      audit: {
        totalFiles: num(auditRaw?.total_files),
        totalTokens: num(auditRaw?.total_tokens),
        wastedTokens: num(auditRaw?.wasted_tokens),
        duplicateBlocks: num(auditRaw?.duplicate_blocks),
        staleBlocks: num(auditRaw?.stale_blocks),
        oversizedFiles: num(auditRaw?.oversized_files),
        findings: auditFindings,
      },
      benchmark,
      sparkline,
      avgOverheadMs: num(root.avg_overhead_ms),
      ccrEntries: num(root.ccr_entries),
      ccrRetrieveCalls,
      ccrRetrieveTokens,
      sharedEntries: num(root.shared_entries),
      readRecords: num(root.read_records),
      kvSessions: num(root.kv_sessions),
      kvPrefixHits: num(root.kv_prefix_hits),
      toolCacheEntries: num(root.tool_cache_entries),
      quotaPreservation: {
        savedTokens30d: num(quotaRaw?.saved_tokens_30d),
        proEquivalentPct: num(quotaRaw?.pro_equivalent_pct),
        tier5xPct: num(quotaRaw?.tier_5x_pct),
        tier20xPct: num(quotaRaw?.tier_20x_pct),
      },
      economy: (() => {
        const econRaw = asRecord(root.economy);
        const fallbackPriced = num(
          econRaw?.fallbackPricedSessions ?? econRaw?.fallback_priced_sessions,
          lifetime.fallbackPricedSessions
        );
        if (!econRaw && fallbackPriced <= 0) return undefined;
        return {
          activeEnvFacts: num(econRaw?.activeEnvFacts ?? econRaw?.active_env_facts),
          candidateEnvFacts: num(econRaw?.candidateEnvFacts ?? econRaw?.candidate_env_facts),
          prunedToolsCount: num(econRaw?.prunedToolsCount ?? econRaw?.pruned_tools_count),
          pendingPruneCount: num(econRaw?.pendingPruneCount ?? econRaw?.pending_prune_count),
          loopNudges: num(econRaw?.loopNudges ?? econRaw?.loop_nudges),
          loopAborts: num(econRaw?.loopAborts ?? econRaw?.loop_aborts),
          fallbackPricedSessions: fallbackPriced,
        };
      })(),
      cacheLedger: (() => {
        const ledgerRaw = asRecord(root.cacheLedger ?? root.cache_ledger);
        if (!ledgerRaw) return undefined;
        return {
          requests: num(ledgerRaw.requests ?? ledgerRaw.total_samples),
          inputTokens: num(ledgerRaw.inputTokens ?? ledgerRaw.input_tokens ?? ledgerRaw.total_input_tokens),
          cachedTokens: num(ledgerRaw.cachedTokens ?? ledgerRaw.cached_tokens ?? ledgerRaw.total_cached_tokens),
          cacheHitPct: num(ledgerRaw.cacheHitPct ?? ledgerRaw.cache_hit_pct),
          newContentTokens: num(
            ledgerRaw.newContentTokens ?? ledgerRaw.new_content_tokens ?? ledgerRaw.total_new_content
          ),
          compRepayTokens: num(
            ledgerRaw.compRepayTokens ?? ledgerRaw.comp_repay_tokens ?? ledgerRaw.total_comp_repay
          ),
          ttlRepayTokens: num(
            ledgerRaw.ttlRepayTokens ?? ledgerRaw.ttl_repay_tokens ?? ledgerRaw.total_ttl_repay
          ),
          residual: num(ledgerRaw.residual),
          foldCount: num(ledgerRaw.foldCount ?? ledgerRaw.fold_count ?? ledgerRaw.total_folds),
          foldsPaidBack: num(ledgerRaw.foldsPaidBack ?? ledgerRaw.folds_paid_back),
          foldPaybackRatio: num(ledgerRaw.foldPaybackRatio ?? ledgerRaw.fold_payback_ratio),
          topAttributionCause: text(
            ledgerRaw.topAttributionCause ?? ledgerRaw.top_attribution_cause
          ),
        };
      })(),
      quotaEconomy: (() => {
        const qeRaw = asRecord(root.quotaEconomy ?? root.quota_economy);
        if (!qeRaw) return undefined;
        return {
          cacheHitPct: num(qeRaw.cacheHitPct ?? qeRaw.cache_hit_pct),
          subagentSharePct: num(qeRaw.subagentSharePct ?? qeRaw.subagent_share_pct),
          avgTurnsPerSubagent: num(qeRaw.avgTurnsPerSubagent ?? qeRaw.avg_turns_per_subagent),
          highEffortSharePct: num(qeRaw.highEffortSharePct ?? qeRaw.high_effort_share_pct),
          turnCount: num(qeRaw.turnCount ?? qeRaw.turn_count),
          duplicateRulesCount: num(qeRaw.duplicateRulesCount ?? qeRaw.duplicate_rules_count),
        };
      })(),
      browserCost: parseBrowserCostSummary(root.browser_cost ?? root.browserCost),
      androidCost:
        root.android_cost != null || root.androidCost != null
          ? parseBrowserCostSummary(root.android_cost ?? root.androidCost)
          : undefined,
      v1Engine: parseContextV1Engine(root.v1Engine ?? root.v1_engine),
    },
  };
}

export async function loadContextMonitor(): Promise<ContextMonitorState> {
  if (!isTauriEnvironment()) {
    return { status: 'offline', message: CONTEXT_OFFLINE_MESSAGE };
  }
  try {
    const raw = await invokeCommand<unknown>('fetch_context_monitor');
    return parseContextMonitorEnvelope(raw);
  } catch {
    return { status: 'offline', message: CONTEXT_OFFLINE_MESSAGE };
  }
}

export async function refreshContextMonitor(): Promise<ContextMonitorState> {
  if (!isTauriEnvironment()) {
    return { status: 'offline', message: CONTEXT_OFFLINE_MESSAGE };
  }
  try {
    const raw = await invokeCommand<unknown>('refresh_context_monitor');
    return parseContextMonitorEnvelope(raw);
  } catch {
    return { status: 'offline', message: CONTEXT_OFFLINE_MESSAGE };
  }
}

export async function resetContextMonitorStats(): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    const res = asRecord(await invokeCommand<unknown>('reset_context_monitor'));
    return res?.ok === true;
  } catch {
    return false;
  }
}
