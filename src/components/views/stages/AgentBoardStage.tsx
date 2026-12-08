import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Columns,
  FolderGit2,
  MessageSquare,
  Radar,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { AgentProfile, Workspace } from '../../../types';
import type { ChatThreadSummary } from '../../sidebar/types';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { useLayoutOptions } from '../../../lib/templates/useSurfaceSlot';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
import './agent-board-stage.css';

export interface AgentBoardStageProps {
  workspaces: Workspace[];
  threads: ChatThreadSummary[];
  agents: AgentProfile[];
  selectedWorkspaceId: string | null;
  onSelectThread?: (threadId: string) => void;
  onOpenCommandCenter?: () => void;
  onCloseStage: () => void;
}

type BoardLaneId = 'needs-you' | 'working' | 'review' | 'settled';

interface BoardCardModel {
  id: string;
  threadId: string;
  title: string;
  workspaceId: string | null;
  workspaceName: string;
  lane: BoardLaneId;
  agentLabel: string;
  statusLabel: string;
  elapsedLabel: string;
  changedFiles: number;
  contextPct: number | null;
  pendingAsks: Array<{ id: string; title: string; summary: string; kind: string }>;
}

const LANE_META: ReadonlyArray<{
  id: BoardLaneId;
  titleKey: BrowserMarketplacePanelsMessageKey;
  emptyHintKey: BrowserMarketplacePanelsMessageKey;
  tone: 'danger' | 'accent' | 'ok' | 'neutral';
}> = [
  {
    id: 'needs-you',
    titleKey: 'abLaneNeedsYouTitle',
    emptyHintKey: 'abLaneNeedsYouHint',
    tone: 'danger',
  },
  {
    id: 'working',
    titleKey: 'abLaneWorkingTitle',
    emptyHintKey: 'abLaneWorkingHint',
    tone: 'accent',
  },
  {
    id: 'review',
    titleKey: 'abLaneReviewTitle',
    emptyHintKey: 'abLaneReviewHint',
    tone: 'ok',
  },
  {
    id: 'settled',
    titleKey: 'abLaneSettledTitle',
    emptyHintKey: 'abLaneSettledHint',
    tone: 'neutral',
  },
];

