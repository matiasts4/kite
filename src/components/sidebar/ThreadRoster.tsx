import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import type { SidebarMode } from '../../lib/templates/surfaceSlotTypes';
import './sidebar-layout-modes.css';
import type { Workspace } from '../../types';
import { effectiveSidebarThreadStatus, type ChatThreadSummary, type ContextMenuState } from './types';
import type { ThreadStatusFilter } from './SidebarQuickNav';
import {
  THREAD_GRID_CHANGED_EVENT,
  type ThreadGridChangedDetail,
} from '../../lib/threadSplitNav';
import {
  normalizeThreadSearchText,
  type ThreadContentSearchMatch,
} from '../../lib/ipc/chat';
import { readCachedSavedGrid } from '../views/chat/hooks/useChatGridPersistence';
import { ChevronRightIcon, PlusIcon } from './sidebarIcons';
import {
  applyWorkspaceOptimisticOrder,
  moveWorkspaceAction,
  renameWorkspaceAction,
  splitWorkspacesByPin,
  type WorkspaceWithSsh,
} from './workspaceMenuHelpers';
import { useWorkspaceReorderDrag, WorkspaceDragGhost } from './useWorkspaceReorderDrag';
import {
  readThreadManualOrderMap,
  reorderThreadIds,
  updateThreadBucketOrder,
  type ThreadOrderBucketMap,
} from './threadOrderPrefs';
import { useThreadReorderDrag, ThreadDragGhost } from './useThreadReorderDrag';
import { useRemoteNodes } from '../../hooks/useRemoteNodes';
import { useAllRemoteThreadSummaries } from '../../lib/remote/remoteNodeStore';
import './sidebar-pro.css';
import './sidebar-agents-band.css';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import {
  groupActiveChildrenByParent,
  parentThreadRollupStatus,
  resolveThreadCompletedTimestamp,
  resolveThreadSortTimestamp,
  visibleRosterThreads,
} from '../views/chat/threadInteraction';
import {
  buildVisibleGroupIdsByBucket,
  formatUndoActionLabel,
  groupLocalRosterThreads,
  groupRemoteThreadsForRoster,
  isThreadSettled,
  MAX_COLLAPSED_WORKSPACE_THREADS,
  remoteRosterEntryToTriageThread,
  type RemoteRosterEntry,
  type RosterThread,
} from './thread-roster/threadRosterHelpers';
import { ThreadRosterRow } from './thread-roster/ThreadRosterRow';
import {
  openRemoteThreadContextMenu,
  RemoteOnlyProjectGroup,
  RemoteThreadRosterRow,
} from './thread-roster/RemoteThreadRosterRow';
import { WorkspaceSpaceBranch, type WorkspaceMergedItem } from './thread-roster/WorkspaceSpaceBranch';
import { mergeWorkspaceRosterItems } from './thread-roster/workspaceBranchGroups';
import { TriageInboxView } from './thread-roster/TriageInboxView';
import { ThreadRosterBottomDock, ThreadRosterToolbar } from './thread-roster/ThreadRosterToolbar';
import {
  openThreadRosterContextMenu,
  openWorkspaceRosterContextMenu,
} from './thread-roster/threadRosterContextMenus';
import { useTriageInboxController } from './thread-roster/useTriageInboxController';
import { useThreadRosterUndo } from './thread-roster/useThreadRosterUndo';
import { useThreadSearchAndExpansion } from './thread-roster/useThreadSearchAndExpansion';

export { MAX_COLLAPSED_WORKSPACE_THREADS, isThreadSettled };
export type { RosterThread };

