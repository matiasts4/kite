import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ExtendedChatThread } from './types';
import {
  groupActiveChildrenByParent,
  isFailedThread,
  parentThreadRollupStatus,
  recordShelfUndo,
  shelfPlacement,
  sidebarThreads,
  undoShelf,
  type ShelfAction,
  type ShelfThread,
  type ShelfUndo,
} from './threadInteraction';
import {
  PinIcon,
  ArchiveIcon,
  PlusIcon,
  CheckIcon,
  CloseIcon,
  SearchIcon,
  ChevronRightIcon,
  RefreshIcon,
} from './ChatIcons';
import { ArchivedChatsModal } from '../modals/ArchivedChatsModal';
import { BrandLogo } from '../../ui/BrandLogo';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { ActiveChildRows } from '../../sidebar/ActiveChildRows';
import {
  matchesThreadSearch,
  normalizeThreadSearchText,
  requestScrollToThreadItem,
  searchChatThreads,
  splitSearchSnippetSegments,
  type ThreadContentSearchMatch,
} from '../../../lib/ipc/chat';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

export interface ChatRailProps {
  threads: ExtendedChatThread[];
  selectedThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  onNewThread: () => void;
  onPinThread: (threadId: string, pinned: boolean) => void;
  onArchiveThread: (threadId: string) => void;
  onRenameThread: (threadId: string, newTitle: string) => void;
  onRestoredThread?: (threadId: string) => void;
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingThreadIds?: ReadonlySet<string>;
  recentlyUpdatedTitleIds?: ReadonlySet<string>;
  titlePending?: boolean;
  disabled?: boolean;
}

