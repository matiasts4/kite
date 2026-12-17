import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileDiff,
  Folder,
  GitBranch,
  MessageSquare,
  Pencil,
  Plug,
  RefreshCw,
  Server,
  Settings2,
  Terminal,
} from 'lucide-react';
import { useRemoteNodes } from '../../../hooks/useRemoteNodes';
import { useRemoteNodeSession } from '../../../hooks/useRemoteNodeSession';
import { useMessages } from '../../../lib/i18n';
import { remoteWorkspaceMessages } from '../../../lib/i18n/messages/remoteWorkspace';
import { openRemoteWorkspace } from '../../../lib/remoteNodeNav';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { RemoteChangesPane } from './RemoteChangesPane';
import { RemoteTerminalPane } from './RemoteTerminalPane';
import { RemoteThreadPane } from './RemoteThreadPane';
import {
  buildRepoFreshnessTooltip,
  formatRepoFreshnessLabel,
} from './RemoteWorkspaceHeader';
import { isThreadDetailRunning, normalizeNodeStatus } from './remoteWorkspaceUtils';
import './remote-workspace.css';

export type InlineRemoteThreadTab = 'thread' | 'changes' | 'terminal';

export interface InlineRemoteThreadViewProps {
  nodeId: string;
  workspaceId?: string;
  threadId?: string;
  initialTab?: InlineRemoteThreadTab;
  onClose?: () => void;
}

