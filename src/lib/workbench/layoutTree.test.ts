import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPLIT_RATIO, MAX_SPLIT_RATIO, MIN_SPLIT_RATIO, WORKBENCH_SCHEMA_VERSION,
  clampSplitRatio, closeAllTabsInGroup, closeGroup, closeOtherTabs, closeTab, closeTabsToSide,
  createInitialLayout, deserializeWorkbenchState,
  equalizeSplits, findGroup, findTabByResourceKey, findTabLocation, focusTab,
  listAllGroups, listAllTabs, moveTabToZone, openOrFocusTab, promotePreviewTab,
  reorderTabInGroup, serializeWorkbenchState, setSplitRatio, splitGroup, togglePinTab,
  type WorkbenchLayoutNode, type WorkbenchState, type WorkbenchTab,
} from './index';

function makeTab(id: string, overrides: Partial<WorkbenchTab> = {}): WorkbenchTab {
  return {
    id,
    kind: 'editor',
    title: `Tab ${id}`,
    resourceKey: `editor:${id}`,
    ...overrides,
  };
}

describe('layoutTree queries and initialization', () => {
  it('creates an empty root group or a root group with an initial tab', () => {
    const empty = createInitialLayout(undefined, { groupId: 'g-empty' });
    expect(empty).toEqual({
      type: 'group', id: 'g-empty', tabs: [], activeTabId: null, recentTabIds: [],
    });

    const tab = makeTab('t1', { isPinned: true, isPreview: true });
    const seeded = createInitialLayout(tab, { groupId: 'g-main' });
    expect(seeded.activeTabId).toBe('t1');
    expect(seeded.recentTabIds).toEqual(['t1']);
    expect(seeded.tabs[0].isPreview).toBe(false);
    expect(findGroup(seeded, 'g-main')).toBe(seeded);
    expect(findGroup(seeded, 'missing')).toBeNull();
    expect(findTabLocation(seeded, 't1')).toEqual({ group: seeded, tab: seeded.tabs[0], index: 0 });
    expect(findTabByResourceKey(seeded, 'editor:t1')?.tab.id).toBe('t1');
  });

  it('lists groups and tabs in visual tree traversal order', () => {
    const root = createInitialLayout(makeTab('a'), { groupId: 'g1' });
    const split1 = splitGroup(root, 'g1', 'horizontal', makeTab('b'), 'after', 'g2')!;
    const split2 = splitGroup(split1.layout, 'g2', 'vertical', makeTab('c'), 'before', 'g3')!;

    expect(listAllGroups(split2.layout).map((g) => g.id)).toEqual(['g1', 'g3', 'g2']);
    expect(listAllTabs(split2.layout).map((t) => t.id)).toEqual(['a', 'c', 'b']);
  });
});

