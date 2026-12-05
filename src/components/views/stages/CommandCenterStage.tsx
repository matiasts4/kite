import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Clock,
  Columns3,
  Cpu,
  Gauge,
  GitBranch,
  Layers,
  MessageSquare,
  Radar,
  RefreshCw,
} from 'lucide-react';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { AgentProfile, SubagentRun, Workspace } from '../../../types';
import {
  useCommandCenterData,
  type CommandCenterQuotaCard,
  type CommandCenterThreadSummary,
} from '../../../lib/stages/commandCenterData';
import { respondChatApproval } from '../../../lib/ipc/chat';
import {
  CommandCenterInspector,
  formatRunStatusLabel,
  isBlockedStatus,
  type CommandCenterApprovalFeedback,
} from './CommandCenterInspector';
import './command-center-stage.css';
import './command-center-panels.css';

export interface CommandCenterStageProps {
  workspaces: Workspace[];
  agents: AgentProfile[];
  threads?: ChatThreadSummary[];
  onSelectThread?: (threadId: string) => void;
  onOpenPlansBoard?: () => void;
  onCloseStage: () => void;
  onApproveAction?: (payload: {
    threadId: string;
    requestId?: string;
    decision: 'allowOnce' | 'deny';
  }) => Promise<void> | void;
}

type InspectedCommandCenterItem =
  | { kind: 'run'; id: string }
  | { kind: 'thread'; id: string };

const RING_RADIUS = 17;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function formatQuotaToneLabel(tone: CommandCenterQuotaCard['tone']): string {
  switch (tone) {
    case 'low':
      return 'Low';
    case 'warn':
      return 'Moderate';
    default:
      return 'Healthy';
  }
}