export const InlineRemoteThreadView: React.FC<InlineRemoteThreadViewProps> = ({
  nodeId,
  workspaceId,
  threadId,
  initialTab = 'thread',
  onClose: _onClose,
}) => {
  const { t } = useMessages(remoteWorkspaceMessages);
  const { nodes, busyNodeId, busyAction, connect } = useRemoteNodes();
  const trimmedNodeId = nodeId.trim();

  const session = useRemoteNodeSession(trimmedNodeId || null, {
    workspaceId,
    threadId,
  });

  const [activeTab, setActiveTab] = useState<InlineRemoteThreadTab>(initialTab);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const nextWs = workspaceId?.trim();
    if (nextWs && nextWs !== session.selectedWorkspaceId) {
      void session.selectWorkspace(nextWs);
    }
  }, [workspaceId, session.selectedWorkspaceId, session.selectWorkspace]);

  useEffect(() => {
    const nextThread = threadId?.trim();
    if (nextThread && nextThread !== session.selectedThreadId) {
      setEditingTitle(false);
      void session.selectThread(nextThread);
    }
  }, [threadId, session.selectedThreadId, session.selectThread]);

  useEffect(() => {
    if (activeTab === 'changes' && trimmedNodeId && session.selectedWorkspaceId !== 'all') {
      void session.loadChanges(session.selectedWorkspaceId);
    }
  }, [activeTab, trimmedNodeId, session.selectedWorkspaceId, session.loadChanges]);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === trimmedNodeId) ?? null,
    [nodes, trimmedNodeId]
  );

  const effectiveWorkspaceId = useMemo(() => {
    if (session.activeThread?.workspaceId) return session.activeThread.workspaceId;
    if (session.selectedWorkspaceId && session.selectedWorkspaceId !== 'all') {
      return session.selectedWorkspaceId;
    }
    return workspaceId?.trim() || 'all';
  }, [session.activeThread?.workspaceId, session.selectedWorkspaceId, workspaceId]);

  const effectiveThreadId = session.activeThread?.id ?? session.selectedThreadId ?? threadId?.trim() ?? null;

  const workspaceName = useMemo(() => {
    if (!effectiveWorkspaceId || effectiveWorkspaceId === 'all') return null;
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

  const threadTitle =
    session.activeThread?.title?.trim() ||
    threadSummary?.title?.trim() ||
    t('inlineThreadUntitled');

  const activeStatus = activeNode?.status ?? (session.error ? 'error' : 'connected');
  const canonicalStatus = normalizeNodeStatus(activeStatus);
  const resolvedHostProfile =
    session.hostProfile ?? session.bootstrap?.hostProfile ?? activeNode?.hostProfile ?? null;
  const pendingOutboxCount =
    session.pendingOutboxCount ?? activeNode?.pendingOutboxCount ?? 0;
  const currentBranch = session.branchInfo?.current?.trim() || null;
  const nodeName = activeNode?.name || trimmedNodeId;
  const hostOs = resolvedHostProfile?.os?.trim() || null;

  const syncIndicator = useMemo(() => {
    const isOffline = canonicalStatus === 'disconnected' || canonicalStatus === 'error';
    if (isOffline || pendingOutboxCount > 0) {
      return {
        state: 'offline' as const,
        label:
          pendingOutboxCount > 0
            ? t('inlineSyncOfflineQueued', { count: pendingOutboxCount })
            : t('inlineSyncOffline'),
      };
    }
    if (
      session.isThreadRevalidating ||
      session.syncState === 'syncing' ||
      session.syncState === 'replaying' ||
      canonicalStatus === 'connecting' ||
      canonicalStatus === 'reconnecting'
    ) {
      return {
        state: 'syncing' as const,
        label: t('inlineSyncSyncing'),
      };
    }
    return {
      state: 'synced' as const,
      label: t('inlineSyncSynced'),
    };
  }, [
    canonicalStatus,
    pendingOutboxCount,
    session.isThreadRevalidating,
    session.syncState,
    t,
  ]);

  const handleOpenNodeOps = useCallback(() => {
    openRemoteWorkspace({
      nodeId: trimmedNodeId,
      ...(effectiveWorkspaceId && effectiveWorkspaceId !== 'all'
        ? { workspaceId: effectiveWorkspaceId }
        : {}),
      ...(effectiveThreadId ? { threadId: effectiveThreadId } : {}),
      tab: 'overview',
      mode: 'node-ops',
    });
  }, [trimmedNodeId, effectiveWorkspaceId, effectiveThreadId]);

  const handleStartTitleEdit = useCallback(() => {
    if (!effectiveThreadId || !session.renameThread) return;
    setTitleDraft(threadTitle);
    setEditingTitle(true);
  }, [effectiveThreadId, session.renameThread, threadTitle]);

  const handleCommitTitle = useCallback(async () => {
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (!effectiveThreadId || !session.renameThread || !trimmed || trimmed === threadTitle) {
      return;
    }
    setSavingTitle(true);
    try {
      await session.renameThread(effectiveThreadId, trimmed);
    } finally {
      setSavingTitle(false);
    }
  }, [titleDraft, effectiveThreadId, session, threadTitle]);

  const handleTitleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void handleCommitTitle();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setEditingTitle(false);
      }
    },
    [handleCommitTitle]
  );

  const handleReconnect = useCallback(async () => {
    if (!trimmedNodeId) return;
    const res = await connect(trimmedNodeId);
    if (res) {
      await session.refresh();
    }
  }, [trimmedNodeId, connect, session]);

  const isConnectBusy = busyNodeId === trimmedNodeId && busyAction === 'connect';
  const activeThreadRunning = isThreadDetailRunning(session.activeThread, session.liveRuns);
  const estopActive = Boolean(session.bootstrap?.estop?.active || activeNode?.estopActive);
  const estopReason = session.bootstrap?.estop?.reason ?? null;
  const showDisconnectedCard =
    (canonicalStatus === 'disconnected' || canonicalStatus === 'error') &&
    !session.activeThread &&
    !session.threadLoading;

  return (
    <section
      data-testid="inline-remote-thread-view"
      className="inline-remote-view"
    >
      <header className="inline-remote-header">
        <div className="inline-remote-header__lead">
          <div className="inline-remote-header__title-group">
            {editingTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                value={titleDraft}
                disabled={savingTitle}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void handleCommitTitle()}
                onKeyDown={handleTitleKeyDown}
                aria-label={t('renameThreadLabel')}
                placeholder={t('renameThreadPlaceholder')}
                data-testid="inline-remote-title-input"
                className="inline-remote-header__title-input"
              />
            ) : (
              <button
                type="button"
                onClick={handleStartTitleEdit}
                disabled={!effectiveThreadId || !session.renameThread}
                title={t('renameThreadLabel')}
                data-testid="inline-remote-title-btn"
                className="inline-remote-header__title-btn"
              >
                <span className="inline-remote-header__title-text">{threadTitle}</span>
                {effectiveThreadId && session.renameThread && (
                  <Pencil
                    size={12}
                    strokeWidth={1.7}
                    aria-hidden="true"
                    className="inline-remote-header__title-edit-icon"
                  />
                )}
              </button>
            )}

            {workspaceName && (
              <span
                className="inline-remote-header__breadcrumb"
                title={workspaceName}
                data-testid="inline-remote-workspace-breadcrumb"
              >
                <Folder size={12} strokeWidth={1.6} aria-hidden="true" />
                <span className="remote-ws__truncate">{workspaceName}</span>
              </span>
            )}
          </div>

          <div
            className="inline-remote-header__host-pill"
            data-testid="inline-remote-host-pill"
          >
            <Server size={12} strokeWidth={1.7} aria-hidden="true" />
            <span className="remote-ws__truncate">{nodeName}</span>
            {hostOs && (
              <>
                <span className="inline-remote-header__host-sep" aria-hidden="true">
                  ·
                </span>
                <span>{hostOs}</span>
              </>
            )}
            {currentBranch && (
              <>
                <span className="inline-remote-header__host-sep" aria-hidden="true">
                  ·
                </span>
                <span className="inline-remote-header__host-branch">
                  <GitBranch size={11} strokeWidth={1.7} aria-hidden="true" />
                  <span className="remote-ws__truncate">{currentBranch}</span>
                </span>
              </>
            )}
            <span className="inline-remote-header__host-sep" aria-hidden="true">
              ·
            </span>
            <span
              className="inline-remote-header__sync"
              data-sync-state={syncIndicator.state}
              data-testid="inline-remote-sync-indicator"
            >
              <span className="inline-remote-header__sync-dot" aria-hidden="true" />
              <span>{syncIndicator.label}</span>
            </span>
          </div>

          {session.repoFreshness && (
            <div
              className="remote-ws__freshness-group"
              data-testid="inline-remote-freshness-group"
            >
              <span
                className="remote-ws__freshness-pill"
                data-freshness={session.repoFreshness.status}
                data-testid="inline-remote-freshness-pill"
                title={buildRepoFreshnessTooltip(session.repoFreshness, t)}
              >
                {formatRepoFreshnessLabel(session.repoFreshness, t)}
              </span>
              {session.repoFreshness.canFastForward && session.fastForwardWorkspace && (
                <button
                  type="button"
                  disabled={Boolean(session.fastForwardingWorkspace)}
                  onClick={() => void session.fastForwardWorkspace?.(effectiveWorkspaceId)}
                  aria-label={t('freshnessFastForwardAria')}
                  data-testid="inline-remote-fast-forward-btn"
                  className="remote-ws__freshness-ff-btn"
                >
                  <RefreshCw
                    size={11}
                    strokeWidth={1.7}
                    aria-hidden="true"
                    className={
                      session.fastForwardingWorkspace ? 'remote-ws__icon--spin' : undefined
                    }
                  />
                  <span>
                    {session.fastForwardingWorkspace
                      ? t('freshnessFastForwardingBtn')
                      : t('freshnessFastForwardBtn')}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="inline-remote-header__actions">
          <div
            className="remote-ws__segmented-tabs"
            role="tablist"
            aria-label={t('viewTitle')}
          >
            {(
              [
                {
                  id: 'thread' as const,
                  label: t('inlineTabChat'),
                  icon: MessageSquare,
                  count: 0,
                },
                {
                  id: 'changes' as const,
                  label: t('inlineTabDiffs'),
                  icon: FileDiff,
                  count: session.changes.length,
                },
                {
                  id: 'terminal' as const,
                  label: t('inlineTabTerminal'),
                  icon: Terminal,
                  count: 0,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`inline-remote-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={
                    isSelected
                      ? 'remote-ws__seg-tab is-active'
                      : 'remote-ws__seg-tab'
                  }
                >
                  {isSelected && (
                    <SegmentedIndicator group="inline-remote-tab" />
                  )}
                  <span className="remote-ws__seg-content">
                    <Icon size={12} strokeWidth={1.7} aria-hidden="true" />
                    <span>{tab.label}</span>
                    {tab.count > 0 && (
                      <span
                        className="remote-ws__seg-count"
                        data-testid="inline-remote-changes-count"
                      >
                        {tab.count}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleOpenNodeOps}
            aria-label={t('inlineNodeOpsAria')}
            data-testid="inline-remote-node-ops-btn"
            className="remote-ws__btn remote-ws__btn--row"
          >
            <Settings2 size={12} strokeWidth={1.7} aria-hidden="true" />
            <span>{t('inlineNodeOpsButton')}</span>
          </button>
        </div>
      </header>

      <div className="inline-remote-view__body">
        {session.repoFreshnessError && (
          <div
            role="alert"
            data-testid="inline-remote-freshness-error"
            className="remote-ws__freshness-error"
          >
            {session.repoFreshnessError}
          </div>
        )}
        {showDisconnectedCard ? (
          <div
            className="inline-remote-reconnect"
            data-testid="inline-remote-reconnect-card"
          >
            <div className="remote-ws__empty-icon">
              <Server size={18} strokeWidth={1.6} aria-hidden="true" />
            </div>
            <h2 className="remote-ws__empty-title">
              {t('inlineDisconnectedCardTitle')}
            </h2>
            <p className="remote-ws__empty-desc">
              {t('inlineDisconnectedCardDesc', { name: nodeName })}
            </p>
            <div className="remote-ws__empty-actions">
              <button
                type="button"
                disabled={isConnectBusy}
                onClick={() => void handleReconnect()}
                data-testid="inline-remote-reconnect-btn"
                className="remote-ws__btn remote-ws__btn--primary"
              >
                <Plug size={13} aria-hidden="true" />
                <span>{isConnectBusy ? t('reconnectingButton') : t('reconnectButton')}</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {activeTab === 'thread' && (
              <RemoteThreadPane
                activeThread={session.activeThread}
                workspaceName={workspaceName}
                liveRuns={session.liveRuns}
                pendingApprovals={session.pendingApprovals}
                providerModels={session.bootstrap?.providerModels}
                streamingDelta={session.streamingDelta}
                threadLoading={Boolean(session.threadLoading && !session.activeThread)}
                loadingOlder={session.loadingOlder}
                sending={session.sending}
                isRunning={activeThreadRunning}
                onSendPrompt={session.sendPrompt}
                onCancelActiveRun={session.cancelActiveRun}
                onResolveApproval={session.resolveApproval}
                onLoadEarlierMessages={session.loadEarlierMessages}
                onConfigureThread={session.configureThread}
                onPullBackThread={session.pullBackActiveThread}
                onRenameThread={session.renameThread}
                onOpenOverview={handleOpenNodeOps}
                t={t}
              />
            )}

            {activeTab === 'changes' && (
              <RemoteChangesPane
                workspaces={session.workspaces}
                selectedWorkspaceId={session.selectedWorkspaceId}
                branchInfo={session.branchInfo}
                changesUpstream={session.changesUpstream}
                changes={session.changes}
                selectedDiffPath={session.selectedDiffPath}
                activeDiff={session.activeDiff}
                diffBinary={session.diffBinary}
                diffTruncated={session.diffTruncated}
                diffLoading={session.diffLoading}
                onSelectWorkspace={session.selectWorkspace}
                onLoadChanges={session.loadChanges}
                onSelectDiffFile={session.selectDiffFile}
                t={t}
              />
            )}

            {activeTab === 'terminal' && (
              <RemoteTerminalPane
                nodeId={trimmedNodeId}
                workspaces={session.workspaces}
                selectedWorkspaceId={session.selectedWorkspaceId}
                estopActive={estopActive}
                estopReason={estopReason}
                t={t}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
};