export interface ThreadRosterProps {
  threads: RosterThread[];
  workspaces?: Workspace[];
  workspaceGitSummaries?: Record<string, { branch: string | null; changedCount: number }>;
  sidebarMode?: SidebarMode;
  selectedThreadId?: string | null;
  onSelectThread?: (id: string) => void;
  onNewChat?: () => void;
  onNewChatInWorkspace?: (workspaceId: string) => void;
  onAddWorkspace?: () => void;
  onCopyWorkspacePath?: (id: string) => void;
  onTogglePinWorkspace?: (id: string, pinned: boolean) => void;
  onRenameWorkspace?: (id: string, newName: string) => void;
  onRemoveWorkspaceFromList?: (id: string) => void;
  onMoveWorkspace?: (workspaceId: string, toIndex: number) => void;
  onRevealWorkspace?: (workspaceId: string) => void;
  readOnly?: boolean;
  onTogglePinThread?: (id: string, pinned: boolean) => void;
  onRenameThread?: (id: string, newTitle: string) => void;
  onArchiveThread?: (id: string) => void;
  onDeleteThread?: (id: string) => void;
  onRestoreThread?: (id: string) => void;
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingThreadIds?: ReadonlySet<string>;
  recentlyUpdatedTitleIds?: ReadonlySet<string>;
  titlePending?: boolean;
  onOpenArchivedChats?: () => void;
  archivedCount?: number;
  onOpenMenu?: (menu: ContextMenuState) => void;
  onOpenContextMenu?: (menu: ContextMenuState) => void;
  contextMenuTargetId?: string | null;
  activeContextMenuTargetId?: string | null;
  statusFilter?: ThreadStatusFilter;
  onStatusFilterChange?: (filter: ThreadStatusFilter) => void;
  renderAgentsBand?: (ctx: { searchQuery: string; statusFilter: ThreadStatusFilter }) => React.ReactNode;
  onOpenRoutines?: () => void;
  routinesOpen?: boolean;
  onOpenCampaigns?: () => void;
  campaignsOpen?: boolean;
  campaignsReadyCount?: number;
  selectedRemoteThreadKey?: string | null;
  onSelectRemoteThread?: (detail: { nodeId: string; workspaceId?: string; threadId: string }) => void;
}

