import type {
  ChatItem,
  ChatThread,
  ContextUsageFacts,
  ProviderSlashCommand,
} from '../../../types';
import type { SessionContextStats } from '../../../lib/ipc/sessionContext';

export type ContextOccupancySource = 'exact' | 'estimated';
export type ContextWindowSource = 'provider' | 'model-fallback';

export interface ContextBreakdownRow {
  name: string;
  tokens: number;
  percentage: number;
  deferred?: boolean;
}

export interface ThreadContextSnapshot {
  known: boolean;
  usedTokens: number;
  usedTokensExact: number | null;
  windowTokens: number;
  windowTokensExact: number | null;
  occupancyPct: number;
  percentageUnclamped: number;
  critical: boolean;
  estimated: boolean;
  rows: ContextBreakdownRow[];
  source: ContextOccupancySource;
  windowSource: ContextWindowSource;
  cachedInputTokens: number;
  autoCompactAtTokens: number;
  breakdown: {
    messages: number;
    tools: number;
    memory: number;
    files: number;
    system: number;
    totalUsedTokens: number;
    windowTokens: number;
    autoCompactAtTokens: number;
    sessionSavedTokens: number;
    savedRatio: number;
    foldCount: number;
  };
  breakdownEstimated: boolean;
  hasSessionCtxData: boolean;
  sessionCacheHitPct: number;
  sessionFoldsPaidBack: number;
  sessionCcrRetrieves: number;
}

export interface ContextWindowInput {
  provider?: string | null;
  model?: string | null;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    contextWindowTokens?: number;
    contextUsedTokens?: number;
  } | null;
  contextWindowTokens?: number | null;
  contextUsage?: ContextUsageFacts | null;
  compactionCheckpoint?: {
    tokensAfter?: number | null;
    createdAtUnixMs?: number | null;
  } | null;
  /** Optional user-configured auto-compact ceiling (`0` = disabled; omit for default 80%). */
  autoCompactAtTokens?: number | null;
  items?: ChatItem[] | null;
  sessionStats?: SessionContextStats | null;
}

const DEFAULT_FALLBACK_WINDOW = 128_000;
const AUTO_COMPACT_THRESHOLD_RATIO = 0.8;

/**
 * Formats a token count concisely (`18.6k`, `981.4k`, `1M`), rounding so
 * `999_960` displays as `1M` rather than `1000k`.
 */
export function formatContextTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  const rounded = Math.round(tokens);
  if (rounded < 1_000) return String(rounded);
  const kTenths = Math.round(rounded / 100) / 10;
  if (kTenths >= 1_000) {
    const mTenths = Math.round(rounded / 100_000) / 10;
    return `${mTenths.toFixed(1).replace(/\.0$/, '')}M`;
  }
  return `${kTenths.toFixed(1).replace(/\.0$/, '')}k`;
}

/**
 * Estimates tokens conservatively (~4 UTF-8 chars per token) for local transcript fallback
 * when a provider does not emit prompt occupancy on the wire.
 */
export function estimateTokensFromText(text: string | null | undefined): number {
  if (!text) return 0;
  const len = text.trim().length;
  if (len === 0) return 0;
  return Math.max(1, Math.ceil(len / 4));
}

function positiveInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;
}

/**
 * Conservative per-model fallback context window map used only when the provider wire
 * omits `contextWindowTokens` / `modelContextWindow`.
 */
export function resolveModelContextWindow(
  provider?: string | null,
  model?: string | null
): number {
  const p = (provider ?? '').trim().toLowerCase();
  const m = (model ?? '').trim().toLowerCase();

  if (m.includes('[1m]') || m.includes('-1m') || m.includes(':1m')) return 1_000_000;
  if (m.includes('gemini') || p === 'gemini' || p === 'antigravity') return 1_000_000;
  if (m.includes('claude') || p === 'claude') return 200_000;
  if (m.includes('gpt-5')) return 400_000;
  if (m.includes('gpt-4.1')) return 1_000_000;
  if (m.includes('codex') || p === 'codex' || m.startsWith('o3') || m.startsWith('o4') || m.includes('o1-')) {
    return 200_000;
  }
  if (m.includes('grok-4') || m.includes('grok-code')) return 256_000;
  if (m.includes('grok') || p === 'grok') return 131_072;
  if (m.includes('kimi-k2')) return 256_000;
  if (m.includes('kimi') || p === 'kimi') return 128_000;
  if (m.includes('deepseek')) return 128_000;
  if (m.includes('qwen')) return 131_072;
  if (p === 'opencode' || p === 'opencode2' || p === 'pi' || p === 'omp' || p === 'hermes') {
    return 200_000;
  }
  return DEFAULT_FALLBACK_WINDOW;
}

