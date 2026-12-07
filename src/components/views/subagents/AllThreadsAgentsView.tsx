import React, { useCallback, useMemo, useState } from 'react';
import { Bot, ChevronRight, Layers, Plus, Square, Terminal, Waypoints } from 'lucide-react';
import type { GlobalSubagentEntry } from '../../../lib/ipc/chat';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { formatRelativeTime } from '../../sidebar/types';
import { LiveElapsedClock } from '../chat/LiveElapsedClock';
import { SubagentRunCard } from './SubagentRunCard';
import type { AllThreadsAgentEntry, AllThreadsHistoryScope } from './useAllThreadsAgents';

export interface AllThreadsAgentsViewProps {
  workspaceId: string | null;
  selectedThreadId?: string | null;
  entries: AllThreadsAgentEntry[];
  historyScope?: AllThreadsHistoryScope;
  historyCount?: number;
  loading: boolean;
  stoppingThreadId?: string | null;
  stoppingRunKey?: string | null;
  onFocusEntry: (entry: AllThreadsAgentEntry) => void;
  onStopThread: (threadId: string) => void;
  onToggleThreadSubagents: (threadId: string, expanded: boolean) => void;
  onInspectSubagent: (entry: GlobalSubagentEntry) => void;
  onStopSubagent: (entry: GlobalSubagentEntry) => void;
  onChangeHistoryScope?: (scope: AllThreadsHistoryScope) => void;
  onStartAgent?: () => void;
}

const DEFAULT_IDLE_VISIBLE_LIMIT = 8;

function isEntryLive(entry: AllThreadsAgentEntry): boolean {
  if (entry.status === 'running' || entry.status === 'waiting') return true;
  return entry.liveSubagentCount > 0 || entry.waitingSubagentCount > 0;
}

const MemoSubagentEntryCard = React.memo<{
  entry: GlobalSubagentEntry;
  stopping: boolean;
  onInspect: (entry: GlobalSubagentEntry) => void;
  onStop: (entry: GlobalSubagentEntry) => void;
}>(({ entry, stopping, onInspect, onStop }) => {
  const handleInspect = useCallback(() => onInspect(entry), [entry, onInspect]);
  const handleStop = useCallback(() => onStop(entry), [entry, onStop]);
  return (
    <SubagentRunCard
      run={entry.run}
      hasPendingApproval={Boolean(entry.hasPendingApproval)}
      stopping={stopping}
      onInspect={handleInspect}
      onStop={handleStop}
    />
  );
});

/**
 * Unified top-level overview of all running, waiting, unread-replied, and recent threads,
 * Agent Chats, and Code Mode agent terminals — with collapsed-by-default on-demand subagents.
 */
