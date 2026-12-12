import { describe, expect, it } from 'vitest';
import {
  MAX_THREAD_SPLIT_PANES,
  buildTreeFromThreadIds,
  createThreadLeaf,
  createThreadSplit,
  equalizeThreadSplits,
  findLeafById,
  findLeafByThreadId,
  getAllThreadLeaves,
  getRightmostTopLeafId,
  getThreadIdsInTree,
  moveThreadLeafToZone,
  removeThreadLeaf,
  replaceLeafThread,
  resolveDropZone,
  splitThreadLeaf,
  swapAdjacentThreadLeaf,
  updateThreadSplitRatios,
  validateAndPruneTree,
} from './threadSplitTree';

describe('threadSplitTree', () => {
  it('splits a leaf vertically and horizontally and respects the max pane cap', () => {
    const l1 = createThreadLeaf('t1', 'leaf-1');
    const r1 = splitThreadLeaf(l1, 'leaf-1', 't2', 'vertical', 'after', 'leaf-2');
    expect(r1).not.toBeNull();
    expect(r1!.root.type).toBe('split');
    expect(getThreadIdsInTree(r1!.root)).toEqual(['t1', 't2']);

    // Cross-axis split on leaf-2 wraps leaf-2 in a horizontal branch
    const r2 = splitThreadLeaf(r1!.root, 'leaf-2', 't3', 'horizontal', 'after', 'leaf-3');
    expect(r2).not.toBeNull();
    expect(getAllThreadLeaves(r2!.root)).toHaveLength(3);

    // Same-axis split on leaf-1 inserts adjacent inside the top vertical branch
    const r3 = splitThreadLeaf(r2!.root, 'leaf-1', 't4', 'vertical', 'after', 'leaf-4');
    expect(r3).not.toBeNull();
    expect(getAllThreadLeaves(r3!.root)).toHaveLength(MAX_THREAD_SPLIT_PANES);

    // 5th new pane is blocked
    const r4 = splitThreadLeaf(r3!.root, 'leaf-4', 't5', 'vertical', 'after', 'leaf-5');
    expect(r4).toBeNull();
  });

  it('moves an already-open thread instead of duplicating it across panes', () => {
    const root = createThreadSplit(
      'vertical',
      [createThreadLeaf('t1', 'leaf-1'), createThreadLeaf('t2', 'leaf-2')],
      [0.5, 0.5],
      'split-root'
    );

    const moved = splitThreadLeaf(root, 'leaf-2', 't1', 'horizontal', 'after');
    expect(moved).not.toBeNull();
    expect(getThreadIdsInTree(moved!.root)).toEqual(['t2', 't1']);
    expect(getAllThreadLeaves(moved!.root)).toHaveLength(2);
    expect(moved!.newLeafId).toBe('leaf-1');

    // Cannot split a leaf with its own thread
    expect(splitThreadLeaf(root, 'leaf-1', 't1', 'vertical')).toBeNull();
  });

  it('replaces a leaf thread and swaps if the replacement thread is already open elsewhere', () => {
    const root = createThreadSplit(
      'vertical',
      [createThreadLeaf('t1', 'leaf-1'), createThreadLeaf('t2', 'leaf-2')],
      [0.5, 0.5]
    );

    const replaced = replaceLeafThread(root, 'leaf-1', 't3');
    expect(getThreadIdsInTree(replaced)).toEqual(['t3', 't2']);

    const swapped = replaceLeafThread(replaced, 'leaf-1', 't2');
    expect(findLeafById(swapped, 'leaf-1')?.threadId).toBe('t2');
    expect(findLeafById(swapped, 'leaf-2')?.threadId).toBe('t3');
  });

  it('removes leaves, collapses single-child branches, and normalizes ratios', () => {
    const nested = createThreadSplit(
      'vertical',
      [
        createThreadLeaf('t1', 'leaf-1'),
        createThreadSplit(
          'horizontal',
          [createThreadLeaf('t2', 'leaf-2'), createThreadLeaf('t3', 'leaf-3')],
          [0.4, 0.6],
          'split-inner'
        ),
      ],
      [0.3, 0.7],
      'split-outer'
    );

    const afterRemove2 = removeThreadLeaf(nested, 'leaf-2');
    expect(afterRemove2).not.toBeNull();
    expect(afterRemove2!.type).toBe('split');
    if (afterRemove2!.type === 'split') {
      expect(afterRemove2!.children.map((c) => c.id)).toEqual(['leaf-1', 'leaf-3']);
      expect(afterRemove2!.ratios[0]).toBeCloseTo(0.3, 5);
      expect(afterRemove2!.ratios[1]).toBeCloseTo(0.7, 5);
    }

    const afterRemove3 = removeThreadLeaf(afterRemove2!, 'leaf-3');
    expect(afterRemove3?.type).toBe('leaf');
    expect(afterRemove3 && findLeafByThreadId(afterRemove3, 't1')?.id).toBe('leaf-1');

    expect(removeThreadLeaf(afterRemove3!, 'leaf-1')).toBeNull();
  });

  it('clamps divider resize ratios and equalizes split branches', () => {
    const root = createThreadSplit(
      'vertical',
      [createThreadLeaf('t1', 'leaf-1'), createThreadLeaf('t2', 'leaf-2')],
      [0.5, 0.5],
      'split-root'
    );

    const clampedLow = updateThreadSplitRatios(root, 'split-root', 0, -0.45, 0.2);
    expect(clampedLow.type === 'split' && clampedLow.ratios[0]).toBeCloseTo(0.2, 5);
    expect(clampedLow.type === 'split' && clampedLow.ratios[1]).toBeCloseTo(0.8, 5);

    const clampedHigh = updateThreadSplitRatios(root, 'split-root', 0, 0.45, 0.2);
    expect(clampedHigh.type === 'split' && clampedHigh.ratios[0]).toBeCloseTo(0.8, 5);
    expect(clampedHigh.type === 'split' && clampedHigh.ratios[1]).toBeCloseTo(0.2, 5);

    const equalized = equalizeThreadSplits(clampedHigh);
    expect(equalized.type === 'split' && equalized.ratios).toEqual([0.5, 0.5]);
  });

  it('swaps adjacent panes including 2-pane wrap-around', () => {
    const root = createThreadSplit(
      'vertical',
      [createThreadLeaf('t1', 'leaf-1'), createThreadLeaf('t2', 'leaf-2')],
      [0.4, 0.6],
      'split-root'
    );
    const swapped = swapAdjacentThreadLeaf(root, 'leaf-1', 1);
    expect(getThreadIdsInTree(swapped)).toEqual(['t2', 't1']);
    expect(swapped.type === 'split' && swapped.ratios).toEqual([0.4, 0.6]);
  });

  it('migrates legacy threadIds arrays and prunes invalid/picker/duplicate nodes', () => {
    expect(buildTreeFromThreadIds(['t1'])?.type).toBe('leaf');
    const two = buildTreeFromThreadIds(['t1', 't2']);
    expect(two?.type === 'split' && two.axis === 'vertical').toBe(true);
    const four = buildTreeFromThreadIds(['t1', 't2', 't3', 't4', 't5']);
    expect(getThreadIdsInTree(four)).toEqual(['t1', 't2', 't3', 't4']);

    const messy = {
      type: 'split',
      id: 'root',
      axis: 'vertical',
      ratios: [0.01, 0.5, 0.49],
      children: [
        { type: 'leaf', id: 'a', threadId: 't1' },
        { type: 'leaf', id: 'b', threadId: null },
        { type: 'leaf', id: 'c', threadId: 't1' }, // duplicate
      ],
    };
    const pruned = validateAndPruneTree(messy, { stripPickers: true });
    expect(pruned?.type).toBe('leaf');
    expect(getThreadIdsInTree(pruned)).toEqual(['t1']);

    const withPicker = validateAndPruneTree(messy, { stripPickers: false });
    expect(getAllThreadLeaves(withPicker)).toHaveLength(2);
  });

  it('handles 5-zone drag drops and edge detection', () => {
    const rect = { left: 0, top: 0, width: 1000, height: 600 };
    expect(resolveDropZone(100, 300, rect)).toBe('left');
    expect(resolveDropZone(900, 300, rect)).toBe('right');
    expect(resolveDropZone(500, 60, rect)).toBe('top');
    expect(resolveDropZone(500, 560, rect)).toBe('bottom');
    expect(resolveDropZone(500, 300, rect)).toBe('replace');

    const base = createThreadLeaf('t1', 'leaf-1');
    const leftDrop = moveThreadLeafToZone(base, 't2', 'leaf-1', 'left');
    expect(leftDrop).not.toBeNull();
    expect(getThreadIdsInTree(leftDrop!.root)).toEqual(['t2', 't1']);

    const topDrop = moveThreadLeafToZone(leftDrop!.root, 't3', 'leaf-1', 'top');
    expect(topDrop).not.toBeNull();
    expect(getThreadIdsInTree(topDrop!.root)).toEqual(['t2', 't3', 't1']);

    const replaceDrop = moveThreadLeafToZone(topDrop!.root, 't4', 'leaf-1', 'replace');
    expect(replaceDrop).not.toBeNull();
    expect(getThreadIdsInTree(replaceDrop!.root)).toEqual(['t2', 't3', 't4']);
  });

  it('identifies the top-right leaf for placing a single side-panel toggle across splits', () => {
    const l1 = createThreadLeaf('t1', 'leaf-1');
    expect(getRightmostTopLeafId(l1)).toBe('leaf-1');

    const vSplit = splitThreadLeaf(l1, 'leaf-1', 't2', 'vertical', 'after', 'leaf-2');
    expect(getRightmostTopLeafId(vSplit?.root)).toBe('leaf-2');

    // Splitting horizontally (top/bottom) under the right column keeps the top leaf of that column
    const hvSplit = splitThreadLeaf(vSplit!.root, 'leaf-2', 't3', 'horizontal', 'after', 'leaf-3');
    expect(getRightmostTopLeafId(hvSplit?.root)).toBe('leaf-2');

    // Pure horizontal top-bottom split uses the top pane
    const hSplit = splitThreadLeaf(l1, 'leaf-1', 't2', 'horizontal', 'after', 'leaf-2');
    expect(getRightmostTopLeafId(hSplit?.root)).toBe('leaf-1');
  });
});