describe('openOrFocusTab, preview, pinning, and reorder', () => {
  it('deduplicates by resourceKey across splits by default and updates MRU', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('t1', { resourceKey: 'res:1' }), { groupId: 'g1' });
    layout = openOrFocusTab(layout, 'g1', makeTab('t2', { resourceKey: 'res:2' })).layout;
    const split = splitGroup(layout, 'g1', 'horizontal', makeTab('t3', { resourceKey: 'res:3' }), 'after', 'g2')!;

    const reusedAll = openOrFocusTab(split.layout, 'g2', makeTab('dup', { resourceKey: 'res:1' }));
    expect(reusedAll.reused).toBe(true);
    expect(reusedAll.groupId).toBe('g1');
    expect(reusedAll.tabId).toBe('t1');
    expect(findGroup(reusedAll.layout, 'g1')?.activeTabId).toBe('t1');
    expect(findGroup(reusedAll.layout, 'g1')?.recentTabIds).toEqual(['t1', 't2']);

    const allowCrossGroup = openOrFocusTab(split.layout, 'g2', makeTab('dup2', { resourceKey: 'res:1' }), {
      searchScope: 'group',
    });
    expect(allowCrossGroup.reused).toBe(false);
    expect(allowCrossGroup.groupId).toBe('g2');
    expect(findGroup(allowCrossGroup.layout, 'g2')?.tabs.map((t) => t.id)).toEqual(['t3', 'dup2']);
  });

  it('replaces an unpinned preview tab on single-click open and promotes cleanly', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('main'), { groupId: 'g1' });
    layout = openOrFocusTab(layout, 'g1', makeTab('p1', { isPreview: true })).layout;
    expect(findGroup(layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['main', 'p1']);

    layout = openOrFocusTab(layout, 'g1', makeTab('p2', { isPreview: true })).layout;
    expect(findGroup(layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['main', 'p2']);

    const promoted = promotePreviewTab(layout, 'g1', 'p2');
    expect(findTabLocation(promoted, 'p2')?.tab.isPreview).toBe(false);

    const next = openOrFocusTab(promoted, 'g1', makeTab('p3', { isPreview: true })).layout;
    expect(findGroup(next, 'g1')?.tabs.map((t) => t.id)).toEqual(['main', 'p2', 'p3']);
  });

  it('respects activate: false without changing activeTabId or recentTabIds', () => {
    const layout = createInitialLayout(makeTab('t1'), { groupId: 'g1' });
    const result = openOrFocusTab(layout, 'g1', makeTab('t2'), { activate: false });
    const group = findGroup(result.layout, 'g1')!;
    expect(group.activeTabId).toBe('t1');
    expect(group.recentTabIds).toEqual(['t1']);
    expect(group.tabs.map((t) => t.id)).toEqual(['t1', 't2']);
  });

  it('partitions pinned tabs before unpinned tabs and prevents crossing the boundary', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('u1'), { groupId: 'g1' });
    layout = openOrFocusTab(layout, 'g1', makeTab('u2')).layout;
    layout = openOrFocusTab(layout, 'g1', makeTab('pin1', { isPinned: true, isPreview: true })).layout;
    layout = openOrFocusTab(layout, 'g1', makeTab('pin2', { isPinned: true })).layout;
    expect(findGroup(layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['pin1', 'pin2', 'u1', 'u2']);
    expect(findTabLocation(layout, 'pin1')?.tab.isPreview).toBe(false);

    // Dragging pinned tab past boundary clamps to index 1.
    layout = reorderTabInGroup(layout, 'g1', 0, 3);
    expect(findGroup(layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['pin2', 'pin1', 'u1', 'u2']);

    // Dragging unpinned tab into pinned zone clamps to index 2.
    layout = reorderTabInGroup(layout, 'g1', 3, 0);
    expect(findGroup(layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['pin2', 'pin1', 'u2', 'u1']);

    // Unpinning moves tab into the unpinned partition.
    layout = togglePinTab(layout, 'g1', 'pin2');
    expect(findGroup(layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['pin1', 'pin2', 'u2', 'u1']);
    expect(findTabLocation(layout, 'pin2')?.tab.isPinned).toBe(false);

    // Pinning an unpinned preview tab promotes it into the pinned partition.
    layout = openOrFocusTab(layout, 'g1', makeTab('uPrev', { isPreview: true })).layout;
    layout = togglePinTab(layout, 'g1', 'uPrev');
    expect(findGroup(layout, 'g1')?.tabs.map((t) => t.id)).toEqual(['pin1', 'uPrev', 'pin2', 'u2', 'u1']);
    expect(findTabLocation(layout, 'uPrev')?.tab.isPreview).toBe(false);
  });

  it('focusTab updates activeTabId and MRU order without duplicating', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('t1'), { groupId: 'g1' });
    layout = openOrFocusTab(layout, 'g1', makeTab('t2')).layout;
    layout = openOrFocusTab(layout, 'g1', makeTab('t3')).layout;
    layout = focusTab(layout, 'g1', 't1');
    const group = findGroup(layout, 'g1')!;
    expect(group.activeTabId).toBe('t1');
    expect(group.recentTabIds).toEqual(['t1', 't3', 't2']);
    expect(focusTab(layout, 'g1', 't1')).toBe(layout);
  });
});