function classifyItemCategory(item: ChatItem): 'messages' | 'tools' | 'memory' | 'files' {
  if (item.kind === 'tool' || item.kind === 'command' || item.kind === 'error') {
    return 'tools';
  }
  if (item.kind === 'note') {
    const title = (item.title ?? '').toLowerCase();
    const text = (item.text ?? '').toLowerCase();
    if (
      title.includes('memory') ||
      title.includes('compact') ||
      title.includes('context') ||
      text.includes('<<ccr:')
    ) {
      return 'memory';
    }
    return 'messages';
  }
  return 'messages';
}

function estimateTranscriptBreakdown(items: readonly ChatItem[] | null | undefined): {
  messages: number;
  tools: number;
  memory: number;
  files: number;
} {
  let messages = 0;
  let tools = 0;
  let memory = 0;
  let files = 0;

  if (!items || items.length === 0) {
    return { messages, tools, memory, files };
  }

  for (const item of items) {
    const baseTokens =
      estimateTokensFromText(item.text) +
      estimateTokensFromText(item.title) +
      estimateTokensFromText(item.detail);
    const category = classifyItemCategory(item);
    if (category === 'tools') tools += baseTokens;
    else if (category === 'memory') memory += baseTokens;
    else messages += baseTokens;

    if (item.attachments && item.attachments.length > 0) {
      for (const att of item.attachments) {
        if (!att || typeof att !== 'object') {
          files += 32;
          continue;
        }
        const rec = att as Record<string, unknown>;
        const sizeBytes = rec.sizeBytes;
        const sizeHint =
          typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes > 0
            ? Math.ceil(sizeBytes / 4)
            : estimateTokensFromText(typeof rec.name === 'string' ? rec.name : null) +
              estimateTokensFromText(typeof rec.path === 'string' ? rec.path : null) +
              32;
        files += sizeHint;
      }
    }
  }

  return { messages, tools, memory, files };
}

function resolvePostCompactionTokensAfter(
  factCapturedAt: number,
  compactionCheckpoint: ContextWindowInput['compactionCheckpoint'],
  items: readonly ChatItem[] | null | undefined
): number {
  const withinTolerance = (eventTs: number, toleranceMs: number): boolean => {
    if (factCapturedAt <= 0 || eventTs <= 0) return true;
    return Math.abs(factCapturedAt - eventTs) <= toleranceMs;
  };

  if (compactionCheckpoint && typeof compactionCheckpoint === 'object') {
    const cpAfter = positiveInt(compactionCheckpoint.tokensAfter);
    const cpTs = positiveInt(compactionCheckpoint.createdAtUnixMs);
    if (cpAfter > 0 && withinTolerance(cpTs, 10_000)) {
      return cpAfter;
    }
  }

  if (!items || items.length === 0) return 0;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'compaction') {
      if (item.compaction?.state === 'compacted') {
        const after = positiveInt(item.compaction.tokensAfter);
        if (after > 0 && withinTolerance(positiveInt(item.createdAtUnixMs), 5_000)) {
          return after;
        }
      }
      return 0;
    }
    if (
      (item.kind === 'user' && !item.internalCompaction) ||
      (item.kind === 'assistant' && Boolean(item.text?.trim()))
    ) {
      return 0;
    }
  }
  return 0;
}

/**
 * Builds an honest, 4-state context occupancy snapshot for a single thread:
 * - Priority 1: `input.contextUsage?.used` (`report`, `estimate`, `percentage`, `unknown`).
 * - Priority 2: Legacy threads without `contextUsage` (`contextUsedTokens ?? inputTokens`).
 * - Never fabricates local category rows when the provider did not report categories.
 * - Never injects global lifetime `kite-ctx` totals into a single thread.
 */
