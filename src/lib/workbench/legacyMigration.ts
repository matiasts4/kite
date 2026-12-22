import type { PaneAxis, PaneNode, WorkspaceLayout } from '../../components/code/types';
import type { ThreadSplitAxis, ThreadSplitNode } from '../../components/views/chat/threadSplitTree';
import { clampSplitRatio, createInitialLayout, findGroup, listAllGroups } from './layoutTree';
import {
  WORKBENCH_SCHEMA_VERSION,
  type WorkbenchGroupNode,
  type WorkbenchLayoutNode,
  type WorkbenchSplitDirection,
  type WorkbenchState,
  type WorkbenchTab,
} from './types';

export interface LegacyThreadMigrationOptions {
  workspaceId?: string;
  threadTitles?: Readonly<Record<string, string>>;
  groupIdPrefix?: string;
  splitIdPrefix?: string;
}

export interface LegacyCodeMigrationOptions {
  workspaceId?: string;
  groupIdPrefix?: string;
  splitIdPrefix?: string;
}

interface MigrationContext {
  workspaceId?: string;
  groupIdPrefix: string;
  splitIdPrefix: string;
  seenGroupIds: Set<string>;
  seenSplitIds: Set<string>;
  seenTabIds: Set<string>;
  counter: number;
}

function createContext(opts?: { workspaceId?: string; groupIdPrefix?: string; splitIdPrefix?: string }): MigrationContext {
  return {
    workspaceId: opts?.workspaceId?.trim() || undefined,
    groupIdPrefix: opts?.groupIdPrefix?.trim() || 'migrated-grp',
    splitIdPrefix: opts?.splitIdPrefix?.trim() || 'migrated-spl',
    seenGroupIds: new Set<string>(),
    seenSplitIds: new Set<string>(),
    seenTabIds: new Set<string>(),
    counter: 0,
  };
}

function claimUniqueId(preferred: string | undefined, fallbackPrefix: string, seen: Set<string>, ctx: MigrationContext): string {
  const base = preferred?.trim() || `${fallbackPrefix}-${++ctx.counter}`;
  let candidate = base;
  let suffix = 2;
  while (seen.has(candidate)) candidate = `${base}-${suffix++}`;
  seen.add(candidate);
  return candidate;
}

/**
 * Inverts legacy divider-axis semantics to CSS flex-direction semantics:
 * - `'vertical'` divider (left | right) -> `'horizontal'` (flex row)
 * - `'horizontal'` divider (top / bottom) -> `'vertical'` (flex column)
 */
export function flipLegacyAxis(axis: PaneAxis | ThreadSplitAxis): WorkbenchSplitDirection {
  return axis === 'vertical' ? 'horizontal' : 'vertical';
}

function normalizePositiveRatios(rawRatios: readonly number[] | undefined, count: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [1];
  const fallback = 1 / count;
  const sanitized = Array.from({ length: count }, (_, idx) => {
    const val = rawRatios?.[idx];
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
  });
  const sum = sanitized.reduce((acc, val) => acc + val, 0);
  return sum > 0 ? sanitized.map((val) => val / sum) : Array.from({ length: count }, () => fallback);
}

function foldChildrenIntoBinarySplits(
  children: readonly WorkbenchLayoutNode[],
  ratios: readonly number[],
  direction: WorkbenchSplitDirection,
  preferredSplitId: string | undefined,
  ctx: MigrationContext,
): WorkbenchLayoutNode {
  if (children.length === 1) return children[0];
  const normalized = normalizePositiveRatios(ratios, children.length);
  const mid = Math.floor(children.length / 2);
  const leftRatios = normalized.slice(0, mid);
  const rightRatios = normalized.slice(mid);
  const leftSum = leftRatios.reduce((acc, val) => acc + val, 0);
  const totalSum = leftSum + rightRatios.reduce((acc, val) => acc + val, 0);
  const ratio = clampSplitRatio(totalSum > 0 ? leftSum / totalSum : 0.5);

  return {
    type: 'split',
    id: claimUniqueId(preferredSplitId, ctx.splitIdPrefix, ctx.seenSplitIds, ctx),
    direction,
    ratio,
    first: foldChildrenIntoBinarySplits(children.slice(0, mid), leftRatios, direction, undefined, ctx),
    second: foldChildrenIntoBinarySplits(children.slice(mid), rightRatios, direction, undefined, ctx),
  };
}

const makeGroupNode = (groupId: string, tab?: WorkbenchTab): WorkbenchGroupNode =>
  createInitialLayout(tab, { groupId });

function makeThreadTab(
  threadId: string,
  legacyLeafId: string,
  ctx: MigrationContext,
  title?: string,
): WorkbenchTab {
  const tab: WorkbenchTab = {
    id: claimUniqueId(`tab-thread-${threadId}`, 'tab-thread', ctx.seenTabIds, ctx),
    kind: 'thread',
    title: title?.trim() || 'Thread',
    resourceKey: `thread:${threadId}`,
    iconKey: 'thread',
    metadata: { threadId, legacyLeafId },
  };
  if (ctx.workspaceId) tab.workspaceId = ctx.workspaceId;
  return tab;
}

