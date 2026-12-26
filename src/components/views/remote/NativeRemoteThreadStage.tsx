import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plug, RefreshCw, Server } from 'lucide-react';
import { useRemoteNodes } from '../../../hooks/useRemoteNodes';
import { useRemoteNodeSession } from '../../../hooks/useRemoteNodeSession';
import { useMessages } from '../../../lib/i18n';
import { remoteWorkspaceMessages } from '../../../lib/i18n/messages/remoteWorkspace';
import {
  adaptRemoteThreadToExtended,
  extractRemoteDynamicModels,
} from '../../../lib/remote/remoteThreadAdapter';
import { SingleThreadPane } from '../chat/SingleThreadPane';
import type { ApprovalDecision } from '../chat/ChatApprovalCard';
import type { ChatMode, ChatProvider, RemoteThreadHostMeta } from '../chat/types';
import {
  isThreadDetailRunning,
  normalizeNodeStatus,
  toRemoteApprovalDecision,
} from './remoteWorkspaceUtils';
import './native-remote-stage.css';

export interface NativeRemoteThreadStageProps {
  nodeId: string;
  workspaceId?: string;
  threadId?: string;
  rightDockVisible?: boolean;
  dockPosition?: 'right' | 'bottom';
  onToggleRightDock?: () => void;
  onClose?: () => void;
}

/**
 * Native Thread Stage adapter for threads hosted on a paired Remote Node.
 * Feeds Kite's real `SingleThreadPane` (including `SingleThreadHeader`, full
 * transcript renderer, `ChatComposer`, and inline approvals) with zero parallel
 * chat UI or nested Diffs/Terminal tabs (handled natively by host-aware `RightDock`).
 */
