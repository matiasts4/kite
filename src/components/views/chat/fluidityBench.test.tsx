import { describe, expect, it } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import {
  areThreadSnapshotsEquivalent,
  evictExcessHydratedThreads,
  MAX_HYDRATED_THREADS_IN_MEMORY,
} from './session/threadCache';
import { MarkdownMessage } from './MarkdownMessage';
import type { ExtendedChatThread } from './types';

function makeSyntheticThread(id: string, itemCount: number): ExtendedChatThread {
  const items = Array.from({ length: itemCount }, (_, i) => ({
    id: `${id}-it-${i}`,
    kind: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    title: `Step ${i}`,
    status: 'completed',
    streaming: false,
    text:
      `Paragraph ${i} referencing \`src/components/views/chat/SingleThreadPane.tsx\` and \`src-tauri/src/persist.rs\`.\n\n` +
      `| File | Lines |\n| --- | --- |\n| \`src/App.tsx\` | ${i + 10} |\n\n` +
      '```ts\nexport const metric = ' +
      i +
      ';\n```',
    detail: '',
    createdAtUnixMs: 1_700_000_000_000 + i * 1000,
  }));
  return {
    id,
    title: `Thread ${id}`,
    provider: 'antigravity',
    mode: 'fullAccess',
    model: 'claude-sonnet-4-5',
    status: 'idle',
    revision: `rev-${itemCount}`,
    updatedAtUnixMs: 1_700_000_500_000,
    items,
  } as ExtendedChatThread;
}

function summarizeMs(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const median =
    n === 0
      ? 0
      : n % 2 === 1
        ? sorted[(n - 1) / 2]
        : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
  return {
    trials: n,
    medianMs: Math.round(median * 1000) / 1000,
    p95Ms: Math.round((sorted[p95Idx] ?? 0) * 1000) / 1000,
    minMs: Math.round((sorted[0] ?? 0) * 1000) / 1000,
    maxMs: Math.round((sorted[n - 1] ?? 0) * 1000) / 1000,
  };
}

describe('Fluidity Frontend Benchmark Harness (S1)', () => {
  it('measures snapshot equivalence, LRU retention, and 48-row markdown switch mount/remount', () => {
    const envMap = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    const fullBench = envMap?.KITE_FLUIDITY_BENCH === '1';
    const trials = fullBench ? 7 : 1;

    const threadA = makeSyntheticThread('bench-800', 800);
    const threadB = makeSyntheticThread('bench-800', 800);
    const equivSamples: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      const t0 = performance.now();
      let ok = true;
      for (let i = 0; i < (fullBench ? 40 : 1); i += 1) {
        ok = ok && areThreadSnapshotsEquivalent(threadA, threadB);
      }
      expect(ok).toBe(true);
      equivSamples.push(performance.now() - t0);
    }

    // Measure LRU cache hit ratio across 16 rotating threads
    let cacheMap: Record<string, ExtendedChatThread> = {};
    const lru: string[] = [];
    let hits = 0;
    let totalLookups = 0;
    const pool = Array.from({ length: 16 }, (_, idx) => makeSyntheticThread(`lru-${idx}`, 20));
    for (let pass = 0; pass < 2; pass += 1) {
      for (const th of pool) {
        totalLookups += 1;
        if (cacheMap[th.id]) hits += 1;
        const nextLru = lru.filter((x) => x !== th.id);
        nextLru.push(th.id);
        lru.length = 0;
        lru.push(...nextLru);
        cacheMap = evictExcessHydratedThreads(
          { ...cacheMap, [th.id]: th },
          [th.id],
          lru,
          MAX_HYDRATED_THREADS_IN_MEMORY
        );
      }
    }

    // Measure 48-row MarkdownMessage mount & revisit (simulating switching back to a thread)
    const rows = makeSyntheticThread('md-48', 48).items ?? [];
    const mdMountSamples: number[] = [];
    const mdRemountSamples: number[] = [];
    for (let t = 0; t < trials; t += 1) {
      const t0 = performance.now();
      const first = render(
        <div>
          {rows.map((it) => (
            <MarkdownMessage key={it.id} text={it.text} workspaceId="ws-bench" />
          ))}
        </div>
      );
      mdMountSamples.push(performance.now() - t0);
      expect(first.container.querySelectorAll('pre').length).toBe(48);
      first.unmount();

      const t1 = performance.now();
      const second = render(
        <div>
          {rows.map((it) => (
            <MarkdownMessage key={it.id} text={it.text} workspaceId="ws-bench" />
          ))}
        </div>
      );
      mdRemountSamples.push(performance.now() - t1);
      expect(second.container.querySelectorAll('pre').length).toBe(48);
      second.unmount();
      cleanup();
    }

    if (fullBench) {
      const report = {
        errors: 0,
        lruMaxHydrated: MAX_HYDRATED_THREADS_IN_MEMORY,
        lru16RotationHitRate: Math.round((hits / Math.max(1, totalLookups)) * 1000) / 1000,
        metrics: {
          snapshot_equiv_800_x40: summarizeMs(equivSamples),
          markdown_48_rows_first_mount: summarizeMs(mdMountSamples),
          markdown_48_rows_revisit_mount: summarizeMs(mdRemountSamples),
        },
      };
      console.log(`FLUIDITY_FE_BENCH_JSON:${JSON.stringify(report)}`);
    }
  });
});
