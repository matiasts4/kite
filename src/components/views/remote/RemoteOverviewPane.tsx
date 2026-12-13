import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  ArrowUpRight,
  MessageSquare,
  RefreshCw,
  Server,
} from 'lucide-react';
import type {
  RemoteAgentInfo,
  RemoteBootstrapPayload,
  RemoteCampaignInfo,
  RemoteContextSummaryResult,
  RemoteLiveRunInfo,
  RemoteNodeInfo,
  RemotePendingApprovalInfo,
  RemotePlaybookInfo,
  RemoteSubagentListResult,
  RemoteThreadSummary,
  RemoteWorkspaceBranchesResult,
  RemoteWorkspaceInfo,
} from '../../../lib/ipc/remote';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { RemoteOverviewOperationsPanels } from './RemoteOverviewOperationsPanels';
import {
  RemoteOverviewSideColumn,
  RemoteOverviewWorkspacesPanel,
} from './RemoteOverviewPanels';
import {
  formatRelativeLastSeen,
  getNodeStatusLabel,
  getThreadChangedFilesCount,
  isThreadSummaryLive,
  normalizeNodeStatus,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export interface RemoteOverviewPaneProps {
  activeNode: RemoteNodeInfo | null;
  activeStatus: string;
  bootstrap: RemoteBootstrapPayload | null;
  workspaces: RemoteWorkspaceInfo[];
  selectedWorkspaceId: string;
  branchInfo: RemoteWorkspaceBranchesResult | null;
  agents: RemoteAgentInfo[];
  threads: RemoteThreadSummary[];
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  contextSummary?: RemoteContextSummaryResult | null;
  subagentsSnapshot?: RemoteSubagentListResult | null;
  playbooks?: RemotePlaybookInfo[];
  campaigns?: RemoteCampaignInfo[];
  overviewLoading?: boolean;
  onRefreshOverview?: () => Promise<void>;
  onOpenWorkspaceThreads: (workspaceId: string) => void;
  onOpenWorkspaceChanges: (workspaceId: string) => void;
  onNewThreadInWorkspace: (workspaceId: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenApprovals: () => void;
  onStartAgentThread: (agentId: string) => void;
  onStopSubagent?: (threadId: string, subagentId: string) => Promise<boolean>;
  onRunPlaybook?: (playbookId: string) => Promise<boolean>;
  onControlCampaign?: (campaignId: string, action: 'start' | 'pause' | 'resume') => Promise<boolean>;
  t: TranslateFn;
}

function isSubagentActive(status: string | undefined): boolean {
  const normalized = (status ?? '').toLowerCase();
  return (
    normalized === 'running' ||
    normalized === 'working' ||
    normalized === 'waiting' ||
    normalized === 'queued' ||
    normalized === 'in_progress' ||
    normalized === 'inprogress'
  );
}

export const RemoteOverviewPane: React.FC<RemoteOverviewPaneProps> = ({
  activeNode,
  activeStatus,
  bootstrap,
  workspaces,
  selectedWorkspaceId,
  branchInfo,
  agents,
  threads,
  liveRuns,
  pendingApprovals,
  contextSummary,
  subagentsSnapshot,
  playbooks = [],
  campaigns = [],
  overviewLoading = false,
  onRefreshOverview,
  onOpenWorkspaceThreads,
  onOpenWorkspaceChanges,
  onNewThreadInWorkspace,
  onOpenThread,
  onOpenApprovals,
  onStartAgentThread,
  onStopSubagent,
  onRunPlaybook,
  onControlCampaign,
  t,
}) => {
  const [busySubagentId, setBusySubagentId] = useState<string | null>(null);
  const [busyPlaybookId, setBusyPlaybookId] = useState<string | null>(null);
  const [busyCampaignId, setBusyCampaignId] = useState<string | null>(null);

  const canonicalStatus = normalizeNodeStatus(activeStatus);
  const lastSeenAgo = formatRelativeLastSeen(activeNode?.lastConnectedAtUnixMs, t);
  const hostName = bootstrap?.hostName || activeNode?.hostName || activeNode?.name || '';
  const appVersion = bootstrap?.appVersion || activeNode?.appVersion || null;
  const protocol = bootstrap?.protocol || activeNode?.protocol || null;
  const estopActive = Boolean(bootstrap?.estop?.active);

  const threadCountByWorkspace = useMemo(() => {
    const counts = new Map<string, number>();
    for (const thread of threads) {
      const wsId = thread.workspaceId?.trim();
      if (!wsId) continue;
      counts.set(wsId, (counts.get(wsId) ?? 0) + 1);
    }
    return counts;
  }, [threads]);

  const liveWorkspaceIds = useMemo(() => {
    const set = new Set<string>();
    for (const run of liveRuns) {
      if (run.workspaceId && (!run.status || run.status === 'running')) {
        set.add(run.workspaceId);
      }
    }
    return set;
  }, [liveRuns]);

  const activityThreads = useMemo(() => {
    const byId = new Map<string, RemoteThreadSummary>();
    for (const thread of threads) {
      byId.set(thread.id, thread);
    }
    const ordered: RemoteThreadSummary[] = [];
    const seen = new Set<string>();

    for (const run of liveRuns) {
      if (!run.threadId || seen.has(run.threadId)) continue;
      seen.add(run.threadId);
      const existing = byId.get(run.threadId);
      ordered.push(
        existing ?? {
          id: run.threadId,
          title: run.title || run.threadId,
          workspaceId: run.workspaceId,
          profileId: run.profileId ?? run.agentId ?? null,
          provider: run.provider,
          status: run.status || 'running',
        }
      );
    }

    for (const thread of threads) {
      if (seen.has(thread.id)) continue;
      seen.add(thread.id);
      ordered.push(thread);
      if (ordered.length >= 8) break;
    }

    return ordered;
  }, [liveRuns, threads]);

  const subagentRuns = useMemo(
    () => (Array.isArray(subagentsSnapshot?.runs) ? subagentsSnapshot.runs.slice(0, 8) : []),
    [subagentsSnapshot]
  );

  const activeSubagentCount = useMemo(() => {
    if (typeof subagentsSnapshot?.activeCount === 'number') {
      return subagentsSnapshot.activeCount;
    }
    return subagentRuns.filter((run) => isSubagentActive(run.status)).length;
  }, [subagentRuns, subagentsSnapshot]);

  const handleStopSubagent = async (threadId: string, subagentId: string) => {
    if (!onStopSubagent || busySubagentId) return;
    setBusySubagentId(subagentId);
    try {
      await onStopSubagent(threadId, subagentId);
    } finally {
      setBusySubagentId(null);
    }
  };

  const handleRunPlaybook = async (playbookId: string) => {
    if (!onRunPlaybook || busyPlaybookId) return;
    setBusyPlaybookId(playbookId);
    try {
      await onRunPlaybook(playbookId);
    } finally {
      setBusyPlaybookId(null);
    }
  };

  const handleControlCampaign = async (
    campaignId: string,
    action: 'start' | 'pause' | 'resume'
  ) => {
    if (!onControlCampaign || busyCampaignId) return;
    setBusyCampaignId(campaignId);
    try {
      await onControlCampaign(campaignId, action);
    } finally {
      setBusyCampaignId(null);
    }
  };

  return (
    <div data-testid="remote-overview-pane" className="remote-ov scroll-quiet">
      <div className="remote-ov__inner">
        <header className="remote-ov__hero">
          <div className="remote-ov__hero-identity">
            <div className="remote-ov__hero-emblem" aria-hidden="true">
              <Server size={16} strokeWidth={1.6} />
            </div>
            <div className="remote-ov__hero-copy">
              <div className="remote-ov__hero-title-row">
                <h1 className="remote-ov__hero-title">
                  {activeNode?.name || hostName || t('viewTitle')}
                </h1>
                <span data-status={canonicalStatus} className="remote-ov__hero-status">
                  <span
                    aria-hidden="true"
                    data-status={canonicalStatus}
                    className="remote-ws__status-dot"
                  />
                  <span>{getNodeStatusLabel(activeStatus, t)}</span>
                </span>
                {activeNode?.latencyMs != null && (
                  <span className="remote-ov__hero-mono">
                    {t('latencyBadge', { ms: activeNode.latencyMs })}
                  </span>
                )}
              </div>

              <div className="remote-ov__hero-meta">
                {hostName && <span className="remote-ov__mono-item">{hostName}</span>}
                {activeNode?.baseUrl && (
                  <span
                    className="remote-ov__mono-item remote-ws__truncate"
                    title={activeNode.baseUrl}
                  >
                    {activeNode.baseUrl}
                  </span>
                )}
                {appVersion && (
                  <span className="remote-ov__mono-item">
                    {t('overviewHeroVersion', { version: appVersion })}
                  </span>
                )}
                {protocol && <span className="remote-ov__mono-item">{protocol}</span>}
                {lastSeenAgo && (
                  <span className="remote-ov__meta-item">
                    {t('overviewHeroLastSeen', { ago: lastSeenAgo })}
                  </span>
                )}
              </div>
            </div>
          </div>

          {onRefreshOverview && (
            <button
              type="button"
              disabled={overviewLoading}
              onClick={() => void onRefreshOverview()}
              data-testid="remote-overview-refresh-btn"
              className="remote-ws__chrome-btn"
            >
              <RefreshCw
                size={13}
                strokeWidth={1.6}
                aria-hidden="true"
                className={overviewLoading ? 'remote-ws__icon--spin' : undefined}
              />
              <span>{overviewLoading ? t('refreshingButton') : t('refreshButton')}</span>
            </button>
          )}
        </header>

        {estopActive && (
          <div
            role="alert"
            data-testid="remote-overview-estop-alert"
            className="remote-ov__estop-banner"
          >
            <AlertOctagon size={15} strokeWidth={1.7} aria-hidden="true" />
            <div className="remote-ov__estop-copy">
              <strong>{t('overviewEstopActive')}</strong>
              {bootstrap?.estop?.reason && <span>{bootstrap.estop.reason}</span>}
            </div>
          </div>
        )}

        <section className="remote-ov__stats" aria-label={t('tabOverview')}>
          <div className="remote-ov__stat" data-testid="remote-overview-stat-workspaces">
            <span className="remote-ov__stat-label">{t('overviewStatWorkspaces')}</span>
            <strong className="remote-ov__stat-value">{workspaces.length}</strong>
            <span className="remote-ov__stat-sub remote-ws__truncate">
              {branchInfo?.current || workspaces[0]?.branch || t('branchUnknown')}
            </span>
          </div>

          <div className="remote-ov__stat" data-testid="remote-overview-stat-runs">
            <span className="remote-ov__stat-label">{t('overviewStatLiveRuns')}</span>
            <strong
              className={
                liveRuns.length > 0
                  ? 'remote-ov__stat-value remote-ov__stat-value--running'
                  : 'remote-ov__stat-value'
              }
            >
              {liveRuns.length}
            </strong>
            <span className="remote-ov__stat-sub">
              {activeSubagentCount > 0
                ? t('overviewStatSubSubagents', { count: activeSubagentCount })
                : t('overviewStatSubThreads', { count: threads.length })}
            </span>
          </div>

          <button
            type="button"
            onClick={onOpenApprovals}
            data-testid="remote-overview-stat-approvals"
            className={
              pendingApprovals.length > 0
                ? 'remote-ov__stat remote-ov__stat--interactive remote-ov__stat--attention'
                : 'remote-ov__stat remote-ov__stat--interactive'
            }
          >
            <span className="remote-ov__stat-label">{t('overviewStatApprovals')}</span>
            <strong
              className={
                pendingApprovals.length > 0
                  ? 'remote-ov__stat-value remote-ov__stat-value--amber'
                  : 'remote-ov__stat-value'
              }
            >
              {pendingApprovals.length}
            </strong>
            <span className="remote-ov__stat-sub">
              {pendingApprovals.length > 0
                ? t('overviewStatSubAction')
                : t('overviewStatSubClear')}
            </span>
          </button>

          <div className="remote-ov__stat" data-testid="remote-overview-stat-agents">
            <span className="remote-ov__stat-label">{t('overviewStatAgents')}</span>
            <strong className="remote-ov__stat-value">{agents.length}</strong>
            <span className="remote-ov__stat-sub">
              {t('overviewStatSubThreads', { count: threads.length })}
            </span>
          </div>
        </section>

        <div className="remote-ov__grid">
          <div className="remote-ov__col-main">
            <RemoteOverviewWorkspacesPanel
              workspaces={workspaces}
              selectedWorkspaceId={selectedWorkspaceId}
              branchInfo={branchInfo}
              threadCountByWorkspace={threadCountByWorkspace}
              liveWorkspaceIds={liveWorkspaceIds}
              onOpenWorkspaceThreads={onOpenWorkspaceThreads}
              onOpenWorkspaceChanges={onOpenWorkspaceChanges}
              onNewThreadInWorkspace={onNewThreadInWorkspace}
              t={t}
            />

            <section className="remote-ov__panel" data-testid="remote-overview-activity">
              <div className="remote-ov__panel-head">
                <h2 className="remote-ov__panel-title">
                  <Activity size={14} strokeWidth={1.6} aria-hidden="true" />
                  <span>{t('overviewActivityTitle')}</span>
                </h2>
                <span className="remote-ov__panel-count">{activityThreads.length}</span>
              </div>

              {activityThreads.length === 0 ? (
                <p className="remote-ov__empty-line">{t('overviewActivityEmpty')}</p>
              ) : (
                <div className="remote-ov__list">
                  {activityThreads.map((thread) => {
                    const live = isThreadSummaryLive(thread, liveRuns);
                    const filesCount = getThreadChangedFilesCount(thread);
                    const hasApproval =
                      Boolean(thread.pendingApproval) ||
                      pendingApprovals.some((entry) => entry.threadId === thread.id);

                    return (
                      <button
                        key={thread.id}
                        type="button"
                        onClick={() => onOpenThread(thread.id)}
                        data-testid={`overview-thread-row-${thread.id}`}
                        className="remote-ov__row-btn"
                      >
                        <span className="remote-ov__row-icon" aria-hidden="true">
                          {live ? (
                            <AgentStatusIndicator status="running" size={12} />
                          ) : thread.provider ? (
                            <BrandLogo engine={thread.provider} size={13} />
                          ) : (
                            <MessageSquare size={13} strokeWidth={1.6} />
                          )}
                        </span>
                        <span className="remote-ov__row-copy">
                          <span className="remote-ov__row-title remote-ws__truncate">
                            {thread.title || thread.id}
                          </span>
                          {thread.model && (
                            <span className="remote-ov__row-sub remote-ws__truncate">
                              {thread.model}
                            </span>
                          )}
                        </span>
                        <span className="remote-ov__row-trail">
                          {filesCount > 0 && (
                            <span className="remote-ws__files-count">
                              {t('threadChangedFilesBadge', { count: filesCount })}
                            </span>
                          )}
                          {hasApproval && (
                            <span
                              aria-label={t('threadApprovalDotTitle')}
                              className="remote-ws__approval-dot"
                            />
                          )}
                          <ArrowUpRight
                            size={13}
                            strokeWidth={1.6}
                            aria-hidden="true"
                            className="remote-ov__row-arrow"
                          />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <RemoteOverviewOperationsPanels
              subagentRuns={subagentRuns}
              activeSubagentCount={activeSubagentCount}
              busySubagentId={busySubagentId}
              campaigns={campaigns}
              busyCampaignId={busyCampaignId}
              isSubagentActive={isSubagentActive}
              onStopSubagent={onStopSubagent ? handleStopSubagent : undefined}
              onControlCampaign={onControlCampaign ? handleControlCampaign : undefined}
              t={t}
            />
          </div>

          <RemoteOverviewSideColumn
            pendingApprovals={pendingApprovals}
            ledger={contextSummary?.ledger ?? null}
            agents={agents}
            playbooks={playbooks}
            busyPlaybookId={busyPlaybookId}
            onOpenThread={onOpenThread}
            onOpenApprovals={onOpenApprovals}
            onStartAgentThread={onStartAgentThread}
            onRunPlaybook={onRunPlaybook ? handleRunPlaybook : undefined}
            t={t}
          />
        </div>
      </div>
    </div>
  );
};
