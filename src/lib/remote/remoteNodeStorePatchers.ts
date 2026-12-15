import type {
  ContextMirrorSyncStatus,
  HostProfile,
  RemoteAgentInfo,
  RemoteBootstrapPayload,
  RemoteLiveRunInfo,
  RemoteNodeEventEnvelope,
  RemotePendingApprovalInfo,
  RemoteThreadDetail,
  RemoteThreadItem,
  RemoteThreadSummary,
  RemoteWorkspaceInfo,
} from '../ipc/remote';
import { extractDeltaEventInfo } from '../../hooks/remoteNodeSessionUtils';

export const DEFAULT_THREAD_TAIL_ITEMS = 120;

export type RemoteNodeSyncState = 'idle' | 'syncing' | 'replaying' | 'offline' | 'error';

export interface CachedRemoteThreadEntry {
  detail: RemoteThreadDetail;
  fetchedAtMs: number;
  hydratedFromDisk: boolean;
  tailLimit: number | null;
  streamingDelta: string;
  syncing: boolean;
}

export interface RemoteNodeCacheEntry {
  nodeId: string;
  bootstrap: RemoteBootstrapPayload | null;
  workspaces: RemoteWorkspaceInfo[];
  agents: RemoteAgentInfo[];
  threads: RemoteThreadSummary[];
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  hostProfile: HostProfile | null;
  pendingOutboxCount: number;
  lastEventSeq: number;
  syncState: RemoteNodeSyncState;
  bootstrappedAtMs: number | null;
  error: string | null;
  threadDetails: Record<string, CachedRemoteThreadEntry>;
}

export function createEmptyEntry(nodeId: string): RemoteNodeCacheEntry {
  return {
    nodeId,
    bootstrap: null,
    workspaces: [],
    agents: [],
    threads: [],
    liveRuns: [],
    pendingApprovals: [],
    hostProfile: null,
    pendingOutboxCount: 0,
    lastEventSeq: 0,
    syncState: 'idle',
    bootstrappedAtMs: null,
    error: null,
    threadDetails: {},
  };
}

export function isThreadItemRecord(value: unknown): value is RemoteThreadItem {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof (value as { id?: unknown }).id === 'string'
  );
}

function upsertThreadItem(
  items: RemoteThreadItem[],
  incoming: RemoteThreadItem
): { items: RemoteThreadItem[]; inserted: boolean } {
  const idx = items.findIndex((entry) => entry.id === incoming.id);
  if (idx === -1) {
    return { items: [...items, incoming], inserted: true };
  }
  const next = items.slice();
  next[idx] = { ...next[idx], ...incoming };
  return { items: next, inserted: false };
}

export function patchThreadDetailWithItem(
  prev: RemoteThreadDetail | null,
  threadId: string,
  payload: Record<string, unknown>
): { next: RemoteThreadDetail | null; countDelta: number } {
  if (!prev || prev.id !== threadId) {
    return { next: prev, countDelta: 0 };
  }

  const isRemoval =
    payload.action === 'remove' || payload.op === 'remove' || payload.removed === true;
  if (isRemoval) {
    const removeId =
      typeof payload.itemId === 'string'
        ? payload.itemId
        : typeof payload.id === 'string'
          ? payload.id
          : null;
    if (!removeId) {
      return { next: prev, countDelta: 0 };
    }
    const nextItems = prev.items.filter((item) => item.id !== removeId);
    const removedCount = prev.items.length - nextItems.length;
    if (removedCount === 0) {
      return { next: prev, countDelta: 0 };
    }
    return {
      next: {
        ...prev,
        items: nextItems,
        ...(typeof prev.totalItems === 'number'
          ? { totalItems: Math.max(0, prev.totalItems - removedCount) }
          : {}),
      },
      countDelta: -removedCount,
    };
  }

  let nextItems = prev.items;
  let insertedCount = 0;

  if (Array.isArray(payload.items)) {
    for (const candidate of payload.items) {
      if (!isThreadItemRecord(candidate)) continue;
      const res = upsertThreadItem(nextItems, candidate);
      nextItems = res.items;
      if (res.inserted) insertedCount += 1;
    }
  }

  const singleItem = isThreadItemRecord(payload.item)
    ? payload.item
    : !payload.item && isThreadItemRecord(payload)
      ? payload
      : null;
  if (singleItem) {
    const res = upsertThreadItem(nextItems, singleItem);
    nextItems = res.items;
    if (res.inserted) insertedCount += 1;
  }

  if (nextItems === prev.items) {
    return { next: prev, countDelta: 0 };
  }

  return {
    next: {
      ...prev,
      items: nextItems,
      ...(typeof prev.totalItems === 'number'
        ? { totalItems: Math.max(nextItems.length, prev.totalItems + insertedCount) }
        : {}),
    },
    countDelta: insertedCount,
  };
}

