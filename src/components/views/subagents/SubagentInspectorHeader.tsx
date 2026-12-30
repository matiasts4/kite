import React, { useCallback, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Columns2,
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
import { DrilldownScrollStack } from '../../../lib/subagentIdentity/subagentOrchestrationState';
import { normalizeProviderEngine } from '../../../lib/subagentIdentity/subagentPresentation';
import { resolveSubagentRoleChip } from '../../../lib/subagentIdentity/subagentRoleLabels';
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
  onOpenInSplit?: () => void;
  onSelectMode: (mode: InspectorMode) => void;
  onSelectRun: (subagentId: string) => void;
  onBackToOverview: () => void;
  onBackToGlobal: () => void;
  onStopActiveRun: () => void;
  onBackToSwarmRoster: () => void;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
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
  onOpenInSplit,
  onSelectMode,
  onSelectRun,
  onBackToOverview,
  onBackToGlobal,
  onStopActiveRun,
  onBackToSwarmRoster,
  scrollContainerRef,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const drilldownStackRef = useRef<DrilldownScrollStack | null>(null);
  if (!drilldownStackRef.current) {
    drilldownStackRef.current = new DrilldownScrollStack();
  }
  const prevDrilledInRef = useRef(false);

  const showBackToOverview =
    scope === 'thread' &&
    mode === 'subagent' &&
    runs.length > 1 &&
    Boolean(activeRun) &&
    !showingOverview &&
    !fromSwarmRoster;

  const isDrilledIn = fromGlobalView || fromSwarmRoster || showBackToOverview;
  const drilldownViewId = fromSwarmRoster
    ? 'swarm'
    : fromGlobalView
      ? 'global'
      : 'overview';

  const resolveScrollContainer = useCallback((): HTMLElement | null => {
    if (scrollContainerRef?.current) return scrollContainerRef.current;
    return (
      (headerRef.current?.closest('.subagent-inspector__body, .subagent-inspector') as HTMLElement | null) ??
      null
    );
  }, [scrollContainerRef]);

  const restoreScrollAndFocus = useCallback(
    (scrollTop: number, focusedItemId: string | null) => {
      const apply = () => {
        const container = resolveScrollContainer();
        if (container) {
          container.scrollTop = scrollTop;
        }
        if (focusedItemId && typeof document !== 'undefined') {
          const byData = document.querySelector<HTMLElement>(
            `[data-subagent-id="${focusedItemId.replace(/"/g, '\\"')}"]`,
          );
          const target = byData ?? document.getElementById(focusedItemId);
          target?.focus();
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(apply);
      } else {
        apply();
      }
    },
    [resolveScrollContainer],
  );

  const triggerBackForView = useCallback(
    (viewId: string) => {
      if (viewId === 'swarm') {
        onBackToSwarmRoster();
      } else if (viewId === 'overview') {
        onBackToOverview();
      } else {
        onBackToGlobal();
      }
    },
    [onBackToGlobal, onBackToOverview, onBackToSwarmRoster],
  );

  useEffect(() => {
    const stack = drilldownStackRef.current!;
    if (isDrilledIn && (!prevDrilledInRef.current || stack.isEmpty)) {
      const container = resolveScrollContainer();
      const activeEl =
        typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      const focusedItemId =
        activeEl?.getAttribute('data-subagent-id') ?? (activeEl?.id || null);
      stack.push({
        viewId: drilldownViewId,
        scrollTop: container?.scrollTop ?? 0,
        focusedItemId,
      });
    } else if (!isDrilledIn && prevDrilledInRef.current) {
      stack.clear();
    }
    prevDrilledInRef.current = isDrilledIn;
  }, [drilldownViewId, isDrilledIn, resolveScrollContainer]);

  useEffect(() => {
    if (!isDrilledIn) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.defaultPrevented) return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[role="listbox"], [role="dialog"]'))
      ) {
        return;
      }
      const stack = drilldownStackRef.current;
      if (!stack || stack.isEmpty) return;
      const res = stack.handleEscape();
      if (!res.handled || !res.restored) return;
      ev.preventDefault();
      triggerBackForView(res.restored.viewId);
      restoreScrollAndFocus(res.restored.scrollTop, res.restored.focusedItemId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDrilledIn, restoreScrollAndFocus, triggerBackForView]);

  const handleBackClick = useCallback(
    (fallbackViewId: string) => {
      const popped = drilldownStackRef.current?.pop() ?? null;
      triggerBackForView(popped?.viewId ?? fallbackViewId);
      if (popped) {
        restoreScrollAndFocus(popped.scrollTop, popped.focusedItemId);
      }
    },
    [restoreScrollAndFocus, triggerBackForView],
  );
  const showOpenThreadBtn = Boolean(mode === 'subagent' && activeRun?.childThreadId && !showingOverview);
  const showOpenInSplitBtn = Boolean(onOpenInSplit && mode === 'subagent' && activeRun && !showingOverview);
  const showSwarmSwitch = hasSwarm;

  const activeTitle = activeRun
    ? formatSubagentDisplayTitle(activeRun, locale)
    : t('subagentFallbackTitle');
  const activeRoleChip = activeRun
    ? resolveSubagentRoleChip(activeRun.role, activeTitle, activeRun.typeName, activeRun.provider)
    : null;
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
  const activeRawStatus = (activeRun?.status ?? '').trim().toLowerCase();
  const activePendingApproval =
    activeRawStatus === 'pendingapproval' ||
    activeRawStatus === 'pending_approval' ||
    activeRawStatus === 'waiting_approval' ||
    activeRawStatus === 'waitingapproval' ||
    activeRawStatus === 'awaiting_approval';
  const activePendingInput =
    !activePendingApproval &&
    (activeRawStatus === 'needsinput' ||
      activeRawStatus === 'needs_input' ||
      activeRawStatus === 'waiting_input' ||
      activeRawStatus === 'waitinginput' ||
      activeRawStatus === 'awaiting_input');
  const activeProviderEngine = normalizeProviderEngine(
    activeRun?.provider || thread?.provider || undefined,
    activeRun?.model,
  );
  const leadingHasSubagentProviderLogo =
    !hasSwarmAvatar && activeProviderEngine !== null;

  return (
    <div ref={headerRef} className="subagent-inspector__header">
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

          {(showOpenInSplitBtn || showOpenThreadBtn) && (
            <div className="subagent-inspector__top-actions">
              {showOpenInSplitBtn && (
                <button
                  type="button"
                  className="subagent-inspector__popout-btn subagent-inspector__split-btn"
                  data-testid="subagent-open-in-split-btn"
                  onClick={onOpenInSplit}
                  aria-label={t('openSubagentInSplitAria')}
                  title={t('openSubagentInSplitTitle')}
                >
                  <Columns2 size={11} aria-hidden="true" />
                  <span className="subagent-inspector__action-label">{t('openInSplitLabel')}</span>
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
                  <span className="subagent-inspector__action-label">{t('openThreadLabel')}</span>
                </button>
              )}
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
                onClick={() => handleBackClick('global')}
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
                onClick={() => handleBackClick('swarm')}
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
                onClick={() => handleBackClick('overview')}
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
                {thread.provider ? <BrandLogo engine={thread.provider} size={11} /> : null}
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
                <span className="subagent-inspector__action-label">{t('swarmScope')}</span>
              </button>
            )}
            {showOpenInSplitBtn && (
              <button
                type="button"
                className="subagent-inspector__popout-btn subagent-inspector__split-btn"
                data-testid="subagent-open-in-split-btn"
                onClick={onOpenInSplit}
                aria-label={t('openSubagentInSplitAria')}
                title={t('openSubagentInSplitTitle')}
              >
                <Columns2 size={11} aria-hidden="true" />
                <span className="subagent-inspector__action-label">{t('openInSplitLabel')}</span>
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
                <span className="subagent-inspector__action-label">{t('openThreadLabel')}</span>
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
                      scope="subagent"
                      provider={activeRun.provider || thread?.provider || undefined}
                      model={activeRun.model}
                      typeName={activeRun.typeName}
                      role={activeRun.role}
                      id={activeRun.subagentId}
                      status={activeRun.status}
                      hasPendingApproval={activePendingApproval}
                      hasPendingUserInput={activePendingInput}
                      variant="badge"
                      size={20}
                    />
                  )}
                  <span className="subagent-inspector__role-title">{activeTitle}</span>
                  {activeRoleChip && (
                    <span className="subagent-inspector__type-label" data-testid="subagent-inspector-role-chip">
                      {activeRoleChip}
                    </span>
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
              {thread?.provider ? <BrandLogo engine={thread.provider} size={11} /> : null}
              <span>{t('hierarchyMainLabel', { model: parentModelLabel })}</span>
              <ArrowRight size={11} aria-hidden="true" className="subagent-inspector__hierarchy-arrow" />
              <span className="sr-only"> ➔ </span>
              {!leadingHasSubagentProviderLogo && (activeRun.provider || thread?.provider) && (
                <BrandLogo engine={activeRun.provider || thread?.provider || undefined} size={11} />
              )}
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
