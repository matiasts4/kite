import React, { useCallback, useEffect, useRef } from 'react';
import './chat.css';
import {
  ChatProvider,
  ChatMode,
  ApprovalRequest,
  ExtendedChatThread,
  ChatAttachment,
  ModelOption,
  LiveChatRun,
  EffortChoice,
  DiffLine,
  DiffData,
  PROVIDER_CATALOG,
  MODE_LABELS,
  DEFAULT_EFFORT_CHOICES,
  formatTokens,
  formatBytes,
} from './chat/types';
import { ChatHome } from './chat/ChatHome';
import { AgentChatSurface, type AgentUnifiedHeaderConfig } from './agents/AgentChatShell';
import { EffortPicker } from './chat/EffortPicker';
import { UnifiedDiffView } from './chat/UnifiedDiffView';
import { SpinnerIcon } from './chat/ChatIcons';
import { ThreadGrid } from './chat/ThreadGrid';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import { ChatComposer } from './chat/ChatComposer';
import { ChatRail } from './chat/ChatRail';
import { emitMarkThreadRead, useChatSession } from './chat/useChatSession';
import {
  readLastSelectedAgentThread,
  writeLastSelectedAgentThread,
} from './chat/hooks/useChatGridPersistence';
import { isEphemeralDraftId } from './chat/ephemeralDraft';
import type { DriverDeclaration, SessionProjection } from '../../lib/session/types';
import { useMessages } from '../../lib/i18n';
import { chatViewCoreMessages } from '../../lib/i18n/messages/chatViewCore';

export type {
  ChatProvider,
  ChatMode,
  ApprovalRequest,
  ExtendedChatThread,
  ChatAttachment,
  ModelOption,
  LiveChatRun,
  EffortChoice,
  DiffLine,
  DiffData,
};
export {
  PROVIDER_CATALOG,
  MODE_LABELS,
  DEFAULT_EFFORT_CHOICES,
  formatTokens,
  formatBytes,
  EffortPicker,
  UnifiedDiffView,
  ChatHome,
  ChatComposer,
  ThreadGrid,
  ChatRail,
};

export interface ChatViewProps {
  workspaceId: string | null;
  agentId?: string | null;
  agentName?: string;
  agentAvatar?: string | null;
  agentEngine?: string;
  engineLabel?: string;
  /** Optional thread to open when ChatView is embedded in a workspace pane. */
  threadId?: string | null;
  agents?: any[];
  workspaces?: any[];
  workspaceName?: string;
  embedded?: boolean;
  /** The primary thread pane owns sidebar New thread requests. Embedded panes do not. */
  ownsNewThreadRequests?: boolean;
  onThreadsChanged?: () => void;
  /** Session projections supplied by the parent, keyed by thread id. */
  sessionProjections?: Record<string, SessionProjection> | null;
  /** Driver declarations supplied by the parent, keyed by thread id. */
  driverDeclarations?: Record<string, DriverDeclaration> | null;
  /** Optional unified header configuration when hosted inside AgentsView. */
  unifiedHeader?: AgentUnifiedHeaderConfig;
  /** Notifies parent when the active agent thread resolves or changes. */
  onActiveAgentThreadChange?: (threadId: string | null) => void;
}

function isRoutineThreadRow(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const rec = row as { routineId?: string | null; routine_id?: string | null };
  return Boolean(rec.routineId ?? rec.routine_id);
}

