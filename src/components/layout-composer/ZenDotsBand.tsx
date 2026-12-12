import React, { useMemo, useState } from 'react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  buildLiveAgentCards,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';

export const ZenDotsBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
}) => {
  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const orderedCards = useMemo(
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
      ).slice(0, 24),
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

  const hoveredCard = useMemo(
    () => orderedCards.find((c) => c.threadId === hoveredId) ?? null,
    [orderedCards, hoveredId]
  );

  return (
    <footer
      aria-label="All agents strip"
      className="lsc-zen-dots"
      data-testid="layout-band-zen-dots"
    >
      <div className="lsc-zen-dots__row" role="tablist" aria-label="Switch agent thread">
        {orderedCards.map((card) => {
          const isSelected = card.threadId === selectedThreadId;
          return (
            <button
              key={card.id}
              aria-label={`${card.workspaceName} / ${card.title} (${card.statusLabel})`}
              aria-selected={isSelected}
              className={`lsc-zen-dot lsc-zen-dot--${card.lane}${
                isSelected ? ' lsc-zen-dot--active' : ''
              }`}
              data-testid={`zen-dot-${card.threadId}`}
              onClick={() => onSelectThread(card.threadId)}
              onFocus={() => setHoveredId(card.threadId)}
              onBlur={() => setHoveredId((prev) => (prev === card.threadId ? null : prev))}
              onMouseEnter={() => setHoveredId(card.threadId)}
              onMouseLeave={() => setHoveredId((prev) => (prev === card.threadId ? null : prev))}
              role="tab"
              title={`${card.workspaceName} / ${card.title} · ${card.statusLabel}`}
              type="button"
            >
              <span className="lsc-zen-dot__pip" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {hoveredCard && (
        <span className="lsc-zen-dots__caption" aria-live="polite">
          {hoveredCard.workspaceName} / {hoveredCard.title} · {hoveredCard.statusLabel}
        </span>
      )}
    </footer>
  );
};
