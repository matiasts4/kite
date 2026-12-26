import type { Workspace } from '../../../types';
import { effectiveSidebarThreadStatus, type ChatThreadSummary, type MenuItem } from '../types';
import type { ThreadStatusFilter } from '../SidebarQuickNav';
import { sidebarNavigationMessages } from '../../../lib/i18n/messages/sidebarNavigation';
import {
  isFailedThread,
  isWorkingThreadStatus,
  parentThreadRollupStatus,
  shelfFor,
  sortThreadsForRoster,
  type ParentThreadRollup,
  type RosterChildCandidate,
  type Shelf,
  type ShelfAction,
  type ShelfThread,
} from '../../views/chat/threadInteraction';
import {
  matchesThreadSearch,
  normalizeThreadSearchText,
  type ThreadContentSearchMatch,
} from '../../../lib/ipc/chat';
import {
  threadOrderBucketKey,
  type ThreadOrderBucketMap,
} from '../threadOrderPrefs';
import type { RemoteNodeCacheEntry } from '../../../lib/remote/remoteNodeStore';
import {
  buildRemoteThreadKey,
  matchRemoteWorkspaceToLocal,
} from '../../../lib/remote/workspaceMatcher';
import type {
  RemoteNodeInfo,
  RemoteThreadSummary,
  RemoteWorkspaceInfo,
} from '../../../lib/ipc/remote';
import { Columns2, FolderPlus, RefreshIcon, Rows2 } from './threadRosterMenuIcons';

export type SidebarMessageKey = keyof typeof sidebarNavigationMessages.en;

export const THREAD_STATUS_FILTERS: ReadonlyArray<{
  id: ThreadStatusFilter;
  labelKey: SidebarMessageKey;
}> = [
  { id: 'all', labelKey: 'allThreadsFilter' },
  { id: 'active', labelKey: 'activeFilter' },
  { id: 'needsYou', labelKey: 'needsYou' },
];

export const MAX_COLLAPSED_WORKSPACE_THREADS = 6;

export interface RemoteThreadRosterMeta {
  nodeId: string;
  nodeName: string;
  hostOs: string | null;
  remoteWorkspaceId?: string;
  remoteWorkspaceName?: string;
  threadId: string;
  entry: RemoteRosterEntry;
}

export type RosterThread = ChatThreadSummary & {
  sideChat?: boolean;
  snoozedUntil?: number | null;
  model?: string | null;
  diffstat?: { added?: number; removed?: number; files?: number } | null;
  branch?: string | null;
  remoteHost?: RemoteThreadRosterMeta;
};

export interface RemoteRosterEntry {
  node: RemoteNodeInfo;
  entry: RemoteNodeCacheEntry;
  summary: RemoteThreadSummary;
  remoteWorkspace?: RemoteWorkspaceInfo;
  isRunning: boolean;
  hasPendingApproval: boolean;
}

export interface RemoteOnlyProjectBucket {
  key: string;
  node: RemoteNodeInfo;
  remoteWorkspace?: RemoteWorkspaceInfo;
  displayName: string;
  hostOs: string | null;
  threads: RemoteRosterEntry[];
}

export function getStatusDotClass(status?: string, unread?: boolean): string {
  if (status === 'running') {
    return 'chat-thread-row__dot chat-thread-row__dot--running';
  }
  if (status === 'waiting') {
    return 'chat-thread-row__dot chat-thread-row__dot--waiting';
  }
  if (isFailedThread({ status })) {
    return 'chat-thread-row__dot chat-thread-row__dot--failed';
  }
  if (unread) {
    return 'chat-thread-row__dot chat-thread-row__dot--unread';
  }
  return 'chat-thread-row__dot chat-thread-row__dot--settled';
}

export function isThreadSettled(thread: ChatThreadSummary): boolean {
  if (thread.unread) return false;
  if (thread.isSettled !== undefined) return thread.isSettled;
  const status = effectiveSidebarThreadStatus(thread);
  const isBusy =
    status === 'running' || status === 'waiting' || status === 'error';
  return !isBusy;
}

export function isPinnedThread(thread: RosterThread): boolean {
  return Boolean(thread.isPinned || thread.pinned);
}

