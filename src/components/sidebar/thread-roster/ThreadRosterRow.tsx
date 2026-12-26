import React from 'react';
import { Waypoints } from 'lucide-react';
import { getThreadPrefetchHandlers } from '../../views/chat/session/threadPrefetch';
import { requestThreadSplit } from '../../../lib/threadSplitNav';
import { beginSnapDrag, endSnapDrag } from '../../../lib/workbench/tabSnapDragStore';
import {
  requestScrollToThreadItem,
  splitSearchSnippetSegments,
  type ThreadContentSearchMatch,
} from '../../../lib/ipc/chat';
import { unregisteredWorkingDirectoryOf } from '../../../lib/workspacePathLabel';
import { threadOrderBucketKey } from '../threadOrderPrefs';
import {
  isWorkingThreadStatus,
  parentThreadRollupStatus,
  type RosterChildCandidate,
} from '../../views/chat/threadInteraction';
import {
  ArchiveIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  PinIcon,
  RefreshIcon,
} from '../sidebarIcons';
import { BrandLogo } from '../../ui/BrandLogo';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { ActiveChildRows } from '../ActiveChildRows';
import { RosterRowDecoratorBadges } from '../../mods/RosterRowDecoratorBadges';
import {
  effectiveSidebarThreadStatus,
  engineDisplayNames,
  formatRelativeTime,
  formatThreadTrailing,
  type ChatThreadSummary,
  type SidebarChildSubagentItem,
} from '../types';
import type { AppLocale } from '../../../lib/i18n/core';
import {
  formatLocalizedRollupBadge,
  getStatusDotClass,
  getTrailingModifier,
  isThreadSettled,
  resolveThreadBranchBadge,
  type RosterThread,
  type SidebarMessageKey,
} from './threadRosterHelpers';

function renderHighlightedSnippet(snippet: string, query: string): React.ReactNode {
  return splitSearchSnippetSegments(snippet, query).map((seg, idx) =>
    seg.highlighted ? (
      <mark key={`m-${idx}`} className="chat-thread-row__match-mark">
        {seg.text}
      </mark>
    ) : (
      <React.Fragment key={`t-${idx}`}>{seg.text}</React.Fragment>
    ),
  );
}

export interface ThreadRosterRowProps {
  thread: ChatThreadSummary;
  scopeKey: string;
  nested?: boolean;
  folderName?: string;
  spaceBranch?: string | null;
  selectedThreadId?: string | null;
  menuTargetId?: string | null;
  renamingThreadId: string | null;
  renameTitle: string;
  renameInputRef: React.RefObject<HTMLInputElement>;
  onRenameTitleChange: (value: string) => void;
  onCommitRename: (e: React.FormEvent) => void;
  onCancelRename: () => void;
  openSplitSet: Set<string>;
  regeneratingThreadIds?: ReadonlySet<string>;
  recentlyUpdatedTitleIds?: ReadonlySet<string>;
  titlePending: boolean;
  query: string;
  trimmedSearchQuery: string;
  contentMatchesByThreadId: Record<string, ThreadContentSearchMatch>;
  activeChildrenByParent: Map<string, RosterChildCandidate[]>;
  expandedChildGroups: Set<string>;
  onToggleChildGroup: (threadId: string) => void;
  workspaceNameById: Map<string, string>;
  locale: AppLocale;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  onSelectThread?: (id: string) => void;
  onOpenThreadMenu: (thread: ChatThreadSummary, e: React.MouseEvent) => void;
  onRegenerateTitle?: (threadId: string) => void;
  onChangePin: (thread: RosterThread, pinned: boolean) => void;
  onArchiveThread?: (thread: RosterThread) => void;
  canArchive: boolean;
  threadDragState: {
    threadId: string;
    targetThreadId?: string | null;
    dropPosition?: string | null;
  } | null;
  registerThreadRowRef: (threadId: string, el: HTMLDivElement | null) => void;
  handleThreadRowPointerDown: (
    meta: { threadId: string; title: string; provider?: string; workspaceId?: string | null; bucketKey: string },
    e: React.PointerEvent<HTMLDivElement>,
  ) => void;
  shouldClaimThreadDragStart: (threadId: string, e: React.DragEvent<HTMLDivElement>) => boolean;
}