function convertChildren<T>(
  axis: PaneAxis | ThreadSplitAxis,
  id: string,
  children: readonly T[],
  ratios: readonly number[],
  ctx: MigrationContext,
  convertChild: (child: T) => WorkbenchLayoutNode | null,
): WorkbenchLayoutNode | null {
  const converted: WorkbenchLayoutNode[] = [];
  const keptRatios: number[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const child = convertChild(children[i]);
    if (!child) continue;
    converted.push(child);
    const raw = ratios[i];
    keptRatios.push(typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 1);
  }
  if (converted.length === 0) return null;
  return foldChildrenIntoBinarySplits(converted, keptRatios, flipLegacyAxis(axis), id, ctx);
}

function convertThreadSplitNode(
  node: ThreadSplitNode,
  ctx: MigrationContext,
  threadTitles?: Readonly<Record<string, string>>,
): WorkbenchLayoutNode | null {
  if (node.type === 'leaf') {
    const groupId = claimUniqueId(node.id, ctx.groupIdPrefix, ctx.seenGroupIds, ctx);
    if (!node.threadId) return makeGroupNode(groupId);
    return makeGroupNode(groupId, makeThreadTab(node.threadId, node.id, ctx, threadTitles?.[node.threadId]));
  }
  return convertChildren(node.axis, node.id, node.children, node.ratios, ctx, (child) =>
    convertThreadSplitNode(child, ctx, threadTitles),
  );
}

function convertCodePaneNode(node: PaneNode, ctx: MigrationContext): WorkbenchLayoutNode | null {
  if (node.type === 'leaf') {
    const groupId = claimUniqueId(node.id, ctx.groupIdPrefix, ctx.seenGroupIds, ctx);
    if (node.occupant.kind === 'thread') {
      return makeGroupNode(groupId, makeThreadTab(node.occupant.threadId, node.id, ctx, node.occupant.title));
    }
    const { sessionId, label, engine, runtime } = node.occupant;
    const title = label?.trim() || runtime?.workTitle?.trim() || runtime?.displayName?.trim() || 'Terminal';
    const metadata: Record<string, unknown> = { sessionId, legacyLeafId: node.id };
    if (engine) metadata.engine = engine;
    if (runtime) metadata.runtime = runtime;
    const tab: WorkbenchTab = {
      id: claimUniqueId(`tab-terminal-${sessionId}`, 'tab-terminal', ctx.seenTabIds, ctx),
      kind: 'terminal',
      title,
      resourceKey: `terminal:${sessionId}`,
      iconKey: 'terminal',
      metadata,
    };
    if (ctx.workspaceId) tab.workspaceId = ctx.workspaceId;
    return makeGroupNode(groupId, tab);
  }
  return convertChildren(node.axis, node.id, node.children, node.ratios, ctx, (child) =>
    convertCodePaneNode(child, ctx),
  );
}

/** Pure non-destructive converter from legacy `ThreadSplitNode` to `WorkbenchLayoutNode`. */
export function migrateLegacyThreadSplitTree(
  root: ThreadSplitNode | null | undefined,
  options?: LegacyThreadMigrationOptions,
): WorkbenchLayoutNode {
  const ctx = createContext(options);
  return (
    (root && convertThreadSplitNode(root, ctx, options?.threadTitles)) ||
    makeGroupNode(claimUniqueId(undefined, ctx.groupIdPrefix, ctx.seenGroupIds, ctx))
  );
}

/** Pure non-destructive converter from legacy `CodeWorkspace` `PaneNode` to `WorkbenchLayoutNode`. */
export function migrateLegacyCodePaneTree(
  root: PaneNode | null | undefined,
  options?: LegacyCodeMigrationOptions,
): WorkbenchLayoutNode {
  const ctx = createContext(options);
  return (
    (root && convertCodePaneNode(root, ctx)) ||
    makeGroupNode(claimUniqueId(undefined, ctx.groupIdPrefix, ctx.seenGroupIds, ctx))
  );
}

/** Converts a legacy `WorkspaceLayout` snapshot into a `WorkbenchState` for its active tab. */
export function migrateLegacyCodeWorkspaceLayout(legacy: WorkspaceLayout): WorkbenchState {
  const activeTab = legacy.tabs.find((tab) => tab.id === legacy.activeTabId) ?? legacy.tabs[0] ?? null;
  const layout = migrateLegacyCodePaneTree(activeTab?.root, { workspaceId: legacy.workspaceId });
  const groups = listAllGroups(layout);
  const activeGroupId =
    activeTab?.focusedLeafId && findGroup(layout, activeTab.focusedLeafId)
      ? activeTab.focusedLeafId
      : groups[0].id;
  const maximizedGroupId =
    legacy.fullscreenLeafId && groups.length > 1 && findGroup(layout, legacy.fullscreenLeafId)
      ? legacy.fullscreenLeafId
      : null;

  return {
    schemaVersion: WORKBENCH_SCHEMA_VERSION,
    layout,
    activeGroupId,
    maximizedGroupId,
    workspaceId: legacy.workspaceId,
    revision: 0,
  };
}
