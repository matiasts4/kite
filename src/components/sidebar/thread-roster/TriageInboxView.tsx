import React from 'react';
import { Check, Clock, RotateCcw, Server } from 'lucide-react';
import { getThreadPrefetchHandlers } from '../../views/chat/session/threadPrefetch';
import { remoteNodeStore } from '../../../lib/remote/remoteNodeStore';
import { openRemoteThread } from '../../../lib/remoteNodeNav';
import type { AppLocale } from '../../../lib/i18n/core';
import { BrandLogo } from '../../ui/BrandLogo';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { RosterRowDecoratorBadges } from '../../mods/RosterRowDecoratorBadges';
import { ChevronRightIcon } from '../sidebarIcons';
import { effectiveSidebarThreadStatus, formatThreadTrailing, type ChatThreadSummary } from '../types';
import {
  formatSnoozeWakeLabel,
  resolveNextTriageThreadId,
  restoreTriageThread,
  settleTriageThread,
  snoozeTriageThread,
  type SnoozePreset,
  type TriageInboxPersistedState,
  type TriageSectionId,
} from '../triageInboxModel';
import {
  formatRemoteHostTooltip,
  getStatusDotClass,
  getTrailingModifier,
  type RemoteRosterEntry,
  type RosterThread,
  type SidebarMessageKey,
} from './threadRosterHelpers';

export interface TriageInboxViewProps {
  triageSections: {
    needsYou: RosterThread[];
    running: RosterThread[];
    snoozed: RosterThread[];
    settled: RosterThread[];
  };
  triageState: TriageInboxPersistedState;
  isTriageSnoozedExpanded: boolean;
  isTriageSettledExpanded: boolean;
  visibleTriageThreadIds: string[];
  snoozePickerThreadId: string | null;
  triageUndo: { label: string; previousState: TriageInboxPersistedState } | null;
  selectedThreadId?: string | null;
  selectedRemoteThreadKey?: string | null;
  workspaceNameById: Map<string, string>;
  workspaceGitSummaries?: Record<string, { branch: string | null; changedCount: number }>;
  query: string;
  locale: AppLocale;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  toolbar: React.ReactNode;
  bottomDockActions: React.ReactNode;
  agentsBand: React.ReactNode;
  onSelectThread?: (id: string) => void;
  onSelectRemoteThread?: (detail: { nodeId: string; workspaceId?: string; threadId: string }) => void;
  onOpenThreadMenu: (thread: ChatThreadSummary, e: React.MouseEvent) => void;
  onOpenRemoteThreadMenu?: (entry: RemoteRosterEntry, e: React.MouseEvent) => void;
  onSetSnoozePickerThreadId: React.Dispatch<React.SetStateAction<string | null>>;
  onUpdateTriageState: (
    updater: (prev: TriageInboxPersistedState) => TriageInboxPersistedState,
    undoLabel?: string,
  ) => void;
  onUndoTriage: () => void;
}

