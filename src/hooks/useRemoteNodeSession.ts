import { useCallback, useEffect, useRef, useState } from 'react';
import {
  callRemoteNodeRpc,
  cloneWorkspaceOnRemoteNode,
  onRemoteNodeEvent,
  onRemoteNodesChanged,
  pullBackRemoteThread,
  remoteNodeApprove,
  remoteNodeBootstrap,
  remoteNodeCampaignAction,
  remoteNodeCancelThread,
  remoteNodeConfigureThread,
  remoteNodeContextSummary,
  remoteNodeCreateThread,
  remoteNodeFileDiff,
  remoteNodeGitFetch,
  remoteNodeGitPull,
  remoteNodeListCampaigns,
  remoteNodeListPlaybooks,
  remoteNodeListSubagents,
  remoteNodeListThreads,
  remoteNodeLoadThread,
  remoteNodeReplayEvents,
  remoteNodeRunPlaybook,
  remoteNodeSendMessage,
  remoteNodeStopSubagent,
  remoteNodeUpdate,
  remoteNodeWorkspaceBranches,
  remoteNodeWorkspaceChanges,
  renameRemoteThread,
  type HostProfile,
  type RemoteAgentInfo,
  type RemoteApprovalDecision,
  type RemoteBootstrapPayload,
  type RemoteCampaignInfo,
  type RemoteContextSummaryResult,
  type RemoteLiveRunInfo,
  type RemoteNodeEventEnvelope,
  type RemoteNodeInfo,
  type RemoteNodeStatus,
  type RemoteNodeUpdateResult,
  type RemotePendingApprovalInfo,
  type RemotePlaybookInfo,
  type RemotePlaybookRunInfo,
  type RemoteSubagentListResult,
  type RemoteThreadDetail,
  type RemoteThreadItem,
  type RemoteThreadPullBackResult,
  type RemoteThreadSendResult,
  type RemoteThreadSummary,
  type RemoteWorkspaceBranchesResult,
  type RemoteWorkspaceChangeEntry,
  type RemoteWorkspaceGitFetchResult,
  type RemoteWorkspaceGitPullResult,
  type RemoteWorkspaceInfo,
} from '../lib/ipc/remote';
import {
  buildThreadListParams,
  extractDeltaEventInfo,
  extractErrorMessage,
  extractFileDiffText,
  normalizeWorkspaceChanges,
  type CreateRemoteThreadInput,
  type RemoteThreadFilter,
  type UseRemoteNodeSessionInitial,
  type UseRemoteNodeSessionResult as BaseUseRemoteNodeSessionResult,
} from './remoteNodeSessionUtils';

export {
  extractFileDiffText,
  normalizeWorkspaceChanges,
  type CreateRemoteThreadInput,
  type RemoteThreadFilter,
  type UseRemoteNodeSessionInitial,
} from './remoteNodeSessionUtils';

export interface UseRemoteNodeSessionResult extends BaseUseRemoteNodeSessionResult {
  hostProfile?: HostProfile | null;
  pendingOutboxCount?: number;
  pullBackActiveThread?: (opts?: {
    localWorkspaceId?: string;
    includeDirty?: boolean;
    createWorktree?: boolean;
  }) => Promise<RemoteThreadPullBackResult | null>;
  renameThread?: (
    threadId: string,
    title: string
  ) => Promise<{ ok: boolean; threadId: string; title: string } | null>;
  cloneWorkspace?: (params: {
    gitUrl: string;
    directoryName?: string;
    branch?: string;
  }) => Promise<Record<string, unknown> | null>;
}

const EVENT_REFRESH_DEBOUNCE_MS = 45;
const INITIAL_THREAD_TAIL_ITEMS = 120;
const LOAD_OLDER_STEP_ITEMS = 200;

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

function isThreadItemRecord(value: unknown): value is RemoteThreadItem {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof (value as { id?: unknown }).id === 'string'
  );
}