export function patchThreadDetailWithDeltaEvents(
  prev: RemoteThreadDetail | null,
  threadId: string,
  events: unknown[]
): RemoteThreadDetail | null {
  if (!prev || prev.id !== threadId) return prev;
  let nextItems = prev.items;
  let insertedCount = 0;

  for (const raw of events) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    if (rec.kind === 'upsert' && isThreadItemRecord(rec.item)) {
      const res = upsertThreadItem(nextItems, rec.item);
      nextItems = res.items;
      if (res.inserted) insertedCount += 1;
    } else if (rec.kind === 'remove') {
      const targetId =
        typeof rec.itemId === 'string'
          ? rec.itemId
          : typeof rec.id === 'string'
            ? rec.id
            : null;
      if (targetId) {
        nextItems = nextItems.filter((item) => item.id !== targetId);
      }
    }
  }

  if (nextItems === prev.items) return prev;
  return {
    ...prev,
    items: nextItems,
    ...(typeof prev.totalItems === 'number'
      ? { totalItems: Math.max(nextItems.length, prev.totalItems + insertedCount) }
      : {}),
  };
}

function getApprovalId(approval: Record<string, unknown> | null | undefined): string | undefined {
  if (!approval) return undefined;
  if (typeof approval.id === 'string' && approval.id) return approval.id;
  if (typeof approval.requestId === 'string' && approval.requestId) return approval.requestId;
  return undefined;
}

export function upsertPendingApproval(
  list: RemotePendingApprovalInfo[],
  incoming: RemotePendingApprovalInfo
): RemotePendingApprovalInfo[] {
  const incomingApprovalId = getApprovalId(incoming.approval);
  const idx = list.findIndex((item) => {
    if (item.threadId !== incoming.threadId) return false;
    if (!incomingApprovalId) return true;
    const existingId = getApprovalId(item.approval);
    return !existingId || existingId === incomingApprovalId;
  });
  if (idx === -1) {
    return [...list, incoming];
  }
  const next = list.slice();
  next[idx] = incoming;
  return next;
}

export function removePendingApproval(
  list: RemotePendingApprovalInfo[],
  threadId: string,
  approvalId?: string
): RemotePendingApprovalInfo[] {
  return list.filter((item) => {
    if (item.threadId !== threadId) return true;
    if (!approvalId) return false;
    const existingId = getApprovalId(item.approval);
    return existingId !== undefined && existingId !== approvalId;
  });
}

export function extractSummaryPatch(
  payload: Record<string, unknown>,
  evThreadId: string | null,
  evTs?: number | null
): { threadId: string; patch: Partial<RemoteThreadSummary> } | null {
  const raw =
    payload.summary && typeof payload.summary === 'object' && !Array.isArray(payload.summary)
      ? (payload.summary as Record<string, unknown>)
      : payload;
  const threadId =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : evThreadId?.trim() || '';
  if (!threadId) return null;

  const patch: Partial<RemoteThreadSummary> = {};
  if (typeof raw.title === 'string') patch.title = raw.title;
  if (typeof raw.workspaceId === 'string') patch.workspaceId = raw.workspaceId;
  if (raw.profileId === null || typeof raw.profileId === 'string') patch.profileId = raw.profileId;
  if (typeof raw.provider === 'string') patch.provider = raw.provider;
  if (typeof raw.model === 'string') patch.model = raw.model;
  if (typeof raw.status === 'string') patch.status = raw.status;
  if (typeof raw.updatedAtUnixMs === 'number') {
    patch.updatedAtUnixMs = raw.updatedAtUnixMs;
  } else if (typeof evTs === 'number') {
    patch.updatedAtUnixMs = evTs;
  }
  if (typeof raw.unread === 'boolean') patch.unread = raw.unread;
  if (typeof raw.itemCount === 'number') patch.itemCount = raw.itemCount;
  if (raw.pendingApproval === null || (raw.pendingApproval && typeof raw.pendingApproval === 'object')) {
    patch.pendingApproval = raw.pendingApproval as Record<string, unknown> | null;
  }
  if (
    raw.changedFilesSummary === null ||
    (raw.changedFilesSummary && typeof raw.changedFilesSummary === 'object')
  ) {
    patch.changedFilesSummary = raw.changedFilesSummary as Record<string, unknown> | null;
  }
  return { threadId, patch };
}

