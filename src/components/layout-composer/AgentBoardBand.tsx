import React, { useMemo, useState } from 'react';
import {
  Bot,
  Check,
  Clock,
  Columns,
  LayoutGrid,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { useLayoutOptions } from '../../lib/templates/useSurfaceSlot';
import {
  buildLiveAgentCards,
  openLayoutsSettings,
  type LayoutBandBaseProps,
  type LiveAgentCard,
  type LiveCardLane,
} from './layoutComposerTypes';

interface LaneMeta {
  id: LiveCardLane;
  title: string;
  emptyHint: string;
  tone: 'danger' | 'accent' | 'ok' | 'neutral';
}

const BOARD_LANES: readonly LaneMeta[] = [
  { id: 'needs-you', title: 'Needs you', emptyHint: 'No blockers', tone: 'danger' },
  { id: 'working', title: 'Working', emptyHint: 'None running', tone: 'accent' },
  { id: 'done', title: 'Done', emptyHint: 'All reviewed', tone: 'ok' },
  { id: 'idle', title: 'Idle', emptyHint: 'No idle threads', tone: 'neutral' },
];

export interface AgentBoardBandProps extends LayoutBandBaseProps {
  orientation?: 'side' | 'top';
}

export const AgentBoardBand: React.FC<AgentBoardBandProps> = ({
  orientation = 'top',
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
  onNewChat,
}) => {
  const layoutOptions = useLayoutOptions('board');
  const compactColumns = layoutOptions.columns === '3-col';
  const sideLanesMode = orientation === 'side' && layoutOptions['board-density'] === 'lanes';

  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

  const [workspaceFilter, setWorkspaceFilter] = useState<string>('all');
  const [query, setQuery] = useState('');

  const cards = useMemo(
    () =>
      buildLiveAgentCards({
        workspaces,
        threads,
        agents,
        selectedWorkspaceId,
        liveAsks,
        liveAgents,
        liveThreads,
        gitWorkspaceId: gitSlice.workspaceId,
        gitChangedCount: gitSlice.changedCount,
      }),
    [
      workspaces,
      threads,
      agents,
      selectedWorkspaceId,
      liveAsks,
      liveAgents,
      liveThreads,
      gitSlice.workspaceId,
      gitSlice.changedCount,
    ]
  );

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
    () =>
      orientation === 'top' && compactColumns
        ? BOARD_LANES.filter((l) => l.id !== 'idle')
        : BOARD_LANES,
    [orientation, compactColumns]
  );

  const cardsByLane = useMemo(() => {
    const grouped: Record<LiveCardLane, LiveAgentCard[]> = {
      'needs-you': [],
      working: [],
      done: [],
      idle: [],
    };
    for (const card of visibleCards) {
      if (orientation === 'top' && compactColumns && card.lane === 'idle') {
        grouped.done.push(card);
      } else {
        grouped[card.lane].push(card);
      }
    }
    return grouped;
  }, [visibleCards, orientation, compactColumns]);

  const handleResolveAsk = (
    event: React.MouseEvent,
    askId: string,
    threadId: string,
    decision: 'approve' | 'deny'
  ) => {
    event.stopPropagation();
    dispatchModIntent(
      { type: 'approval.resolve', approvalId: askId, decision, threadId },
      { explicitUserGesture: true, sourceModId: 'layout-agent-board' }
    );
  };

  const renderLaneSection = (lane: LaneMeta) => {
    const laneCards = cardsByLane[lane.id];
    return (
      <div
        key={lane.id}
        className={`lsc-board__col lsc-board__col--${lane.tone}`}
        data-testid={`layout-board-col-${lane.id}`}
      >
        <div className="lsc-board__col-head">
          <span className="lsc-board__col-dot" aria-hidden="true" />
          <span className="lsc-board__col-title">{lane.title}</span>
          <span className="lsc-board__col-count">{laneCards.length}</span>
        </div>

        <div className="lsc-board__col-list">
          {laneCards.length === 0 ? (
            <div className="lsc-board__empty">
              <Sparkles size={12} aria-hidden="true" />
              <span>{lane.emptyHint}</span>
            </div>
          ) : (
            laneCards.map((card) => {
              const isSelected = selectedThreadId === card.threadId;
              const firstApproval = card.pendingAsks.find((a) => a.kind === 'approval');
              return (
                <div
                  key={card.id}
                  className={`lsc-board__card lsc-board__card--${lane.tone}${
                    isSelected ? ' lsc-board__card--active' : ''
                  }`}
                  data-active={isSelected ? 'true' : undefined}
                  data-testid={`layout-board-card-${card.threadId}`}
                  onClick={() => onSelectThread(card.threadId)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectThread(card.threadId);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <div className="lsc-board__card-top">
                    <span className="lsc-board__card-ws">{card.workspaceName}</span>
                    <span className="lsc-board__card-age">
                      <Clock size={10} aria-hidden="true" />
                      <span>{card.ageLabel}</span>
                    </span>
                  </div>
                  <div className="lsc-board__card-title" title={card.title}>
                    {card.title}
                  </div>
                  <div className="lsc-board__card-foot">
                    <span className="lsc-board__card-agent">
                      <Bot size={11} aria-hidden="true" />
                      <span>{card.agentLabel}</span>
                    </span>
                    {firstApproval ? (
                      <div className="lsc-board__ask-btns">
                        <button
                          aria-label={`Approve ${card.title}`}
                          className="lsc-micro-btn lsc-micro-btn--ok"
                          onClick={(e) =>
                            handleResolveAsk(e, firstApproval.id, card.threadId, 'approve')
                          }
                          type="button"
                        >
                          <Check size={11} />
                        </button>
                        <button
                          aria-label={`Deny ${card.title}`}
                          className="lsc-micro-btn lsc-micro-btn--danger"
                          onClick={(e) =>
                            handleResolveAsk(e, firstApproval.id, card.threadId, 'deny')
                          }
                          type="button"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ) : (
                      <span className="lsc-board__card-status">{card.statusLabel}</span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    );
  };

  const needsYouCount = cardsByLane['needs-you'].length;
  const workingCount = cardsByLane.working.length;

  return (
    <section
      aria-label="Agent Board"
      className={`lsc-board${orientation === 'side' ? ' lsc-board--side' : ''}${
        sideLanesMode ? ' lsc-board--lanes' : ''
      }`}
      data-columns={
        orientation === 'side'
          ? sideLanesMode
            ? '1'
            : '2'
          : compactColumns
            ? '3'
            : '4'
      }
      data-orientation={orientation}
      data-testid="layout-band-agent-board"
    >
      <header className="lsc-board__bar">
        <div className="lsc-board__identity">
          <Columns size={13} className="lsc-board__icon" aria-hidden="true" />
          <span className="lsc-board__title">Agent Board</span>
          <span className="lsc-board__summary">
            {workingCount} active
            {needsYouCount > 0 && (
              <>
                {' · '}
                <span className="lsc-board__summary-alert">{needsYouCount} needs you</span>
              </>
            )}
          </span>

          {orientation === 'top' && workspaces.length > 1 && (
            <div className="lsc-board__ws-chips" role="group" aria-label="Filter by workspace">
              <button
                aria-pressed={workspaceFilter === 'all'}
                className={`lsc-chip${workspaceFilter === 'all' ? ' lsc-chip--active' : ''}`}
                onClick={() => setWorkspaceFilter('all')}
                type="button"
              >
                All ({cards.length})
              </button>
              {workspaces.slice(0, 4).map((ws) => (
                <button
                  key={ws.id}
                  aria-pressed={workspaceFilter === ws.id}
                  className={`lsc-chip${workspaceFilter === ws.id ? ' lsc-chip--active' : ''}`}
                  onClick={() => setWorkspaceFilter(ws.id)}
                  type="button"
                >
                  {ws.displayName}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lsc-board__actions">
          {orientation === 'top' && (
            <label className="lsc-search">
              <Search size={12} aria-hidden="true" />
              <input
                aria-label="Filter agent cards"
                className="lsc-search__input"
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter agents..."
                type="search"
                value={query}
              />
            </label>
          )}
          {onNewChat && (
            <button
              className="lsc-action-btn"
              onClick={onNewChat}
              title="New thread"
              type="button"
            >
              <Plus size={12} aria-hidden="true" />
              <span>New</span>
            </button>
          )}
          <button
            aria-label="Layouts & Mods"
            className="lsc-icon-btn"
            data-testid="layout-open-settings-btn"
            onClick={openLayoutsSettings}
            title="Switch layout or open Layouts & Mods"
            type="button"
          >
            <LayoutGrid size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      {orientation === 'side' && (
        <div className="lsc-board__toolbar">
          <label className="lsc-search lsc-search--full">
            <Search size={12} aria-hidden="true" />
            <input
              aria-label="Filter agent cards"
              className="lsc-search__input"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter agents..."
              type="search"
              value={query}
            />
          </label>
          {workspaces.length > 1 && (
            <div className="lsc-board__ws-row" role="group" aria-label="Filter by workspace">
              <button
                aria-pressed={workspaceFilter === 'all'}
                className={`lsc-chip${workspaceFilter === 'all' ? ' lsc-chip--active' : ''}`}
                onClick={() => setWorkspaceFilter('all')}
                type="button"
              >
                All
              </button>
              {workspaces.slice(0, 5).map((ws) => (
                <button
                  key={ws.id}
                  aria-pressed={workspaceFilter === ws.id}
                  className={`lsc-chip${workspaceFilter === ws.id ? ' lsc-chip--active' : ''}`}
                  onClick={() => setWorkspaceFilter(ws.id)}
                  type="button"
                >
                  {ws.displayName}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {orientation === 'side' && !sideLanesMode ? (
        <div
          className="lsc-board__columns lsc-board__columns--side-2col"
          data-testid="layout-board-columns"
        >
          <div className="lsc-board__stack">
            {renderLaneSection(BOARD_LANES[0])}
            {renderLaneSection(BOARD_LANES[1])}
          </div>
          <div className="lsc-board__stack">
            {renderLaneSection(BOARD_LANES[2])}
            {renderLaneSection(BOARD_LANES[3])}
          </div>
        </div>
      ) : (
        <div
          className={`lsc-board__columns${sideLanesMode ? ' lsc-board__columns--side-lanes' : ''}`}
          data-testid="layout-board-columns"
        >
          {activeLanes.map(renderLaneSection)}
        </div>
      )}
    </section>
  );
};