export const AllThreadsAgentsView: React.FC<AllThreadsAgentsViewProps> = ({
  workspaceId,
  selectedThreadId = null,
  entries,
  historyScope = 'session',
  historyCount = 0,
  loading,
  stoppingThreadId = null,
  stoppingRunKey = null,
  onFocusEntry,
  onStopThread,
  onToggleThreadSubagents,
  onInspectSubagent,
  onStopSubagent,
  onChangeHistoryScope,
  onStartAgent,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'live' | 'unread'>('all');
  const [workspaceFilter, setWorkspaceFilter] = useState<'all' | 'current'>('all');
  const [showAllIdle, setShowAllIdle] = useState(false);
  const [expandedThreadIds, setExpandedThreadIds] = useState<Set<string>>(() => new Set());

  const handleToggleSubagents = useCallback(
    (threadId: string) => {
      const nextExpanded = !expandedThreadIds.has(threadId);
      setExpandedThreadIds((prev) => {
        const next = new Set(prev);
        if (nextExpanded) {
          next.add(threadId);
        } else {
          next.delete(threadId);
        }
        return next;
      });
      onToggleThreadSubagents(threadId, nextExpanded);
    },
    [expandedThreadIds, onToggleThreadSubagents],
  );

  const hasCurrentWorkspace = useMemo(
    () => Boolean(workspaceId && entries.some((e) => e.workspaceId === workspaceId)),
    [entries, workspaceId],
  );
  const hasOtherWorkspace = useMemo(
    () => Boolean(workspaceId && entries.some((e) => e.workspaceId && e.workspaceId !== workspaceId)),
    [entries, workspaceId],
  );
  const showWorkspaceToggle = Boolean(workspaceId && hasCurrentWorkspace && hasOtherWorkspace);

  const workspaceScoped = useMemo(() => {
    if (showWorkspaceToggle && workspaceFilter === 'current') {
      return entries.filter((e) => e.workspaceId === workspaceId);
    }
    return entries;
  }, [entries, showWorkspaceToggle, workspaceFilter, workspaceId]);

  const scopedStats = useMemo(() => {
    let live = 0;
    let working = 0;
    let waiting = 0;
    let unread = 0;
    for (const e of workspaceScoped) {
      if (isEntryLive(e)) live += 1;
      if (e.status === 'running') working += 1;
      if (e.status === 'waiting') waiting += 1;
      if (e.status === 'unread' || e.unread) unread += 1;
    }
    return { total: workspaceScoped.length, live, working, waiting, unread };
  }, [workspaceScoped]);

  const filteredEntries = useMemo(() => {
    if (statusFilter === 'live') {
      return workspaceScoped.filter(isEntryLive);
    }
    if (statusFilter === 'unread') {
      return workspaceScoped.filter((e) => e.status === 'unread' || e.unread);
    }
    return workspaceScoped;
  }, [workspaceScoped, statusFilter]);

  const { visibleEntries, hiddenIdleCount } = useMemo(() => {
    if (statusFilter !== 'all' || showAllIdle) {
      return { visibleEntries: filteredEntries, hiddenIdleCount: 0 };
    }
    const prominent: AllThreadsAgentEntry[] = [];
    const idle: AllThreadsAgentEntry[] = [];
    for (const entry of filteredEntries) {
      if (
        isEntryLive(entry) ||
        entry.status === 'unread' ||
        entry.status === 'error' ||
        (selectedThreadId !== null && entry.threadId === selectedThreadId)
      ) {
        prominent.push(entry);
      } else {
        idle.push(entry);
      }
    }
    const cappedIdle = idle.slice(0, DEFAULT_IDLE_VISIBLE_LIMIT);
    return {
      visibleEntries: [...prominent, ...cappedIdle],
      hiddenIdleCount: Math.max(0, idle.length - cappedIdle.length),
    };
  }, [filteredEntries, selectedThreadId, showAllIdle, statusFilter]);

  return (
    <div className="all-threads-agents" data-testid="all-threads-agents-view">
      <div className="subagent-global__summary" data-testid="all-threads-agents-summary">
        <div className="subagent-global__summary-title">
          <Layers size={13} aria-hidden="true" />
          <span>
            <strong>{scopedStats.total}</strong> {scopedStats.total === 1 ? 'thread' : 'threads'}
          </span>
        </div>
        <div className="subagent-global__summary-badges">
          {scopedStats.working > 0 && (
            <span className="subagent-badge subagent-badge--live">
              <AgentStatusIndicator status="running" size={10} />
              <span>{scopedStats.working} working</span>
            </span>
          )}
          {scopedStats.waiting > 0 && (
            <span className="subagent-badge subagent-badge--waiting">
              {scopedStats.waiting} waiting
            </span>
          )}
          {scopedStats.unread > 0 && (
            <span className="subagent-badge all-threads-agents__badge--unread">
              <span className="all-threads-agents__dot all-threads-agents__dot--unread" aria-hidden="true" />
              <span>{scopedStats.unread} unread</span>
            </span>
          )}
          {scopedStats.working === 0 && scopedStats.waiting === 0 && scopedStats.unread === 0 && (
            <span className="subagent-badge">All caught up</span>
          )}
        </div>
      </div>

      <div className="subagent-global__toolbar">
        <div
          className="subagent-inspector__segmented"
          role="tablist"
          aria-label="Filter threads"
        >
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'all'}
            className={`subagent-inspector__segment-btn${statusFilter === 'all' ? ' subagent-inspector__segment-btn--active' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            All ({scopedStats.total})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'live'}
            className={`subagent-inspector__segment-btn${statusFilter === 'live' ? ' subagent-inspector__segment-btn--active' : ''}`}
            onClick={() => setStatusFilter('live')}
          >
            Live ({scopedStats.live})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'unread'}
            className={`subagent-inspector__segment-btn${statusFilter === 'unread' ? ' subagent-inspector__segment-btn--active' : ''}`}
            onClick={() => setStatusFilter('unread')}
          >
            Unread ({scopedStats.unread})
          </button>
        </div>

        {showWorkspaceToggle && (
          <div
            className="subagent-inspector__segmented"
            role="tablist"
            aria-label="Workspace filter"
          >
            <button
              type="button"
              role="tab"
              aria-selected={workspaceFilter === 'all'}
              className={`subagent-inspector__segment-btn${workspaceFilter === 'all' ? ' subagent-inspector__segment-btn--active' : ''}`}
              onClick={() => setWorkspaceFilter('all')}
            >
              All projects
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspaceFilter === 'current'}
              className={`subagent-inspector__segment-btn${workspaceFilter === 'current' ? ' subagent-inspector__segment-btn--active' : ''}`}
              onClick={() => setWorkspaceFilter('current')}
            >
              This project
            </button>
          </div>
        )}

        <div
          className="subagent-inspector__segmented"
          role="tablist"
          aria-label="Session history scope"
        >
          <button
            type="button"
            role="tab"
            aria-selected={historyScope === 'session'}
            className={`subagent-inspector__segment-btn${historyScope === 'session' ? ' subagent-inspector__segment-btn--active' : ''}`}
            onClick={() => onChangeHistoryScope?.('session')}
          >
            This session
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={historyScope === 'all'}
            className={`subagent-inspector__segment-btn${historyScope === 'all' ? ' subagent-inspector__segment-btn--active' : ''}`}
            onClick={() => onChangeHistoryScope?.('all')}
          >
            {historyCount > 0 && historyScope === 'session'
              ? `All history (${historyCount})`
              : 'All history'}
          </button>
        </div>
      </div>

      {!loading && visibleEntries.length === 0 ? (
        <div className="subagent-inspector__empty" data-testid="all-threads-agents-empty">
          <div className="subagent-inspector__empty-emblem" aria-hidden="true">
            <Layers size={20} strokeWidth={1.65} />
          </div>
          <strong>
            {statusFilter === 'live'
              ? 'No agents working right now'
              : statusFilter === 'unread'
                ? 'No unread replies'
                : historyScope === 'session'
                  ? 'No threads active in this session yet'
                  : 'No active agents or threads yet'}
          </strong>
          <span>
            {statusFilter === 'live'
              ? 'All threads and agent terminals are currently settled.'
              : statusFilter === 'unread'
                ? 'Completed replies waiting for your review appear here with a green dot.'
                : historyScope === 'session'
                  ? 'Threads, Agent Chats, and Code Mode terminals started or opened in this session appear here.'
                  : 'Threads, Agent Chats, and Code Mode agent terminals appear here as soon as you start one.'}
          </span>
          <div className="subagent-inspector__empty-actions">
            {statusFilter !== 'all' && workspaceScoped.length > 0 ? (
              <button
                type="button"
                className="subagent-inspector__empty-cta"
                onClick={() => setStatusFilter('all')}
              >
                Show all ({workspaceScoped.length})
              </button>
            ) : (
              <>
                {historyScope === 'session' && historyCount > 0 && onChangeHistoryScope && (
                  <button
                    type="button"
                    className="subagent-inspector__empty-cta"
                    onClick={() => onChangeHistoryScope('all')}
                  >
                    Show all history ({historyCount})
                  </button>
                )}
                {onStartAgent && (
                  <button
                    type="button"
                    className="primary-button"
                    onClick={onStartAgent}
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>Start an agent</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="all-threads-agents__list">
          {visibleEntries.map((entry) => {
            const isCurrent = Boolean(entry.threadId && selectedThreadId === entry.threadId);
            const canStop =
              Boolean(entry.threadId) &&
              entry.kind !== 'terminal' &&
              (entry.status === 'running' || entry.status === 'waiting');
            const isStopping = Boolean(entry.threadId && stoppingThreadId === entry.threadId);
            const hasSubagents = Boolean(entry.threadId && entry.subagentCount > 0);
            const isSubagentsExpanded = Boolean(
              entry.threadId && expandedThreadIds.has(entry.threadId),
            );
            const statusLabel =
              entry.status === 'waiting'
                ? 'Needs you'
                : entry.status === 'unread'
                  ? 'Replied'
                  : entry.status === 'error'
                    ? 'Failed'
                    : entry.updatedAtUnixMs > 0
                      ? formatRelativeTime(entry.updatedAtUnixMs)
                      : '';

            return (
              <section
                key={entry.id}
                className={`all-threads-agents__card${
                  entry.status === 'running' ? ' all-threads-agents__card--running' : ''
                }${entry.status === 'waiting' ? ' all-threads-agents__card--waiting' : ''}${
                  entry.status === 'unread' ? ' all-threads-agents__card--unread' : ''
                }${isCurrent ? ' all-threads-agents__card--current' : ''}`}
                data-testid="all-threads-agent-card"
                data-entry-kind={entry.kind}
                data-status={entry.status}
                data-unread={entry.unread ? 'true' : undefined}
              >
                <div className="all-threads-agents__row">
                  <button
                    type="button"
                    className="all-threads-agents__trigger"
                    onClick={() => onFocusEntry(entry)}
                    title={`Focus ${entry.title}`}
                  >
                    <div className="all-threads-agents__top">
                      <div className="all-threads-agents__identity">
                        <span className="all-threads-agents__status-slot">
                          {entry.status === 'running' ? (
                            <AgentStatusIndicator status="running" size={12} />
                          ) : entry.status === 'waiting' ? (
                            <AgentStatusIndicator status="waiting" size={12} />
                          ) : entry.status === 'unread' ? (
                            <span
                              className="all-threads-agents__dot all-threads-agents__dot--unread"
                              data-testid="all-threads-unread-dot"
                              aria-label="Unread reply"
                            />
                          ) : entry.status === 'error' ? (
                            <span
                              className="all-threads-agents__dot all-threads-agents__dot--error"
                              aria-label="Failed"
                            />
                          ) : (
                            <span
                              className="all-threads-agents__dot all-threads-agents__dot--idle"
                              aria-hidden="true"
                            />
                          )}
                        </span>
                        {entry.provider && (
                          <BrandLogo
                            engine={entry.provider}
                            size={12}
                            className="all-threads-agents__logo"
                          />
                        )}
                        <span className="all-threads-agents__title">{entry.title}</span>
                      </div>

                      <div className="all-threads-agents__telemetry">
                        {entry.status === 'running' ? (
                          <LiveElapsedClock
                            className="subagent-inspector__status-text"
                            running={true}
                            startedAtUnixMs={entry.startedAtUnixMs ?? entry.updatedAtUnixMs}
                            prefix=""
                            format="clock"
                            idleLabel="Working"
                          />
                        ) : statusLabel ? (
                          <span
                            className={`all-threads-agents__state-label${
                              entry.status === 'waiting'
                                ? ' all-threads-agents__state-label--waiting'
                                : entry.status === 'unread'
                                  ? ' all-threads-agents__state-label--unread'
                                  : entry.status === 'error'
                                    ? ' all-threads-agents__state-label--error'
                                    : ''
                            }`}
                          >
                            {statusLabel}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="all-threads-agents__meta">
                      {isCurrent && (
                        <span className="subagent-badge subagent-badge--hierarchy">Current</span>
                      )}
                      {entry.kind === 'agent-chat' && (
                        <span className="subagent-badge">
                          <Bot size={10} aria-hidden="true" />
                          <span>{entry.agentName || 'Agent'}</span>
                        </span>
                      )}
                      {entry.kind === 'terminal' && (
                        <span className="subagent-badge">
                          <Terminal size={10} aria-hidden="true" />
                          <span>Code</span>
                        </span>
                      )}
                      {entry.workspaceName && (
                        <span className="subagent-badge">{entry.workspaceName}</span>
                      )}
                    </div>

                    {entry.activityLine && (
                      <p className="all-threads-agents__activity">{entry.activityLine}</p>
                    )}
                  </button>

                  {canStop && entry.threadId && (
                    <div className="all-threads-agents__actions">
                      <button
                        type="button"
                        className="subagent-stop-btn"
                        aria-label={`Stop ${entry.title}`}
                        disabled={isStopping}
                        onClick={() => onStopThread(entry.threadId!)}
                      >
                        <Square size={10} aria-hidden="true" />
                        <span>Stop</span>
                      </button>
                    </div>
                  )}
                </div>

                {hasSubagents && entry.threadId && (
                  <div className="all-threads-agents__subagent-footer">
                    <button
                      type="button"
                      className={`all-threads-agents__subagent-toggle${
                        isSubagentsExpanded ? ' all-threads-agents__subagent-toggle--open' : ''
                      }`}
                      data-testid="all-threads-subagents-toggle"
                      aria-expanded={isSubagentsExpanded}
                      aria-label={
                        isSubagentsExpanded
                          ? `Hide sub-agents for ${entry.title}`
                          : `Show sub-agents for ${entry.title}`
                      }
                      onClick={() => handleToggleSubagents(entry.threadId!)}
                    >
                      <ChevronRight
                        size={12}
                        aria-hidden="true"
                        className={`all-threads-agents__chevron${
                          isSubagentsExpanded ? ' all-threads-agents__chevron--open' : ''
                        }`}
                      />
                      <Waypoints size={11} aria-hidden="true" />
                      <span className="all-threads-agents__subagent-toggle-count">
                        {entry.subagentCount}{' '}
                        {entry.subagentCount === 1 ? 'sub-agent' : 'sub-agents'}
                      </span>
                      {entry.waitingSubagentCount > 0 ? (
                        <span className="subagent-badge subagent-badge--waiting">
                          {entry.waitingSubagentCount} needs approval
                        </span>
                      ) : entry.liveSubagentCount > 0 ? (
                        <span className="subagent-badge subagent-badge--live">
                          <AgentStatusIndicator status="running" size={9} />
                          <span>{entry.liveSubagentCount} live</span>
                        </span>
                      ) : null}
                    </button>

                    {isSubagentsExpanded && (
                      <div className="all-threads-agents__subagents">
                        {entry.subagentsLoading && entry.subagents.length === 0 ? (
                          <div
                            className="all-threads-agents__subagents-loading"
                            data-testid="all-threads-subagents-loading"
                          >
                            <AgentStatusIndicator status="running" size={11} />
                            <span>Loading sub-agents…</span>
                          </div>
                        ) : (
                          entry.subagents.map((subEntry) => {
                            const key = `${subEntry.threadId}:${subEntry.run.subagentId}`;
                            return (
                              <MemoSubagentEntryCard
                                key={key}
                                entry={subEntry}
                                stopping={stoppingRunKey === key}
                                onInspect={onInspectSubagent}
                                onStop={onStopSubagent}
                              />
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })}

          {hiddenIdleCount > 0 && (
            <button
              type="button"
              className="all-threads-agents__show-more"
              onClick={() => setShowAllIdle(true)}
            >
              Show {hiddenIdleCount} older {hiddenIdleCount === 1 ? 'thread' : 'threads'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