function formatRelativeTime(timestampMs: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const diffMs = Math.max(0, Date.now() - timestampMs);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatElapsed(startedAtUnixMs: number): string | null {
  if (!startedAtUnixMs || !Number.isFinite(startedAtUnixMs)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - startedAtUnixMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const minutes = Math.floor(diffSec / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

interface QuotaRingProps {
  percent: number;
  tone: CommandCenterQuotaCard['tone'];
  providerLabel: string;
}

const QuotaRing: React.FC<QuotaRingProps> = ({ percent, tone, providerLabel }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped / 100);

  return (
    <div
      className={`cc-quota-ring cc-quota-ring--${tone}`}
      role="img"
      aria-label={`${providerLabel} ${clamped}% remaining`}
    >
      <svg className="cc-quota-ring__svg" viewBox="0 0 44 44" aria-hidden="true">
        <circle className="cc-quota-ring__track" cx="22" cy="22" r={RING_RADIUS} />
        <circle
          className="cc-quota-ring__arc"
          cx="22"
          cy="22"
          r={RING_RADIUS}
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <span className="cc-quota-ring__value">{clamped}%</span>
    </div>
  );
};

interface RunRowProps {
  run: SubagentRun;
  isSelected: boolean;
  onInspectRun: (run: SubagentRun) => void;
}

const SubagentRunRow: React.FC<RunRowProps> = ({ run, isSelected, onInspectRun }) => {
  const blocked = isBlockedStatus(run.status);
  const statusLabel = formatRunStatusLabel(run.status);
  const modelLabel = run.model?.trim() || run.provider?.trim() || null;
  const elapsedLabel = formatElapsed(run.startedAtUnixMs);
  const activityCopy =
    run.latestActivity?.trim() ||
    run.prompt?.trim() ||
    'Running delegated task in background.';

  return (
    <article
      className={`cc-run-card${blocked ? ' cc-run-card--blocked' : ''}${
        isSelected ? ' cc-run-card--selected' : ''
      }`}
      data-run-id={run.subagentId}
      data-status={blocked ? 'blocked' : 'active'}
      data-selected={isSelected ? 'true' : undefined}
      onClick={() => onInspectRun(run)}
    >
      <div className="cc-run-card__top">
        <div className="cc-run-card__heading">
          <span className="cc-run-card__role">{run.role || run.typeName || 'Subagent'}</span>
          {run.swarmMemberName ? (
            <span className="cc-run-card__swarm">@{run.swarmMemberName}</span>
          ) : null}
        </div>
        <span
          className={`cc-status-pill ${
            blocked ? 'cc-status-pill--blocked' : 'cc-status-pill--active'
          }`}
        >
          <span className="cc-status-pill__dot" aria-hidden="true" />
          {statusLabel}
        </span>
      </div>

      <p className="cc-run-card__activity">{activityCopy}</p>

      <div className="cc-run-card__footer">
        <div className="cc-run-card__chips">
          {modelLabel ? (
            <span className="cc-chip cc-chip--mono" title={modelLabel}>
              <Cpu size={11} aria-hidden="true" />
              {modelLabel}
            </span>
          ) : null}
          <span className="cc-chip">
            <Layers size={11} aria-hidden="true" />
            {pluralize(run.stepCount ?? 0, 'step', 'steps')}
          </span>
          {run.branchName || run.workspaceMode ? (
            <span className="cc-chip">
              <GitBranch size={11} aria-hidden="true" />
              {run.branchName || run.workspaceMode}
            </span>
          ) : null}
          {elapsedLabel ? (
            <span className="cc-chip">
              <Clock size={11} aria-hidden="true" />
              {elapsedLabel}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          className="cc-btn cc-btn--compact"
          aria-pressed={isSelected}
          onClick={(e) => {
            e.stopPropagation();
            onInspectRun(run);
          }}
        >
          Inspect
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
    </article>
  );
};

export const CommandCenterStage: React.FC<CommandCenterStageProps> = ({
  workspaces,
  agents,
  threads,
  onSelectThread,
  onOpenPlansBoard,
  onCloseStage,
  onApproveAction,
}) => {
  const [inspectedTarget, setInspectedTarget] = useState<InspectedCommandCenterItem | null>(null);
  const [approvalFeedback, setApprovalFeedback] = useState<
    Record<string, CommandCenterApprovalFeedback>
  >({});

  useEffect(() => {
    if (!inspectedTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setInspectedTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectedTarget]);
  const {
    activeRunsCount,
    blockedRunsCount,
    completedRunsCount,
    activeRuns,
    quotaCards,
    recentThreads,
    workspacesCount,
    agentsCount,
    loadingQuotas,
    quotaError,
    refreshQuotas,
  } = useCommandCenterData({
    threads: threads ?? [],
    agents,
    workspaces,
  });

  const lowestQuotaCard = quotaCards.length > 0 ? quotaCards[0] : null;

  const threadStats = useMemo(() => {
    let running = 0;
    let unread = 0;
    for (const thread of recentThreads) {
      if (thread.isRunning) running += 1;
      if (thread.unread) unread += 1;
    }
    return { running, unread };
  }, [recentThreads]);

  const subtitle = `${pluralize(activeRunsCount, 'active run', 'active runs')} · ${pluralize(
    workspacesCount,
    'workspace',
    'workspaces'
  )} · ${pluralize(agentsCount, 'agent', 'agents')}`;

  const inspectedRun = useMemo(
    () =>
      inspectedTarget?.kind === 'run'
        ? activeRuns.find((r) => r.subagentId === inspectedTarget.id) ?? null
        : null,
    [inspectedTarget, activeRuns]
  );

  const inspectedThread: CommandCenterThreadSummary | null = useMemo(
    () =>
      inspectedTarget?.kind === 'thread'
        ? recentThreads.find((t) => t.id === inspectedTarget.id) ?? null
        : null,
    [inspectedTarget, recentThreads]
  );

  const rawThreadsById = useMemo(() => {
    const map = new Map<string, ChatThreadSummary>();
    for (const t of threads ?? []) {
      map.set(t.id, t);
    }
    return map;
  }, [threads]);

  const workspaceNamesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      map.set(ws.id, ws.displayName);
    }
    return map;
  }, [workspaces]);

  const handleInspectorDecision = async (
    key: string,
    targetThreadId: string | null,
    requestId: string | undefined,
    decision: 'allowOnce' | 'deny'
  ) => {
    setApprovalFeedback((prev) => ({ ...prev, [key]: { state: 'busy' } }));
    try {
      if (onApproveAction && targetThreadId) {
        await onApproveAction({ threadId: targetThreadId, requestId, decision });
      } else if (targetThreadId && requestId) {
        await respondChatApproval(targetThreadId, decision, requestId);
      }
      setApprovalFeedback((prev) => ({
        ...prev,
        [key]: { state: decision === 'allowOnce' ? 'approved' : 'denied' },
      }));
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : 'Approval request failed.';
      console.warn('[CommandCenterStage] Approval decision failed:', err);
      setApprovalFeedback((prev) => ({
        ...prev,
        [key]: { state: 'error', message: msg },
      }));
    }
  };

  const hasInspectorOpen = Boolean(inspectedRun || inspectedThread);

  return (
    <section
      className="cc-stage"
      aria-label="Command Center"
      data-stage-id="command-center"
    >
      <div className="cc-stage__inner">
        <header className="cc-header">
          <div className="cc-header__identity">
            <div className="cc-emblem" aria-hidden="true">
              <Radar size={16} />
            </div>
            <div className="cc-header__copy">
              <div className="cc-header__title-row">
                <h1 className="cc-header__title">Command Center</h1>
                {activeRunsCount > 0 ? (
                  <span className="cc-live-badge">
                    <span className="cc-live-badge__dot" aria-hidden="true" />
                    Live
                  </span>
                ) : null}
              </div>
              <p className="cc-header__subtitle">{subtitle}</p>
            </div>
          </div>

          <div className="cc-header__actions">
            {onOpenPlansBoard ? (
              <button
                type="button"
                className="cc-btn"
                onClick={onOpenPlansBoard}
              >
                <Columns3 size={14} aria-hidden="true" />
                Plans Board
              </button>
            ) : null}

            <button
              type="button"
              className="cc-btn"
              onClick={() => void refreshQuotas()}
              disabled={loadingQuotas}
              aria-busy={loadingQuotas}
            >
              <RefreshCw
                size={14}
                className={loadingQuotas ? 'cc-icon-spin' : undefined}
                aria-hidden="true"
              />
              {loadingQuotas ? 'Refreshing…' : 'Refresh Quotas'}
            </button>

            <button
              type="button"
              className="cc-btn cc-btn--primary"
              onClick={onCloseStage}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              Back to Workspace
            </button>
          </div>
        </header>

        <div className="cc-kpi-grid" role="region" aria-label="Operational metrics">
          <div className="cc-kpi-card" data-testid="cc-kpi-active-runs">
            <div className="cc-kpi-card__top">
              <span className="cc-kpi-card__label">Active Subagents</span>
              <span
                className={`cc-kpi-card__icon${
                  activeRunsCount > 0 ? ' cc-kpi-card__icon--active' : ''
                }`}
                aria-hidden="true"
              >
                <Activity size={13} />
              </span>
            </div>
            <div className="cc-kpi-card__value-row">
              <span className="cc-kpi-card__value">{activeRunsCount}</span>
              <span className="cc-kpi-card__meta">
                {completedRunsCount > 0
                  ? `${completedRunsCount} completed`
                  : activeRunsCount > 0
                    ? 'Executing now'
                    : 'All quiet'}
              </span>
            </div>
          </div>

          <div
            className={`cc-kpi-card${blockedRunsCount > 0 ? ' cc-kpi-card--attention' : ''}`}
            data-testid="cc-kpi-blocked-runs"
          >
            <div className="cc-kpi-card__top">
              <span className="cc-kpi-card__label">Blocked / Attention</span>
              <span
                className={`cc-kpi-card__icon${
                  blockedRunsCount > 0 ? ' cc-kpi-card__icon--warn' : ''
                }`}
                aria-hidden="true"
              >
                <AlertTriangle size={13} />
              </span>
            </div>
            <div className="cc-kpi-card__value-row">
              <span className="cc-kpi-card__value">{blockedRunsCount}</span>
              <span
                className={`cc-kpi-card__meta${
                  blockedRunsCount > 0 ? ' cc-kpi-card__meta--warn' : ''
                }`}
              >
                {blockedRunsCount > 0 ? 'Needs review' : 'No blockers'}
              </span>
            </div>
          </div>

          <div
            className={`cc-kpi-card${
              lowestQuotaCard?.tone === 'low' ? ' cc-kpi-card--low' : ''
            }`}
            data-testid="cc-kpi-providers"
          >
            <div className="cc-kpi-card__top">
              <span className="cc-kpi-card__label">Connected Providers</span>
              <span
                className={`cc-kpi-card__icon${
                  lowestQuotaCard?.tone === 'low'
                    ? ' cc-kpi-card__icon--low'
                    : lowestQuotaCard?.tone === 'warn'
                      ? ' cc-kpi-card__icon--warn'
                      : lowestQuotaCard
                        ? ' cc-kpi-card__icon--active'
                        : ''
                }`}
                aria-hidden="true"
              >
                <Gauge size={13} />
              </span>
            </div>
            <div className="cc-kpi-card__value-row">
              <span className="cc-kpi-card__value">{quotaCards.length}</span>
              <span
                className={`cc-kpi-card__meta${
                  lowestQuotaCard ? ` cc-kpi-card__meta--${lowestQuotaCard.tone}` : ''
                }`}
              >
                {lowestQuotaCard
                  ? `Lowest ${lowestQuotaCard.lowestRemainingPct}%`
                  : 'No quota data'}
              </span>
            </div>
          </div>

          <div className="cc-kpi-card" data-testid="cc-kpi-recent-threads">
            <div className="cc-kpi-card__top">
              <span className="cc-kpi-card__label">Recent Threads</span>
              <span className="cc-kpi-card__icon" aria-hidden="true">
                <MessageSquare size={13} />
              </span>
            </div>
            <div className="cc-kpi-card__value-row">
              <span className="cc-kpi-card__value">{recentThreads.length}</span>
              <span className="cc-kpi-card__meta">
                {threadStats.running > 0
                  ? `${threadStats.running} running · ${threadStats.unread} unread`
                  : threadStats.unread > 0
                    ? `${threadStats.unread} unread`
                    : recentThreads.length > 0
                      ? 'Up to date'
                      : 'No activity'}
              </span>
            </div>
          </div>
        </div>

        <div className={`cc-stage__workspace${hasInspectorOpen ? ' cc-stage__workspace--split' : ''}`}>
        <div className="cc-main-grid">
          <section className="cc-panel" aria-labelledby="cc-runs-heading">
            <div className="cc-panel__header">
              <div className="cc-panel__title-group">
                <Activity size={15} className="cc-panel__icon" aria-hidden="true" />
                <h2 id="cc-runs-heading" className="cc-panel__title">
                  Live Subagent Runs
                </h2>
              </div>
              <div className="cc-panel__header-meta">
                {blockedRunsCount > 0 ? (
                  <span className="cc-count-pill cc-count-pill--warn">
                    {blockedRunsCount} blocked
                  </span>
                ) : null}
                <span className="cc-count-pill">{activeRunsCount}</span>
              </div>
            </div>

            <div className="cc-panel__body">
              {activeRuns.length > 0 ? (
                <div className="cc-runs-list">
                  {activeRuns.map((run) => (
                    <SubagentRunRow
                      key={run.subagentId}
                      run={run}
                      isSelected={
                        inspectedTarget?.kind === 'run' && inspectedTarget.id === run.subagentId
                      }
                      onInspectRun={(r) =>
                        setInspectedTarget({ kind: 'run', id: r.subagentId })
                      }
                    />
                  ))}
                </div>
              ) : (
                <div className="cc-empty" data-testid="cc-runs-empty">
                  <span className="cc-empty__icon" aria-hidden="true">
                    <Activity size={16} />
                  </span>
                  <p className="cc-empty__title">No active subagent runs right now</p>
                  <p className="cc-empty__desc">
                    Delegated workers, parallel tasks, and approval gates will appear here as they run.
                  </p>
                </div>
              )}
            </div>
          </section>

          <div className="cc-right-stack">
            <section className="cc-panel" aria-labelledby="cc-quotas-heading">
              <div className="cc-panel__header">
                <div className="cc-panel__title-group">
                  <Gauge size={15} className="cc-panel__icon" aria-hidden="true" />
                  <h2 id="cc-quotas-heading" className="cc-panel__title">
                    Provider Quotas
                  </h2>
                </div>
                <div className="cc-panel__header-meta">
                  <span className="cc-count-pill">{quotaCards.length}</span>
                </div>
              </div>

              <div className="cc-panel__body">
                {quotaError ? (
                  <div className="cc-error-banner" role="alert">
                    <div className="cc-error-banner__copy">
                      <AlertTriangle
                        size={14}
                        className="cc-error-banner__icon"
                        aria-hidden="true"
                      />
                      <span>{quotaError}</span>
                    </div>
                    <button
                      type="button"
                      className="cc-btn cc-btn--compact"
                      onClick={() => void refreshQuotas()}
                      disabled={loadingQuotas}
                    >
                      Retry
                    </button>
                  </div>
                ) : null}

                {quotaCards.length > 0 ? (
                  <div className="cc-quota-grid">
                    {quotaCards.map((card) => (
                      <article
                        key={card.providerId}
                        className="cc-quota-card"
                        data-provider-id={card.providerId}
                        data-tone={card.tone}
                      >
                        <div className="cc-quota-card__main">
                          <QuotaRing
                            percent={card.lowestRemainingPct}
                            tone={card.tone}
                            providerLabel={card.providerLabel}
                          />
                          <div className="cc-quota-card__info">
                            <div className="cc-quota-card__name-row">
                              <span className="cc-quota-card__name">
                                {card.providerLabel}
                              </span>
                              <span className={`cc-quota-tone cc-quota-tone--${card.tone}`}>
                                {formatQuotaToneLabel(card.tone)}
                              </span>
                            </div>
                            <span className="cc-quota-card__reset">
                              {card.resetLabel
                                ? `Resets in ${card.resetLabel}`
                                : card.windowCount > 0
                                  ? pluralize(card.windowCount, 'window', 'windows')
                                  : 'Quota synced'}
                            </span>
                          </div>
                        </div>

                        <div className="cc-quota-meter" aria-hidden="true">
                          <div
                            className={`cc-quota-meter__fill cc-quota-meter__fill--${card.tone}`}
                            style={
                              {
                                '--cc-meter-pct': `${card.lowestRemainingPct}%`,
                              } as React.CSSProperties
                            }
                          />
                        </div>
                      </article>
                    ))}
                  </div>
                ) : !quotaError ? (
                  <div className="cc-empty" data-testid="cc-quotas-empty">
                    <span className="cc-empty__icon" aria-hidden="true">
                      <Gauge size={16} />
                    </span>
                    <p className="cc-empty__title">No connected provider quotas</p>
                    <p className="cc-empty__desc">
                      Connect a subscription provider or refresh quotas to monitor headroom.
                    </p>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="cc-panel" aria-labelledby="cc-threads-heading">
              <div className="cc-panel__header">
                <div className="cc-panel__title-group">
                  <MessageSquare size={15} className="cc-panel__icon" aria-hidden="true" />
                  <h2 id="cc-threads-heading" className="cc-panel__title">
                    Recent Threads
                  </h2>
                </div>
                <div className="cc-panel__header-meta">
                  <span className="cc-count-pill">{recentThreads.length}</span>
                </div>
              </div>

              <div className="cc-panel__body">
                {recentThreads.length > 0 ? (
                  <div className="cc-thread-list">
                    {recentThreads.map((thread) => {
                      const timeLabel = formatRelativeTime(thread.updatedAt);
                      const isThreadSelected =
                        inspectedTarget?.kind === 'thread' && inspectedTarget.id === thread.id;
                      return (
                        <button
                          key={thread.id}
                          type="button"
                          className={`cc-thread-row${
                            isThreadSelected ? ' cc-thread-row--selected' : ''
                          }`}
                          aria-pressed={isThreadSelected}
                          onClick={() =>
                            setInspectedTarget({ kind: 'thread', id: thread.id })
                          }
                          data-thread-id={thread.id}
                        >
                          <span
                            className={`cc-thread-dot${
                              thread.isRunning
                                ? ' cc-thread-dot--running'
                                : thread.unread
                                  ? ' cc-thread-dot--unread'
                                  : ''
                            }`}
                            aria-hidden="true"
                          />
                          <span className="cc-thread-row__body">
                            <span className="cc-thread-row__title">{thread.title}</span>
                            <span className="cc-thread-row__meta">
                              <span className="cc-ws-pill">{thread.workspaceName}</span>
                              {thread.isRunning ? (
                                <span className="cc-thread-tag cc-thread-tag--running">
                                  Running
                                </span>
                              ) : null}
                              {thread.unread ? (
                                <span className="cc-thread-tag cc-thread-tag--unread">
                                  Unread
                                </span>
                              ) : null}
                              {timeLabel ? (
                                <span className="cc-thread-time">{timeLabel}</span>
                              ) : null}
                            </span>
                          </span>
                          <ArrowUpRight
                            size={14}
                            className="cc-thread-row__arrow"
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="cc-empty" data-testid="cc-threads-empty">
                    <span className="cc-empty__icon" aria-hidden="true">
                      <MessageSquare size={16} />
                    </span>
                    <p className="cc-empty__title">No recent threads yet</p>
                    <p className="cc-empty__desc">
                      Active workspace conversations will surface here for quick jump access.
                    </p>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
        <CommandCenterInspector
          inspectedRun={inspectedRun}
          inspectedThread={inspectedThread}
          rawThreadsById={rawThreadsById}
          workspaces={workspaces}
          workspaceNamesById={workspaceNamesById}
          approvalFeedback={approvalFeedback}
          onClose={() => setInspectedTarget(null)}
          onSelectThread={onSelectThread}
          onDecision={handleInspectorDecision}
        />
        </div>
      </div>
    </section>
  );
};

export default CommandCenterStage;