const ChatViewInner: React.FC<ChatViewProps> = (props) => {
  const {
    workspaceId,
    agentId,
    agentName,
    engineLabel,
  } = props;

  const { t } = useMessages(chatViewCoreMessages);
  const session = useChatSession(props);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const explicitAgentSelectRef = useRef<{ agentId: string | null; threadId: string | null }>({
    agentId: agentId ?? null,
    threadId: null,
  });
  const loadedManualFallbackRef = useRef<string | null>(null);
  if (explicitAgentSelectRef.current.agentId !== (agentId ?? null)) {
    explicitAgentSelectRef.current = { agentId: agentId ?? null, threadId: null };
    loadedManualFallbackRef.current = null;
  }

  useEffect(() => {
    if (!agentId || !props.threadId || isEphemeralDraftId(props.threadId)) return;
    writeLastSelectedAgentThread(agentId, props.threadId);
    explicitAgentSelectRef.current = { agentId, threadId: props.threadId };
  }, [agentId, props.threadId]);

  const savedAgentThreadId = agentId ? readLastSelectedAgentThread(agentId) : null;
  const firstManualThreadId = agentId
    ? session.knownThreadsList.find((item) => !isRoutineThreadRow(item))?.id ?? null
    : null;
  const focusedSummary =
    agentId && session.focusedThreadId
      ? session.knownThreadsList.find((item) => item.id === session.focusedThreadId) ?? null
      : null;
  const focusedLoaded =
    agentId && session.focusedThreadId ? session.threadsMap[session.focusedThreadId] ?? null : null;
  const focusedIsRoutine = Boolean(
    isRoutineThreadRow(focusedSummary) || isRoutineThreadRow(focusedLoaded)
  );
  const resolvedAgentThreadId = !agentId
    ? null
    : !session.focusedThreadId
    ? savedAgentThreadId && session.knownThreadsList.some((item) => item.id === savedAgentThreadId)
      ? savedAgentThreadId
      : firstManualThreadId
    : focusedIsRoutine &&
        props.threadId !== session.focusedThreadId &&
        explicitAgentSelectRef.current.threadId !== session.focusedThreadId &&
        savedAgentThreadId !== session.focusedThreadId
    ? firstManualThreadId
    : session.focusedThreadId;

  const onActiveAgentThreadChangeRef = useRef(props.onActiveAgentThreadChange);
  onActiveAgentThreadChangeRef.current = props.onActiveAgentThreadChange;
  useEffect(() => {
    if (!agentId || session.isLoadingInitial || session.isLoadingInitialRef?.current) return;
    const requestedPropThreadId = props.threadId ?? null;
    const liveFocusedThreadId = session.focusedThreadIdRef
      ? session.focusedThreadIdRef.current
      : session.focusedThreadId;
    const pendingSwitchTarget = session.activeSwitchTargetRef?.current ?? null;
    // Never push a stale rendered focusedThreadId back up to the parent while
    // useChatSession is actively switching to props.threadId or has already
    // mutated focusedThreadId in useLayoutEffect ahead of the next render.
    if (
      requestedPropThreadId &&
      (pendingSwitchTarget === requestedPropThreadId ||
        liveFocusedThreadId === requestedPropThreadId)
    ) {
      return;
    }
    if (liveFocusedThreadId !== session.focusedThreadId) {
      return;
    }
    if (resolvedAgentThreadId && resolvedAgentThreadId !== requestedPropThreadId) {
      onActiveAgentThreadChangeRef.current?.(resolvedAgentThreadId);
    }
  }, [
    agentId,
    props.threadId,
    resolvedAgentThreadId,
    session.focusedThreadId,
    session.isLoadingInitial,
    session.switchRejectedSeq,
  ]);

  useEffect(() => {
    const liveFocusedThreadId = session.focusedThreadIdRef
      ? session.focusedThreadIdRef.current
      : session.focusedThreadId;
    const pendingSwitchTarget = session.activeSwitchTargetRef?.current ?? null;
    const requestedPropThreadId = props.threadId ?? null;
    if (
      session.isLoadingInitial ||
      session.isLoadingInitialRef?.current ||
      !agentId ||
      !resolvedAgentThreadId ||
      resolvedAgentThreadId === session.focusedThreadId ||
      liveFocusedThreadId !== session.focusedThreadId ||
      (requestedPropThreadId &&
        (pendingSwitchTarget === requestedPropThreadId ||
          liveFocusedThreadId === requestedPropThreadId))
    ) {
      return;
    }
    const loadKey = `${agentId}:${resolvedAgentThreadId}`;
    if (loadedManualFallbackRef.current === loadKey) return;
    loadedManualFallbackRef.current = loadKey;
    void sessionRef.current.handleLoadThread(resolvedAgentThreadId);
  }, [
    agentId,
    props.threadId,
    resolvedAgentThreadId,
    session.focusedThreadId,
    session.isLoadingInitial,
  ]);

  const handleFocusThread = useCallback((tid: string) => {
    const prevFocused = sessionRef.current.focusedThreadId;
    const isSplitMulti = sessionRef.current.gridThreadIds.length > 1;
    sessionRef.current.setFocusedThreadId(tid);
    void sessionRef.current.persistGrid(sessionRef.current.gridThreadIds, tid);
    if (isSplitMulti && prevFocused !== tid) {
      emitMarkThreadRead(tid);
    }
  }, []);
  const handleCreateNewThreadInLeaf = useCallback((leafId: string) => {
    void sessionRef.current.handleCreateNewThreadInLeaf(leafId);
  }, []);
  const handleToggleHistory = useCallback(() => {
    sessionRef.current.setShowHistoryPopover((v) => !v);
  }, []);
  const handleSelectHistoryThread = useCallback((id: string) => {
    void sessionRef.current.handleLoadThread(id);
  }, []);
  const handlePinThread = useCallback((id: string, e: React.MouseEvent) => {
    void sessionRef.current.handlePinThread(id, e);
  }, []);
  const handleArchiveThread = useCallback((id: string, e: React.MouseEvent) => {
    void sessionRef.current.handleArchiveThread(id, e);
  }, []);
  const handleStartRename = useCallback((id: string, currentTitle: string) => {
    sessionRef.current.setEditingTitleId(id);
    sessionRef.current.setTitleInput(currentTitle);
  }, []);
  const handleSaveRename = useCallback((tid: string) => {
    void sessionRef.current.handleRenameThread(tid);
  }, []);
  const handleCancelRename = useCallback(() => {
    sessionRef.current.setEditingTitleId(null);
  }, []);
  const handleRegenerateTitle = useCallback((tid: string) => {
    void sessionRef.current.handleRegenerateThreadTitle(tid);
  }, []);
  const handleChangePrompt = useCallback((tid: string, val: string) => {
    sessionRef.current.setPromptMap((prev) => ({ ...prev, [tid]: val }));
  }, []);
  const handleSend = useCallback(
    (tid: string, overridePrompt?: string, planAction?: any) =>
      sessionRef.current.handleSendPrompt(tid, overridePrompt, undefined, planAction),
    []
  );
  const handleQueuePrompt = useCallback(
    (tid: string, text: string, atts?: ChatAttachment[]) =>
      sessionRef.current.handleQueuePrompt(tid, text, atts),
    []
  );
  const handleUpdateQueuedRuns = useCallback(
    (tid: string, nextQueue: any, removedAtts?: any) =>
      sessionRef.current.handleUpdateQueuedRuns(tid, nextQueue, removedAtts),
    []
  );
  const handleSendNowQueuedRun = useCallback((tid: string, rowId: string) => {
    void sessionRef.current.handleSendNowQueuedRun(tid, rowId);
  }, []);
  const handleSteerPrompt = useCallback(
    (tid: string, text: string, atts?: ChatAttachment[]) =>
      sessionRef.current.handleSteerPrompt(tid, text, atts),
    []
  );
  const handleSetAttachments = useCallback((tid: string, items: ChatAttachment[]) => {
    sessionRef.current.writeAttachments(tid, items);
  }, []);
  const handleStop = useCallback((tid: string) => {
    void sessionRef.current.handleCancelTurn(tid);
  }, []);
  const handlePickAttachments = useCallback((tid: string, kind?: 'files' | 'folder') => {
    void sessionRef.current.handlePickAttachments(tid, kind);
  }, []);
  const handleStageFiles = useCallback((tid: string, files: File[]) => {
    void sessionRef.current.handleStageFiles(tid, files);
  }, []);
  const handleStagePaths = useCallback((tid: string, paths: string[]) => {
    void sessionRef.current.stageDroppedAttachments(tid, paths);
  }, []);
  const handleRemoveAttachment = useCallback((tid: string, resId: string) => {
    void sessionRef.current.handleRemoveAttachment(tid, resId);
  }, []);
  const handleDropdownToggle = useCallback((tid: string, type: 'provider' | 'model' | 'mode') => {
    sessionRef.current.setActiveDropdown((prev) =>
      prev?.threadId === tid && prev?.type === type ? null : { threadId: tid, type }
    );
  }, []);
  const handleUpdateConfig = useCallback((tid: string, patch: any) => {
    void sessionRef.current.handleUpdateConfig(tid, patch);
  }, []);
  const handleApprovalDecision = useCallback((tid: string, decision: any, reqId: string) => {
    void sessionRef.current.handleApproval(tid, decision, reqId);
  }, []);
  const handleRewindThread = useCallback((tid: string, messageId: string) => {
    return sessionRef.current.handleRewindThread(tid, messageId);
  }, []);

  // Loading indicator for initial state
  if (session.isLoadingInitial) {
    return (
      <div className="pane chat-surface" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', width: '100%' }}>
        <SpinnerIcon size={24} style={{ color: 'var(--text-secondary)' }} />
      </div>
    );
  }

  // Agent chat mode -> Dedicated AgentChatSurface (no ThreadGrid, no SingleThreadPane)
  if (agentId) {
    const activeThreadId = resolvedAgentThreadId;
    const activeThread = activeThreadId ? session.threadsMap[activeThreadId] ?? null : null;
    const draftKey = activeThreadId || `draft-${agentId}`;
    const effectiveProvider = activeThread?.provider || session.draftConfig.provider;
    const running = activeThread
      ? Boolean(session.isRunning[activeThread.id]) || activeThread.status === 'running'
      : false;
    const isDraft = !activeThread || ((activeThread.items?.length ?? 0) === 0 && !running);
    const prompt = session.promptMap[draftKey] || '';
    const attachments = session.attachmentsMap[draftKey] || [];
    const totalTokens = activeThread ? ((activeThread.usage?.inputTokens || 0) + (activeThread.usage?.outputTokens || 0)) : 0;
    const dynamicModels = session.dynamicModelsMap[effectiveProvider] || [];
    const dynamicAgents = session.dynamicAgentsMap[effectiveProvider] || [];

    return (
      <AgentChatSurface
        agentId={agentId}
        agentName={agentName || t('agentFallback')}
        agentAvatar={props.agentAvatar ?? null}
        engineLabel={engineLabel || t('agentFallback')}
        unifiedHeader={props.unifiedHeader}
        workspaceId={workspaceId}
        workspaces={props.workspaces}
        agents={props.agents}
        workspaceName={props.workspaceName}
        defaultProvider={session.defaultProvider}
        draftProvider={session.draftConfig.provider}
        draftMode={session.draftConfig.mode}
        draftModel={session.draftConfig.model}
        draftEffort={session.draftConfig.effort}
        draftOrchestrator={session.draftConfig.orchestrator ?? null}
        draftAgent={session.draftConfig.agent}
        draftWorkspaceId={session.draftConfig.workspaceId}
        activeThread={activeThread}
        tabs={session.knownThreadsList.map((t) => {
          const loadedThread = session.threadsMap[t.id];
          const rawRoutineId =
            (t as any).routineId ??
            (t as any).routine_id ??
            (loadedThread as any)?.routineId ??
            (loadedThread as any)?.routine_id ??
            null;
          const hasPendingDecision = Boolean(
            (t as any).pendingApproval ??
              (loadedThread as any)?.pendingApproval ??
              (t as any).pendingUserInput ??
              (loadedThread as any)?.pendingUserInput
          );
          const runningThread = Boolean(session.isRunning[t.id]) || t.status === 'running';
          const rawStatus = String(t.status ?? 'idle');
          const resolvedStatus = runningThread
            ? 'running'
            : hasPendingDecision && rawStatus !== 'error' && rawStatus !== 'failed'
              ? 'waiting'
              : t.status;
          const resolvedUpdatedAt =
            (t as any).updatedAtUnixMs ??
            (loadedThread as any)?.updatedAtUnixMs ??
            (t as any).updatedAt ??
            (t as any).createdAtUnixMs ??
            (loadedThread as any)?.createdAtUnixMs ??
            (t as any).createdAt ??
            undefined;
          return {
            id: t.id,
            title: t.title,
            status: resolvedStatus,
            unread: Boolean(loadedThread?.unread ?? t.unread),
            pinned: Boolean(loadedThread?.pinned ?? t.pinned),
            running: runningThread,
            routineId: rawRoutineId,
            placeCount: (t as any).place_display_names?.length || (t as any).placeDisplayNames?.length || 1,
            updatedAtUnixMs: resolvedUpdatedAt,
          };
        })}
        selectedId={activeThreadId}
        isDraft={isDraft}
        running={running}
        prompt={prompt}
        attachments={attachments}
        totalTokens={totalTokens}
        dynamicModels={dynamicModels}
        orchestratorConfig={effectiveProvider === 'antigravity' ? session.orchestratorConfig : null}
        dynamicAgents={dynamicAgents}
        ensureDynamicAgents={session.ensureDynamicAgents}
        driverDeclaration={
          activeThreadId ? props.driverDeclarations?.[activeThreadId] ?? null : null
        }
        session={activeThreadId ? props.sessionProjections?.[activeThreadId] ?? null : null}
        onNew={() => {
          explicitAgentSelectRef.current = { agentId: agentId ?? null, threadId: null };
          return session.handleCreateNewThread();
        }}
        onSelect={(id) => {
          if (agentId) {
            writeLastSelectedAgentThread(agentId, id);
          }
          explicitAgentSelectRef.current = { agentId: agentId ?? null, threadId: id };
          props.onActiveAgentThreadChange?.(id);
          void session.handleLoadThread(id);
        }}
        onRename={(id, title) => void session.handleRenameThread(id, title)}
        onArchive={(id) => void session.handleArchiveThread(id)}
        onTogglePin={(id, pinned) => void session.handlePinThread(id, pinned)}
        onReorder={(draggedId, targetId, insertAfter) => {
          const current = [...session.knownThreadsList];
          const fromIdx = current.findIndex((t) => t.id === draggedId);
          if (fromIdx === -1) return;
          const [draggedItem] = current.splice(fromIdx, 1);
          const targetIdx = current.findIndex((t) => t.id === targetId);
          if (targetIdx === -1) return;
          const insertIdx = insertAfter ? targetIdx + 1 : targetIdx;
          current.splice(insertIdx, 0, draggedItem);
          session.setKnownThreadsList(current);
          void session.persistAgentTabOrder(current.map((t) => t.id));
        }}
        onChangePrompt={(val) => session.setPromptMap((prev) => ({ ...prev, [draftKey]: val }))}
        onSend={(overridePrompt) => activeThreadId && void session.handleSendPrompt(activeThreadId, overridePrompt)}
        onEnsurePersistedThread={session.ensurePersistedThread}
        onSendInitial={(text) => {
          void session.handleStartThreadFromHome(text);
        }}
        onQueuePrompt={(text, atts) =>
          activeThreadId && session.handleQueuePrompt(activeThreadId, text, atts)
        }
        onUpdateQueuedRuns={(nextQueue, removedAtts) =>
          activeThreadId && session.handleUpdateQueuedRuns(activeThreadId, nextQueue, removedAtts)
        }
        onSendNowQueuedRun={(rowId) =>
          activeThreadId && void session.handleSendNowQueuedRun(activeThreadId, rowId)
        }
        onSteerPrompt={(text, atts) =>
          activeThreadId ? session.handleSteerPrompt(activeThreadId, text, atts) : Promise.resolve(false)
        }
        onSetAttachments={(items) => session.writeAttachments(draftKey, items)}
        onStop={() => activeThreadId && void session.handleCancelTurn(activeThreadId)}
        onPickAttachments={(kind) => void session.handlePickAttachments(draftKey, kind)}
        onStageFiles={(files) => void session.handleStageFiles(draftKey, files)}
        onStagePaths={(paths) => void session.stageDroppedAttachments(draftKey, paths)}
        onRemoveAttachment={(resId) => void session.handleRemoveAttachment(draftKey, resId)}
        ensureDynamicModels={session.ensureDynamicModels}
        isRefreshingModels={session.isRefreshingModels}
        onRefreshModels={session.refreshModels}
        onUpdateConfig={(patch) =>
          activeThread
            ? void session.handleUpdateConfig(activeThread.id, patch)
            : session.handleDraftConfigChange(patch)
        }
        onApprovalDecision={(dec, reqId) => activeThreadId && void session.handleApproval(activeThreadId, dec, reqId)}
        onRewindThread={
          activeThreadId
            ? (messageId) => sessionRef.current.handleRewindThread(activeThreadId, messageId)
            : undefined
        }
        onEnsureFullHydrated={
          activeThreadId
            ? () => session.ensureFullThreadHydrated(activeThreadId)
            : undefined
        }
      />
    );
  }

  // When there are no threads or split panes in the grid -> Render default empty state
  if (session.gridThreadIds.length === 0 && !session.splitTree) {
    return (
      <section
        aria-label={t('noThreadSelectedAria')}
        className="pane chat-surface chat-surface--empty"
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          className="chat-empty-state"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <ThemeHeroFigure variant="hero" />
          <p
            className="chat-empty-state__line"
            style={{
              fontSize: '14px',
              color: 'var(--text-secondary, #888)',
              margin: 0,
            }}
          >
            {t('pickThreadToContinue')}
          </p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void session.handleCreateNewThread(props.embedded ? workspaceId : null)}
            style={{
              padding: '8px 16px',
              fontSize: '13px',
              borderRadius: '6px',
            }}
          >
            {t('newThread')}
          </button>
        </div>
      </section>
    );
  }

  const currentWs = props.workspaces?.find((w) => w.id === workspaceId);
  const effectiveWorkspaceName = props.workspaceName || currentWs?.displayName || currentWs?.name;

  const threadGrid = (
    <ThreadGrid
      gridThreadIds={session.gridThreadIds}
      focusedThreadId={session.focusedThreadId}
      splitTree={session.splitTree}
      focusedLeafId={session.focusedLeafId}
      maximizedLeafId={session.maximizedLeafId}
      threadsMap={session.threadsMap}
      isRunning={session.isRunning}
      attachmentsMap={session.attachmentsMap}
      promptMap={session.promptMap}
      workspaceId={workspaceId}
      workspaceName={effectiveWorkspaceName}
      workspaces={props.workspaces}
      agents={props.agents}
      agentName={undefined}
      engineLabel={undefined}
      liveRunsCount={session.liveRuns.length}
      dynamicModelsMap={session.dynamicModelsMap}
      orchestratorConfig={session.orchestratorConfig}
      catalogStateMap={session.catalogStateMap}
      dynamicAgentsMap={session.dynamicAgentsMap}
      ensureDynamicAgents={session.ensureDynamicAgents}
      sessionProjections={props.sessionProjections}
      driverDeclarations={props.driverDeclarations}
      ensureDynamicModels={session.ensureDynamicModels}
      isRefreshingModels={session.isRefreshingModels}
      onRefreshModels={session.refreshModels}
      activeDropdown={session.activeDropdown}
      editingTitleId={session.editingTitleId}
      titleInput={session.titleInput}
      showHistoryPopover={session.showHistoryPopover}
      knownThreadsList={session.knownThreadsList}
      embedded={props.embedded}
      onFocusThread={handleFocusThread}
      onFocusLeaf={session.handleFocusLeaf}
      onSplitLeaf={session.handleSplitLeaf}
      onCloseLeaf={session.handleCloseLeaf}
      onAssignThreadToLeaf={session.handleAssignThreadToLeaf}
      onCreateNewThreadInLeaf={handleCreateNewThreadInLeaf}
      onResizeSplit={session.handleResizeSplit}
      onCommitSplitLayout={session.handleCommitSplitLayout}
      onEqualizePanes={session.handleEqualizePanes}
      onSwapPane={session.handleSwapPane}
      onToggleMaximizePane={session.handleToggleMaximizePane}
      onClosePane={session.handleClosePane}
      onToggleSplit={session.handleToggleSplit}
      onToggleHistory={handleToggleHistory}
      onNewThread={session.handleCreateNewThread}
      onSelectHistoryThread={handleSelectHistoryThread}
      onPinThread={handlePinThread}
      onArchiveThread={handleArchiveThread}
      onStartRename={handleStartRename}
      onSaveRename={handleSaveRename}
      onChangeTitleInput={session.setTitleInput}
      onCancelRename={handleCancelRename}
      onRegenerateTitle={handleRegenerateTitle}
      regeneratingThreadIds={session.regeneratingThreadIds}
      recentlyUpdatedTitleIds={session.recentlyUpdatedTitleIds}
      onChangePrompt={handleChangePrompt}
      onSend={handleSend}
      onEnsurePersistedThread={session.ensurePersistedThread}
      onQueuePrompt={handleQueuePrompt}
      onUpdateQueuedRuns={handleUpdateQueuedRuns}
      onSendNowQueuedRun={handleSendNowQueuedRun}
      onSteerPrompt={handleSteerPrompt}
      onSetAttachments={handleSetAttachments}
      onStop={handleStop}
      onPickAttachments={handlePickAttachments}
      onStageFiles={handleStageFiles}
      onStagePaths={handleStagePaths}
      onRemoveAttachment={handleRemoveAttachment}
      onDropdownToggle={handleDropdownToggle}
      onUpdateConfig={handleUpdateConfig}
      onApprovalDecision={handleApprovalDecision}
      onRewindThread={handleRewindThread}
      onLoadEarlierItems={session.loadEarlierItems}
      onEnsureFullHydrated={session.ensureFullThreadHydrated}
      onDropThread={session.handleDropThread}
      onDropThreadOnLeaf={session.handleDropThreadOnLeaf}
    />
  );

  return (
    <div
      className="pane chat-surface chat-surface--thread"
      style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}
    >
      {threadGrid}
    </div>
  );
};

export const ChatView = React.memo(ChatViewInner);
