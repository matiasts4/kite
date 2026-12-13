import { useCallback, useEffect, useRef, useState } from 'react';
import {
  onRemoteNodeEvent,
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
  remoteNodeRunPlaybook,
  remoteNodeSendMessage,
  remoteNodeStopSubagent,
  remoteNodeUpdate,
  remoteNodeWorkspaceBranches,
  remoteNodeWorkspaceChanges,
  type RemoteAgentInfo,
  type RemoteApprovalDecision,
  type RemoteBootstrapPayload,
  type RemoteCampaignInfo,
  type RemoteContextSummaryResult,
  type RemoteLiveRunInfo,
  type RemoteNodeEventEnvelope,
  type RemoteNodeUpdateResult,
  type RemotePendingApprovalInfo,
  type RemotePlaybookInfo,
  type RemotePlaybookRunInfo,
  type RemoteSubagentListResult,
  type RemoteThreadDetail,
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
  type UseRemoteNodeSessionResult,
} from './remoteNodeSessionUtils';

export {
  extractFileDiffText,
  normalizeWorkspaceChanges,
  type CreateRemoteThreadInput,
  type RemoteThreadFilter,
  type UseRemoteNodeSessionInitial,
  type UseRemoteNodeSessionResult,
} from './remoteNodeSessionUtils';

const EVENT_REFRESH_DEBOUNCE_MS = 45;
const INITIAL_THREAD_TAIL_ITEMS = 120;
const LOAD_OLDER_STEP_ITEMS = 200;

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

    if (!trimmedNodeId) {
      setBootstrap(null);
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

    void onRemoteNodeEvent((ev: RemoteNodeEventEnvelope) => {
      if (cancelled || !mountedRef.current || sessionEpochRef.current !== epoch) return;
      if (ev.nodeId !== trimmedNodeId) return;

      const payload = ev.payload ?? {};
      const evThreadId = typeof payload.threadId === 'string' ? payload.threadId : null;
      const matchesActive = Boolean(evThreadId && evThreadId === selectedThreadIdRef.current);

      if (ev.event === 'thread.delta') {
        if (!matchesActive) return;
        const deltaInfo = extractDeltaEventInfo(payload);
        if (deltaInfo.text) {
          setStreamingDelta((prev) => prev + deltaInfo.text);
        }
        if (deltaInfo.needsThreadRefresh) {
          scheduleDebouncedRefresh({ thread: true, list: false });
        }
        return;
      }

      if (ev.event === 'thread.snapshot') {
        if (matchesActive && payload.thread && typeof payload.thread === 'object') {
          setActiveThread(payload.thread as RemoteThreadDetail);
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

      if (
        ev.event === 'thread.item' ||
        ev.event === 'thread.approval_required' ||
        ev.event === 'approval.requested' ||
        ev.event === 'approval.resolved'
      ) {
        scheduleDebouncedRefresh({ thread: matchesActive, list: true });
        return;
      }

      if (ev.event === 'thread.summary_updated') {
        scheduleDebouncedRefresh({ thread: false, list: true });
      }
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

    return () => {
      cancelled = true;
      mountedRef.current = false;
      clearPendingRefresh();
      if (unlisten) {
        unlisten();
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

  const clearError = useCallback(() => {
    setError(null);
    setActionError(null);
  }, []);

  return {
    bootstrap,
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