describe('closeTab, closeGroup, splitGroup, and empty-split collapse', () => {
  it('uses MRU fallback on close and leaves sole root group as empty picker state', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('t1'), { groupId: 'root' });
    layout = openOrFocusTab(layout, 'root', makeTab('t2')).layout;
    layout = openOrFocusTab(layout, 'root', makeTab('t3')).layout;
    layout = focusTab(layout, 'root', 't1');
    layout = focusTab(layout, 'root', 't3');

    layout = closeTab(layout, 'root', 't3');
    expect(findGroup(layout, 'root')?.activeTabId).toBe('t1');

    layout = closeTab(layout, 'root', 't1');
    expect(findGroup(layout, 'root')?.activeTabId).toBe('t2');

    layout = closeTab(layout, 'root', 't2');
    expect(layout).toEqual({
      type: 'group', id: 'root', tabs: [], activeTabId: null, recentTabIds: [],
    });
  });

  it('collapses nested empty splits cleanly when closing the last tab in a non-root group', () => {
    const root = createInitialLayout(makeTab('t1'), { groupId: 'g1' });
    const s1 = splitGroup(root, 'g1', 'horizontal', makeTab('t2'), 'after', 'g2')!;
    const s2 = splitGroup(s1.layout, 'g2', 'vertical', makeTab('t3'), 'after', 'g3')!;

    const afterCloseT3 = closeTab(s2.layout, 'g3', 't3');
    expect(listAllGroups(afterCloseT3).map((g) => g.id)).toEqual(['g1', 'g2']);
    expect(afterCloseT3.type).toBe('split');

    const afterCloseT2 = closeTab(afterCloseT3, 'g2', 't2');
    expect(afterCloseT2.type).toBe('group');
    expect(afterCloseT2.id).toBe('g1');

    const cleared = closeGroup(afterCloseT2, 'g1');
    expect(cleared).toEqual({ type: 'group', id: 'g1', tabs: [], activeTabId: null, recentTabIds: [] });
  });

  it('supports empty splits, position before/after, and missing target guard', () => {
    const root = createInitialLayout(makeTab('t1'), { groupId: 'g1' });
    expect(splitGroup(root, 'nope', 'horizontal')).toBeNull();

    const emptySplit = splitGroup(root, 'g1', 'vertical', undefined, 'before', 'g-empty')!;
    expect(emptySplit.layout.type).toBe('split');
    if (emptySplit.layout.type === 'split') {
      expect(emptySplit.layout.direction).toBe('vertical');
      expect(emptySplit.layout.first.id).toBe('g-empty');
      expect(emptySplit.layout.second.id).toBe('g1');
    }
    expect(findGroup(emptySplit.layout, 'g-empty')?.tabs).toEqual([]);
  });
});

