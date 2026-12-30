import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SlidersHorizontal, Waypoints } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import {
  cancelChatTurn,
  getThreadSubagentDetail,
  respondChatApproval,
  stopSubagentRun,
  type GlobalSubagentEntry,
} from '../../../lib/ipc/chat';
import { openSettingsTab } from '../../../lib/settingsNav';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import {
  openSubagentInWorkbench,
  type OpenRightDockSubagentDetail,
} from '../../../lib/subagentNav';
import type { SwarmMember, Workspace } from '../../../types';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { applySubagentEvent } from '../chat/hooks/useSubagentEvents';
import { AllThreadsAgentsView } from './AllThreadsAgentsView';
import { GlobalSubagentsView } from './GlobalSubagentsView';
import { SubagentInspectorHeader } from './SubagentInspectorHeader';
import { SubagentRunsOverview } from './SubagentRunsOverview';
import { SubagentStepStream } from './SubagentStepStream';
import { SwarmBoardInspector } from './SwarmBoardInspector';
import { formatInspectorModelName } from './swarmBoardHelpers';
import {
  filterInspectorSteps,
  formatSubagentDisplayTitle,
  isRunActive,
  resolveRequestedRunId,
  type InspectorMode,
  type InspectorScope,
} from './subagentInspectorHelpers';
import {
  focusAllThreadsEntry,
  useAllThreadsAgents,
} from './useAllThreadsAgents';
import { useGlobalSubagents } from './useGlobalSubagents';
import { useSubagentInspectorThread } from './useSubagentInspectorThread';
import '../chat.css';
import './subagents.css';

export { filterInspectorSteps };

export interface SubagentInspectorViewProps {
  workspaceId: string | null;
  workspaces?: Workspace[];
  selectedThreadId?: string | null;
  requestedTarget?: OpenRightDockSubagentDetail | null;
  initialScope?: InspectorScope;
  /** Gates background IPC polling when the inspector host is hidden/inactive. */
  enabled?: boolean;
  /** Defers background IPC refreshes while the host dock is mid-transition so frames stay smooth. */
  deferRefresh?: boolean;
  onClearTarget?: () => void;
  onStartAgent?: () => void;
}

