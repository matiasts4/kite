import React, { useCallback, useMemo, useState } from 'react';
import { ChevronRight, Waypoints } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type { GlobalSubagentEntry } from '../../../lib/ipc/chat';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { AgentsFilterMenus } from './AgentsFilterMenus';
import { formatInspectorModelName } from './swarmBoardHelpers';
import { SubagentRunCard } from './SubagentRunCard';
import { isRunActive, isRunBlocked, isRunStalled } from './subagentInspectorHelpers';

export interface GlobalSubagentsViewProps {
  workspaceId: string | null;
  selectedThreadId?: string | null;
  entries: GlobalSubagentEntry[];
  totalCount: number;
  activeCount: number;
  historyCount?: number;
  includeHistory?: boolean;
  loading: boolean;
  stoppingRunKey?: string | null;
  onInspectEntry: (entry: GlobalSubagentEntry) => void;
  onStopEntry: (entry: GlobalSubagentEntry) => void;
  onFocusThread: (threadId: string) => void;
  onToggleHistory?: () => void;
}

interface ThreadSubagentGroup {
  threadId: string;
  threadTitle: string;
  workspaceId: string | null;
  parentProvider: string | null;
  parentModelLabel: string | null;
  activeCount: number;
  waitingCount: number;
  stalledCount: number;
  entries: GlobalSubagentEntry[];
}

