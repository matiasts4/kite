import { describe, expect, it } from 'vitest';
import { computeAutoCompactThresholdTokens } from '../../../lib/ipc/compactionSettings';
import type { ChatItem } from '../../../types';
import {
  buildThreadContextSnapshot,
  estimateTokensFromText,
  formatContextTokenCount,
  resolveModelContextWindow,
} from './contextUsageModel';

function makeItem(overrides: Partial<ChatItem>): ChatItem {
  return {
    id: overrides.id ?? 'item-1',
    kind: overrides.kind ?? 'user',
    text: overrides.text ?? '',
    title: overrides.title ?? null,
    detail: overrides.detail ?? null,
    status: overrides.status ?? 'completed',
    streaming: false,
    exitCode: null,
    createdAtUnixMs: 1,
    attachments: [],
    ...overrides,
  };
}

describe('contextUsageModel', () => {
  it('resolves conservative fallback context windows by provider and model', () => {
    expect(resolveModelContextWindow('claude', 'claude-sonnet-4')).toBe(200_000);
    expect(resolveModelContextWindow('claude', 'claude-opus-4[1m]')).toBe(1_000_000);
    expect(resolveModelContextWindow('codex', 'gpt-5-codex')).toBe(400_000);
    expect(resolveModelContextWindow('antigravity', 'gemini-3-pro')).toBe(1_000_000);
    expect(resolveModelContextWindow('grok', 'grok-4')).toBe(256_000);
    expect(resolveModelContextWindow('unknown', null)).toBe(128_000);
  });

  it('uses exact last-turn provider inputTokens (never cumulative input+output) and attributes hidden system overhead', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'codex',
      model: 'gpt-5-codex',
      usage: {
        inputTokens: 50_000,
        outputTokens: 25_000,
        cachedInputTokens: 32_000,
        contextWindowTokens: 200_000,
      },
      items: [makeItem({ kind: 'user', text: 'hello world' })],
      sessionStats: {
        ok: true,
        hasSessionData: true,
        sessionId: 't-1',
        requests: 3,
        rawTokens: 20_000,
        compressedTokens: 12_000,
        savedTokens: 8_000,
        grossTokensSaved: 8_000,
        savingsPercent: 40,
        cacheHitPct: 64,
        foldCount: 2,
        foldsPaidBack: 1,
        ccrRetrieveCalls: 1,
        ccrRetrievedTokens: 500,
        ledgerSamples: 3,
        ledgerInputTokens: 50_000,
        ledgerCachedTokens: 32_000,
        topAttributionCause: null,
      },
    });

    expect(snap.source).toBe('exact');
    expect(snap.windowSource).toBe('provider');
    expect(snap.usedTokens).toBe(50_000);
    expect(snap.windowTokens).toBe(200_000);
    expect(snap.occupancyPct).toBeCloseTo(25, 2);
    expect(snap.cachedInputTokens).toBe(32_000);
    expect(snap.autoCompactAtTokens).toBe(160_000);
    expect(snap.breakdown.system).toBe(50_000 - estimateTokensFromText('hello world'));
    expect(snap.breakdownEstimated).toBe(true);
    expect(snap.hasSessionCtxData).toBe(true);
    expect(snap.breakdown.sessionSavedTokens).toBe(8_000);
    expect(snap.breakdown.foldCount).toBe(2);
    expect(snap.sessionCacheHitPct).toBe(64);
  });

  it('uses model fallback window when provider omits contextWindowTokens', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'claude',
      model: 'claude-sonnet-4',
      usage: { inputTokens: 40_000, outputTokens: 2_000 },
      items: [],
    });

    expect(snap.source).toBe('exact');
    expect(snap.windowSource).toBe('model-fallback');
    expect(snap.windowTokens).toBe(200_000);
    expect(snap.occupancyPct).toBe(20);
  });

  it('falls back to honest local transcript estimation when provider reports no inputTokens', () => {
    const items: ChatItem[] = [
      makeItem({ id: '1', kind: 'user', text: 'a'.repeat(400) }),
      makeItem({ id: '2', kind: 'tool', text: 'b'.repeat(800), title: 'run_command' }),
      makeItem({ id: '3', kind: 'note', title: 'Context memory', text: 'c'.repeat(200) }),
    ];
    const snap = buildThreadContextSnapshot({
      provider: 'grok',
      model: 'grok-4',
      usage: null,
      items,
    });

    expect(snap.source).toBe('estimated');
    expect(snap.windowSource).toBe('model-fallback');
    expect(snap.breakdown.messages).toBe(100);
    expect(snap.breakdown.tools).toBe(203);
    expect(snap.breakdown.memory).toBe(54);
    expect(snap.usedTokens).toBe(357);
    expect(snap.hasSessionCtxData).toBe(false);
    expect(snap.breakdown.sessionSavedTokens).toBe(0);
    expect(snap.breakdown.foldCount).toBe(0);
  });

  it('handles compacted exact input smaller than raw visible transcript safely without negatives', () => {
    const items: ChatItem[] = [
      makeItem({ id: '1', kind: 'user', text: 'x'.repeat(4_000) }),
      makeItem({ id: '2', kind: 'tool', text: 'y'.repeat(4_000) }),
    ];
    const snap = buildThreadContextSnapshot({
      provider: 'codex',
      model: 'gpt-5-codex',
      usage: { inputTokens: 500, outputTokens: 100, contextWindowTokens: 100_000 },
      items,
    });

    expect(snap.usedTokens).toBe(500);
    expect(snap.breakdown.system).toBe(0);
    expect(
      snap.breakdown.messages +
        snap.breakdown.tools +
        snap.breakdown.memory +
        snap.breakdown.files
    ).toBe(500);
  });

  it('formats token counts concisely including 18.6k, 981.4k, and 1M rounding', () => {
    expect(formatContextTokenCount(0)).toBe('0');
    expect(formatContextTokenCount(750)).toBe('750');
    expect(formatContextTokenCount(1_000)).toBe('1k');
    expect(formatContextTokenCount(18_600)).toBe('18.6k');
    expect(formatContextTokenCount(981_400)).toBe('981.4k');
    expect(formatContextTokenCount(999_960)).toBe('1M');
    expect(formatContextTokenCount(1_000_000)).toBe('1M');
    expect(formatContextTokenCount(1_250_000)).toBe('1.3M');
  });

  it('uses authoritative report state with sorted categories, deferred flags, and no local fabrication', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'claude',
      model: 'claude-sonnet-4',
      contextUsage: {
        window: { tokens: 200_000, capturedAt: 10 },
        used: {
          kind: 'report',
          model: 'claude-sonnet-4',
          usedTokens: 184_000,
          windowTokens: 200_000,
          percentage: 92.04,
          autoCompactAtTokens: 180_000,
          categories: [
            { name: 'System', tokens: 12_000 },
            { name: 'Deferred tools', tokens: 4_000, deferred: true },
            { name: 'Messages', tokens: 168_000 },
            { name: 'Empty', tokens: 0 },
          ],
          capturedAt: 20,
        },
      },
      items: [makeItem({ kind: 'user', text: 'x'.repeat(20_000) })],
    });

    expect(snap.known).toBe(true);
    expect(snap.estimated).toBe(false);
    expect(snap.usedTokens).toBe(184_000);
    expect(snap.usedTokensExact).toBe(184_000);
    expect(snap.windowTokens).toBe(200_000);
    expect(snap.windowTokensExact).toBe(200_000);
    expect(snap.percentageUnclamped).toBe(92);
    expect(snap.occupancyPct).toBe(92);
    expect(snap.critical).toBe(true);
    expect(snap.autoCompactAtTokens).toBe(180_000);
    expect(snap.rows).toEqual([
      { name: 'Messages', tokens: 168_000, percentage: 84 },
      { name: 'System', tokens: 12_000, percentage: 6 },
      { name: 'Deferred tools', tokens: 4_000, percentage: 2, deferred: true },
    ]);
  });

  it('preserves unclamped percentage above 100 and marks critical >= 90 for reports', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'codex',
      model: 'gpt-5-codex',
      contextUsage: {
        used: {
          kind: 'report',
          model: 'gpt-5-codex',
          usedTokens: 210_000,
          windowTokens: 200_000,
          percentage: 105.4,
          categories: [],
          capturedAt: 30,
        },
      },
    });

    expect(snap.known).toBe(true);
    expect(snap.percentageUnclamped).toBe(105.4);
    expect(snap.occupancyPct).toBe(100);
    expect(snap.critical).toBe(true);
    expect(snap.rows).toEqual([]);
  });

  it('handles estimate state by summing prompt and cache tokens without cumulative output inflation', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'claude',
      model: 'claude-sonnet-4',
      contextUsage: {
        window: { tokens: 200_000, capturedAt: 1 },
        used: {
          kind: 'estimate',
          usage: {
            inputTokens: 10_000,
            cacheCreationInputTokens: 20_000,
            cacheReadInputTokens: 150_000,
            outputTokens: 99_000,
          },
          capturedAt: 2,
        },
      },
      items: [makeItem({ kind: 'user', text: 'hello' })],
    });

    expect(snap.known).toBe(true);
    expect(snap.estimated).toBe(true);
    expect(snap.usedTokens).toBe(180_000);
    expect(snap.usedTokensExact).toBe(180_000);
    expect(snap.windowTokens).toBe(200_000);
    expect(snap.windowTokensExact).toBe(200_000);
    expect(snap.percentageUnclamped).toBe(90);
    expect(snap.occupancyPct).toBe(90);
    expect(snap.critical).toBe(true);
    expect(snap.rows).toEqual([]);
    expect(snap.breakdownEstimated).toBe(true);
    expect(
      snap.breakdown.system +
        snap.breakdown.messages +
        snap.breakdown.tools +
        snap.breakdown.memory +
        snap.breakdown.files
    ).toBe(180_000);
  });

  it('handles percentage state with no exact token counts and empty rows', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'grok',
      model: 'grok-4',
      contextUsage: {
        used: {
          kind: 'percentage',
          percentage: 94.6,
          capturedAt: 5,
        },
      },
    });

    expect(snap.known).toBe(true);
    expect(snap.estimated).toBe(false);
    expect(snap.usedTokens).toBe(0);
    expect(snap.usedTokensExact).toBeNull();
    expect(snap.windowTokensExact).toBeNull();
    expect(snap.percentageUnclamped).toBe(95);
    expect(snap.occupancyPct).toBe(95);
    expect(snap.critical).toBe(true);
    expect(snap.rows).toEqual([]);
  });

  it('handles unknown state honestly with known=false and empty rows', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'codex',
      model: 'gpt-5-codex',
      contextUsage: {
        window: { tokens: 400_000, capturedAt: 1 },
        used: { kind: 'unknown', capturedAt: 2 },
      },
      items: [makeItem({ kind: 'user', text: 'should not fabricate' })],
    });

    expect(snap.known).toBe(false);
    expect(snap.estimated).toBe(false);
    expect(snap.usedTokens).toBe(0);
    expect(snap.usedTokensExact).toBeNull();
    expect(snap.windowTokensExact).toBe(400_000);
    expect(snap.percentageUnclamped).toBe(0);
    expect(snap.occupancyPct).toBe(0);
    expect(snap.critical).toBe(false);
    expect(snap.rows).toEqual([]);
  });

  it('prefers contextUsedTokens over cumulative billing inputTokens in legacy mode', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'codex',
      model: 'gpt-5-codex',
      usage: {
        inputTokens: 900_000,
        contextUsedTokens: 40_000,
        contextWindowTokens: 200_000,
      },
      items: [],
    });

    expect(snap.known).toBe(true);
    expect(snap.estimated).toBe(true);
    expect(snap.usedTokens).toBe(40_000);
    expect(snap.percentageUnclamped).toBe(20);
    expect(snap.critical).toBe(false);
    expect(snap.rows).toEqual([]);
  });

  it('marks legacy threads without provider usage as known=false with empty rows', () => {
    const snap = buildThreadContextSnapshot({
      provider: 'grok',
      model: 'grok-4',
      usage: null,
      items: [makeItem({ kind: 'user', text: 'a'.repeat(400) })],
    });

    expect(snap.known).toBe(false);
    expect(snap.estimated).toBe(true);
    expect(snap.usedTokensExact).toBeNull();
    expect(snap.rows).toEqual([]);
  });

  it('honors configured autoCompactAtTokens and computes smart-zone ceilings cleanly', () => {
    const smart = {
      autoCompactionEnabled: true,
      autoCompactionThresholdTokens: 200_000,
      autoCompactionThresholdPercent: 80,
    };
    expect(computeAutoCompactThresholdTokens(1_048_576, smart)).toBe(200_000);
    expect(computeAutoCompactThresholdTokens(200_000, smart)).toBe(160_000);
    expect(computeAutoCompactThresholdTokens(128_000, smart)).toBe(102_400);
    expect(
      computeAutoCompactThresholdTokens(1_000_000, {
        ...smart,
        autoCompactionThresholdTokens: 0,
      })
    ).toBe(800_000);
    expect(
      computeAutoCompactThresholdTokens(1_000_000, {
        ...smart,
        autoCompactionEnabled: false,
      })
    ).toBe(0);

    const snap = buildThreadContextSnapshot({
      provider: 'antigravity',
      model: 'gemini-4-neon',
      autoCompactAtTokens: 200_000,
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 1 },
        used: { kind: 'unknown', capturedAt: 2 },
      },
    });
    expect(snap.autoCompactAtTokens).toBe(200_000);
    expect(snap.breakdown.autoCompactAtTokens).toBe(200_000);

    const disabledSnap = buildThreadContextSnapshot({
      provider: 'antigravity',
      model: 'gemini-4-neon',
      autoCompactAtTokens: 0,
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 1 },
        used: { kind: 'unknown', capturedAt: 2 },
      },
    });
    expect(disabledSnap.autoCompactAtTokens).toBe(0);
  });

  it('recovers post-compaction tokensAfter when contextUsage is unknown after compaction while keeping /clear unknown', () => {
    const compactedItem = makeItem({
      id: 'cmp-1',
      kind: 'compaction',
      text: 'Compacted while idle',
      createdAtUnixMs: 1_000_000,
      compaction: {
        state: 'compacted',
        mode: 'deterministic',
        idle: true,
        tokensBefore: 2_673_510,
        tokensAfter: 342_572,
      },
    });

    const recoveredFromCheckpoint = buildThreadContextSnapshot({
      provider: 'antigravity',
      model: 'gemini-4-neon',
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 1_000_000 },
        used: { kind: 'unknown', capturedAt: 1_000_000 },
      },
      compactionCheckpoint: {
        tokensAfter: 342_572,
        createdAtUnixMs: 1_000_000,
      },
      items: [makeItem({ id: 'u1', kind: 'user', text: 'hello' }), compactedItem],
    });
    expect(recoveredFromCheckpoint.known).toBe(true);
    expect(recoveredFromCheckpoint.estimated).toBe(true);
    expect(recoveredFromCheckpoint.usedTokens).toBe(342_572);
    expect(recoveredFromCheckpoint.usedTokensExact).toBe(342_572);
    expect(recoveredFromCheckpoint.percentageUnclamped).toBe(32.7);
    expect(recoveredFromCheckpoint.occupancyPct).toBe(32.7);
    expect(recoveredFromCheckpoint.breakdownEstimated).toBe(true);

    const recoveredFromDivider = buildThreadContextSnapshot({
      provider: 'antigravity',
      model: 'gemini-4-neon',
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 1_000_200 },
        used: { kind: 'unknown', capturedAt: 1_000_200 },
      },
      items: [makeItem({ id: 'u1', kind: 'user', text: 'hello' }), compactedItem],
    });
    expect(recoveredFromDivider.known).toBe(true);
    expect(recoveredFromDivider.usedTokens).toBe(342_572);

    // After /clear (`compactionCheckpoint: null` and later capturedAt), occupancy must stay unknown.
    const clearedAfterCompaction = buildThreadContextSnapshot({
      provider: 'antigravity',
      model: 'gemini-4-neon',
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 1_090_000 },
        used: { kind: 'unknown', capturedAt: 1_090_000 },
      },
      compactionCheckpoint: null,
      items: [makeItem({ id: 'u1', kind: 'user', text: 'hello' }), compactedItem],
    });
    expect(clearedAfterCompaction.known).toBe(false);
    expect(clearedAfterCompaction.usedTokens).toBe(0);

    // Native compaction with no tokensAfter stays unknown.
    const nativeNoTokensAfter = buildThreadContextSnapshot({
      provider: 'antigravity',
      model: 'gemini-helium',
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 2_000_000 },
        used: { kind: 'unknown', capturedAt: 2_000_000 },
      },
      compactionCheckpoint: null,
      items: [
        makeItem({
          id: 'cmp-native',
          kind: 'compaction',
          text: 'Auto-compacted',
          createdAtUnixMs: 2_000_000,
          compaction: {
            state: 'compacted',
            mode: 'native',
            auto: true,
            tokensBefore: 202_756,
            tokensAfter: null,
          },
        }),
      ],
    });
    expect(nativeNoTokensAfter.known).toBe(false);
    expect(nativeNoTokensAfter.usedTokens).toBe(0);
  });
});
