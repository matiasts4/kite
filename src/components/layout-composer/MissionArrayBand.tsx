import React, { useMemo, useState } from 'react';
import { Bot } from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { useLayoutOptions } from '../../lib/templates/useSurfaceSlot';
import {
  buildLiveAgentCards,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
  type LiveCardLane,
} from './layoutComposerTypes';

export interface MissionArrayBandProps extends LayoutBandBaseProps {
  orientation?: 'side' | 'bottom';
}

const STATUS_WORD: Record<LiveCardLane, string> = {
  'needs-you': 'Attention',
  working: 'Active',
  done: 'Complete',
  idle: 'Standby',
};

const BAR_WIDTH_CLASS: Record<LiveCardLane, string> = {
  'needs-you': 'lsc-mission-tile__bar-fill--full',
  working: 'lsc-mission-tile__bar-fill--mid',
  done: 'lsc-mission-tile__bar-fill--full',
  idle: 'lsc-mission-tile__bar-fill--low',
};

export const MissionArrayBand: React.FC<MissionArrayBandProps> = ({
  orientation = 'bottom',
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
}) => {
  const layoutOptions = useLayoutOptions('mission');
  const compact = layoutOptions['array-density'] === 'compact';
  const [filterMode, setFilterMode] = useState<'all' | 'needs-you'>('all');

  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

  const allCards = useMemo(
    () =>
      sortCardsForPriorityCycle(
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
        })
      ),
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

  const arrayCards = useMemo(() => {
    if (orientation === 'side') {
      const filtered =
        filterMode === 'needs-you'
          ? allCards.filter((c) => c.lane === 'needs-you')
          : allCards;
      return filtered.slice(0, 16);
    }
    const others = allCards.filter((c) => c.threadId !== selectedThreadId);
    return (others.length > 0 ? others : allCards).slice(0, 8);
  }, [allCards, selectedThreadId, orientation, filterMode]);

  const blockedCount = useMemo(
    () => allCards.filter((c) => c.lane === 'needs-you').length,
    [allCards]
  );

  return (
    <section
      aria-label="Operations Agent Array"
      className={`lsc-mission-array${orientation === 'side' ? ' lsc-mission-array--side' : ''}${
        compact ? ' lsc-mission-array--compact' : ''
      }`}
      data-orientation={orientation}
      data-testid="layout-band-mission-array"
    >
      <div className="lsc-mission-array__rail">
        <div className="lsc-mission-array__heading">
          <span className="lsc-mission-array__label">Operations Array</span>
          <span className="lsc-mission-array__count">{allCards.length}</span>
        </div>
        {orientation === 'side' ? (
          <div className="lsc-seg" role="group" aria-label="Filter operations array">
            <button
              aria-pressed={filterMode === 'all'}
              className={`lsc-seg__btn${filterMode === 'all' ? ' lsc-seg__btn--active' : ''}`}
              onClick={() => setFilterMode('all')}
              type="button"
            >
              All
            </button>
            <button
              aria-pressed={filterMode === 'needs-you'}
              className={`lsc-seg__btn${filterMode === 'needs-you' ? ' lsc-seg__btn--active' : ''}`}
              onClick={() => setFilterMode('needs-you')}
              type="button"
            >
              Needs you{blockedCount > 0 ? ` (${blockedCount})` : ''}
            </button>
          </div>
        ) : (
          <span className="lsc-mission-array__meta">
            {allCards.length} agents · {blockedCount} needs you
          </span>
        )}
      </div>

      <div className="lsc-mission-array__grid">
        {arrayCards.length === 0 ? (
          <div className="lsc-board__empty">No threads match this filter</div>
        ) : (
          arrayCards.map((card, idx) => {
            const isSelected = card.threadId === selectedThreadId;
            const indexTag = String(idx + 1).padStart(2, '0');
            return (
              <button
                key={card.id}
                className={`lsc-mission-tile lsc-mission-tile--${card.lane}${
                  isSelected ? ' lsc-mission-tile--active' : ''
                }`}
                data-active={isSelected ? 'true' : undefined}
                data-testid={`mission-array-tile-${card.threadId}`}
                onClick={() => onSelectThread(card.threadId)}
                title={`${card.workspaceName} / ${card.title}`}
                type="button"
              >
                <div className="lsc-mission-tile__top">
                  <span className="lsc-mission-tile__idx">{indexTag}</span>
                  <span className="lsc-mission-tile__agent">
                    <Bot size={11} aria-hidden="true" />
                    <span>
                      {card.workspaceName} · {card.agentLabel}
                    </span>
                  </span>
                  <span className="lsc-mission-tile__status">
                    <span className="lsc-mission-tile__dot" aria-hidden="true" />
                    <span>{STATUS_WORD[card.lane]}</span>
                  </span>
                </div>
                <div className="lsc-mission-tile__context">{card.title}</div>
                <div className="lsc-mission-tile__bar" aria-hidden="true">
                  <span
                    className={`lsc-mission-tile__bar-fill ${BAR_WIDTH_CLASS[card.lane]}`}
                  />
                </div>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
};