export const NativeRemoteThreadStage: React.FC<NativeRemoteThreadStageProps> = ({
  nodeId,
  workspaceId,
  threadId,
  rightDockVisible,
  dockPosition,
  onToggleRightDock,
  onClose,
}) => {
  const { t } = useMessages(remoteWorkspaceMessages);
  const { nodes, busyNodeId, busyAction, connect } = useRemoteNodes();
  const trimmedNodeId = nodeId.trim();

  const session = useRemoteNodeSession(trimmedNodeId || null, {
    workspaceId,
    threadId,
  });

  const [prompt, setPrompt] = useState('');
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [titleInput, setTitleInput] = useState('');
  const [pullingBack, setPullingBack] = useState(false);
  const [pullBackBanner, setPullBackBanner] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    const nextWs = workspaceId?.trim();
    if (nextWs && nextWs !== session.selectedWorkspaceId) {
      void session.selectWorkspace(nextWs);
    }
  }, [workspaceId, session.selectedWorkspaceId, session.selectWorkspace]);

  useEffect(() => {
    const nextThread = threadId?.trim();
    if (nextThread && nextThread !== session.selectedThreadId) {
      setEditingTitleId(null);
      setPullBackBanner(null);
      void session.selectThread(nextThread);
    }
  }, [threadId, session.selectedThreadId, session.selectThread]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === trimmedNodeId) ?? null,
    [nodes, trimmedNodeId]
  );

  const effectiveWorkspaceId = useMemo(() => {
    if (session.activeThread?.workspaceId) return session.activeThread.workspaceId;
    if (session.selectedWorkspaceId && session.selectedWorkspaceId !== 'all') {
      return session.selectedWorkspaceId;
    }
    return workspaceId?.trim() || null;
  }, [session.activeThread?.workspaceId, session.selectedWorkspaceId, workspaceId]);

  const effectiveThreadId =
    session.activeThread?.id ??
    session.selectedThreadId ??
    threadId?.trim() ??
    `remote-draft-${trimmedNodeId}`;

  const workspaceName = useMemo(() => {
    if (!effectiveWorkspaceId) return null;
    const found = session.workspaces.find((w) => w.id === effectiveWorkspaceId);
    return found ? found.displayName || found.name : null;
  }, [effectiveWorkspaceId, session.workspaces]);

  const threadSummary = useMemo(
    () =>
      effectiveThreadId
        ? session.threads.find((item) => item.id === effectiveThreadId) ?? null
        : null,
    [effectiveThreadId, session.threads]
  );

  const activeStatus = activeNode?.status ?? (session.error ? 'error' : 'connected');
  const canonicalStatus = normalizeNodeStatus(activeStatus);
  const resolvedHostProfile =
    session.hostProfile ?? session.bootstrap?.hostProfile ?? activeNode?.hostProfile ?? null;
  const pendingOutboxCount =
    session.pendingOutboxCount ?? activeNode?.pendingOutboxCount ?? 0;
  const currentBranch = session.branchInfo?.current?.trim() || null;
  const nodeName = activeNode?.name || trimmedNodeId;
  const hostOs = resolvedHostProfile?.os?.trim() || null;
  const estopActive = Boolean(session.bootstrap?.estop?.active || activeNode?.estopActive);
  const estopReason = session.bootstrap?.estop?.reason ?? null;

  const syncState: RemoteThreadHostMeta['syncState'] = useMemo(() => {
    const isOffline = canonicalStatus === 'disconnected' || canonicalStatus === 'error';
    if (isOffline || pendingOutboxCount > 0) return 'offline';
    if (
      session.isThreadRevalidating ||
      session.syncState === 'syncing' ||
      session.syncState === 'replaying' ||
      canonicalStatus === 'connecting' ||
      canonicalStatus === 'reconnecting'
    ) {
      return 'syncing';
    }
    return 'synced';
  }, [canonicalStatus, pendingOutboxCount, session.isThreadRevalidating, session.syncState]);

  const hostMeta = useMemo<RemoteThreadHostMeta>(
    () => ({
      nodeId: trimmedNodeId,
      nodeName,
      hostOs,
      remoteWorkspaceId: effectiveWorkspaceId,
      remoteWorkspaceName: workspaceName,
      branch: currentBranch,
      syncState,
      pendingOutboxCount,
      estopActive,
      estopReason,
    }),
    [
      trimmedNodeId,
      nodeName,
      hostOs,
      effectiveWorkspaceId,
      workspaceName,
      currentBranch,
      syncState,
      pendingOutboxCount,
      estopActive,
      estopReason,
    ]
  );

  const activeThreadRunning = isThreadDetailRunning(session.activeThread, session.liveRuns);

  const adaptedThread = useMemo(
    () =>
      adaptRemoteThreadToExtended({
        thread: session.activeThread,
        summary: threadSummary,
        fallbackThreadId: effectiveThreadId,
        fallbackTitle: t('inlineThreadUntitled'),
        streamingDelta: session.streamingDelta,
        pendingApprovals: session.pendingApprovals,
        isRunning: activeThreadRunning,
        hostMeta,
      }),
    [
      session.activeThread,
      threadSummary,
      effectiveThreadId,
      t,
      session.streamingDelta,
      session.pendingApprovals,
      activeThreadRunning,
      hostMeta,
    ]
  );

  const dynamicModels = useMemo(
    () => extractRemoteDynamicModels(session.bootstrap?.providerModels, adaptedThread.provider),
    [session.bootstrap?.providerModels, adaptedThread.provider]
  );

  const remoteWorkspaceOptions = useMemo(
    () =>
      session.workspaces.map((ws) => ({
        id: ws.id,
        displayName: ws.displayName || ws.name || ws.id,
        name: ws.name,
      })),
    [session.workspaces]
  );

  const handleSend = useCallback(
    async (overridePrompt?: string) => {
      const text = (overridePrompt ?? prompt).trim();
      if (!text) return false;
      const result = await session.sendPrompt(text);
      if (result) {
        setPrompt('');
        return true;
      }
      return false;
    },
    [prompt, session]
  );

  const handleStop = useCallback(() => {
    void session.cancelActiveRun();
  }, [session]);

  const handleApprovalDecision = useCallback(
    (decision: ApprovalDecision, reqId: string) => {
      if (!effectiveThreadId) return;
      void session.resolveApproval(
        effectiveThreadId,
        toRemoteApprovalDecision(decision),
        reqId
      );
    },
    [effectiveThreadId, session]
  );

  const handleUpdateConfig = useCallback(
    (patch: {
      provider?: ChatProvider;
      mode?: ChatMode;
      model?: string | null;
      workspaceId?: string | null;
    }) => {
      if (patch.workspaceId && patch.workspaceId !== effectiveWorkspaceId) {
        void session.selectWorkspace(patch.workspaceId);
      }
      const rpcPatch: { provider?: string; model?: string; mode?: string } = {};
      if (patch.provider) rpcPatch.provider = patch.provider;
      if (patch.model) rpcPatch.model = patch.model;
      if (patch.mode) rpcPatch.mode = patch.mode;
      if (Object.keys(rpcPatch).length > 0) {
        void session.configureThread(rpcPatch);
      }
    },
    [effectiveWorkspaceId, session]
  );

  const handleStartRename = useCallback((id: string, title: string) => {
    setEditingTitleId(id);
    setTitleInput(title);
  }, []);

  const handleSaveRename = useCallback(() => {
    const targetId = editingTitleId;
    const trimmed = titleInput.trim();
    setEditingTitleId(null);
    if (!targetId || !trimmed || !session.renameThread) return;
    void session.renameThread(targetId, trimmed);
  }, [editingTitleId, titleInput, session]);

  const handleCancelRename = useCallback(() => {
    setEditingTitleId(null);
  }, []);

  const handleNewRemoteThread = useCallback(async () => {
    const created = await session.createThread({
      kind: 'general',
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
    });
    return created?.id ?? null;
  }, [session, effectiveWorkspaceId]);

  const handlePullBack = useCallback(async () => {
    if (!session.pullBackActiveThread || pullingBack) return;
    setPullingBack(true);
    setPullBackBanner(null);
    try {
      const res = await session.pullBackActiveThread({
        includeDirty: true,
        createWorktree: true,
      });
      if (res?.ok) {
        setPullBackBanner({
          tone: 'ok',
          text: res.worktreePath
            ? `Pulled back into local worktree (${res.worktreePath}).`
            : 'Thread pulled back to Local.',
        });
      } else {
        setPullBackBanner({
          tone: 'error',
          text:
            res?.portReport?.warnings?.[0] ||
            'Could not pull thread back to Local.',
        });
      }
    } catch (err) {
      setPullBackBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not pull thread back to Local.',
      });
    } finally {
      setPullingBack(false);
    }
  }, [session, pullingBack]);

  const handleReconnect = useCallback(async () => {
    if (!trimmedNodeId) return;
    const res = await connect(trimmedNodeId);
    if (res) {
      await session.refresh();
    }
  }, [trimmedNodeId, connect, session]);

  const isConnectBusy = busyNodeId === trimmedNodeId && busyAction === 'connect';
  const showDisconnectedCard =
    (canonicalStatus === 'disconnected' || canonicalStatus === 'error') &&
    !session.activeThread &&
    !session.threadLoading;

  if (showDisconnectedCard) {
    return (
      <section
        data-testid="native-remote-thread-offline"
        className="native-remote-stage__offline"
      >
        <div className="native-remote-stage__offline-icon">
          <Server size={20} strokeWidth={1.6} aria-hidden="true" />
        </div>
        <h2 className="native-remote-stage__offline-title">
          {t('inlineDisconnectedCardTitle')}
        </h2>
        <p className="native-remote-stage__offline-desc">
          {activeNode?.lastError || session.error || t('inlineDisconnectedCardDesc', { name: nodeName })}
        </p>
        <button
          type="button"
          onClick={() => void handleReconnect()}
          disabled={isConnectBusy}
          data-testid="native-remote-reconnect-btn"
          className="primary-button"
        >
          {isConnectBusy ? (
            <RefreshCw size={13} strokeWidth={1.6} className="native-remote-stage__spin" aria-hidden="true" />
          ) : (
            <Plug size={13} strokeWidth={1.6} aria-hidden="true" />
          )}
          <span>{t('reconnectButton')}</span>
        </button>
      </section>
    );
  }

  return (
    <div
      data-testid="native-remote-thread-stage"
      data-remote-node-id={trimmedNodeId}
      className="native-remote-stage"
    >
      {pullBackBanner ? (
        <div
          role="status"
          data-testid="native-remote-pullback-banner"
          className={
            pullBackBanner.tone === 'error'
              ? 'native-remote-stage__banner native-remote-stage__banner--error'
              : 'native-remote-stage__banner'
          }
        >
          <span>{pullBackBanner.text}</span>
          <button
            type="button"
            className="chrome-button"
            onClick={() => setPullBackBanner(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <SingleThreadPane
        thread={adaptedThread}
        workspaceId={effectiveWorkspaceId}
        workspaceName={workspaceName ?? undefined}
        workspaces={remoteWorkspaceOptions}
        isFocused={true}
        isMulti={false}
        running={activeThreadRunning}
        prompt={prompt}
        attachments={[]}
        liveRunsCount={session.liveRuns.length}
        dynamicModels={dynamicModels}
        editingTitleId={editingTitleId}
        titleInput={titleInput}
        onFocus={() => {}}
        onClosePane={() => onClose?.()}
        canSplit={false}
        onNewThread={handleNewRemoteThread}
        onStartRename={handleStartRename}
        onSaveRename={handleSaveRename}
        onChangeTitleInput={setTitleInput}
        onCancelRename={handleCancelRename}
        onChangePrompt={setPrompt}
        onSend={handleSend}
        onStop={handleStop}
        onPickAttachments={() => {}}
        onStageFiles={() => {}}
        onStagePaths={() => {}}
        onRemoveAttachment={() => {}}
        onUpdateConfig={handleUpdateConfig}
        onApprovalDecision={handleApprovalDecision}
        onLoadEarlierItems={() => {
          void session.loadEarlierMessages();
        }}
        showRightDockToggle={true}
        rightDockVisible={rightDockVisible}
        dockPosition={dockPosition}
        onToggleRightDock={onToggleRightDock}
        isTopLeftPane={true}
        onPullBackRemoteThread={session.pullBackActiveThread ? handlePullBack : undefined}
        pullingBackRemoteThread={pullingBack}
        onReconnectRemoteHost={handleReconnect}
      />
    </div>
  );
};
