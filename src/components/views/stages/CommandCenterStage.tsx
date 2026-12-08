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
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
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

function formatQuotaToneLabel(tone: CommandCenterQuotaCard['tone'], locale: AppLocale): string {
  switch (tone) {
    case 'low':
      return translate(browserMarketplacePanelsMessages, 'ccToneLow', undefined, locale);
    case 'warn':
      return translate(browserMarketplacePanelsMessages, 'ccToneModerate', undefined, locale);
    default:
      return translate(browserMarketplacePanelsMessages, 'ccToneHealthy', undefined, locale);
  }
}

function formatRelativeTime(timestampMs: number, locale: AppLocale): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const diffMs = Math.max(0, Date.now() - timestampMs);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) {
    return translate(browserMarketplacePanelsMessages, 'ccTimeJustNow', undefined, locale);
  }
  if (minutes < 60) {
    return translate(browserMarketplacePanelsMessages, 'ccTimeMinutesAgo', { count: minutes }, locale);
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return translate(browserMarketplacePanelsMessages, 'ccTimeHoursAgo', { count: hours }, locale);
  }
  const days = Math.floor(hours / 24);
  return translate(browserMarketplacePanelsMessages, 'ccTimeDaysAgo', { count: days }, locale);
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

function pluralizeKey(
  count: number,
  singularKey: BrowserMarketplacePanelsMessageKey,
  pluralKey: BrowserMarketplacePanelsMessageKey,
  locale: AppLocale,
): string {
  return translate(
    browserMarketplacePanelsMessages,
    count === 1 ? singularKey : pluralKey,
    { count },
    locale,
  );
}

interface QuotaRingProps {
  percent: number;
  tone: CommandCenterQuotaCard['tone'];
  providerLabel: string;
}

