import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../../../../types';
import type { ExtendedChatThread } from '../types';
import {
  MAX_HYDRATED_BYTES_IN_MEMORY,
  MAX_HYDRATED_THREADS_IN_MEMORY,
  areThreadSnapshotsEquivalent,
  estimateThreadByteSize,
  evictExcessHydratedThreads,
  mergeEarlierThreadPage,
  mergeFullHydratedThread,
  mergeThreadConfigUpdate,
  mergeThreadMetadataUpdate,
} from './threadCache';

function makeItem(id: string, kind: ChatItem['kind'], text: string): ChatItem {
  return {
    id,
    kind,
    title: '',
    text,
    detail: '',
    status: 'completed',
    streaming: false,
    exitCode: null,
    attachments: [],
    createdAtUnixMs: 1000,
  };
}

function makeThread(id: string, overrides: Partial<ExtendedChatThread> = {}): ExtendedChatThread {
  return {
    schemaVersion: 1,
    id,
    title: `Thread ${id}`,
    provider: 'antigravity',
    model: 'gemini-4-hydrogen',
    mode: 'fullAccess',
    plan: false,
    status: 'idle',
    items: [makeItem(`u-${id}`, 'user', 'hello')],
    plans: [],
    createdAtUnixMs: 1000,
    updatedAtUnixMs: 1000,
    revision: '1',
    ...overrides,
  } as ExtendedChatThread;
}