export const SubagentInspectorView: React.FC<SubagentInspectorViewProps> = ({
  workspaceId,
  workspaces = [],
  selectedThreadId = null,
  requestedTarget = null,
  initialScope,
  enabled = true,
  deferRefresh = false,
  onClearTarget,
  onStartAgent,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const reduceMotion = useReducedMotion();

  const [scope, setScope] = useState<InspectorScope>(
    () => initialScope ?? (requestedTarget ? 'thread' : 'all'),
  );
  const [includeHistory, setIncludeHistory] = useState(false);
  const [globalTarget, setGlobalTarget] = useState<OpenRightDockSubagentDetail | null>(null);
  const [globalReturnScope, setGlobalReturnScope] = useState<'all' | 'subagents'>('all');
  const [mode, setMode] = useState<InspectorMode>('subagent');
  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(() =>
    resolveRequestedRunId(requestedTarget),
  );
  const [fromSwarmRoster, setFromSwarmRoster] = useState(false);
  const [briefOverride, setBriefOverride] = useState<{ runId: string; expanded: boolean } | null>(null);
  const [autoScrollPaused, setAutoScrollPaused] = useState(false);
  const [resolvingApproval, setResolvingApproval] = useState(false);
  const [stoppingRunKey, setStoppingRunKey] = useState<string | null>(null);
  const [stoppingThreadId, setStoppingThreadId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const streamRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const seenStepIdsRef = useRef<Set<string>>(new Set());
  const pendingModeRef = useRef<InspectorMode | null>(null);

  const isGlobalScope = scope === 'all' || scope === 'subagents';
  const effectiveTarget = isGlobalScope ? globalTarget : requestedTarget;
  const activeThreadId = isGlobalScope
    ? (globalTarget?.threadId ?? null)
    : (requestedTarget?.threadId ?? selectedThreadId);
  const isInspectingThread = scope === 'thread' || Boolean(globalTarget);

  const prevThreadIdRef = useRef<string | null>(activeThreadId);

  const {
    thread,
    setThread,
    loading,
    runs,
    swarmState,
    activeRun,
    visibleSteps,
    groupedRows,
    childApproval,
    setChildApproval,
  } = useSubagentInspectorThread({
    workspaceId,
    activeThreadId,
    selectedThreadId,
    isInspectingThread: enabled && !deferRefresh && isInspectingThread,
    requestedTarget: effectiveTarget,
    mode,
    selectedSubagentId,
    onAutoSwarmMode: () => setMode('swarm'),
  });

  const hasRuns = runs.length > 0;
  const hasSwarm = Boolean(swarmState);
  const isThreadEmpty =
    scope === 'thread' && !loading && (!thread || (!hasRuns && !hasSwarm));

  const {
    snapshot: globalSnapshot,
    loading: globalLoading,
    refresh: refreshGlobal,
  } = useGlobalSubagents({
    enabled: enabled && !deferRefresh && (scope === 'subagents' || isThreadEmpty),
    includeHistory,
  });

  const {
    entries: allThreadsEntries,
    counts: allThreadsCounts,
    historyScope: allThreadsHistoryScope,
    setHistoryScope: setAllThreadsHistoryScope,
    historyCount: allThreadsHistoryCount,
    loading: allThreadsLoading,
    refresh: refreshAllThreads,
    setThreadSubagentsExpanded,
    loadThreadSubagents,
  } = useAllThreadsAgents({
    enabled: enabled && scope === 'all',
    deferRefresh,
    workspaces,
  });

  useEffect(() => {
    if (!requestedTarget) return;
    setScope('thread');
    setGlobalTarget(null);
    if (
      requestedTarget.mode === 'swarm' ||
      (requestedTarget.swarmId && !resolveRequestedRunId(requestedTarget))
    ) {
      setMode('swarm');
      setSelectedSubagentId(null);
    } else {
      setMode('subagent');
      setSelectedSubagentId(resolveRequestedRunId(requestedTarget));
    }
    setFromSwarmRoster(false);
    setBriefOverride(null);
    atBottomRef.current = true;
    setAutoScrollPaused(false);
    setActionError(null);
  }, [requestedTarget]);

  useEffect(() => {
    if (prevThreadIdRef.current === activeThreadId) return;
    prevThreadIdRef.current = activeThreadId;
    const pendingMode = pendingModeRef.current;
    pendingModeRef.current = null;
    const targetForThread =
      effectiveTarget && effectiveTarget.threadId === activeThreadId ? effectiveTarget : null;
    if (pendingMode) {
      setMode(pendingMode);
      setSelectedSubagentId(pendingMode === 'swarm' ? null : resolveRequestedRunId(targetForThread));
    } else if (
      targetForThread?.mode === 'swarm' ||
      (targetForThread?.swarmId && !resolveRequestedRunId(targetForThread))
    ) {
      setMode('swarm');
      setSelectedSubagentId(null);
    } else {
      setMode('subagent');
      setSelectedSubagentId(resolveRequestedRunId(targetForThread));
    }
    setFromSwarmRoster(false);
    setBriefOverride(null);
    atBottomRef.current = true;
    setAutoScrollPaused(false);
    setActionError(null);
  }, [activeThreadId, effectiveTarget]);

  const briefExpanded =
    briefOverride && activeRun && briefOverride.runId === activeRun.subagentId
      ? briefOverride.expanded
      : visibleSteps.length === 0;

  const activeRunRunning = activeRun ? isRunActive(activeRun.status) : false;

  useEffect(() => {
    for (const item of visibleSteps) {
      seenStepIdsRef.current.add(item.id);
    }
  }, [visibleSteps]);

  const parentModelLabel = formatInspectorModelName(thread?.model, thread?.provider || null, locale);
  const showingThreadOverview =
    scope === 'thread' && mode === 'subagent' && runs.length > 1 && !activeRun;
  const fromGlobalView = isGlobalScope && Boolean(globalTarget);

  const handleStopParentThread = useCallback(
    async (targetThreadId: string) => {
      if (stoppingThreadId) return;
      setStoppingThreadId(targetThreadId);
      setActionError(null);
      try {
        await cancelChatTurn(targetThreadId);
        void refreshAllThreads();
        void refreshGlobal();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : t('errStopThread'));
      } finally {
        setStoppingThreadId(null);
      }
    },
    [stoppingThreadId, refreshAllThreads, refreshGlobal, t],
  );

  const handleJumpToThread = useCallback(
    (targetThreadId: string, subagentId?: string | null) => {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId: targetThreadId },
        }),
      );
      if (subagentId) {
        const card = document.querySelector(`[data-subagent-id="${subagentId}"]`);
        if (card && typeof card.scrollIntoView === 'function') {
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    },
    [],
  );

  const handleJumpToParent = () => {
    if (!thread) return;
    handleJumpToThread(thread.id, activeRun?.subagentId);
  };

  const handleStopRun = useCallback(
    async (targetThreadId: string, subagentId: string) => {
      const key = `${targetThreadId}:${subagentId}`;
      if (stoppingRunKey) return;
      setStoppingRunKey(key);
      setActionError(null);
      try {
        const res = await stopSubagentRun(targetThreadId, subagentId);
        if (res.run) {
          setThread((prev) =>
            prev && prev.id === targetThreadId
              ? applySubagentEvent(prev, {
                  kind: 'subagentRunUpdated',
                  threadId: prev.id,
                  run: res.run!,
                })
              : prev,
          );
        }
        void loadThreadSubagents(targetThreadId);
        void refreshGlobal();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : t('errStopSubagent'));
      } finally {
        setStoppingRunKey(null);
      }
    },
    [stoppingRunKey, setThread, loadThreadSubagents, refreshGlobal, t],
  );

  const handlePopOutChildThread = () => {
    if (!activeRun?.childThreadId) return;
    window.dispatchEvent(
      new CustomEvent('kite:select-thread', {
        detail: { threadId: activeRun.childThreadId },
      }),
    );
  };

  const handleOpenInSplit = () => {
    const targetThreadId = thread?.id ?? activeThreadId;
    if (!activeRun || !targetThreadId) return;
    openSubagentInWorkbench({
      threadId: targetThreadId,
      subagentId: activeRun.subagentId,
      childThreadId: activeRun.childThreadId ?? null,
      role: formatSubagentDisplayTitle(activeRun, locale),
      mode: 'subagent',
      workspaceId: thread?.workspaceId ?? workspaceId ?? null,
      splitBesideThread: true,
    });
  };

  const handleChildApprovalDecision = useCallback(
    async (
      decision:
        | 'allowOnce'
        | 'allowForSession'
        | 'allowRiskyCommandsForSession'
        | 'alwaysAllow'
        | 'deny'
        | 'denyAndStop',
      requestId: string,
    ) => {
      const childTid = activeRun?.childThreadId;
      if (!childTid || !thread || resolvingApproval) return;
      setResolvingApproval(true);
      setActionError(null);
      try {
        await respondChatApproval(childTid, decision, requestId);
        setChildApproval(null);
        const detail = await getThreadSubagentDetail(thread.id, activeRun.subagentId);
        if (detail) {
          setThread((prev) =>
            prev
              ? applySubagentEvent(prev, {
                  kind: 'subagentRunUpdated',
                  threadId: prev.id,
                  run: detail,
                })
              : prev,
          );
        }
        void refreshGlobal();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : t('errResolveApproval'));
      } finally {
        setResolvingApproval(false);
      }
    },
    [
      activeRun?.childThreadId,
      activeRun?.subagentId,
      thread,
      resolvingApproval,
      setChildApproval,
      setThread,
      refreshGlobal,
      t,
    ],
  );

  const handleInspectWorker = (member: SwarmMember) => {
    const matched = runs.find(
      (r) =>
        (member.subagentId && r.subagentId === member.subagentId) ||
        (member.childThreadId && r.childThreadId === member.childThreadId) ||
        r.swarmMemberName?.toLowerCase() === member.name.toLowerCase(),
    );
    const targetId = matched?.subagentId ?? member.subagentId;
    if (targetId) {
      setSelectedSubagentId(targetId);
      setFromSwarmRoster(true);
      setMode('subagent');
      setBriefOverride(null);
      atBottomRef.current = true;
      setAutoScrollPaused(false);
      return;
    }
    const fallbackThreadId = matched?.childThreadId ?? member.childThreadId;
    if (fallbackThreadId) {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId: fallbackThreadId, mode: 'chat' },
        }),
      );
    }
  };

  const handleSelectScope = (nextScope: InspectorScope, preferredMode?: InspectorMode) => {
    if (nextScope === 'thread') {
      if (requestedTarget && selectedThreadId && requestedTarget.threadId !== selectedThreadId) {
        onClearTarget?.();
      }
      const nextMode = preferredMode ?? (hasRuns ? 'subagent' : hasSwarm ? 'swarm' : 'subagent');
      pendingModeRef.current = activeThreadId !== (requestedTarget?.threadId ?? selectedThreadId) ? nextMode : null;
      setGlobalTarget(null);
      setScope('thread');
      setSelectedSubagentId(null);
      setFromSwarmRoster(false);
      setMode(nextMode);
    } else if (nextScope === 'subagents') {
      pendingModeRef.current = null;
      setGlobalTarget(null);
      setScope('subagents');
    } else {
      pendingModeRef.current = null;
      setGlobalTarget(null);
      setScope('all');
    }
    setBriefOverride(null);
    setActionError(null);
  };

  const handleInspectGlobalEntry = (
    entry: GlobalSubagentEntry,
    origin: 'all' | 'subagents' = scope === 'all' ? 'all' : 'subagents',
  ) => {
    setGlobalReturnScope(origin);
    setGlobalTarget({
      threadId: entry.threadId,
      subagentId: entry.run.subagentId,
      childThreadId: entry.run.childThreadId ?? null,
      mode: 'subagent',
      workspaceId: entry.workspaceId ?? null,
    });
    setSelectedSubagentId(entry.run.subagentId);
    setMode('subagent');
    setFromSwarmRoster(false);
    setBriefOverride(null);
    atBottomRef.current = true;
    setAutoScrollPaused(false);
  };

  const handleInspectFromAll = useCallback(
    (entry: GlobalSubagentEntry) => handleInspectGlobalEntry(entry, 'all'),
    [],
  );
  const handleInspectFromSubagents = useCallback(
    (entry: GlobalSubagentEntry) => handleInspectGlobalEntry(entry, 'subagents'),
    [],
  );
  const handleStopGlobalEntry = useCallback(
    (entry: GlobalSubagentEntry) => {
      void handleStopRun(entry.threadId, entry.run.subagentId);
    },
    [handleStopRun],
  );

  const isThreadLoading = scope === 'thread' && loading && !thread;
  const selectedAllThreadsEntry = selectedThreadId
    ? allThreadsEntries.find((entry) => entry.threadId === selectedThreadId)
    : undefined;
  const threadScopeBadgeCount =
    scope === 'thread' || (thread && selectedThreadId && thread.id === selectedThreadId)
      ? runs.length
      : selectedAllThreadsEntry
        ? selectedAllThreadsEntry.subagentCount
        : selectedThreadId
          ? globalSnapshot.runs.filter((entry) => entry.threadId === selectedThreadId).length
          : 0;
  const headerGlobalTotalCount =
    scope === 'subagents'
      ? globalSnapshot.totalCount
      : Math.max(globalSnapshot.totalCount, allThreadsCounts.subagentTotalCount);
  const headerGlobalActiveCount =
    scope === 'subagents'
      ? globalSnapshot.activeCount
      : Math.max(globalSnapshot.activeCount, allThreadsCounts.subagentLiveCount);

  return (
    <div
      className="subagent-inspector"
      data-testid="subagent-inspector-view"
      data-workspace-id={workspaceId ?? ''}
      data-thread-id={thread?.id ?? activeThreadId ?? ''}
    >
      <SubagentInspectorHeader
        scope={scope}
        threadRunsCount={threadScopeBadgeCount}
        allThreadsTotalCount={allThreadsCounts.totalCount}
        allThreadsLiveCount={allThreadsCounts.liveCount}
        allThreadsUnreadCount={allThreadsCounts.unreadCount}
        globalTotalCount={headerGlobalTotalCount}
        globalActiveCount={headerGlobalActiveCount}
        globalReturnScope={globalReturnScope}
        thread={isGlobalScope && !globalTarget ? null : thread}
        mode={mode}
        hasRuns={hasRuns}
        hasSwarm={hasSwarm}
        runs={isGlobalScope && !globalTarget ? [] : runs}
        activeRun={isGlobalScope && !globalTarget ? null : activeRun}
        showingOverview={isGlobalScope && !globalTarget ? false : showingThreadOverview}
        fromGlobalView={fromGlobalView}
        parentModelLabel={parentModelLabel}
        stoppingRun={Boolean(
          activeRun &&
            thread &&
            stoppingRunKey === `${thread.id}:${activeRun.subagentId}`,
        )}
        fromSwarmRoster={fromSwarmRoster}
        onSelectScope={handleSelectScope}
        onJumpToParent={handleJumpToParent}
        onPopOutChildThread={handlePopOutChildThread}
        onOpenInSplit={handleOpenInSplit}
        onSelectMode={(nextMode) => {
          setMode(nextMode);
          setFromSwarmRoster(false);
        }}
        onSelectRun={(subagentId) => {
          setSelectedSubagentId(subagentId);
          setBriefOverride(null);
          atBottomRef.current = true;
          setAutoScrollPaused(false);
        }}
        onBackToOverview={() => {
          if (requestedTarget) {
            onClearTarget?.();
          }
          setSelectedSubagentId(null);
          setFromSwarmRoster(false);
          setBriefOverride(null);
        }}
        onBackToGlobal={() => {
          setGlobalTarget(null);
          setSelectedSubagentId(null);
          setBriefOverride(null);
          setScope(globalReturnScope);
          void refreshGlobal();
          if (globalReturnScope === 'all') {
            void refreshAllThreads();
          }
        }}
        onStopActiveRun={() => {
          if (thread && activeRun) {
            void handleStopRun(thread.id, activeRun.subagentId);
          }
        }}
        onBackToSwarmRoster={() => {
          setMode('swarm');
          setFromSwarmRoster(false);
        }}
      />

      {scope === 'all' && !globalTarget ? (
        <AllThreadsAgentsView
          workspaceId={workspaceId}
          selectedThreadId={selectedThreadId}
          entries={allThreadsEntries}
          historyScope={allThreadsHistoryScope}
          historyCount={allThreadsHistoryCount}
          loading={allThreadsLoading}
          stoppingThreadId={stoppingThreadId}
          stoppingRunKey={stoppingRunKey}
          onFocusEntry={focusAllThreadsEntry}
          onStopThread={(tid) => void handleStopParentThread(tid)}
          onToggleThreadSubagents={setThreadSubagentsExpanded}
          onInspectSubagent={handleInspectFromAll}
          onStopSubagent={handleStopGlobalEntry}
          onChangeHistoryScope={setAllThreadsHistoryScope}
          onStartAgent={onStartAgent}
        />
      ) : scope === 'subagents' && !globalTarget ? (
        <GlobalSubagentsView
          workspaceId={workspaceId}
          selectedThreadId={selectedThreadId}
          entries={globalSnapshot.runs}
          totalCount={globalSnapshot.totalCount}
          activeCount={globalSnapshot.activeCount}
          historyCount={globalSnapshot.historyCount ?? 0}
          includeHistory={includeHistory}
          loading={globalLoading}
          stoppingRunKey={stoppingRunKey}
          onInspectEntry={handleInspectFromSubagents}
          onStopEntry={handleStopGlobalEntry}
          onFocusThread={(tid) => handleJumpToThread(tid)}
          onToggleHistory={() => setIncludeHistory((prev) => !prev)}
        />
      ) : isThreadLoading ? (
        <div className="subagent-inspector__empty" data-testid="subagent-inspector-loading">
          <AgentStatusIndicator status="running" size={14} />
          <strong>{t('loadingSubagentsTitle')}</strong>
          <span>{t('syncingOrchestrationBody')}</span>
        </div>
      ) : isThreadEmpty ? (
        <div className="subagent-inspector__empty" data-testid="subagent-inspector-empty">
          <div className="subagent-inspector__empty-emblem" aria-hidden="true">
            <Waypoints size={20} strokeWidth={1.65} />
          </div>
          <strong>{t('emptyThreadSubagentsTitle')}</strong>
          <span>{t('emptyThreadSubagentsBody')}</span>
          <div className="subagent-inspector__empty-actions">
            {globalSnapshot.totalCount > 0 && (
              <button
                type="button"
                className="subagent-inspector__empty-cta"
                onClick={() => handleSelectScope('subagents')}
              >
                {globalSnapshot.activeCount > 0
                  ? t('viewLiveAcrossThreads', { count: globalSnapshot.activeCount })
                  : t('browseAcrossThreads', { count: globalSnapshot.totalCount })}
              </button>
            )}
            <button
              type="button"
              className="subagent-inspector__empty-cta subagent-inspector__empty-cta--secondary"
              onClick={() => openSettingsTab('subagents')}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              <span>{t('configureSubagents')}</span>
            </button>
          </div>
        </div>
      ) : mode === 'swarm' && swarmState ? (
        <SwarmBoardInspector
          threadId={thread?.id ?? null}
          swarmState={swarmState}
          parentModelLabel={parentModelLabel}
          parentProvider={thread?.provider || null}
          subagentRuns={runs}
          onInspectWorker={handleInspectWorker}
          onSwarmUpdated={(nextSwarm) =>
            setThread((prev) =>
              prev
                ? applySubagentEvent(prev, {
                    kind: 'swarmStateUpdated',
                    threadId: prev.id,
                    swarmState: nextSwarm,
                  })
                : prev,
            )
          }
        />
      ) : showingThreadOverview ? (
        <SubagentRunsOverview
          runs={runs}
          stoppingRunId={
            thread && stoppingRunKey?.startsWith(`${thread.id}:`)
              ? stoppingRunKey.slice(thread.id.length + 1)
              : null
          }
          onInspectRun={(subagentId) => {
            setSelectedSubagentId(subagentId);
            setFromSwarmRoster(false);
            setBriefOverride(null);
            atBottomRef.current = true;
            setAutoScrollPaused(false);
          }}
          onStopRun={(subagentId) => {
            if (thread) {
              void handleStopRun(thread.id, subagentId);
            }
          }}
        />
      ) : activeRun ? (
        <SubagentStepStream
          workspaceId={thread?.workspaceId ?? workspaceId ?? null}
          parentThreadId={thread?.id ?? activeThreadId ?? ''}
          activeRun={activeRun}
          activeRunRunning={activeRunRunning}
          visibleSteps={visibleSteps}
          groupedRows={groupedRows}
          briefExpanded={briefExpanded}
          onToggleBrief={() =>
            setBriefOverride({ runId: activeRun.subagentId, expanded: !briefExpanded })
          }
          reduceMotion={reduceMotion}
          streamRef={streamRef}
          atBottomRef={atBottomRef}
          seenStepIdsRef={seenStepIdsRef}
          autoScrollPaused={autoScrollPaused}
          onSetAutoScrollPaused={setAutoScrollPaused}
          childApproval={childApproval}
          resolvingApproval={resolvingApproval}
          onChildApprovalDecision={(decision, reqId) =>
            void handleChildApprovalDecision(decision, reqId)
          }
          actionError={actionError}
          onJumpToParent={handleJumpToParent}
        />
      ) : null}
    </div>
  );
};
