import React from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  GitBranch,
  Square,
  Waypoints,
} from 'lucide-react';
import type { SubagentRun } from '../../../types';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { PackCharacterAvatar } from '../../ui/PackCharacterAvatar';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import { LiveElapsedClock } from '../chat/LiveElapsedClock';
import type { ExtendedChatThread } from '../chat/types';
import { formatInspectorModelName } from './swarmBoardHelpers';
import { SubagentRunSwitcher } from './SubagentRunSwitcher';
import {
  formatSubagentDisplayTitle,
  isRunActive,
  isRunBlocked,
  settledPrefixLabel,
  type InspectorMode,
  type InspectorScope,
} from './subagentInspectorHelpers';

interface SubagentInspectorHeaderProps {
  scope: InspectorScope;
  threadRunsCount: number;
  allThreadsTotalCount?: number;
  allThreadsLiveCount?: number;
  allThreadsUnreadCount?: number;
  globalTotalCount: number;
  globalActiveCount: number;
  globalReturnScope?: 'all' | 'subagents';
  thread: ExtendedChatThread | null;
  mode: InspectorMode;
  hasRuns: boolean;
  hasSwarm: boolean;
  runs: SubagentRun[];
  activeRun: SubagentRun | null;
  showingOverview: boolean;
  fromGlobalView: boolean;
  parentModelLabel: string;
  stoppingRun: boolean;
  fromSwarmRoster: boolean;
  onSelectScope: (scope: InspectorScope, preferredMode?: InspectorMode) => void;
  onJumpToParent: () => void;
  onPopOutChildThread: () => void;
  onSelectMode: (mode: InspectorMode) => void;
  onSelectRun: (subagentId: string) => void;
  onBackToOverview: () => void;
  onBackToGlobal: () => void;
  onStopActiveRun: () => void;
  onBackToSwarmRoster: () => void;
}

