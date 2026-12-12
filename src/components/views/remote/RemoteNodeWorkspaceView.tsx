import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  FileDiff,
  MessageSquare,
  Plug,
  Server,
  Settings2,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useRemoteNodes } from '../../../hooks/useRemoteNodes';
import { useRemoteNodeSession } from '../../../hooks/useRemoteNodeSession';
import { useMessages } from '../../../lib/i18n';
import { remoteWorkspaceMessages } from '../../../lib/i18n/messages/remoteWorkspace';
import type { RemoteWorkspaceTab } from '../../../lib/remoteNodeNav';
import { openSettingsTab } from '../../../lib/settingsNav';
import { RemoteApprovalsPane } from './RemoteApprovalsPane';
import { RemoteChangesPane } from './RemoteChangesPane';
import { RemoteThreadPane } from './RemoteThreadPane';
import { RemoteWorkspaceHeader } from './RemoteWorkspaceHeader';
import { RemoteWorkspaceRail } from './RemoteWorkspaceRail';
import {
  getNodeStatusLabel,
  isThreadDetailRunning,
} from './remoteWorkspaceUtils';
import './remote-workspace.css';

export interface RemoteNodeWorkspaceViewProps {
  nodeId: string;
  initialWorkspaceId?: string;
  initialThreadId?: string;
  initialTab?: RemoteWorkspaceTab;
  onSelectNode?: (nodeId: string) => void;
  onClose: () => void;
}