describe('threadCache', () => {
  it('uses 10-thread and 16MB default LRU limits and counts subagent/ledger/command weight', () => {
    expect(MAX_HYDRATED_THREADS_IN_MEMORY).toBe(10);
    expect(MAX_HYDRATED_BYTES_IN_MEMORY).toBe(16 * 1024 * 1024);

    const light = makeThread('t-light');
    const heavy = makeThread('t-heavy', {
      subagentRuns: [
        {
          subagentId: 's1',
          status: 'completed',
          prompt: 'p'.repeat(2000),
          latestActivity: 'a'.repeat(500),
          items: [],
        } as unknown as NonNullable<ExtendedChatThread['subagentRuns']>[number],
      ],
      swarmState: { goal: 'swarm', members: [{ name: 'w1' }, { name: 'w2' }] } as unknown as ExtendedChatThread['swarmState'],
    });
    expect(estimateThreadByteSize(heavy)).toBeGreaterThan(estimateThreadByteSize(light) + 9000);
  });

  it('evicts oldest idle threads when byte budget is exceeded while preserving protected/running threads', () => {
    const bigText = 'x'.repeat(2000);
    const t1 = makeThread('t-old', { items: [makeItem('i1', 'user', bigText)] });
    const t2 = makeThread('t-running', {
      status: 'running',
      items: [makeItem('i2', 'user', bigText)],
    });
    const t3 = makeThread('t-protected', { items: [makeItem('i3', 'user', bigText)] });
    const t4 = makeThread('t-new', { items: [makeItem('i4', 'user', bigText)] });

    const singleSize = estimateThreadByteSize(t1);
    expect(singleSize).toBeGreaterThan(4000);

    const map = {
      't-old': t1,
      't-running': t2,
      't-protected': t3,
      't-new': t4,
    };

    const evicted = evictExcessHydratedThreads(
      map,
      ['t-protected'],
      ['t-old', 't-running', 't-protected', 't-new'],
      24,
      singleSize * 3
    );

    expect(evicted['t-old']).toBeUndefined();
    expect(evicted['t-running']).toBeDefined();
    expect(evicted['t-protected']).toBeDefined();
    expect(evicted['t-new']).toBeDefined();
  });

  it('uses O(1) fast path in areThreadSnapshotsEquivalent when revision & metadata match', () => {
    const a = makeThread('t-1', {
      revision: '42',
      updatedAtUnixMs: 5000,
      unread: false,
      loadedFromIndex: 10,
      items: [makeItem('m1', 'user', 'first')],
    });
    const b = makeThread('t-1', {
      revision: '42',
      updatedAtUnixMs: 5000,
      unread: false,
      loadedFromIndex: 10,
      // Different item ref with same length should still short-circuit when revision matches
      items: [makeItem('m1', 'user', 'first')],
    });
    expect(areThreadSnapshotsEquivalent(a, b)).toBe(true);

    expect(areThreadSnapshotsEquivalent(a, { ...b, isHydratingTail: true })).toBe(false);
    expect(areThreadSnapshotsEquivalent(a, { ...b, loadedFromIndex: 0 })).toBe(false);
    expect(areThreadSnapshotsEquivalent(a, { ...b, unread: true })).toBe(false);
  });

  it('merges earlier thread page without duplicate item IDs', () => {
    const current = makeThread('t-paged', {
      items: [
        makeItem('m3', 'user', 'three'),
        makeItem('m4', 'assistant', 'four'),
      ],
      loadedFromIndex: 2,
      hasEarlierItems: true,
      totalItemsCount: 4,
      isHydratingTail: true,
    });
    const earlier = makeThread('t-paged', {
      items: [
        makeItem('m1', 'user', 'one'),
        makeItem('m2', 'assistant', 'two'),
        makeItem('m3', 'user', 'three-dup'),
      ],
      loadedFromIndex: 0,
      hasEarlierItems: false,
      totalItemsCount: 4,
    });

    const merged = mergeEarlierThreadPage(current, earlier);
    expect(merged.items.map((i) => i.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(merged.items[2].text).toBe('three');
    expect(merged.loadedFromIndex).toBe(0);
    expect(merged.hasEarlierItems).toBe(false);
    expect(merged.totalItemsCount).toBe(4);
    expect(merged.isHydratingTail).toBe(false);
  });

  it('merges full hydrated history while preserving live streaming tail items', () => {
    const current = makeThread('t-stream', {
      status: 'running',
      items: [
        makeItem('m51', 'user', 'latest prompt'),
        { ...makeItem('m52', 'assistant', 'Live streaming tokens ahead of disk'), streaming: true, status: 'running' },
      ],
      loadedFromIndex: 50,
      hasEarlierItems: true,
      totalItemsCount: 52,
    });
    const full = makeThread('t-stream', {
      status: 'running',
      items: [
        makeItem('m1', 'user', 'oldest prompt'),
        makeItem('m2', 'assistant', 'oldest reply'),
        makeItem('m51', 'user', 'latest prompt'),
        { ...makeItem('m52', 'assistant', 'Stale shorter disk snapshot'), streaming: true, status: 'running' },
      ],
      loadedFromIndex: 0,
      hasEarlierItems: false,
      totalItemsCount: 52,
    });

    const merged = mergeFullHydratedThread(current, full, { preserveLiveTail: true });
    expect(merged.items.map((i) => i.id)).toEqual(['m1', 'm2', 'm51', 'm52']);
    expect(merged.items[3].text).toBe('Live streaming tokens ahead of disk');
    expect(merged.loadedFromIndex).toBe(0);
    expect(merged.hasEarlierItems).toBe(false);
    expect(merged.isHydratingTail).toBe(false);
  });

  it('detects contextUsage and compaction item updates in areThreadSnapshotsEquivalent and preserves contextUsage on live config updates', () => {
    const base = makeThread('t-ctx', {
      revision: '7',
      updatedAtUnixMs: 5000,
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 5000 },
        used: { kind: 'unknown', capturedAt: 5000 },
      },
      items: [
        {
          ...makeItem('cmp-1', 'compaction', 'Compacting context…'),
          streaming: true,
          compaction: { state: 'running', tokensBefore: 205_000, tokensAfter: null },
        },
      ],
    });

    const withEstimate = makeThread('t-ctx', {
      ...base,
      contextUsage: {
        window: { tokens: 1_048_576, capturedAt: 5001 },
        used: {
          kind: 'estimate',
          usage: {
            inputTokens: 42_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 0,
          },
          capturedAt: 5001,
        },
      },
    });
    expect(areThreadSnapshotsEquivalent(base, withEstimate)).toBe(false);

    const withSettledDivider = makeThread('t-ctx', {
      ...base,
      items: [
        {
          ...makeItem('cmp-1', 'compaction', 'Compacting context…'),
          streaming: true,
          compaction: { state: 'compacted', tokensBefore: 205_000, tokensAfter: 42_000 },
        },
      ],
    });
    expect(areThreadSnapshotsEquivalent(base, withSettledDivider)).toBe(false);

    const liveMerged = mergeThreadConfigUpdate(
      withEstimate,
      { ...base, model: 'gemini-4-neon' },
      undefined,
      true
    );
    expect(liveMerged.contextUsage).toEqual(withEstimate.contextUsage);
  });

  it('tracks earlierTurnIndex in snapshot equivalence and clears it when full history merges', () => {
    const staleTail = makeThread('t-turn-idx', {
      revision: '9',
      updatedAtUnixMs: 6000,
      loadedFromIndex: 50,
      hasEarlierItems: true,
      items: [makeItem('m51', 'user', 'tail prompt')],
    });
    const freshTail = makeThread('t-turn-idx', {
      ...staleTail,
      earlierTurnIndex: [
        { userItemId: 'm1', promptText: 'first prompt', assistantPreview: 'first reply' },
      ],
      earlierChangedFilesSummary: [{ path: 'src/early.ts', additions: 5, deletions: 1 }],
    });
    expect(areThreadSnapshotsEquivalent(staleTail, freshTail)).toBe(false);
    expect(areThreadSnapshotsEquivalent(freshTail, { ...freshTail })).toBe(true);

    // Live config update preserves tail-slice pagination & earlierTurnIndex/earlierChangedFilesSummary
    const liveConfigMerged = mergeThreadConfigUpdate(
      freshTail,
      makeThread('t-turn-idx', {
        revision: '10',
        model: 'gemini-4-neon',
        items: [makeItem('m1', 'user', 'first prompt'), makeItem('m51', 'user', 'tail prompt')],
      }),
      undefined,
      true,
    );
    expect(liveConfigMerged.hasEarlierItems).toBe(true);
    expect(liveConfigMerged.loadedFromIndex).toBe(50);
    expect(liveConfigMerged.earlierTurnIndex).toEqual(freshTail.earlierTurnIndex);
    expect(liveConfigMerged.earlierChangedFilesSummary).toEqual(freshTail.earlierChangedFilesSummary);

    // Metadata update (pin/rename/regenerateTitle) preserves tail-slice pagination & earlierTurnIndex
    const metaMerged = mergeThreadMetadataUpdate(
      freshTail,
      makeThread('t-turn-idx', {
        title: 'Renamed Thread',
        pinned: true,
        revision: '11',
        items: [
          makeItem('m1', 'user', 'first prompt'),
          makeItem('m2', 'assistant', 'first reply'),
          makeItem('m51', 'user', 'tail prompt'),
        ],
      }),
    );
    expect(metaMerged.title).toBe('Renamed Thread');
    expect(metaMerged.pinned).toBe(true);
    expect(metaMerged.items).toEqual(freshTail.items);
    expect(metaMerged.hasEarlierItems).toBe(true);
    expect(metaMerged.earlierTurnIndex).toEqual(freshTail.earlierTurnIndex);
    expect(metaMerged.earlierChangedFilesSummary).toEqual(freshTail.earlierChangedFilesSummary);

    const fullMerged = mergeFullHydratedThread(
      freshTail,
      makeThread('t-turn-idx', {
        revision: '9',
        updatedAtUnixMs: 6000,
        loadedFromIndex: 0,
        hasEarlierItems: false,
        items: [
          makeItem('m1', 'user', 'first prompt'),
          makeItem('m2', 'assistant', 'first reply'),
          makeItem('m51', 'user', 'tail prompt'),
        ],
      }),
      { preserveLiveTail: true }
    );
    expect(fullMerged.hasEarlierItems).toBe(false);
    expect(fullMerged.earlierTurnIndex).toBeUndefined();
    expect(fullMerged.earlierChangedFilesSummary).toBeUndefined();
  });
});