describe('moveTabToZone across all 5 drop zones', () => {
  it('handles center move across groups and collapses emptied source group', () => {
    const root = createInitialLayout(makeTab('t1'), { groupId: 'g1' });
    const split = splitGroup(root, 'g1', 'horizontal', makeTab('t2'), 'after', 'g2')!;
    const moved = moveTabToZone(split.layout, 'g1', 't1', 'g2', 'center')!;

    expect(moved.activeGroupId).toBe('g2');
    expect(moved.activeTabId).toBe('t1');
    expect(listAllGroups(moved.layout).map((g) => g.id)).toEqual(['g2']);
    expect(findGroup(moved.layout, 'g2')?.tabs.map((t) => t.id)).toEqual(['t2', 't1']);
  });

  it('handles left/right/top/bottom directional splits from same and different groups', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('t1'), { groupId: 'g1' });
    layout = openOrFocusTab(layout, 'g1', makeTab('t2')).layout;

    // Splitting a single-tab group against itself is a safe no-op.
    const solo = createInitialLayout(makeTab('only'), { groupId: 'solo' });
    expect(moveTabToZone(solo, 'solo', 'only', 'solo', 'right')?.layout).toBe(solo);

    const right = moveTabToZone(layout, 'g1', 't2', 'g1', 'right')!;
    expect(right.layout.type).toBe('split');
    if (right.layout.type === 'split') {
      expect(right.layout.direction).toBe('horizontal');
      expect(right.layout.first.id).toBe('g1');
      expect(right.layout.second.id).toBe(right.activeGroupId);
    }

    const left = moveTabToZone(right.layout, right.activeGroupId, 't2', 'g1', 'left')!;
    if (left.layout.type === 'split') {
      expect(left.layout.direction).toBe('horizontal');
      expect(left.layout.first.id).toBe(left.activeGroupId);
      expect(left.layout.second.id).toBe('g1');
    }

    const top = moveTabToZone(left.layout, left.activeGroupId, 't2', 'g1', 'top')!;
    if (top.layout.type === 'split') {
      expect(top.layout.direction).toBe('vertical');
      expect(top.layout.first.id).toBe(top.activeGroupId);
    }

    const bottom = moveTabToZone(top.layout, top.activeGroupId, 't2', 'g1', 'bottom')!;
    if (bottom.layout.type === 'split') {
      expect(bottom.layout.direction).toBe('vertical');
      expect(bottom.layout.second.id).toBe(bottom.activeGroupId);
    }

    expect(moveTabToZone(bottom.layout, 'g1', 'missing', 'g1', 'center')).toBeNull();
  });
});

describe('split ratios, equalization, and serialization validation', () => {
  it('clamps split ratios to [0.15, 0.85] and equalizes nested splits to 0.5', () => {
    expect(clampSplitRatio(-5)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(2.4)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);

    const root = createInitialLayout(makeTab('a'), { groupId: 'g1' });
    const s1 = splitGroup(root, 'g1', 'horizontal', makeTab('b'), 'after', 'g2')!;
    const s2 = splitGroup(s1.layout, 'g2', 'vertical', makeTab('c'), 'after', 'g3')!;

    if (s2.layout.type !== 'split' || s2.layout.second.type !== 'split') {
      throw new Error('Expected nested splits');
    }
    const outerId = s2.layout.id;
    const innerId = s2.layout.second.id;

    let resized = setSplitRatio(s2.layout, outerId, 0.02);
    resized = setSplitRatio(resized, innerId, 0.99);
    if (resized.type === 'split' && resized.second.type === 'split') {
      expect(resized.ratio).toBe(MIN_SPLIT_RATIO);
      expect(resized.second.ratio).toBe(MAX_SPLIT_RATIO);
    }

    expect(setSplitRatio(resized, outerId, Number.POSITIVE_INFINITY)).toBe(resized);

    const equalized = equalizeSplits(resized);
    if (equalized.type === 'split' && equalized.second.type === 'split') {
      expect(equalized.ratio).toBe(0.5);
      expect(equalized.second.ratio).toBe(0.5);
    }
    expect(equalizeSplits(equalized)).toBe(equalized);
  });

  it('round-trips valid state and rejects malformed payloads safely', () => {
    const root = createInitialLayout(makeTab('t1', { isPinned: true, metadata: { line: 42 } }), { groupId: 'g1' });
    const split = splitGroup(root, 'g1', 'horizontal', makeTab('t2', { kind: 'terminal', resourceKey: 'terminal:s1' }), 'after', 'g2')!;
    const state: WorkbenchState = {
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      layout: split.layout,
      activeGroupId: 'g2',
      maximizedGroupId: 'g2',
      workspaceId: 'ws-alpha',
      revision: 7,
    };

    const raw = serializeWorkbenchState(state);
    expect(deserializeWorkbenchState(raw)).toEqual(state);

    expect(deserializeWorkbenchState('')).toBeNull();
    expect(deserializeWorkbenchState('{bad-json')).toBeNull();
    expect(deserializeWorkbenchState(JSON.stringify({ ...state, schemaVersion: 99 }))).toBeNull();
    expect(deserializeWorkbenchState(JSON.stringify({ ...state, layout: { type: 'unknown' } }))).toBeNull();

    // Sanitizes out-of-range ratios, invalid active/maximized IDs, and duplicate tab IDs.
    const dirty = JSON.stringify({
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      activeGroupId: 'ghost',
      maximizedGroupId: 'ghost',
      revision: -5,
      layout: {
        type: 'split',
        id: 'spl-1',
        direction: 'horizontal',
        ratio: 0.99,
        first: {
          type: 'group',
          id: 'g1',
          tabs: [
            makeTab('u1'),
            makeTab('p1', { isPinned: true, isPreview: true }),
            { id: 'bad-kind', kind: 'unknown', title: 'Bad', resourceKey: 'x:1' },
          ],
          activeTabId: 'missing',
          recentTabIds: ['missing', 'p1'],
        },
        second: {
          type: 'group',
          id: 'g2',
          tabs: [makeTab('u1')],
          activeTabId: 'u1',
          recentTabIds: ['u1'],
        },
      },
    });
    const repaired = deserializeWorkbenchState(dirty)!;
    expect(repaired.activeGroupId).toBe('g1');
    expect(repaired.maximizedGroupId).toBeNull();
    expect(repaired.revision).toBe(0);
    expect(repaired.layout.type).toBe('split');
    if (repaired.layout.type === 'split') {
      expect(repaired.layout.ratio).toBe(MAX_SPLIT_RATIO);
      const g1 = findGroup(repaired.layout, 'g1')!;
      expect(g1.tabs.map((t) => t.id)).toEqual(['p1', 'u1']);
      expect(g1.tabs[0].isPreview).toBe(false);
      expect(g1.activeTabId).toBe('p1');
      expect(findGroup(repaired.layout, 'g2')?.tabs).toEqual([]);
    }
  });
});

