import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Columns2,
  LayoutGrid,
  Plus,
  Square,
} from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { setLayoutOption } from '../../lib/templates/layoutPreferences';
import { useEffectiveLayoutStructure, useLayoutOptions } from '../../lib/templates/useSurfaceSlot';
import {
  buildLiveAgentCards,
  openLayoutsSettings,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';
import { formatZenRescueLabel, useZenChromeShortcut } from './ZenBarBand';

export const ZenDotRail: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
  onNewChat,
}) => {
  const layout = useEffectiveLayoutStructure();
  const options = useLayoutOptions('zen');
  const isSplit = layout.stageArrangement === 'split-pair';
  const expandedLabels = options['rail-labels'] === 'expanded';
  const [chromeHidden] = useZenChromeShortcut();
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const isRevealed = isHovered || isFocused;

  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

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
      ).slice(0, 14),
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
        (card) => card.lane === 'needs-you' && card.threadId !== selectedThreadId
      ),
    [orderedCards, selectedThreadId]
  );

  const currentIdx = Math.max(
    0,
    orderedCards.findIndex((c) => c.threadId === selectedThreadId)
  );

  const stepAgent = (delta: -1 | 1) => {
    if (orderedCards.length <= 1) return;
    const nextIdx = (currentIdx + delta + orderedCards.length) % orderedCards.length;
    onSelectThread(orderedCards[nextIdx].threadId);
  };

  const handleToggleSplit = () => {
    setLayoutOption('zen', 'stage-view', isSplit ? 'single' : 'split-pair');
  };

  const restingOpacity = chromeHidden ? 0.08 : 0.28;

  return (
    <aside
      aria-label="Zen thread rail"
      className={`lsc-zen-rail${expandedLabels ? ' lsc-zen-rail--expanded' : ''}`}
      data-chrome-hidden={chromeHidden ? 'true' : 'false'}
      data-hover-reveal="true"
      data-revealed={isRevealed ? 'true' : 'false'}
      data-testid="layout-companion-zen-rail"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsFocused(false);
        }
      }}
      onFocus={() => setIsFocused(true)}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      style={{
        opacity: isRevealed ? 1 : restingOpacity,
        transition: 'opacity 160ms ease',
      }}
    >
      {otherBlocked.length > 0 && (
        <div className="lsc-zen-rail__alert-wrap">
          <button
            aria-label={`${formatZenRescueLabel(otherBlocked.length)} to ${otherBlocked[0].title}`}
            className="lsc-zen-rail__needs"
            data-testid="zen-needs-you-pill"
            onClick={() => onSelectThread(otherBlocked[0].threadId)}
            title={`${formatZenRescueLabel(otherBlocked.length)} (${otherBlocked[0].title})`}
            type="button"
          >
            <AlertTriangle size={12} aria-hidden="true" />
            <span className="lsc-zen-rail__needs-count">
              {expandedLabels ? formatZenRescueLabel(otherBlocked.length) : otherBlocked.length}
            </span>
          </button>
        </div>
      )}

      <div className="lsc-zen-rail__dots" role="tablist" aria-label="Active threads">
        {orderedCards.map((card) => {
          const isActive = card.threadId === selectedThreadId;
          const label = `${card.workspaceName} / ${card.title} (${card.statusLabel})`;
          return (
            <button
              key={card.id}
              aria-label={label}
              aria-selected={isActive}
              className={`lsc-zen-rail__item lsc-zen-rail__item--${card.lane}${
                isActive ? ' lsc-zen-rail__item--active' : ''
              }`}
              data-testid={`zen-rail-dot-${card.id}`}
              onClick={() => onSelectThread(card.threadId)}
              role="tab"
              title={label}
              type="button"
            >
              <span className="lsc-zen-rail__pip" aria-hidden="true" />
              {expandedLabels && (
                <span className="lsc-zen-rail__label">{card.title}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="lsc-zen-rail__footer">
        {onNewChat && (
          <button
            aria-label="New thread"
            className="lsc-zen-rail__ctrl"
            onClick={onNewChat}
            title="New thread"
            type="button"
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        )}
        <button
          aria-label="Previous thread"
          className="lsc-zen-rail__ctrl"
          disabled={orderedCards.length <= 1}
          onClick={() => stepAgent(-1)}
          title="Previous thread"
          type="button"
        >
          <ChevronUp size={14} aria-hidden="true" />
        </button>
        <button
          aria-label="Next thread"
          className="lsc-zen-rail__ctrl"
          disabled={orderedCards.length <= 1}
          onClick={() => stepAgent(1)}
          title="Next thread"
          type="button"
        >
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <button
          aria-label={isSplit ? 'Single view' : 'Split pair'}
          aria-pressed={isSplit}
          className={`lsc-zen-rail__ctrl${isSplit ? ' lsc-zen-rail__ctrl--active' : ''}`}
          onClick={handleToggleSplit}
          title={isSplit ? 'Switch to single focused view' : 'Split pair view'}
          type="button"
        >
          {isSplit ? (
            <Square size={13} aria-hidden="true" />
          ) : (
            <Columns2 size={13} aria-hidden="true" />
          )}
        </button>
        <button
          aria-label="Layouts & Mods"
          className="lsc-zen-rail__ctrl"
          data-testid="layout-open-settings-btn"
          onClick={openLayoutsSettings}
          title="Switch layout or open Layouts & Mods"
          type="button"
        >
          <LayoutGrid size={13} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
};

export const ZenNeedsYouPill: React.FC<LayoutBandBaseProps> = ({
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

  const otherBlocked = useMemo(() => {
    const cards = buildLiveAgentCards({
      workspaces,
      threads,
      agents,
      selectedWorkspaceId,
      liveAsks,
      liveAgents,
      liveThreads,
      gitWorkspaceId: gitSlice.workspaceId,
      gitChangedCount: gitSlice.changedCount,
    });
    return cards.filter((c) => c.lane === 'needs-you' && c.threadId !== selectedThreadId);
  }, [
    workspaces,
    threads,
    agents,
    selectedWorkspaceId,
    selectedThreadId,
    liveAsks,
    liveAgents,
    liveThreads,
    gitSlice.workspaceId,
    gitSlice.changedCount,
  ]);

  if (otherBlocked.length === 0) return null;

  return (
    <button
      aria-label={`${formatZenRescueLabel(otherBlocked.length)} to ${otherBlocked[0].title}`}
      className="lsc-zen-floating-needs"
      data-testid="zen-rescue-pill"
      onClick={() => onSelectThread(otherBlocked[0].threadId)}
      title={`Jump to ${otherBlocked[0].title}`}
      type="button"
    >
      <AlertTriangle size={12} aria-hidden="true" />
      <span>{formatZenRescueLabel(otherBlocked.length)}</span>
    </button>
  );
};