const ThreadRosterInner: React.FC<ThreadRosterProps> = ({
  threads,
  workspaces = [],
  workspaceGitSummaries,
  sidebarMode,
  selectedThreadId,
  onSelectThread,
  onNewChat,
  onNewChatInWorkspace,
  onAddWorkspace,
  onCopyWorkspacePath,
  onTogglePinWorkspace,
  onRenameWorkspace,
  onRemoveWorkspaceFromList,
  onMoveWorkspace,
  onRevealWorkspace,
  readOnly = false,
  onTogglePinThread,
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
  onRestoreThread,
  onRegenerateTitle,
  regeneratingThreadIds,
  recentlyUpdatedTitleIds,
  titlePending = false,
  onOpenArchivedChats,
  archivedCount,
  onOpenMenu,
  onOpenContextMenu,
  contextMenuTargetId,
  activeContextMenuTargetId,
  statusFilter,
  onStatusFilterChange,
  renderAgentsBand,
  onOpenRoutines,
  routinesOpen = false,
  onOpenCampaigns: _onOpenCampaigns,
  campaignsOpen: _campaignsOpen = false,
  campaignsReadyCount: _campaignsReadyCount = 0,
  selectedRemoteThreadKey = null,
  onSelectRemoteThread,
}) => {
  const { t, locale } = useMessages(sidebarNavigationMessages);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renamingWorkspaceId, setRenamingWorkspaceId] = useState<string | null>(null);
  const [renameWorkspaceValue, setRenameWorkspaceValue] = useState('');
  const [workspaceOrder, setWorkspaceOrder] = useState<string[] | null>(null);
  const [threadManualOrderMap, setThreadManualOrderMap] = useState<ThreadOrderBucketMap>(() =>
    readThreadManualOrderMap(),
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [contentMatchesByThreadId, setContentMatchesByThreadId] = useState<
    Record<string, ThreadContentSearchMatch>
  >({});
  const [internalFilter, setInternalFilter] = useState<ThreadStatusFilter>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const isControlledFilter = statusFilter !== undefined;
  const effectiveStatusFilter: ThreadStatusFilter = isControlledFilter
    ? statusFilter
    : internalFilter;
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const wsRenameInputRef = useRef<HTMLInputElement | null>(null);
  const closingWsMenuRef = useRef<string | null>(null);
  const [openSplitThreadIds, setOpenSplitThreadIds] = useState<string[]>(
    () => readCachedSavedGrid()?.threadIds ?? [],
  );
  const openSplitSet = React.useMemo(() => new Set(openSplitThreadIds), [openSplitThreadIds]);

  useEffect(() => {
    const onGridChanged = (event: Event) => {
      const detail = (event as CustomEvent<ThreadGridChangedDetail>).detail;
      if (!detail || !Array.isArray(detail.openThreadIds)) return;
      setOpenSplitThreadIds(detail.openThreadIds);
    };
    window.addEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
    return () => window.removeEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
  }, []);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (filterMenuRef.current?.contains(event.target as Node)) return;
      setFilterMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFilterMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [filterMenuOpen]);

  const selectStatusFilter = (next: ThreadStatusFilter) => {
    if (!isControlledFilter) setInternalFilter(next);
    onStatusFilterChange?.(next);
    setFilterMenuOpen(false);
  };

  const { nodes: remoteNodes } = useRemoteNodes();
  const remoteNodeEntries = useAllRemoteThreadSummaries(remoteNodes);
  const [collapsedRemoteProjects, setCollapsedRemoteProjects] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedChildGroups, setExpandedChildGroups] = useState<Set<string>>(() => new Set());
  const workingAnchorRef = useRef<Map<string, number>>(new Map());
  const activeChildrenByParent = React.useMemo(
    () => groupActiveChildrenByParent(threads),
    [threads],
  );

  const runningThreadsCount = React.useMemo(() => {
    let count = 0;
    for (const thread of threads) {
      if (thread.sideChat || (thread.parentThreadId && thread.startedByAgent)) continue;
      const activeChildren = activeChildrenByParent.get(thread.id) ?? [];
      const displayStatus = effectiveSidebarThreadStatus(thread);
      const status =
        activeChildren.length > 0
          ? parentThreadRollupStatus({ ...thread, status: displayStatus }, activeChildren).effectiveStatus
          : displayStatus;
      if (status === 'running') count += 1;
    }
    for (const { entry } of remoteNodeEntries) {
      const liveRunIds = new Set(
        entry.liveRuns
          .filter((run) => run?.threadId && (run.status === undefined || run.status === 'running'))
          .map((run) => run.threadId!),
      );
      for (const summary of entry.threads) {
        if (liveRunIds.has(summary.id) || summary.status === 'running') {
          count += 1;
        }
      }
    }
    return count;
  }, [threads, activeChildrenByParent, remoteNodeEntries]);

  const searchShortcut =
    typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent)
      ? '⌘F'
      : 'Ctrl+F';
  const liveBadgeLabel =
    locale === 'es' ? `${runningThreadsCount} en vivo` : `${runningThreadsCount} live`;

  const listedThreads = React.useMemo(() => visibleRosterThreads(threads), [threads]);
  const openMenu = onOpenMenu ?? onOpenContextMenu;
  const menuTargetId = contextMenuTargetId ?? activeContextMenuTargetId;
  const trimmedSearchQuery = searchQuery.trim();
  const query = normalizeThreadSearchText(trimmedSearchQuery);

  const {
    pinnedThreads,
    snoozedThreads,
    activeOtherThreads,
    settledOtherThreads,
    workspaceThreadsById,
    fullBucketsByKey,
    totalVisibleCount,
  } = React.useMemo(
    () =>
      groupLocalRosterThreads({
        listedThreads,
        workspaces,
        query,
        trimmedSearchQuery,
        contentMatchesByThreadId,
        effectiveStatusFilter,
        activeChildrenByParent,
        threadManualOrderMap,
        workingAnchorMap: workingAnchorRef.current,
      }),
    [
      listedThreads,
      workspaces,
      query,
      trimmedSearchQuery,
      contentMatchesByThreadId,
      effectiveStatusFilter,
      activeChildrenByParent,
      threadManualOrderMap,
    ],
  );

  const {
    contentMatchesByThreadId: syncedContentMatches,
    expandedWorkspaces,
    setExpandedWorkspaces,
    expandedWorkspaceThreadLists,
    setExpandedWorkspaceThreadLists,
  } = useThreadSearchAndExpansion({
    threads,
    workspaces,
    selectedThreadId,
    trimmedSearchQuery,
    workspaceThreadsById,
  });

  useEffect(() => {
    setContentMatchesByThreadId(syncedContentMatches);
  }, [syncedContentMatches]);

  useEffect(() => {
    if (renamingThreadId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingThreadId]);

  useEffect(() => {
    if (renamingWorkspaceId && wsRenameInputRef.current) {
      wsRenameInputRef.current.focus({ preventScroll: true });
      wsRenameInputRef.current.select();
    }
  }, [renamingWorkspaceId]);

  useEffect(() => {
    setWorkspaceOrder(null);
  }, [workspaces]);

  const effectiveWorkspaces = React.useMemo(() => {
    if (!workspaceOrder) return workspaces;
    const byId = new Map(workspaces.map((ws) => [ws.id, ws]));
    const ordered = workspaceOrder.flatMap((id) => {
      const ws = byId.get(id);
      return ws ? [ws] : [];
    });
    return ordered.length === workspaces.length ? ordered : workspaces;
  }, [workspaces, workspaceOrder]);

  const { pinnedWorkspaces, unpinnedWorkspaces, orderedWorkspaces } = React.useMemo(
    () => splitWorkspacesByPin(effectiveWorkspaces),
    [effectiveWorkspaces],
  );

  const { dragState, registerHeaderRef, isWorkspaceDraggable, handleHeaderPointerDown } =
    useWorkspaceReorderDrag({
      enabled: !readOnly && !renamingWorkspaceId,
      rawWorkspaces: workspaces,
      pinnedWorkspaces,
      unpinnedWorkspaces,
      ignoreSelector: '.workspace-item__actions, .kite-row-decorator-badges, input, textarea',
      onReorder: (draggedId, targetId, toRawIndex) => {
        const next = applyWorkspaceOptimisticOrder(
          effectiveWorkspaces.map((item) => item.id),
          draggedId,
          targetId,
        );
        if (next) setWorkspaceOrder(next);
        void moveWorkspaceAction(draggedId, toRawIndex, onMoveWorkspace);
      },
    });

  const localCandidates = React.useMemo(
    () =>
      workspaces.map((ws) => ({
        id: ws.id,
        displayName: ws.displayName,
        path: (ws as { path?: string | null }).path ?? ws.id,
        gitRemote: (ws as { gitRemote?: string | null }).gitRemote ?? null,
      })),
    [workspaces],
  );

  const { remoteThreadsByLocalWorkspace, remoteOnlyProjects } = React.useMemo(
    () =>
      groupRemoteThreadsForRoster({
        remoteNodeEntries,
        localCandidates,
        effectiveStatusFilter,
        query,
      }),
    [remoteNodeEntries, localCandidates, effectiveStatusFilter, query],
  );

  const [settledOpen, setSettledOpen] = useState<boolean>(false);
  const isSettledExpanded = Boolean(query) || settledOpen;
  const layoutStructure = useEffectiveLayoutStructure();
  const effectiveSidebarMode: SidebarMode = sidebarMode ?? layoutStructure.sidebarMode;
  const isTriageInboxMode = effectiveSidebarMode === 'triage-inbox';

  const remoteTriageThreads = React.useMemo<RosterThread[]>(() => {
    if (!isTriageInboxMode) return [];
    const untitled = t('remoteSidebarUntitledThread');
    const out: RosterThread[] = [];
    for (const [localWsId, items] of remoteThreadsByLocalWorkspace.entries()) {
      for (const item of items) {
        out.push(remoteRosterEntryToTriageThread(item, localWsId, untitled));
      }
    }
    for (const project of remoteOnlyProjects) {
      for (const item of project.threads) {
        out.push(remoteRosterEntryToTriageThread(item, null, untitled));
      }
    }
    return out;
  }, [isTriageInboxMode, remoteThreadsByLocalWorkspace, remoteOnlyProjects, t]);

  const triage = useTriageInboxController({
    isTriageInboxMode,
    listedThreads,
    remoteTriageThreads,
    query,
    trimmedSearchQuery,
    contentMatchesByThreadId,
    effectiveStatusFilter,
    activeChildrenByParent,
  });

  const workspaceNameById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) map.set(ws.id, ws.displayName);
    return map;
  }, [workspaces]);

  const visibleGroupIdsByBucket = React.useMemo(
    () =>
      buildVisibleGroupIdsByBucket({
        fullBucketsByKey,
        workspaceThreadsById,
        query,
        expandedWorkspaceThreadLists,
      }),
    [fullBucketsByKey, workspaceThreadsById, query, expandedWorkspaceThreadLists],
  );

  const {
    dragState: threadDragState,
    registerRowRef: registerThreadRowRef,
    handleRowPointerDown: handleThreadRowPointerDown,
    shouldClaimDragStart: shouldClaimThreadDragStart,
  } = useThreadReorderDrag({
    enabled: !readOnly && !renamingThreadId && !query && effectiveStatusFilter === 'all',
    visibleGroupIdsByBucket,
    ignoreSelector:
      '.chat-thread-row__actions, .chat-thread-row__children-toggle, .kite-row-decorator-badges, input, textarea',
    onReorder: (bucketKey, draggedId, _targetId, targetIndex) => {
      const bucketThreads = fullBucketsByKey.get(bucketKey);
      if (!bucketThreads || bucketThreads.length < 2) return;
      const nextIds = reorderThreadIds(
        bucketThreads.map((item) => item.id),
        draggedId,
        targetIndex,
      );
      if (!nextIds) return;
      const isWorkingBucket = bucketKey.endsWith(':working');
      const getTs = (item: RosterThread) =>
        isWorkingBucket
          ? resolveThreadSortTimestamp(item, (id) => workingAnchorRef.current.get(id))
          : resolveThreadCompletedTimestamp(item);
      const watermarkMs = bucketThreads.reduce((max, item) => Math.max(max, getTs(item)), 0);
      setThreadManualOrderMap((prev) =>
        updateThreadBucketOrder(prev, bucketKey, nextIds, watermarkMs),
      );
    },
  });

  const { shelfUndo, runUndo, changePin, archiveThread } = useThreadRosterUndo({
    listedThreads,
    onTogglePinThread,
    onArchiveThread,
    onDeleteThread,
    onRestoreThread,
  });

  const useLatest = <T extends (...args: any[]) => any>(fn: T): T => {
    const ref = useRef(fn);
    ref.current = fn;
    return useCallback(((...args: Parameters<T>) => ref.current(...args)) as T, []);
  };
  const useOptLatest = <T extends (...args: any[]) => any>(fn: T | undefined): T | undefined => {
    const ref = useRef(fn);
    ref.current = fn;
    const stable = useCallback(((...args: Parameters<T>) => ref.current?.(...args)) as T, []);
    return fn ? stable : undefined;
  };

  const handleCommitRename = useLatest((e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingThreadId) return;
    const clean = renameTitle.trim();
    if (clean) onRenameThread?.(renamingThreadId, clean);
    setRenamingThreadId(null);
  });
  const commitWorkspaceRename = useLatest((wsId: string) => {
    const trimmed = renameWorkspaceValue.trim();
    if (trimmed) void renameWorkspaceAction(wsId, trimmed, onRenameWorkspace);
    setRenamingWorkspaceId(null);
  });
  const handleOpenWorkspaceMenu = useLatest(
    (ws: WorkspaceWithSsh, event: React.MouseEvent, anchorRect?: DOMRect) =>
      openWorkspaceRosterContextMenu({
        ws, event, anchorRect, openMenu, workspaces, effectiveWorkspaces,
        pinnedWorkspaces, unpinnedWorkspaces, readOnly, locale, t,
        onNewChatInWorkspace, onNewChat, onTogglePinWorkspace, onMoveWorkspace,
        onRevealWorkspace, onCopyWorkspacePath, onRemoveWorkspaceFromList,
        setWorkspaceOrder, setRenamingWorkspaceId, setRenameWorkspaceValue,
      }),
  );
  const handleOpenThreadMenu = useLatest((thread: ChatThreadSummary, event: React.MouseEvent) =>
    openThreadRosterContextMenu({
      thread, event, openMenu, t, setRenamingThreadId, setRenameTitle,
      onRegenerateTitle, regeneratingThreadIds, titlePending, onTogglePinThread,
      onChangePin: changePin, onArchiveThread, onDeleteThread, onArchive: archiveThread,
    }),
  );
  const stableSelectThread = useOptLatest(onSelectThread);
  const stableRegenerateTitle = useOptLatest(onRegenerateTitle);
  const stableChangePin = useLatest(changePin);
  const stableArchiveThread = useLatest(archiveThread);
  const stableNewChat = useOptLatest(onNewChat);
  const stableNewChatInWorkspace = useOptLatest(onNewChatInWorkspace);
  const stableSelectRemoteThread = useOptLatest(onSelectRemoteThread);
  const stableRemoteThreadContextMenu = useLatest(
    (entryItem: RemoteRosterEntry, e: React.MouseEvent) =>
      openRemoteThreadContextMenu({ item: entryItem, event: e, openMenu, onSelectRemoteThread, t }),
  );
  const stableRegisterThreadRowRef = useLatest(registerThreadRowRef);
  const stableHandleThreadRowPointerDown = useLatest(handleThreadRowPointerDown);
  const stableShouldClaimThreadDragStart = useLatest(shouldClaimThreadDragStart);
  const stableRegisterHeaderRef = useLatest(registerHeaderRef);
  const stableHandleHeaderPointerDown = useLatest(handleHeaderPointerDown);

  const handleToggleChildGroup = useCallback((threadId: string) => {
    setExpandedChildGroups((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  }, []);
  const handleCancelRename = useCallback(() => setRenamingThreadId(null), []);
  const handleCancelWorkspaceRename = useCallback(() => setRenamingWorkspaceId(null), []);
  const handleToggleWorkspace = useCallback((wsId: string) => {
    setExpandedWorkspaces((prev) => {
      const next = new Set(prev);
      if (next.has(wsId)) next.delete(wsId);
      else next.add(wsId);
      return next;
    });
  }, [setExpandedWorkspaces]);
  const handleToggleWorkspaceThreadList = useCallback((wsId: string) => {
    setExpandedWorkspaceThreadLists((prev) => {
      const next = new Set(prev);
      if (next.has(wsId)) next.delete(wsId);
      else next.add(wsId);
      return next;
    });
  }, [setExpandedWorkspaceThreadLists]);
  const handleToggleRemoteProject = useCallback((projectKey: string) => {
    setCollapsedRemoteProjects((prev) => {
      const next = new Set(prev);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      return next;
    });
  }, []);
  const canArchive = Boolean(onArchiveThread || onDeleteThread);

  const renderRow = useCallback(
    (
      thread: ChatThreadSummary,
      scopeKey: string,
      nested = false,
      folderName?: string,
      spaceBranch?: string | null,
      isSelected = false,
    ) => {
      const isRowDragging = threadDragState?.threadId === thread.id;
      const rowDropPosition =
        threadDragState?.targetThreadId === thread.id
          ? (threadDragState.dropPosition ?? undefined)
          : undefined;
      return (
        <ThreadRosterRow
          key={thread.id}
          thread={thread}
          scopeKey={scopeKey}
          nested={nested}
          folderName={folderName}
          spaceBranch={
            spaceBranch !== undefined
              ? spaceBranch
              : thread.workspaceId
                ? workspaceGitSummaries?.[thread.workspaceId]?.branch ?? null
                : null
          }
          isSelected={isSelected}
          isMenuOpen={menuTargetId === thread.id}
          isRenaming={renamingThreadId === thread.id}
          renameTitle={renamingThreadId === thread.id ? renameTitle : ''}
          renameInputRef={renameInputRef}
          onRenameTitleChange={setRenameTitle}
          onCommitRename={handleCommitRename}
          onCancelRename={handleCancelRename}
          openSplitSet={openSplitSet}
          regeneratingThreadIds={regeneratingThreadIds}
          recentlyUpdatedTitleIds={recentlyUpdatedTitleIds}
          titlePending={titlePending}
          query={query}
          trimmedSearchQuery={trimmedSearchQuery}
          contentMatch={query ? contentMatchesByThreadId[thread.id] : undefined}
          activeChildren={activeChildrenByParent.get(thread.id)}
          childrenExpanded={expandedChildGroups.has(thread.id)}
          onToggleChildGroup={handleToggleChildGroup}
          workspaceNameById={workspaceNameById}
          locale={locale}
          t={t}
          onSelectThread={stableSelectThread}
          onOpenThreadMenu={handleOpenThreadMenu}
          onRegenerateTitle={stableRegenerateTitle}
          onChangePin={stableChangePin}
          onArchiveThread={stableArchiveThread}
          canArchive={canArchive}
          isDraggingThisThread={isRowDragging}
          threadDropPosition={rowDropPosition}
          registerThreadRowRef={stableRegisterThreadRowRef}
          handleThreadRowPointerDown={stableHandleThreadRowPointerDown}
          shouldClaimThreadDragStart={stableShouldClaimThreadDragStart}
        />
      );
    },
    [
      workspaceGitSummaries, menuTargetId, renamingThreadId, renameTitle,
      handleCommitRename, handleCancelRename, openSplitSet, regeneratingThreadIds,
      recentlyUpdatedTitleIds, titlePending, query, trimmedSearchQuery,
      contentMatchesByThreadId, activeChildrenByParent, expandedChildGroups,
      handleToggleChildGroup, workspaceNameById, locale, t, stableSelectThread,
      handleOpenThreadMenu, stableRegenerateTitle, stableChangePin, stableArchiveThread,
      canArchive, threadDragState, stableRegisterThreadRowRef,
      stableHandleThreadRowPointerDown, stableShouldClaimThreadDragStart,
    ],
  );

  const renderRemoteRow = useCallback(
    (item: RemoteRosterEntry, nested = false, folderName?: string) => (
      <RemoteThreadRosterRow
        key={`${item.node.id}:${item.summary.id}`}
        item={item}
        nested={nested}
        folderName={folderName}
        selectedRemoteThreadKey={selectedRemoteThreadKey}
        menuTargetId={menuTargetId}
        locale={locale}
        t={t}
        onSelectRemoteThread={stableSelectRemoteThread}
        onContextMenu={stableRemoteThreadContextMenu}
      />
    ),
    [selectedRemoteThreadKey, menuTargetId, locale, t, stableSelectRemoteThread, stableRemoteThreadContextMenu],
  );

  const toolbarNode = (includeStatusFilter: boolean) => (
    <ThreadRosterToolbar
      includeStatusFilter={includeStatusFilter}
      searchQuery={searchQuery}
      searchShortcut={searchShortcut}
      runningThreadsCount={runningThreadsCount}
      liveBadgeLabel={liveBadgeLabel}
      effectiveStatusFilter={effectiveStatusFilter}
      filterMenuOpen={filterMenuOpen}
      filterMenuRef={filterMenuRef}
      t={t}
      onSearchChange={setSearchQuery}
      onToggleFilterMenu={() => setFilterMenuOpen((prev) => !prev)}
      onSelectStatusFilter={selectStatusFilter}
      onAddWorkspace={onAddWorkspace}
      onNewChat={onNewChat}
    />
  );

  const bottomDockNode = (
    <ThreadRosterBottomDock
      onOpenRoutines={onOpenRoutines}
      routinesOpen={routinesOpen}
      onOpenArchivedChats={onOpenArchivedChats}
      archivedCount={archivedCount}
      t={t}
    />
  );

  if (isTriageInboxMode) {
    return (
      <TriageInboxView
        triageSections={triage.triageSections}
        triageState={triage.triageState}
        isTriageSnoozedExpanded={triage.isTriageSnoozedExpanded}
        isTriageSettledExpanded={triage.isTriageSettledExpanded}
        visibleTriageThreadIds={triage.visibleTriageThreadIds}
        snoozePickerThreadId={triage.snoozePickerThreadId}
        triageUndo={triage.triageUndo}
        selectedThreadId={selectedThreadId}
        selectedRemoteThreadKey={selectedRemoteThreadKey}
        workspaceNameById={workspaceNameById}
        workspaceGitSummaries={workspaceGitSummaries}
        query={query}
        locale={locale}
        t={t}
        toolbar={toolbarNode(false)}
        bottomDockActions={bottomDockNode}
        agentsBand={renderAgentsBand?.({ searchQuery: query, statusFilter: effectiveStatusFilter })}
        onSelectThread={onSelectThread}
        onSelectRemoteThread={onSelectRemoteThread}
        onOpenThreadMenu={handleOpenThreadMenu}
        onOpenRemoteThreadMenu={(entryItem, e) =>
          openRemoteThreadContextMenu({
            item: entryItem,
            event: e,
            openMenu,
            onSelectRemoteThread,
            t,
          })
        }
        onSetSnoozePickerThreadId={triage.setSnoozePickerThreadId}
        onUpdateTriageState={triage.updateTriageState}
        onUndoTriage={triage.handleUndoTriage}
      />
    );
  }

  return (
    <nav
      aria-label={t('threadsHeading')}
      className="chat-rail"
      data-workspace-dragging={dragState ? 'true' : undefined}
      data-thread-dragging={threadDragState ? 'true' : undefined}
    >
      {toolbarNode(true)}

      <div className="chat-rail__body">
        {renderAgentsBand?.({ searchQuery: query, statusFilter: effectiveStatusFilter })}

        {pinnedThreads.length > 0 && (
          <section className="chat-rail__band chat-rail__band--pinned">
            <h3 className="chat-rail__band-title">{t('pinnedThreads')}</h3>
            <section aria-label={t('pinnedThreads')} className="chat-thread-list">
              {pinnedThreads.map((item) =>
                renderRow(item, 'pinned', false, undefined, undefined, item.id === selectedThreadId),
              )}
            </section>
          </section>
        )}

        {workspaces.length === 0 && remoteOnlyProjects.length === 0 && (
          <div className="sidebar-empty sidebar-empty--chat">
            <p>{t('emptyThreadsDesc')}</p>
            <button type="button" className="sidebar-empty__primary" onClick={onAddWorkspace}>
              <PlusIcon size={12} strokeWidth={2.5} />
              {t('addAFolder')}
            </button>
          </div>
        )}

        {orderedWorkspaces.map((ws) => {
          const localWsThreads = workspaceThreadsById.get(ws.id) ?? [];
          const remoteWsThreads = remoteThreadsByLocalWorkspace.get(ws.id) ?? [];
          const wsHasSelectedLocal = selectedThreadId
            ? localWsThreads.some((item) => item.id === selectedThreadId)
            : false;
          const wsHasSelectedRemote = selectedRemoteThreadKey
            ? remoteWsThreads.some(
                (r) => `${r.node.id}:${r.summary.id}` === selectedRemoteThreadKey,
              )
            : false;
          const mergedWsItems: WorkspaceMergedItem[] = mergeWorkspaceRosterItems({
            localWsThreads,
            remoteWsThreads,
            activeChildrenByParent,
            getWorkingAnchor: (id) => workingAnchorRef.current.get(id),
          });

          return (
            <WorkspaceSpaceBranch
              key={ws.id}
              workspace={ws}
              spaceBranch={workspaceGitSummaries?.[ws.id]?.branch ?? null}
              localWsThreads={localWsThreads}
              remoteWsThreads={remoteWsThreads}
              mergedWsItems={mergedWsItems}
              activeChildrenByParent={activeChildrenByParent}
              isExpanded={expandedWorkspaces.has(ws.id)}
              isThreadListExpanded={expandedWorkspaceThreadLists.has(ws.id)}
              query={query}
              selectedThreadId={wsHasSelectedLocal ? selectedThreadId : null}
              selectedRemoteThreadKey={wsHasSelectedRemote ? selectedRemoteThreadKey : null}
              isRenaming={renamingWorkspaceId === ws.id}
              renameWorkspaceValue={renamingWorkspaceId === ws.id ? renameWorkspaceValue : ''}
              wsRenameInputRef={wsRenameInputRef}
              menuTargetId={menuTargetId === ws.id ? menuTargetId : null}
              isDraggingThis={dragState?.workspaceId === ws.id}
              dropPosition={
                dragState?.targetWorkspaceId === ws.id
                  ? (dragState.dropPosition ?? undefined)
                  : undefined
              }
              draggable={isWorkspaceDraggable(ws)}
              closingWsMenuRef={closingWsMenuRef}
              t={t}
              registerHeaderRef={stableRegisterHeaderRef}
              handleHeaderPointerDown={stableHandleHeaderPointerDown}
              onToggleWorkspace={handleToggleWorkspace}
              onToggleWorkspaceThreadList={handleToggleWorkspaceThreadList}
              onOpenWorkspaceMenu={handleOpenWorkspaceMenu}
              onNewChatInWorkspace={stableNewChatInWorkspace}
              onNewChat={stableNewChat}
              onRenameValueChange={setRenameWorkspaceValue}
              onCommitWorkspaceRename={commitWorkspaceRename}
              onCancelWorkspaceRename={handleCancelWorkspaceRename}
              renderLocalRow={renderRow}
              renderRemoteRow={renderRemoteRow}
            />
          );
        })}

        {remoteOnlyProjects.map((project) => (
            <RemoteOnlyProjectGroup
              key={project.key}
              project={project}
              isExpanded={!collapsedRemoteProjects.has(project.key) || Boolean(query)}
              selectedRemoteThreadKey={selectedRemoteThreadKey}
              menuTargetId={menuTargetId}
              locale={locale}
              t={t}
              onToggleExpand={handleToggleRemoteProject}
              onSelectRemoteThread={stableSelectRemoteThread}
              onRemoteThreadContextMenu={stableRemoteThreadContextMenu}
            />
          ))}

        {activeOtherThreads.length > 0 && (
          <section className="chat-rail__band">
            <h3 className="chat-rail__band-title">{t('otherThreads')}</h3>
            <section aria-label={t('otherThreads')} className="chat-thread-list">
              {activeOtherThreads.map((item) =>
                renderRow(item, 'other', false, undefined, undefined, item.id === selectedThreadId),
              )}
            </section>
          </section>
        )}

        {effectiveStatusFilter !== 'all' &&
          totalVisibleCount === 0 &&
          remoteThreadsByLocalWorkspace.size === 0 &&
          remoteOnlyProjects.length === 0 && (
            <div className="chat-rail__filter-empty" role="status">
              {effectiveStatusFilter === 'needsYou'
                ? t('noThreadsNeedAttention')
                : t('noActiveThreads')}
            </div>
          )}
      </div>

      <div className="chat-rail__bottom" data-testid="thread-rail-bottom">
        {snoozedThreads.length > 0 && (
          <section className="chat-rail__band" aria-label={t('snoozed')}>
            <h3 className="chat-rail__band-title">{t('snoozed')}</h3>
            <section aria-label={t('snoozedThreadsAria')} className="chat-thread-list">
              {snoozedThreads.map((thread) =>
                renderRow(
                  thread,
                  'snoozed',
                  false,
                  undefined,
                  undefined,
                  thread.id === selectedThreadId,
                ),
              )}
            </section>
          </section>
        )}

        {settledOtherThreads.length > 0 && (
          <section className="chat-rail__band chat-rail__band--settled">
            <button
              type="button"
              className="chat-rail__settled-toggle"
              onClick={() => setSettledOpen(!isSettledExpanded)}
              aria-expanded={isSettledExpanded}
            >
              <ChevronRightIcon size={10} className="chat-rail__settled-chevron" />
              <span className="chat-rail__band-title chat-rail__settled-title">{t('settled')}</span>
              <span className="chat-rail__settled-count">{settledOtherThreads.length}</span>
            </button>
            {isSettledExpanded && (
              <section aria-label={t('settledThreadsAria')} className="chat-thread-list">
                {settledOtherThreads.map((item) =>
                  renderRow(item, 'settled', false, undefined, undefined, item.id === selectedThreadId),
                )}
              </section>
            )}
          </section>
        )}

        {shelfUndo ? (
          <div className="chat-rail__undo rounded-card" role="status">
            <span>{formatUndoActionLabel(shelfUndo.action, t)}</span>
            <button type="button" className="chrome-button" onClick={runUndo}>
              {t('undo')}
            </button>
          </div>
        ) : null}

        {bottomDockNode}
      </div>
      <WorkspaceDragGhost dragState={dragState} />
      <ThreadDragGhost dragState={threadDragState} />
    </nav>
  );
};

export const ThreadRoster = React.memo(ThreadRosterInner);
