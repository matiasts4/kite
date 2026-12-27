import React, { useMemo, useState } from 'react';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  buildLiveAgentCards,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';
import { formatZenRescueLabel, ZEN_CHROME_HIDDEN_KEY } from './ZenBarBand';
import './zen-canvas.css';

export const ZenDotsBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
}) => {
  const [chromeHidden] = useExtensionSharedState<boolean>(ZEN_CHROME_HIDDEN_KEY, false);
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

  const otherBlocked = useMemo(
    () =>
      orderedCards.filter(
        (c) => c.lane === 'needs-you' && c.threadId !== selectedThreadId
      ),
    [orderedCards, selectedThreadId]
  );

  const activeIndex = orderedCards.findIndex((c) => c.threadId === selectedThreadId);
  const currentPos = orderedCards.length === 0 ? 0 : activeIndex >= 0 ? activeIndex + 1 : 1;
  const activeCard =
    (activeIndex >= 0 ? orderedCards[activeIndex] : orderedCards[0]) ?? null;

  const captionCard = useMemo(
    () => (hoveredId ? orderedCards.find((c) => c.threadId === hoveredId) ?? activeCard : activeCard),
    [orderedCards, hoveredId, activeCard]
  );

  return (
    <footer
      aria-label="All agents strip"
      className="zen-dots-band"
      data-chrome-hidden={chromeHidden ? 'true' : 'false'}
      data-has-needs={otherBlocked.length > 0 ? 'true' : 'false'}
      data-testid="layout-band-zen-dots"
    >
      <div className="zen-dots__capsule">
        <div className="zen-dots__row" role="tablist" aria-label="Switch agent thread">
          {orderedCards.map((card) => {
            const isSelected = card.threadId === selectedThreadId;
            return (
              <button
                key={card.id}
                aria-label={`${card.workspaceName} / ${card.title} (${card.statusLabel})`}
                aria-selected={isSelected}
                className="zen-dots__btn"
                data-testid={`zen-dot-${card.threadId}`}
                onBlur={() => setHoveredId((prev) => (prev === card.threadId ? null : prev))}
                onClick={() => onSelectThread(card.threadId)}
                onFocus={() => setHoveredId(card.threadId)}
                onMouseEnter={() => setHoveredId(card.threadId)}
                onMouseLeave={() => setHoveredId((prev) => (prev === card.threadId ? null : prev))}
                role="tab"
                title={`${card.workspaceName} / ${card.title} · ${card.statusLabel}`}
                type="button"
              >
                <span
                  className={`zen-pip zen-pip--${card.lane}${isSelected ? ' zen-pip--active' : ''}`}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>

        {orderedCards.length > 0 && (
          <>
            <span className="zen-dots__divider" aria-hidden="true" />
            <div className="zen-dots__meta">
              <span className="zen-dots__counter" data-testid="zen-dots-counter">
                {currentPos} / {orderedCards.length}
              </span>
              {captionCard && (
                <span className="zen-dots__caption" aria-live="polite">
                  {captionCard.title}
                </span>
              )}
            </div>
          </>
        )}

        {otherBlocked.length > 0 && (
          <button
            aria-label={`${formatZenRescueLabel(otherBlocked.length)} to ${otherBlocked[0].title}`}
            className="zen-rescue-pill zen-dots__rescue"
            data-testid="zen-rescue-pill"
            onClick={() => onSelectThread(otherBlocked[0].threadId)}
            title={`Jump to ${otherBlocked[0].title}`}
            type="button"
          >
            <span className="zen-rescue-pill__dot" aria-hidden="true" />
            <span className="zen-rescue-pill__label">
              {formatZenRescueLabel(otherBlocked.length)}
            </span>
          </button>
        )}
      </div>
    </footer>
  );
};
