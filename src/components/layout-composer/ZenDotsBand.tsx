import React, { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  buildLiveAgentCards,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';
import { formatZenRescueLabel, ZEN_CHROME_HIDDEN_KEY } from './ZenBarBand';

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
  const [isBandHovered, setIsBandHovered] = useState(false);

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

  const hoveredCard = useMemo(
    () => orderedCards.find((c) => c.threadId === hoveredId) ?? null,
    [orderedCards, hoveredId]
  );

  return (
    <footer
      aria-label="All agents strip"
      className="lsc-zen-dots"
      data-chrome-hidden={chromeHidden ? 'true' : 'false'}
      data-testid="layout-band-zen-dots"
      onMouseEnter={() => setIsBandHovered(true)}
      onMouseLeave={() => setIsBandHovered(false)}
      style={{
        opacity: !chromeHidden || isBandHovered || otherBlocked.length > 0 ? 1 : 0.14,
        transition: 'opacity 160ms ease',
      }}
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

      {otherBlocked.length > 0 && (
        <button
          aria-label={`${formatZenRescueLabel(otherBlocked.length)} to ${otherBlocked[0].title}`}
          className="lsc-zen-bar__needs-pill"
          data-testid="zen-rescue-pill"
          onClick={() => onSelectThread(otherBlocked[0].threadId)}
          title={`Jump to ${otherBlocked[0].title}`}
          type="button"
        >
          <AlertTriangle size={11} aria-hidden="true" />
          <span>{formatZenRescueLabel(otherBlocked.length)}</span>
        </button>
      )}

      {hoveredCard && (
        <span className="lsc-zen-dots__caption" aria-live="polite">
          {hoveredCard.workspaceName} / {hoveredCard.title} · {hoveredCard.statusLabel}
        </span>
      )}
    </footer>
  );
};