export const ThreadRosterRow: React.FC<ThreadRosterRowProps> = ({
  thread,
  scopeKey,
  nested = false,
  folderName,
  spaceBranch,
  selectedThreadId,
  menuTargetId,
  renamingThreadId,
  renameTitle,
  renameInputRef,
  onRenameTitleChange,
  onCommitRename,
  onCancelRename,
  openSplitSet,
  regeneratingThreadIds,
  recentlyUpdatedTitleIds,
  titlePending,
  query,
  trimmedSearchQuery,
  contentMatchesByThreadId,
  activeChildrenByParent,
  expandedChildGroups,
  onToggleChildGroup,
  workspaceNameById,
  locale,
  t,
  onSelectThread,
  onOpenThreadMenu,
  onRegenerateTitle,
  onChangePin,
  onArchiveThread,
  canArchive,
  threadDragState,
  registerThreadRowRef,
  handleThreadRowPointerDown,
  shouldClaimThreadDragStart,
}) => {
  const isSelected = thread.id === selectedThreadId;
  const isPinned = Boolean(thread.isPinned || thread.pinned);
  const isMenuOpen = menuTargetId === thread.id;
  const activeChildren = activeChildrenByParent.get(thread.id) ?? [];
  const displayThreadStatus = effectiveSidebarThreadStatus(thread);
  const rollup = parentThreadRollupStatus({ ...thread, status: displayThreadStatus }, activeChildren);
  const effectiveStatus = (rollup.effectiveStatus as ChatThreadSummary['status']) ?? displayThreadStatus;
  const rollupLabel = formatLocalizedRollupBadge(rollup, t);
  const trailingText =
    rollupLabel ?? formatThreadTrailing({ ...thread, status: effectiveStatus }, undefined, locale);
  const trailingMod = getTrailingModifier(effectiveStatus);
  const childrenExpanded = activeChildren.length > 0 && expandedChildGroups.has(thread.id);
  const rosterThread = thread as RosterThread;
  const relativeTimestamp = thread.updatedAtUnixMs
    ? formatRelativeTime(thread.updatedAtUnixMs, undefined, locale)
    : '';
  const statusMetaLabel =
    rollupLabel ??
    (effectiveStatus === 'waiting'
      ? t('statusNeedsYou')
      : effectiveStatus === 'error'
        ? t('statusFailed')
        : thread.hasContent === false
          ? t('statusDraft')
          : '');
  const unregisteredDir = !nested ? unregisteredWorkingDirectoryOf(thread) : null;
  const workspaceMetaLabel = !nested
    ? thread.workspaceId
      ? workspaceNameById.get(thread.workspaceId)
      : unregisteredDir?.name
    : undefined;
  const branchBadge = resolveThreadBranchBadge(rosterThread, spaceBranch);
  const engineLabel = thread.provider ? engineDisplayNames[thread.provider] || thread.provider : '';
  const diffstatLabel =
    rosterThread.diffstat && (rosterThread.diffstat.added || rosterThread.diffstat.removed)
      ? `+${rosterThread.diffstat.added ?? 0} -${rosterThread.diffstat.removed ?? 0}`
      : '';
  const hasMetaRow = Boolean(
    statusMetaLabel || workspaceMetaLabel || branchBadge || engineLabel || diffstatLabel,
  );

  if (renamingThreadId === thread.id) {
    return (
      <form
        aria-label={t('renameEntityAria', { name: thread.title })}
        className="chat-rail-rename"
        onSubmit={onCommitRename}
      >
        <label className="sr-only" htmlFor={`rename-${thread.id}`}>
          {t('threadTitleLabel')}
        </label>
        <input
          id={`rename-${thread.id}`}
          maxLength={1024}
          ref={renameInputRef}
          value={renameTitle}
          onChange={(e) => onRenameTitleChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onCancelRename();
            }
          }}
        />
        <button
          aria-label={t('saveThreadTitleAria')}
          disabled={renameTitle.trim().length === 0}
          type="submit"
        >
          <CheckIcon size={12} />
        </button>
        <button
          aria-label={t('cancelThreadRenameAria')}
          type="button"
          onClick={onCancelRename}
        >
          <CloseIcon size={12} />
        </button>
      </form>
    );
  }

  const isSettled = activeChildren.length > 0 ? false : isThreadSettled(thread);
  const isInSplit = !isSelected && openSplitSet.size > 1 && openSplitSet.has(thread.id);
  const isRowRegenerating = regeneratingThreadIds
    ? regeneratingThreadIds.has(thread.id)
    : Boolean(titlePending);
  const isTitleRecentlyUpdated = Boolean(recentlyUpdatedTitleIds?.has(thread.id));
  const contentMatch = query ? contentMatchesByThreadId[thread.id] : undefined;
  const snippetText =
    contentMatch?.matchSource === 'content' && contentMatch.snippet?.trim()
      ? contentMatch.snippet.trim()
      : null;

  const rowClassName = `chat-thread-row${isSelected ? ' chat-thread-row--selected chat-thread-row--active' : ''}${
    isInSplit ? ' chat-thread-row--in-split' : ''
  }${nested ? ' chat-thread-row--nested' : ''}${
    isMenuOpen ? ' chat-thread-row--menu-open' : ''
  }${isSettled ? ' chat-thread-row--settled' : ''}${
    hasMetaRow ? ' chat-thread-row--two-line' : ''
  }${snippetText ? ' chat-thread-row--has-snippet' : ''}`;

  const enrichedActiveChildren: SidebarChildSubagentItem[] = childrenExpanded
    ? activeChildren.map((child) => {
        const subRef = child as SidebarChildSubagentItem;
        const match = thread.activeSubagents?.find(
          (sub) =>
            (subRef.subagentId && sub.subagentId === subRef.subagentId) ||
            (subRef.childThreadId && sub.childThreadId === subRef.childThreadId) ||
            (sub.subagentId && sub.subagentId === child.id),
        );
        if (!match) return subRef;
        return {
          ...subRef,
          latestActivity: subRef.latestActivity ?? match.latestActivity ?? null,
          model: subRef.model ?? match.model ?? null,
          stepCount: subRef.stepCount ?? match.stepCount ?? null,
        };
      })
    : [];

  const bucketKey = threadOrderBucketKey(
    scopeKey,
    isWorkingThreadStatus(effectiveStatus) ? 'working' : 'finished',
  );
  const isDraggingThisThread = threadDragState?.threadId === thread.id;
  const threadDropPosition =
    threadDragState?.targetThreadId === thread.id
      ? (threadDragState.dropPosition ?? undefined)
      : undefined;

  return (
    <div
      className="chat-thread-item"
      data-dragging={isDraggingThisThread ? 'true' : undefined}
      data-drop-position={threadDropPosition}
    >
      <div
        ref={(el) => registerThreadRowRef(thread.id, el)}
        className={rowClassName}
        data-thread-id={thread.id}
        data-active={isSelected ? 'true' : undefined}
        data-unread={thread.unread ? 'true' : undefined}
        draggable={true}
        onPointerDown={(e) =>
          handleThreadRowPointerDown(
            {
              threadId: thread.id,
              title: thread.title,
              provider: thread.provider,
              workspaceId: thread.workspaceId ?? null,
              bucketKey,
            },
            e,
          )
        }
        onDragStart={(e) => {
          if (shouldClaimThreadDragStart(thread.id, e)) return;
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('application/x-kite-thread', thread.id);
          e.dataTransfer.setData('text/plain', thread.id);
          beginSnapDrag(
            {
              kind: 'thread',
              sourceSurface: 'sidebar',
              title: thread.title || 'Thread',
              threadId: thread.id,
              workspaceId: thread.workspaceId ?? null,
            },
            e.clientX ?? 0,
            e.clientY ?? 0,
          );
        }}
        onDragEnd={() => {
          endSnapDrag();
        }}
      >
        <button
          type="button"
          aria-current={isSelected ? 'page' : undefined}
          aria-expanded={isMenuOpen}
          aria-haspopup="menu"
          aria-label={`${thread.title}, ${trailingText}`}
          className="chat-thread-row__select"
          {...getThreadPrefetchHandlers(thread.id)}
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              e.stopPropagation();
              requestThreadSplit({
                action: 'open-in-split',
                threadId: thread.id,
                axis: 'vertical',
              });
              return;
            }
            onSelectThread?.(thread.id);
            if (contentMatch?.matchedItemId) {
              requestScrollToThreadItem({
                threadId: thread.id,
                itemId: contentMatch.matchedItemId,
                query: trimmedSearchQuery,
              });
            }
          }}
          onContextMenu={(e) => onOpenThreadMenu(thread, e)}
          title={
            folderName
              ? `${thread.title} · ${folderName}`
              : unregisteredDir
                ? `${thread.title} · ${unregisteredDir.path}`
                : thread.title
          }
        >
          <span className="chat-thread-row__lead" aria-hidden="true">
            {effectiveStatus === 'running' ? (
              <AgentStatusIndicator status="running" size={12} />
            ) : (
              <i
                aria-hidden="true"
                className={getStatusDotClass(effectiveStatus, Boolean(thread.unread))}
                data-unread={thread.unread ? 'true' : undefined}
              />
            )}
          </span>
          <span className="chat-thread-row__copy">
            <span className="chat-thread-row__headline">
              <BrandLogo
                engine={thread.provider || 'antigravity'}
                size={13}
                className="chat-thread-row__logo"
              />
              <span
                className={`chat-thread-row__title${
                  isTitleRecentlyUpdated ? ' chat-thread-row__title--updated' : ''
                }`}
              >
                {thread.title}
              </span>
              {relativeTimestamp ? (
                <span
                  aria-hidden="true"
                  className="chat-thread-row__trailing chat-thread-row__timestamp"
                >
                  {relativeTimestamp}
                </span>
              ) : null}
            </span>
            {hasMetaRow ? (
              <span className="chat-thread-row__meta">
                {statusMetaLabel ? (
                  <span className={`chat-thread-row__status${trailingMod}`}>
                    {statusMetaLabel}
                  </span>
                ) : null}
                {workspaceMetaLabel ? (
                  <span
                    className="chat-thread-row__workspace-tag"
                    title={
                      unregisteredDir
                        ? t('unregisteredFolderTooltip', { path: unregisteredDir.path })
                        : undefined
                    }
                  >
                    {workspaceMetaLabel}
                  </span>
                ) : null}
                {branchBadge ? (
                  <span
                    className="chat-thread-row__branch"
                    data-testid={`thread-branch-${thread.id}`}
                    title={branchBadge.title}
                  >
                    {branchBadge.label}
                  </span>
                ) : null}
                {engineLabel ? (
                  <span className="chat-thread-row__engine">{engineLabel}</span>
                ) : null}
                {diffstatLabel ? (
                  <span className="chat-thread-row__diff">{diffstatLabel}</span>
                ) : null}
              </span>
            ) : null}
            {snippetText ? (
              <span className="chat-thread-row__snippet" title={snippetText}>
                {renderHighlightedSnippet(snippetText, trimmedSearchQuery)}
              </span>
            ) : null}
          </span>
        </button>

        <RosterRowDecoratorBadges
          slot="thread-row.badge"
          entityId={thread.id}
          workspaceId={thread.workspaceId}
          mode="chat"
        />

        {activeChildren.length > 0 && (
          <button
            type="button"
            className="chat-thread-row__children-toggle"
            aria-expanded={childrenExpanded}
            aria-label={
              childrenExpanded
                ? t('collapseSubagentsAria', { title: thread.title })
                : t('expandSubagentsAria', { title: thread.title })
            }
            title={childrenExpanded ? t('hideActiveSubagents') : t('showActiveSubagents')}
            onClick={(event) => {
              event.stopPropagation();
              onToggleChildGroup(thread.id);
            }}
          >
            <Waypoints size={10} aria-hidden="true" />
            <span className="chat-thread-row__children-count">{activeChildren.length}</span>
            <ChevronRightIcon
              size={10}
              className={`chat-thread-row__children-chevron${
                childrenExpanded ? ' chat-thread-row__children-chevron--open' : ''
              }`}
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
                  ? t('regenerateTitleManualPinned')
                  : t('regenerateTitle')
              }
              disabled={isRowRegenerating}
              onClick={(event) => {
                event.stopPropagation();
                if (isRowRegenerating) return;
                onRegenerateTitle(thread.id);
              }}
            >
              <RefreshIcon size={11} className={isRowRegenerating ? 'animate-spin' : undefined} />
            </button>
          ) : null}
          <button
            type="button"
            aria-pressed={isPinned}
            data-pinned={isPinned ? 'true' : undefined}
            aria-label={
              isPinned
                ? t('unpinNamed', { name: thread.title })
                : t('pinNamed', { name: thread.title })
            }
            onClick={(e) => {
              e.stopPropagation();
              onChangePin(rosterThread, !isPinned);
            }}
            title={isPinned ? t('unpin') : t('pinToTop')}
          >
            <PinIcon size={12} filled={isPinned} />
          </button>
          {canArchive ? (
            <button
              type="button"
              aria-label={t('archiveNamedAria', { title: thread.title })}
              onClick={(event) => {
                event.stopPropagation();
                onArchiveThread?.(rosterThread);
              }}
              title={t('archive')}
            >
              <ArchiveIcon size={12} />
            </button>
          ) : null}
        </span>
      </div>

      {childrenExpanded ? (
        <ActiveChildRows
          parentId={thread.id}
          parentTitle={thread.title}
          workspaceId={thread.workspaceId}
          childrenList={enrichedActiveChildren}
          selectedThreadId={selectedThreadId}
          onSelectParent={onSelectThread}
        />
      ) : null}
    </div>
  );
};