function patchThreadDetailWithItem(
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

function patchThreadDetailWithDeltaEvents(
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

function upsertPendingApproval(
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

function removePendingApproval(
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

function extractSummaryPatch(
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

function normalizeReplayedEvent(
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

/**
 * Reactive session controller for a selected BYO Remote Node (`kite-remote/v1`).
 * Driven strictly by initial load, user actions, and `onRemoteNodeEvent` push updates with zero polling.
 */
export function useRemoteNodeSession(
  nodeId: string | null,
  initial?: UseRemoteNodeSessionInitial
): UseRemoteNodeSessionResult {
  const trimmedNodeId = nodeId?.trim() || null;

  const [bootstrap, setBootstrap] = useState<RemoteBootstrapPayload | null>(null);
  const [workspaces, setWorkspaces] = useState<RemoteWorkspaceInfo[]>([]);
  const [agents, setAgents] = useState<RemoteAgentInfo[]>([]);
  const [liveRuns, setLiveRuns] = useState<RemoteLiveRunInfo[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<RemotePendingApprovalInfo[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(
    initial?.workspaceId?.trim() || 'all'
  );
  const [threadFilter, setThreadFilterState] = useState<RemoteThreadFilter>('all');
  const [threads, setThreads] = useState<RemoteThreadSummary[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(
    initial?.threadId?.trim() || null
  );
  const [activeThread, setActiveThread] = useState<RemoteThreadDetail | null>(null);
  const [streamingDelta, setStreamingDelta] = useState<string>('');
  const [branchInfo, setBranchInfo] = useState<RemoteWorkspaceBranchesResult | null>(null);
  const [changesUpstream, setChangesUpstream] = useState<{ ahead: number; behind: number } | null>(null);
  const [changes, setChanges] = useState<RemoteWorkspaceChangeEntry[]>([]);
  const [selectedDiffPath, setSelectedDiffPath] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<string | null>(null);
  const [diffBinary, setDiffBinary] = useState<boolean>(false);
  const [diffTruncated, setDiffTruncated] = useState<boolean>(false);
  const [diffLoading, setDiffLoading] = useState<boolean>(false);
  const [contextSummary, setContextSummary] = useState<RemoteContextSummaryResult | null>(null);
  const [subagentsSnapshot, setSubagentsSnapshot] = useState<RemoteSubagentListResult | null>(null);
  const [playbooks, setPlaybooks] = useState<RemotePlaybookInfo[]>([]);
  const [playbookRuns, setPlaybookRuns] = useState<RemotePlaybookRunInfo[]>([]);
  const [campaigns, setCampaigns] = useState<RemoteCampaignInfo[]>([]);
  const [overviewLoading, setOverviewLoading] = useState<boolean>(false);
  const [nodeUpdateStatus, setNodeUpdateStatus] = useState<RemoteNodeUpdateResult | null>(null);
  const [hostProfile, setHostProfile] = useState<HostProfile | null>(null);
  const [pendingOutboxCount, setPendingOutboxCount] = useState<number>(0);
  const [gitActionBusy, setGitActionBusy] = useState<
    'fetch' | 'pull' | 'update_status' | 'update_pull' | null
  >(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [threadLoading, setThreadLoading] = useState<boolean>(false);
  const [loadingOlder, setLoadingOlder] = useState<boolean>(false);
  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const mountedRef = useRef<boolean>(true);
  const sessionEpochRef = useRef<number>(0);
  const threadLoadSeqRef = useRef<number>(0);
  const loadOlderSeqRef = useRef<number>(0);
  const threadTailLimitRef = useRef<Map<string, number | null>>(new Map());
  const diffLoadSeqRef = useRef<number>(0);
  const listSeqRef = useRef<number>(0);
  const branchSeqRef = useRef<number>(0);
  const changesSeqRef = useRef<number>(0);
  const overviewSeqRef = useRef<number>(0);

  const activeNodeIdRef = useRef<string | null>(trimmedNodeId);
  const selectedWorkspaceIdRef = useRef<string>(selectedWorkspaceId);
  const workspaceInitializedRef = useRef<boolean>(Boolean(initial?.workspaceId?.trim()));
  const threadFilterRef = useRef<RemoteThreadFilter>(threadFilter);
  const threadsRef = useRef<RemoteThreadSummary[]>(threads);
  const selectedThreadIdRef = useRef<string | null>(selectedThreadId);
  const activeThreadRef = useRef<RemoteThreadDetail | null>(activeThread);
  const workspacesRef = useRef<RemoteWorkspaceInfo[]>(workspaces);
  const lastEventSeqRef = useRef<number>(0);
  const nodeStatusRef = useRef<RemoteNodeStatus | null>(null);
  const replayInFlightRef = useRef<boolean>(false);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRefreshFlagsRef = useRef<{ thread: boolean; list: boolean }>({
    thread: false,
    list: false,
  });

  activeNodeIdRef.current = trimmedNodeId;
  selectedWorkspaceIdRef.current = selectedWorkspaceId;
  threadFilterRef.current = threadFilter;
  threadsRef.current = threads;
  selectedThreadIdRef.current = selectedThreadId;
  activeThreadRef.current = activeThread;
  workspacesRef.current = workspaces;

  const clearPendingRefresh = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingRefreshFlagsRef.current = { thread: false, list: false };
  }, []);

  const resolveThreadAgentId = useCallback((threadId: string): string | undefined => {
    if (activeThreadRef.current?.id === threadId && activeThreadRef.current.profileId) {
      return activeThreadRef.current.profileId;
    }
    const summary = threadsRef.current.find((item) => item.id === threadId);
    const pid = summary?.profileId?.trim();
    return pid ? pid : undefined;
  }, []);

  const loadThreadInternal = useCallback(
    async (
      targetNodeId: string,
      threadId: string,
      epoch: number,
      explicitAgentId?: string,
      explicitTailItems?: number | null
    ): Promise<RemoteThreadDetail | null> => {
      const seq = ++threadLoadSeqRef.current;
      const effectiveTail =
        explicitTailItems !== undefined
          ? explicitTailItems
          : threadTailLimitRef.current.has(threadId)
            ? (threadTailLimitRef.current.get(threadId) ?? null)
            : INITIAL_THREAD_TAIL_ITEMS;
      if (mountedRef.current) {
        setThreadLoading(true);
      }
      try {
        const agentId = explicitAgentId ?? resolveThreadAgentId(threadId);
        const detail = await remoteNodeLoadThread(targetNodeId, threadId, {
          subscribe: true,
          ...(effectiveTail !== null ? { tailItems: effectiveTail } : {}),
          ...(agentId ? { agentId } : {}),
        });
        if (
          !mountedRef.current ||
          sessionEpochRef.current !== epoch ||
          threadLoadSeqRef.current !== seq
        ) {
          return null;
        }
        setActiveThread(detail);
        setStreamingDelta('');
        return detail;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to load remote thread:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not load remote thread.'));
        }
        return null;
      } finally {
        if (
          mountedRef.current &&
          sessionEpochRef.current === epoch &&
          threadLoadSeqRef.current === seq
        ) {
          setThreadLoading(false);
        }
      }
    },
    [resolveThreadAgentId]
  );

  const loadWorkspaceBranchesBestEffort = useCallback(
    async (targetNodeId: string, workspaceId: string, epoch: number) => {
      const branchSeq = ++branchSeqRef.current;
      if (!workspaceId || workspaceId === 'all') {
        if (mountedRef.current && sessionEpochRef.current === epoch && branchSeqRef.current === branchSeq) {
          setBranchInfo(null);
        }
        return;
      }
      try {
        const branches = await remoteNodeWorkspaceBranches(targetNodeId, workspaceId);
        if (mountedRef.current && sessionEpochRef.current === epoch && branchSeqRef.current === branchSeq) {
          setBranchInfo(branches);
        }
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to fetch remote workspace branches:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch && branchSeqRef.current === branchSeq) {
          setBranchInfo(null);
        }
      }
    },
    []
  );

  const refreshListAndBootstrap = useCallback(
    async (targetNodeId: string, epoch: number) => {
      const listSeq = ++listSeqRef.current;
      try {
        const [boot, listRes] = await Promise.all([
          remoteNodeBootstrap(targetNodeId),
          remoteNodeListThreads(
            targetNodeId,
            buildThreadListParams(selectedWorkspaceIdRef.current, threadFilterRef.current)
          ),
        ]);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return;

        const nextWorkspaces = Array.isArray(boot.workspaces) ? boot.workspaces : [];
        const nextAgents = Array.isArray(boot.agents) ? boot.agents : [];
        const nextSummaries = Array.isArray(listRes.summaries) ? listRes.summaries : [];
        const nextLiveRuns =
          Array.isArray(listRes.liveRuns) && listRes.liveRuns.length > 0
            ? listRes.liveRuns
            : Array.isArray(boot.liveRuns)
              ? boot.liveRuns
              : [];
        const nextApprovals = Array.isArray(boot.pendingApprovals) ? boot.pendingApprovals : [];

        setBootstrap(boot);
        if (boot.hostProfile !== undefined) {
          setHostProfile(boot.hostProfile ?? null);
        }
        if (typeof boot.latestEventSeq === 'number' && Number.isFinite(boot.latestEventSeq)) {
          lastEventSeqRef.current = Math.max(lastEventSeqRef.current, boot.latestEventSeq);
        }
        setWorkspaces(nextWorkspaces);
        setAgents(nextAgents);
        setPendingApprovals(nextApprovals);
        if (listSeqRef.current === listSeq) {
          setThreads(nextSummaries);
          setLiveRuns(nextLiveRuns);
        }
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to refresh remote session state:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not refresh remote node state.'));
        }
      }
    },
    []
  );

  const scheduleDebouncedRefresh = useCallback(
    (opts: { thread?: boolean; list?: boolean }) => {
      const targetNodeId = activeNodeIdRef.current;
      if (!targetNodeId) return;
      const epoch = sessionEpochRef.current;

      if (opts.thread) pendingRefreshFlagsRef.current.thread = true;
      if (opts.list) pendingRefreshFlagsRef.current.list = true;

      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }

      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        const flags = pendingRefreshFlagsRef.current;
        pendingRefreshFlagsRef.current = { thread: false, list: false };
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return;

        if (flags.list) {
          void refreshListAndBootstrap(targetNodeId, epoch);
        }
        const currentThreadId = selectedThreadIdRef.current;
        if (flags.thread && currentThreadId) {
          void loadThreadInternal(targetNodeId, currentThreadId, epoch);
        }
      }, EVENT_REFRESH_DEBOUNCE_MS);
    },
    [loadThreadInternal, refreshListAndBootstrap]
  );

  const refresh = useCallback(async () => {
    const targetNodeId = activeNodeIdRef.current;
    if (!targetNodeId) return;
    const epoch = sessionEpochRef.current;

    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }

    try {
      const boot = await remoteNodeBootstrap(targetNodeId);
      if (!mountedRef.current || sessionEpochRef.current !== epoch) return;

      const nextWorkspaces = Array.isArray(boot.workspaces) ? boot.workspaces : [];
      const nextAgents = Array.isArray(boot.agents) ? boot.agents : [];
      const nextApprovals = Array.isArray(boot.pendingApprovals) ? boot.pendingApprovals : [];

      let targetWorkspaceId = selectedWorkspaceIdRef.current;
      if (!workspaceInitializedRef.current) {
        workspaceInitializedRef.current = true;
        targetWorkspaceId = nextWorkspaces[0]?.id ?? 'all';
        selectedWorkspaceIdRef.current = targetWorkspaceId;
        setSelectedWorkspaceId(targetWorkspaceId);
      }

      setBootstrap(boot);
      if (boot.hostProfile !== undefined) {
        setHostProfile(boot.hostProfile ?? null);
      }
      if (typeof boot.latestEventSeq === 'number' && Number.isFinite(boot.latestEventSeq)) {
        lastEventSeqRef.current = Math.max(lastEventSeqRef.current, boot.latestEventSeq);
      }
      setWorkspaces(nextWorkspaces);
      setAgents(nextAgents);
      setPendingApprovals(nextApprovals);

      const listSeq = ++listSeqRef.current;
      const listRes = await remoteNodeListThreads(
        targetNodeId,
        buildThreadListParams(targetWorkspaceId, threadFilterRef.current)
      );
      if (!mountedRef.current || sessionEpochRef.current !== epoch || listSeqRef.current !== listSeq) return;

      const nextSummaries = Array.isArray(listRes.summaries) ? listRes.summaries : [];
      const nextLiveRuns =
        Array.isArray(listRes.liveRuns) && listRes.liveRuns.length > 0
          ? listRes.liveRuns
          : Array.isArray(boot.liveRuns)
            ? boot.liveRuns
            : [];

      setThreads(nextSummaries);
      setLiveRuns(nextLiveRuns);

      if (targetWorkspaceId !== 'all') {
        void loadWorkspaceBranchesBestEffort(targetNodeId, targetWorkspaceId, epoch);
      } else {
        setBranchInfo(null);
      }

      const candidateThreadId = selectedThreadIdRef.current ?? nextSummaries[0]?.id ?? null;
      if (candidateThreadId) {
        if (selectedThreadIdRef.current !== candidateThreadId) {
          selectedThreadIdRef.current = candidateThreadId;
          setSelectedThreadId(candidateThreadId);
        }
        const summaryMatch = nextSummaries.find((s) => s.id === candidateThreadId);
        await loadThreadInternal(
          targetNodeId,
          candidateThreadId,
          epoch,
          summaryMatch?.profileId ?? undefined
        );
      } else {
        setActiveThread(null);
        setStreamingDelta('');
      }
    } catch (err) {
      console.warn('[useRemoteNodeSession] Failed to load remote node session:', err);
      if (mountedRef.current && sessionEpochRef.current === epoch) {
        setError(extractErrorMessage(err, 'Could not connect to remote node session.'));
      }
    } finally {
      if (mountedRef.current && sessionEpochRef.current === epoch) {
        setLoading(false);
      }
    }
  }, [loadThreadInternal, loadWorkspaceBranchesBestEffort]);

  useEffect(() => {
    mountedRef.current = true;
    sessionEpochRef.current += 1;
    threadLoadSeqRef.current += 1;
    loadOlderSeqRef.current += 1;
    diffLoadSeqRef.current += 1;
    listSeqRef.current += 1;
    branchSeqRef.current += 1;
    changesSeqRef.current += 1;
    overviewSeqRef.current += 1;
    const epoch = sessionEpochRef.current;

    clearPendingRefresh();
    threadTailLimitRef.current.clear();
    lastEventSeqRef.current = 0;
    nodeStatusRef.current = null;
    replayInFlightRef.current = false;

    if (!trimmedNodeId) {
      setBootstrap(null);
      setHostProfile(null);
      setPendingOutboxCount(0);
      setWorkspaces([]);
      setAgents([]);
      setLiveRuns([]);
      setPendingApprovals([]);
      setSelectedWorkspaceId('all');
      threadFilterRef.current = 'all';
      setThreadFilterState('all');
      setThreads([]);
      setSelectedThreadId(null);
      setActiveThread(null);
      setStreamingDelta('');
      setBranchInfo(null);
      setChangesUpstream(null);
      setChanges([]);
      setSelectedDiffPath(null);
      setActiveDiff(null);
      setDiffBinary(false);
      setDiffTruncated(false);
      setDiffLoading(false);
      setContextSummary(null);
      setSubagentsSnapshot(null);
      setPlaybooks([]);
      setPlaybookRuns([]);
      setCampaigns([]);
      setOverviewLoading(false);
      setLoading(false);
      setThreadLoading(false);
      setLoadingOlder(false);
      setSending(false);
      setError(null);
      setActionError(null);
      return () => {
        mountedRef.current = false;
        clearPendingRefresh();
      };
    }

    const initWs = initial?.workspaceId?.trim();
    const initThread = initial?.threadId?.trim();
    workspaceInitializedRef.current = Boolean(initWs);
    selectedWorkspaceIdRef.current = initWs || 'all';
    selectedThreadIdRef.current = initThread || null;
    threadFilterRef.current = 'all';

    setBootstrap(null);
    setHostProfile(null);
    setPendingOutboxCount(0);
    setWorkspaces([]);
    setAgents([]);
    setLiveRuns([]);
    setPendingApprovals([]);
    setSelectedWorkspaceId(initWs || 'all');
    setThreadFilterState('all');
    setThreads([]);
    setSelectedThreadId(initThread || null);
    setActiveThread(null);
    setStreamingDelta('');
    setBranchInfo(null);
    setChangesUpstream(null);
    setChanges([]);
    setSelectedDiffPath(null);
    setActiveDiff(null);
    setDiffBinary(false);
    setDiffTruncated(false);
    setDiffLoading(false);
    setContextSummary(null);
    setSubagentsSnapshot(null);
    setPlaybooks([]);
    setPlaybookRuns([]);
    setCampaigns([]);
    setOverviewLoading(false);
    setThreadLoading(false);
    setLoadingOlder(false);
    setSending(false);
    setError(null);
    setActionError(null);

    void refresh();

    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let unlistenNodes: (() => void) | null = null;

    const applySingleEvent = (ev: RemoteNodeEventEnvelope) => {
      const payload = ev.payload ?? {};
      const evThreadId = typeof payload.threadId === 'string' ? payload.threadId : null;
      const matchesActive = Boolean(evThreadId && evThreadId === selectedThreadIdRef.current);

      if (ev.event === 'thread.delta') {
        if (!matchesActive || !evThreadId) return;
        const deltaInfo = extractDeltaEventInfo(payload);
        if (deltaInfo.text) {
          setStreamingDelta((prev) => prev + deltaInfo.text);
        }
        if (Array.isArray(payload.events)) {
          const eventsList = payload.events as unknown[];
          activeThreadRef.current = patchThreadDetailWithDeltaEvents(
            activeThreadRef.current,
            evThreadId,
            eventsList
          );
          setActiveThread((prev) =>
            patchThreadDetailWithDeltaEvents(prev, evThreadId, eventsList)
          );
        }
        return;
      }

      if (ev.event === 'thread.snapshot') {
        if (matchesActive && payload.thread && typeof payload.thread === 'object') {
          const snapshotThread = payload.thread as RemoteThreadDetail;
          activeThreadRef.current = snapshotThread;
          setActiveThread(snapshotThread);
          setStreamingDelta('');
        }
        scheduleDebouncedRefresh({ thread: false, list: true });
        return;
      }

      if (ev.event === 'thread.finished') {
        if (matchesActive) {
          setStreamingDelta('');
        }
        scheduleDebouncedRefresh({ thread: matchesActive, list: true });
        return;
      }

      if (ev.event === 'thread.item') {
        const patchedForCount =
          matchesActive && evThreadId
            ? patchThreadDetailWithItem(activeThreadRef.current, evThreadId, payload)
            : null;
        if (patchedForCount && patchedForCount.next !== activeThreadRef.current) {
          activeThreadRef.current = patchedForCount.next;
        }
        if (matchesActive && evThreadId) {
          setActiveThread((prev) => patchThreadDetailWithItem(prev, evThreadId, payload).next);
        }
        if (evThreadId) {
          const explicitCount =
            typeof payload.itemCount === 'number' ? payload.itemCount : undefined;
          const inferredDelta =
            patchedForCount !== null
              ? patchedForCount.countDelta
              : payload.action === 'remove' || payload.op === 'remove' || payload.removed === true
                ? -1
                : isThreadItemRecord(payload.item)
                  ? 1
                  : 0;
          setThreads((prev) =>
            prev.map((summary) => {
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
            })
          );
        }
        return;
      }

      if (ev.event === 'thread.summary_updated') {
        const extracted = extractSummaryPatch(payload, evThreadId, ev.ts);
        if (!extracted) return;
        const { threadId, patch } = extracted;
        setThreads((prev) => {
          const idx = prev.findIndex((item) => item.id === threadId);
          if (idx !== -1) {
            const next = prev.slice();
            next[idx] = { ...next[idx], ...patch, id: threadId };
            return next;
          }
          const wsMatches =
            selectedWorkspaceIdRef.current === 'all' ||
            !patch.workspaceId ||
            patch.workspaceId === selectedWorkspaceIdRef.current;
          if (wsMatches && typeof patch.title === 'string') {
            return [{ id: threadId, title: patch.title, ...patch }, ...prev];
          }
          return prev;
        });
        if (threadId === selectedThreadIdRef.current) {
          setActiveThread((prev) =>
            prev && prev.id === threadId
              ? {
                  ...prev,
                  ...(patch.title !== undefined ? { title: patch.title } : {}),
                  ...(patch.status !== undefined
                    ? { status: patch.status, running: patch.status === 'running' }
                    : {}),
                }
              : prev
          );
        }
        if (patch.status) {
          setLiveRuns((prev) => {
            if (patch.status === 'running') {
              const existing = prev.find((run) => run.threadId === threadId);
              if (existing) {
                return prev.map((run) =>
                  run.threadId === threadId
                    ? { ...run, title: patch.title ?? run.title, status: 'running' }
                    : run
                );
              }
              return [
                ...prev,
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
            return prev.filter((run) => run.threadId !== threadId);
          });
        }
        return;
      }

      if (ev.event === 'thread.approval_required' || ev.event === 'approval.requested') {
        if (!evThreadId) return;
        const approvalObj = (
          payload.approval && typeof payload.approval === 'object' && !Array.isArray(payload.approval)
            ? payload.approval
            : payload
        ) as Record<string, unknown>;
        const entry: RemotePendingApprovalInfo = {
          threadId: evThreadId,
          title: typeof payload.title === 'string' ? payload.title : 'Thread',
          profileId: typeof payload.profileId === 'string' ? payload.profileId : null,
          approval: approvalObj,
        };
        setPendingApprovals((prev) => upsertPendingApproval(prev, entry));
        if (matchesActive) {
          setActiveThread((prev) =>
            prev && prev.id === evThreadId
              ? { ...prev, pendingApproval: approvalObj, status: 'waiting' }
              : prev
          );
        }
        setThreads((prev) =>
          prev.map((summary) =>
            summary.id === evThreadId
              ? { ...summary, pendingApproval: approvalObj, status: 'waiting' }
              : summary
          )
        );
        return;
      }

      if (ev.event === 'approval.resolved') {
        if (!evThreadId) return;
        const resolvedId =
          typeof payload.approvalId === 'string'
            ? payload.approvalId
            : typeof payload.requestId === 'string'
              ? payload.requestId
              : undefined;
        setPendingApprovals((prev) => removePendingApproval(prev, evThreadId, resolvedId));
        if (matchesActive) {
          setActiveThread((prev) =>
            prev && prev.id === evThreadId ? { ...prev, pendingApproval: null } : prev
          );
        }
        setThreads((prev) =>
          prev.map((summary) =>
            summary.id === evThreadId ? { ...summary, pendingApproval: null } : summary
          )
        );
        return;
      }

      if (ev.event === 'outbox.queued') {
        if (typeof payload.pendingCount === 'number') {
          setPendingOutboxCount(Math.max(0, payload.pendingCount));
        } else if (typeof payload.count === 'number') {
          setPendingOutboxCount(Math.max(0, payload.count));
        } else {
          setPendingOutboxCount((prev) => prev + 1);
        }
        return;
      }

      if (ev.event === 'outbox.flushed') {
        const remaining =
          typeof payload.remainingCount === 'number'
            ? payload.remainingCount
            : typeof payload.pendingCount === 'number'
              ? payload.pendingCount
              : 0;
        setPendingOutboxCount(Math.max(0, remaining));
        return;
      }

      if (ev.event === 'gateway.resync_required') {
        void refresh();
      }
    };

    const replayFromCursor = async (afterSeq: number): Promise<boolean> => {
      if (typeof remoteNodeReplayEvents !== 'function') {
        return false;
      }
      if (replayInFlightRef.current) {
        return true;
      }
      replayInFlightRef.current = true;
      try {
        const activeThreadId = selectedThreadIdRef.current ?? undefined;
        const page = await remoteNodeReplayEvents(trimmedNodeId, afterSeq, activeThreadId);
        if (cancelled || !mountedRef.current || sessionEpochRef.current !== epoch) {
          return true;
        }
        if (page.resyncRequired) {
          return false;
        }
        if (Array.isArray(page.events)) {
          for (const raw of page.events) {
            if (!raw || typeof raw !== 'object') continue;
            const normalized = normalizeReplayedEvent(
              trimmedNodeId,
              raw as Record<string, unknown>
            );
            if (!normalized) continue;
            const evSeq =
              typeof normalized.seq === 'number' && Number.isFinite(normalized.seq)
                ? normalized.seq
                : null;
            if (evSeq !== null && evSeq <= lastEventSeqRef.current) {
              continue;
            }
            if (evSeq !== null) {
              lastEventSeqRef.current = Math.max(lastEventSeqRef.current, evSeq);
            }
            applySingleEvent(normalized);
          }
        }
        if (typeof page.latestSeq === 'number' && Number.isFinite(page.latestSeq)) {
          lastEventSeqRef.current = Math.max(lastEventSeqRef.current, page.latestSeq);
        }
        return true;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to replay remote node events:', err);
        return false;
      } finally {
        replayInFlightRef.current = false;
      }
    };

    const recoverOnReconnect = async () => {
      const activeThreadId = selectedThreadIdRef.current;
      if (activeThreadId && typeof callRemoteNodeRpc === 'function') {
        try {
          await callRemoteNodeRpc(trimmedNodeId, 'thread.subscribe', {
            threadId: activeThreadId,
          });
        } catch (err) {
          console.warn('[useRemoteNodeSession] Failed to resubscribe active thread:', err);
        }
      }
      if (cancelled || !mountedRef.current || sessionEpochRef.current !== epoch) return;

      const replayed = await replayFromCursor(lastEventSeqRef.current);
      if (cancelled || !mountedRef.current || sessionEpochRef.current !== epoch) return;
      if (!replayed) {
        await refresh();
      }
    };

    void onRemoteNodeEvent(async (ev: RemoteNodeEventEnvelope) => {
      if (cancelled || !mountedRef.current || sessionEpochRef.current !== epoch) return;
      if (ev.nodeId !== trimmedNodeId) return;

      const seq =
        typeof ev.seq === 'number' && Number.isFinite(ev.seq) && ev.seq > 0 ? ev.seq : null;

      if (ev.event === 'gateway.resync_required') {
        if (seq !== null) {
          lastEventSeqRef.current = Math.max(lastEventSeqRef.current, seq);
        }
        void refresh();
        return;
      }

      if (seq !== null) {
        const prevSeq = lastEventSeqRef.current;
        if (prevSeq > 0 && seq <= prevSeq) {
          return;
        }
        if (prevSeq > 0 && seq > prevSeq + 1) {
          const recovered = await replayFromCursor(prevSeq);
          if (cancelled || !mountedRef.current || sessionEpochRef.current !== epoch) return;
          if (!recovered) {
            lastEventSeqRef.current = Math.max(lastEventSeqRef.current, seq);
            void refresh();
            return;
          }
          if (seq <= lastEventSeqRef.current) {
            return;
          }
        }
        lastEventSeqRef.current = Math.max(lastEventSeqRef.current, seq);
      }

      applySingleEvent(ev);
    })
      .then((unsub) => {
        if (cancelled) {
          unsub();
        } else {
          unlisten = unsub;
        }
      })
      .catch((err) => {
        console.warn('[useRemoteNodeSession] Failed to subscribe to remote:node-event:', err);
      });

    if (typeof onRemoteNodesChanged === 'function') {
      void onRemoteNodesChanged((nodes: RemoteNodeInfo[]) => {
        if (cancelled || !mountedRef.current || sessionEpochRef.current !== epoch) return;
        const match = nodes.find((item) => item.id === trimmedNodeId);
        if (!match) return;
        if (match.hostProfile !== undefined) {
          setHostProfile(match.hostProfile ?? null);
        }
        if (typeof match.pendingOutboxCount === 'number') {
          setPendingOutboxCount(Math.max(0, match.pendingOutboxCount));
        }
        const prevStatus = nodeStatusRef.current;
        nodeStatusRef.current = match.status;
        if (prevStatus === 'reconnecting' && match.status === 'connected') {
          void recoverOnReconnect();
        }
      })
        .then((unsub) => {
          if (cancelled) {
            unsub();
          } else {
            unlistenNodes = unsub;
          }
        })
        .catch((err) => {
          console.warn('[useRemoteNodeSession] Failed to subscribe to remote:nodes-changed:', err);
        });
    }

    return () => {
      cancelled = true;
      mountedRef.current = false;
      clearPendingRefresh();
      if (unlisten) {
        unlisten();
      }
      if (unlistenNodes) {
        unlistenNodes();
      }
    };
  }, [
    clearPendingRefresh,
    initial?.threadId,
    initial?.workspaceId,
    refresh,
    scheduleDebouncedRefresh,
    trimmedNodeId,
  ]);

  const selectWorkspace = useCallback(
    async (id: string) => {
      const targetNodeId = activeNodeIdRef.current;
      const nextWorkspaceId = id.trim() || 'all';
      workspaceInitializedRef.current = true;
      selectedWorkspaceIdRef.current = nextWorkspaceId;
      const listSeq = ++listSeqRef.current;
      branchSeqRef.current += 1;
      changesSeqRef.current += 1;
      diffLoadSeqRef.current += 1;
      setSelectedWorkspaceId(nextWorkspaceId);
      setBranchInfo(null);
      setChangesUpstream(null);
      setChanges([]);
      setSelectedDiffPath(null);
      setActiveDiff(null);
      setDiffBinary(false);
      setDiffTruncated(false);
      setDiffLoading(false);
      setActionError(null);

      if (!targetNodeId) return;
      const epoch = sessionEpochRef.current;

      try {
        const listRes = await remoteNodeListThreads(
          targetNodeId,
          buildThreadListParams(nextWorkspaceId, threadFilterRef.current)
        );
        if (
          !mountedRef.current ||
          sessionEpochRef.current !== epoch ||
          listSeqRef.current !== listSeq
        ) {
          return;
        }

        const nextSummaries = Array.isArray(listRes.summaries) ? listRes.summaries : [];
        setThreads(nextSummaries);
        if (Array.isArray(listRes.liveRuns)) {
          setLiveRuns(listRes.liveRuns);
        }

        if (nextWorkspaceId !== 'all') {
          void loadWorkspaceBranchesBestEffort(targetNodeId, nextWorkspaceId, epoch);
        } else {
          setBranchInfo(null);
        }

        const stillExists = nextSummaries.some((s) => s.id === selectedThreadIdRef.current);
        if (!stillExists) {
          const fallbackThread = nextSummaries[0] ?? null;
          selectedThreadIdRef.current = fallbackThread?.id ?? null;
          setSelectedThreadId(fallbackThread?.id ?? null);
          if (fallbackThread) {
            await loadThreadInternal(
              targetNodeId,
              fallbackThread.id,
              epoch,
              fallbackThread.profileId ?? undefined
            );
          } else {
            threadLoadSeqRef.current += 1;
            setThreadLoading(false);
            setActiveThread(null);
            setStreamingDelta('');
          }
        }
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to switch remote workspace:', err);
        if (
          mountedRef.current &&
          sessionEpochRef.current === epoch &&
          listSeqRef.current === listSeq
        ) {
          setActionError(extractErrorMessage(err, 'Could not load threads for workspace.'));
        }
      }
    },
    [loadThreadInternal, loadWorkspaceBranchesBestEffort]
  );

  const setThreadFilter = useCallback(async (filter: RemoteThreadFilter) => {
    const targetNodeId = activeNodeIdRef.current;
    threadFilterRef.current = filter;
    const listSeq = ++listSeqRef.current;
    setThreadFilterState(filter);
    setActionError(null);
    if (!targetNodeId) return;
    const epoch = sessionEpochRef.current;
    try {
      const listRes = await remoteNodeListThreads(
        targetNodeId,
        buildThreadListParams(selectedWorkspaceIdRef.current, filter)
      );
      if (
        !mountedRef.current ||
        sessionEpochRef.current !== epoch ||
        listSeqRef.current !== listSeq
      ) {
        return;
      }
      setThreads(Array.isArray(listRes.summaries) ? listRes.summaries : []);
      if (Array.isArray(listRes.liveRuns)) {
        setLiveRuns(listRes.liveRuns);
      }
    } catch (err) {
      console.warn('[useRemoteNodeSession] Failed to filter remote threads:', err);
      if (
        mountedRef.current &&
        sessionEpochRef.current === epoch &&
        listSeqRef.current === listSeq
      ) {
        setActionError(extractErrorMessage(err, 'Could not filter remote threads.'));
      }
    }
  }, []);

  const selectThread = useCallback(
    async (threadId: string) => {
      const targetNodeId = activeNodeIdRef.current;
      const trimmed = threadId.trim();
      if (!targetNodeId || !trimmed) return;
      const epoch = sessionEpochRef.current;
      selectedThreadIdRef.current = trimmed;
      setSelectedThreadId(trimmed);
      setStreamingDelta('');
      setActionError(null);
      await loadThreadInternal(targetNodeId, trimmed, epoch);
    },
    [loadThreadInternal]
  );

  const loadEarlierMessages = useCallback(async (): Promise<RemoteThreadDetail | null> => {
    const targetNodeId = activeNodeIdRef.current;
    const current = activeThreadRef.current;
    const targetThreadId = current?.id ?? selectedThreadIdRef.current;
    if (!targetNodeId || !targetThreadId) return null;

    const epoch = sessionEpochRef.current;
    const olderSeq = ++loadOlderSeqRef.current;
    const currentItems = Array.isArray(current?.items) ? current.items.length : INITIAL_THREAD_TAIL_ITEMS;
    const prevTail = threadTailLimitRef.current.has(targetThreadId)
      ? threadTailLimitRef.current.get(targetThreadId) ?? null
      : Math.max(INITIAL_THREAD_TAIL_ITEMS, currentItems);
    const total = typeof current?.totalItems === 'number' ? current.totalItems : null;

    let nextTail: number | null;
    if (prevTail === null) {
      nextTail = null;
    } else {
      const candidate = prevTail + LOAD_OLDER_STEP_ITEMS;
      nextTail = total !== null && candidate >= total ? null : candidate;
    }

    threadTailLimitRef.current.set(targetThreadId, nextTail);
    setLoadingOlder(true);
    setActionError(null);
    try {
      return await loadThreadInternal(targetNodeId, targetThreadId, epoch, undefined, nextTail);
    } finally {
      if (
        mountedRef.current &&
        sessionEpochRef.current === epoch &&
        loadOlderSeqRef.current === olderSeq
      ) {
        setLoadingOlder(false);
      }
    }
  }, [loadThreadInternal]);

  const configureThread = useCallback(
    async (patch: {
      provider?: string;
      model?: string;
      mode?: string;
    }): Promise<RemoteThreadDetail | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const targetThreadId = selectedThreadIdRef.current;
      if (!targetNodeId || !targetThreadId) return null;

      const epoch = sessionEpochRef.current;
      const agentId = resolveThreadAgentId(targetThreadId);
      setActionError(null);
      try {
        const updated = await remoteNodeConfigureThread(targetNodeId, {
          threadId: targetThreadId,
          ...(agentId ? { agentId } : {}),
          ...patch,
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        if (selectedThreadIdRef.current === targetThreadId) {
          setActiveThread(updated);
        }
        void refreshListAndBootstrap(targetNodeId, epoch);
        return updated;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to configure remote thread:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not update remote thread settings.'));
        }
        return null;
      }
    },
    [refreshListAndBootstrap, resolveThreadAgentId]
  );

  const createThread = useCallback(
    async (input: CreateRemoteThreadInput): Promise<RemoteThreadDetail | null> => {
      const targetNodeId = activeNodeIdRef.current;
      if (!targetNodeId) return null;
      const epoch = sessionEpochRef.current;
      const effectiveWorkspaceId =
        input.workspaceId ??
        (selectedWorkspaceIdRef.current !== 'all' ? selectedWorkspaceIdRef.current : undefined);

      setActionError(null);
      try {
        const created = await remoteNodeCreateThread(targetNodeId, {
          ...input,
          ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;

        if (input.kind === 'agent' && threadFilterRef.current === 'all') {
          threadFilterRef.current = 'agents';
          setThreadFilterState('agents');
        }
        selectedThreadIdRef.current = created.id;
        setSelectedThreadId(created.id);
        setActiveThread(created);
        setStreamingDelta('');
        void refreshListAndBootstrap(targetNodeId, epoch);
        return created;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to create remote thread:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not create remote thread.'));
        }
        return null;
      }
    },
    [refreshListAndBootstrap]
  );

  const sendPrompt = useCallback(
    async (prompt: string): Promise<RemoteThreadSendResult | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const targetThreadId = selectedThreadIdRef.current;
      const trimmedPrompt = prompt.trim();
      if (!targetNodeId || !targetThreadId || !trimmedPrompt) return null;

      const epoch = sessionEpochRef.current;
      const agentId = resolveThreadAgentId(targetThreadId);
      setSending(true);
      setActionError(null);

      try {
        const res = await remoteNodeSendMessage(targetNodeId, {
          threadId: targetThreadId,
          prompt: trimmedPrompt,
          ...(agentId ? { agentId } : {}),
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;

        if (res.thread) {
          setActiveThread(res.thread);
        }
        setStreamingDelta('');
        void refreshListAndBootstrap(targetNodeId, epoch);
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to send prompt to remote thread:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not send message to remote thread.'));
        }
        return null;
      } finally {
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setSending(false);
        }
      }
    },
    [refreshListAndBootstrap, resolveThreadAgentId]
  );

  const cancelActiveRun = useCallback(async (): Promise<boolean> => {
    const targetNodeId = activeNodeIdRef.current;
    const targetThreadId = selectedThreadIdRef.current;
    if (!targetNodeId || !targetThreadId) return false;

    const epoch = sessionEpochRef.current;
    const agentId = resolveThreadAgentId(targetThreadId);
    setActionError(null);

    try {
      const res = await remoteNodeCancelThread(targetNodeId, targetThreadId, agentId);
      if (!mountedRef.current || sessionEpochRef.current !== epoch) return false;

      setStreamingDelta('');
      void refreshListAndBootstrap(targetNodeId, epoch);
      void loadThreadInternal(targetNodeId, targetThreadId, epoch, agentId);
      return Boolean(res.ok);
    } catch (err) {
      console.warn('[useRemoteNodeSession] Failed to cancel remote thread turn:', err);
      if (mountedRef.current && sessionEpochRef.current === epoch) {
        setActionError(extractErrorMessage(err, 'Could not cancel remote thread run.'));
      }
      return false;
    }
  }, [loadThreadInternal, refreshListAndBootstrap, resolveThreadAgentId]);

  const resolveApproval = useCallback(
    async (
      threadId: string,
      decision: RemoteApprovalDecision,
      approvalId?: string
    ): Promise<RemoteThreadDetail | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const trimmedThreadId = threadId.trim();
      if (!targetNodeId || !trimmedThreadId) return null;

      const epoch = sessionEpochRef.current;
      setActionError(null);

      try {
        const updated = await remoteNodeApprove(targetNodeId, {
          threadId: trimmedThreadId,
          decision,
          ...(approvalId ? { approvalId, requestId: approvalId } : {}),
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;

        if (selectedThreadIdRef.current === trimmedThreadId) {
          setActiveThread(updated);
        }
        setPendingApprovals((prev) => prev.filter((item) => item.threadId !== trimmedThreadId));
        void refreshListAndBootstrap(targetNodeId, epoch);
        return updated;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to resolve remote approval:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not submit approval decision.'));
        }
        return null;
      }
    },
    [refreshListAndBootstrap]
  );

  const loadChanges = useCallback(
    async (workspaceId?: string): Promise<RemoteWorkspaceChangeEntry[]> => {
      const targetNodeId = activeNodeIdRef.current;
      const candidateWs =
        workspaceId?.trim() ||
        (selectedWorkspaceIdRef.current !== 'all'
          ? selectedWorkspaceIdRef.current
          : workspacesRef.current[0]?.id);
      if (!targetNodeId || !candidateWs || candidateWs === 'all') {
        if (mountedRef.current) {
          setChanges([]);
        }
        return [];
      }

      const epoch = sessionEpochRef.current;
      const changesSeq = ++changesSeqRef.current;
      setActionError(null);

      try {
        const result = await remoteNodeWorkspaceChanges(targetNodeId, candidateWs);
        if (
          !mountedRef.current ||
          sessionEpochRef.current !== epoch ||
          changesSeqRef.current !== changesSeq
        ) {
          return [];
        }

        const normalized = normalizeWorkspaceChanges(result);
        setChanges(normalized);
        setChangesUpstream(result.upstream ?? null);
        if (result.branch !== undefined) {
          setBranchInfo((prev) =>
            prev
              ? { ...prev, current: result.branch ?? prev.current }
              : { current: result.branch ?? null, branches: result.branch ? [result.branch] : [] }
          );
        }
        return normalized;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to load remote workspace changes:', err);
        if (
          mountedRef.current &&
          sessionEpochRef.current === epoch &&
          changesSeqRef.current === changesSeq
        ) {
          setActionError(extractErrorMessage(err, 'Could not load remote workspace changes.'));
        }
        return [];
      }
    },
    []
  );

  const selectDiffFile = useCallback(
    async (path: string, untracked?: boolean): Promise<string | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const trimmedPath = path.trim();
      const targetWs =
        selectedWorkspaceIdRef.current !== 'all'
          ? selectedWorkspaceIdRef.current
          : workspacesRef.current[0]?.id;
      if (!targetNodeId || !targetWs || !trimmedPath) return null;

      const epoch = sessionEpochRef.current;
      const seq = ++diffLoadSeqRef.current;

      setSelectedDiffPath(trimmedPath);
      setDiffLoading(true);
      setDiffBinary(false);
      setDiffTruncated(false);
      setActionError(null);

      try {
        const res = await remoteNodeFileDiff(targetNodeId, targetWs, trimmedPath, untracked);
        if (
          !mountedRef.current ||
          sessionEpochRef.current !== epoch ||
          diffLoadSeqRef.current !== seq
        ) {
          return null;
        }
        const diffText = extractFileDiffText(res);
        setActiveDiff(diffText);
        setDiffBinary(Boolean(res.binary));
        setDiffTruncated(Boolean(res.truncated));
        return diffText;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to load remote file diff:', err);
        if (
          mountedRef.current &&
          sessionEpochRef.current === epoch &&
          diffLoadSeqRef.current === seq
        ) {
          setActiveDiff(null);
          setActionError(extractErrorMessage(err, 'Could not load file diff.'));
        }
        return null;
      } finally {
        if (
          mountedRef.current &&
          sessionEpochRef.current === epoch &&
          diffLoadSeqRef.current === seq
        ) {
          setDiffLoading(false);
        }
      }
    },
    []
  );

  const loadOverview = useCallback(async (workspaceId?: string): Promise<void> => {
    const targetNodeId = activeNodeIdRef.current;
    if (!targetNodeId) return;
    const epoch = sessionEpochRef.current;
    const seq = ++overviewSeqRef.current;
    const scopedWorkspaceId =
      workspaceId?.trim() ||
      (selectedWorkspaceIdRef.current !== 'all' ? selectedWorkspaceIdRef.current : undefined);

    setOverviewLoading(true);
    try {
      const [ctxRes, subRes, pbRes, campRes] = await Promise.allSettled([
        remoteNodeContextSummary(targetNodeId, scopedWorkspaceId),
        remoteNodeListSubagents(targetNodeId, {
          ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
          limit: 40,
        }),
        remoteNodeListPlaybooks(targetNodeId),
        remoteNodeListCampaigns(targetNodeId),
      ]);

      if (
        !mountedRef.current ||
        sessionEpochRef.current !== epoch ||
        overviewSeqRef.current !== seq
      ) {
        return;
      }

      if (ctxRes.status === 'fulfilled') {
        setContextSummary(ctxRes.value ?? null);
      } else {
        console.warn('[useRemoteNodeSession] Optional context.summary unavailable:', ctxRes.reason);
      }

      if (subRes.status === 'fulfilled') {
        setSubagentsSnapshot(subRes.value ?? null);
      } else {
        console.warn('[useRemoteNodeSession] Optional subagent.list unavailable:', subRes.reason);
      }

      if (pbRes.status === 'fulfilled') {
        setPlaybooks(Array.isArray(pbRes.value?.playbooks) ? pbRes.value.playbooks : []);
        setPlaybookRuns(Array.isArray(pbRes.value?.runs) ? pbRes.value.runs : []);
      } else {
        console.warn('[useRemoteNodeSession] Optional agent.playbooks.list unavailable:', pbRes.reason);
      }

      if (campRes.status === 'fulfilled') {
        setCampaigns(Array.isArray(campRes.value?.campaigns) ? campRes.value.campaigns : []);
      } else {
        console.warn('[useRemoteNodeSession] Optional campaign.list unavailable:', campRes.reason);
      }
    } finally {
      if (
        mountedRef.current &&
        sessionEpochRef.current === epoch &&
        overviewSeqRef.current === seq
      ) {
        setOverviewLoading(false);
      }
    }
  }, []);

  const stopSubagent = useCallback(
    async (threadId: string, subagentId: string): Promise<boolean> => {
      const targetNodeId = activeNodeIdRef.current;
      if (!targetNodeId || !threadId.trim() || !subagentId.trim()) return false;
      const epoch = sessionEpochRef.current;
      setActionError(null);
      try {
        const res = await remoteNodeStopSubagent(targetNodeId, threadId, subagentId);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return false;
        if (!res.ok && res.error) {
          setActionError(res.error);
          return false;
        }
        void loadOverview();
        return Boolean(res.ok);
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to stop remote subagent:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not stop remote subagent.'));
        }
        return false;
      }
    },
    [loadOverview]
  );

  const runPlaybook = useCallback(
    async (playbookId: string, workspaceId?: string): Promise<boolean> => {
      const targetNodeId = activeNodeIdRef.current;
      if (!targetNodeId || !playbookId.trim()) return false;
      const epoch = sessionEpochRef.current;
      const targetWs =
        workspaceId?.trim() ||
        (selectedWorkspaceIdRef.current !== 'all' ? selectedWorkspaceIdRef.current : undefined);
      setActionError(null);
      try {
        const res = await remoteNodeRunPlaybook(targetNodeId, {
          playbookId,
          ...(targetWs ? { workspaceId: targetWs } : {}),
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return false;
        void refreshListAndBootstrap(targetNodeId, epoch);
        void loadOverview(targetWs);
        return Boolean(res.ok);
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to run remote playbook:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not run remote playbook.'));
        }
        return false;
      }
    },
    [loadOverview, refreshListAndBootstrap]
  );

  const controlCampaign = useCallback(
    async (campaignId: string, action: 'start' | 'pause' | 'resume'): Promise<boolean> => {
      const targetNodeId = activeNodeIdRef.current;
      if (!targetNodeId || !campaignId.trim()) return false;
      const epoch = sessionEpochRef.current;
      setActionError(null);
      try {
        const res = await remoteNodeCampaignAction(targetNodeId, action, campaignId);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return false;
        if (res.campaign) {
          const updated = res.campaign;
          setCampaigns((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        } else {
          void loadOverview();
        }
        return true;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to update remote campaign:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not update remote campaign.'));
        }
        return false;
      }
    },
    [loadOverview]
  );

  const gitFetchWorkspace = useCallback(
    async (workspaceId?: string): Promise<RemoteWorkspaceGitFetchResult | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const targetWs =
        workspaceId?.trim() ||
        (selectedWorkspaceIdRef.current !== 'all'
          ? selectedWorkspaceIdRef.current
          : workspacesRef.current[0]?.id);
      if (!targetNodeId || !targetWs) return null;
      const epoch = sessionEpochRef.current;
      setActionError(null);
      setGitActionBusy('fetch');
      try {
        const res = await remoteNodeGitFetch(targetNodeId, targetWs);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        setChangesUpstream({ ahead: res.ahead ?? 0, behind: res.behind ?? 0 });
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to run workspace.git_fetch:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not fetch remote workspace.'));
        }
        return null;
      } finally {
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setGitActionBusy(null);
        }
      }
    },
    []
  );

  const gitPullWorkspace = useCallback(
    async (workspaceId?: string): Promise<RemoteWorkspaceGitPullResult | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const targetWs =
        workspaceId?.trim() ||
        (selectedWorkspaceIdRef.current !== 'all'
          ? selectedWorkspaceIdRef.current
          : workspacesRef.current[0]?.id);
      if (!targetNodeId || !targetWs) return null;
      const epoch = sessionEpochRef.current;
      setActionError(null);
      setGitActionBusy('pull');
      try {
        const res = await remoteNodeGitPull(targetNodeId, targetWs);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        setChangesUpstream({ ahead: res.ahead ?? 0, behind: res.behind ?? 0 });
        void refreshListAndBootstrap(targetNodeId, epoch);
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to run workspace.git_pull:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not pull remote workspace.'));
        }
        return null;
      } finally {
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setGitActionBusy(null);
        }
      }
    },
    [refreshListAndBootstrap]
  );

  const checkNodeUpdate = useCallback(
    async (workspaceId?: string): Promise<RemoteNodeUpdateResult | null> => {
      const targetNodeId = activeNodeIdRef.current;
      if (!targetNodeId) return null;
      const targetWs =
        workspaceId?.trim() ||
        (selectedWorkspaceIdRef.current !== 'all'
          ? selectedWorkspaceIdRef.current
          : workspacesRef.current[0]?.id);
      const epoch = sessionEpochRef.current;
      setActionError(null);
      setGitActionBusy('update_status');
      try {
        const res = await remoteNodeUpdate(targetNodeId, 'status', targetWs);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        setNodeUpdateStatus(res);
        setChangesUpstream({ ahead: res.ahead ?? 0, behind: res.behind ?? 0 });
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to check system.node_update status:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not check remote node update status.'));
        }
        return null;
      } finally {
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setGitActionBusy(null);
        }
      }
    },
    []
  );

  const runNodeUpdate = useCallback(
    async (workspaceId?: string): Promise<RemoteNodeUpdateResult | null> => {
      const targetNodeId = activeNodeIdRef.current;
      if (!targetNodeId) return null;
      const targetWs =
        workspaceId?.trim() ||
        (selectedWorkspaceIdRef.current !== 'all'
          ? selectedWorkspaceIdRef.current
          : workspacesRef.current[0]?.id);
      const epoch = sessionEpochRef.current;
      setActionError(null);
      setGitActionBusy('update_pull');
      try {
        const res = await remoteNodeUpdate(targetNodeId, 'pull_and_check', targetWs);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        setNodeUpdateStatus(res);
        setChangesUpstream({ ahead: res.ahead ?? 0, behind: res.behind ?? 0 });
        void refreshListAndBootstrap(targetNodeId, epoch);
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to run system.node_update:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not run remote node update.'));
        }
        return null;
      } finally {
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setGitActionBusy(null);
        }
      }
    },
    [refreshListAndBootstrap]
  );

  const pullBackActiveThread = useCallback(
    async (opts?: {
      localWorkspaceId?: string;
      includeDirty?: boolean;
      createWorktree?: boolean;
    }): Promise<RemoteThreadPullBackResult | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const targetThreadId = selectedThreadIdRef.current;
      if (!targetNodeId || !targetThreadId) return null;

      const epoch = sessionEpochRef.current;
      setActionError(null);
      try {
        const res = await pullBackRemoteThread({
          nodeId: targetNodeId,
          remoteThreadId: targetThreadId,
          ...(opts ?? {}),
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to pull back remote thread:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not pull back remote thread.'));
        }
        return null;
      }
    },
    []
  );

  const renameThread = useCallback(
    async (
      threadId: string,
      title: string
    ): Promise<{ ok: boolean; threadId: string; title: string } | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const trimmedThreadId = threadId.trim();
      const trimmedTitle = title.trim();
      if (!targetNodeId || !trimmedThreadId || !trimmedTitle) return null;

      const epoch = sessionEpochRef.current;
      setActionError(null);
      try {
        const res = await renameRemoteThread(targetNodeId, trimmedThreadId, trimmedTitle);
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        const nextTitle = res.title || trimmedTitle;
        setThreads((prev) =>
          prev.map((summary) =>
            summary.id === trimmedThreadId ? { ...summary, title: nextTitle } : summary
          )
        );
        if (selectedThreadIdRef.current === trimmedThreadId) {
          setActiveThread((prev) =>
            prev && prev.id === trimmedThreadId ? { ...prev, title: nextTitle } : prev
          );
        }
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to rename remote thread:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not rename remote thread.'));
        }
        return null;
      }
    },
    []
  );

  const cloneWorkspace = useCallback(
    async (params: {
      gitUrl: string;
      directoryName?: string;
      branch?: string;
    }): Promise<Record<string, unknown> | null> => {
      const targetNodeId = activeNodeIdRef.current;
      const trimmedUrl = params.gitUrl.trim();
      if (!targetNodeId || !trimmedUrl) return null;

      const epoch = sessionEpochRef.current;
      setActionError(null);
      try {
        const res = await cloneWorkspaceOnRemoteNode({
          nodeId: targetNodeId,
          gitUrl: trimmedUrl,
          ...(params.directoryName?.trim()
            ? { directoryName: params.directoryName.trim() }
            : {}),
          ...(params.branch?.trim() ? { branch: params.branch.trim() } : {}),
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return null;
        void refreshListAndBootstrap(targetNodeId, epoch);
        return res;
      } catch (err) {
        console.warn('[useRemoteNodeSession] Failed to clone workspace on remote node:', err);
        if (mountedRef.current && sessionEpochRef.current === epoch) {
          setActionError(extractErrorMessage(err, 'Could not clone workspace on remote node.'));
        }
        return null;
      }
    },
    [refreshListAndBootstrap]
  );

  const clearError = useCallback(() => {
    setError(null);
    setActionError(null);
  }, []);

  return {
    bootstrap,
    hostProfile,
    pendingOutboxCount,
    workspaces,
    agents,
    liveRuns,
    pendingApprovals,
    selectedWorkspaceId,
    threadFilter,
    threads,
    selectedThreadId,
    activeThread,
    streamingDelta,
    branchInfo,
    changesUpstream,
    changes,
    selectedDiffPath,
    activeDiff,
    diffBinary,
    diffTruncated,
    diffLoading,
    contextSummary,
    subagentsSnapshot,
    playbooks,
    playbookRuns,
    campaigns,
    overviewLoading,
    nodeUpdateStatus,
    gitActionBusy,
    loading,
    threadLoading,
    loadingOlder,
    sending,
    error,
    actionError,
    refresh,
    loadOverview,
    stopSubagent,
    runPlaybook,
    controlCampaign,
    gitFetchWorkspace,
    gitPullWorkspace,
    checkNodeUpdate,
    runNodeUpdate,
    pullBackActiveThread,
    renameThread,
    cloneWorkspace,
    selectWorkspace,
    setThreadFilter,
    selectThread,
    loadEarlierMessages,
    createThread,
    configureThread,
    sendPrompt,
    cancelActiveRun,
    resolveApproval,
    loadChanges,
    selectDiffFile,
    clearError,
  };
}
