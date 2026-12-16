import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Plug,
  RefreshCw,
  Server,
  Settings2,
  X,
} from 'lucide-react';
import { CURRENT_APP_VERSION } from '../../../hooks/useAppUpdater';
import { useRemoteNodes } from '../../../hooks/useRemoteNodes';
import { useRemoteNodeSession } from '../../../hooks/useRemoteNodeSession';
import { useMessages } from '../../../lib/i18n';
import { remoteWorkspaceMessages } from '../../../lib/i18n/messages/remoteWorkspace';
import type { RemoteWorkspaceTab } from '../../../lib/remoteNodeNav';
import { openSettingsTab } from '../../../lib/settingsNav';
import { RemoteApprovalsPane } from './RemoteApprovalsPane';
import { RemoteChangesPane } from './RemoteChangesPane';
import { RemoteOverviewPane } from './RemoteOverviewPane';
import { RemoteTerminalPane } from './RemoteTerminalPane';
import { RemoteThreadPane } from './RemoteThreadPane';
import { RemoteWorkspaceHeader } from './RemoteWorkspaceHeader';
import { RemoteWorkspaceRail } from './RemoteWorkspaceRail';
import {
  formatRelativeLastSeen,
  getNodeStatusLabel,
  isThreadDetailRunning,
  normalizeNodeStatus,
} from './remoteWorkspaceUtils';
import './remote-workspace.css';

export interface RemoteNodeWorkspaceViewProps {
  nodeId: string;
  initialWorkspaceId?: string;
  initialThreadId?: string;
  initialTab?: RemoteWorkspaceTab;
  desktopAppVersion?: string;
  onSelectNode?: (nodeId: string) => void;
  onClose: () => void;
}

