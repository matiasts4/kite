import { buildRemoteThreadKey } from '../../../lib/remote/workspaceMatcher';
import {
  isWorkingThreadStatus,
  resolveThreadCompletedTimestamp,
  resolveThreadSortTimestamp,
  type RosterChildCandidate,
} from '../../views/chat/threadInteraction';
import {
  extractWorktreeLabel,
  withActiveChildrenStatus,
  type RemoteRosterEntry,
  type RosterThread,
} from './threadRosterHelpers';

export type WorkspaceMergedItem =
  | { kind: 'local'; thread: RosterThread; sortTs: number }
  | { kind: 'remote'; item: RemoteRosterEntry; sortTs: number };

export interface WorkspaceBranchGroup {
  key: string;
  label: string | null;
  worktreePath: string | null;
  isPrimary: boolean;
  items: WorkspaceMergedItem[];
  latestSortTs: number;
  hasSelected: boolean;
}

function mergeTierItems(
  localItems: WorkspaceMergedItem[],
  remoteItems: WorkspaceMergedItem[],
): WorkspaceMergedItem[] {
  const out: WorkspaceMergedItem[] = [];
  let li = 0;
  let ri = 0;
  while (li < localItems.length && ri < remoteItems.length) {
    if (remoteItems[ri].sortTs > localItems[li].sortTs) {
      out.push(remoteItems[ri++]);
    } else {
      out.push(localItems[li++]);
    }
  }
  while (li < localItems.length) out.push(localItems[li++]);
  while (ri < remoteItems.length) out.push(remoteItems[ri++]);
  return out;
}

/**
 * Merges pre-sorted local workspace threads with matched remote threads while keeping
 * every working/waiting thread above finished threads, using completion timestamps
 * for finished local threads, and preserving local manual drag order inside each tier.
 */
export function mergeWorkspaceRosterItems(params: {
  localWsThreads: RosterThread[];
  remoteWsThreads: RemoteRosterEntry[];
  activeChildrenByParent: Map<string, RosterChildCandidate[]>;
  getWorkingAnchor: (id: string) => number | undefined;
}): WorkspaceMergedItem[] {
  const { localWsThreads, remoteWsThreads, activeChildrenByParent, getWorkingAnchor } = params;
  const localWorking: WorkspaceMergedItem[] = [];
  const localFinished: WorkspaceMergedItem[] = [];

  for (const thread of localWsThreads) {
    const eff = withActiveChildrenStatus(thread, activeChildrenByParent);
    const working = isWorkingThreadStatus(eff.status);
    const entry: WorkspaceMergedItem = {
      kind: 'local',
      thread,
      sortTs: working
        ? resolveThreadSortTimestamp(thread, getWorkingAnchor)
        : resolveThreadCompletedTimestamp(thread),
    };
    if (working) localWorking.push(entry);
    else localFinished.push(entry);
  }

  if (remoteWsThreads.length === 0) {
    return [...localWorking, ...localFinished];
  }

  const remoteWorking: WorkspaceMergedItem[] = [];
  const remoteFinished: WorkspaceMergedItem[] = [];
  for (const item of remoteWsThreads) {
    const working =
      item.isRunning || item.hasPendingApproval || item.summary.status === 'waiting';
    const entry: WorkspaceMergedItem = {
      kind: 'remote',
      item,
      sortTs: item.summary.updatedAtUnixMs ?? 0,
    };
    if (working) remoteWorking.push(entry);
    else remoteFinished.push(entry);
  }
  remoteWorking.sort((a, b) => b.sortTs - a.sortTs);
  remoteFinished.sort((a, b) => b.sortTs - a.sortTs);

  return [
    ...mergeTierItems(localWorking, remoteWorking),
    ...mergeTierItems(localFinished, remoteFinished),
  ];
}

export function slugifyBranchKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'branch';
}

export function resolveItemBranchMeta(
  entry: WorkspaceMergedItem,
  spaceBranch: string | null,
): { key: string; label: string | null; worktreePath: string | null; isPrimary: boolean } {
  if (entry.kind === 'local') {
    const explicitBranch = entry.thread.branch?.trim() || null;
    const wtPath = entry.thread.worktreePath?.trim() || null;
    if (explicitBranch) {
      return {
        key: `branch:${explicitBranch}`,
        label: explicitBranch,
        worktreePath: wtPath,
        isPrimary: Boolean(spaceBranch && explicitBranch === spaceBranch),
      };
    }
    if (wtPath) {
      const wtLabel = extractWorktreeLabel(wtPath);
      if (wtLabel) {
        return {
          key: `wt:${wtLabel}`,
          label: wtLabel,
          worktreePath: wtPath,
          isPrimary: Boolean(spaceBranch && wtLabel === spaceBranch),
        };
      }
    }
    if (spaceBranch) {
      return {
        key: `branch:${spaceBranch}`,
        label: spaceBranch,
        worktreePath: null,
        isPrimary: true,
      };
    }
    return { key: 'default', label: null, worktreePath: null, isPrimary: true };
  }

  const remoteSummary = entry.item.summary as {
    worktreeBranch?: string | null;
    worktreePath?: string | null;
  };
  const remoteBranch = remoteSummary.worktreeBranch?.trim() || null;
  const remoteWtPath = remoteSummary.worktreePath?.trim() || null;
  if (remoteBranch) {
    return {
      key: `branch:${remoteBranch}`,
      label: remoteBranch,
      worktreePath: remoteWtPath,
      isPrimary: Boolean(spaceBranch && remoteBranch === spaceBranch),
    };
  }
  if (spaceBranch) {
    return {
      key: `branch:${spaceBranch}`,
      label: spaceBranch,
      worktreePath: null,
      isPrimary: true,
    };
  }
  return { key: 'default', label: null, worktreePath: null, isPrimary: true };
}

export function groupWorkspaceItemsByBranch(
  items: WorkspaceMergedItem[],
  spaceBranch: string | null,
  selectedThreadId?: string | null,
  selectedRemoteThreadKey?: string | null,
): WorkspaceBranchGroup[] {
  const normalizedSpaceBranch = spaceBranch?.trim() || null;
  const groupMap = new Map<string, WorkspaceBranchGroup>();

  for (const entry of items) {
    const meta = resolveItemBranchMeta(entry, normalizedSpaceBranch);
    const isSelected =
      entry.kind === 'local'
        ? Boolean(selectedThreadId && entry.thread.id === selectedThreadId)
        : Boolean(
            selectedRemoteThreadKey &&
              buildRemoteThreadKey(entry.item.node.id, entry.item.summary.id) ===
                selectedRemoteThreadKey,
          );

    const existing = groupMap.get(meta.key);
    if (existing) {
      existing.items.push(entry);
      if (entry.sortTs > existing.latestSortTs) existing.latestSortTs = entry.sortTs;
      if (isSelected) existing.hasSelected = true;
      if (!existing.worktreePath && meta.worktreePath) existing.worktreePath = meta.worktreePath;
    } else {
      groupMap.set(meta.key, {
        key: meta.key,
        label: meta.label,
        worktreePath: meta.worktreePath,
        isPrimary: meta.isPrimary,
        items: [entry],
        latestSortTs: entry.sortTs,
        hasSelected: isSelected,
      });
    }
  }

  return Array.from(groupMap.values()).sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    if (b.latestSortTs !== a.latestSortTs) return b.latestSortTs - a.latestSortTs;
    return (a.label ?? '').localeCompare(b.label ?? '');
  });
}
