export const MAX_THREAD_SPLIT_PANES = 4;

export type ThreadSplitAxis = 'vertical' | 'horizontal';

export type ThreadSplitDropZone = 'left' | 'right' | 'top' | 'bottom' | 'replace';

export interface ThreadSplitLeaf {
  type: 'leaf';
  id: string;
  threadId: string | null;
}

export interface ThreadSplitBranch {
  type: 'split';
  id: string;
  axis: ThreadSplitAxis;
  children: ThreadSplitNode[];
  ratios: number[];
}

export type ThreadSplitNode = ThreadSplitLeaf | ThreadSplitBranch;

function nextNodeId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `tsplit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createThreadLeaf(threadId: string | null, id?: string): ThreadSplitLeaf {
  return {
    type: 'leaf',
    id: id || nextNodeId(),
    threadId,
  };
}

export function createThreadSplit(
  axis: ThreadSplitAxis,
  children: ThreadSplitNode[],
  ratios?: number[],
  id?: string
): ThreadSplitBranch {
  const count = children.length;
  const normalized = normalizeRatios(
    ratios && ratios.length === count ? ratios : Array.from({ length: count }, () => 1 / (count || 1))
  );
  return {
    type: 'split',
    id: id || nextNodeId(),
    axis,
    children,
    ratios: normalized,
  };
}

function normalizeRatios(rawRatios: readonly number[], minRatio = 0.15): number[] {
  const count = rawRatios.length;
  if (count === 0) return [];
  if (count === 1) return [1];
  const effectiveMin = Math.min(minRatio, 1 / count);
  const clamped = rawRatios.map((r) =>
    typeof r === 'number' && Number.isFinite(r) && r > 0 ? Math.max(effectiveMin, r) : 1 / count
  );
  const sum = clamped.reduce((acc, value) => acc + value, 0);
  if (sum <= 0) {
    return Array.from({ length: count }, () => 1 / count);
  }
  return clamped.map((value) => value / sum);
}

export function getAllThreadLeaves(root: ThreadSplitNode | null | undefined): ThreadSplitLeaf[] {
  if (!root) return [];
  if (root.type === 'leaf') return [root];
  return root.children.flatMap(getAllThreadLeaves);
}

/**
 * Finds the leaf located at the top-right corner of the split tree so global
 * dock controls render once rather than duplicating across every split header.
 */
export function getRightmostTopLeafId(root: ThreadSplitNode | null | undefined): string | null {
  if (!root) return null;
  if (root.type === 'leaf') return root.id;
  if (root.children.length === 0) return null;
  const targetChild =
    root.axis === 'vertical' ? root.children[root.children.length - 1] : root.children[0];
  return getRightmostTopLeafId(targetChild);
}

export function getThreadIdsInTree(root: ThreadSplitNode | null | undefined): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const leaf of getAllThreadLeaves(root)) {
    if (leaf.threadId && !seen.has(leaf.threadId)) {
      seen.add(leaf.threadId);
      ids.push(leaf.threadId);
    }
  }
  return ids;
}

export function findLeafById(
  root: ThreadSplitNode | null | undefined,
  leafId: string | null | undefined
): ThreadSplitLeaf | null {
  if (!root || !leafId) return null;
  if (root.type === 'leaf') {
    return root.id === leafId ? root : null;
  }
  for (const child of root.children) {
    const found = findLeafById(child, leafId);
    if (found) return found;
  }
  return null;
}

export function findLeafByThreadId(
  root: ThreadSplitNode | null | undefined,
  threadId: string | null | undefined
): ThreadSplitLeaf | null {
  if (!root || !threadId) return null;
  if (root.type === 'leaf') {
    return root.threadId === threadId ? root : null;
  }
  for (const child of root.children) {
    const found = findLeafByThreadId(child, threadId);
    if (found) return found;
  }
  return null;
}

export function buildTreeFromThreadIds(threadIds: readonly string[]): ThreadSplitNode | null {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of threadIds) {
    if (typeof rawId !== 'string' || rawId.length === 0 || seen.has(rawId)) continue;
    seen.add(rawId);
    uniqueIds.push(rawId);
    if (uniqueIds.length >= MAX_THREAD_SPLIT_PANES) break;
  }

  if (uniqueIds.length === 0) return null;
  if (uniqueIds.length === 1) {
    return createThreadLeaf(uniqueIds[0]);
  }
  if (uniqueIds.length <= 3) {
    return createThreadSplit(
      'vertical',
      uniqueIds.map((id) => createThreadLeaf(id))
    );
  }
  // 4 panes -> balanced 2x2 grid
  return createThreadSplit('horizontal', [
    createThreadSplit('vertical', [createThreadLeaf(uniqueIds[0]), createThreadLeaf(uniqueIds[1])]),
    createThreadSplit('vertical', [createThreadLeaf(uniqueIds[2]), createThreadLeaf(uniqueIds[3])]),
  ]);
}

export interface ValidateThreadTreeOptions {
  stripPickers?: boolean;
  allowedThreadIds?: Set<string>;
  excludeThreadId?: (threadId: string) => boolean;
  maxPanes?: number;
}

export function validateAndPruneTree(
  raw: unknown,
  options: ValidateThreadTreeOptions = {}
): ThreadSplitNode | null {
  const stripPickers = options.stripPickers ?? false;
  const allowedThreadIds = options.allowedThreadIds;
  const excludeThreadId = options.excludeThreadId;
  const maxPanes = options.maxPanes ?? MAX_THREAD_SPLIT_PANES;
  const seenThreadIds = new Set<string>();
  const seenLeafIds = new Set<string>();
  let leafCount = 0;

  function sanitize(node: unknown): ThreadSplitNode | null {
    if (!node || typeof node !== 'object') return null;
    const candidate = node as Record<string, unknown>;

    if (candidate.type === 'leaf') {
      const rawThreadId = candidate.threadId;
      if (rawThreadId !== null && typeof rawThreadId !== 'string') return null;
      const threadId = rawThreadId === '' ? null : rawThreadId;

      if (stripPickers && threadId === null) return null;
      if (threadId !== null && excludeThreadId?.(threadId)) return null;
      if (threadId !== null && allowedThreadIds && !allowedThreadIds.has(threadId)) return null;
      if (threadId !== null) {
        if (seenThreadIds.has(threadId)) return null;
        seenThreadIds.add(threadId);
      }

      if (leafCount >= maxPanes) return null;
      leafCount += 1;

      const rawId = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id : nextNodeId();
      const safeId = seenLeafIds.has(rawId) ? nextNodeId() : rawId;
      seenLeafIds.add(safeId);
      return { type: 'leaf', id: safeId, threadId };
    }

    if (candidate.type === 'split') {
      const axis: ThreadSplitAxis = candidate.axis === 'horizontal' ? 'horizontal' : 'vertical';
      if (!Array.isArray(candidate.children)) return null;
      const rawRatios = Array.isArray(candidate.ratios) ? candidate.ratios : [];

      const keptChildren: ThreadSplitNode[] = [];
      const keptRatios: number[] = [];
      candidate.children.forEach((child, index) => {
        const cleanChild = sanitize(child);
        if (!cleanChild) return;
        keptChildren.push(cleanChild);
        const ratio = Number(rawRatios[index]);
        keptRatios.push(Number.isFinite(ratio) && ratio > 0 ? ratio : 1);
      });

      if (keptChildren.length === 0) return null;
      if (keptChildren.length === 1) return keptChildren[0];

      const rawId = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id : nextNodeId();
      return createThreadSplit(axis, keptChildren, keptRatios, rawId);
    }

    return null;
  }

  return sanitize(raw);
}

function insertAdjacentInTree(
  node: ThreadSplitNode,
  targetLeafId: string,
  newLeaf: ThreadSplitLeaf,
  axis: ThreadSplitAxis,
  position: 'before' | 'after'
): ThreadSplitNode {
  if (node.type === 'leaf') {
    if (node.id === targetLeafId) {
      const children = position === 'before' ? [newLeaf, node] : [node, newLeaf];
      return createThreadSplit(axis, children, [0.5, 0.5]);
    }
    return node;
  }

  const targetIndex = node.children.findIndex(
    (child) => child.type === 'leaf' && child.id === targetLeafId
  );
  if (node.axis === axis && targetIndex !== -1) {
    const nextChildren = [...node.children];
    const nextRatios = [...node.ratios];
    const targetRatio = nextRatios[targetIndex] ?? 1 / node.children.length;
    const halfRatio = targetRatio / 2;
    const insertIndex = position === 'before' ? targetIndex : targetIndex + 1;
    nextChildren.splice(insertIndex, 0, newLeaf);
    nextRatios.splice(targetIndex, 1, halfRatio, halfRatio);
    return {
      ...node,
      children: nextChildren,
      ratios: normalizeRatios(nextRatios),
    };
  }

  return {
    ...node,
    children: node.children.map((child) =>
      insertAdjacentInTree(child, targetLeafId, newLeaf, axis, position)
    ),
  };
}

export function splitThreadLeaf(
  root: ThreadSplitNode,
  targetLeafId: string,
  newThreadId: string | null,
  axis: ThreadSplitAxis,
  position: 'before' | 'after' = 'after',
  newLeafId?: string
): { root: ThreadSplitNode; newLeafId: string } | null {
  const targetLeaf = findLeafById(root, targetLeafId);
  if (!targetLeaf) return null;

  // Moving an existing open thread avoids duplicating its threadId in two panes.
  if (newThreadId !== null) {
    const existingLeaf = findLeafByThreadId(root, newThreadId);
    if (existingLeaf) {
      if (existingLeaf.id === targetLeafId) return null;
      const withoutExisting = removeThreadLeaf(root, existingLeaf.id);
      if (!withoutExisting) return null;
      const movedLeaf = createThreadLeaf(newThreadId, existingLeaf.id);
      return {
        root: insertAdjacentInTree(withoutExisting, targetLeafId, movedLeaf, axis, position),
        newLeafId: movedLeaf.id,
      };
    }
  }

  const leaves = getAllThreadLeaves(root);
  if (leaves.length >= MAX_THREAD_SPLIT_PANES) {
    return null;
  }

  const created = createThreadLeaf(newThreadId, newLeafId);
  return {
    root: insertAdjacentInTree(root, targetLeafId, created, axis, position),
    newLeafId: created.id,
  };
}

export function replaceLeafThread(
  root: ThreadSplitNode,
  targetLeafId: string,
  nextThreadId: string | null
): ThreadSplitNode {
  const targetLeaf = findLeafById(root, targetLeafId);
  if (!targetLeaf || targetLeaf.threadId === nextThreadId) return root;

  const existingLeaf = nextThreadId !== null ? findLeafByThreadId(root, nextThreadId) : null;
  const existingIdToSwap = existingLeaf && existingLeaf.id !== targetLeafId ? existingLeaf.id : null;
  const previousTargetThreadId = targetLeaf.threadId;

  function walk(node: ThreadSplitNode): ThreadSplitNode {
    if (node.type === 'leaf') {
      if (node.id === targetLeafId) {
        return { ...node, threadId: nextThreadId };
      }
      if (existingIdToSwap && node.id === existingIdToSwap) {
        return { ...node, threadId: previousTargetThreadId };
      }
      return node;
    }
    return {
      ...node,
      children: node.children.map(walk),
    };
  }

  return walk(root);
}

export function removeThreadLeaf(
  root: ThreadSplitNode,
  targetLeafId: string
): ThreadSplitNode | null {
  if (root.type === 'leaf') {
    return root.id === targetLeafId ? null : root;
  }

  const nextChildren: ThreadSplitNode[] = [];
  const nextRatios: number[] = [];

  for (let i = 0; i < root.children.length; i += 1) {
    const child = root.children[i];
    const pruned = removeThreadLeaf(child, targetLeafId);
    if (pruned !== null) {
      nextChildren.push(pruned);
      nextRatios.push(root.ratios[i] ?? 1);
    }
  }

  if (nextChildren.length === 0) return null;
  if (nextChildren.length === 1) return nextChildren[0];

  return {
    ...root,
    children: nextChildren,
    ratios: normalizeRatios(nextRatios),
  };
}

export function updateThreadSplitRatios(
  root: ThreadSplitNode,
  splitId: string,
  dividerIndex: number,
  deltaRatio: number,
  minRatio = 0.2
): ThreadSplitNode {
  if (root.type === 'leaf') return root;

  if (root.id === splitId) {
    const nextRatios = [...root.ratios];
    const r1 = nextRatios[dividerIndex];
    const r2 = nextRatios[dividerIndex + 1];
    if (r1 !== undefined && r2 !== undefined) {
      const total = r1 + r2;
      const safeMin = Math.min(minRatio, Math.max(0.05, total / 2 - 0.01));
      const nextR1 = Math.max(safeMin, Math.min(total - safeMin, r1 + deltaRatio));
      nextRatios[dividerIndex] = nextR1;
      nextRatios[dividerIndex + 1] = total - nextR1;
    }
    return {
      ...root,
      ratios: nextRatios,
    };
  }

  return {
    ...root,
    children: root.children.map((child) =>
      updateThreadSplitRatios(child, splitId, dividerIndex, deltaRatio, minRatio)
    ),
  };
}

export function equalizeThreadSplits(root: ThreadSplitNode): ThreadSplitNode {
  if (root.type === 'leaf') return root;
  const count = root.children.length;
  return {
    ...root,
    ratios: Array.from({ length: count }, () => 1 / (count || 1)),
    children: root.children.map(equalizeThreadSplits),
  };
}

export function swapAdjacentThreadLeaf(
  root: ThreadSplitNode,
  leafId: string,
  direction: -1 | 1 = 1
): ThreadSplitNode {
  const leaves = getAllThreadLeaves(root);
  if (leaves.length < 2) return root;
  const index = leaves.findIndex((leaf) => leaf.id === leafId);
  if (index === -1) return root;
  const neighborIndex = (index + direction + leaves.length) % leaves.length;
  const leafA = leaves[index];
  const leafB = leaves[neighborIndex];
  if (!leafA || !leafB || leafA.id === leafB.id) return root;

  function walk(node: ThreadSplitNode): ThreadSplitNode {
    if (node.type === 'leaf') {
      if (node.id === leafA.id) return leafB;
      if (node.id === leafB.id) return leafA;
      return node;
    }
    return {
      ...node,
      children: node.children.map(walk),
    };
  }

  return walk(root);
}

export function moveThreadLeafToZone(
  root: ThreadSplitNode | null,
  sourceThreadId: string,
  targetLeafId: string,
  zone: ThreadSplitDropZone
): { root: ThreadSplitNode; activeLeafId: string } | null {
  if (!sourceThreadId) return null;
  if (!root) {
    const leaf = createThreadLeaf(sourceThreadId);
    return { root: leaf, activeLeafId: leaf.id };
  }

  const targetLeaf = findLeafById(root, targetLeafId);
  if (!targetLeaf) return null;

  if (zone === 'replace') {
    if (targetLeaf.threadId === sourceThreadId) {
      return { root, activeLeafId: targetLeaf.id };
    }
    return {
      root: replaceLeafThread(root, targetLeafId, sourceThreadId),
      activeLeafId: targetLeaf.id,
    };
  }

  const axis: ThreadSplitAxis = zone === 'left' || zone === 'right' ? 'vertical' : 'horizontal';
  const position: 'before' | 'after' = zone === 'left' || zone === 'top' ? 'before' : 'after';
  const split = splitThreadLeaf(root, targetLeafId, sourceThreadId, axis, position);
  if (!split) return null;
  return {
    root: split.root,
    activeLeafId: split.newLeafId,
  };
}

export function resolveDropZone(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number }
): ThreadSplitDropZone {
  if (rect.width <= 0 || rect.height <= 0) return 'replace';
  const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  const EDGE_THRESHOLD = 0.26;
  const candidates: Array<{ zone: ThreadSplitDropZone; dist: number }> = [
    { zone: 'left', dist: nx },
    { zone: 'right', dist: 1 - nx },
    { zone: 'top', dist: ny },
    { zone: 'bottom', dist: 1 - ny },
  ];
  candidates.sort((a, b) => a.dist - b.dist);
  return candidates[0].dist < EDGE_THRESHOLD ? candidates[0].zone : 'replace';
}