export const TriageInboxView: React.FC<TriageInboxViewProps> = ({
  triageSections,
  triageState,
  isTriageSnoozedExpanded,
  isTriageSettledExpanded,
  visibleTriageThreadIds,
  snoozePickerThreadId,
  triageUndo,
  selectedThreadId,
  selectedRemoteThreadKey,
  workspaceNameById,
  workspaceGitSummaries,
  query,
  locale,
  t,
  toolbar,
  bottomDockActions,
  agentsBand,
  onSelectThread,
  onSelectRemoteThread,
  onOpenThreadMenu,
  onOpenRemoteThreadMenu,
  onSetSnoozePickerThreadId,
  onUpdateTriageState,
  onUndoTriage,
}) => {
  const triageRowButtonRefs = React.useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const allTriageThreadsById = React.useMemo(() => {
    const map = new Map<string, RosterThread>();
    for (const item of [
      ...triageSections.needsYou,
      ...triageSections.running,
      ...triageSections.snoozed,
      ...triageSections.settled,
    ]) {
      map.set(item.id, item);
    }
    return map;
  }, [triageSections]);

  const selectTriageThread = (thread: RosterThread) => {
    if (thread.remoteHost) {
      const detail = {
        nodeId: thread.remoteHost.nodeId,
        workspaceId: thread.remoteHost.remoteWorkspaceId,
        threadId: thread.remoteHost.threadId,
      };
      if (onSelectRemoteThread) onSelectRemoteThread(detail);
      else openRemoteThread(detail);
      return;
    }
    onSelectThread?.(thread.id);
  };

  const handleTriageKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    let dir: 'up' | 'down' | 'home' | 'end' | null = null;
    if (event.key === 'ArrowDown') dir = 'down';
    else if (event.key === 'ArrowUp') dir = 'up';
    else if (event.key === 'Home') dir = 'home';
    else if (event.key === 'End') dir = 'end';
    if (!dir) return;

    const focusedRowId = target?.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId ?? null;
    const currentId = focusedRowId ?? selectedRemoteThreadKey ?? selectedThreadId;
    const nextId = resolveNextTriageThreadId(visibleTriageThreadIds, currentId, dir);
    if (!nextId) return;
    event.preventDefault();
    const nextThread = allTriageThreadsById.get(nextId);
    if (nextThread) selectTriageThread(nextThread);
    else onSelectThread?.(nextId);
    triageRowButtonRefs.current.get(nextId)?.focus();
  };

  const snoozePresets: ReadonlyArray<{ id: SnoozePreset; label: string }> = [
    { id: '1h', label: t('snooze1h') },
    { id: 'tonight', label: t('snoozeTonight') },
    { id: 'tomorrow', label: t('snoozeTomorrow') },
  ];

  const renderTriageRow = (thread: RosterThread, sectionId: TriageSectionId) => {
    const remoteHost = thread.remoteHost;
    const isSelected = remoteHost
      ? thread.id === selectedRemoteThreadKey
      : thread.id === selectedThreadId;
    const wsName =
      (thread.workspaceId ? workspaceNameById.get(thread.workspaceId) : undefined) ??
      remoteHost?.remoteWorkspaceName;
    const gitSummary =
      !remoteHost && thread.workspaceId ? workspaceGitSummaries?.[thread.workspaceId] : undefined;
    const hostTooltip = remoteHost
      ? formatRemoteHostTooltip(remoteHost.nodeName, remoteHost.hostOs)
      : null;
    const diffstatLabel =
      thread.diffstat && (thread.diffstat.added || thread.diffstat.removed)
        ? `+${thread.diffstat.added ?? 0} -${thread.diffstat.removed ?? 0}`
        : gitSummary && gitSummary.changedCount > 0
          ? t('changedCountLabel', { count: gitSummary.changedCount })
          : null;
    const rec = triageState.records[thread.id];
    const snoozeUntil = Math.max(rec?.snoozedUntil ?? 0, thread.snoozedUntil ?? 0);
    const trailingLabel =
      sectionId === 'snoozed' && snoozeUntil > Date.now()
        ? formatSnoozeWakeLabel(snoozeUntil, undefined, locale)
        : formatThreadTrailing(thread, undefined, locale);
    const isSnoozePickerOpen = snoozePickerThreadId === thread.id;
    const prefetchHandlers = remoteHost
      ? {
          onPointerEnter: () => {
            void remoteNodeStore.prefetchThread(remoteHost.nodeId, remoteHost.threadId);
          },
        }
      : getThreadPrefetchHandlers(thread.id);

    return (
      <div
        key={thread.id}
        className={`triage-inbox__row${
          isSelected ? ' triage-inbox__row--selected triage-inbox__row--active' : ''
        }`}
        data-thread-id={thread.id}
        data-remote-thread-key={remoteHost ? thread.id : undefined}
        data-active={isSelected ? 'true' : undefined}
        data-triage-section={sectionId}
      >
        <div className="triage-inbox__row-main">
          <button
            ref={(el) => {
              if (el) triageRowButtonRefs.current.set(thread.id, el);
              else triageRowButtonRefs.current.delete(thread.id);
            }}
            type="button"
            aria-current={isSelected ? 'page' : undefined}
            aria-label={
              hostTooltip
                ? `${thread.title}, ${hostTooltip}, ${trailingLabel}`
                : `${thread.title}, ${trailingLabel}`
            }
            className="triage-inbox__row-select"
            {...prefetchHandlers}
            onClick={() => selectTriageThread(thread)}
            onContextMenu={(e) => {
              if (remoteHost && onOpenRemoteThreadMenu) {
                onOpenRemoteThreadMenu(remoteHost.entry, e);
              } else {
                onOpenThreadMenu(thread, e);
              }
            }}
            title={
              [thread.title, wsName, hostTooltip].filter(Boolean).join(' · ')
            }
          >
            {effectiveSidebarThreadStatus(thread) === 'running' ? (
              <AgentStatusIndicator status="running" size={12} />
            ) : (
              <i
                aria-hidden="true"
                className={getStatusDotClass(effectiveSidebarThreadStatus(thread), Boolean(thread.unread))}
                data-unread={thread.unread ? 'true' : undefined}
              />
            )}
            <BrandLogo
              engine={thread.provider || 'antigravity'}
              size={14}
              className="chat-thread-row__logo"
            />
            <span className="chat-thread-row__title">{thread.title}</span>
            {trailingLabel ? (
              <span
                aria-hidden="true"
                className={`chat-thread-row__trailing${getTrailingModifier(effectiveSidebarThreadStatus(thread))}`}
              >
                {trailingLabel}
              </span>
            ) : null}
          </button>
        </div>

        <div className="triage-inbox__row-meta">
          <div className="triage-inbox__chips">
            {wsName ? <span className="triage-inbox__ws-pill">{wsName}</span> : null}
            {remoteHost ? (
              <span
                className="chat-thread-row__host-pill"
                title={hostTooltip ?? remoteHost.nodeName}
              >
                <Server size={10} aria-hidden="true" />
                <span className="chat-thread-row__host-pill-label">
                  {remoteHost.nodeName.trim()}
                </span>
              </span>
            ) : null}
            {diffstatLabel ? <span className="triage-inbox__diff-chip">{diffstatLabel}</span> : null}
            <RosterRowDecoratorBadges
              slot="thread-row.badge"
              entityId={thread.id}
              workspaceId={thread.workspaceId}
              mode="chat"
            />
          </div>
          <div className="triage-inbox__actions">
            {sectionId === 'needsYou' || sectionId === 'running' ? (
              <>
                <button
                  type="button"
                  className="triage-inbox__action-btn"
                  aria-label={t('settleNamedAria', { title: thread.title })}
                  title={t('settleTitle')}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSetSnoozePickerThreadId(null);
                    onUpdateTriageState(
                      (prev) => settleTriageThread(prev, thread.id),
                      `Settled "${thread.title}"`,
                    );
                  }}
                >
                  <Check size={12} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="triage-inbox__action-btn"
                  aria-label={t('snoozeNamedAria', { title: thread.title })}
                  aria-expanded={isSnoozePickerOpen}
                  title={t('snoozeTitle')}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSetSnoozePickerThreadId((curr) => (curr === thread.id ? null : thread.id));
                  }}
                >
                  <Clock size={12} aria-hidden="true" />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="triage-inbox__action-btn"
                aria-label={t('restoreNamedAria', { title: thread.title })}
                title={t('restoreToInboxTitle')}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateTriageState((prev) => restoreTriageThread(prev, thread.id));
                }}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {isSnoozePickerOpen && (
          <div
            className="triage-inbox__snooze-bar"
            role="group"
            aria-label={t('snoozeUntilAria', { title: thread.title })}
          >
            {snoozePresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="triage-inbox__snooze-opt"
                onClick={(e) => {
                  e.stopPropagation();
                  onSetSnoozePickerThreadId(null);
                  onUpdateTriageState(
                    (prev) => snoozeTriageThread(prev, thread, preset.id),
                    `Snoozed "${thread.title}"`,
                  );
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const totalTriageActive = triageSections.needsYou.length + triageSections.running.length;

  return (
    <nav
      aria-label={t('triageInbox')}
      className="chat-rail"
      data-sidebar-mode="triage-inbox"
      onKeyDown={handleTriageKeyDown}
    >
      {toolbar}

      <div className="chat-rail__body triage-inbox">
        {agentsBand}

        {triageSections.needsYou.length > 0 && (
          <section
            className="triage-inbox__section"
            data-testid="triage-section-needsYou"
            aria-label={t('needsYou')}
          >
            <div className="triage-inbox__section-header">
              <span className="triage-inbox__section-title">{t('needsYou')}</span>
              <span className="triage-inbox__count triage-inbox__count--attention">
                {triageSections.needsYou.length}
              </span>
            </div>
            {triageSections.needsYou.map((item) => renderTriageRow(item, 'needsYou'))}
          </section>
        )}

        {triageSections.running.length > 0 && (
          <section
            className="triage-inbox__section"
            data-testid="triage-section-running"
            aria-label={t('running')}
          >
            <div className="triage-inbox__section-header">
              <span className="triage-inbox__section-title">{t('running')}</span>
              <span className="triage-inbox__count">{triageSections.running.length}</span>
            </div>
            {triageSections.running.map((item) => renderTriageRow(item, 'running'))}
          </section>
        )}

        {totalTriageActive === 0 && (
          <div className="chat-rail__filter-empty" role="status">
            {query ? t('noMatchingThreadsInInbox') : t('inboxClearEmpty')}
          </div>
        )}

        {triageSections.snoozed.length > 0 && (
          <section
            className="triage-inbox__section"
            data-testid="triage-section-snoozed"
            aria-label={t('snoozed')}
          >
            <button
              type="button"
              className="triage-inbox__section-header"
              aria-expanded={isTriageSnoozedExpanded}
              onClick={() =>
                onUpdateTriageState((prev) => ({
                  ...prev,
                  snoozedExpanded: !isTriageSnoozedExpanded,
                }))
              }
            >
              <span className="triage-inbox__section-title">
                <ChevronRightIcon
                  size={10}
                  className={`chat-thread-row__children-chevron${
                    isTriageSnoozedExpanded ? ' chat-thread-row__children-chevron--open' : ''
                  }`}
                />
                {t('snoozed')}
              </span>
              <span className="triage-inbox__count">{triageSections.snoozed.length}</span>
            </button>
            {isTriageSnoozedExpanded &&
              triageSections.snoozed.map((item) => renderTriageRow(item, 'snoozed'))}
          </section>
        )}

        {triageSections.settled.length > 0 && (
          <section
            className="triage-inbox__section"
            data-testid="triage-section-settled"
            aria-label={t('settled')}
          >
            <button
              type="button"
              className="triage-inbox__section-header"
              aria-expanded={isTriageSettledExpanded}
              onClick={() =>
                onUpdateTriageState((prev) => ({
                  ...prev,
                  settledExpanded: !isTriageSettledExpanded,
                }))
              }
            >
              <span className="triage-inbox__section-title">
                <ChevronRightIcon
                  size={10}
                  className={`chat-thread-row__children-chevron${
                    isTriageSettledExpanded ? ' chat-thread-row__children-chevron--open' : ''
                  }`}
                />
                {t('settled')}
              </span>
              <span className="triage-inbox__count">{triageSections.settled.length}</span>
            </button>
            {isTriageSettledExpanded &&
              triageSections.settled.map((item) => renderTriageRow(item, 'settled'))}
          </section>
        )}
      </div>

      {triageUndo && (
        <div className="triage-inbox__undo-bar" data-testid="triage-undo-bar" role="status">
          <span className="triage-inbox__undo-label">{triageUndo.label}</span>
          <button type="button" className="triage-inbox__undo-btn" onClick={onUndoTriage}>
            Undo
          </button>
        </div>
      )}

      <div className="chat-rail__bottom" data-testid="thread-rail-bottom">
        {bottomDockActions}
      </div>
    </nav>
  );
};
