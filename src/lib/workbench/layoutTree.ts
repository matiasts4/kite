import {
  DEFAULT_SPLIT_RATIO, MAX_SPLIT_RATIO, MIN_SPLIT_RATIO, WORKBENCH_SCHEMA_VERSION, WORKBENCH_TAB_KINDS,
  type MoveTabResult, type OpenOrFocusTabOptions, type OpenOrFocusTabResult, type SplitGroupResult,
  type TabLocation, type WorkbenchDropZone, type WorkbenchGroupNode, type WorkbenchLayoutNode,
  type WorkbenchSplitDirection, type WorkbenchSplitPosition, type WorkbenchState,
  type WorkbenchTab, type WorkbenchTabKind,
} from './types';

const VALID_TAB_KINDS = new Set<string>(WORKBENCH_TAB_KINDS);

function nextId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return `${prefix}-${globalThis.crypto.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function clampSplitRatio(ratio: number): number {
  return Number.isFinite(ratio) ? Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio)) : DEFAULT_SPLIT_RATIO;
}

const normalizeTab = (tab: WorkbenchTab): WorkbenchTab =>
  tab.isPinned && tab.isPreview ? { ...tab, isPreview: false } : { ...tab };

function partitionTabs(tabs: readonly WorkbenchTab[]): WorkbenchTab[] {
  const pinned: WorkbenchTab[] = [];
  const regular: WorkbenchTab[] = [];
  for (const tab of tabs) (tab.isPinned ? pinned : regular).push(tab);
  return [...pinned, ...regular];
}

function pushRecentTab(recent: readonly string[], tabId: string, valid: ReadonlySet<string>): string[] {
  const next: string[] = valid.has(tabId) ? [tabId] : [];
  for (const id of recent) if (id !== tabId && valid.has(id) && !next.includes(id)) next.push(id);
  return next;
}

function updateGroup(
  node: WorkbenchLayoutNode,
  groupId: string,
  updater: (group: WorkbenchGroupNode) => WorkbenchGroupNode
): WorkbenchLayoutNode {
  if (node.type === 'group') return node.id === groupId ? updater(node) : node;
  const first = updateGroup(node.first, groupId, updater);
  const second = updateGroup(node.second, groupId, updater);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function removeGroupNode(node: WorkbenchLayoutNode, groupId: string): WorkbenchLayoutNode | null {
  if (node.type === 'group') return node.id === groupId ? null : node;
  const first = removeGroupNode(node.first, groupId);
  const second = removeGroupNode(node.second, groupId);
  if (!first && !second) return null;
  if (!first) return second;
  if (!second) return first;
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

const createEmptyGroup = (id?: string): WorkbenchGroupNode => ({
  type: 'group', id: id?.trim() || nextId('grp'), tabs: [], activeTabId: null, recentTabIds: [],
});

function createGroupWithTab(rawTab: WorkbenchTab, id?: string): WorkbenchGroupNode {
  const tab = normalizeTab(rawTab);
  return { type: 'group', id: id?.trim() || nextId('grp'), tabs: [tab], activeTabId: tab.id, recentTabIds: [tab.id] };
}

function focusTabInGroup(group: WorkbenchGroupNode, tabId: string): WorkbenchGroupNode {
  const validIds = new Set(group.tabs.map((item) => item.id));
  if (!validIds.has(tabId)) return group;
  const nextRecent = pushRecentTab(group.recentTabIds, tabId, validIds);
  if (group.activeTabId === tabId && group.recentTabIds[0] === tabId && group.recentTabIds.length === nextRecent.length) {
    return group;
  }
  return { ...group, activeTabId: tabId, recentTabIds: nextRecent };
}

function insertTabIntoGroup(
  group: WorkbenchGroupNode,
  rawTab: WorkbenchTab,
  activate: boolean,
  replacePreview: boolean
): WorkbenchGroupNode {
  const tab = normalizeTab(rawTab);
  const previewIdx =
    replacePreview && tab.isPreview && !tab.isPinned
      ? group.tabs.findIndex((item) => item.isPreview && !item.isPinned)
      : -1;

  let tabs: WorkbenchTab[];
  if (previewIdx !== -1) {
    tabs = group.tabs.map((item, idx) => (idx === previewIdx ? tab : item));
  } else if (tab.isPinned) {
    let insertAt = 0;
    while (insertAt < group.tabs.length && group.tabs[insertAt].isPinned) insertAt += 1;
    tabs = [...group.tabs.slice(0, insertAt), tab, ...group.tabs.slice(insertAt)];
  } else {
    tabs = [...group.tabs, tab];
  }

  tabs = partitionTabs(tabs);
  const validIds = new Set(tabs.map((item) => item.id));
  const activeTabId = activate
    ? tab.id
    : group.activeTabId && validIds.has(group.activeTabId) ? group.activeTabId : tab.id;
  const recentTabIds = activate
    ? pushRecentTab(group.recentTabIds, tab.id, validIds)
    : group.recentTabIds.filter((id) => validIds.has(id));
  return { ...group, tabs, activeTabId, recentTabIds };
}

export function createInitialLayout(initialTab?: WorkbenchTab, options?: { groupId?: string }): WorkbenchGroupNode {
  return initialTab ? createGroupWithTab(initialTab, options?.groupId) : createEmptyGroup(options?.groupId);
}

export function findGroup(layout: WorkbenchLayoutNode, groupId: string): WorkbenchGroupNode | null {
  if (layout.type === 'group') return layout.id === groupId ? layout : null;
  return findGroup(layout.first, groupId) ?? findGroup(layout.second, groupId);
}

export function findTabLocation(layout: WorkbenchLayoutNode, tabId: string): TabLocation | null {
  if (layout.type === 'group') {
    const index = layout.tabs.findIndex((tab) => tab.id === tabId);
    return index === -1 ? null : { group: layout, tab: layout.tabs[index], index };
  }
  return findTabLocation(layout.first, tabId) ?? findTabLocation(layout.second, tabId);
}

export function findTabByResourceKey(layout: WorkbenchLayoutNode, resourceKey: string): TabLocation | null {
  if (layout.type === 'group') {
    const index = layout.tabs.findIndex((tab) => tab.resourceKey === resourceKey);
    return index === -1 ? null : { group: layout, tab: layout.tabs[index], index };
  }
  return findTabByResourceKey(layout.first, resourceKey) ?? findTabByResourceKey(layout.second, resourceKey);
}

export const listAllGroups = (layout: WorkbenchLayoutNode): WorkbenchGroupNode[] =>
  layout.type === 'group' ? [layout] : [...listAllGroups(layout.first), ...listAllGroups(layout.second)];

export const listAllTabs = (layout: WorkbenchLayoutNode): WorkbenchTab[] =>
  layout.type === 'group' ? [...layout.tabs] : [...listAllTabs(layout.first), ...listAllTabs(layout.second)];

export function focusTab(layout: WorkbenchLayoutNode, groupId: string, tabId: string): WorkbenchLayoutNode {
  return updateGroup(layout, groupId, (group) => focusTabInGroup(group, tabId));
}

export function openOrFocusTab(
  layout: WorkbenchLayoutNode,
  targetGroupId: string,
  tab: WorkbenchTab,
  opts: OpenOrFocusTabOptions = {}
): OpenOrFocusTabResult {
  const activate = opts.activate ?? true;
  const deduplicate = opts.deduplicate ?? true;
  const replacePreview = opts.replacePreview ?? true;
  const searchScope = opts.searchScope ?? 'all';

  if (deduplicate) {
    const targetGroup = findGroup(layout, targetGroupId);
    const localMatch = targetGroup?.tabs.find((item) => item.resourceKey === tab.resourceKey);
    if (targetGroup && localMatch) {
      const next = activate ? focusTab(layout, targetGroup.id, localMatch.id) : layout;
      return { layout: next, groupId: targetGroup.id, tabId: localMatch.id, reused: true };
    }
    if (searchScope === 'all') {
      const existing = findTabByResourceKey(layout, tab.resourceKey);
      if (existing) {
        const next = activate ? focusTab(layout, existing.group.id, existing.tab.id) : layout;
        return { layout: next, groupId: existing.group.id, tabId: existing.tab.id, reused: true };
      }
    }
  }

  const resolvedGroup = findGroup(layout, targetGroupId) ?? listAllGroups(layout)[0];
  const nextLayout = updateGroup(layout, resolvedGroup.id, (group) =>
    insertTabIntoGroup(group, tab, activate, replacePreview)
  );
  return { layout: nextLayout, groupId: resolvedGroup.id, tabId: tab.id, reused: false };
}

export function closeTab(layout: WorkbenchLayoutNode, groupId: string, tabId: string): WorkbenchLayoutNode {
  const group = findGroup(layout, groupId);
  if (!group) return layout;
  const removeIndex = group.tabs.findIndex((item) => item.id === tabId);
  if (removeIndex === -1) return layout;

  const remaining = group.tabs.filter((item) => item.id !== tabId);
  if (remaining.length === 0) {
    if (layout.type === 'group') return { ...layout, tabs: [], activeTabId: null, recentTabIds: [] };
    return removeGroupNode(layout, groupId) ?? createEmptyGroup(groupId);
  }

  const validIds = new Set(remaining.map((item) => item.id));
  const remainingRecent = group.recentTabIds.filter((id) => validIds.has(id));
  let nextActiveId = group.activeTabId;
  if (!nextActiveId || nextActiveId === tabId || !validIds.has(nextActiveId)) {
    nextActiveId = remainingRecent[0] ?? remaining[Math.min(removeIndex, remaining.length - 1)]?.id ?? remaining[0].id;
  }
  const recentTabIds = pushRecentTab(remainingRecent, nextActiveId, validIds);
  return updateGroup(layout, groupId, (cur) => ({ ...cur, tabs: remaining, activeTabId: nextActiveId, recentTabIds }));
}

function commitRemainingGroupTabs(
  layout: WorkbenchLayoutNode,
  group: WorkbenchGroupNode,
  remaining: WorkbenchTab[]
): WorkbenchLayoutNode {
  if (remaining.length === group.tabs.length) return layout;
  if (remaining.length === 0) {
    if (layout.type === 'group') return { ...layout, tabs: [], activeTabId: null, recentTabIds: [] };
    return removeGroupNode(layout, group.id) ?? createEmptyGroup(group.id);
  }
  const validIds = new Set(remaining.map((item) => item.id));
  const remainingRecent = group.recentTabIds.filter((id) => validIds.has(id));
  const nextActiveId =
    group.activeTabId && validIds.has(group.activeTabId)
      ? group.activeTabId
      : remainingRecent[0] ?? remaining[0].id;
  const recentTabIds = pushRecentTab(remainingRecent, nextActiveId, validIds);
  return updateGroup(layout, group.id, (cur) => ({
    ...cur,
    tabs: remaining,
    activeTabId: nextActiveId,
    recentTabIds,
  }));
}

export function closeOtherTabs(
  layout: WorkbenchLayoutNode,
  groupId: string,
  keepTabId: string
): WorkbenchLayoutNode {
  const group = findGroup(layout, groupId);
  if (!group || !group.tabs.some((item) => item.id === keepTabId)) return layout;
  const remaining = group.tabs.filter((item) => item.id === keepTabId || Boolean(item.isPinned));
  return commitRemainingGroupTabs(layout, group, remaining);
}

export function closeTabsToSide(
  layout: WorkbenchLayoutNode,
  groupId: string,
  anchorTabId: string,
  side: 'left' | 'right'
): WorkbenchLayoutNode {
  const group = findGroup(layout, groupId);
  if (!group) return layout;
  const anchorIndex = group.tabs.findIndex((item) => item.id === anchorTabId);
  if (anchorIndex === -1) return layout;
  const remaining = group.tabs.filter((item, idx) => {
    if (item.isPinned) return true;
    return side === 'left' ? idx >= anchorIndex : idx <= anchorIndex;
  });
  return commitRemainingGroupTabs(layout, group, remaining);
}

export function closeAllTabsInGroup(
  layout: WorkbenchLayoutNode,
  groupId: string
): WorkbenchLayoutNode {
  const group = findGroup(layout, groupId);
  if (!group || group.tabs.length === 0) return layout;
  const remaining = group.tabs.filter((item) => Boolean(item.isPinned));
  return commitRemainingGroupTabs(layout, group, remaining);
}

export function closeGroup(layout: WorkbenchLayoutNode, groupId: string): WorkbenchLayoutNode {
  if (layout.type === 'group') {
    return layout.id === groupId ? { ...layout, tabs: [], activeTabId: null, recentTabIds: [] } : layout;
  }
  return removeGroupNode(layout, groupId) ?? layout;
}

export function splitGroup(
  layout: WorkbenchLayoutNode,
  groupId: string,
  direction: WorkbenchSplitDirection,
  newTab?: WorkbenchTab,
  position: WorkbenchSplitPosition = 'after',
  newGroupId?: string
): SplitGroupResult | null {
  if (!findGroup(layout, groupId)) return null;
  const created = newTab ? createGroupWithTab(newTab, newGroupId) : createEmptyGroup(newGroupId);

  const walk = (node: WorkbenchLayoutNode): WorkbenchLayoutNode => {
    if (node.type === 'group') {
      if (node.id !== groupId) return node;
      return {
        type: 'split', id: nextId('spl'), direction, ratio: DEFAULT_SPLIT_RATIO,
        first: position === 'before' ? created : node,
        second: position === 'before' ? node : created,
      };
    }
    const first = walk(node.first);
    const second = walk(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  return { layout: walk(layout), newGroupId: created.id };
}

export function moveTabToZone(
  layout: WorkbenchLayoutNode,
  fromGroupId: string,
  tabId: string,
  toGroupId: string,
  zone: WorkbenchDropZone
): MoveTabResult | null {
  const fromGroup = findGroup(layout, fromGroupId);
  const toGroup = findGroup(layout, toGroupId);
  const movingTab = fromGroup?.tabs.find((item) => item.id === tabId);
  if (!fromGroup || !toGroup || !movingTab) return null;

  if (fromGroupId === toGroupId) {
    if (zone === 'center') {
      return { layout: focusTab(layout, fromGroupId, tabId), activeGroupId: fromGroupId, activeTabId: tabId };
    }
    if (fromGroup.tabs.length < 2) {
      return { layout, activeGroupId: fromGroupId, activeTabId: tabId };
    }
  }

  const withoutSource = closeTab(layout, fromGroupId, tabId);
  if (zone === 'center') {
    const nextLayout = updateGroup(withoutSource, toGroupId, (group) =>
      insertTabIntoGroup(group, movingTab, true, false)
    );
    return { layout: nextLayout, activeGroupId: toGroupId, activeTabId: tabId };
  }

  const direction: WorkbenchSplitDirection = zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical';
  const position: WorkbenchSplitPosition = zone === 'left' || zone === 'top' ? 'before' : 'after';
  const split = splitGroup(withoutSource, toGroupId, direction, movingTab, position);
  return split ? { layout: split.layout, activeGroupId: split.newGroupId, activeTabId: movingTab.id } : null;
}

export function reorderTabInGroup(
  layout: WorkbenchLayoutNode,
  groupId: string,
  fromIndex: number,
  toIndex: number
): WorkbenchLayoutNode {
  return updateGroup(layout, groupId, (group) => {
    const count = group.tabs.length;
    if (count < 2 || fromIndex < 0 || fromIndex >= count || toIndex < 0 || toIndex >= count || fromIndex === toIndex) {
      return group;
    }
    const movingTab = group.tabs[fromIndex];
    const pinnedCount = group.tabs.filter((item) => item.isPinned).length;
    const min = movingTab.isPinned ? 0 : pinnedCount;
    const max = movingTab.isPinned ? pinnedCount - 1 : count - 1;
    const target = Math.max(min, Math.min(max, toIndex));
    if (target === fromIndex) return group;
    const tabs = [...group.tabs];
    const [removed] = tabs.splice(fromIndex, 1);
    tabs.splice(target, 0, removed);
    return { ...group, tabs };
  });
}

export function togglePinTab(layout: WorkbenchLayoutNode, groupId: string, tabId: string): WorkbenchLayoutNode {
  return updateGroup(layout, groupId, (group) => {
    if (!group.tabs.some((item) => item.id === tabId)) return group;
    const updated = group.tabs.map((item) => {
      if (item.id !== tabId) return item;
      const isPinned = !item.isPinned;
      return { ...item, isPinned, isPreview: isPinned ? false : item.isPreview };
    });
    return { ...group, tabs: partitionTabs(updated) };
  });
}

export function promotePreviewTab(layout: WorkbenchLayoutNode, groupId: string, tabId: string): WorkbenchLayoutNode {
  return updateGroup(layout, groupId, (group) => {
    if (!group.tabs.some((item) => item.id === tabId && item.isPreview)) return group;
    return { ...group, tabs: group.tabs.map((item) => (item.id === tabId ? { ...item, isPreview: false } : item)) };
  });
}

export function setSplitRatio(layout: WorkbenchLayoutNode, splitId: string, ratio: number): WorkbenchLayoutNode {
  if (!Number.isFinite(ratio)) return layout;
  const clamped = clampSplitRatio(ratio);
  const walk = (node: WorkbenchLayoutNode): WorkbenchLayoutNode => {
    if (node.type === 'group') return node;
    if (node.id === splitId) return node.ratio === clamped ? node : { ...node, ratio: clamped };
    const first = walk(node.first);
    const second = walk(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  return walk(layout);
}

export function equalizeSplits(layout: WorkbenchLayoutNode): WorkbenchLayoutNode {
  if (layout.type === 'group') return layout;
  const first = equalizeSplits(layout.first);
  const second = equalizeSplits(layout.second);
  if (layout.ratio === DEFAULT_SPLIT_RATIO && first === layout.first && second === layout.second) return layout;
  return { ...layout, ratio: DEFAULT_SPLIT_RATIO, first, second };
}

function sanitizeTab(raw: unknown, seenTabIds: Set<string>): WorkbenchTab | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id.trim() || seenTabIds.has(c.id)) return null;
  if (typeof c.kind !== 'string' || !VALID_TAB_KINDS.has(c.kind)) return null;
  if (typeof c.title !== 'string' || typeof c.resourceKey !== 'string' || !c.resourceKey.trim()) return null;

  seenTabIds.add(c.id);
  const tab: WorkbenchTab = { id: c.id, kind: c.kind as WorkbenchTabKind, title: c.title, resourceKey: c.resourceKey };
  if (typeof c.subtitle === 'string') tab.subtitle = c.subtitle;
  if (typeof c.workspaceId === 'string') tab.workspaceId = c.workspaceId;
  if (typeof c.iconKey === 'string') tab.iconKey = c.iconKey;
  if (typeof c.isPinned === 'boolean') tab.isPinned = c.isPinned;
  if (typeof c.isPreview === 'boolean') tab.isPreview = tab.isPinned ? false : c.isPreview;
  if (typeof c.isDirty === 'boolean') tab.isDirty = c.isDirty;
  if (c.metadata && typeof c.metadata === 'object' && !Array.isArray(c.metadata)) {
    tab.metadata = { ...(c.metadata as Record<string, unknown>) };
  }
  return tab;
}

function sanitizeNode(
  raw: unknown,
  seenGroupIds: Set<string>,
  seenSplitIds: Set<string>,
  seenTabIds: Set<string>
): WorkbenchLayoutNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;

  if (c.type === 'group') {
    if (typeof c.id !== 'string' || !c.id.trim() || seenGroupIds.has(c.id) || !Array.isArray(c.tabs)) return null;
    seenGroupIds.add(c.id);
    const tabs: WorkbenchTab[] = [];
    for (const rawTab of c.tabs) {
      const clean = sanitizeTab(rawTab, seenTabIds);
      if (clean) tabs.push(clean);
    }
    const ordered = partitionTabs(tabs);
    const validIds = new Set(ordered.map((item) => item.id));
    const recent: string[] = [];
    if (Array.isArray(c.recentTabIds)) {
      for (const id of c.recentTabIds) if (typeof id === 'string' && validIds.has(id) && !recent.includes(id)) recent.push(id);
    }
    for (const tab of ordered) if (!recent.includes(tab.id)) recent.push(tab.id);
    const rawActive = typeof c.activeTabId === 'string' ? c.activeTabId : null;
    const activeTabId = ordered.length === 0 ? null : rawActive && validIds.has(rawActive) ? rawActive : recent[0];
    return {
      type: 'group', id: c.id, tabs: ordered, activeTabId,
      recentTabIds: ordered.length === 0 ? [] : pushRecentTab(recent, activeTabId!, validIds),
    };
  }

  if (c.type === 'split') {
    if (typeof c.id !== 'string' || !c.id.trim() || seenSplitIds.has(c.id)) return null;
    if (c.direction !== 'horizontal' && c.direction !== 'vertical') return null;
    if (typeof c.ratio !== 'number' || !Number.isFinite(c.ratio)) return null;
    seenSplitIds.add(c.id);
    const first = sanitizeNode(c.first, seenGroupIds, seenSplitIds, seenTabIds);
    const second = sanitizeNode(c.second, seenGroupIds, seenSplitIds, seenTabIds);
    if (!first && !second) return null;
    if (!first) return second;
    if (!second) return first;
    return { type: 'split', id: c.id, direction: c.direction, ratio: clampSplitRatio(c.ratio), first, second };
  }
  return null;
}

export function serializeWorkbenchState(state: WorkbenchState): string {
  return JSON.stringify({ ...state, schemaVersion: WORKBENCH_SCHEMA_VERSION });
}

export function deserializeWorkbenchState(raw: string): WorkbenchState | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const c = parsed as Record<string, unknown>;
  if (c.schemaVersion !== WORKBENCH_SCHEMA_VERSION) return null;

  const layout = sanitizeNode(c.layout, new Set(), new Set(), new Set());
  if (!layout) return null;
  const groups = listAllGroups(layout);
  if (groups.length === 0) return null;

  const activeGroupId =
    typeof c.activeGroupId === 'string' && findGroup(layout, c.activeGroupId) ? c.activeGroupId : groups[0].id;
  const maximizedGroupId =
    typeof c.maximizedGroupId === 'string' && groups.length > 1 && findGroup(layout, c.maximizedGroupId)
      ? c.maximizedGroupId
      : null;
  const revision = typeof c.revision === 'number' && Number.isFinite(c.revision) && c.revision >= 0 ? Math.floor(c.revision) : 0;

  const state: WorkbenchState = { schemaVersion: WORKBENCH_SCHEMA_VERSION, layout, activeGroupId, maximizedGroupId, revision };
  if (typeof c.workspaceId === 'string' && c.workspaceId.trim()) state.workspaceId = c.workspaceId;
  return state;
}