export const SubagentInspectorHeader: React.FC<SubagentInspectorHeaderProps> = ({
  scope,
  threadRunsCount,
  allThreadsTotalCount = 0,
  allThreadsLiveCount = 0,
  allThreadsUnreadCount = 0,
  globalTotalCount,
  globalActiveCount,
  globalReturnScope = 'subagents',
  thread,
  mode,
  hasRuns,
  hasSwarm,
  runs,
  activeRun,
  showingOverview,
  fromGlobalView,
  parentModelLabel,
  stoppingRun,
  fromSwarmRoster,
  onSelectScope,
  onJumpToParent,
  onPopOutChildThread,
  onSelectMode,
  onSelectRun,
  onBackToOverview,
  onBackToGlobal,
  onStopActiveRun,
  onBackToSwarmRoster,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const showBackToOverview =
    scope === 'thread' &&
    mode === 'subagent' &&
    runs.length > 1 &&
    Boolean(activeRun) &&
    !showingOverview &&
    !fromSwarmRoster;

  const isDrilledIn = fromGlobalView || fromSwarmRoster || showBackToOverview;
  const showOpenThreadBtn = Boolean(mode === 'subagent' && activeRun?.childThreadId && !showingOverview);
  const showSwarmSwitch = hasSwarm;

  const activeTitle = activeRun
    ? formatSubagentDisplayTitle(activeRun, locale)
    : t('subagentFallbackTitle');
  const resolvedSubagentModel = activeRun
    ? !activeRun.model || activeRun.model.trim().toLowerCase() === 'inherit'
      ? parentModelLabel
      : formatInspectorModelName(activeRun.model, activeRun.provider, locale)
    : parentModelLabel;
  const branchOrWorkspace = activeRun
    ? activeRun.branchName?.trim() || activeRun.workspaceMode || ''
    : '';
  const parentThreadDisplayTitle = thread?.title || t('untitledThread');
  const settledLabel = activeRun ? settledPrefixLabel(activeRun.status, locale) : '';
  const hasSwarmAvatar = fromSwarmRoster || Boolean(activeRun?.swarmMemberName);

  return (
    <div className="subagent-inspector__header">
      {!isDrilledIn ? (
        <div className="subagent-inspector__scope-row">
          <div
            className={`subagent-inspector__segmented${showSwarmSwitch ? ' subagent-inspector__segmented--with-swarm' : ''}`}
            role="tablist"
            aria-label={t('agentsScopeAria')}
          >
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              className={`subagent-inspector__segment-btn${scope === 'all' ? ' subagent-inspector__segment-btn--active' : ''}`}
              onClick={() => onSelectScope('all')}
            >
              {allThreadsLiveCount > 0 ? (
                <AgentStatusIndicator status="running" size={11} />
              ) : allThreadsUnreadCount > 0 ? (
                <span className="subagent-inspector__scope-unread-dot" aria-hidden="true" />
              ) : null}
              <span>{t('allThreadsScope')}</span>
              {allThreadsTotalCount > 0 && (
                <span className="subagent-inspector__scope-count">{allThreadsTotalCount}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'subagents'}
              className={`subagent-inspector__segment-btn${scope === 'subagents' ? ' subagent-inspector__segment-btn--active' : ''}`}
              onClick={() => onSelectScope('subagents')}
            >
              {globalActiveCount > 0 && (
                <AgentStatusIndicator status="running" size={11} />
              )}
              <span>{t('subagentsScope')}</span>
              {globalTotalCount > 0 && (
                <span className="subagent-inspector__scope-count">{globalTotalCount}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'thread' && (!showSwarmSwitch || (hasRuns && mode === 'subagent'))}
              className={`subagent-inspector__segment-btn${
                scope === 'thread' && (!showSwarmSwitch || (hasRuns && mode === 'subagent'))
                  ? ' subagent-inspector__segment-btn--active'
                  : ''
              }`}
              onClick={() => {
                onSelectScope('thread');
                if (showSwarmSwitch && hasRuns) {
                  onSelectMode('subagent');
                }
              }}
            >
              <span>{t('thisThreadScope')}</span>
              {threadRunsCount > 0 && (
                <span className="subagent-inspector__scope-count">{threadRunsCount}</span>
              )}
            </button>
            {showSwarmSwitch && (
              <button
                type="button"
                role="tab"
                data-testid="agents-scope-swarm"
                aria-selected={scope === 'thread' && mode === 'swarm'}
                className={`subagent-inspector__segment-btn subagent-inspector__segment-btn--swarm${
                  scope === 'thread' && mode === 'swarm' ? ' subagent-inspector__segment-btn--active' : ''
                }`}
                onClick={() => {
                  if (scope !== 'thread') {
                    onSelectScope('thread', 'swarm');
                  } else {
                    onSelectMode('swarm');
                  }
                }}
              >
                <Waypoints size={11} aria-hidden="true" />
                <span>{t('swarmScope')}</span>
              </button>
            )}
          </div>

          {showOpenThreadBtn && (
            <div className="subagent-inspector__top-actions">
              <button
                type="button"
                className="subagent-inspector__popout-btn"
                onClick={onPopOutChildThread}
                aria-label={t('openSubagentThreadAria')}
                title={t('openSubagentThreadTitle')}
              >
                <ExternalLink size={11} aria-hidden="true" />
                <span>{t('openThreadLabel')}</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="subagent-inspector__top-row">
          <div className="subagent-inspector__nav-group">
            {fromGlobalView && (
              <button
                type="button"
                className="subagent-inspector__back-btn"
                aria-label={
                  globalReturnScope === 'all'
                    ? t('backToAllThreadsAria')
                    : t('backToSubagentsAria')
                }
                onClick={onBackToGlobal}
              >
                <ArrowLeft size={12} aria-hidden="true" />
                <span className="sr-only">← </span>
                <span>
                  {globalReturnScope === 'all' ? t('allThreadsScope') : t('subagentsScope')}
                </span>
              </button>
            )}
            {fromSwarmRoster && hasSwarm && (
              <button
                type="button"
                className="subagent-inspector__back-btn"
                aria-label={t('backToSwarmRosterAria')}
                onClick={onBackToSwarmRoster}
              >
                <ArrowLeft size={12} aria-hidden="true" />
                <span className="sr-only">← </span>
                <span>{t('backToSwarmRosterLabel')}</span>
              </button>
            )}
            {showBackToOverview && (
              <button
                type="button"
                className="subagent-inspector__back-btn"
                aria-label={t('backToThreadRunsAria', { count: runs.length })}
                onClick={onBackToOverview}
              >
                <ArrowLeft size={12} aria-hidden="true" />
                <span className="sr-only">← </span>
                <span>{t('threadRunsCountLabel', { count: runs.length })}</span>
              </button>
            )}
            {thread && (
              <button
                type="button"
                className="subagent-inspector__parent-link"
                onClick={onJumpToParent}
                aria-label={t('mainThreadAria', { title: parentThreadDisplayTitle })}
                title={t('focusMainThreadTitle', { title: thread.title || thread.id })}
              >
                <BrandLogo engine={thread.provider} size={11} />
                <span className="subagent-inspector__parent-link-text">
                  {parentThreadDisplayTitle}
                </span>
              </button>
            )}
          </div>

          <div className="subagent-inspector__top-actions">
            {showSwarmSwitch && mode === 'subagent' && (
              <button
                type="button"
                className="subagent-inspector__popout-btn"
                onClick={() => onSelectMode('swarm')}
                title={t('switchToSwarmBoardTitle')}
              >
                <Waypoints size={11} aria-hidden="true" />
                <span>{t('swarmScope')}</span>
              </button>
            )}
            {showOpenThreadBtn && (
              <button
                type="button"
                className="subagent-inspector__popout-btn"
                onClick={onPopOutChildThread}
                aria-label={t('openSubagentThreadAria')}
                title={t('openSubagentThreadTitle')}
              >
                <ExternalLink size={11} aria-hidden="true" />
                <span>{t('openThreadLabel')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {mode === 'subagent' && activeRun && !showingOverview && (
        <div className="subagent-inspector__identity-row">
          <div className="subagent-inspector__meta-title-row">
            <div className="subagent-inspector__identity-main">
              {hasSwarmAvatar && (
                <PackCharacterAvatar
                  name={activeRun.swarmMemberName || activeRun.role}
                  role={activeRun.role}
                  state={activeRun.status}
                  size="md"
                  showArchetypePill
                />
              )}
              {runs.length > 1 ? (
                <SubagentRunSwitcher
                  key={thread?.id ?? activeRun.parentThreadId}
                  runs={runs}
                  activeRun={activeRun}
                  onSelectRun={onSelectRun}
                />
              ) : (
                <div className="subagent-inspector__role">
                  {!hasSwarmAvatar && (
                    <SubagentRoleIcon
                      typeName={activeRun.typeName}
                      role={activeRun.role}
                      status={activeRun.status}
                      variant="badge"
                      size={20}
                    />
                  )}
                  <span className="subagent-inspector__role-title">{activeTitle}</span>
                  {activeRun.typeName &&
                    activeRun.typeName.toLowerCase() !== (activeRun.provider ?? '').toLowerCase() &&
                    activeRun.typeName.toLowerCase() !== activeTitle.toLowerCase() && (
                      <span className="subagent-inspector__type-label">{activeRun.typeName}</span>
                    )}
                </div>
              )}
            </div>

            <div className="subagent-inspector__status-actions">
              {isRunBlocked(activeRun.status) ? (
                <span className="subagent-run-card__live">
                  <AgentStatusIndicator status="waiting" size={13} />
                  <span className="subagent-inspector__status-text subagent-inspector__status-text--waiting">
                    {t('waitingForApproval')}
                  </span>
                </span>
              ) : isRunActive(activeRun.status) ? (
                <span className="subagent-run-card__live" aria-label={t('statusWorking')}>
                  <AgentStatusIndicator status="running" size={13} />
                  <LiveElapsedClock
                    className="subagent-inspector__status-text"
                    running={true}
                    startedAtUnixMs={activeRun.startedAtUnixMs}
                    prefix=""
                    format="clock"
                    idleLabel=""
                  />
                </span>
              ) : (
                <span className="subagent-run-card__settled">
                  <AgentStatusIndicator status={activeRun.status} size={12} />
                  <LiveElapsedClock
                    className="subagent-inspector__status-text"
                    running={false}
                    startedAtUnixMs={activeRun.startedAtUnixMs}
                    completedAtUnixMs={activeRun.completedAtUnixMs ?? activeRun.updatedAtUnixMs ?? null}
                    prefix={`${settledLabel} · `}
                    format="duration"
                    idleLabel={settledLabel}
                  />
                </span>
              )}
              {isRunActive(activeRun.status) && (
                <button
                  type="button"
                  className="subagent-stop-btn"
                  aria-label={t('stopSubagentAria')}
                  disabled={stoppingRun}
                  onClick={onStopActiveRun}
                >
                  <Square size={10} aria-hidden="true" />
                  <span>{t('stopLabel')}</span>
                </button>
              )}
            </div>
          </div>

          <div
            className="subagent-inspector__meta-subtitle"
            title={`${t('hierarchyTitle', { parent: parentModelLabel, subagent: resolvedSubagentModel })}${branchOrWorkspace ? ` · ${branchOrWorkspace}` : ''}`}
          >
            <span
              data-testid="subagent-model-hierarchy"
              aria-label={t('hierarchyAria')}
              className="subagent-inspector__hierarchy-text"
            >
              <BrandLogo engine={thread?.provider} size={11} />
              <span>{t('hierarchyMainLabel', { model: parentModelLabel })}</span>
              <ArrowRight size={11} aria-hidden="true" className="subagent-inspector__hierarchy-arrow" />
              <span className="sr-only"> ➔ </span>
              <BrandLogo engine={activeRun.provider ?? thread?.provider} size={11} />
              <span>{t('hierarchySubagentLabel', { model: resolvedSubagentModel })}</span>
            </span>
            {branchOrWorkspace && (
              <span
                className={`subagent-badge subagent-inspector__workspace-chip${
                  activeRun.branchName || activeRun.workspaceMode === 'branch'
                    ? ' subagent-badge--branch'
                    : ''
                }`}
              >
                <GitBranch size={10} aria-hidden="true" />
                <span>{branchOrWorkspace}</span>
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
