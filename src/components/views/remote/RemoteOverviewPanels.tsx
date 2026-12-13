import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  FileDiff,
  FolderGit2,
  GitBranch,
  MessageSquare,
  Play,
  Plus,
  ShieldAlert,
} from 'lucide-react';
import type {
  RemoteAgentInfo,
  RemoteContextLedgerSnapshot,
  RemotePendingApprovalInfo,
  RemotePlaybookInfo,
  RemoteWorkspaceBranchesResult,
  RemoteWorkspaceInfo,
} from '../../../lib/ipc/remote';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import {
  buildGitPullCommand,
  copyTextToClipboard,
  parseApprovalInfo,
  type TranslateFn,
} from './remoteWorkspaceUtils';

function formatCompactCount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

function formatPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0%';
  const normalized = value > 0 && value <= 1 ? value * 100 : value;
  return `${Math.round(normalized)}%`;
}

function formatUsd(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '$0.00';
  return `$${value.toFixed(2)}`;
}

export interface RemoteOverviewWorkspacesPanelProps {
  workspaces: RemoteWorkspaceInfo[];
  selectedWorkspaceId: string;
  branchInfo: RemoteWorkspaceBranchesResult | null;
  threadCountByWorkspace: Map<string, number>;
  liveWorkspaceIds: Set<string>;
  onOpenWorkspaceThreads: (workspaceId: string) => void;
  onOpenWorkspaceChanges: (workspaceId: string) => void;
  onNewThreadInWorkspace: (workspaceId: string) => void;
  t: TranslateFn;
}

