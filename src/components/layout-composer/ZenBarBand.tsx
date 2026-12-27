import React, { useEffect, useMemo } from 'react';
import { Columns2, Eye, EyeOff, LayoutGrid, Square } from 'lucide-react';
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
import './zen-canvas.css';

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
      className={`zen-bar${chromeHidden ? ' zen-bar--chrome-hidden' : ''}`}
      data-chrome-hidden={chromeHidden ? 'true' : 'false'}
      data-testid="layout-band-zen-bar"
    >
      <div className="zen-bar__left">
        <span className="zen-bar__brand">Zen Canvas</span>
        {activeCard && (
          <>
            <span className="zen-bar__sep" aria-hidden="true">
              ·
            </span>
            <span
              className="zen-bar__title"
              title={`${activeCard.workspaceName} / ${activeCard.title} · ${activeCard.agentLabel} · ${activeCard.statusLabel}`}
            >
              {activeCard.title}
            </span>
          </>
        )}
      </div>

      <div className="zen-bar__right">
        {otherBlocked.length > 0 && (
          <button
            aria-label={`${formatZenRescueLabel(otherBlocked.length)} to ${otherBlocked[0].title}`}
            className="zen-rescue-pill"
            data-testid="zen-rescue-pill"
            onClick={handleJumpBlocked}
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
        )}

        {!chromeHidden && (
          <div className="zen-bar__tools">
            <button
              aria-label={isSplit ? 'Show single focused thread' : 'Show split pair'}
              aria-pressed={isSplit}
              className={`zen-bar__icon-btn${isSplit ? ' zen-bar__icon-btn--active' : ''}`}
              onClick={handleToggleSplit}
              title={isSplit ? 'Single thread view' : 'Split pair view'}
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
              className="zen-bar__icon-btn"
              data-testid="layout-open-settings-btn"
              onClick={openLayoutsSettings}
              title="Switch layout or open Layouts & Mods"
              type="button"
            >
              <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        )}

        <button
          aria-label={chromeHidden ? 'Show Zen chrome' : 'Hide Zen chrome'}
          aria-pressed={chromeHidden}
          className="zen-bar__icon-btn zen-bar__chrome-btn"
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
            <Eye size={14} strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <EyeOff size={14} strokeWidth={1.5} aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
};