const QuotaRing: React.FC<QuotaRingProps> = ({ percent, tone, providerLabel }) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped / 100);

  return (
    <div
      className={`cc-quota-ring cc-quota-ring--${tone}`}
      role="img"
      aria-label={t('ccQuotaRingAria', { provider: providerLabel, pct: clamped })}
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
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const blocked = isBlockedStatus(run.status);
  const statusLabel = formatRunStatusLabel(run.status, locale);
  const modelLabel = run.model?.trim() || run.provider?.trim() || null;
  const elapsedLabel = formatElapsed(run.startedAtUnixMs);
  const activityCopy =
    run.latestActivity?.trim() ||
    run.prompt?.trim() ||
    t('ccRunSummaryFallback');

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
          <span className="cc-run-card__role">
            {run.role || run.typeName || t('ccSubagentFallback')}
          </span>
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
            {pluralizeKey(run.stepCount ?? 0, 'ccStepOne', 'ccStepMany', locale)}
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
          {t('ccInspect')}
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
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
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

  const subtitle = `${pluralizeKey(
    activeRunsCount,
    'ccActiveRunOne',
    'ccActiveRunMany',
    locale,
  )} · ${pluralizeKey(workspacesCount, 'ccWorkspaceOne', 'ccWorkspaceMany', locale)} · ${pluralizeKey(
    agentsCount,
    'ccAgentOne',
    'ccAgentMany',
    locale,
  )}`;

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
      const msg = err instanceof Error && err.message ? err.message : t('ccApprovalFailed');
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
      aria-label={t('commonCommandCenter')}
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
                <h1 className="cc-header__title">{t('commonCommandCenter')}</h1>
                {activeRunsCount > 0 ? (
                  <span className="cc-live-badge">
                    <span className="cc-live-badge__dot" aria-hidden="true" />
                    {t('ccLive')}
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
                {t('ccPlansBoard')}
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
              {loadingQuotas ? t('ccRefreshingQuotas') : t('ccRefreshQuotas')}
            </button>

            <button
              type="button"
              className="cc-btn cc-btn--primary"
              onClick={onCloseStage}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              {t('commonBackToWorkspace')}
            </button>
          </div>
        </header>

        <div className="cc-kpi-grid" role="region" aria-label={t('ccKpiRegionAria')}>
          <div className="cc-kpi-card" data-testid="cc-kpi-active-runs">
            <div className="cc-kpi-card__top">
              <span className="cc-kpi-card__label">{t('ccKpiActiveSubagents')}</span>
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
                  ? t('ccKpiCompletedCount', { count: completedRunsCount })
                  : activeRunsCount > 0
                    ? t('ccKpiExecutingNow')
                    : t('ccKpiAllQuiet')}
              </span>
            </div>
          </div>

          <div
            className={`cc-kpi-card${blockedRunsCount > 0 ? ' cc-kpi-card--attention' : ''}`}
            data-testid="cc-kpi-blocked-runs"
          >
            <div className="cc-kpi-card__top">
              <span className="cc-kpi-card__label">{t('ccKpiBlockedAttention')}</span>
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
                {blockedRunsCount > 0 ? t('ccKpiNeedsReview') : t('ccKpiNoBlockers')}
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
              <span className="cc-kpi-card__label">{t('ccKpiConnectedProviders')}</span>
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
                  ? t('ccKpiLowestPct', { pct: lowestQuotaCard.lowestRemainingPct })
                  : t('ccKpiNoQuotaData')}
              </span>
            </div>
          </div>

          <div className="cc-kpi-card" data-testid="cc-kpi-recent-threads">
            <div className="cc-kpi-card__top">
              <span className="cc-kpi-card__label">{t('ccKpiRecentThreads')}</span>
              <span className="cc-kpi-card__icon" aria-hidden="true">
                <MessageSquare size={13} />
              </span>
            </div>
            <div className="cc-kpi-card__value-row">
              <span className="cc-kpi-card__value">{recentThreads.length}</span>
              <span className="cc-kpi-card__meta">
                {threadStats.running > 0
                  ? t('ccKpiThreadsRunningUnread', {
                      running: threadStats.running,
                      unread: threadStats.unread,
                    })
                  : threadStats.unread > 0
                    ? t('ccKpiThreadsUnread', { unread: threadStats.unread })
                    : recentThreads.length > 0
                      ? t('ccKpiThreadsUpToDate')
                      : t('ccKpiThreadsNoActivity')}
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
                  {t('ccLiveRunsHeading')}
                </h2>
              </div>
              <div className="cc-panel__header-meta">
                {blockedRunsCount > 0 ? (
                  <span className="cc-count-pill cc-count-pill--warn">
                    {t('ccBlockedCount', { count: blockedRunsCount })}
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
                  <p className="cc-empty__title">{t('ccRunsEmptyTitle')}</p>
                  <p className="cc-empty__desc">{t('ccRunsEmptyDesc')}</p>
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
                    {t('ccProviderQuotasHeading')}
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
                      {t('commonRetry')}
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
                                {formatQuotaToneLabel(card.tone, locale)}
                              </span>
                            </div>
                            <span className="cc-quota-card__reset">
                              {card.resetLabel
                                ? t('ccResetsIn', { reset: card.resetLabel })
                                : card.windowCount > 0
                                  ? pluralizeKey(
                                      card.windowCount,
                                      'quotasWindowOne',
                                      'quotasWindowMany',
                                      locale,
                                    )
                                  : t('ccQuotaSynced')}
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
                    <p className="cc-empty__title">{t('ccQuotasEmptyTitle')}</p>
                    <p className="cc-empty__desc">{t('ccQuotasEmptyDesc')}</p>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="cc-panel" aria-labelledby="cc-threads-heading">
              <div className="cc-panel__header">
                <div className="cc-panel__title-group">
                  <MessageSquare size={15} className="cc-panel__icon" aria-hidden="true" />
                  <h2 id="cc-threads-heading" className="cc-panel__title">
                    {t('ccRecentThreadsHeading')}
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
                      const timeLabel = formatRelativeTime(thread.updatedAt, locale);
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
                                  {t('ccStatusRunning')}
                                </span>
                              ) : null}
                              {thread.unread ? (
                                <span className="cc-thread-tag cc-thread-tag--unread">
                                  {t('ccStatusUnread')}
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
                    <p className="cc-empty__title">{t('ccThreadsEmptyTitle')}</p>
                    <p className="cc-empty__desc">{t('ccThreadsEmptyDesc')}</p>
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
