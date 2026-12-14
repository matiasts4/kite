import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cloneWorkspaceOnRemoteNode,
  pullBackRemoteThread,
  remoteNodeApprove,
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
  remoteNodeRunPlaybook,
  remoteNodeSendMessage,
  remoteNodeStopSubagent,
  remoteNodeUpdate,
  remoteNodeWorkspaceBranches,
  remoteNodeWorkspaceChanges,
  renameRemoteThread,
  type HostProfile,
  type RemoteApprovalDecision,
  type RemoteCampaignInfo,
  type RemoteContextSummaryResult,
  type RemoteNodeUpdateResult,
  type RemotePlaybookInfo,
  type RemotePlaybookRunInfo,
  type RemoteRepoFreshness,
  type RemoteSubagentListResult,
  type RemoteThreadDetail,
  type RemoteThreadPullBackResult,
  type RemoteThreadSendResult,
  type RemoteWorkspaceBranchesResult,
  type RemoteWorkspaceChangeEntry,
  type RemoteWorkspaceFastForwardResult,
  type RemoteWorkspaceGitFetchResult,
  type RemoteWorkspaceGitPullResult,
} from '../lib/ipc/remote';
import {
  remoteNodeStore,
  useRemoteNodeCache,
  useRemoteRepoFreshness,
  type RemoteNodeSyncState,
} from '../lib/remote/remoteNodeStore';
import {
  buildThreadListParams,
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
  syncState?: RemoteNodeSyncState;
  isThreadRevalidating?: boolean;
  prefetchThread?: (threadId: string) => Promise<void>;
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
  repoFreshness?: RemoteRepoFreshness | null;
  repoFreshnessLoading?: boolean;
  fastForwardingWorkspace?: boolean;
  repoFreshnessError?: string | null;
  refreshRepoFreshness?: (workspaceId?: string) => Promise<RemoteRepoFreshness | null>;
  fastForwardWorkspace?: (workspaceId?: string) => Promise<RemoteWorkspaceFastForwardResult | null>;
}

const INITIAL_THREAD_TAIL_ITEMS = 120;
const LOAD_OLDER_STEP_ITEMS = 200;
const EMPTY_ARRAY: never[] = [];

/**
 * Reactive session controller for a selected BYO Remote Node (`kite-remote/v1`).
 * Backed by the singleton `remoteNodeStore` cache so workspaces, thread lists, and
 * thread details survive unmounts and switch instantaneously without flicker.
 */