function formatRelativeAge(unixMs: number | undefined, locale: AppLocale): string {
  if (!unixMs || unixMs <= 0) {
    return translate(browserMarketplacePanelsMessages, 'abAgeNow', undefined, locale);
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - unixMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export const AgentBoardStage: React.FC<AgentBoardStageProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  onSelectThread,
  onOpenCommandCenter,
  onCloseStage,
}) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const layoutOptions = useLayoutOptions('agent-kanban');
  const compactColumns = layoutOptions.columns === '3-col';

  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

  const [workspaceFilter, setWorkspaceFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);

  const workspaceNameById = useMemo(
    () => new Map(workspaces.map((ws) => [ws.id, ws.displayName || ws.id])),
    [workspaces]
  );

  const liveThreadById = useMemo(
    () => new Map(liveThreads.map((item) => [item.id, item])),
    [liveThreads]
  );

  const asksByThreadId = useMemo(() => {
    const map = new Map<string, Array<{ id: string; title: string; summary: string; kind: string }>>();
    for (const ask of liveAsks) {
      const tid = ask.threadId || '__global__';
      const arr = map.get(tid) ?? [];
      arr.push({ id: ask.id, title: ask.title, summary: ask.summary ?? '', kind: ask.kind });
      map.set(tid, arr);
    }
    return map;
  }, [liveAsks]);

  const liveAgentByThreadId = useMemo(() => {
    const map = new Map<string, { name: string; status: string; tool?: string | null }>();
    for (const a of liveAgents) {
      if (a.threadId) {
        map.set(a.threadId, { name: a.name, status: a.status, tool: a.tool });
      }
    }
    return map;
  }, [liveAgents]);

  const cards = useMemo<BoardCardModel[]>(() => {
    const seen = new Set<string>();
    const built: BoardCardModel[] = [];

    for (const thread of threads) {
      seen.add(thread.id);
      const live = liveThreadById.get(thread.id);
      const liveAgent = liveAgentByThreadId.get(thread.id);
      const pendingAsks = asksByThreadId.get(thread.id) ?? [];
      const wsId = thread.workspaceId ?? null;
      const wsName =
        (wsId && workspaceNameById.get(wsId)) ||
        (selectedWorkspaceId && workspaceNameById.get(selectedWorkspaceId)) ||
        t('commonWorkspace');
      const changedFiles = live?.isActive && wsId === gitSlice.workspaceId ? gitSlice.changedCount : 0;
      const isNeedsYou =
        pendingAsks.length > 0 ||
        Boolean(live?.needsYou) ||
        thread.status === 'waiting' ||
        Boolean(thread.pendingApproval || thread.pendingUserInput) ||
        liveAgent?.status === 'needs-you' ||
        liveAgent?.status === 'error';
      const isWorking =
        thread.status === 'running' ||
        Boolean(live?.isActive && liveAgent?.status === 'running') ||
        liveAgent?.status === 'running';

      let lane: BoardLaneId = 'settled';
      if (isNeedsYou) lane = 'needs-you';
      else if (isWorking) lane = 'working';
      else if (changedFiles > 0) lane = 'review';

      const fallbackAgent = agents[0]?.name ?? t('abAgentFallback');
      const pendingCount = pendingAsks.length || 1;
      built.push({
        id: thread.id,
        threadId: thread.id,
        title: thread.title?.trim() || t('abUntitledThread'),
        workspaceId: wsId,
        workspaceName: wsName,
        lane,
        agentLabel: liveAgent?.name || thread.subagentRole || thread.provider || fallbackAgent,
        statusLabel:
          liveAgent?.tool
            ? liveAgent.tool
            : isNeedsYou
              ? t(pendingCount === 1 ? 'abStatusPendingOne' : 'abStatusPendingMany', {
                  count: pendingCount,
                })
              : isWorking
                ? t('abStatusRunning')
                : changedFiles > 0
                  ? t(changedFiles === 1 ? 'abStatusChangesOne' : 'abStatusChangesMany', {
                      count: changedFiles,
                    })
                  : t('abStatusReady'),
        elapsedLabel: formatRelativeAge(thread.updatedAtUnixMs, locale),
        changedFiles,
        contextPct: typeof live?.contextPct === 'number' ? Math.round(live.contextPct) : null,
        pendingAsks,
      });
    }

    // Include synthetic live threads from ModHostContext when thread list is still hydrating
    for (const lt of liveThreads) {
      if (seen.has(lt.id)) continue;
      const pendingAsks = asksByThreadId.get(lt.id) ?? [];
      const liveAgent = liveAgentByThreadId.get(lt.id);
      const lane: BoardLaneId =
        pendingAsks.length > 0 || lt.needsYou
          ? 'needs-you'
          : liveAgent?.status === 'running' || lt.isActive
            ? 'working'
            : 'settled';
      built.push({
        id: lt.id,
        threadId: lt.id,
        title: lt.title,
        workspaceId: selectedWorkspaceId,
        workspaceName:
          (selectedWorkspaceId && workspaceNameById.get(selectedWorkspaceId)) ||
          t('commonWorkspace'),
        lane,
        agentLabel: liveAgent?.name || t('abAgentGeneric'),
        statusLabel: lt.needsYou
          ? t('abStatusNeedsAttention')
          : lt.isActive
            ? t('abStatusRunning')
            : t('abStatusReady'),
        elapsedLabel: t('abAgeNow'),
        changedFiles: 0,
        contextPct: typeof lt.contextPct === 'number' ? Math.round(lt.contextPct) : null,
        pendingAsks,
      });
    }

    return built;
  }, [threads, liveThreads, liveThreadById, liveAgentByThreadId, asksByThreadId, workspaceNameById, selectedWorkspaceId, agents, gitSlice.workspaceId, gitSlice.changedCount, locale, t]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleCards = useMemo(
    () =>
      cards.filter((card) => {
        if (workspaceFilter !== 'all' && card.workspaceId !== workspaceFilter) return false;
        if (!normalizedQuery) return true;
        return `${card.title} ${card.workspaceName} ${card.agentLabel} ${card.statusLabel}`
          .toLowerCase()
          .includes(normalizedQuery);
      }),
    [cards, workspaceFilter, normalizedQuery]
  );

  const activeLanes = useMemo(
    () => (compactColumns ? LANE_META.filter((l) => l.id !== 'settled') : LANE_META),
    [compactColumns]
  );

  const cardsByLane = useMemo(() => {
    const grouped: Record<BoardLaneId, BoardCardModel[]> = {
      'needs-you': [],
      working: [],
      review: [],
      settled: [],
    };
    for (const card of visibleCards) {
      if (compactColumns && card.lane === 'settled') {
        grouped.review.push(card);
      } else {
        grouped[card.lane].push(card);
      }
    }
    return grouped;
  }, [visibleCards, compactColumns]);

  const selectedCard = useMemo(
    () => visibleCards.find((c) => c.id === selectedCardId) ?? null,
    [visibleCards, selectedCardId]
  );

  const handleOpenThread = (threadId: string) => {
    if (onSelectThread) {
      onSelectThread(threadId);
    } else {
      dispatchModIntent({ type: 'thread.focus', threadId }, { explicitUserGesture: true });
    }
    onCloseStage();
  };

  const handleResolveAsk = (askId: string, threadId: string, decision: 'approve' | 'deny') => {
    dispatchModIntent(
      { type: 'approval.resolve', approvalId: askId, decision, threadId },
      { explicitUserGesture: true, sourceModId: 'agent-board-stage' }
    );
  };

  return (
    <section
      aria-label={t('abAria')}
      className="ab-stage"
      data-columns={compactColumns ? '3' : '4'}
      data-testid="agent-board-stage"
    >
      <header className="ab-header">
        <div className="ab-header__left">
          <div className="ab-header__icon">
            <Columns aria-hidden="true" size={16} />
          </div>
          <div className="ab-header__titles">
            <div className="ab-header__title-row">
              <h1 className="ab-header__title">{t('abTitle')}</h1>
              <span className="ab-pill ab-pill--danger">
                <AlertTriangle aria-hidden="true" size={11} />
                <span>{t('abAttentionCount', { count: cardsByLane['needs-you'].length })}</span>
              </span>
              <span className="ab-pill ab-pill--accent">
                <Activity aria-hidden="true" size={11} />
                <span>{t('abActiveCount', { count: cardsByLane.working.length })}</span>
              </span>
            </div>
            <p className="ab-header__sub">{t('abSubtitle')}</p>
          </div>
        </div>

        <div className="ab-header__actions">
          <label className="ab-search">
            <Search aria-hidden="true" size={13} />
            <input
              aria-label={t('abSearchAria')}
              className="ab-search__input"
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('abSearchPlaceholder')}
              type="search"
              value={query}
            />
          </label>
          {onOpenCommandCenter && (
            <button
              className="secondary-button ab-btn"
              onClick={onOpenCommandCenter}
              type="button"
            >
              <Radar aria-hidden="true" size={13} />
              <span>{t('commonCommandCenter')}</span>
            </button>
          )}
          <button
            className="secondary-button ab-btn"
            data-testid="agent-board-close"
            onClick={onCloseStage}
            type="button"
          >
            <ArrowLeft aria-hidden="true" size={13} />
            <span>{t('abBackToThreads')}</span>
          </button>
        </div>
      </header>

      {workspaces.length > 1 && (
        <div className="ab-ws-bar" role="group" aria-label={t('abWorkspaceFilterAria')}>
          <button
            aria-pressed={workspaceFilter === 'all'}
            className={`ab-chip${workspaceFilter === 'all' ? ' ab-chip--active' : ''}`}
            onClick={() => setWorkspaceFilter('all')}
            type="button"
          >
            {t('abWorkspaceAllCount', { count: cards.length })}
          </button>
          {workspaces.slice(0, 6).map((ws) => (
            <button
              key={ws.id}
              aria-pressed={workspaceFilter === ws.id}
              className={`ab-chip${workspaceFilter === ws.id ? ' ab-chip--active' : ''}`}
              onClick={() => setWorkspaceFilter(ws.id)}
              type="button"
            >
              <FolderGit2 aria-hidden="true" size={11} />
              <span>{ws.displayName}</span>
            </button>
          ))}
        </div>
      )}

      <div className={`ab-workspace${selectedCard ? ' ab-workspace--with-inspector' : ''}`}>
        <div className="ab-lanes" data-testid="agent-board-lanes">
          {activeLanes.map((lane) => {
            const laneCards = cardsByLane[lane.id];
            return (
              <div
                key={lane.id}
                className={`ab-lane ab-lane--${lane.tone}`}
                data-testid={`agent-board-lane-${lane.id}`}
              >
                <div className="ab-lane__head">
                  <span className="ab-lane__dot" aria-hidden="true" />
                  <h2 className="ab-lane__title">{t(lane.titleKey)}</h2>
                  <span className="ab-lane__count">{laneCards.length}</span>
                </div>

                <div className="ab-lane__list">
                  {laneCards.length === 0 ? (
                    <div className="ab-lane__empty">
                      <Sparkles aria-hidden="true" size={14} />
                      <span>{t(lane.emptyHintKey)}</span>
                    </div>
                  ) : (
                    laneCards.map((card) => {
                      const isSelected = selectedCard?.id === card.id;
                      return (
                        <article
                          key={card.id}
                          className={`ab-card ab-card--${lane.tone}${isSelected ? ' ab-card--selected' : ''}`}
                          data-testid={`agent-board-card-${card.id}`}
                        >
                          <button
                            className="ab-card__body"
                            onClick={() => setSelectedCardId(isSelected ? null : card.id)}
                            type="button"
                          >
                            <div className="ab-card__top">
                              <span className="ab-card__ws">{card.workspaceName}</span>
                              <span className="ab-card__age">
                                <Clock aria-hidden="true" size={10} />
                                {card.elapsedLabel}
                              </span>
                            </div>
                            <h3 className="ab-card__title">{card.title}</h3>
                            <div className="ab-card__meta">
                              <span className="ab-card__agent">
                                <Bot aria-hidden="true" size={11} />
                                <span>{card.agentLabel}</span>
                              </span>
                              <span className="ab-card__status">{card.statusLabel}</span>
                            </div>
                            {(card.changedFiles > 0 || card.contextPct !== null) && (
                              <div className="ab-card__badges">
                                {card.changedFiles > 0 && (
                                  <span className="ab-micro-badge">
                                    {t(card.changedFiles === 1 ? 'abFilesOne' : 'abFilesMany', {
                                      count: card.changedFiles,
                                    })}
                                  </span>
                                )}
                                {card.contextPct !== null && (
                                  <span className="ab-micro-badge">
                                    {t('abCtxPct', { pct: card.contextPct })}
                                  </span>
                                )}
                              </div>
                            )}
                          </button>

                          <div className="ab-card__foot">
                            <button
                              className="ab-card__open"
                              onClick={() => handleOpenThread(card.threadId)}
                              type="button"
                            >
                              <MessageSquare aria-hidden="true" size={11} />
                              <span>{t('commonOpenThread')}</span>
                              <ArrowUpRight aria-hidden="true" size={11} />
                            </button>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {selectedCard && (
          <aside className="ab-inspector" data-testid="agent-board-inspector">
            <div className="ab-inspector__head">
              <div className="ab-inspector__titles">
                <span className="ab-inspector__ws">{selectedCard.workspaceName}</span>
                <h2 className="ab-inspector__title">{selectedCard.title}</h2>
              </div>
              <button
                aria-label={t('abInspectorCloseAria')}
                className="ab-inspector__close"
                onClick={() => setSelectedCardId(null)}
                type="button"
              >
                <X size={14} />
              </button>
            </div>

            <div className="ab-inspector__body">
              <div className="ab-inspector__stat-grid">
                <div className="ab-inspector__stat">
                  <span className="ab-inspector__stat-label">{t('abInspectorAgentLabel')}</span>
                  <span className="ab-inspector__stat-val">{selectedCard.agentLabel}</span>
                </div>
                <div className="ab-inspector__stat">
                  <span className="ab-inspector__stat-label">{t('abInspectorStatusLabel')}</span>
                  <span className="ab-inspector__stat-val">{selectedCard.statusLabel}</span>
                </div>
              </div>

              {selectedCard.pendingAsks.length > 0 ? (
                <div className="ab-inspector__asks">
                  <h3 className="ab-inspector__section-title">
                    {t('abInspectorPendingRequests')}
                  </h3>
                  {selectedCard.pendingAsks.map((ask) => (
                    <div key={ask.id} className="ab-ask-card">
                      <span className="ab-ask-card__title">{ask.title}</span>
                      <p className="ab-ask-card__summary">{ask.summary}</p>
                      {ask.kind === 'approval' && (
                        <div className="ab-ask-card__actions">
                          <button
                            className="ab-ask-btn ab-ask-btn--approve"
                            onClick={() => handleResolveAsk(ask.id, selectedCard.threadId, 'approve')}
                            type="button"
                          >
                            <Check size={12} /> {t('commonApprove')}
                          </button>
                          <button
                            className="ab-ask-btn ab-ask-btn--deny"
                            onClick={() => handleResolveAsk(ask.id, selectedCard.threadId, 'deny')}
                            type="button"
                          >
                            <X size={12} /> {t('commonDeny')}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="ab-inspector__clean">
                  <CheckCircle2 aria-hidden="true" size={16} />
                  <span>{t('abInspectorNoBlockers')}</span>
                </div>
              )}
            </div>

            <footer className="ab-inspector__foot">
              <button
                className="primary-button ab-btn"
                onClick={() => handleOpenThread(selectedCard.threadId)}
                type="button"
              >
                <MessageSquare aria-hidden="true" size={13} />
                <span>{t('abInspectorOpenFullThread')}</span>
              </button>
            </footer>
          </aside>
        )}
      </div>
    </section>
  );
};