export function normalizeContextMirrorStatus(
  nodeId: string,
  raw: Record<string, unknown>,
  prev?: ContextMirrorSyncStatus | null
): ContextMirrorSyncStatus {
  return {
    nodeId: typeof raw.nodeId === 'string' && raw.nodeId.trim() ? raw.nodeId.trim() : nodeId,
    synced: typeof raw.synced === 'boolean' ? raw.synced : (prev?.synced ?? false),
    checksum:
      raw.checksum === null || typeof raw.checksum === 'string'
        ? raw.checksum
        : (prev?.checksum ?? null),
    syncedAtUnixMs:
      raw.syncedAtUnixMs === null || typeof raw.syncedAtUnixMs === 'number'
        ? raw.syncedAtUnixMs
        : (prev?.syncedAtUnixMs ?? null),
    sourceHostName:
      raw.sourceHostName === null || typeof raw.sourceHostName === 'string'
        ? raw.sourceHostName
        : (prev?.sourceHostName ?? null),
    sourceOs:
      raw.sourceOs === null || typeof raw.sourceOs === 'string'
        ? raw.sourceOs
        : (prev?.sourceOs ?? null),
    workstreamCount:
      typeof raw.workstreamCount === 'number'
        ? raw.workstreamCount
        : (prev?.workstreamCount ?? 0),
    repoCount: typeof raw.repoCount === 'number' ? raw.repoCount : (prev?.repoCount ?? 0),
    projectMemoryCount:
      typeof raw.projectMemoryCount === 'number'
        ? raw.projectMemoryCount
        : (prev?.projectMemoryCount ?? 0),
    pendingRemoteProposalsCount:
      typeof raw.pendingRemoteProposalsCount === 'number'
        ? raw.pendingRemoteProposalsCount
        : (prev?.pendingRemoteProposalsCount ?? 0),
    syncedAgentCount:
      typeof raw.syncedAgentCount === 'number'
        ? raw.syncedAgentCount
        : (prev?.syncedAgentCount ?? 0),
    skippedNoOp: typeof raw.skippedNoOp === 'boolean' ? raw.skippedNoOp : false,
    drainedProposalsCount:
      typeof raw.drainedProposalsCount === 'number'
        ? raw.drainedProposalsCount
        : (prev?.drainedProposalsCount ?? 0),
  };
}

export function normalizeReplayedEvent(
  nodeId: string,
  raw: Record<string, unknown>
): RemoteNodeEventEnvelope | null {
  const eventName = typeof raw.event === 'string' ? raw.event : '';
  if (!eventName) return null;
  const rawPayload =
    raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
      ? { ...(raw.payload as Record<string, unknown>) }
      : { ...raw };
  const topThreadId =
    typeof raw.threadId === 'string'
      ? raw.threadId
      : typeof raw.thread_id === 'string'
        ? raw.thread_id
        : null;
  if (topThreadId && typeof rawPayload.threadId !== 'string') {
    rawPayload.threadId = topThreadId;
  }
  return {
    nodeId: typeof raw.nodeId === 'string' ? raw.nodeId : nodeId,
    event: eventName,
    seq: typeof raw.seq === 'number' ? raw.seq : null,
    ts: typeof raw.ts === 'number' ? raw.ts : null,
    payload: rawPayload,
  };
}

export interface ReducedEventResult {
  next: RemoteNodeCacheEntry;
  persist: boolean;
  debouncedRefresh?: { thread: boolean; list: boolean; threadId?: string | null };
}

/**
 * Pure event reducer applying a single remote node event envelope to a cached node entry.
 */