export function formatThreadTrailing(
  thread: ExtendedChatThread,
  now = Date.now(),
  locale: AppLocale = getAppLocale()
): string {
  if (thread.status === 'running') return translate(chatViewCoreMessages, 'working', undefined, locale);
  if (thread.status === 'waiting') return translate(chatViewCoreMessages, 'needsYou', undefined, locale);
  if (isFailedThread(thread)) return translate(chatViewCoreMessages, 'failed', undefined, locale);
  const lastTime = thread.updatedAtUnixMs || thread.createdAtUnixMs || 0;
  if (!lastTime) return translate(chatViewCoreMessages, 'draft', undefined, locale);
  const elapsed = Math.max(0, now - lastTime);
  if (elapsed < 60_000) return translate(chatViewCoreMessages, 'timeNow', undefined, locale);
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`;
  return `${Math.floor(elapsed / 86_400_000)}d`;
}

export function isThreadSettled(thread: { isSettled?: boolean; isWarm?: boolean; sessionState?: string; status?: string }): boolean {
  if (thread.isSettled !== undefined) return thread.isSettled;
  const isWarm = Boolean(thread.isWarm || thread.sessionState === 'warm');
  const isBusy = thread.status === 'running' || thread.status === 'waiting' || thread.status === 'error';
  return !isWarm && !isBusy;
}

function asShelfThread(thread: ExtendedChatThread): ShelfThread {
  return {
    id: thread.id,
    pinned: thread.pinned,
    status: thread.status,
    snoozedUntil: thread.snoozedUntil ?? null,
    settled: Boolean(thread.isSettled),
  };
}

export const ChatRail: React.FC<ChatRailProps> = ({
  threads,
  selectedThreadId,
  onSelectThread,
  onNewThread,
  onPinThread,
  onArchiveThread,
  onRenameThread,
  onRestoredThread,
  onRegenerateTitle,
  regeneratingThreadIds,
  recentlyUpdatedTitleIds,
  titlePending = false,
  disabled = false,
}) => {
  const { locale, t } = useMessages(chatViewCoreMessages);
  const [searchQuery, setSearchQuery] = useState('');
  const [contentMatchesByThreadId, setContentMatchesByThreadId] = useState<
    Record<string, ThreadContentSearchMatch>
  >({});
  const searchSeqRef = useRef(0);
  const [shelfUndo, setShelfUndo] = useState<ShelfUndo | null>(null);
  const undoRef = useRef<ShelfUndo | null>(null);
  const listedThreads = useMemo(() => sidebarThreads(threads), [threads]);
  const activeChildrenByParent = useMemo(() => groupActiveChildrenByParent(threads), [threads]);
  const [collapsedChildGroups, setCollapsedChildGroups] = useState<Set<string>>(() => new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [showArchivedModal, setShowArchivedModal] = useState(false);

  const trimmedSearchQuery = searchQuery.trim();
  const normalizedQuery = normalizeThreadSearchText(trimmedSearchQuery);

  useEffect(() => {
    const seq = ++searchSeqRef.current;
    if (trimmedSearchQuery.length < 2) {
      setContentMatchesByThreadId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchChatThreads({ query: trimmedSearchQuery, limit: 50 })
        .then((res) => {
          if (cancelled || seq !== searchSeqRef.current) return;
          const nextMap: Record<string, ThreadContentSearchMatch> = {};
          for (const match of res?.matches ?? []) {
            if (match?.threadId && !nextMap[match.threadId]) {
              nextMap[match.threadId] = match;
            }
          }
          setContentMatchesByThreadId(nextMap);
        })
        .catch((err) => {
          if (cancelled || seq !== searchSeqRef.current) return;
          console.warn('[ChatRail] search_chat_threads failed:', err);
          setContentMatchesByThreadId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
        });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedSearchQuery]);

  const filteredThreads = useMemo(() => {
    if (!normalizedQuery) return listedThreads;
    return listedThreads.filter(
      (t) =>
        matchesThreadSearch(t, trimmedSearchQuery) ||
        Boolean(contentMatchesByThreadId[t.id])
    );
  }, [listedThreads, normalizedQuery, trimmedSearchQuery, contentMatchesByThreadId]);

  const effectiveThreads = useMemo(
    () =>
      filteredThreads.map((t) => {
        const children = activeChildrenByParent.get(t.id) ?? [];
        if (children.length === 0) return t;
        const rollup = parentThreadRollupStatus(t, children);
        return {
          ...t,
          status: (rollup.effectiveStatus as ExtendedChatThread['status']) ?? t.status,
          isSettled: false,
        };
      }),
    [filteredThreads, activeChildrenByParent]
  );

  const pinnedThreads = useMemo(
    () => effectiveThreads.filter((t) => t.pinned),
    [effectiveThreads]
  );
  const recentThreads = useMemo(
    () => effectiveThreads.filter((t) => !t.pinned),
    [effectiveThreads]
  );

  const activeRecentThreads = useMemo(
    () => recentThreads.filter((t) => !isThreadSettled(t)),
    [recentThreads]
  );
  const workingThreads = useMemo(
    () => activeRecentThreads.filter((t) => t.status === 'running' || t.status === 'waiting'),
    [activeRecentThreads]
  );
  const snoozedThreads = useMemo(
    () => activeRecentThreads.filter((t) => typeof t.snoozedUntil === 'number' && t.snoozedUntil > Date.now()),
    [activeRecentThreads]
  );
  const readyThreads = useMemo(
    () =>
      activeRecentThreads.filter(
        (t) =>
          t.status !== 'running' &&
          t.status !== 'waiting' &&
          !(typeof t.snoozedUntil === 'number' && t.snoozedUntil > Date.now()),
      ),
    [activeRecentThreads]
  );
  const settledThreads = useMemo(
    () => recentThreads.filter((t) => isThreadSettled(t)),
    [recentThreads]
  );

  const [settledOpen, setSettledOpen] = useState<boolean | null>(null);
  const isSelectedInSettled = selectedThreadId
    ? settledThreads.some((t) => t.id === selectedThreadId)
    : false;
  const isSettledExpanded =
    Boolean(normalizedQuery) ||
    (settledOpen !== null
      ? settledOpen
      : activeRecentThreads.length === 0 || isSelectedInSettled);

  const rememberUndo = (action: ShelfAction, thread: ExtendedChatThread) => {
    const placement = shelfPlacement(listedThreads.map(asShelfThread), thread.id, Date.now());
    if (!placement) return;
    const next = recordShelfUndo(action, thread.id, placement, Date.now());
    undoRef.current = next;
    setShelfUndo(next);
  };

  const runUndo = () => {
    const current = undoRef.current;
    const previous = undoShelf(current, Date.now());
    undoRef.current = null;
    setShelfUndo(null);
    if (!current || !previous) return;
    if (current.action === 'Archive') {
      onRestoredThread?.(current.threadId);
      if (previous.shelf === 'pinned') onPinThread(current.threadId, true);
      return;
    }
    if (current.action === 'Pin' || current.action === 'Unpin') {
      onPinThread(current.threadId, previous.shelf === 'pinned');
    }
  };

  useEffect(() => {
    if (!shelfUndo) return;
    const timer = window.setTimeout(() => {
      undoRef.current = null;
      setShelfUndo(null);
    }, 5_000);
    const onKey = (event: KeyboardEvent) => {
      if (event.shiftKey || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      runUndo();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [shelfUndo]);

  const startRename = (thread: ExtendedChatThread, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(thread.id);
    setRenameInput(thread.title || '');
  };

  const handleSaveRename = (threadId: string, e: React.FormEvent) => {
    e.preventDefault();
    const clean = renameInput.trim();
    if (clean) {
      onRenameThread(threadId, clean);
    }
    setEditingId(null);
  };

  const renderThreadRow = (thread: ExtendedChatThread) => {
    const isSelected = thread.id === selectedThreadId;
    const activeChildren = activeChildrenByParent.get(thread.id) ?? [];
    const rollup = parentThreadRollupStatus(thread, activeChildren);
    const trailingLabel = rollup.rollupBadge ?? formatThreadTrailing(thread, Date.now(), locale);
    const childrenExpanded = activeChildren.length > 0 && !collapsedChildGroups.has(thread.id);
    const threadTitleDisplay = thread.title || t('untitled');

    if (editingId === thread.id) {
      return (
        <form
          key={thread.id}
          className="chat-rail-rename chat-rail-rename--row"
          onSubmit={(e) => handleSaveRename(thread.id, e)}
          onClick={(e) => e.stopPropagation()}
        >
          <label className="sr-only" htmlFor={`rename-${thread.id}`}>
            {t('threadTitleLabel')}
          </label>
          <input
            id={`rename-${thread.id}`}
            value={renameInput}
            maxLength={1024}
            autoFocus
            onChange={(e) => setRenameInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditingId(null);
            }}
          />
          <button type="submit" disabled={!renameInput.trim()} aria-label={t('saveThreadTitleAria')}>
            <CheckIcon size={12} />
          </button>
          <button type="button" onClick={() => setEditingId(null)} aria-label={t('cancelThreadRenameAria')}>
            <CloseIcon size={12} />
          </button>
        </form>
      );
    }

    const effectiveStatus = rollup.effectiveStatus ?? thread.status;

    const dotClass =
      effectiveStatus === 'running'
        ? 'chat-thread-row__dot chat-thread-row__dot--running'
        : effectiveStatus === 'waiting'
        ? 'chat-thread-row__dot chat-thread-row__dot--waiting'
        : isFailedThread({ status: effectiveStatus })
        ? 'chat-thread-row__dot chat-thread-row__dot--failed'
        : (thread.isWarm || thread.sessionState === 'warm')
        ? 'chat-thread-row__dot chat-thread-row__dot--warm'
        : 'chat-thread-row__dot chat-thread-row__dot--settled';

    const trailingClass =
      effectiveStatus === 'running'
        ? 'chat-thread-row__trailing chat-thread-row__trailing--running'
        : effectiveStatus === 'waiting'
        ? 'chat-thread-row__trailing chat-thread-row__trailing--waiting'
        : isFailedThread({ status: effectiveStatus })
        ? 'chat-thread-row__trailing chat-thread-row__trailing--failed'
        : 'chat-thread-row__trailing';

    const settled = activeChildren.length > 0 ? false : isThreadSettled(thread);
    const isRowRegenerating = regeneratingThreadIds
      ? regeneratingThreadIds.has(thread.id)
      : Boolean(titlePending);
    const isTitleRecentlyUpdated = Boolean(recentlyUpdatedTitleIds?.has(thread.id));
    const contentMatch = normalizedQuery ? contentMatchesByThreadId[thread.id] : undefined;
    const snippetText =
      contentMatch?.matchSource === 'content' && contentMatch.snippet?.trim()
        ? contentMatch.snippet.trim()
        : null;
    const rowHeadline = (
      <>
        {effectiveStatus === 'running' ? (
          <AgentStatusIndicator status="running" size={12} />
        ) : (
          <i aria-hidden="true" className={dotClass} />
        )}
        <BrandLogo engine={thread.provider || 'antigravity'} size={14} className="chat-thread-row__logo" />
        <span
          className={`chat-thread-row__title${
            isTitleRecentlyUpdated ? ' chat-thread-row__title--updated' : ''
          }`}
        >
          {threadTitleDisplay}
        </span>
        {(rollup.rollupBadge || effectiveStatus !== 'running') && (
          <span
            aria-hidden="true"
            className={`${trailingClass}${effectiveStatus === 'running' ? ' chat-working-live' : ''}`}
          >
            {trailingLabel}
          </span>
        )}
      </>
    );

    return (
      <div key={thread.id} className="chat-thread-item">
        <div
          className={`chat-thread-row ${isSelected ? 'chat-thread-row--selected' : ''}${
            settled ? ' chat-thread-row--settled' : ''
          }${snippetText ? ' chat-thread-row--has-snippet' : ''}`}
          data-thread-id={thread.id}
        >
          <button
            type="button"
            aria-current={isSelected ? 'page' : undefined}
            aria-label={`${threadTitleDisplay}, ${trailingLabel}`}
            className="chat-thread-row__select"
            onClick={() => {
              onSelectThread(thread.id);
              if (contentMatch?.matchedItemId) {
                requestScrollToThreadItem({
                  threadId: thread.id,
                  itemId: contentMatch.matchedItemId,
                  query: trimmedSearchQuery,
                });
              }
            }}
            onDoubleClick={(e) => startRename(thread, e)}
            title={`${thread.title} (${thread.provider})`}
          >
            {snippetText ? (
              <span className="chat-thread-row__copy">
                <span className="chat-thread-row__headline">{rowHeadline}</span>
                <span className="chat-thread-row__snippet" title={snippetText}>
                  {splitSearchSnippetSegments(snippetText, trimmedSearchQuery).map((seg, idx) =>
                    seg.highlighted ? (
                      <mark key={`m-${idx}`} className="chat-thread-row__match-mark">
                        {seg.text}
                      </mark>
                    ) : (
                      <React.Fragment key={`t-${idx}`}>{seg.text}</React.Fragment>
                    )
                  )}
                </span>
              </span>
            ) : (
              rowHeadline
            )}
          </button>

          {activeChildren.length > 0 && (
            <button
              type="button"
              className="chat-thread-row__children-toggle"
              aria-expanded={childrenExpanded}
              aria-label={
                childrenExpanded
                  ? t('collapseSubagentsFor', { title: threadTitleDisplay })
                  : t('expandSubagentsFor', { title: threadTitleDisplay })
              }
              title={childrenExpanded ? t('hideActiveSubagents') : t('showActiveSubagents')}
              onClick={(event) => {
                event.stopPropagation();
                setCollapsedChildGroups((prev) => {
                  const next = new Set(prev);
                  if (next.has(thread.id)) next.delete(thread.id);
                  else next.add(thread.id);
                  return next;
                });
              }}
            >
              <ChevronRightIcon
                size={10}
                style={{
                  transform: childrenExpanded ? 'rotate(90deg)' : 'none',
                  transition: 'transform 120ms ease',
                }}
              />
            </button>
          )}

          <span className="chat-thread-row__actions">
            {onRegenerateTitle && isSelected ? (
              <button
                type="button"
                aria-label={t('regenerateTitle')}
                title={
                  thread.titleOrigin === 'user'
                    ? t('regenerateTitlePinned')
                    : t('regenerateTitle')
                }
                disabled={disabled || isRowRegenerating}
                onClick={(event) => {
                  event.stopPropagation();
                  if (disabled || isRowRegenerating) return;
                  onRegenerateTitle(thread.id);
                }}
              >
                <RefreshIcon size={11} className={isRowRegenerating ? 'animate-spin' : undefined} />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={
                thread.pinned
                  ? t('unpinThreadAria', { title: threadTitleDisplay })
                  : t('pinThreadAria', { title: threadTitleDisplay })
              }
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                rememberUndo(thread.pinned ? 'Unpin' : 'Pin', thread);
                onPinThread(thread.id, !thread.pinned);
              }}
              title={thread.pinned ? t('unpin') : t('pinToTop')}
            >
              <PinIcon size={11} fill={thread.pinned ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              aria-label={t('archiveThreadAria', { title: threadTitleDisplay })}
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                rememberUndo('Archive', thread);
                onArchiveThread(thread.id);
              }}
              title={t('archive')}
            >
              <ArchiveIcon size={11} />
            </button>
          </span>
        </div>
        {childrenExpanded && (
          <ActiveChildRows
            parentId={thread.id}
            parentTitle={threadTitleDisplay}
            workspaceId={thread.workspaceId}
            childrenList={activeChildren}
            selectedThreadId={selectedThreadId}
            onSelectParent={onSelectThread}
          />
        )}
      </div>
    );
  };

  const shelfActionLabel = (action: ShelfAction): string => {
    if (action === 'Archive') return t('shelfUndoArchive');
    if (action === 'Pin') return t('shelfUndoPin');
    return t('shelfUndoUnpin');
  };

  return (
    <>
      <nav aria-label={t('threadsAria')} className="chat-rail">
        {/* Search / Filter input */}
        <div style={{ padding: '6px 8px', display: 'flex', alignItems: 'center', gap: '6px', borderBottom: '1px solid var(--separator)' }}>
          <SearchIcon size={12} style={{ color: 'var(--text-secondary)', flex: 'none' }} />
          <input
            type="text"
            aria-label={t('searchThreads')}
            title={t('searchThreadsTitle')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('searchThreadsPlaceholder')}
            style={{ width: '100%', background: 'transparent', border: 0, outline: 'none', fontSize: 'var(--text-caption)', color: 'var(--text-primary)', padding: '2px 0' }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}
            >
              <CloseIcon size={11} />
            </button>
          )}
        </div>

        {/* Empty state */}
        {listedThreads.length === 0 ? (
          <div className="sidebar-empty sidebar-empty--chat" style={{ padding: 'var(--space-4)', textAlign: 'center' }}>
            <p style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)', marginBottom: 'var(--space-3)' }}>
              {t('chatRailEmptyDesc')}
            </p>
            <button
              type="button"
              className="primary-button"
              onClick={() => void onNewThread()}
              disabled={disabled}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              <PlusIcon size={12} strokeWidth={2.5} />
              <span>{t('newThread')}</span>
            </button>
          </div>
        ) : (
          <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', minHeight: 0 }}>
            {/* Pinned Section */}
            {pinnedThreads.length > 0 && (
              <section className="chat-rail__band chat-rail__band--pinned" aria-label={t('pinnedThreads')}>
                <h3 className="chat-rail__band-title">{t('pinnedThreads')}</h3>
                <section className="chat-thread-list" aria-label={t('pinnedThreads')}>
                  {pinnedThreads.map(renderThreadRow)}
                </section>
              </section>
            )}

            {workingThreads.length > 0 && (
              <section className="chat-rail__band" aria-label={t('working')}>
                <h3 className="chat-rail__band-title">{t('working')}</h3>
                <section className="chat-thread-list" aria-label={t('workingThreadsAria')}>
                  {workingThreads.map(renderThreadRow)}
                </section>
              </section>
            )}

            {/* Active Recent Section */}
            {readyThreads.length > 0 && (
              <section className="chat-rail__band" aria-label={t('active')}>
                {pinnedThreads.length > 0 && <h3 className="chat-rail__band-title">{t('active')}</h3>}
                <section className="chat-thread-list" aria-label={t('activeThreadsAria')}>
                  {readyThreads.map(renderThreadRow)}
                </section>
              </section>
            )}

            {snoozedThreads.length > 0 && (
              <section className="chat-rail__band" aria-label={t('snoozed')}>
                <h3 className="chat-rail__band-title">{t('snoozed')}</h3>
                <section className="chat-thread-list" aria-label={t('snoozedThreadsAria')}>
                  {snoozedThreads.map(renderThreadRow)}
                </section>
              </section>
            )}

            {/* Settled Section */}
            {settledThreads.length > 0 && (
              <section className="chat-rail__band chat-rail__band--settled" aria-label={t('settledThreadsAria')}>
                <button
                  type="button"
                  className="chat-rail__settled-toggle"
                  onClick={() => setSettledOpen(!isSettledExpanded)}
                  aria-expanded={isSettledExpanded}
                >
                  <ChevronRightIcon
                    size={10}
                    style={{
                      transform: isSettledExpanded ? 'rotate(90deg)' : 'none',
                      transition: 'transform 120ms ease',
                      flexShrink: 0,
                    }}
                  />
                  <span className="chat-rail__band-title" style={{ margin: 0, textTransform: 'none' }}>{t('settled')}</span>
                  <span
                    style={{
                      marginLeft: 'auto',
                      fontSize: 'var(--text-badge)',
                      color: 'var(--text-faint)',
                      padding: '0 4px',
                      borderRadius: 'var(--radius-chip)',
                      background: 'var(--chip-fill)',
                    }}
                  >
                    {settledThreads.length}
                  </span>
                </button>
                {isSettledExpanded && (
                  <section className="chat-thread-list" aria-label={t('settledThreadsAria')}>
                    {settledThreads.map(renderThreadRow)}
                  </section>
                )}
              </section>
            )}

            {filteredThreads.length === 0 && searchQuery && (
              <div style={{ padding: 'var(--space-4)', textAlign: 'center', fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>
                {t('noMatchingThreadsQuery', { query: searchQuery })}
              </div>
            )}
          </div>
        )}

        {shelfUndo ? (
          <div
            className="chat-rail__undo rounded-card"
            role="status"
            style={{
              margin: '8px',
              padding: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              border: '1px solid var(--separator)',
            }}
          >
            <span>{shelfActionLabel(shelfUndo.action)}</span>
            <button type="button" className="chrome-button" onClick={runUndo}>
              {t('undo')}
            </button>
          </div>
        ) : null}

        {/* Footer: Archived chats trigger */}
        <div style={{ marginTop: 'auto', padding: 'var(--space-2)', borderTop: '1px solid var(--separator)' }}>
          <button
            type="button"
            className="chat-rail__more"
            onClick={() => setShowArchivedModal(true)}
            aria-label={t('archivedThreads')}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px', fontSize: 'var(--text-caption)', color: 'var(--text-secondary)', background: 'none', border: 'none', borderRadius: 'var(--radius-chip)', cursor: 'pointer' }}
          >
            <ArchiveIcon size={12} />
            <span>{t('archivedThreads')}</span>
          </button>
        </div>
      </nav>

      {/* Archived Chats Modal */}
      {showArchivedModal && (
        <ArchivedChatsModal
          isOpen={showArchivedModal}
          onClose={() => setShowArchivedModal(false)}
          onRestored={(restoredId) => {
            setShowArchivedModal(false);
            onRestoredThread?.(restoredId);
          }}
        />
      )}
    </>
  );
};