export function useRemoteNodeSession(
  nodeId: string | null,
  initial?: UseRemoteNodeSessionInitial
): UseRemoteNodeSessionResult {
  const trimmedNodeId = nodeId?.trim() || null;
  const storeEntry = useRemoteNodeCache(trimmedNodeId);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(
    initial?.workspaceId?.trim() || 'all'
  );
  const [threadFilter, setThreadFilterState] = useState<RemoteThreadFilter>('all');
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(
    initial?.threadId?.trim() || null
  );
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
  const [gitActionBusy, setGitActionBusy] = useState<
    'fetch' | 'pull' | 'update_status' | 'update_pull' | null
  >(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [threadLoading, setThreadLoading] = useState<boolean>(false);
  const [loadingOlder, setLoadingOlder] = useState<boolean>(false);
  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const bootstrap = storeEntry?.bootstrap ?? null;
  const workspaces = storeEntry?.workspaces ?? EMPTY_ARRAY;
  const agents = storeEntry?.agents ?? EMPTY_ARRAY;
  const liveRuns = storeEntry?.liveRuns ?? EMPTY_ARRAY;
  const pendingApprovals = storeEntry?.pendingApprovals ?? EMPTY_ARRAY;
  const threads = storeEntry?.threads ?? EMPTY_ARRAY;
  const hostProfile = storeEntry?.hostProfile ?? null;
  const pendingOutboxCount = storeEntry?.pendingOutboxCount ?? 0;
  const syncState: RemoteNodeSyncState = storeEntry?.syncState ?? 'idle';

  const activeThreadEntry = useMemo(
    () => (selectedThreadId ? storeEntry?.threadDetails[selectedThreadId] ?? null : null),
    [selectedThreadId, storeEntry?.threadDetails]
  );
  const activeThread = activeThreadEntry?.detail ?? null;
  const streamingDelta = activeThreadEntry?.streamingDelta ?? '';
  const isThreadRevalidating = Boolean(activeThreadEntry?.syncing);

  const effectiveFreshnessWorkspaceId = useMemo(() => {
    if (selectedWorkspaceId && selectedWorkspaceId !== 'all') return selectedWorkspaceId;
    if (activeThread?.workspaceId && activeThread.workspaceId !== 'all') {
      return activeThread.workspaceId;
    }
    return null;
  }, [selectedWorkspaceId, activeThread?.workspaceId]);

  const freshnessState = useRemoteRepoFreshness(trimmedNodeId, effectiveFreshnessWorkspaceId);

  useEffect(() => {
    if (
      !trimmedNodeId ||
      !effectiveFreshnessWorkspaceId ||
      syncState === 'offline' ||
      syncState === 'error'
    ) {
      return;
    }
    void remoteNodeStore.fetchRepoFreshness(trimmedNodeId, effectiveFreshnessWorkspaceId);
  }, [trimmedNodeId, effectiveFreshnessWorkspaceId, syncState]);

  const refreshRepoFreshness = useCallback(
    async (workspaceIdOverride?: string): Promise<RemoteRepoFreshness | null> => {
      const targetWs = (workspaceIdOverride ?? effectiveFreshnessWorkspaceId)?.trim();
      if (!trimmedNodeId || !targetWs || targetWs === 'all') return null;
      return remoteNodeStore.fetchRepoFreshness(trimmedNodeId, targetWs);
    },
    [trimmedNodeId, effectiveFreshnessWorkspaceId]
  );

  const fastForwardWorkspace = useCallback(
    async (workspaceIdOverride?: string): Promise<RemoteWorkspaceFastForwardResult | null> => {
      const targetWs = (workspaceIdOverride ?? effectiveFreshnessWorkspaceId)?.trim();
      if (!trimmedNodeId || !targetWs || targetWs === 'all') return null;
      return remoteNodeStore.fastForwardWorkspace(trimmedNodeId, targetWs);
    },
    [trimmedNodeId, effectiveFreshnessWorkspaceId]
  );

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
  const threadsRef = useRef(threads);
  const selectedThreadIdRef = useRef<string | null>(selectedThreadId);
  const activeThreadRef = useRef<RemoteThreadDetail | null>(activeThread);
  const workspacesRef = useRef(workspaces);

  activeNodeIdRef.current = trimmedNodeId;
  selectedWorkspaceIdRef.current = selectedWorkspaceId;
  threadFilterRef.current = threadFilter;
  threadsRef.current = threads;
  selectedThreadIdRef.current = selectedThreadId;
  activeThreadRef.current = activeThread;
  workspacesRef.current = workspaces;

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
      explicitTailItems?: number | null,
      force = false
    ): Promise<RemoteThreadDetail | null> => {
      const seq = ++threadLoadSeqRef.current;
      const effectiveTail =
        explicitTailItems !== undefined
          ? explicitTailItems
          : threadTailLimitRef.current.has(threadId)
            ? (threadTailLimitRef.current.get(threadId) ?? null)
            : INITIAL_THREAD_TAIL_ITEMS;

      const hasCached = Boolean(remoteNodeStore.getNodeEntry(targetNodeId)?.threadDetails[threadId]);
      if (mountedRef.current && !hasCached) {
        setThreadLoading(true);
      }

      try {
        const agentId = explicitAgentId ?? resolveThreadAgentId(threadId);
        const detail = await remoteNodeStore.loadThread(targetNodeId, threadId, {
          force,
          tailItems: effectiveTail,
          ...(agentId ? { agentId } : {}),
        });
        if (
          !mountedRef.current ||
          sessionEpochRef.current !== epoch ||
          threadLoadSeqRef.current !== seq
        ) {
          return null;
        }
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
        const entry = await remoteNodeStore.bootstrapNode(targetNodeId, {
          force: true,
          workspaceId: selectedWorkspaceIdRef.current,
          filter: threadFilterRef.current,
        });
        if (!mountedRef.current || sessionEpochRef.current !== epoch) return;
        if (!entry && listSeqRef.current === listSeq) {
          const storeErr = remoteNodeStore.getNodeEntry(targetNodeId)?.error;
          setActionError(storeErr || 'Could not refresh remote node state.');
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

  const refresh = useCallback(async () => {
    const targetNodeId = activeNodeIdRef.current;
    if (!targetNodeId) return;
    const epoch = sessionEpochRef.current;

    const hasCachedBootstrap = Boolean(remoteNodeStore.getNodeEntry(targetNodeId)?.workspaces.length);
    if (mountedRef.current) {
      if (!hasCachedBootstrap) {
        setLoading(true);
      }
      setError(null);
    }

    try {
      const entry = await remoteNodeStore.bootstrapNode(targetNodeId, {
        force: true,
        skipList: true,
      });
      if (!mountedRef.current || sessionEpochRef.current !== epoch) return;
      if (!entry) {
        const storeErr = remoteNodeStore.getNodeEntry(targetNodeId)?.error;
        setError(storeErr || 'Could not connect to remote node session.');
        return;
      }

      const nextWorkspaces = entry.workspaces;
      let targetWorkspaceId = selectedWorkspaceIdRef.current;
      if (!workspaceInitializedRef.current) {
        workspaceInitializedRef.current = true;
        targetWorkspaceId = nextWorkspaces[0]?.id ?? 'all';
        selectedWorkspaceIdRef.current = targetWorkspaceId;
        setSelectedWorkspaceId(targetWorkspaceId);
      }

      const listSeq = ++listSeqRef.current;
      const nextSummaries = await remoteNodeStore.refreshThreadList(
        targetNodeId,
        targetWorkspaceId,
        threadFilterRef.current
      );
      if (!mountedRef.current || sessionEpochRef.current !== epoch || listSeqRef.current !== listSeq) {
        return;
      }

      if (targetWorkspaceId !== 'all') {
        void loadWorkspaceBranchesBestEffort(targetNodeId, targetWorkspaceId, epoch);
      } else {
        setBranchInfo(null);
      }

      const candidateThreadId = selectedThreadIdRef.current ?? nextSummaries[0]?.id ?? null;
      remoteNodeStore.setActiveThread(targetNodeId, candidateThreadId);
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

    threadTailLimitRef.current.clear();

    if (!trimmedNodeId) {
      setSelectedWorkspaceId('all');
      threadFilterRef.current = 'all';
      setThreadFilterState('all');
      setSelectedThreadId(null);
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
      };
    }

    const initWs = initial?.workspaceId?.trim();
    const initThread = initial?.threadId?.trim();
    workspaceInitializedRef.current = Boolean(initWs);
    selectedWorkspaceIdRef.current = initWs || 'all';
    selectedThreadIdRef.current = initThread || null;
    threadFilterRef.current = 'all';

    remoteNodeStore.setListQuery(trimmedNodeId, initWs || 'all', 'all');
    remoteNodeStore.setActiveThread(trimmedNodeId, initThread || null);

    setSelectedWorkspaceId(initWs || 'all');
    setThreadFilterState('all');
    setSelectedThreadId(initThread || null);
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

    return () => {
      mountedRef.current = false;
    };
  }, [
    initial?.threadId,
    initial?.workspaceId,
    refresh,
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
      remoteNodeStore.setListQuery(targetNodeId, nextWorkspaceId, threadFilterRef.current);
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
        remoteNodeStore.setThreadList(
          targetNodeId,
          nextSummaries,
          Array.isArray(listRes.liveRuns) ? listRes.liveRuns : undefined
        );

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
          remoteNodeStore.setActiveThread(targetNodeId, fallbackThread?.id ?? null);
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
    remoteNodeStore.setListQuery(targetNodeId, selectedWorkspaceIdRef.current, filter);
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
      remoteNodeStore.setThreadList(
        targetNodeId,
        Array.isArray(listRes.summaries) ? listRes.summaries : [],
        Array.isArray(listRes.liveRuns) ? listRes.liveRuns : undefined
      );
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
      remoteNodeStore.setActiveThread(targetNodeId, trimmed);
      setActionError(null);
      await loadThreadInternal(targetNodeId, trimmed, epoch);
    },
    [loadThreadInternal]
  );

  const prefetchThread = useCallback(async (threadId: string) => {
    const targetNodeId = activeNodeIdRef.current;
    const trimmed = threadId.trim();
    if (!targetNodeId || !trimmed) return;
    await remoteNodeStore.prefetchThread(targetNodeId, trimmed);
  }, []);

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
      return await loadThreadInternal(targetNodeId, targetThreadId, epoch, undefined, nextTail, true);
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
        remoteNodeStore.upsertThreadDetail(targetNodeId, updated);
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
          remoteNodeStore.setListQuery(targetNodeId, selectedWorkspaceIdRef.current, 'agents');
        }
        selectedThreadIdRef.current = created.id;
        setSelectedThreadId(created.id);
        remoteNodeStore.setActiveThread(targetNodeId, created.id);
        remoteNodeStore.upsertThreadDetail(targetNodeId, created, { clearDelta: true });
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
          remoteNodeStore.upsertThreadDetail(targetNodeId, res.thread, { clearDelta: true });
        }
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

      void refreshListAndBootstrap(targetNodeId, epoch);
      void loadThreadInternal(targetNodeId, targetThreadId, epoch, agentId, undefined, true);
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

        remoteNodeStore.upsertThreadDetail(targetNodeId, updated);
        remoteNodeStore.clearThreadApproval(targetNodeId, trimmedThreadId);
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
        remoteNodeStore.updateThreadSummary(targetNodeId, trimmedThreadId, { title: nextTitle });
        const cached = remoteNodeStore.getNodeEntry(targetNodeId)?.threadDetails[trimmedThreadId];
        if (cached) {
          remoteNodeStore.upsertThreadDetail(targetNodeId, {
            ...cached.detail,
            title: nextTitle,
          });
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
    if (activeNodeIdRef.current) {
      remoteNodeStore.clearError(activeNodeIdRef.current);
    }
  }, []);

  return {
    bootstrap,
    hostProfile,
    pendingOutboxCount,
    syncState,
    isThreadRevalidating,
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
    prefetchThread,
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
    repoFreshness: freshnessState.freshness,
    repoFreshnessLoading: freshnessState.loading,
    fastForwardingWorkspace: freshnessState.fastForwarding,
    repoFreshnessError: freshnessState.error,
    refreshRepoFreshness,
    fastForwardWorkspace,
  };
}