export function reduceRemoteNodeEvent(
  prev: RemoteNodeCacheEntry,
  ev: RemoteNodeEventEnvelope,
  activeThreadId: string | null | undefined,
  touchThreadLru: (
    threadId: string,
    details: Record<string, CachedRemoteThreadEntry>
  ) => Record<string, CachedRemoteThreadEntry>
): ReducedEventResult {
  const payload = ev.payload ?? {};
  const evThreadId = typeof payload.threadId === 'string' ? payload.threadId : null;

  if (ev.event === 'thread.delta') {
    if (!evThreadId) return { next: prev, persist: false };
    const cached = prev.threadDetails[evThreadId];
    if (!cached) return { next: prev, persist: false };
    const deltaInfo = extractDeltaEventInfo(payload);
    let nextDetail = cached.detail;
    if (Array.isArray(payload.events)) {
      nextDetail =
        patchThreadDetailWithDeltaEvents(cached.detail, evThreadId, payload.events) ??
        cached.detail;
    }
    const nextDelta = deltaInfo.text
      ? cached.streamingDelta + deltaInfo.text
      : cached.streamingDelta;
    if (nextDetail === cached.detail && nextDelta === cached.streamingDelta) {
      return { next: prev, persist: false };
    }
    return {
      next: {
        ...prev,
        threadDetails: {
          ...prev.threadDetails,
          [evThreadId]: { ...cached, detail: nextDetail, streamingDelta: nextDelta },
        },
      },
      persist: false,
    };
  }

  if (ev.event === 'thread.snapshot') {
    let next = prev;
    let persist = false;
    if (evThreadId && payload.thread && typeof payload.thread === 'object') {
      const snapshotThread = payload.thread as RemoteThreadDetail;
      const nextDetails = touchThreadLru(evThreadId, {
        ...prev.threadDetails,
        [evThreadId]: {
          detail: snapshotThread,
          fetchedAtMs: Date.now(),
          hydratedFromDisk: false,
          tailLimit: prev.threadDetails[evThreadId]?.tailLimit ?? DEFAULT_THREAD_TAIL_ITEMS,
          streamingDelta: '',
          syncing: false,
        },
      });
      next = { ...prev, threadDetails: nextDetails };
      persist = true;
    }
    return { next, persist, debouncedRefresh: { thread: false, list: true } };
  }

  if (ev.event === 'thread.finished') {
    let next = prev;
    if (evThreadId) {
      const cached = prev.threadDetails[evThreadId];
      if (cached && cached.streamingDelta) {
        next = {
          ...prev,
          threadDetails: {
            ...prev.threadDetails,
            [evThreadId]: { ...cached, streamingDelta: '' },
          },
        };
      }
    }
    const shouldRefreshThread = Boolean(evThreadId && evThreadId === activeThreadId);
    return {
      next,
      persist: false,
      debouncedRefresh: { thread: shouldRefreshThread, list: true, threadId: evThreadId },
    };
  }

  if (ev.event === 'thread.item') {
    if (!evThreadId) return { next: prev, persist: false };
    const cached = prev.threadDetails[evThreadId];
    const patched = cached ? patchThreadDetailWithItem(cached.detail, evThreadId, payload) : null;
    const explicitCount = typeof payload.itemCount === 'number' ? payload.itemCount : undefined;
    const inferredDelta =
      patched !== null
        ? patched.countDelta
        : payload.action === 'remove' || payload.op === 'remove' || payload.removed === true
          ? -1
          : isThreadItemRecord(payload.item)
            ? 1
            : 0;

    const nextThreads = prev.threads.map((summary) => {
      if (summary.id !== evThreadId) return summary;
      const nextItemCount =
        explicitCount !== undefined
          ? explicitCount
          : typeof summary.itemCount === 'number' && inferredDelta !== 0
            ? Math.max(0, summary.itemCount + inferredDelta)
            : summary.itemCount;
      return {
        ...summary,
        ...(typeof ev.ts === 'number' ? { updatedAtUnixMs: ev.ts } : {}),
        ...(nextItemCount !== undefined ? { itemCount: nextItemCount } : {}),
      };
    });

    const nextDetails =
      cached && patched?.next && patched.next !== cached.detail
        ? {
            ...prev.threadDetails,
            [evThreadId]: { ...cached, detail: patched.next, fetchedAtMs: Date.now() },
          }
        : prev.threadDetails;

    return {
      next: { ...prev, threads: nextThreads, threadDetails: nextDetails },
      persist: true,
    };
  }

  if (
    ev.event === 'thread.summary_updated' ||
    ev.event === 'thread.updated' ||
    ev.event === 'thread.status' ||
    ev.event === 'thread.renamed' ||
    ev.event === 'thread.created'
  ) {
    const extracted = extractSummaryPatch(payload, evThreadId, ev.ts);
    if (!extracted) return { next: prev, persist: false };
    const { threadId, patch } = extracted;

    const idx = prev.threads.findIndex((item) => item.id === threadId);
    let nextThreads = prev.threads;
    if (idx !== -1) {
      nextThreads = prev.threads.slice();
      nextThreads[idx] = { ...nextThreads[idx], ...patch, id: threadId };
    } else if (typeof patch.title === 'string') {
      nextThreads = [{ id: threadId, title: patch.title, ...patch }, ...prev.threads];
    }

    let nextDetails = prev.threadDetails;
    const cached = prev.threadDetails[threadId];
    if (cached) {
      nextDetails = {
        ...prev.threadDetails,
        [threadId]: {
          ...cached,
          detail: {
            ...cached.detail,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.status !== undefined
              ? { status: patch.status, running: patch.status === 'running' }
              : {}),
          },
        },
      };
    }

    let nextLiveRuns = prev.liveRuns;
    if (patch.status) {
      if (patch.status === 'running') {
        const existing = prev.liveRuns.find((run) => run.threadId === threadId);
        if (existing) {
          nextLiveRuns = prev.liveRuns.map((run) =>
            run.threadId === threadId
              ? { ...run, title: patch.title ?? run.title, status: 'running' }
              : run
          );
        } else {
          nextLiveRuns = [
            ...prev.liveRuns,
            {
              threadId,
              title: patch.title,
              status: 'running',
              workspaceId: patch.workspaceId,
              profileId: patch.profileId,
              provider: patch.provider,
            },
          ];
        }
      } else {
        nextLiveRuns = prev.liveRuns.filter((run) => run.threadId !== threadId);
      }
    }

    return {
      next: { ...prev, threads: nextThreads, threadDetails: nextDetails, liveRuns: nextLiveRuns },
      persist: true,
    };
  }

  if (ev.event === 'thread.approval_required' || ev.event === 'approval.requested') {
    if (!evThreadId) return { next: prev, persist: false };
    const approvalObj = (
      payload.approval && typeof payload.approval === 'object' && !Array.isArray(payload.approval)
        ? payload.approval
        : payload
    ) as Record<string, unknown>;
    const approvalEntry: RemotePendingApprovalInfo = {
      threadId: evThreadId,
      title: typeof payload.title === 'string' ? payload.title : 'Thread',
      profileId: typeof payload.profileId === 'string' ? payload.profileId : null,
      approval: approvalObj,
    };
    const cached = prev.threadDetails[evThreadId];
    return {
      next: {
        ...prev,
        pendingApprovals: upsertPendingApproval(prev.pendingApprovals, approvalEntry),
        threads: prev.threads.map((summary) =>
          summary.id === evThreadId
            ? { ...summary, pendingApproval: approvalObj, status: 'waiting' }
            : summary
        ),
        threadDetails: cached
          ? {
              ...prev.threadDetails,
              [evThreadId]: {
                ...cached,
                detail: { ...cached.detail, pendingApproval: approvalObj, status: 'waiting' },
              },
            }
          : prev.threadDetails,
      },
      persist: false,
    };
  }

  if (ev.event === 'approval.resolved') {
    if (!evThreadId) return { next: prev, persist: false };
    const resolvedId =
      typeof payload.approvalId === 'string'
        ? payload.approvalId
        : typeof payload.requestId === 'string'
          ? payload.requestId
          : undefined;
    const cached = prev.threadDetails[evThreadId];
    return {
      next: {
        ...prev,
        pendingApprovals: removePendingApproval(prev.pendingApprovals, evThreadId, resolvedId),
        threads: prev.threads.map((summary) =>
          summary.id === evThreadId ? { ...summary, pendingApproval: null } : summary
        ),
        threadDetails: cached
          ? {
              ...prev.threadDetails,
              [evThreadId]: {
                ...cached,
                detail: { ...cached.detail, pendingApproval: null },
              },
            }
          : prev.threadDetails,
      },
      persist: false,
    };
  }

  if (ev.event === 'outbox.queued') {
    const nextCount =
      typeof payload.pendingCount === 'number'
        ? Math.max(0, payload.pendingCount)
        : typeof payload.count === 'number'
          ? Math.max(0, payload.count)
          : prev.pendingOutboxCount + 1;
    return { next: { ...prev, pendingOutboxCount: nextCount }, persist: false };
  }

  if (ev.event === 'outbox.flushed') {
    const remaining =
      typeof payload.remainingCount === 'number'
        ? payload.remainingCount
        : typeof payload.pendingCount === 'number'
          ? payload.pendingCount
          : 0;
    return { next: { ...prev, pendingOutboxCount: Math.max(0, remaining) }, persist: false };
  }

  return { next: prev, persist: false };
}
