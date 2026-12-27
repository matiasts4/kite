import React, { useCallback, useMemo, useState } from 'react';
import {
  BellOff,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileDiff,
  FolderKanban,
  FolderOpen,
  Inbox,
  LayoutGrid,
  PanelRightClose,
  RotateCcw,
  Sun,
} from 'lucide-react';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { openPanelInRegion } from '../../lib/panels/panelCommands';
import {
  buildLiveAgentCards,
  openLayoutsSettings,
  type LayoutBandBaseProps,
  type LiveAgentCard,
} from './layoutComposerTypes';
import './calm-inbox.css';

export const CALM_INBOX_STORAGE_KEY = 'kite.calmInboxState.v1';
export const CALM_INBOX_NAV_MODE_KEY = 'calm-inbox.nav-mode';
export const CALM_INBOX_RIGHT_SURFACE_KEY = 'calm-inbox.right-surface';
export const CALM_INBOX_SNOOZE_MS = 30 * 60 * 1000;

export type CalmInboxNavMode = 'inbox' | 'workspaces';
export type CalmInboxShelfKey = 'working' | 'snoozed' | 'settled';

export interface CalmInboxPersistedState {
  snoozedUntil: Record<string, number>;
  settledIds: Record<string, number>;
  reopenedIds: Record<string, number>;
}

export interface CalmInboxBandProps extends LayoutBandBaseProps {
  onToggleRightDock?: () => void;
  rightDockOpen?: boolean;
}

const EMPTY_STATE: CalmInboxPersistedState = {
  snoozedUntil: {},
  settledIds: {},
  reopenedIds: {},
};

function readPersistedState(): CalmInboxPersistedState {
  if (typeof localStorage === 'undefined') return EMPTY_STATE;
  try {
    const raw = localStorage.getItem(CALM_INBOX_STORAGE_KEY);
    if (!raw) return EMPTY_STATE;
    const parsed = JSON.parse(raw) as Partial<CalmInboxPersistedState> | null;
    if (!parsed || typeof parsed !== 'object') return EMPTY_STATE;
    const sanitizeRecord = (rec: unknown): Record<string, number> => {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return {};
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(rec as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          out[k] = v;
        }
      }
      return out;
    };
    return {
      snoozedUntil: sanitizeRecord(parsed.snoozedUntil),
      settledIds: sanitizeRecord(parsed.settledIds),
      reopenedIds: sanitizeRecord(parsed.reopenedIds),
    };
  } catch {
    return EMPTY_STATE;
  }
}

function writePersistedState(state: CalmInboxPersistedState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CALM_INBOX_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode failures gracefully.
  }
}

function summarizeDecisionCard(card: LiveAgentCard): string {
  const firstAsk = card.pendingAsks[0];
  if (firstAsk) {
    const text = firstAsk.summary.trim() || firstAsk.title.trim();
    if (text) return text;
  }
  return `${card.agentLabel} · ${card.statusLabel}`;
}