export function asShelfThread(thread: RosterThread, now: number): ShelfThread {
  const snoozed = typeof thread.snoozedUntil === 'number' && thread.snoozedUntil > now;
  const status = effectiveSidebarThreadStatus(thread);
  return {
    id: thread.id,
    pinned: isPinnedThread(thread),
    status,
    snoozedUntil: thread.snoozedUntil ?? null,
    settled:
      snoozed || status === 'running' || status === 'waiting'
        ? false
        : isThreadSettled(thread),
  };
}

export function rosterShelf(thread: RosterThread, now: number): Shelf {
  return shelfFor(asShelfThread(thread, now), now);
}

export function getTrailingModifier(status?: string): string {
  if (status === 'running') return ' chat-thread-row__trailing--running';
  if (status === 'waiting') return ' chat-thread-row__trailing--waiting';
  if (isFailedThread({ status })) return ' chat-thread-row__trailing--failed';
  return '';
}

export function extractWorktreeLabel(worktreePath: string): string {
  const clean = worktreePath.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

export function resolveThreadBranchBadge(
  thread: RosterThread,
  spaceBranch?: string | null,
): { label: string; title: string } | null {
  const threadBranch = thread.branch?.trim() || null;
  const normalizedSpaceBranch = spaceBranch?.trim() || null;
  const wtPath = thread.worktreePath?.trim() || null;

  if (threadBranch && threadBranch !== normalizedSpaceBranch) {
    return {
      label: threadBranch,
      title: wtPath ? `${threadBranch} · ${wtPath}` : threadBranch,
    };
  }
  if (wtPath) {
    const wtLabel = extractWorktreeLabel(wtPath);
    if (wtLabel && wtLabel !== normalizedSpaceBranch) {
      return { label: wtLabel, title: wtPath };
    }
  }
  return null;
}

export function withActiveChildrenStatus(
  thread: RosterThread,
  activeChildrenByParent: Map<string, RosterChildCandidate[]>,
): RosterThread {
  const displayStatus = effectiveSidebarThreadStatus(thread);
  const activeChildren = activeChildrenByParent.get(thread.id) ?? [];
  if (activeChildren.length === 0) {
    return displayStatus === thread.status ? thread : { ...thread, status: displayStatus };
  }
  const rollup = parentThreadRollupStatus({ ...thread, status: displayStatus }, activeChildren);
  return {
    ...thread,
    status: (rollup.effectiveStatus as RosterThread['status']) ?? displayStatus,
    isSettled: false,
  };
}

export function formatLocalizedRollupBadge(
  rollup: ParentThreadRollup,
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string,
): string | null {
  if (!rollup.rollupBadge) return null;
  if (rollup.hasApproval) {
    return rollup.attentionCount > 1
      ? t('manyNeedApproval', { count: rollup.attentionCount })
      : t('childAttentionApproval');
  }
  if (rollup.hasInput) return t('childAttentionInput');
  if (rollup.hasBlocked) return t('manyBlocked', { count: rollup.attentionCount });
  return rollup.runningCount === 1
    ? t('oneSubagent')
    : t('manySubagents', { count: rollup.runningCount });
}

export function formatUndoActionLabel(
  action: ShelfAction,
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string,
): string {
  switch (action) {
    case 'Archive':
      return t('undoActionArchive');
    case 'Pin':
      return t('undoActionPin');
    case 'Unpin':
      return t('undoActionUnpin');
    case 'Settle':
      return t('undoActionSettle');
    case 'Snooze':
      return t('undoActionSnooze');
    case 'draft-discard':
      return t('undoActionDraftDiscard');
  }
}

export function groupRemoteThreadsForRoster(params: {
  remoteNodeEntries: Array<{ node: RemoteNodeInfo; entry: RemoteNodeCacheEntry }>;
  localCandidates: Array<{
    id: string;
    displayName: string;
    path: string;
    gitRemote: string | null;
  }>;
  effectiveStatusFilter: ThreadStatusFilter;
  query: string;
}): {
  remoteThreadsByLocalWorkspace: Map<string, RemoteRosterEntry[]>;
  remoteOnlyProjects: RemoteOnlyProjectBucket[];
} {
  const { remoteNodeEntries, localCandidates, effectiveStatusFilter, query } = params;
  const byLocal = new Map<string, RemoteRosterEntry[]>();
  const remoteOnlyMap = new Map<string, RemoteOnlyProjectBucket>();

  for (const { node, entry } of remoteNodeEntries) {
    const wsMap = new Map<string, RemoteWorkspaceInfo>();
    for (const rws of entry.workspaces) {
      if (rws?.id) wsMap.set(rws.id, rws);
    }

    const liveRunIds = new Set<string>();
    for (const run of entry.liveRuns) {
      if (run?.threadId && (run.status === undefined || run.status === 'running')) {
        liveRunIds.add(run.threadId);
      }
    }
    const pendingApprovalIds = new Set<string>();
    for (const pending of entry.pendingApprovals) {
      if (pending?.threadId) pendingApprovalIds.add(pending.threadId);
    }

    const hostOs = entry.hostProfile?.os || node.hostProfile?.os || null;

    for (const summary of entry.threads) {
      const isRunning = liveRunIds.has(summary.id) || summary.status === 'running';
      const hasPendingApproval = Boolean(
        summary.pendingApproval || pendingApprovalIds.has(summary.id),
      );

      if (effectiveStatusFilter === 'active') {
        const isActive =
          isRunning ||
          summary.status === 'waiting' ||
          hasPendingApproval ||
          summary.status === 'error';
        if (!isActive) continue;
      } else if (effectiveStatusFilter === 'needsYou') {
        if (summary.status !== 'waiting' && !hasPendingApproval) continue;
      }

      const remoteWs = summary.workspaceId ? wsMap.get(summary.workspaceId) : undefined;
      const projectDisplayName =
        (remoteWs?.displayName || remoteWs?.name || node.name).trim() || node.name;

      if (query) {
        const titleNorm = normalizeThreadSearchText(summary.title || '');
        const nodeNorm = normalizeThreadSearchText(node.name || '');
        const projectNorm = normalizeThreadSearchText(projectDisplayName);
        if (
          !titleNorm.includes(query) &&
          !nodeNorm.includes(query) &&
          !projectNorm.includes(query)
        ) {
          continue;
        }
      }

      const candidateWs: RemoteWorkspaceInfo | null =
        remoteWs ?? (summary.workspaceId ? { id: summary.workspaceId, name: summary.workspaceId } : null);

      const match = candidateWs
        ? matchRemoteWorkspaceToLocal(candidateWs, localCandidates)
        : { localWorkspaceId: null, matchKind: 'unmatched' as const, virtualKey: 'unassigned' };

      const item: RemoteRosterEntry = {
        node,
        entry,
        summary,
        remoteWorkspace: remoteWs,
        isRunning,
        hasPendingApproval,
      };

      if (match.localWorkspaceId) {
        const bucket = byLocal.get(match.localWorkspaceId) ?? [];
        bucket.push(item);
        byLocal.set(match.localWorkspaceId, bucket);
      } else {
        const bucketKey = `${node.id}:${remoteWs?.id ?? 'unassigned'}`;
        let bucket = remoteOnlyMap.get(bucketKey);
        if (!bucket) {
          bucket = {
            key: bucketKey,
            node,
            remoteWorkspace: remoteWs,
            displayName: projectDisplayName,
            hostOs,
            threads: [],
          };
          remoteOnlyMap.set(bucketKey, bucket);
        }
        bucket.threads.push(item);
      }
    }
  }

  const sortByRecency = (a: RemoteRosterEntry, b: RemoteRosterEntry) =>
    (b.summary.updatedAtUnixMs ?? 0) - (a.summary.updatedAtUnixMs ?? 0);

  for (const list of byLocal.values()) list.sort(sortByRecency);
  const onlyProjects = Array.from(remoteOnlyMap.values());
  for (const proj of onlyProjects) proj.threads.sort(sortByRecency);

  return {
    remoteThreadsByLocalWorkspace: byLocal,
    remoteOnlyProjects: onlyProjects,
  };
}

export function formatRemoteHostTooltip(nodeName: string, hostOs?: string | null): string {
  const cleanName = nodeName.trim();
  const cleanOs = hostOs?.trim() || null;
  return cleanOs ? `${cleanName} · ${cleanOs}` : cleanName;
}

export function remoteRosterEntryToTriageThread(
  item: RemoteRosterEntry,
  localWorkspaceId: string | null,
  untitledLabel: string,
): RosterThread {
  const { node, entry, summary, remoteWorkspace, isRunning, hasPendingApproval } = item;
  const hostOs = entry.hostProfile?.os || node.hostProfile?.os || null;
  const effectiveStatus: RosterThread['status'] = isRunning
    ? 'running'
    : hasPendingApproval
      ? 'waiting'
      : summary.status === 'running' ||
          summary.status === 'waiting' ||
          summary.status === 'error'
        ? summary.status
        : 'idle';
  const isSettled =
    !isRunning &&
    !hasPendingApproval &&
    effectiveStatus !== 'waiting' &&
    effectiveStatus !== 'error' &&
    !summary.unread;
  const remoteWorkspaceName =
    (remoteWorkspace?.displayName || remoteWorkspace?.name || '').trim() || undefined;

  return {
    id: buildRemoteThreadKey(node.id, summary.id),
    title: summary.title?.trim() || untitledLabel,
    workspaceId: localWorkspaceId ?? null,
    provider: summary.provider || 'antigravity',
    status: effectiveStatus,
    unread: Boolean(summary.unread),
    isSettled,
    updatedAtUnixMs: summary.updatedAtUnixMs ?? 0,
    pendingApproval: hasPendingApproval ? { kind: 'remote' } : null,
    remoteHost: {
      nodeId: node.id,
      nodeName: node.name,
      hostOs,
      remoteWorkspaceId: summary.workspaceId,
      remoteWorkspaceName,
      threadId: summary.id,
      entry: item,
    },
  };
}

export function groupLocalRosterThreads(params: {
  listedThreads: RosterThread[];
  workspaces: Workspace[];
  query: string;
  trimmedSearchQuery: string;
  contentMatchesByThreadId: Record<string, ThreadContentSearchMatch>;
  effectiveStatusFilter: ThreadStatusFilter;
  activeChildrenByParent: Map<string, RosterChildCandidate[]>;
  threadManualOrderMap: ThreadOrderBucketMap;
  workingAnchorMap: Map<string, number>;
}): {
  pinnedThreads: RosterThread[];
  snoozedThreads: RosterThread[];
  activeOtherThreads: RosterThread[];
  settledOtherThreads: RosterThread[];
  workspaceThreadsById: Map<string, RosterThread[]>;
  fullBucketsByKey: Map<string, RosterThread[]>;
  totalVisibleCount: number;
} {
  const {
    listedThreads,
    workspaces,
    query,
    trimmedSearchQuery,
    contentMatchesByThreadId,
    effectiveStatusFilter,
    activeChildrenByParent,
    threadManualOrderMap,
    workingAnchorMap,
  } = params;
  const now = Date.now();
  const effectiveOf = (thread: RosterThread) =>
    withActiveChildrenStatus(thread, activeChildrenByParent);

  const matchesStatusFilter = (thread: RosterThread): boolean => {
    if (effectiveStatusFilter === 'all') return true;
    const eff = effectiveOf(thread);
    if (effectiveStatusFilter === 'active') {
      return (
        eff.status === 'running' ||
        eff.status === 'waiting' ||
        !isThreadSettled(eff) ||
        Boolean(thread.pendingApproval || thread.pendingUserInput)
      );
    }
    return Boolean(
      thread.pendingApproval || thread.pendingUserInput || eff.status === 'waiting',
    );
  };

  const visibleThreads = listedThreads.filter(
    (thread) =>
      (!query ||
        matchesThreadSearch(thread, trimmedSearchQuery) ||
        Boolean(contentMatchesByThreadId[thread.id])) &&
      matchesStatusFilter(thread),
  );
  const shelfOf = (thread: RosterThread) => rosterShelf(effectiveOf(thread), now);
  const isWorking = (thread: RosterThread) =>
    isWorkingThreadStatus(effectiveOf(thread).status);

  const nextWorkingIds = new Set<string>();
  for (const thread of visibleThreads) {
    if (isWorking(thread) && thread.lastTurnAtUnixMs == null) {
      nextWorkingIds.add(thread.id);
      if (!workingAnchorMap.has(thread.id)) {
        workingAnchorMap.set(
          thread.id,
          thread.updatedAtUnixMs ?? thread.createdAtUnixMs ?? now,
        );
      }
    }
  }
  for (const existingId of Array.from(workingAnchorMap.keys())) {
    if (!nextWorkingIds.has(existingId)) workingAnchorMap.delete(existingId);
  }
  const getWorkingAnchor = (id: string) => workingAnchorMap.get(id);

  const workspaceIds = new Set(workspaces.map((w) => w.id));
  const pinnedRaw: RosterThread[] = [];
  const snoozedRaw: RosterThread[] = [];
  const activeOtherRaw: RosterThread[] = [];
  const settledOtherRaw: RosterThread[] = [];
  const byWsRaw = new Map<string, RosterThread[]>();
  for (const ws of workspaces) byWsRaw.set(ws.id, []);

  for (const thread of visibleThreads) {
    const shelf = shelfOf(thread);
    if (shelf === 'pinned') {
      pinnedRaw.push(thread);
      continue;
    }
    if (shelf === 'snoozed') {
      snoozedRaw.push(thread);
      continue;
    }
    if (thread.workspaceId && workspaceIds.has(thread.workspaceId)) {
      byWsRaw.get(thread.workspaceId)!.push(thread);
    } else if (shelf === 'active' || shelf === 'working') {
      activeOtherRaw.push(thread);
    } else if (shelf === 'settled') {
      settledOtherRaw.push(thread);
    }
  }

  const buckets = new Map<string, RosterThread[]>();
  const sortScope = (scopeKey: string, list: RosterThread[]): RosterThread[] => {
    const workKey = threadOrderBucketKey(scopeKey, 'working');
    const doneKey = threadOrderBucketKey(scopeKey, 'finished');
    const sorted = sortThreadsForRoster(list, {
      isWorking,
      getWorkingAnchor,
      workingManualOrder: threadManualOrderMap[workKey],
      finishedManualOrder: threadManualOrderMap[doneKey],
    });
    if (sorted.working.length > 0) buckets.set(workKey, sorted.working);
    if (sorted.finished.length > 0) buckets.set(doneKey, sorted.finished);
    return sorted.all;
  };

  const byWsSorted = new Map<string, RosterThread[]>();
  for (const [wsId, list] of byWsRaw.entries()) {
    byWsSorted.set(wsId, sortScope(`ws:${wsId}`, list));
  }

  return {
    pinnedThreads: sortScope('pinned', pinnedRaw),
    snoozedThreads: sortScope('snoozed', snoozedRaw),
    activeOtherThreads: sortScope('other', activeOtherRaw),
    settledOtherThreads: sortScope('settled', settledOtherRaw),
    workspaceThreadsById: byWsSorted,
    fullBucketsByKey: buckets,
    totalVisibleCount: visibleThreads.length,
  };
}

export function buildVisibleGroupIdsByBucket(params: {
  fullBucketsByKey: Map<string, RosterThread[]>;
  workspaceThreadsById: Map<string, RosterThread[]>;
  query: string;
  expandedWorkspaceThreadLists: Set<string>;
}): Map<string, string[]> {
  const { fullBucketsByKey, workspaceThreadsById, query, expandedWorkspaceThreadLists } = params;
  const out = new Map<string, string[]>();
  for (const [bucketKey, list] of fullBucketsByKey.entries()) {
    if (bucketKey.startsWith('ws:')) {
      const wsId = bucketKey.slice(3, bucketKey.lastIndexOf(':'));
      const wsAll = workspaceThreadsById.get(wsId) ?? [];
      const isTruncated =
        !query &&
        wsAll.length > MAX_COLLAPSED_WORKSPACE_THREADS &&
        !expandedWorkspaceThreadLists.has(wsId);
      if (isTruncated) {
        const visibleSet = new Set(
          wsAll.slice(0, MAX_COLLAPSED_WORKSPACE_THREADS).map((t) => t.id),
        );
        out.set(
          bucketKey,
          list.filter((t) => visibleSet.has(t.id)).map((t) => t.id),
        );
        continue;
      }
    }
    out.set(
      bucketKey,
      list.map((t) => t.id),
    );
  }
  return out;
}

export { Columns2, FolderPlus, RefreshIcon, Rows2 };
export type { MenuItem };
