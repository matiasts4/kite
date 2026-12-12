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
        className="flex-1 min-w-0 min-h-0 flex flex-col items-center justify-center p-6 bg-[var(--pane)] text-[var(--text-primary)] gap-3 text-center"
      >
        <div className="w-12 h-12 rounded-card border border-[var(--block-stroke)] bg-[var(--block-fill)] flex items-center justify-center text-[var(--accent)]">
          <Server size={22} aria-hidden="true" />
        </div>
        <h2 className="text-base font-semibold">{t('noNodesPaired')}</h2>
        <p className="text-xs text-[var(--text-secondary)] max-w-md">{t('noNodesDescription')}</p>
        <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
          <button
            type="button"
            onClick={() => openSettingsTab('remote')}
            data-testid="remote-empty-manage-nodes"
            className="h-[var(--vl-control-md)] px-3.5 rounded-control bg-[var(--accent)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer"
          >
            <Settings2 size={13} aria-hidden="true" />
            <span>{t('manageNodesButton')}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            data-testid="remote-empty-back-local"
            className="h-[var(--vl-control-md)] px-3.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--hover-fill)] cursor-pointer"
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
      className="flex-1 min-w-0 min-h-0 flex flex-col bg-[var(--pane)] text-[var(--text-primary)] overflow-hidden"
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
          className="px-4 py-1.5 border-b border-[var(--separator)] bg-[var(--block-fill)] text-[11px] text-[var(--text-secondary)]"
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
          className="mx-4 mt-3 rounded-card border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle size={15} aria-hidden="true" className="text-rose-400 flex-none mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-rose-300">
                {t('disconnectedBannerTitle', {
                  status: getNodeStatusLabel(activeStatus, t),
                })}
              </div>
              <div className="text-[11px] text-[var(--text-secondary)] break-words">
                {activeNode?.lastError || session.error || nodesError || t('disconnectedBannerDesc')}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={!effectiveNodeId || isConnectBusy}
            onClick={() => void handleReconnect()}
            data-testid="remote-banner-connect-btn"
            className="h-[var(--vl-control-sm)] px-3 rounded-control bg-[var(--accent)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 cursor-pointer flex-none"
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
          className="mx-4 mt-2 rounded-control border border-amber-500/35 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200"
        >
          <span className="min-w-0 break-words">{session.actionError}</span>
          <button
            type="button"
            onClick={session.clearError}
            data-testid="remote-dismiss-error-btn"
            className="h-[var(--vl-control-sm)] px-2 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-[11px] text-[var(--text-primary)] inline-flex items-center gap-1 hover:bg-[var(--hover-fill)] cursor-pointer"
          >
            <X size={11} aria-hidden="true" />
            <span>{t('dismissError')}</span>
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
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

        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <div
            role="tablist"
            aria-label={t('viewTitle')}
            className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-b border-[var(--separator)] bg-[var(--pane)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'thread'}
              onClick={() => handleSwitchTab('thread')}
              data-testid="remote-tab-thread"
              className={`h-[var(--control-row)] px-3 rounded-control border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'thread'
                  ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                  : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
              }`}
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
              className={`h-[var(--control-row)] px-3 rounded-control border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'approvals'
                  ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                  : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
              }`}
            >
              <ShieldAlert size={12} aria-hidden="true" />
              <span>
                {session.pendingApprovals.length > 0
                  ? t('tabApprovalsCount', { count: session.pendingApprovals.length })
                  : t('tabApprovals')}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'changes'}
              onClick={() => handleSwitchTab('changes')}
              data-testid="remote-tab-changes"
              className={`h-[var(--control-row)] px-3 rounded-control border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'changes'
                  ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                  : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
              }`}
            >
              <FileDiff size={12} aria-hidden="true" />
              <span>
                {session.changes.length > 0
                  ? t('tabChangesCount', { count: session.changes.length })
                  : t('tabChanges')}
              </span>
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