export const CalmInboxBand: React.FC<CalmInboxBandProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  onSelectThread,
  onSelectWorkspace,
  onToggleRightDock,
  rightDockOpen,
}) => {
  const asksSlice = useModHostSlice('asks');
  const agentsSlice = useModHostSlice('agents');
  const threadsSlice = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

  const [navMode, setNavMode] = useExtensionSharedState<CalmInboxNavMode>(
    CALM_INBOX_NAV_MODE_KEY,
    'inbox'
  );
  const [rightSurface, setRightSurface] = useExtensionSharedState<string>(
    CALM_INBOX_RIGHT_SURFACE_KEY,
    'calm-inbox-diffs'
  );

  const [triageState, setTriageState] = useState<CalmInboxPersistedState>(() =>
    readPersistedState()
  );

  // All folded shelves start closed to preserve visual silence.
  const [openShelves, setOpenShelves] = useState<Record<CalmInboxShelfKey, boolean>>({
    working: false,
    snoozed: false,
    settled: false,
  });

  const updateTriageState = useCallback(
    (updater: (prev: CalmInboxPersistedState) => CalmInboxPersistedState) => {
      setTriageState((prev) => {
        const next = updater(prev);
        writePersistedState(next);
        return next;
      });
    },
    []
  );

  const handleSnooze = useCallback(
    (threadId: string) => {
      const now = Date.now();
      updateTriageState((prev) => {
        const nextSettled = { ...prev.settledIds };
        delete nextSettled[threadId];
        return {
          ...prev,
          snoozedUntil: { ...prev.snoozedUntil, [threadId]: now + CALM_INBOX_SNOOZE_MS },
          settledIds: nextSettled,
        };
      });
    },
    [updateTriageState]
  );

  const handleWake = useCallback(
    (threadId: string) => {
      updateTriageState((prev) => {
        const nextSnoozed = { ...prev.snoozedUntil };
        delete nextSnoozed[threadId];
        return { ...prev, snoozedUntil: nextSnoozed };
      });
    },
    [updateTriageState]
  );

  const handleSettle = useCallback(
    (threadId: string) => {
      const now = Date.now();
      updateTriageState((prev) => {
        const nextSnoozed = { ...prev.snoozedUntil };
        const nextReopened = { ...prev.reopenedIds };
        delete nextSnoozed[threadId];
        delete nextReopened[threadId];
        return {
          ...prev,
          snoozedUntil: nextSnoozed,
          reopenedIds: nextReopened,
          settledIds: { ...prev.settledIds, [threadId]: now },
        };
      });
    },
    [updateTriageState]
  );

  const handleUnsettle = useCallback(
    (card: LiveAgentCard) => {
      const now = Date.now();
      updateTriageState((prev) => {
        const nextSettled = { ...prev.settledIds };
        delete nextSettled[card.threadId];
        const nextReopened = { ...prev.reopenedIds };
        if (card.lane === 'done' || card.lane === 'idle') {
          nextReopened[card.threadId] = now;
        }
        return {
          ...prev,
          settledIds: nextSettled,
          reopenedIds: nextReopened,
        };
      });
    },
    [updateTriageState]
  );

  const toggleShelf = useCallback((key: CalmInboxShelfKey) => {
    setOpenShelves((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const allCards = useMemo(
    () =>
      buildLiveAgentCards({
        workspaces,
        threads,
        agents,
        selectedWorkspaceId,
        liveAsks: asksSlice,
        liveAgents: agentsSlice,
        liveThreads: threadsSlice,
        gitWorkspaceId: gitSlice.workspaceId,
        gitChangedCount: gitSlice.changedCount,
      }),
    [
      workspaces,
      threads,
      agents,
      selectedWorkspaceId,
      asksSlice,
      agentsSlice,
      threadsSlice,
      gitSlice.workspaceId,
      gitSlice.changedCount,
    ]
  );

  const buckets = useMemo(() => {
    const now = Date.now();
    const needsYou: LiveAgentCard[] = [];
    const working: LiveAgentCard[] = [];
    const snoozed: LiveAgentCard[] = [];
    const settled: LiveAgentCard[] = [];

    for (const card of allCards) {
      const snoozeExpiry = triageState.snoozedUntil[card.threadId];
      if (typeof snoozeExpiry === 'number' && snoozeExpiry > now) {
        snoozed.push(card);
        continue;
      }
      if (triageState.settledIds[card.threadId]) {
        settled.push(card);
        continue;
      }
      if (triageState.reopenedIds[card.threadId] || card.lane === 'needs-you') {
        needsYou.push(card);
        continue;
      }
      if (card.lane === 'working') {
        working.push(card);
        continue;
      }
      settled.push(card);
    }

    return { needsYou, working, snoozed, settled };
  }, [allCards, triageState]);

  const workspaceSummary = useMemo(() => {
    const counts = new Map<string, { total: number; needsYou: number }>();
    for (const card of allCards) {
      if (!card.workspaceId) continue;
      const entry = counts.get(card.workspaceId) ?? { total: 0, needsYou: 0 };
      entry.total += 1;
      if (buckets.needsYou.some((n) => n.threadId === card.threadId)) {
        entry.needsYou += 1;
      }
      counts.set(card.workspaceId, entry);
    }
    return workspaces.map((ws) => ({
      workspace: ws,
      ...(counts.get(ws.id) ?? { total: 0, needsYou: 0 }),
    }));
  }, [workspaces, allCards, buckets.needsYou]);

  const handleOpenRightSurface = useCallback(
    (surfaceNodeId: 'calm-inbox-files' | 'calm-inbox-diffs', panelId: 'files' | 'diffs') => {
      setRightSurface(surfaceNodeId);
      openPanelInRegion(panelId, 'right-dock', { source: 'calm-inbox' });
    },
    [setRightSurface]
  );

  const handleHideRightSurface = useCallback(() => {
    setRightSurface('hidden');
    if (rightDockOpen && onToggleRightDock) {
      onToggleRightDock();
    }
  }, [onToggleRightDock, rightDockOpen, setRightSurface]);

  const handleInspectCard = useCallback(
    (threadId: string) => {
      onSelectThread(threadId);
      setRightSurface('calm-inbox-diffs');
      openPanelInRegion('diffs', 'right-dock', { source: 'calm-inbox' });
    },
    [onSelectThread, setRightSurface]
  );

  const handleFilterShelfToggle = useCallback(
    (key: CalmInboxShelfKey) => {
      setNavMode('inbox');
      toggleShelf(key);
    },
    [setNavMode, toggleShelf]
  );

  const shelves: ReadonlyArray<{
    key: CalmInboxShelfKey;
    label: string;
    items: readonly LiveAgentCard[];
  }> = [
    { key: 'working', label: 'Working', items: buckets.working },
    { key: 'snoozed', label: 'Snoozed', items: buckets.snoozed },
    { key: 'settled', label: 'Settled', items: buckets.settled },
  ];

  const needsYouCount = buckets.needsYou.length;

  return (
    <section
      aria-label="Calm Inbox attention triage"
      className="ci-band"
      data-testid="layout-band-calm-inbox"
    >
      <header className="ci-header">
        <div className="ci-header__left">
          <div className="ci-seg" role="tablist" aria-label="Calm Inbox navigation mode">
            <button
              type="button"
              role="tab"
              aria-selected={navMode === 'inbox'}
              className="ci-seg__btn"
              data-testid="calm-inbox-tab-inbox"
              onClick={() => setNavMode('inbox')}
            >
              <Inbox size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Inbox</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={navMode === 'workspaces'}
              className="ci-seg__btn"
              data-testid="calm-inbox-tab-workspaces"
              onClick={() => setNavMode('workspaces')}
            >
              <FolderKanban size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Workspaces</span>
            </button>
          </div>

          <span className="ci-header__divider" aria-hidden="true" />

          <div className="ci-filters" role="group" aria-label="Attention queue filters">
            <button
              type="button"
              className="ci-needs-pill"
              data-active={needsYouCount > 0 ? 'true' : 'false'}
              data-testid="calm-inbox-needs-you-pill"
              onClick={() => setNavMode('inbox')}
            >
              <span className="ci-needs-pill__dot" aria-hidden="true" />
              <span>Needs you</span>
              <span className="ci-needs-pill__count">{needsYouCount}</span>
            </button>

            {shelves.map(({ key, label, items }) => {
              const isOpen = navMode === 'inbox' && openShelves[key];
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={isOpen}
                  className="ci-filter-pill"
                  data-open={isOpen ? 'true' : 'false'}
                  data-testid={`calm-inbox-filter-${key}`}
                  onClick={() => handleFilterShelfToggle(key)}
                >
                  <span>{label}</span>
                  <span className="ci-filter-pill__count">{items.length}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="ci-header__right">
          <button
            type="button"
            className="ci-drawer-btn"
            aria-pressed={rightSurface === 'calm-inbox-files'}
            data-testid="calm-inbox-files-btn"
            onClick={() => handleOpenRightSurface('calm-inbox-files', 'files')}
            title="Show files in right review stack"
          >
            <FolderOpen size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>Files</span>
          </button>
          <button
            type="button"
            className="ci-drawer-btn"
            aria-pressed={rightSurface === 'calm-inbox-diffs'}
            data-testid="calm-inbox-diffs-btn"
            onClick={() => handleOpenRightSurface('calm-inbox-diffs', 'diffs')}
            title="Show diffs in right review stack"
          >
            <FileDiff size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>Diffs</span>
            {gitSlice.changedCount > 0 ? (
              <span className="ci-drawer-btn__count">{gitSlice.changedCount}</span>
            ) : null}
          </button>
          <button
            type="button"
            className="ci-drawer-btn ci-drawer-btn--quiet"
            data-testid="calm-inbox-hide-btn"
            onClick={handleHideRightSurface}
            title="Hide right review stack"
          >
            <PanelRightClose size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>Hide</span>
          </button>
          <button
            type="button"
            aria-label="Layouts & Mods"
            className="ci-icon-btn"
            data-testid="layout-open-settings-btn"
            onClick={openLayoutsSettings}
            title="Switch layout or open Layouts & Mods"
          >
            <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="ci-body">
        {navMode === 'workspaces' ? (
          <div className="ci-workspaces" data-testid="calm-inbox-workspaces-list">
            {workspaceSummary.map(({ workspace, total, needsYou }) => (
              <button
                key={workspace.id}
                type="button"
                className="ci-ws-pill"
                data-selected={workspace.id === selectedWorkspaceId ? 'true' : undefined}
                data-testid={`calm-inbox-workspace-${workspace.id}`}
                onClick={() => onSelectWorkspace?.(workspace.id)}
              >
                <span>{workspace.displayName || workspace.id}</span>
                <span className="ci-shelf__count">
                  {needsYou > 0 ? `${needsYou}/${total}` : total}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <>
            {needsYouCount > 0 ? (
              <div className="ci-cards" data-testid="calm-inbox-needs-you-cards">
                {buckets.needsYou.map((card) => (
                  <article
                    key={card.threadId}
                    className="ci-card"
                    data-selected={card.threadId === selectedThreadId ? 'true' : undefined}
                    data-testid={`calm-inbox-card-${card.threadId}`}
                  >
                    <div className="ci-card__main">
                      <div className="ci-card__top">
                        <span className="ci-status-dot ci-status-dot--warn" aria-hidden="true" />
                        <span className="ci-card__title">{card.title}</span>
                        <span className="ci-age">{card.ageLabel}</span>
                      </div>
                      <div className="ci-card__meta">
                        <span className="ci-card__summary">{summarizeDecisionCard(card)}</span>
                        <span className="ci-meta-sep" aria-hidden="true">·</span>
                        <span className="ci-ws-label">{card.workspaceName}</span>
                      </div>
                    </div>

                    <div className="ci-card__actions">
                      <button
                        type="button"
                        className="ci-card__btn ci-card__btn--primary"
                        data-testid={`calm-inbox-focus-${card.threadId}`}
                        onClick={() => onSelectThread(card.threadId)}
                      >
                        <span>Focus</span>
                      </button>
                      <button
                        type="button"
                        className="ci-card__btn ci-card__btn--quiet"
                        data-testid={`calm-inbox-inspect-${card.threadId}`}
                        onClick={() => handleInspectCard(card.threadId)}
                        title="Focus thread and open diffs"
                      >
                        <FileDiff size={14} strokeWidth={1.5} aria-hidden="true" />
                        <span>Inspect</span>
                      </button>
                      <button
                        type="button"
                        className="ci-card__btn ci-card__btn--quiet"
                        data-testid={`calm-inbox-snooze-${card.threadId}`}
                        onClick={() => handleSnooze(card.threadId)}
                        title="Snooze for 30 minutes"
                      >
                        <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
                        <span>Snooze</span>
                      </button>
                      <button
                        type="button"
                        className="ci-card__btn ci-card__btn--quiet"
                        data-testid={`calm-inbox-settle-${card.threadId}`}
                        onClick={() => handleSettle(card.threadId)}
                        title="Move to settled shelf"
                      >
                        <CheckCircle2 size={14} strokeWidth={1.5} aria-hidden="true" />
                        <span>Settle</span>
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : null}

            <div className="ci-shelves" data-testid="calm-inbox-shelves">
              {shelves.map(({ key, label, items }) => {
                const isOpen = openShelves[key];
                return (
                  <div key={key} className="ci-shelf" data-testid={`calm-inbox-shelf-${key}`}>
                    <button
                      type="button"
                      className="ci-shelf__toggle"
                      aria-expanded={isOpen}
                      data-testid={`calm-inbox-shelf-toggle-${key}`}
                      onClick={() => toggleShelf(key)}
                    >
                      <span className="ci-shelf__label-group">
                        {isOpen ? (
                          <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                        )}
                        <span
                          className={`ci-status-dot ci-status-dot--${key}`}
                          data-active={items.length > 0 ? 'true' : 'false'}
                          aria-hidden="true"
                        />
                        <span>{label}</span>
                      </span>
                      <span className="ci-shelf__count" data-testid={`calm-inbox-shelf-count-${key}`}>
                        {items.length}
                      </span>
                    </button>

                    {isOpen ? (
                      <div className="ci-shelf__list" data-testid={`calm-inbox-shelf-list-${key}`}>
                        {items.length === 0 ? (
                          <span className="ci-shelf__empty">Nothing in {label.toLowerCase()}</span>
                        ) : (
                          items.map((card) => (
                            <div
                              key={card.threadId}
                              role="button"
                              tabIndex={0}
                              className="ci-shelf-row"
                              data-selected={
                                card.threadId === selectedThreadId ? 'true' : undefined
                              }
                              data-testid={`calm-inbox-row-${key}-${card.threadId}`}
                              onClick={() => onSelectThread(card.threadId)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  onSelectThread(card.threadId);
                                }
                              }}
                            >
                              <div className="ci-shelf-row__left">
                                <span className="ci-shelf-row__title">{card.title}</span>
                                <span className="ci-meta-sep" aria-hidden="true">·</span>
                                <span className="ci-ws-label">{card.workspaceName}</span>
                              </div>
                              <div className="ci-shelf-row__right">
                                <span className="ci-age">{card.ageLabel}</span>
                                <div
                                  className="ci-shelf-row__actions"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {key === 'snoozed' ? (
                                    <button
                                      type="button"
                                      className="ci-card__btn ci-card__btn--quiet"
                                      data-testid={`calm-inbox-wake-${card.threadId}`}
                                      onClick={() => handleWake(card.threadId)}
                                    >
                                      <Sun size={14} strokeWidth={1.5} aria-hidden="true" />
                                      <span>Wake</span>
                                    </button>
                                  ) : null}
                                  {key === 'settled' ? (
                                    <button
                                      type="button"
                                      className="ci-card__btn ci-card__btn--quiet"
                                      data-testid={`calm-inbox-unsettle-${card.threadId}`}
                                      onClick={() => handleUnsettle(card)}
                                    >
                                      <RotateCcw size={14} strokeWidth={1.5} aria-hidden="true" />
                                      <span>Un-settle</span>
                                    </button>
                                  ) : null}
                                  {key === 'working' ? (
                                    <button
                                      type="button"
                                      className="ci-card__btn ci-card__btn--quiet"
                                      data-testid={`calm-inbox-snooze-working-${card.threadId}`}
                                      onClick={() => handleSnooze(card.threadId)}
                                    >
                                      <BellOff size={14} strokeWidth={1.5} aria-hidden="true" />
                                      <span>Snooze</span>
                                    </button>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
};