export function buildThreadContextSnapshot(input: ContextWindowInput): ThreadContextSnapshot {
  const providerCached = positiveInt(input.usage?.cachedInputTokens);
  const factsWindow = positiveInt(input.contextUsage?.window?.tokens);
  const providerWindow =
    positiveInt(input.usage?.contextWindowTokens) || positiveInt(input.contextWindowTokens);
  const resolvedWindow =
    factsWindow || providerWindow || resolveModelContextWindow(input.provider, input.model);
  const resolvedWindowSource: ContextWindowSource =
    factsWindow > 0 || providerWindow > 0 ? 'provider' : 'model-fallback';

  const hasSessionCtxData = Boolean(input.sessionStats?.hasSessionData);
  const sessionSavedTokens = hasSessionCtxData ? positiveInt(input.sessionStats?.savedTokens) : 0;
  const savedRatio =
    hasSessionCtxData &&
    typeof input.sessionStats?.savingsPercent === 'number' &&
    Number.isFinite(input.sessionStats.savingsPercent)
      ? Math.max(0, Math.min(1, input.sessionStats.savingsPercent / 100))
      : 0;
  const foldCount = hasSessionCtxData ? positiveInt(input.sessionStats?.foldCount) : 0;
  const sessionCacheHitPct =
    hasSessionCtxData &&
    typeof input.sessionStats?.cacheHitPct === 'number' &&
    Number.isFinite(input.sessionStats.cacheHitPct)
      ? Math.max(0, Math.min(100, Math.round(input.sessionStats.cacheHitPct)))
      : 0;
  const sessionFoldsPaidBack = hasSessionCtxData
    ? positiveInt(input.sessionStats?.foldsPaidBack)
    : 0;
  const sessionCcrRetrieves = hasSessionCtxData
    ? positiveInt(input.sessionStats?.ccrRetrieveCalls)
    : 0;

  const emptyBreakdown = (
    totalUsedTokens: number,
    windowTokens: number,
    autoCompactAtTokens: number
  ) => ({
    messages: 0,
    tools: 0,
    memory: 0,
    files: 0,
    system: 0,
    totalUsedTokens,
    windowTokens,
    autoCompactAtTokens,
    sessionSavedTokens,
    savedRatio,
    foldCount,
  });

  const buildScaledBreakdown = (
    totalUsedTokens: number,
    windowTokens: number,
    autoCompactAtTokens: number,
    exactTotal: boolean
  ) => {
    const raw = estimateTranscriptBreakdown(input.items);
    const estimatedSum = raw.messages + raw.tools + raw.memory + raw.files;
    let messages = raw.messages;
    let tools = raw.tools;
    let memory = raw.memory;
    let files = raw.files;
    let system = 0;

    if (exactTotal && totalUsedTokens > 0) {
      if (totalUsedTokens > estimatedSum) {
        system = totalUsedTokens - estimatedSum;
      } else if (estimatedSum > totalUsedTokens && estimatedSum > 0) {
        const scale = totalUsedTokens / estimatedSum;
        messages = Math.round(messages * scale);
        tools = Math.round(tools * scale);
        memory = Math.round(memory * scale);
        files = Math.max(0, totalUsedTokens - messages - tools - memory);
      }
    }

    return {
      messages,
      tools,
      memory,
      files,
      system,
      totalUsedTokens,
      windowTokens,
      autoCompactAtTokens,
      sessionSavedTokens,
      savedRatio,
      foldCount,
    };
  };

  const resolveAutoCompactTarget = (
    windowTokens: number,
    reportAutoCompact = 0
  ): number => {
    if (
      typeof input.autoCompactAtTokens === 'number' &&
      Number.isFinite(input.autoCompactAtTokens)
    ) {
      const configured = Math.max(0, Math.round(input.autoCompactAtTokens));
      if (configured <= 0) {
        return reportAutoCompact > 0 ? reportAutoCompact : 0;
      }
      return reportAutoCompact > 0 ? Math.min(configured, reportAutoCompact) : configured;
    }
    return reportAutoCompact > 0
      ? reportAutoCompact
      : Math.round(windowTokens * AUTO_COMPACT_THRESHOLD_RATIO);
  };

  const factUsed = input.contextUsage?.used;
  if (factUsed) {
    if (factUsed.kind === 'unknown') {
      const windowTokensExact = factsWindow > 0 ? factsWindow : providerWindow > 0 ? providerWindow : null;
      const autoCompactAtTokens = resolveAutoCompactTarget(resolvedWindow);
      const recoveredTokens = resolvePostCompactionTokensAfter(
        positiveInt(factUsed.capturedAt),
        input.compactionCheckpoint,
        input.items
      );
      if (recoveredTokens > 0 && resolvedWindow > 0) {
        const percentageUnclamped =
          Math.round((recoveredTokens / resolvedWindow) * 1000) / 10;
        const occupancyPct = Math.max(0, Math.min(100, percentageUnclamped));
        return {
          known: true,
          usedTokens: recoveredTokens,
          usedTokensExact: recoveredTokens,
          windowTokens: resolvedWindow,
          windowTokensExact,
          occupancyPct,
          percentageUnclamped,
          critical: percentageUnclamped >= 90,
          estimated: true,
          rows: [],
          source: 'estimated',
          windowSource: resolvedWindowSource,
          cachedInputTokens: 0,
          autoCompactAtTokens,
          breakdown: buildScaledBreakdown(recoveredTokens, resolvedWindow, autoCompactAtTokens, true),
          breakdownEstimated: true,
          hasSessionCtxData,
          sessionCacheHitPct,
          sessionFoldsPaidBack,
          sessionCcrRetrieves,
        };
      }
      return {
        known: false,
        usedTokens: 0,
        usedTokensExact: null,
        windowTokens: resolvedWindow,
        windowTokensExact,
        occupancyPct: 0,
        percentageUnclamped: 0,
        critical: false,
        estimated: false,
        rows: [],
        source: 'estimated',
        windowSource: resolvedWindowSource,
        cachedInputTokens: 0,
        autoCompactAtTokens,
        breakdown: emptyBreakdown(0, resolvedWindow, autoCompactAtTokens),
        breakdownEstimated: false,
        hasSessionCtxData,
        sessionCacheHitPct,
        sessionFoldsPaidBack,
        sessionCcrRetrieves,
      };
    }

    if (factUsed.kind === 'report') {
      const usedTokens = Math.max(0, Math.round(factUsed.usedTokens));
      const windowTokens = Math.max(0, Math.round(factUsed.windowTokens));
      const percentageUnclamped = Math.round(factUsed.percentage * 10) / 10;
      const occupancyPct = Math.max(0, Math.min(100, percentageUnclamped));
      const reportAutoCompact = positiveInt(factUsed.autoCompactAtTokens);
      const autoCompactAtTokens = resolveAutoCompactTarget(windowTokens, reportAutoCompact);
      const rows: ContextBreakdownRow[] = factUsed.categories
        .filter((category) => category.tokens > 0)
        .sort((a, b) => b.tokens - a.tokens)
        .map((category) => ({
          name: category.name,
          tokens: Math.round(category.tokens),
          percentage:
            windowTokens > 0 ? Math.round((category.tokens / windowTokens) * 1000) / 10 : 0,
          ...(category.deferred === undefined ? {} : { deferred: category.deferred }),
        }));
      return {
        known: true,
        usedTokens,
        usedTokensExact: usedTokens,
        windowTokens,
        windowTokensExact: windowTokens > 0 ? windowTokens : null,
        occupancyPct,
        percentageUnclamped,
        critical: percentageUnclamped >= 90,
        estimated: false,
        rows,
        source: 'exact',
        windowSource: 'provider',
        cachedInputTokens: Math.min(providerCached, usedTokens),
        autoCompactAtTokens,
        breakdown: emptyBreakdown(usedTokens, windowTokens, autoCompactAtTokens),
        breakdownEstimated: false,
        hasSessionCtxData,
        sessionCacheHitPct,
        sessionFoldsPaidBack,
        sessionCcrRetrieves,
      };
    }

    if (factUsed.kind === 'percentage') {
      const percentageUnclamped = Math.round(factUsed.percentage);
      const occupancyPct = Math.max(0, Math.min(100, percentageUnclamped));
      const autoCompactAtTokens = resolveAutoCompactTarget(resolvedWindow);
      return {
        known: true,
        usedTokens: 0,
        usedTokensExact: null,
        windowTokens: resolvedWindow,
        windowTokensExact: null,
        occupancyPct,
        percentageUnclamped,
        critical: percentageUnclamped >= 90,
        estimated: false,
        rows: [],
        source: 'exact',
        windowSource: resolvedWindowSource,
        cachedInputTokens: 0,
        autoCompactAtTokens,
        breakdown: emptyBreakdown(0, resolvedWindow, autoCompactAtTokens),
        breakdownEstimated: false,
        hasSessionCtxData,
        sessionCacheHitPct,
        sessionFoldsPaidBack,
        sessionCcrRetrieves,
      };
    }

    if (factUsed.kind === 'estimate') {
      const usedTokens =
        positiveInt(factUsed.usage.inputTokens) +
        positiveInt(factUsed.usage.cacheCreationInputTokens) +
        positiveInt(factUsed.usage.cacheReadInputTokens);
      const windowTokens = resolvedWindow;
      const percentageUnclamped =
        windowTokens > 0 ? Math.round((usedTokens / windowTokens) * 1000) / 10 : 0;
      const occupancyPct = Math.max(0, Math.min(100, percentageUnclamped));
      const autoCompactAtTokens = resolveAutoCompactTarget(windowTokens);
      const cacheRead = positiveInt(factUsed.usage.cacheReadInputTokens);
      return {
        known: usedTokens > 0 && windowTokens > 0,
        usedTokens,
        usedTokensExact: usedTokens > 0 ? usedTokens : null,
        windowTokens,
        windowTokensExact: factsWindow > 0 ? factsWindow : providerWindow > 0 ? providerWindow : null,
        occupancyPct,
        percentageUnclamped,
        critical: percentageUnclamped >= 90,
        estimated: true,
        rows: [],
        source: 'estimated',
        windowSource: resolvedWindowSource,
        cachedInputTokens: Math.min(cacheRead || providerCached, usedTokens),
        autoCompactAtTokens,
        breakdown: buildScaledBreakdown(usedTokens, windowTokens, autoCompactAtTokens, true),
        breakdownEstimated: true,
        hasSessionCtxData,
        sessionCacheHitPct,
        sessionFoldsPaidBack,
        sessionCcrRetrieves,
      };
    }
  }

  // Priority 2: Legacy threads without `contextUsage`.
  const providerInput =
    positiveInt(input.usage?.contextUsedTokens) || positiveInt(input.usage?.inputTokens);
  const windowSource: ContextWindowSource = providerWindow > 0 ? 'provider' : 'model-fallback';
  const windowTokens =
    providerWindow > 0
      ? providerWindow
      : resolveModelContextWindow(input.provider, input.model);

  const rawBreakdown = estimateTranscriptBreakdown(input.items);
  const estimatedSum =
    rawBreakdown.messages + rawBreakdown.tools + rawBreakdown.memory + rawBreakdown.files;

  const source: ContextOccupancySource = providerInput > 0 ? 'exact' : 'estimated';
  const usedTokens = providerInput > 0 ? providerInput : estimatedSum;
  const cachedInputTokens = providerInput > 0 ? Math.min(providerCached, providerInput) : 0;

  const percentageUnclamped =
    windowTokens > 0 ? Math.round((usedTokens / windowTokens) * 1000) / 10 : 0;
  const occupancyPct =
    windowTokens > 0 ? Math.max(0, Math.min(100, (usedTokens / windowTokens) * 100)) : 0;
  const autoCompactAtTokens = resolveAutoCompactTarget(windowTokens);

  return {
    known: providerInput > 0,
    usedTokens,
    usedTokensExact: providerInput > 0 ? providerInput : null,
    windowTokens,
    windowTokensExact: providerWindow > 0 ? providerWindow : null,
    occupancyPct,
    percentageUnclamped,
    critical: percentageUnclamped >= 90,
    estimated: true,
    rows: [],
    source,
    windowSource,
    cachedInputTokens,
    autoCompactAtTokens,
    breakdown: buildScaledBreakdown(usedTokens, windowTokens, autoCompactAtTokens, source === 'exact'),
    breakdownEstimated: true,
    hasSessionCtxData,
    sessionCacheHitPct,
    sessionFoldsPaidBack,
    sessionCcrRetrieves,
  };
}

export type ThreadCompactionInput = Pick<
  ChatThread,
  'provider' | 'model' | 'usage' | 'items' | 'availableCommands'
> & {
  contextWindowTokens?: number;
  sessionStats?: SessionContextStats | null;
  availableCommands?: ProviderSlashCommand[];
};