export const RemoteOverviewWorkspacesPanel: React.FC<RemoteOverviewWorkspacesPanelProps> = ({
  workspaces,
  selectedWorkspaceId,
  branchInfo,
  threadCountByWorkspace,
  liveWorkspaceIds,
  onOpenWorkspaceThreads,
  onOpenWorkspaceChanges,
  onNewThreadInWorkspace,
  t,
}) => {
  const [copiedWorkspaceId, setCopiedWorkspaceId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyWorkspacePull = async (wsId: string, branch: string | null | undefined) => {
    const ok = await copyTextToClipboard(buildGitPullCommand(branch));
    if (!ok) return;
    setCopiedWorkspaceId(wsId);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedWorkspaceId(null);
    }, 2000);
  };

  return (
    <section className="remote-ov__panel" data-testid="remote-overview-workspaces">
      <div className="remote-ov__panel-head">
        <h2 className="remote-ov__panel-title">
          <FolderGit2 size={14} strokeWidth={1.6} aria-hidden="true" />
          <span>{t('overviewWorkspacesTitle')}</span>
        </h2>
        <span className="remote-ov__panel-count">{workspaces.length}</span>
      </div>

      {workspaces.length === 0 ? (
        <p className="remote-ov__empty-line">{t('overviewWorkspacesEmpty')}</p>
      ) : (
        <div className="remote-ov__workspace-grid">
          {workspaces.map((ws) => {
            const label = ws.displayName || ws.name;
            const wsBranch =
              (selectedWorkspaceId === ws.id ? branchInfo?.current : null) ||
              ws.branch ||
              ws.defaultBranch ||
              null;
            const wsThreadCount = threadCountByWorkspace.get(ws.id) ?? 0;
            const wsLive = liveWorkspaceIds.has(ws.id);
            const isCopied = copiedWorkspaceId === ws.id;

            return (
              <article
                key={ws.id}
                data-testid={`remote-overview-ws-${ws.id}`}
                className={
                  selectedWorkspaceId === ws.id
                    ? 'remote-ov__ws-card is-selected'
                    : 'remote-ov__ws-card'
                }
              >
                <div className="remote-ov__ws-card-head">
                  <div className="remote-ov__ws-card-title-wrap">
                    {wsLive && <AgentStatusIndicator status="running" size={11} />}
                    <strong className="remote-ov__ws-card-name remote-ws__truncate">
                      {label}
                    </strong>
                  </div>
                  {wsBranch && (
                    <span className="remote-ov__branch-chip" title={wsBranch}>
                      <GitBranch size={11} strokeWidth={1.6} aria-hidden="true" />
                      <span className="remote-ws__truncate">{wsBranch}</span>
                    </span>
                  )}
                </div>

                {ws.path && (
                  <div className="remote-ov__ws-card-path remote-ws__truncate" title={ws.path}>
                    {ws.path}
                  </div>
                )}

                <div className="remote-ov__ws-card-foot">
                  <span className="remote-ov__ws-card-meta">
                    {t('overviewStatSubThreads', { count: wsThreadCount })}
                  </span>
                  <div className="remote-ov__ws-card-actions">
                    <button
                      type="button"
                      onClick={() => onOpenWorkspaceThreads(ws.id)}
                      data-testid={`overview-ws-threads-${ws.id}`}
                      className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                    >
                      <MessageSquare size={12} strokeWidth={1.6} aria-hidden="true" />
                      <span>{t('overviewWorkspaceOpenThreads')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenWorkspaceChanges(ws.id)}
                      data-testid={`overview-ws-changes-${ws.id}`}
                      className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                    >
                      <FileDiff size={12} strokeWidth={1.6} aria-hidden="true" />
                      <span>{t('overviewWorkspaceOpenChanges')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onNewThreadInWorkspace(ws.id)}
                      data-testid={`overview-ws-new-${ws.id}`}
                      aria-label={t('newThreadInWorkspace', { name: label })}
                      title={t('newThreadInWorkspace', { name: label })}
                      className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                    >
                      <Plus size={12} strokeWidth={1.8} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyWorkspacePull(ws.id, wsBranch)}
                      aria-label={t('copyBranchPullAria', { branch: wsBranch || label })}
                      title={buildGitPullCommand(wsBranch)}
                      className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                    >
                      {isCopied ? (
                        <Check size={12} aria-hidden="true" className="remote-ws__check-icon" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};

export interface RemoteOverviewSideColumnProps {
  pendingApprovals: RemotePendingApprovalInfo[];
  ledger: RemoteContextLedgerSnapshot | null;
  agents: RemoteAgentInfo[];
  playbooks: RemotePlaybookInfo[];
  busyPlaybookId: string | null;
  onOpenThread: (threadId: string) => void;
  onOpenApprovals: () => void;
  onStartAgentThread: (agentId: string) => void;
  onRunPlaybook?: (playbookId: string) => Promise<void>;
  t: TranslateFn;
}

export const RemoteOverviewSideColumn: React.FC<RemoteOverviewSideColumnProps> = ({
  pendingApprovals,
  ledger,
  agents,
  playbooks,
  busyPlaybookId,
  onOpenThread,
  onOpenApprovals,
  onStartAgentThread,
  onRunPlaybook,
  t,
}) => {
  const hasRealContextLedger = Boolean(
    ledger &&
      (ledger.totalRequests > 0 ||
        ledger.totalTokensSaved > 0 ||
        (ledger.savedTokens30d ?? 0) > 0)
  );
  const savingsPctValue = ledger
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(
            ledger.savingsPercent > 0 && ledger.savingsPercent <= 1
              ? ledger.savingsPercent * 100
              : ledger.savingsPercent
          )
        )
      )
    : 0;

  return (
    <div className="remote-ov__col-side">
      {pendingApprovals.length > 0 && (
        <section
          className="remote-ov__panel remote-ov__panel--attention"
          data-testid="remote-overview-approvals"
        >
          <div className="remote-ov__panel-head">
            <h2 className="remote-ov__panel-title">
              <ShieldAlert size={14} strokeWidth={1.6} aria-hidden="true" />
              <span>{t('overviewPendingApprovalsTitle')}</span>
            </h2>
            <button
              type="button"
              onClick={onOpenApprovals}
              data-testid="overview-open-approvals-btn"
              className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
            >
              <span>{t('overviewOpenApprovals')}</span>
              <ArrowUpRight size={12} aria-hidden="true" />
            </button>
          </div>

          <div className="remote-ov__list">
            {pendingApprovals.slice(0, 4).map((entry, idx) => {
              const parsed = parseApprovalInfo(entry.approval, t('approvalBannerTitle'));
              return (
                <button
                  key={`${entry.threadId}-${idx}`}
                  type="button"
                  onClick={() => onOpenThread(entry.threadId)}
                  className="remote-ov__row-btn"
                >
                  <span className="remote-ws__approval-dot" aria-hidden="true" />
                  <span className="remote-ov__row-copy">
                    <span className="remote-ov__row-title remote-ws__truncate">
                      {parsed.title}
                    </span>
                    <span className="remote-ov__row-sub remote-ws__truncate">
                      {entry.title || entry.threadId}
                    </span>
                  </span>
                  <ArrowUpRight
                    size={13}
                    strokeWidth={1.6}
                    aria-hidden="true"
                    className="remote-ov__row-arrow"
                  />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {hasRealContextLedger && ledger && (
        <section className="remote-ov__panel" data-testid="remote-overview-context">
          <div className="remote-ov__panel-head">
            <h2 className="remote-ov__panel-title">
              <span>{t('overviewContextTitle')}</span>
            </h2>
            <strong className="remote-ov__ledger-pct">{savingsPctValue}%</strong>
          </div>

          <div className="remote-ov__progress-track" aria-hidden="true">
            <div
              className="remote-ov__progress-fill"
              style={{ width: `${savingsPctValue}%` }}
            />
          </div>

          <div className="remote-ov__ledger-grid">
            <div className="remote-ov__ledger-cell">
              <span className="remote-ov__ledger-label">{t('overviewContextSavedTokens')}</span>
              <strong className="remote-ov__ledger-val">
                {formatCompactCount(ledger.totalTokensSaved)}
              </strong>
            </div>
            <div className="remote-ov__ledger-cell">
              <span className="remote-ov__ledger-label">{t('overviewContextCacheHit')}</span>
              <strong className="remote-ov__ledger-val">
                {formatPercent(ledger.cacheHitRate)}
              </strong>
            </div>
            <div className="remote-ov__ledger-cell">
              <span className="remote-ov__ledger-label">{t('overviewContextRequests')}</span>
              <strong className="remote-ov__ledger-val">
                {formatCompactCount(ledger.totalRequests)}
              </strong>
            </div>
            <div className="remote-ov__ledger-cell">
              <span className="remote-ov__ledger-label">
                {ledger.estimatedUsdSaved > 0
                  ? t('overviewContextEstUsd')
                  : t('overviewContextSaved30d')}
              </span>
              <strong className="remote-ov__ledger-val">
                {ledger.estimatedUsdSaved > 0
                  ? formatUsd(ledger.estimatedUsdSaved)
                  : formatCompactCount(ledger.savedTokens30d ?? 0)}
              </strong>
            </div>
          </div>
        </section>
      )}

      <section className="remote-ov__panel" data-testid="remote-overview-agents">
        <div className="remote-ov__panel-head">
          <h2 className="remote-ov__panel-title">
            <Bot size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('overviewAgentsTitle')}</span>
          </h2>
          <span className="remote-ov__panel-count">{agents.length}</span>
        </div>

        {agents.length === 0 ? (
          <p className="remote-ov__empty-line">{t('overviewAgentsEmpty')}</p>
        ) : (
          <div className="remote-ov__list">
            {agents.map((agent) => (
              <div
                key={agent.id}
                data-testid={`overview-agent-${agent.id}`}
                className="remote-ov__row"
              >
                <span className="remote-ov__row-icon" aria-hidden="true">
                  {agent.engine ? (
                    <BrandLogo engine={agent.engine} size={13} />
                  ) : (
                    <Bot size={13} strokeWidth={1.6} />
                  )}
                </span>
                <div className="remote-ov__row-copy">
                  <span className="remote-ov__row-title remote-ws__truncate">
                    {agent.name}
                  </span>
                  {(agent.role || agent.purpose) && (
                    <span className="remote-ov__row-sub remote-ws__truncate">
                      {agent.role || agent.purpose}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onStartAgentThread(agent.id)}
                  data-testid={`overview-start-agent-${agent.id}`}
                  className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                >
                  <Plus size={12} strokeWidth={1.8} aria-hidden="true" />
                  <span>{t('overviewAgentStartThread')}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {playbooks.length > 0 && (
        <section className="remote-ov__panel" data-testid="remote-overview-playbooks">
          <div className="remote-ov__panel-head">
            <h2 className="remote-ov__panel-title">
              <Play size={14} strokeWidth={1.6} aria-hidden="true" />
              <span>{t('overviewPlaybooksTitle')}</span>
            </h2>
            <span className="remote-ov__panel-count">{playbooks.length}</span>
          </div>

          <div className="remote-ov__list">
            {playbooks.map((pb) => (
              <div
                key={pb.id}
                data-testid={`overview-playbook-${pb.id}`}
                className="remote-ov__row"
              >
                <div className="remote-ov__row-copy">
                  <span className="remote-ov__row-title remote-ws__truncate">{pb.name}</span>
                  <span className="remote-ov__row-sub remote-ws__truncate">
                    {pb.description ||
                      t('overviewPlaybookStages', {
                        count: Array.isArray(pb.stages) ? pb.stages.length : 0,
                      })}
                  </span>
                </div>
                {onRunPlaybook && (
                  <button
                    type="button"
                    disabled={busyPlaybookId === pb.id}
                    onClick={() => void onRunPlaybook(pb.id)}
                    data-testid={`overview-run-playbook-${pb.id}`}
                    className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                  >
                    <Play size={11} aria-hidden="true" />
                    <span>
                      {busyPlaybookId === pb.id
                        ? t('overviewPlaybookRunning')
                        : t('overviewPlaybookRun')}
                    </span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
