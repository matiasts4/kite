import { describe, expect, it } from 'vitest';
import {
  computeGitGraphLayout,
  parseGitRefBadges,
  type GitGraphCommitInput,
} from './gitGraphLayout';

describe('gitGraphLayout', () => {
  it('returns an empty layout for an empty commit list', () => {
    const result = computeGitGraphLayout([]);
    expect(result).toEqual({ rows: [], laneCount: 0 });
  });

  it('lays out a linear history on a single lane with straight edges', () => {
    const commits: GitGraphCommitInput[] = [
      { hash: 'c3', parents: ['c2'], refs: ['HEAD -> main', 'origin/main'] },
      { hash: 'c2', parents: ['c1'], refs: [] },
      { hash: 'c1', parents: [], refs: ['tag: v0.1.0'] },
    ];

    const layout = computeGitGraphLayout(commits);
    expect(layout.laneCount).toBe(1);
    expect(layout.rows).toHaveLength(3);

    expect(layout.rows.map((r) => r.row)).toEqual([0, 1, 2]);
    expect(layout.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(layout.rows.map((r) => r.colorTokenIndex)).toEqual([0, 0, 0]);

    expect(layout.rows[0].edges).toEqual([
      { fromLane: 0, toLane: 0, fromRow: 0, toRow: 1, kind: 'straight', colorTokenIndex: 0 },
    ]);
    expect(layout.rows[1].edges).toEqual([
      { fromLane: 0, toLane: 0, fromRow: 1, toRow: 2, kind: 'straight', colorTokenIndex: 0 },
    ]);
    expect(layout.rows[2].edges).toEqual([]);

    expect(layout.rows[0].refBadges).toEqual([
      { label: 'HEAD -> main', kind: 'head' },
      { label: 'origin/main', kind: 'remote' },
    ]);
    expect(layout.rows[2].refBadges).toEqual([{ label: 'v0.1.0', kind: 'tag' }]);
  });

  it('lays out merge commits across multiple lanes with distinct color tokens', () => {
    // c4 (merge of c3 and f2) -> c3 -> c1; f2 -> f1 -> c1
    const commits: GitGraphCommitInput[] = [
      { hash: 'c4', parents: ['c3', 'f2'], refs: ['HEAD -> main'] },
      { hash: 'f2', parents: ['f1'], refs: ['feat/graph'] },
      { hash: 'c3', parents: ['c1'], refs: [] },
      { hash: 'f1', parents: ['c1'], refs: [] },
      { hash: 'c1', parents: [], refs: [] },
    ];

    const layout = computeGitGraphLayout(commits);
    expect(layout.laneCount).toBe(2);

    const byHash = new Map(layout.rows.map((r) => [r.hash, r]));
    const mergeNode = byHash.get('c4')!;
    const featTip = byHash.get('f2')!;
    const mainPrev = byHash.get('c3')!;
    const featBase = byHash.get('f1')!;
    const root = byHash.get('c1')!;

    expect(mergeNode.lane).toBe(0);
    expect(featTip.lane).toBe(1);
    expect(mainPrev.lane).toBe(0);
    expect(featBase.lane).toBe(1);
    expect(root.lane).toBe(0);

    // Distinct color token indices in 0..5
    expect(mergeNode.colorTokenIndex).toBe(0);
    expect(featTip.colorTokenIndex).toBe(1);

    // Merge commit has 1 straight edge to c3 and 1 merge edge to f2
    expect(mergeNode.edges).toEqual([
      { fromLane: 0, toLane: 0, fromRow: 0, toRow: 2, kind: 'straight', colorTokenIndex: 0 },
      { fromLane: 0, toLane: 1, fromRow: 0, toRow: 1, kind: 'merge', colorTokenIndex: 1 },
    ]);

    // Feature branch base converges back to root on lane 0 as a branch edge
    expect(featBase.edges).toEqual([
      { fromLane: 1, toLane: 0, fromRow: 3, toRow: 4, kind: 'branch', colorTokenIndex: 1 },
    ]);
  });

  it('handles forked parallel branches with independent tips converging on a shared ancestor', () => {
    const commits: GitGraphCommitInput[] = [
      { hash: 'a2', parents: ['a1'], refs: ['branch-a'] },
      { hash: 'b2', parents: ['b1'], refs: ['branch-b'] },
      { hash: 'a1', parents: ['base'], refs: [] },
      { hash: 'b1', parents: ['base'], refs: [] },
      { hash: 'base', parents: [], refs: ['main'] },
    ];

    const layout = computeGitGraphLayout(commits);
    expect(layout.laneCount).toBe(2);

    const a2 = layout.rows[0];
    const b2 = layout.rows[1];
    const b1 = layout.rows[3];
    const base = layout.rows[4];

    expect(a2.lane).toBe(0);
    expect(b2.lane).toBe(1);
    expect(b2.colorTokenIndex).not.toBe(a2.colorTokenIndex);
    expect(base.lane).toBe(0);
    expect(b1.edges).toEqual([
      { fromLane: 1, toLane: 0, fromRow: 3, toRow: 4, kind: 'branch', colorTokenIndex: b2.colorTokenIndex },
    ]);
  });

  it('classifies detached HEAD, local branches, remotes, and tags accurately', () => {
    const commits: GitGraphCommitInput[] = [
      {
        hash: 'det1',
        parents: ['prev'],
        refs: ['HEAD', 'refs/heads/release/v2', 'refs/remotes/upstream/main', 'refs/tags/v2.0.0'],
      },
    ];

    const layout = computeGitGraphLayout(commits);
    expect(layout.rows[0].refBadges).toEqual([
      { label: 'HEAD', kind: 'head' },
      { label: 'release/v2', kind: 'branch' },
      { label: 'upstream/main', kind: 'remote' },
      { label: 'v2.0.0', kind: 'tag' },
    ]);
    // Parent outside the slice produces no dangling edge
    expect(layout.rows[0].edges).toEqual([]);
  });

  it('deduplicates and ignores blank refs in parseGitRefBadges', () => {
    expect(parseGitRefBadges(['', '  ', 'main', 'refs/heads/main', 'tag: v1.0', 'refs/tags/v1.0'])).toEqual([
      { label: 'main', kind: 'branch' },
      { label: 'v1.0', kind: 'tag' },
    ]);
  });
});
