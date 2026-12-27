import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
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
  type LiveAgentCard,
} from './layoutComposerTypes';
import { formatZenRescueLabel, useZenChromeShortcut } from './ZenBarBand';
import './zen-canvas.css';

interface RailTooltipState {
  card: LiveAgentCard;
  left: number;
  top: number;
}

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
  const [tooltip, setTooltip] = useState<RailTooltipState | null>(null);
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

  useEffect(() => {
    if (!tooltip) return;
    const clear = () => setTooltip(null);
    window.addEventListener('resize', clear);
    window.addEventListener('scroll', clear, true);
    return () => {
      window.removeEventListener('resize', clear);
      window.removeEventListener('scroll', clear, true);
    };
  }, [tooltip]);

  const stepAgent = (delta: -1 | 1) => {
    if (orderedCards.length <= 1) return;
    const nextIdx = (currentIdx + delta + orderedCards.length) % orderedCards.length;
    onSelectThread(orderedCards[nextIdx].threadId);
  };

  const handleToggleSplit = () => {
    setLayoutOption('zen', 'stage-view', isSplit ? 'single' : 'split-pair');
  };

  const showTooltip = (target: HTMLElement, card: LiveAgentCard) => {
    if (expandedLabels) return;
    const rect = target.getBoundingClientRect();
    setTooltip({
      card,
      left: rect.right + 10,
      top: rect.top + rect.height / 2,
    });
  };

  const hideTooltip = (cardId: string) => {
    setTooltip((prev) => (prev && prev.card.id === cardId ? null : prev));
  };

  return (
    <aside
      aria-label="Zen thread rail"
      className={`zen-rail${expandedLabels ? ' zen-rail--expanded' : ''}`}
      data-chrome-hidden={chromeHidden ? 'true' : 'false'}
      data-hover-reveal="true"
      data-revealed={isRevealed ? 'true' : 'false'}
      data-testid="layout-companion-zen-rail"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsFocused(false);
          setTooltip(null);
        }
      }}
      onFocus={() => setIsFocused(true)}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => {
        setIsHovered(false);
        setTooltip(null);
      }}
    >
      {otherBlocked.length > 0 && (
        <div className="zen-rail__alert-wrap">
          <button
            aria-label={`${formatZenRescueLabel(otherBlocked.length)} to ${otherBlocked[0].title}`}
            className="zen-rail__needs"
            data-testid="zen-needs-you-pill"
            onClick={() => onSelectThread(otherBlocked[0].threadId)}
            title={`${formatZenRescueLabel(otherBlocked.length)} (${otherBlocked[0].title})`}
            type="button"
          >
            <span className="zen-rail__needs-dot" aria-hidden="true" />
            <span>
              {expandedLabels ? formatZenRescueLabel(otherBlocked.length) : otherBlocked.length}
            </span>
          </button>
        </div>
      )}

      <div className="zen-rail__dots" role="tablist" aria-label="Active threads">
        {orderedCards.map((card) => {
          const isActive = card.threadId === selectedThreadId;
          const label = `${card.workspaceName} / ${card.title} (${card.statusLabel})`;
          return (
            <button
              key={card.id}
              aria-label={label}
              aria-selected={isActive}
              className={`zen-rail__item${isActive ? ' zen-rail__item--active' : ''}`}
              data-testid={`zen-rail-dot-${card.id}`}
              onBlur={() => hideTooltip(card.id)}
              onClick={() => onSelectThread(card.threadId)}
              onFocus={(e) => showTooltip(e.currentTarget, card)}
              onMouseEnter={(e) => showTooltip(e.currentTarget, card)}
              onMouseLeave={() => hideTooltip(card.id)}
              role="tab"
              type="button"
            >
              <span
                className={`zen-pip zen-pip--${card.lane}${isActive ? ' zen-pip--active' : ''}`}
                aria-hidden="true"
              />
              {expandedLabels && <span className="zen-rail__label">{card.title}</span>}
            </button>
          );
        })}
      </div>

      <div className="zen-rail__footer">
        {onNewChat && (
          <button
            aria-label="New thread"
            className="zen-rail__ctrl"
            onClick={onNewChat}
            title="New thread"
            type="button"
          >
            <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
        <button
          aria-label="Previous thread"
          className="zen-rail__ctrl"
          disabled={orderedCards.length <= 1}
          onClick={() => stepAgent(-1)}
          title="Previous thread"
          type="button"
        >
          <ChevronUp size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <button
          aria-label="Next thread"
          className="zen-rail__ctrl"
          disabled={orderedCards.length <= 1}
          onClick={() => stepAgent(1)}
          title="Next thread"
          type="button"
        >
          <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <button
          aria-label={isSplit ? 'Single view' : 'Split pair'}
          aria-pressed={isSplit}
          className={`zen-rail__ctrl${isSplit ? ' zen-rail__ctrl--active' : ''}`}
          onClick={handleToggleSplit}
          title={isSplit ? 'Switch to single focused view' : 'Split pair view'}
          type="button"
        >
          {isSplit ? (
            <Square size={14} strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Columns2 size={14} strokeWidth={1.5} aria-hidden="true" />
          )}
        </button>
        <button
          aria-label="Layouts & Mods"
          className="zen-rail__ctrl"
          data-testid="layout-open-settings-btn"
          onClick={openLayoutsSettings}
          title="Switch layout or open Layouts & Mods"
          type="button"
        >
          <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>

      {tooltip &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="zen-rail-tooltip"
            data-testid="zen-rail-tooltip"
            role="tooltip"
            style={{ left: tooltip.left, top: tooltip.top }}
          >
            <span className="zen-rail-tooltip__title">{tooltip.card.title}</span>
            {tooltip.card.lane !== 'idle' && (
              <span
                className={`zen-rail-tooltip__status${
                  tooltip.card.lane === 'needs-you' ? ' zen-rail-tooltip__status--needs-you' : ''
                }`}
              >
                · {tooltip.card.statusLabel}
              </span>
            )}
          </div>,
          document.body
        )}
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
      className="zen-rescue-pill zen-floating-needs"
      data-testid="zen-rescue-pill"
      onClick={() => onSelectThread(otherBlocked[0].threadId)}
      title={`Jump to ${otherBlocked[0].title}`}
      type="button"
    >
      <span className="zen-rescue-pill__dot" aria-hidden="true" />
      <span className="zen-rescue-pill__label">
        {formatZenRescueLabel(otherBlocked.length)}
      </span>
      <span className="zen-rescue-pill__kbd" aria-hidden="true">
        ⌘K
      </span>
    </button>
  );
};