export const RemoteNodeWorkspaceView: React.FC<RemoteNodeWorkspaceViewProps> = ({
  nodeId,
  initialWorkspaceId,
  initialThreadId,
  initialTab = 'thread',
  desktopAppVersion = CURRENT_APP_VERSION,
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
  const [creatorWorkspaceSeed, setCreatorWorkspaceSeed] = useState<string | undefined>(undefined);
  const [railCollapsed, setRailCollapsed] = useState(true);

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

  // Auto-refresh & re-subscribe active thread when a node recovers from reconnecting/offline to connected.
  const activeStatus = activeNode?.status ?? (session.error ? 'error' : 'connected');
  const canonicalStatus = normalizeNodeStatus(activeStatus);
  const prevStatusRef = useRef<{ nodeId: string; status: string }>({
    nodeId: effectiveNodeId,
    status: canonicalStatus,
  });

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = { nodeId: effectiveNodeId, status: canonicalStatus };
    if (
      prev.nodeId === effectiveNodeId &&
      prev.status !== 'connected' &&
      canonicalStatus === 'connected' &&
      effectiveNodeId
    ) {
      void session.refresh();
    }
  }, [canonicalStatus, effectiveNodeId, session.refresh]);

  useEffect(() => {
    if (activeTab === 'changes' && effectiveNodeId && session.selectedWorkspaceId !== 'all') {
      void session.loadChanges(session.selectedWorkspaceId);
    }
  }, [activeTab, effectiveNodeId, session.selectedWorkspaceId, session.loadChanges]);

  useEffect(() => {
    if (activeTab === 'overview' && effectiveNodeId && session.loadOverview) {
      void session.loadOverview(
        session.selectedWorkspaceId !== 'all' ? session.selectedWorkspaceId : undefined
      );
    }
  }, [activeTab, effectiveNodeId, session.selectedWorkspaceId, session.loadOverview]);

  const handleSelectNode = (nextId: string) => {
    setActiveNodeId(nextId);
    setCreatorOpen(false);
    setCreatorWorkspaceSeed(undefined);
    onSelectNode?.(nextId);
  };

  const handleRefreshAll = async () => {
    await session.refresh();
    if (activeTab === 'overview' && session.loadOverview) {
      await session.loadOverview(
        session.selectedWorkspaceId !== 'all' ? session.selectedWorkspaceId : undefined
      );
    }
  };

  const handleOpenWorkspaceThreads = (workspaceId: string) => {
    setActiveTab('thread');
    void session.selectWorkspace(workspaceId);
  };

  const handleOpenWorkspaceChanges = (workspaceId: string) => {
    setActiveTab('changes');
    void session.selectWorkspace(workspaceId);
  };

  const handleNewThreadInWorkspace = (workspaceId: string) => {
    setRailCollapsed(false);
    setCreatorWorkspaceSeed(workspaceId);
    setCreatorOpen(true);
    setActiveTab('thread');
  };

  const handleStartAgentThread = async (agentId: string) => {
    const targetWs =
      session.selectedWorkspaceId !== 'all'
        ? session.selectedWorkspaceId
        : session.workspaces[0]?.id;
    const created = await session.createThread({
      kind: 'agent',
      agentId,
      ...(targetWs ? { workspaceId: targetWs } : {}),
    });
    if (created) {
      setActiveTab('thread');
    }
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

  const handleOpenNewThread = () => {
    setRailCollapsed(false);
    setCreatorWorkspaceSeed(undefined);
    setCreatorOpen(true);
    setActiveTab('thread');
  };

  const handleOpenThreadFromApproval = (threadId: string) => {
    setActiveTab('thread');
    void session.selectThread(threadId);
  };

  const activeThreadWorkspaceName = useMemo(() => {
    const wsId =
      session.activeThread?.workspaceId ||
      (session.selectedWorkspaceId !== 'all' ? session.selectedWorkspaceId : null);
    if (!wsId) return null;
    const found = session.workspaces.find((w) => w.id === wsId);
    return found ? found.displayName || found.name : null;
  }, [session.activeThread?.workspaceId, session.selectedWorkspaceId, session.workspaces]);

  if (nodes.length === 0 && !nodesLoading && !session.bootstrap && !session.loading) {
    return (
      <section
        data-testid="remote-workspace-no-nodes"
        className="remote-ws remote-ws--empty"
      >
        <div className="remote-ws__empty-icon remote-ws__empty-icon--accent">
          <Server size={20} strokeWidth={1.6} aria-hidden="true" />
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
            <Settings2 size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('manageNodesButton')}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            data-testid="remote-empty-back-local"
            className="remote-ws__btn"
          >
            <ArrowLeft size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('backToLocalButton')}</span>
          </button>
        </div>
      </section>
    );
  }

  const isBusyThisNode = busyNodeId === effectiveNodeId;
  const isConnectBusy = isBusyThisNode && busyAction === 'connect';
  const isSyncBusy = isBusyThisNode && busyAction === 'sync';
  const showReconnectingBar =
    canonicalStatus === 'reconnecting' || canonicalStatus === 'connecting';
  const showDisconnectedBanner =
    !showReconnectingBar &&
    (canonicalStatus === 'disconnected' ||
      canonicalStatus === 'error' ||
      Boolean(session.error) ||
      Boolean(nodesError));
  const lastSeenAgo = formatRelativeLastSeen(activeNode?.lastConnectedAtUnixMs, t);
  const currentBranch = session.branchInfo?.current?.trim() || null;
  const lastSync = effectiveNodeId ? lastSyncByNodeId[effectiveNodeId] : undefined;
  const activeThreadRunning = isThreadDetailRunning(session.activeThread, session.liveRuns);
  const resolvedHostProfile =
    session.hostProfile ?? session.bootstrap?.hostProfile ?? activeNode?.hostProfile ?? null;
  const resolvedPendingOutboxCount =
    session.pendingOutboxCount ?? activeNode?.pendingOutboxCount ?? 0;
  const estopActive = Boolean(session.bootstrap?.estop?.active || activeNode?.estopActive);
  const estopReason = session.bootstrap?.estop?.reason ?? null;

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
        hostProfile={resolvedHostProfile}
        pendingOutboxCount={resolvedPendingOutboxCount}
        nodeAppVersion={session.bootstrap?.appVersion ?? activeNode?.appVersion ?? null}
        desktopAppVersion={desktopAppVersion}
        currentBranch={currentBranch}
        branchInfo={session.branchInfo}
        changesUpstream={session.changesUpstream}
        repoFreshness={session.repoFreshness ?? null}
        fastForwardingWorkspace={Boolean(session.fastForwardingWorkspace)}
        onFastForwardWorkspace={session.fastForwardWorkspace}
        activeTab={activeTab}
        railCollapsed={railCollapsed}
        pendingApprovalsCount={session.pendingApprovals.length}
        changesCount={session.changes.length}
        isSyncBusy={isSyncBusy}
        sessionLoading={session.loading}
        onSelectNode={handleSelectNode}
        onSwitchTab={handleSwitchTab}
        onToggleRail={() => setRailCollapsed((prev) => !prev)}
        onNewThread={handleOpenNewThread}
        onSyncConfig={handleSyncConfig}
        onRefresh={handleRefreshAll}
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

      {showReconnectingBar && (
        <div
          role="status"
          data-testid="remote-reconnecting-banner"
          className="remote-ws__reconnecting-bar"
        >
          <div className="remote-ws__reconnecting-copy">
            <RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" className="remote-ws__icon--spin" />
            <span>
              {t('reconnectingBannerTitle', {
                name: activeNode?.name || effectiveNodeId,
              })}
            </span>
            {lastSeenAgo && (
              <span className="remote-ws__reconnecting-meta">
                {t('reconnectingBannerLastSeen', { ago: lastSeenAgo })}
              </span>
            )}
          </div>
          {activeNode?.latencyMs != null && (
            <span className="remote-ws__reconnecting-meta">
              {t('latencyBadge', { ms: activeNode.latencyMs })}
            </span>
          )}
        </div>
      )}

      {showDisconnectedBanner && (
        <div
          role="alert"
          data-testid="remote-disconnected-banner"
          className="remote-ws__alert remote-ws__alert--error"
        >
          <div className="remote-ws__alert-content">
            <AlertTriangle size={15} strokeWidth={1.7} aria-hidden="true" className="remote-ws__alert-icon" />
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

      {(session.actionError || session.repoFreshnessError) && (
        <div
          role="alert"
          data-testid="remote-action-error-banner"
          className="remote-ws__alert remote-ws__alert--warning"
        >
          <span className="remote-ws__alert-message">
            {session.actionError || session.repoFreshnessError}
          </span>
          <button
            type="button"
            onClick={session.clearError}
            data-testid="remote-dismiss-error-btn"
            className="remote-ws__chrome-btn"
          >
            <X size={12} aria-hidden="true" />
            <span>{t('dismissError')}</span>
          </button>
        </div>
      )}

      <div className="remote-ws__body">
        {!railCollapsed && (
          <RemoteWorkspaceRail
            workspaces={session.workspaces}
            agents={session.agents}
            providerIds={providerIds}
            providerModels={session.bootstrap?.providerModels}
            selectedWorkspaceId={session.selectedWorkspaceId}
            threadFilter={session.threadFilter}
            threads={session.threads}
            selectedThreadId={session.selectedThreadId}
            liveRuns={session.liveRuns}
            pendingApprovals={session.pendingApprovals}
            creatorOpen={creatorOpen}
            initialCreatorWorkspaceId={creatorWorkspaceSeed}
            onSetCreatorOpen={setCreatorOpen}
            onSelectWorkspace={session.selectWorkspace}
            onSetThreadFilter={session.setThreadFilter}
            onSelectThread={session.selectThread}
            onCreateThread={session.createThread}
            onCloneWorkspace={session.cloneWorkspace}
            onThreadOpened={() => setActiveTab('thread')}
            t={t}
          />
        )}

        <main className="remote-ws__main">
          {activeTab === 'overview' && (
            <RemoteOverviewPane
              activeNode={activeNode}
              activeStatus={activeStatus}
              desktopAppVersion={desktopAppVersion}
              bootstrap={session.bootstrap}
              workspaces={session.workspaces}
              selectedWorkspaceId={session.selectedWorkspaceId}
              branchInfo={session.branchInfo}
              agents={session.agents}
              threads={session.threads}
              liveRuns={session.liveRuns}
              pendingApprovals={session.pendingApprovals}
              contextSummary={session.contextSummary}
              subagentsSnapshot={session.subagentsSnapshot}
              playbooks={session.playbooks}
              campaigns={session.campaigns}
              overviewLoading={session.overviewLoading}
              nodeUpdateStatus={session.nodeUpdateStatus}
              gitActionBusy={session.gitActionBusy}
              onRefreshOverview={
                session.loadOverview
                  ? () =>
                      session.loadOverview!(
                        session.selectedWorkspaceId !== 'all'
                          ? session.selectedWorkspaceId
                          : undefined
                      )
                  : undefined
              }
              onGitFetch={session.gitFetchWorkspace}
              onGitPull={session.gitPullWorkspace}
              onCheckNodeUpdate={session.checkNodeUpdate}
              onRunNodeUpdate={session.runNodeUpdate}
              onOpenWorkspaceThreads={handleOpenWorkspaceThreads}
              onOpenWorkspaceChanges={handleOpenWorkspaceChanges}
              onNewThreadInWorkspace={handleNewThreadInWorkspace}
              onOpenThread={handleOpenThreadFromApproval}
              onOpenApprovals={() => setActiveTab('approvals')}
              onStartAgentThread={(agentId) => void handleStartAgentThread(agentId)}
              onStopSubagent={session.stopSubagent}
              onRunPlaybook={session.runPlaybook}
              onControlCampaign={session.controlCampaign}
              t={t}
            />
          )}

          {activeTab === 'thread' && (
            <RemoteThreadPane
              activeThread={session.activeThread}
              workspaceName={activeThreadWorkspaceName}
              liveRuns={session.liveRuns}
              pendingApprovals={session.pendingApprovals}
              providerModels={session.bootstrap?.providerModels}
              streamingDelta={session.streamingDelta}
              threadLoading={session.threadLoading}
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
              onOpenOverview={() => setActiveTab('overview')}
              onOpenNewThread={handleOpenNewThread}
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
              nodeId={effectiveNodeId}
              workspaces={session.workspaces}
              selectedWorkspaceId={session.selectedWorkspaceId}
              estopActive={estopActive}
              estopReason={estopReason}
              t={t}
            />
          )}
        </main>
      </div>
    </section>
  );
};
