import React, { useEffect, useMemo } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Eye,
  EyeOff,
  LayoutGrid,
  Square,
} from 'lucide-react';
import {
  getShared,
  setShared,
  useExtensionSharedState,
} from '../../lib/extensions/extensionSharedBus';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { setLayoutOption } from '../../lib/templates/layoutPreferences';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import {
  buildLiveAgentCards,
  openLayoutsSettings,
  sortCardsForPriorityCycle,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';

export const ZEN_CHROME_HIDDEN_KEY = 'zen.chrome-hidden';

export function formatZenRescueLabel(count: number): string {
  return count === 1
    ? '1 agent needs you · Jump'
    : `${count} agents need you · Jump`;
}

export function useZenChromeShortcut(): readonly [boolean, () => void] {
  const [chromeHidden] = useExtensionSharedState<boolean>(
    ZEN_CHROME_HIDDEN_KEY,
    false
  );

  const toggleChrome = () => {
    const current = Boolean(getShared<boolean>(ZEN_CHROME_HIDDEN_KEY));
    setShared(ZEN_CHROME_HIDDEN_KEY, !current);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Enter' && event.shiftKey && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        const current = Boolean(getShared<boolean>(ZEN_CHROME_HIDDEN_KEY));
        setShared(ZEN_CHROME_HIDDEN_KEY, !current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return [chromeHidden, toggleChrome] as const;
}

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
  const [chromeHidden, toggleChrome] = useZenChromeShortcut();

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
  const otherBlocked = useMemo(
    () =>
      orderedCards.filter(
        (c) => c.lane === 'needs-you' && c.threadId !== selectedThreadId
      ),
    [orderedCards, selectedThreadId]
  );

  const stepAgent = (delta: -1 | 1) => {
    if (orderedCards.length <= 1) return;
    const nextIdx = (currentIdx + delta + orderedCards.length) % orderedCards.length;
    onSelectThread(orderedCards[nextIdx].threadId);
  };

  const handleJumpBlocked = () => {
    const target = otherBlocked[0];
    if (target) onSelectThread(target.threadId);
  };

  const handleToggleSplit = () => {
    setLayoutOption('zen', 'stage-view', isSplit ? 'single' : 'split-pair');
  };

  return (
    <header
      aria-label="Zen focus bar"
      className={`lsc-zen-bar${chromeHidden ? ' lsc-zen-bar--chrome-hidden' : ''}`}
      data-chrome-hidden={chromeHidden ? 'true' : 'false'}
      data-testid="layout-band-zen-bar"
      style={
        chromeHidden
          ? {
              height: 'var(--vl-control-sm, 26px)',
              borderBottomColor: 'transparent',
              background: 'transparent',
            }
          : undefined
      }
    >
      <div
        className="lsc-zen-bar__left"
        style={chromeHidden ? { opacity: 0, pointerEvents: 'none' } : undefined}
      >
        <span className="lsc-zen-bar__context">
          {activeCard ? `${activeCard.workspaceName} / ${activeCard.title}` : 'Zen Canvas'}
        </span>
      </div>

      <div
        className="lsc-zen-bar__center"
        style={chromeHidden ? { opacity: 0, pointerEvents: 'none' } : undefined}
      >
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
        {otherBlocked.length > 0 && (
          <button
            aria-label={`${formatZenRescueLabel(otherBlocked.length)} to ${otherBlocked[0].title}`}
            className="lsc-zen-bar__needs-pill"
            data-testid="zen-rescue-pill"
            onClick={handleJumpBlocked}
            title={`Jump to ${otherBlocked[0].title}`}
            type="button"
          >
            <AlertTriangle size={11} aria-hidden="true" />
            <span>{formatZenRescueLabel(otherBlocked.length)}</span>
          </button>
        )}

        {!chromeHidden && (
          <>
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
              {isSplit ? (
                <Square size={12} aria-hidden="true" />
              ) : (
                <Columns2 size={12} aria-hidden="true" />
              )}
              <span>{isSplit ? 'Single' : 'Split'}</span>
            </button>
          </>
        )}

        <button
          aria-label={chromeHidden ? 'Show Zen chrome' : 'Hide Zen chrome'}
          aria-pressed={chromeHidden}
          className="lsc-icon-btn"
          data-testid="zen-chrome-toggle"
          onClick={toggleChrome}
          title={
            chromeHidden
              ? 'Show Zen chrome (Ctrl+Shift+Enter)'
              : 'Hide Zen chrome (Ctrl+Shift+Enter)'
          }
          type="button"
        >
          {chromeHidden ? (
            <Eye size={12} aria-hidden="true" />
          ) : (
            <EyeOff size={12} aria-hidden="true" />
          )}
        </button>

        {!chromeHidden && (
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
        )}
      </div>
    </header>
  );
};
