import React, { useMemo } from 'react';
import { Bot } from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { useLayoutOptions } from '../../lib/templates/useSurfaceSlot';
import {
  buildLiveAgentCards,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
  type LiveCardLane,
} from './layoutComposerTypes';

const STATUS_WORD: Record<LiveCardLane, string> = {
  'needs-you': 'ATTENTION',
  working: 'ACTIVE',
  done: 'COMPLETE',
  idle: 'STANDBY',
};

const BAR_WIDTH_CLASS: Record<LiveCardLane, string> = {
  'needs-you': 'lsc-mission-tile__bar-fill--full',
  working: 'lsc-mission-tile__bar-fill--mid',
  done: 'lsc-mission-tile__bar-fill--full',
  idle: 'lsc-mission-tile__bar-fill--low',
};

export const MissionArrayBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
}) => {
  const layoutOptions = useLayoutOptions('mission');
  const compact = layoutOptions['array-density'] === 'compact';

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

  // Exclude the currently focused thread (already in the live feed above) when other threads exist.
  const arrayCards = useMemo(() => {
    const others = allCards.filter((c) => c.threadId !== selectedThreadId);
    return (others.length > 0 ? others : allCards).slice(0, 8);
  }, [allCards, selectedThreadId]);

  const blockedCount = useMemo(
    () => allCards.filter((c) => c.lane === 'needs-you').length,
    [allCards]
  );

  return (
    <section
      aria-label="Distributed Agent Array"
      className={`lsc-mission-array${compact ? ' lsc-mission-array--compact' : ''}`}
      data-testid="layout-band-mission-array"
    >
      <div className="lsc-mission-array__rail">
        <span className="lsc-mission-array__label">02 / DISTRIBUTED AGENT ARRAY</span>
        <span className="lsc-mission-array__meta">
          {allCards.length} AGENTS · {blockedCount} AWAITING OPERATOR · ALL FEEDS LIVE
        </span>
      </div>

      <div className="lsc-mission-array__grid">
        {arrayCards.map((card, idx) => {
          const isSelected = card.threadId === selectedThreadId;
          const indexTag = String(idx + 2).padStart(2, '0');
          return (
            <button
              key={card.id}
              className={`lsc-mission-tile lsc-mission-tile--${card.lane}${
                isSelected ? ' lsc-mission-tile--active' : ''
              }`}
              data-testid={`mission-array-tile-${card.threadId}`}
              onClick={() => onSelectThread(card.threadId)}
              title={`${card.workspaceName} / ${card.title}`}
              type="button"
            >
              <div className="lsc-mission-tile__top">
                <span className="lsc-mission-tile__agent">
                  <Bot size={11} aria-hidden="true" />
                  <span>{card.agentLabel.toUpperCase()}</span>
                </span>
                <span className="lsc-mission-tile__idx">{indexTag}</span>
              </div>
              <div className="lsc-mission-tile__context">
                {card.workspaceName} / {card.title}
              </div>
              <div className="lsc-mission-tile__status">{STATUS_WORD[card.lane]}</div>
              <div className="lsc-mission-tile__bar" aria-hidden="true">
                <span
                  className={`lsc-mission-tile__bar-fill ${BAR_WIDTH_CLASS[card.lane]}`}
                />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
