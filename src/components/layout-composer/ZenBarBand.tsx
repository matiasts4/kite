import React, { useMemo } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Columns2, LayoutGrid, Square } from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { setLayoutOption } from '../../lib/templates/layoutPreferences';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import {
  buildLiveAgentCards,
  openLayoutsSettings,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';

export const ZenBarBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
}) => {
  const layout = useEffectiveLayoutStructure();
  const isSplit = layout.stageArrangement === 'split-pair';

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

  const currentIdx = Math.max(
    0,
    orderedCards.findIndex((c) => c.threadId === selectedThreadId)
  );
  const activeCard = orderedCards[currentIdx] ?? orderedCards[0] ?? null;
  const blockedCards = useMemo(
    () => orderedCards.filter((c) => c.lane === 'needs-you'),
    [orderedCards]
  );
  const otherBlocked = blockedCards.filter((c) => c.threadId !== selectedThreadId);

  const stepAgent = (delta: -1 | 1) => {
    if (orderedCards.length <= 1) return;
    const nextIdx = (currentIdx + delta + orderedCards.length) % orderedCards.length;
    onSelectThread(orderedCards[nextIdx].threadId);
  };

  const handleJumpBlocked = () => {
    const target = otherBlocked[0] ?? blockedCards[0];
    if (target) onSelectThread(target.threadId);
  };

  const handleToggleSplit = () => {
    setLayoutOption('zen', 'stage-view', isSplit ? 'single' : 'split-pair');
  };

  return (
    <header
      aria-label="Zen focus bar"
      className="lsc-zen-bar"
      data-testid="layout-band-zen-bar"
    >
      <div className="lsc-zen-bar__left">
        <span className="lsc-zen-bar__context">
          {activeCard ? `${activeCard.workspaceName} / ${activeCard.title}` : 'Zen Focus'}
        </span>
      </div>

      <div className="lsc-zen-bar__center">
        {activeCard && (
          <>
            <span
              className={`lsc-zen-bar__dot lsc-zen-bar__dot--${activeCard.lane}`}
              aria-hidden="true"
            />
            <span className="lsc-zen-bar__agent">{activeCard.agentLabel}</span>
            <span className="lsc-zen-bar__sep" aria-hidden="true">
              ·
            </span>
            <span className="lsc-zen-bar__status">{activeCard.statusLabel}</span>
          </>
        )}
      </div>

      <div className="lsc-zen-bar__right">
        {blockedCards.length > 0 && (
          <button
            className="lsc-zen-bar__needs-pill"
            data-testid="zen-needs-you-pill"
            onClick={handleJumpBlocked}
            title="Jump to agent awaiting attention"
            type="button"
          >
            <AlertTriangle size={11} aria-hidden="true" />
            <span>{blockedCards.length} needs you</span>
          </button>
        )}

        <div className="lsc-zen-bar__nav" role="group" aria-label="Cycle agents">
          <button
            aria-label="Previous agent"
            className="lsc-icon-btn"
            disabled={orderedCards.length <= 1}
            onClick={() => stepAgent(-1)}
            type="button"
          >
            <ChevronLeft size={13} />
          </button>
          <button
            aria-label="Next agent"
            className="lsc-icon-btn"
            disabled={orderedCards.length <= 1}
            onClick={() => stepAgent(1)}
            type="button"
          >
            <ChevronRight size={13} />
          </button>
        </div>

        <button
          aria-pressed={isSplit}
          className="lsc-zen-bar__toggle"
          onClick={handleToggleSplit}
          title={isSplit ? 'Show single focused workspace' : 'Show split pair'}
          type="button"
        >
          {isSplit ? <Square size={12} aria-hidden="true" /> : <Columns2 size={12} aria-hidden="true" />}
          <span>{isSplit ? 'Single' : 'Split'}</span>
        </button>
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
  );
};