describe('bulk tab closing', () => {
  it('closes others, left, right, and all unpinned tabs while preserving pinned tabs', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('p1', { isPinned: true }), { groupId: 'g1' });
    layout = openOrFocusTab(layout, 'g1', makeTab('a')).layout;
    layout = openOrFocusTab(layout, 'g1', makeTab('b')).layout;
    layout = openOrFocusTab(layout, 'g1', makeTab('c')).layout;
    layout = openOrFocusTab(layout, 'g1', makeTab('d')).layout;

    const afterLeft = closeTabsToSide(layout, 'g1', 'c', 'left');
    expect(findGroup(afterLeft, 'g1')?.tabs.map((t) => t.id)).toEqual(['p1', 'c', 'd']);

    const afterRight = closeTabsToSide(layout, 'g1', 'b', 'right');
    expect(findGroup(afterRight, 'g1')?.tabs.map((t) => t.id)).toEqual(['p1', 'a', 'b']);

    const afterOthers = closeOtherTabs(layout, 'g1', 'b');
    expect(findGroup(afterOthers, 'g1')?.tabs.map((t) => t.id)).toEqual(['p1', 'b']);

    const afterAll = closeAllTabsInGroup(layout, 'g1');
    expect(findGroup(afterAll, 'g1')?.tabs.map((t) => t.id)).toEqual(['p1']);
  });

  it('collapses a split group when closing all unpinned tabs leaves zero tabs', () => {
    let layout: WorkbenchLayoutNode = createInitialLayout(makeTab('a'), { groupId: 'g1' });
    const split = splitGroup(layout, 'g1', 'horizontal', makeTab('b'), 'after', 'g2')!;
    layout = openOrFocusTab(split.layout, 'g2', makeTab('c')).layout;

    const collapsed = closeAllTabsInGroup(layout, 'g2');
    expect(collapsed.type).toBe('group');
    expect(listAllGroups(collapsed).map((g) => g.id)).toEqual(['g1']);
  });
});