const MemoGlobalSubagentCard = React.memo<{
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

/** Unified cross-thread overview grouping subagents under collapsed-by-default parent orchestrator threads. */
export const GlobalSubagentsView: React.FC<GlobalSubagentsViewProps> = ({
  workspaceId,
  selectedThreadId = null,
  entries,
  totalCount,
  activeCount,
  historyCount = 0,
  includeHistory = false,
  loading,
  stoppingRunKey = null,
  onInspectEntry,
  onStopEntry,
  onFocusThread,
  onToggleHistory,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const [statusFilter, setStatusFilter] = useState<'all' | 'live'>('all');
  const [workspaceFilter, setWorkspaceFilter] = useState<'all' | 'current'>('all');
  const [expandedThreadIds, setExpandedThreadIds] = useState<Set<string>>(() => new Set());

  const handleToggleGroup = useCallback((threadId: string) => {
    setExpandedThreadIds((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  }, []);

  const hasCurrentWorkspaceRuns = useMemo(
    () => Boolean(workspaceId && entries.some((e) => e.workspaceId === workspaceId)),
    [entries, workspaceId],
  );
  const hasOtherWorkspaceRuns = useMemo(
    () => Boolean(workspaceId && entries.some((e) => e.workspaceId && e.workspaceId !== workspaceId)),
    [entries, workspaceId],
  );
  const showWorkspaceToggle = Boolean(workspaceId && hasCurrentWorkspaceRuns && hasOtherWorkspaceRuns);

  const workspaceScopedEntries = useMemo(() => {
    if (showWorkspaceToggle && workspaceFilter === 'current') {
      return entries.filter((entry) => entry.workspaceId === workspaceId);
    }
    return entries;
  }, [entries, showWorkspaceToggle, workspaceFilter, workspaceId]);

  const scopedAllCount =
    showWorkspaceToggle && workspaceFilter === 'current'
      ? workspaceScopedEntries.length
      : totalCount || workspaceScopedEntries.length;

  const scopedLiveCount = useMemo(
    () =>
      showWorkspaceToggle && workspaceFilter === 'current'
        ? workspaceScopedEntries.filter(
            (entry) =>
              entry.hasPendingApproval ||
              isRunBlocked(entry.run.status) ||
              isRunActive(entry.run.status),
          ).length
        : activeCount,
    [activeCount, showWorkspaceToggle, workspaceFilter, workspaceScopedEntries],
  );

  const scopedWaitingCount = useMemo(
    () =>
      workspaceScopedEntries.filter(
        (entry) => entry.hasPendingApproval || isRunBlocked(entry.run.status),
      ).length,
    [workspaceScopedEntries],
  );
  const scopedStalledCount = useMemo(() => {
    const nowMs = Date.now();
    return workspaceScopedEntries.filter((entry) =>
      isRunStalled(entry.run, nowMs, Boolean(entry.hasPendingApproval)),
    ).length;
  }, [workspaceScopedEntries]);
  const scopedRunningCount = Math.max(0, scopedLiveCount - scopedWaitingCount - scopedStalledCount);

  const filteredEntries = useMemo(() => {
    if (statusFilter !== 'live') {
      return workspaceScopedEntries;
    }
    return workspaceScopedEntries.filter(
      (entry) =>
        entry.hasPendingApproval ||
        isRunBlocked(entry.run.status) ||
        isRunActive(entry.run.status),
    );
  }, [workspaceScopedEntries, statusFilter]);

  const groups = useMemo<ThreadSubagentGroup[]>(() => {
    const map = new Map<string, ThreadSubagentGroup>();
    const nowMs = Date.now();
    for (const entry of filteredEntries) {
      let group = map.get(entry.threadId);
      if (!group) {
        group = {
          threadId: entry.threadId,
          threadTitle: entry.threadTitle || t('untitledThread'),
          workspaceId: entry.workspaceId ?? null,
          parentProvider: entry.parentProvider ?? null,
          parentModelLabel:
            entry.parentModel || entry.parentProvider
              ? formatInspectorModelName(entry.parentModel, entry.parentProvider, locale)
              : null,
          activeCount: 0,
          waitingCount: 0,
          stalledCount: 0,
          entries: [],
        };
        map.set(entry.threadId, group);
      }
      if (entry.hasPendingApproval || isRunBlocked(entry.run.status)) {
        group.waitingCount += 1;
        group.activeCount += 1;
      } else if (isRunStalled(entry.run, nowMs, false)) {
        group.stalledCount += 1;
        group.activeCount += 1;
      } else if (isRunActive(entry.run.status)) {
        group.activeCount += 1;
      }
      group.entries.push(entry);
    }
    return Array.from(map.values());
  }, [filteredEntries, locale, t]);

  return (
    <div className="subagent-global" data-testid="global-subagents-view">
      <div className="subagent-global__summary subagent-global__summary--compact" data-testid="global-subagents-summary">
        <div className="subagent-global__summary-title">
          <Waypoints size={12} aria-hidden="true" />
          <span>
            <strong>{scopedAllCount}</strong> {t('totalCountSummary')}
          </span>
        </div>
        <div className="subagent-global__summary-badges">
          <span className={`subagent-badge${scopedLiveCount > 0 ? ' subagent-badge--live' : ''}`}>
            {scopedRunningCount > 0 && (
              <AgentStatusIndicator status="running" size={10} />
            )}
            <span>{t('liveCountBadge', { count: scopedLiveCount })}</span>
          </span>
          {scopedWaitingCount > 0 && (
            <span className="subagent-badge subagent-badge--waiting">
              {t('waitingCountBadge', { count: scopedWaitingCount })}
            </span>
          )}
          {scopedStalledCount > 0 && (
            <span
              className="subagent-badge subagent-badge--stalled"
              data-testid="global-subagents-stalled-badge"
            >
              {t('stalledCountBadge', { count: scopedStalledCount })}
            </span>
          )}
        </div>
      </div>

      <div className="subagent-global__toolbar subagent-global__toolbar--compact">
        <div
          className="subagent-inspector__segmented"
          role="tablist"
          aria-label={t('filterGlobalSubagentsAria')}
        >
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'all'}
            className={`subagent-inspector__segment-btn${statusFilter === 'all' ? ' subagent-inspector__segment-btn--active' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            {t('allCountTab', { count: scopedAllCount })}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'live'}
            className={`subagent-inspector__segment-btn${statusFilter === 'live' ? ' subagent-inspector__segment-btn--active' : ''}`}
            onClick={() => setStatusFilter('live')}
          >
            {t('liveCountTab', { count: scopedLiveCount })}
          </button>
        </div>

        <AgentsFilterMenus
          showWorkspaceFilter={showWorkspaceToggle}
          workspaceFilter={workspaceFilter}
          workspaceAriaLabel={t('workspaceFilterAria')}
          allProjectsLabel={t('allProjects')}
          thisProjectLabel={t('thisProject')}
          onChangeWorkspaceFilter={setWorkspaceFilter}
          showHistoryFilter={Boolean(onToggleHistory && (historyCount > 0 || includeHistory))}
          historyValue={includeHistory ? 'all' : 'session'}
          historyAriaLabel={t('sessionHistoryScopeAria')}
          thisSessionLabel={t('thisSession')}
          allHistoryLabel={
            historyCount > 0 && !includeHistory
              ? t('previousCountTab', { count: historyCount })
              : t('allHistory')
          }
          onChangeHistoryScope={(next) => {
            if (!onToggleHistory) return;
            if ((next === 'all') !== includeHistory) {
              onToggleHistory();
            }
          }}
        />
      </div>

      {!loading && groups.length === 0 ? (
        <div className="subagent-inspector__empty" data-testid="global-subagents-empty">
          <strong>
            {statusFilter === 'live'
              ? t('emptyGlobalLiveTitle')
              : includeHistory
                ? t('emptyGlobalHistoryTitle')
                : t('emptyGlobalSessionTitle')}
          </strong>
          <span>
            {statusFilter === 'live'
              ? t('emptyGlobalLiveBody')
              : includeHistory
                ? t('emptyGlobalHistoryBody')
                : t('emptyGlobalSessionBody')}
          </span>
          {statusFilter === 'live' && workspaceScopedEntries.length > 0 && (
            <button
              type="button"
              className="subagent-inspector__empty-cta"
              onClick={() => setStatusFilter('all')}
            >
              {t('showAllCount', { count: workspaceScopedEntries.length })}
            </button>
          )}
          {statusFilter === 'all' && !includeHistory && historyCount > 0 && onToggleHistory && (
            <button
              type="button"
              className="subagent-inspector__empty-cta"
              onClick={onToggleHistory}
            >
              {t('showPreviousSessions', { count: historyCount })}
            </button>
          )}
        </div>
      ) : (
        <div className="subagent-global__groups">
          {groups.map((group) => {
            const isCurrentThread = selectedThreadId === group.threadId;
            const isExpanded = expandedThreadIds.has(group.threadId);
            return (
              <section
                key={group.threadId}
                className={`subagent-global__group${isCurrentThread ? ' subagent-global__group--current' : ''}`}
                data-testid="global-subagent-thread-group"
                data-thread-id={group.threadId}
              >
                <div className="subagent-global__group-header">
                  <button
                    type="button"
                    className="subagent-global__thread-btn"
                    onClick={() => onFocusThread(group.threadId)}
                    title={t('focusThreadTitle', { title: group.threadTitle })}
                  >
                    {group.parentProvider && (
                      <BrandLogo
                        engine={group.parentProvider}
                        size={12}
                        className="subagent-global__thread-logo"
                      />
                    )}
                    <span className="subagent-global__thread-title">{group.threadTitle}</span>
                  </button>
                  <div className="subagent-global__group-meta">
                    {isCurrentThread && (
                      <span className="subagent-badge subagent-badge--hierarchy">
                        {t('currentBadge')}
                      </span>
                    )}
                    {group.parentModelLabel && (
                      <span className="subagent-badge">{group.parentModelLabel}</span>
                    )}
                    {group.waitingCount > 0 && (
                      <span className="subagent-badge subagent-badge--waiting">
                        {t('waitingCountBadge', { count: group.waitingCount })}
                      </span>
                    )}
                    {group.stalledCount > 0 && (
                      <span
                        className="subagent-badge subagent-badge--stalled"
                        data-testid="global-subagent-group-stalled-badge"
                      >
                        {t('stalledCountBadge', { count: group.stalledCount })}
                      </span>
                    )}
                    <button
                      type="button"
                      className={`subagent-global__expand-btn${
                        isExpanded ? ' subagent-global__expand-btn--open' : ''
                      }`}
                      data-testid="global-subagent-group-toggle"
                      aria-expanded={isExpanded}
                      aria-label={
                        isExpanded
                          ? t('collapseSubagentsAria', { title: group.threadTitle })
                          : t('expandSubagentsAria', { title: group.threadTitle })
                      }
                      onClick={() => handleToggleGroup(group.threadId)}
                    >
                      <span className="subagent-global__group-count">
                        {group.activeCount > 0
                          ? t('groupLiveCount', {
                              active: group.activeCount,
                              total: group.entries.length,
                            })
                          : `${group.entries.length} ${group.entries.length === 1 ? t('runSingular') : t('runPlural')}`}
                      </span>
                      <ChevronRight
                        size={12}
                        aria-hidden="true"
                        className={`subagent-global__chevron${
                          isExpanded ? ' subagent-global__chevron--open' : ''
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="subagent-global__group-cards">
                    {group.entries.map((entry) => {
                      const key = `${entry.threadId}:${entry.run.subagentId}`;
                      return (
                        <MemoGlobalSubagentCard
                          key={key}
                          entry={entry}
                          stopping={stoppingRunKey === key}
                          onInspect={onInspectEntry}
                          onStop={onStopEntry}
                        />
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