export const RemoteNodeWorkspaceView: React.FC<RemoteNodeWorkspaceViewProps> = ({
  nodeId,
  initialWorkspaceId,
  initialThreadId,
  initialTab = 'thread',
  onSelectNode,
  onClose,
}) => {
  const { t } = useMessages(remoteWorkspaceMessages);
  const {
    nodes,
    loading: nodesLoading,
    error: nodesError,
    busyNodeId,
    busyAction,
    lastSyncByNodeId,
    connect,
    syncConfig,
  } = useRemoteNodes();

  const [activeNodeId, setActiveNodeId] = useState<string>(nodeId.trim());
  const [activeTab, setActiveTab] = useState<RemoteWorkspaceTab>(initialTab);
  const [creatorOpen, setCreatorOpen] = useState(false);

  useEffect(() => {
    const trimmed = nodeId.trim();
    if (trimmed) {
      setActiveNodeId(trimmed);
    }
  }, [nodeId]);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const effectiveNodeId = useMemo(() => {
    if (activeNodeId && nodes.some((n) => n.id === activeNodeId)) {
      return activeNodeId;
    }
    if (activeNodeId) return activeNodeId;
    return nodes[0]?.id ?? '';
  }, [activeNodeId, nodes]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === effectiveNodeId) ?? null,
    [effectiveNodeId, nodes]
  );

  const matchesInitialNode = effectiveNodeId === nodeId.trim();
  const session = useRemoteNodeSession(effectiveNodeId || null, {
    workspaceId: matchesInitialNode ? initialWorkspaceId : undefined,
    threadId: matchesInitialNode ? initialThreadId : undefined,
  });

  const providerIds = useMemo(
    () => Object.keys(session.bootstrap?.providerModels ?? {}),
    [session.bootstrap]
  );

  useEffect(() => {
    if (activeTab === 'changes' && effectiveNodeId && session.selectedWorkspaceId !== 'all') {
      void session.loadChanges(session.selectedWorkspaceId);
    }
  }, [activeTab, effectiveNodeId, session.selectedWorkspaceId, session.loadChanges]);

  const handleSelectNode = (nextId: string) => {
    setActiveNodeId(nextId);
    setCreatorOpen(false);
    onSelectNode?.(nextId);
  };

  const handleReconnect = async () => {
    if (!effectiveNodeId) return;
    const res = await connect(effectiveNodeId);
    if (res) {
      await session.refresh();
    }
  };

  const handleSyncConfig = async () => {
    if (!effectiveNodeId) return;
    await syncConfig(effectiveNodeId, 'merge');
  };

  const handleSwitchTab = (nextTab: RemoteWorkspaceTab) => {
    setActiveTab(nextTab);
  };

  const handleOpenThreadFromApproval = (threadId: string) => {
    setActiveTab('thread');
    void session.selectThread(threadId);
  };

  if (nodes.length === 0 && !nodesLoading && !session.bootstrap && !session.loading) {
    return (
      <section
        data-testid="remote-workspace-no-nodes"
        className="remote-ws remote-ws--empty"
      >
        <div className="remote-ws__empty-icon remote-ws__empty-icon--accent">
          <Server size={22} aria-hidden="true" />
        </div>
        <h2 className="remote-ws__empty-title">{t('noNodesPaired')}</h2>
        <p className="remote-ws__empty-desc">{t('noNodesDescription')}</p>
        <div className="remote-ws__empty-actions">
          <button
            type="button"
            onClick={() => openSettingsTab('remote')}
            data-testid="remote-empty-manage-nodes"
            className="remote-ws__btn remote-ws__btn--primary"
          >
            <Settings2 size={13} aria-hidden="true" />
            <span>{t('manageNodesButton')}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            data-testid="remote-empty-back-local"
            className="remote-ws__btn"
          >
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{t('backToLocalButton')}</span>
          </button>
        </div>
      </section>
    );
  }

  const activeStatus = activeNode?.status ?? (session.error ? 'error' : 'connected');
  const isBusyThisNode = busyNodeId === effectiveNodeId;
  const isConnectBusy = isBusyThisNode && busyAction === 'connect';
  const isSyncBusy = isBusyThisNode && busyAction === 'sync';
  const showDisconnectedBanner =
    activeStatus === 'disconnected' ||
    activeStatus === 'error' ||
    Boolean(session.error) ||
    Boolean(nodesError);
  const currentBranch = session.branchInfo?.current?.trim() || null;
  const lastSync = effectiveNodeId ? lastSyncByNodeId[effectiveNodeId] : undefined;
  const activeThreadRunning = isThreadDetailRunning(session.activeThread, session.liveRuns);

  return (
    <section
      data-testid="remote-node-workspace-view"
      className="remote-ws"
    >
      <RemoteWorkspaceHeader
        nodes={nodes}
        effectiveNodeId={effectiveNodeId}
        activeNode={activeNode}
        activeStatus={activeStatus}
        currentBranch={currentBranch}
        isSyncBusy={isSyncBusy}
        sessionLoading={session.loading}
        onSelectNode={handleSelectNode}
        onSyncConfig={handleSyncConfig}
        onRefresh={session.refresh}
        onManageNodes={() => openSettingsTab('remote')}
        onClose={onClose}
        t={t}
      />

      {lastSync && !lastSync.dryRun && (
        <div
          data-testid="remote-sync-summary-banner"
          className="remote-ws__sync-banner"
        >
          {t('syncResultSummary', {
            agents:
              (lastSync.localApplied?.agentsAdded ?? 0) +
              (lastSync.localApplied?.agentsUpdated ?? 0) +
              (lastSync.remoteApplied?.agentsAdded ?? 0) +
              (lastSync.remoteApplied?.agentsUpdated ?? 0),
            playbooks:
              (lastSync.localApplied?.playbooksAdded ?? 0) +
              (lastSync.localApplied?.playbooksUpdated ?? 0) +
              (lastSync.remoteApplied?.playbooksAdded ?? 0) +
              (lastSync.remoteApplied?.playbooksUpdated ?? 0),
            preferences:
              (lastSync.localApplied?.preferencesUpdated ?? 0) +
              (lastSync.remoteApplied?.preferencesUpdated ?? 0),
          })}
        </div>
      )}

      {showDisconnectedBanner && (
        <div
          role="alert"
          data-testid="remote-disconnected-banner"
          className="remote-ws__alert remote-ws__alert--error"
        >
          <div className="remote-ws__alert-content">
            <AlertTriangle size={15} aria-hidden="true" className="remote-ws__alert-icon" />
            <div className="remote-ws__alert-copy">
              <div className="remote-ws__alert-title">
                {t('disconnectedBannerTitle', {
                  status: getNodeStatusLabel(activeStatus, t),
                })}
              </div>
              <div className="remote-ws__alert-desc">
                {activeNode?.lastError || session.error || nodesError || t('disconnectedBannerDesc')}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={!effectiveNodeId || isConnectBusy}
            onClick={() => void handleReconnect()}
            data-testid="remote-banner-connect-btn"
            className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--primary"
          >
            <Plug size={12} aria-hidden="true" />
            <span>{isConnectBusy ? t('reconnectingButton') : t('reconnectButton')}</span>
          </button>
        </div>
      )}

      {session.actionError && (
        <div
          role="alert"
          data-testid="remote-action-error-banner"
          className="remote-ws__alert remote-ws__alert--warning"
        >
          <span className="remote-ws__alert-message">{session.actionError}</span>
          <button
            type="button"
            onClick={session.clearError}
            data-testid="remote-dismiss-error-btn"
            className="remote-ws__btn remote-ws__btn--sm"
          >
            <X size={11} aria-hidden="true" />
            <span>{t('dismissError')}</span>
          </button>
        </div>
      )}

      <div className="remote-ws__body">
        <RemoteWorkspaceRail
          workspaces={session.workspaces}
          agents={session.agents}
          providerIds={providerIds}
          selectedWorkspaceId={session.selectedWorkspaceId}
          threadFilter={session.threadFilter}
          threads={session.threads}
          selectedThreadId={session.selectedThreadId}
          liveRuns={session.liveRuns}
          pendingApprovals={session.pendingApprovals}
          creatorOpen={creatorOpen}
          onSetCreatorOpen={setCreatorOpen}
          onSelectWorkspace={session.selectWorkspace}
          onSetThreadFilter={session.setThreadFilter}
          onSelectThread={session.selectThread}
          onCreateThread={session.createThread}
          onThreadOpened={() => setActiveTab('thread')}
          t={t}
        />

        <main className="remote-ws__main">
          <div
            role="tablist"
            aria-label={t('viewTitle')}
            className="remote-ws__tabs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'thread'}
              onClick={() => handleSwitchTab('thread')}
              data-testid="remote-tab-thread"
              className={activeTab === 'thread' ? 'remote-ws__tab is-active' : 'remote-ws__tab'}
            >
              <MessageSquare size={12} aria-hidden="true" />
              <span>{t('tabThread')}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'approvals'}
              onClick={() => handleSwitchTab('approvals')}
              data-testid="remote-tab-approvals"
              className={activeTab === 'approvals' ? 'remote-ws__tab is-active' : 'remote-ws__tab'}
            >
              <ShieldAlert size={12} aria-hidden="true" />
              <span>{t('tabApprovals')}</span>
              {session.pendingApprovals.length > 0 && (
                <span className="remote-ws__tab-badge remote-ws__tab-badge--amber">
                  {session.pendingApprovals.length}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'changes'}
              onClick={() => handleSwitchTab('changes')}
              data-testid="remote-tab-changes"
              className={activeTab === 'changes' ? 'remote-ws__tab is-active' : 'remote-ws__tab'}
            >
              <FileDiff size={12} aria-hidden="true" />
              <span>{t('tabChanges')}</span>
              {session.changes.length > 0 && (
                <span className="remote-ws__tab-badge">{session.changes.length}</span>
              )}
            </button>
          </div>

          {activeTab === 'thread' && (
            <RemoteThreadPane
              activeThread={session.activeThread}
              liveRuns={session.liveRuns}
              pendingApprovals={session.pendingApprovals}
              streamingDelta={session.streamingDelta}
              threadLoading={session.threadLoading}
              sending={session.sending}
              isRunning={activeThreadRunning}
              onSendPrompt={session.sendPrompt}
              onCancelActiveRun={session.cancelActiveRun}
              onResolveApproval={session.resolveApproval}
              t={t}
            />
          )}

          {activeTab === 'approvals' && (
            <RemoteApprovalsPane
              pendingApprovals={session.pendingApprovals}
              onOpenThread={handleOpenThreadFromApproval}
              onResolveApproval={session.resolveApproval}
              t={t}
            />
          )}

          {activeTab === 'changes' && (
            <RemoteChangesPane
              workspaces={session.workspaces}
              selectedWorkspaceId={session.selectedWorkspaceId}
              branchInfo={session.branchInfo}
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
        </main>
      </div>
    </section>
  );
};
