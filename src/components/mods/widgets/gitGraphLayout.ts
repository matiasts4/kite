export interface GitGraphCommitInput {
  hash: string;
  parents: string[];
  refs: string[];
}

export type GitGraphEdgeKind = 'straight' | 'merge' | 'branch';

export interface GitGraphEdge {
  fromLane: number;
  toLane: number;
  fromRow: number;
  toRow: number;
  kind: GitGraphEdgeKind;
  colorTokenIndex: number;
}

export type GitRefBadgeKind = 'head' | 'branch' | 'remote' | 'tag';

export interface GitRefBadge {
  label: string;
  kind: GitRefBadgeKind;
}

export interface GitGraphCommitLayout {
  hash: string;
  row: number;
  lane: number;
  colorTokenIndex: number;
  edges: GitGraphEdge[];
  refBadges: GitRefBadge[];
}

export interface GitGraphLayoutResult {
  rows: GitGraphCommitLayout[];
  laneCount: number;
}

const LANE_PALETTE_SIZE = 6;

const REMOTE_PREFIX_RE = /^(?:refs\/remotes\/|origin\/|upstream\/)/i;

/**
 * Classifies raw `git log --decorate` ref strings into typed badges
 * (`head` | `branch` | `remote` | `tag`).
 */
export function parseGitRefBadges(refs: ReadonlyArray<string>): GitRefBadge[] {
  const badges: GitRefBadge[] = [];
  const seen = new Set<string>();

  for (const raw of refs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    let label = trimmed;
    let kind: GitRefBadgeKind = 'branch';

    if (trimmed === 'HEAD' || trimmed.startsWith('HEAD -> ')) {
      kind = 'head';
      label = trimmed;
    } else if (/^tag:\s*/i.test(trimmed)) {
      kind = 'tag';
      label = trimmed.replace(/^tag:\s*/i, '').trim();
    } else if (trimmed.startsWith('refs/tags/')) {
      kind = 'tag';
      label = trimmed.slice('refs/tags/'.length).trim();
    } else if (REMOTE_PREFIX_RE.test(trimmed)) {
      kind = 'remote';
      label = trimmed.startsWith('refs/remotes/')
        ? trimmed.slice('refs/remotes/'.length).trim()
        : trimmed;
    } else if (trimmed.startsWith('refs/heads/')) {
      kind = 'branch';
      label = trimmed.slice('refs/heads/'.length).trim();
    }

    if (!label) continue;
    const dedupeKey = `${kind}:${label}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    badges.push({ label, kind });
  }

  return badges;
}

interface ActiveLaneSlot {
  expectedHash: string;
  colorTokenIndex: number;
}

function allocateLane(
  activeLanes: Array<ActiveLaneSlot | null>,
  expectedHash: string,
  colorTokenIndex: number
): number {
  const emptyIndex = activeLanes.findIndex((slot) => slot === null);
  if (emptyIndex >= 0) {
    activeLanes[emptyIndex] = { expectedHash, colorTokenIndex };
    return emptyIndex;
  }
  activeLanes.push({ expectedHash, colorTokenIndex });
  return activeLanes.length - 1;
}

/**
 * Pure deterministic multi-lane topological graph layout engine for Git commits.
 * Assumes `commits` are ordered topologically (newest / child before parent).
 */
export function computeGitGraphLayout(
  commits: ReadonlyArray<GitGraphCommitInput>
): GitGraphLayoutResult {
  if (commits.length === 0) {
    return { rows: [], laneCount: 0 };
  }

  const activeLanes: Array<ActiveLaneSlot | null> = [];
  let nextColorIndex = 0;
  let maxLaneUsed = 0;

  const takeNextColor = (): number => {
    const color = nextColorIndex % LANE_PALETTE_SIZE;
    nextColorIndex += 1;
    return color;
  };

  // Pass 1: assign deterministic lane and colorTokenIndex to every commit row.
  const placed: Array<{
    commit: GitGraphCommitInput;
    row: number;
    lane: number;
    colorTokenIndex: number;
    refBadges: GitRefBadge[];
  }> = [];

  for (let row = 0; row < commits.length; row += 1) {
    const commit = commits[row];
    const matchingIndices: number[] = [];
    for (let i = 0; i < activeLanes.length; i += 1) {
      if (activeLanes[i]?.expectedHash === commit.hash) {
        matchingIndices.push(i);
      }
    }

    let lane: number;
    let colorTokenIndex: number;

    if (matchingIndices.length > 0) {
      lane = matchingIndices[0];
      colorTokenIndex = activeLanes[lane]!.colorTokenIndex;
      // Release any duplicate lanes converging on this commit.
      for (let m = 1; m < matchingIndices.length; m += 1) {
        activeLanes[matchingIndices[m]] = null;
      }
    } else {
      colorTokenIndex = takeNextColor();
      const emptyIndex = activeLanes.findIndex((slot) => slot === null);
      if (emptyIndex >= 0) {
        lane = emptyIndex;
        activeLanes[lane] = { expectedHash: commit.hash, colorTokenIndex };
      } else {
        lane = activeLanes.length;
        activeLanes.push({ expectedHash: commit.hash, colorTokenIndex });
      }
    }

    if (lane > maxLaneUsed) {
      maxLaneUsed = lane;
    }

    placed.push({
      commit,
      row,
      lane,
      colorTokenIndex,
      refBadges: parseGitRefBadges(commit.refs),
    });

    // Advance active lanes to this commit's parents.
    if (commit.parents.length === 0) {
      activeLanes[lane] = null;
    } else {
      const [firstParent, ...mergeParents] = commit.parents;
      // Keep the primary parent on the current lane with the same color.
      activeLanes[lane] = {
        expectedHash: firstParent,
        colorTokenIndex,
      };

      for (const mergeParent of mergeParents) {
        const alreadyTracked = activeLanes.some(
          (slot) => slot !== null && slot.expectedHash === mergeParent
        );
        if (!alreadyTracked) {
          const branchColor = takeNextColor();
          const newLane = allocateLane(activeLanes, mergeParent, branchColor);
          if (newLane > maxLaneUsed) {
            maxLaneUsed = newLane;
          }
        }
      }
    }
  }

  // Pass 2: resolve commit-to-parent edges using placed coordinates.
  const placedByHash = new Map<string, (typeof placed)[number]>();
  for (const item of placed) {
    if (!placedByHash.has(item.commit.hash)) {
      placedByHash.set(item.commit.hash, item);
    }
  }

  const rows: GitGraphCommitLayout[] = placed.map((item) => {
    const edges: GitGraphEdge[] = [];

    item.commit.parents.forEach((parentHash, parentIndex) => {
      const target = placedByHash.get(parentHash);
      if (!target) return;

      let kind: GitGraphEdgeKind;
      if (parentIndex > 0) {
        kind = 'merge';
      } else if (item.lane === target.lane) {
        kind = 'straight';
      } else {
        kind = 'branch';
      }

      const edgeColor =
        kind === 'merge' ? target.colorTokenIndex : item.colorTokenIndex;

      edges.push({
        fromLane: item.lane,
        toLane: target.lane,
        fromRow: item.row,
        toRow: target.row,
        kind,
        colorTokenIndex: edgeColor,
      });
    });

    return {
      hash: item.commit.hash,
      row: item.row,
      lane: item.lane,
      colorTokenIndex: item.colorTokenIndex,
      edges,
      refBadges: item.refBadges,
    };
  });

  return {
    rows,
    laneCount: maxLaneUsed + 1,
  };
}
