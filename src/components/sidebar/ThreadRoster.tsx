import React, { useState, useRef, useEffect } from 'react';
import {
  Check,
  Clock,
  Columns2,
  Folder,
  FolderOpen,
  FolderPlus,
  ListFilter,
  MoreHorizontal,
  RotateCcw,
  Rows2,
  Server,
  ShieldAlert,
  Waypoints,
} from 'lucide-react';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import type { SidebarMode } from '../../lib/templates/surfaceSlotTypes';
import {
  buildTriageInboxSections,
  formatSnoozeWakeLabel,
  loadTriageInboxState,
  resolveNextTriageThreadId,
  restoreTriageThread,
  saveTriageInboxState,
  settleTriageThread,
  snoozeTriageThread,
  type SnoozePreset,
  type TriageInboxPersistedState,
  type TriageSectionId,
} from './triageInboxModel';
import './sidebar-layout-modes.css';
import { getThreadPrefetchHandlers } from '../views/chat/session/threadPrefetch';
import type { Workspace } from '../../types';
import type { ChatThreadSummary, ContextMenuState, MenuItem, SidebarChildSubagentItem } from './types';
import type { ThreadStatusFilter } from './SidebarQuickNav';
import { engineDisplayNames, formatRelativeTime, formatThreadTrailing } from './types';
import {
  THREAD_GRID_CHANGED_EVENT,
  requestThreadSplit,
  type ThreadGridChangedDetail,
} from '../../lib/threadSplitNav';
import {
  matchesThreadSearch,
  normalizeThreadSearchText,
  requestScrollToThreadItem,
  searchChatThreads,
  splitSearchSnippetSegments,
  type ThreadContentSearchMatch,
} from '../../lib/ipc/chat';
import { readCachedSavedGrid } from '../views/chat/hooks/useChatGridPersistence';
import { addWorkspaceByPath } from '../../lib/ipc/core';
import { unregisteredWorkingDirectoryOf } from '../../lib/workspacePathLabel';
import {
  PlusIcon,
  PinIcon,
  ArchiveIcon,
  ChevronRightIcon,
  CheckIcon,
  CloseIcon,
  PencilIcon,
  SearchIcon,
  TrashIcon,
  RefreshIcon,
} from './sidebarIcons';
import { BrandLogo } from '../ui/BrandLogo';
import { AgentStatusIndicator } from '../ui/AgentStatusIndicator';
import { ActiveChildRows } from './ActiveChildRows';
import { RosterRowDecoratorBadges } from '../mods/RosterRowDecoratorBadges';
import {
  applyWorkspaceOptimisticOrder,
  buildWorkspaceContextMenuState,
  copyWorkspacePathAction,
  moveWorkspaceAction,
  removeWorkspaceAction,
  renameWorkspaceAction,
  resolveWorkspaceMoveTargetIndex,
  revealWorkspaceAction,
  splitWorkspacesByPin,
  togglePinWorkspaceAction,
  type WorkspaceWithSsh,
} from './workspaceMenuHelpers';
import {
  useWorkspaceReorderDrag,
  WorkspaceDragGhost,
} from './useWorkspaceReorderDrag';
import {
  readThreadManualOrderMap,
  reorderThreadIds,
  threadOrderBucketKey,
  updateThreadBucketOrder,
  type ThreadOrderBucketMap,
} from './threadOrderPrefs';
import {
  useThreadReorderDrag,
  ThreadDragGhost,
} from './useThreadReorderDrag';
import { useRemoteNodes } from '../../hooks/useRemoteNodes';
import {
  remoteNodeStore,
  useAllRemoteThreads,
  type RemoteNodeCacheEntry,
} from '../../lib/remote/remoteNodeStore';
import {
  buildRemoteThreadKey,
  matchRemoteWorkspaceToLocal,
} from '../../lib/remote/workspaceMatcher';
import { openRemoteThread, openRemoteWorkspace } from '../../lib/remoteNodeNav';
import type {
  RemoteNodeInfo,
  RemoteThreadSummary,
  RemoteWorkspaceInfo,
} from '../../lib/ipc/remote';
import './sidebar-pro.css';
import './sidebar-agents-band.css';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import {
  groupActiveChildrenByParent,
  isFailedThread,
  isWorkingThreadStatus,
  parentThreadRollupStatus,
  recordShelfUndo,
  resolveThreadCompletedTimestamp,
  resolveThreadSortTimestamp,
  shelfFor,
  shelfPlacement,
  SHELF_UNDO_MS,
  sortThreadsForRoster,
  undoShelf,
  visibleRosterThreads,
  type ParentThreadRollup,
  type Shelf,
  type ShelfAction,
  type ShelfThread,
  type ShelfUndo,
} from '../views/chat/threadInteraction';

type SidebarMessageKey = keyof typeof sidebarNavigationMessages.en;

const THREAD_STATUS_FILTERS: ReadonlyArray<{ id: ThreadStatusFilter; labelKey: SidebarMessageKey }> = [
  { id: 'all', labelKey: 'allThreadsFilter' },
  { id: 'active', labelKey: 'activeFilter' },
  { id: 'needsYou', labelKey: 'needsYou' },
];

export const MAX_COLLAPSED_WORKSPACE_THREADS = 6;

export type RosterThread = ChatThreadSummary & {
  sideChat?: boolean;
  snoozedUntil?: number | null;
  model?: string | null;
  diffstat?: { added?: number; removed?: number; files?: number } | null;
};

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

interface RemoteRosterEntry {
  node: RemoteNodeInfo;
  entry: RemoteNodeCacheEntry;
  summary: RemoteThreadSummary;
  remoteWorkspace?: RemoteWorkspaceInfo;
  isRunning: boolean;
  hasPendingApproval: boolean;
}

interface RemoteOnlyProjectBucket {
  key: string;
  node: RemoteNodeInfo;
  remoteWorkspace?: RemoteWorkspaceInfo;
  displayName: string;
  hostOs: string | null;
  threads: RemoteRosterEntry[];
}

function getStatusDotClass(status?: string, unread?: boolean): string {
  if (status === 'running') {
    return 'chat-thread-row__dot chat-thread-row__dot--running';
  }
  if (status === 'waiting') {
    return 'chat-thread-row__dot chat-thread-row__dot--waiting';
  }
  if (isFailedThread({ status })) {
    return 'chat-thread-row__dot chat-thread-row__dot--failed';
  }
  if (unread) {
    return 'chat-thread-row__dot chat-thread-row__dot--unread';
  }
  return 'chat-thread-row__dot chat-thread-row__dot--settled';
}

export function isThreadSettled(thread: ChatThreadSummary): boolean {
  if (thread.unread) return false;
  if (thread.isSettled !== undefined) return thread.isSettled;
  const isBusy = thread.status === 'running' || thread.status === 'waiting' || thread.status === 'error';
  return !isBusy;
}

function isPinnedThread(thread: RosterThread): boolean {
  return Boolean(thread.isPinned || thread.pinned);
}

function asShelfThread(thread: RosterThread, now: number): ShelfThread {
  const snoozed = typeof thread.snoozedUntil === 'number' && thread.snoozedUntil > now;
  return {
    id: thread.id,
    pinned: isPinnedThread(thread),
    status: thread.status,
    snoozedUntil: thread.snoozedUntil ?? null,
    settled:
      snoozed || thread.status === 'running' || thread.status === 'waiting'
        ? false
        : isThreadSettled(thread),
  };
}

function rosterShelf(thread: RosterThread, now: number): Shelf {
  return shelfFor(asShelfThread(thread, now), now);
}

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

function getTrailingModifier(status?: string): string {
  if (status === 'running') return ' chat-thread-row__trailing--running';
  if (status === 'waiting') return ' chat-thread-row__trailing--waiting';
  if (isFailedThread({ status })) return ' chat-thread-row__trailing--failed';
  return '';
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
  const searchSeqRef = useRef(0);
  const [internalFilter, setInternalFilter] = useState<ThreadStatusFilter>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const isControlledFilter = statusFilter !== undefined;
  const effectiveStatusFilter: ThreadStatusFilter = isControlledFilter
    ? statusFilter
    : internalFilter;
  const [shelfUndo, setShelfUndo] = useState<ShelfUndo | null>(null);
  const undoRef = useRef<ShelfUndo | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const wsRenameInputRef = useRef<HTMLInputElement | null>(null);
  const closingWsMenuRef = useRef<string | null>(null);
  const [openSplitThreadIds, setOpenSplitThreadIds] = useState<string[]>(
    () => readCachedSavedGrid()?.threadIds ?? [],
  );
  const openSplitSet = React.useMemo(
    () => new Set(openSplitThreadIds),
    [openSplitThreadIds],
  );

  useEffect(() => {
    const onGridChanged = (event: Event) => {
      const detail = (event as CustomEvent<ThreadGridChangedDetail>).detail;
      if (!detail || !Array.isArray(detail.openThreadIds)) return;
      setOpenSplitThreadIds(detail.openThreadIds);
    };
    window.addEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
    return () => {
      window.removeEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
    };
  }, []);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (filterMenuRef.current?.contains(event.target as Node)) return;
      setFilterMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFilterMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [filterMenuOpen]);

  const selectStatusFilter = (next: ThreadStatusFilter) => {
    if (!isControlledFilter) {
      setInternalFilter(next);
    }
    onStatusFilterChange?.(next);
    setFilterMenuOpen(false);
  };

  const { nodes: remoteNodes } = useRemoteNodes();
  const remoteNodeEntries = useAllRemoteThreads(remoteNodes);
  const [hostFilter, setHostFilter] = useState<'all' | 'local' | 'remote'>('all');
  const effectiveHostFilter: 'all' | 'local' | 'remote' =
    remoteNodes.length > 0 ? hostFilter : 'all';
  const [collapsedRemoteProjects, setCollapsedRemoteProjects] = useState<Set<string>>(
    () => new Set(),
  );

  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(
    () => new Set(workspaces.map((w) => w.id))
  );
  const [expandedWorkspaceThreadLists, setExpandedWorkspaceThreadLists] = useState<Set<string>>(
    () => new Set()
  );
  const [expandedChildGroups, setExpandedChildGroups] = useState<Set<string>>(() => new Set());
  const workingAnchorRef = useRef<Map<string, number>>(new Map());
  const activeChildrenByParent = React.useMemo(
    () => groupActiveChildrenByParent(threads),
    [threads]
  );
  const effectiveThreadForShelf = (thread: RosterThread): RosterThread => {
    const activeChildren = activeChildrenByParent.get(thread.id) ?? [];
    if (activeChildren.length === 0) return thread;
    const rollup = parentThreadRollupStatus(thread, activeChildren);
    return {
      ...thread,
      status: (rollup.effectiveStatus as RosterThread['status']) ?? thread.status,
      isSettled: false,
    };
  };

  const runningThreadsCount = React.useMemo(() => {
    let count = 0;
    for (const thread of threads) {
      if (thread.sideChat || (thread.parentThreadId && thread.startedByAgent)) continue;
      const activeChildren = activeChildrenByParent.get(thread.id) ?? [];
      const status =
        activeChildren.length > 0
          ? parentThreadRollupStatus(thread, activeChildren).effectiveStatus
          : thread.status;
      if (status === 'running') {
        count += 1;
      }
    }
    return count;
  }, [threads, activeChildrenByParent]);

  const searchShortcut =
    typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent)
      ? '⌘F'
      : 'Ctrl+F';
  const liveBadgeLabel =
    locale === 'es' ? `${runningThreadsCount} en vivo` : `${runningThreadsCount} live`;

  useEffect(() => {
    setExpandedWorkspaces((prev) => {
      let changed = false;
      const next = new Set(prev);
      workspaces.forEach((w) => {
        if (!next.has(w.id)) {
          next.add(w.id);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [workspaces]);

  const lastRevealedSelectionRef = useRef<{ threadId: string | null; workspaceId: string | null }>({
    threadId: null,
    workspaceId: null,
  });

  useEffect(() => {
    const onWorkspaceAssigned = (e: Event) => {
      const wsId = (e as CustomEvent<{ threadId?: string; workspaceId?: string | null }>).detail
        ?.workspaceId;
      if (!wsId) return;
      setExpandedWorkspaces((prev) => {
        if (prev.has(wsId)) return prev;
        const next = new Set(prev);
        next.add(wsId);
        return next;
      });
    };
    window.addEventListener('kite:thread-workspace-assigned', onWorkspaceAssigned);
    return () => {
      window.removeEventListener('kite:thread-workspace-assigned', onWorkspaceAssigned);
    };
  }, []);

  useEffect(() => {
    if (!selectedThreadId) {
      lastRevealedSelectionRef.current = { threadId: null, workspaceId: null };
      return;
    }
    const active = threads.find((t) => t.id === selectedThreadId);
    const nextWsId = active?.workspaceId ?? null;
    const prevRevealed = lastRevealedSelectionRef.current;
    if (
      prevRevealed.threadId === selectedThreadId &&
      prevRevealed.workspaceId === nextWsId
    ) {
      return;
    }
    lastRevealedSelectionRef.current = { threadId: selectedThreadId, workspaceId: nextWsId };
    if (!nextWsId) return;
    setExpandedWorkspaces((prev) => {
      if (prev.has(nextWsId)) return prev;
      const next = new Set(prev);
      next.add(nextWsId);
      return next;
    });
    const nowTs = Date.now();
    const wsScopeKey = `ws:${nextWsId}`;
    const siblingsInWs = sortThreadsForRoster(
      visibleRosterThreads(threads).filter((t) => {
        if (t.workspaceId !== nextWsId) return false;
        const shelf = rosterShelf(effectiveThreadForShelf(t), nowTs);
        return shelf !== 'pinned' && shelf !== 'snoozed';
      }),
      {
        isWorking: (t) => isWorkingThreadStatus(effectiveThreadForShelf(t).status),
        getWorkingAnchor: (id) => workingAnchorRef.current.get(id),
        workingManualOrder: threadManualOrderMap[threadOrderBucketKey(wsScopeKey, 'working')],
        finishedManualOrder: threadManualOrderMap[threadOrderBucketKey(wsScopeKey, 'finished')],
      },
    ).all;
    const selectedIndex = siblingsInWs.findIndex((t) => t.id === selectedThreadId);
    if (selectedIndex >= MAX_COLLAPSED_WORKSPACE_THREADS) {
      setExpandedWorkspaceThreadLists((prev) => {
        if (prev.has(nextWsId)) return prev;
        const next = new Set(prev);
        next.add(nextWsId);
        return next;
      });
    }
  }, [selectedThreadId, threads, threadManualOrderMap]);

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

  const openMenu = onOpenMenu ?? onOpenContextMenu;
  const menuTargetId = contextMenuTargetId ?? activeContextMenuTargetId;
  const trimmedSearchQuery = searchQuery.trim();
  const query = normalizeThreadSearchText(trimmedSearchQuery);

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
          console.warn('[ThreadRoster] search_chat_threads failed:', err);
          setContentMatchesByThreadId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
        });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedSearchQuery]);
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

  const {
    dragState,
    registerHeaderRef,
    isWorkspaceDraggable,
    handleHeaderPointerDown,
  } = useWorkspaceReorderDrag({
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
      if (next) {
        setWorkspaceOrder(next);
      }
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

  const { remoteThreadsByLocalWorkspace, remoteOnlyProjects } = React.useMemo(() => {
    const byLocal = new Map<string, RemoteRosterEntry[]>();
    const remoteOnlyMap = new Map<string, RemoteOnlyProjectBucket>();

    for (const { node, entry } of remoteNodeEntries) {
      const wsMap = new Map<string, RemoteWorkspaceInfo>();
      for (const rws of entry.workspaces) {
        if (rws?.id) {
          wsMap.set(rws.id, rws);
        }
      }

      const liveRunIds = new Set<string>();
      for (const run of entry.liveRuns) {
        if (run?.threadId && (run.status === undefined || run.status === 'running')) {
          liveRunIds.add(run.threadId);
        }
      }
      const pendingApprovalIds = new Set<string>();
      for (const pending of entry.pendingApprovals) {
        if (pending?.threadId) {
          pendingApprovalIds.add(pending.threadId);
        }
      }

      const hostOs = entry.hostProfile?.os || node.hostProfile?.os || null;

      for (const summary of entry.threads) {
        const isRunning = liveRunIds.has(summary.id) || summary.status === 'running';
        const hasPendingApproval = Boolean(
          summary.pendingApproval || pendingApprovalIds.has(summary.id),
        );

        if (effectiveStatusFilter === 'active') {
          const isActive =
            isRunning ||
            summary.status === 'waiting' ||
            hasPendingApproval ||
            summary.status === 'error';
          if (!isActive) continue;
        } else if (effectiveStatusFilter === 'needsYou') {
          if (summary.status !== 'waiting' && !hasPendingApproval) continue;
        }

        const remoteWs = summary.workspaceId ? wsMap.get(summary.workspaceId) : undefined;
        const projectDisplayName =
          (remoteWs?.displayName || remoteWs?.name || node.name).trim() || node.name;

        if (query) {
          const titleNorm = normalizeThreadSearchText(summary.title || '');
          const nodeNorm = normalizeThreadSearchText(node.name || '');
          const projectNorm = normalizeThreadSearchText(projectDisplayName);
          if (
            !titleNorm.includes(query) &&
            !nodeNorm.includes(query) &&
            !projectNorm.includes(query)
          ) {
            continue;
          }
        }

        const candidateWs: RemoteWorkspaceInfo | null =
          remoteWs ??
          (summary.workspaceId
            ? { id: summary.workspaceId, name: summary.workspaceId }
            : null);

        const match = candidateWs
          ? matchRemoteWorkspaceToLocal(candidateWs, localCandidates)
          : { localWorkspaceId: null, matchKind: 'unmatched' as const, virtualKey: 'unassigned' };

        const item: RemoteRosterEntry = {
          node,
          entry,
          summary,
          remoteWorkspace: remoteWs,
          isRunning,
          hasPendingApproval,
        };

        if (match.localWorkspaceId) {
          const bucket = byLocal.get(match.localWorkspaceId) ?? [];
          bucket.push(item);
          byLocal.set(match.localWorkspaceId, bucket);
        } else {
          const bucketKey = `${node.id}:${remoteWs?.id ?? 'unassigned'}`;
          let bucket = remoteOnlyMap.get(bucketKey);
          if (!bucket) {
            bucket = {
              key: bucketKey,
              node,
              remoteWorkspace: remoteWs,
              displayName: projectDisplayName,
              hostOs,
              threads: [],
            };
            remoteOnlyMap.set(bucketKey, bucket);
          }
          bucket.threads.push(item);
        }
      }
    }

    const sortByRecency = (a: RemoteRosterEntry, b: RemoteRosterEntry) =>
      (b.summary.updatedAtUnixMs ?? 0) - (a.summary.updatedAtUnixMs ?? 0);

    for (const list of byLocal.values()) {
      list.sort(sortByRecency);
    }
    const onlyProjects = Array.from(remoteOnlyMap.values());
    for (const proj of onlyProjects) {
      proj.threads.sort(sortByRecency);
    }

    return {
      remoteThreadsByLocalWorkspace: byLocal,
      remoteOnlyProjects: onlyProjects,
    };
  }, [remoteNodeEntries, localCandidates, effectiveStatusFilter, query]);

  const listedThreads = React.useMemo(() => visibleRosterThreads(threads), [threads]);
  const {
    pinnedThreads,
    snoozedThreads,
    activeOtherThreads,
    settledOtherThreads,
    workspaceThreadsById,
    fullBucketsByKey,
    totalVisibleCount,
  } = React.useMemo(() => {
    const now = Date.now();
    const matchesStatusFilter = (thread: RosterThread): boolean => {
      if (effectiveStatusFilter === 'all') return true;
      const eff = effectiveThreadForShelf(thread);
      if (effectiveStatusFilter === 'active') {
        return (
          eff.status === 'running' ||
          eff.status === 'waiting' ||
          !isThreadSettled(eff) ||
          Boolean(thread.pendingApproval || thread.pendingUserInput)
        );
      }
      return Boolean(
        thread.pendingApproval ||
          thread.pendingUserInput ||
          eff.status === 'waiting',
      );
    };
    const visibleThreads = listedThreads.filter(
      (thread) =>
        (!query ||
          matchesThreadSearch(thread, trimmedSearchQuery) ||
          Boolean(contentMatchesByThreadId[thread.id])) &&
        matchesStatusFilter(thread),
    );
    const shelfOf = (thread: RosterThread) => rosterShelf(effectiveThreadForShelf(thread), now);
    const isWorking = (thread: RosterThread) =>
      isWorkingThreadStatus(effectiveThreadForShelf(thread).status);

    const nextWorkingIds = new Set<string>();
    for (const thread of visibleThreads) {
      if (isWorking(thread) && thread.lastTurnAtUnixMs == null) {
        nextWorkingIds.add(thread.id);
        if (!workingAnchorRef.current.has(thread.id)) {
          workingAnchorRef.current.set(
            thread.id,
            thread.updatedAtUnixMs ?? thread.createdAtUnixMs ?? now,
          );
        }
      }
    }
    for (const existingId of Array.from(workingAnchorRef.current.keys())) {
      if (!nextWorkingIds.has(existingId)) {
        workingAnchorRef.current.delete(existingId);
      }
    }
    const getWorkingAnchor = (id: string) => workingAnchorRef.current.get(id);

    const workspaceIds = new Set(workspaces.map((w) => w.id));
    const pinnedRaw: RosterThread[] = [];
    const snoozedRaw: RosterThread[] = [];
    const activeOtherRaw: RosterThread[] = [];
    const settledOtherRaw: RosterThread[] = [];
    const byWsRaw = new Map<string, RosterThread[]>();
    for (const ws of workspaces) {
      byWsRaw.set(ws.id, []);
    }

    for (const thread of visibleThreads) {
      const shelf = shelfOf(thread);
      if (shelf === 'pinned') {
        pinnedRaw.push(thread);
        continue;
      }
      if (shelf === 'snoozed') {
        snoozedRaw.push(thread);
        continue;
      }
      if (thread.workspaceId && workspaceIds.has(thread.workspaceId)) {
        byWsRaw.get(thread.workspaceId)!.push(thread);
      } else if (shelf === 'active' || shelf === 'working') {
        activeOtherRaw.push(thread);
      } else if (shelf === 'settled') {
        settledOtherRaw.push(thread);
      }
    }

    const buckets = new Map<string, RosterThread[]>();
    const sortScope = (scopeKey: string, list: RosterThread[]): RosterThread[] => {
      const workKey = threadOrderBucketKey(scopeKey, 'working');
      const doneKey = threadOrderBucketKey(scopeKey, 'finished');
      const sorted = sortThreadsForRoster(list, {
        isWorking,
        getWorkingAnchor,
        workingManualOrder: threadManualOrderMap[workKey],
        finishedManualOrder: threadManualOrderMap[doneKey],
      });
      if (sorted.working.length > 0) buckets.set(workKey, sorted.working);
      if (sorted.finished.length > 0) buckets.set(doneKey, sorted.finished);
      return sorted.all;
    };

    const byWsSorted = new Map<string, RosterThread[]>();
    for (const [wsId, list] of byWsRaw.entries()) {
      byWsSorted.set(wsId, sortScope(`ws:${wsId}`, list));
    }

    return {
      pinnedThreads: sortScope('pinned', pinnedRaw),
      snoozedThreads: sortScope('snoozed', snoozedRaw),
      activeOtherThreads: sortScope('other', activeOtherRaw),
      settledOtherThreads: sortScope('settled', settledOtherRaw),
      workspaceThreadsById: byWsSorted,
      fullBucketsByKey: buckets,
      totalVisibleCount: visibleThreads.length,
    };
  }, [
    listedThreads,
    workspaces,
    query,
    trimmedSearchQuery,
    contentMatchesByThreadId,
    effectiveStatusFilter,
    activeChildrenByParent,
    threadManualOrderMap,
  ]);

  const [settledOpen, setSettledOpen] = useState<boolean>(false);
  const isSettledExpanded = Boolean(query) || settledOpen;

  const layoutStructure = useEffectiveLayoutStructure();
  const effectiveSidebarMode: SidebarMode = sidebarMode ?? layoutStructure.sidebarMode;
  const isTriageInboxMode = effectiveSidebarMode === 'triage-inbox';

  const [triageState, setTriageState] = useState<TriageInboxPersistedState>(() =>
    loadTriageInboxState(),
  );
  const [snoozePickerThreadId, setSnoozePickerThreadId] = useState<string | null>(null);
  const [triageUndo, setTriageUndo] = useState<{
    label: string;
    previousState: TriageInboxPersistedState;
  } | null>(null);
  const triageUndoTimerRef = useRef<number | null>(null);
  const triageRowButtonRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  useEffect(() => {
    return () => {
      if (triageUndoTimerRef.current !== null) {
        window.clearTimeout(triageUndoTimerRef.current);
      }
    };
  }, []);

  const updateTriageState = (
    updater: (prev: TriageInboxPersistedState) => TriageInboxPersistedState,
    undoLabel?: string,
  ) => {
    setTriageState((prev) => {
      const next = updater(prev);
      saveTriageInboxState(next);
      if (undoLabel) {
        setTriageUndo({ label: undoLabel, previousState: prev });
        if (triageUndoTimerRef.current !== null) {
          window.clearTimeout(triageUndoTimerRef.current);
        }
        triageUndoTimerRef.current = window.setTimeout(() => {
          setTriageUndo(null);
          triageUndoTimerRef.current = null;
        }, 5000);
      }
      return next;
    });
  };

  const handleUndoTriage = () => {
    if (!triageUndo) return;
    if (triageUndoTimerRef.current !== null) {
      window.clearTimeout(triageUndoTimerRef.current);
      triageUndoTimerRef.current = null;
    }
    const restored = triageUndo.previousState;
    setTriageUndo(null);
    setTriageState(restored);
    saveTriageInboxState(restored);
  };

  const workspaceNameById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      map.set(ws.id, ws.displayName);
    }
    return map;
  }, [workspaces]);

  const triageSections = React.useMemo(() => {
    if (!isTriageInboxMode) {
      return { needsYou: [] as RosterThread[], running: [] as RosterThread[], snoozed: [] as RosterThread[], settled: [] as RosterThread[] };
    }
    const filtered = listedThreads
      .filter((thread) => {
        const matchesQuery =
          !query ||
          matchesThreadSearch(thread, trimmedSearchQuery) ||
          Boolean(contentMatchesByThreadId[thread.id]);
        if (!matchesQuery) return false;
        if (effectiveStatusFilter === 'all') return true;
        const eff = effectiveThreadForShelf(thread);
        if (effectiveStatusFilter === 'active') {
          return (
            eff.status === 'running' ||
            eff.status === 'waiting' ||
            !isThreadSettled(eff) ||
            Boolean(thread.pendingApproval || thread.pendingUserInput)
          );
        }
        return Boolean(
          thread.pendingApproval || thread.pendingUserInput || eff.status === 'waiting',
        );
      })
      .map((thread) => effectiveThreadForShelf(thread));
    return buildTriageInboxSections(filtered, triageState);
  }, [
    isTriageInboxMode,
    listedThreads,
    query,
    trimmedSearchQuery,
    contentMatchesByThreadId,
    effectiveStatusFilter,
    activeChildrenByParent,
    triageState,
  ]);

  const isTriageSnoozedExpanded = Boolean(query) || triageState.snoozedExpanded;
  const isTriageSettledExpanded = Boolean(query) || triageState.settledExpanded;

  const visibleTriageThreadIds = React.useMemo(() => {
    if (!isTriageInboxMode) return [];
    return [
      ...triageSections.needsYou.map((t) => t.id),
      ...triageSections.running.map((t) => t.id),
      ...(isTriageSnoozedExpanded ? triageSections.snoozed.map((t) => t.id) : []),
      ...(isTriageSettledExpanded ? triageSections.settled.map((t) => t.id) : []),
    ];
  }, [isTriageInboxMode, triageSections, isTriageSnoozedExpanded, isTriageSettledExpanded]);

  const visibleGroupIdsByBucket = React.useMemo(() => {
    const out = new Map<string, string[]>();
    for (const [bucketKey, list] of fullBucketsByKey.entries()) {
      if (bucketKey.startsWith('ws:')) {
        const wsId = bucketKey.slice(3, bucketKey.lastIndexOf(':'));
        const wsAll = workspaceThreadsById.get(wsId) ?? [];
        const isTruncated =
          !query &&
          wsAll.length > MAX_COLLAPSED_WORKSPACE_THREADS &&
          !expandedWorkspaceThreadLists.has(wsId);
        if (isTruncated) {
          const visibleSet = new Set(
            wsAll.slice(0, MAX_COLLAPSED_WORKSPACE_THREADS).map((t) => t.id),
          );
          out.set(
            bucketKey,
            list.filter((t) => visibleSet.has(t.id)).map((t) => t.id),
          );
          continue;
        }
      }
      out.set(
        bucketKey,
        list.map((t) => t.id),
      );
    }
    return out;
  }, [fullBucketsByKey, workspaceThreadsById, query, expandedWorkspaceThreadLists]);

  const {
    dragState: threadDragState,
    registerRowRef: registerThreadRowRef,
    handleRowPointerDown: handleThreadRowPointerDown,
    shouldClaimDragStart: shouldClaimThreadDragStart,
  } = useThreadReorderDrag({
    enabled: !readOnly && !renamingThreadId && !query && effectiveStatusFilter === 'all',
    visibleGroupIdsByBucket,
    ignoreSelector: '.chat-thread-row__actions, .chat-thread-row__children-toggle, .kite-row-decorator-badges, input, textarea',
    onReorder: (bucketKey, draggedId, _targetId, targetIndex) => {
      const bucketThreads = fullBucketsByKey.get(bucketKey);
      if (!bucketThreads || bucketThreads.length < 2) return;
      const nextIds = reorderThreadIds(
        bucketThreads.map((t) => t.id),
        draggedId,
        targetIndex,
      );
      if (!nextIds) return;
      const isWorkingBucket = bucketKey.endsWith(':working');
      const getTs = (t: RosterThread) =>
        isWorkingBucket
          ? resolveThreadSortTimestamp(t, (id) => workingAnchorRef.current.get(id))
          : resolveThreadCompletedTimestamp(t);
      const watermarkMs = bucketThreads.reduce((max, t) => Math.max(max, getTs(t)), 0);
      setThreadManualOrderMap((prev) =>
        updateThreadBucketOrder(prev, bucketKey, nextIds, watermarkMs),
      );
    },
  });

  const toggleWorkspace = (wsId: string) => {
    setExpandedWorkspaces((prev) => {
      const next = new Set(prev);
      if (next.has(wsId)) next.delete(wsId);
      else next.add(wsId);
      return next;
    });
  };

  const toggleWorkspaceThreadList = (wsId: string) => {
    setExpandedWorkspaceThreadLists((prev) => {
      const next = new Set(prev);
      if (next.has(wsId)) next.delete(wsId);
      else next.add(wsId);
      return next;
    });
  };

  const rememberUndo = (action: ShelfAction, thread: RosterThread) => {
    const now = Date.now();
    const placement = shelfPlacement(
      listedThreads.map((item) => asShelfThread(item, now)),
      thread.id,
      now,
    );
    if (!placement) return;
    const next = recordShelfUndo(action, thread.id, placement, now);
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
      onRestoreThread?.(current.threadId);
      if (previous.shelf === 'pinned') onTogglePinThread?.(current.threadId, true);
      return;
    }
    if (current.action === 'Pin' || current.action === 'Unpin') {
      onTogglePinThread?.(current.threadId, previous.shelf === 'pinned');
    }
  };

  useEffect(() => {
    if (!shelfUndo) return;
    const timer = window.setTimeout(() => {
      undoRef.current = null;
      setShelfUndo(null);
    }, SHELF_UNDO_MS);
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

  const changePin = (thread: RosterThread, pinned: boolean) => {
    if (!onTogglePinThread) return;
    rememberUndo(pinned ? 'Pin' : 'Unpin', thread);
    onTogglePinThread(thread.id, pinned);
  };

  const archiveThread = (thread: RosterThread) => {
    if (!onArchiveThread && !onDeleteThread) return;
    rememberUndo('Archive', thread);
    if (onArchiveThread) {
      onArchiveThread(thread.id);
    } else {
      onDeleteThread?.(thread.id);
    }
  };

  const handleCommitRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingThreadId) return;
    const clean = renameTitle.trim();
    if (clean) {
      onRenameThread?.(renamingThreadId, clean);
    }
    setRenamingThreadId(null);
  };

  const commitWorkspaceRename = (wsId: string) => {
    const trimmed = renameWorkspaceValue.trim();
    if (trimmed) {
      void renameWorkspaceAction(wsId, trimmed, onRenameWorkspace);
    }
    setRenamingWorkspaceId(null);
  };

  const handleOpenWorkspaceMenu = (
    ws: WorkspaceWithSsh,
    e: React.MouseEvent,
    anchorRect?: DOMRect,
  ) => {
    e.preventDefault();
    e.stopPropagation();

    if (!openMenu) return;

    const group = ws.pinned ? pinnedWorkspaces : unpinnedWorkspaces;
    const groupIndex = group.findIndex((item) => item.id === ws.id);
    const hasRect = Boolean(anchorRect && (anchorRect.width > 0 || anchorRect.height > 0));
    const menuX = hasRect ? anchorRect!.left : e.clientX;
    const menuY = hasRect ? anchorRect!.bottom + 4 : e.clientY;

    openMenu(
      buildWorkspaceContextMenuState({
        workspace: ws,
        x: menuX,
        y: menuY,
        groupIndex,
        groupLength: group.length,
        primaryActionTitle: t('newThreadEllipsis'),
        primaryActionIcon: <PlusIcon size={13} />,
        pinNoun: 'Project',
        removeDetail: t('keepsProjectFilesAndThreads'),
        readOnly,
        locale,
        onPrimaryAction: () => (onNewChatInWorkspace ? onNewChatInWorkspace(ws.id) : onNewChat?.()),
        onTogglePin: () => void togglePinWorkspaceAction(ws.id, !ws.pinned, onTogglePinWorkspace),
        onMove: (delta) => {
          const target = group[groupIndex + delta];
          if (target) {
            const next = applyWorkspaceOptimisticOrder(
              effectiveWorkspaces.map((item) => item.id),
              ws.id,
              target.id,
            );
            if (next) {
              setWorkspaceOrder(next);
            }
          }
          const toIndex = resolveWorkspaceMoveTargetIndex(workspaces, group, ws.id, delta);
          if (toIndex !== null) {
            void moveWorkspaceAction(ws.id, toIndex, onMoveWorkspace);
          }
        },
        onReveal: () => void revealWorkspaceAction(ws.id, onRevealWorkspace),
        onCopyPath: () => void copyWorkspacePathAction(ws, onCopyWorkspacePath),
        onStartRename: () => {
          setRenamingWorkspaceId(ws.id);
          setRenameWorkspaceValue(ws.displayName);
        },
        onRemoveFromList: () => void removeWorkspaceAction(ws.id, onRemoveWorkspaceFromList),
      }),
    );
  };

  const handleOpenThreadMenu = (thread: ChatThreadSummary, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (!openMenu) return;

    const isPinned = thread.isPinned ?? thread.pinned ?? false;
    const unregisteredDir = unregisteredWorkingDirectoryOf(thread);

    const sections: MenuItem[][] = [
      [
        {
          id: 'open-split-right',
          title: t('openInSplitRight'),
          icon: <Columns2 size={12} />,
          action: () => {
            requestThreadSplit({
              action: 'open-in-split',
              threadId: thread.id,
              axis: 'vertical',
            });
          },
        },
        {
          id: 'open-split-down',
          title: t('openInSplitDown'),
          icon: <Rows2 size={12} />,
          action: () => {
            requestThreadSplit({
              action: 'open-in-split',
              threadId: thread.id,
              axis: 'horizontal',
            });
          },
        },
      ],
      ...(unregisteredDir
        ? [
            [
              {
                id: 'add-folder-as-project',
                title: t('addFolderAsProject', { name: unregisteredDir.name }),
                detail: unregisteredDir.path,
                icon: <FolderPlus size={12} />,
                action: () => {
                  void addWorkspaceByPath(unregisteredDir.path).then((created) => {
                    if (created) {
                      window.dispatchEvent(new CustomEvent('kite:workspaces-changed'));
                      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
                    }
                  });
                },
              },
            ],
          ]
        : []),
      [
        {
          id: 'rename',
          title: t('renameEllipsis'),
          icon: <PencilIcon size={12} />,
          action: () => {
            setRenamingThreadId(thread.id);
            setRenameTitle(thread.title);
          },
        },
        onRegenerateTitle
          ? (() => {
              const isRowRegenerating = regeneratingThreadIds
                ? regeneratingThreadIds.has(thread.id)
                : Boolean(titlePending);
              return {
                id: 'regenerate-title',
                title: t('regenerateTitle'),
                detail: thread.titleOrigin === 'user' ? t('manualTitleIsPinned') : undefined,
                icon: <RefreshIcon size={12} className={isRowRegenerating ? 'animate-spin' : undefined} />,
                disabled: isRowRegenerating,
                action: () => {
                  if (isRowRegenerating) return;
                  onRegenerateTitle(thread.id);
                },
              };
            })()
          : null,
        onTogglePinThread
          ? {
              id: 'pin',
              title: isPinned ? t('unpin') : t('pinToTop'),
              icon: <PinIcon size={12} filled={isPinned} />,
              action: () => changePin(thread, !isPinned),
            }
          : null,
      ].filter(Boolean) as MenuItem[],
      [
        onArchiveThread || onDeleteThread
          ? {
              id: 'archive',
              title: t('archive'),
              icon: <ArchiveIcon size={12} />,
              action: () => archiveThread(thread),
            }
          : null,
        onDeleteThread
          ? {
              id: 'delete',
              title: t('deleteChat'),
              role: 'destructive',
              icon: <TrashIcon size={12} />,
              action: () => onDeleteThread(thread.id),
            }
          : null,
      ].filter(Boolean) as MenuItem[],
    ];

    openMenu({
      x: e.clientX,
      y: e.clientY,
      header: {
        title: thread.title,
        subtitle: thread.provider?.toUpperCase() || t('chatSubtitle'),
      },
      sections,
      targetId: thread.id,
    });
  };

  const formatLocalizedRollupBadge = (rollup: ParentThreadRollup): string | null => {
    if (!rollup.rollupBadge) return null;
    if (rollup.hasApproval) {
      return rollup.attentionCount > 1
        ? t('manyNeedApproval', { count: rollup.attentionCount })
        : t('childAttentionApproval');
    }
    if (rollup.hasInput) return t('childAttentionInput');
    if (rollup.hasBlocked) return t('manyBlocked', { count: rollup.attentionCount });
    return rollup.runningCount === 1
      ? t('oneSubagent')
      : t('manySubagents', { count: rollup.runningCount });
  };

  const formatUndoAction = (action: ShelfAction): string => {
    switch (action) {
      case 'Archive':
        return t('undoActionArchive');
      case 'Pin':
        return t('undoActionPin');
      case 'Unpin':
        return t('undoActionUnpin');
      case 'Settle':
        return t('undoActionSettle');
      case 'Snooze':
        return t('undoActionSnooze');
      case 'draft-discard':
        return t('undoActionDraftDiscard');
    }
  };

  const renderRow = (
    thread: ChatThreadSummary,
    scopeKey: string,
    nested = false,
    folderName?: string,
  ) => {
    const isSelected = thread.id === selectedThreadId;
    const isPinned = Boolean(thread.isPinned || thread.pinned);
    const isMenuOpen = menuTargetId === thread.id;
    const activeChildren = activeChildrenByParent.get(thread.id) ?? [];
    const rollup = parentThreadRollupStatus(thread, activeChildren);
    const effectiveStatus = (rollup.effectiveStatus as ChatThreadSummary['status']) ?? thread.status;
    const rollupLabel = formatLocalizedRollupBadge(rollup);
    const trailingText =
      rollupLabel ??
      formatThreadTrailing({ ...thread, status: effectiveStatus }, undefined, locale);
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
    const engineLabel = thread.provider
      ? engineDisplayNames[thread.provider] || thread.provider
      : '';
    const diffstatLabel =
      rosterThread.diffstat && (rosterThread.diffstat.added || rosterThread.diffstat.removed)
        ? `+${rosterThread.diffstat.added ?? 0} -${rosterThread.diffstat.removed ?? 0}`
        : '';
    const hasMetaRow = Boolean(
      statusMetaLabel || workspaceMetaLabel || engineLabel || diffstatLabel,
    );

    if (renamingThreadId === thread.id) {
      return (
        <form
          key={thread.id}
          aria-label={t('renameEntityAria', { name: thread.title })}
          className="chat-rail-rename"
          onSubmit={handleCommitRename}
        >
          <label className="sr-only" htmlFor={`rename-${thread.id}`}>
            {t('threadTitleLabel')}
          </label>
          <input
            id={`rename-${thread.id}`}
            maxLength={1024}
            ref={renameInputRef}
            value={renameTitle}
            onChange={(e) => setRenameTitle(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setRenamingThreadId(null);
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
            onClick={() => setRenamingThreadId(null)}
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
    const row = (
      <>
        <button
          type="button"
          aria-current={isSelected ? 'page' : undefined}
          aria-expanded={isMenuOpen}
          aria-haspopup="menu"
          aria-label={`${thread.title}, ${trailingText}`}
          className="chat-thread-row__select" {...getThreadPrefetchHandlers(thread.id)}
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
          onContextMenu={(e) => handleOpenThreadMenu(thread, e)}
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
              <BrandLogo engine={thread.provider || 'antigravity'} size={13} className="chat-thread-row__logo" />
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
              setExpandedChildGroups((prev) => {
                const next = new Set(prev);
                if (next.has(thread.id)) next.delete(thread.id);
                else next.add(thread.id);
                return next;
              });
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
              changePin(thread, !isPinned);
            }}
            title={isPinned ? t('unpin') : t('pinToTop')}
          >
            <PinIcon size={12} filled={isPinned} />
          </button>
          {onArchiveThread || onDeleteThread ? (
            <button
              type="button"
              aria-label={t('archiveNamedAria', { title: thread.title })}
              onClick={(event) => {
                event.stopPropagation();
                archiveThread(thread);
              }}
              title={t('archive')}
            >
              <ArchiveIcon size={12} />
            </button>
          ) : null}
        </span>
      </>
    );

    const enrichedActiveChildren: SidebarChildSubagentItem[] = childrenExpanded
      ? activeChildren.map((child) => {
          const match = thread.activeSubagents?.find(
            (sub) =>
              (child.subagentId && sub.subagentId === child.subagentId) ||
              (child.childThreadId && sub.childThreadId === child.childThreadId) ||
              (sub.subagentId && sub.subagentId === child.id),
          );
          if (!match) return child;
          const existing = child as SidebarChildSubagentItem;
          return {
            ...child,
            latestActivity: existing.latestActivity ?? match.latestActivity ?? null,
            model: existing.model ?? match.model ?? null,
            stepCount: existing.stepCount ?? match.stepCount ?? null,
          };
        })
      : [];

    const nestedChildrenList = childrenExpanded ? (
      <ActiveChildRows
        parentId={thread.id}
        parentTitle={thread.title}
        workspaceId={thread.workspaceId}
        childrenList={enrichedActiveChildren}
        selectedThreadId={selectedThreadId}
        onSelectParent={onSelectThread}
      />
    ) : null;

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
        key={thread.id}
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
          }}
        >
          {row}
        </div>
        {nestedChildrenList}
      </div>
    );
  };

  const handleOpenRemoteThreadMenu = (
    item: RemoteRosterEntry,
    e: React.MouseEvent,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (!openMenu) return;

    const { node, summary } = item;
    const threadTitle = summary.title?.trim() || t('remoteSidebarUntitledThread');
    const threadKey = buildRemoteThreadKey(node.id, summary.id);

    openMenu({
      x: e.clientX,
      y: e.clientY,
      header: {
        title: threadTitle,
        subtitle: node.name,
      },
      sections: [
        [
          {
            id: 'open-remote-thread',
            title: t('openThread'),
            icon: <Server size={12} />,
            action: () => {
              if (onSelectRemoteThread) {
                onSelectRemoteThread({
                  nodeId: node.id,
                  workspaceId: summary.workspaceId,
                  threadId: summary.id,
                });
              } else {
                openRemoteThread({
                  nodeId: node.id,
                  workspaceId: summary.workspaceId,
                  threadId: summary.id,
                });
              }
            },
          },
          {
            id: 'open-node-ops',
            title: t('openNodeOps'),
            icon: <FolderOpen size={12} />,
            action: () => {
              openRemoteWorkspace({
                nodeId: node.id,
                workspaceId: summary.workspaceId,
                threadId: summary.id,
                tab: 'overview',
                mode: 'node-ops',
              });
            },
          },
        ],
      ],
      targetId: threadKey,
    });
  };

  const renderRemoteRow = (
    item: RemoteRosterEntry,
    nested = false,
    folderName?: string,
  ) => {
    const { node, entry, summary, isRunning, hasPendingApproval } = item;
    const remoteKey = buildRemoteThreadKey(node.id, summary.id);
    const isSelected = selectedRemoteThreadKey === remoteKey;
    const threadTitle = summary.title?.trim() || t('remoteSidebarUntitledThread');
    const osLabel = entry.hostProfile?.os || node.hostProfile?.os || null;
    const hostPillLabel = osLabel ? `${node.name} · ${osLabel}` : node.name;
    const effectiveStatus = isRunning
      ? 'running'
      : hasPendingApproval
        ? 'waiting'
        : summary.status;
    const relativeTimestamp = summary.updatedAtUnixMs
      ? formatRelativeTime(summary.updatedAtUnixMs, undefined, locale)
      : '';
    const statusMetaLabel = hasPendingApproval
      ? t('childAttentionApproval')
      : effectiveStatus === 'error'
        ? t('statusFailed')
        : '';
    const trailingMod = getTrailingModifier(effectiveStatus);
    const isSettled = !isRunning && !hasPendingApproval && effectiveStatus !== 'error' && !summary.unread;
    const isMenuOpen = menuTargetId === remoteKey;

    const rowClassName = `chat-thread-row chat-thread-row--remote${
      isSelected ? ' chat-thread-row--selected chat-thread-row--active' : ''
    }${nested ? ' chat-thread-row--nested' : ''}${
      isMenuOpen ? ' chat-thread-row--menu-open' : ''
    }${isSettled ? ' chat-thread-row--settled' : ''}${
      statusMetaLabel ? ' chat-thread-row--two-line' : ''
    }`;

    return (
      <div
        key={remoteKey}
        className="chat-thread-item"
        data-remote-thread-key={remoteKey}
      >
        <div
          className={rowClassName}
          data-thread-id={remoteKey}
          data-active={isSelected ? 'true' : undefined}
          data-unread={summary.unread ? 'true' : undefined}
        >
          <button
            type="button"
            aria-current={isSelected ? 'page' : undefined}
            aria-label={`${threadTitle}, ${hostPillLabel}`}
            className="chat-thread-row__select"
            onPointerEnter={() => {
              void remoteNodeStore.prefetchThread(node.id, summary.id);
            }}
            onClick={() => {
              if (onSelectRemoteThread) {
                onSelectRemoteThread({
                  nodeId: node.id,
                  workspaceId: summary.workspaceId,
                  threadId: summary.id,
                });
              } else {
                openRemoteThread({
                  nodeId: node.id,
                  workspaceId: summary.workspaceId,
                  threadId: summary.id,
                });
              }
            }}
            onContextMenu={(e) => handleOpenRemoteThreadMenu(item, e)}
            title={folderName ? `${threadTitle} · ${folderName} · ${hostPillLabel}` : `${threadTitle} · ${hostPillLabel}`}
          >
            <span className="chat-thread-row__lead" aria-hidden="true">
              {isRunning ? (
                <AgentStatusIndicator status="running" size={12} />
              ) : (
                <i
                  aria-hidden="true"
                  className={getStatusDotClass(effectiveStatus, Boolean(summary.unread))}
                  data-unread={summary.unread ? 'true' : undefined}
                />
              )}
            </span>
            <span className="chat-thread-row__copy">
              <span className="chat-thread-row__headline">
                <BrandLogo
                  engine={summary.provider || 'antigravity'}
                  size={13}
                  className="chat-thread-row__logo"
                />
                <span className="chat-thread-row__title">{threadTitle}</span>
                <span
                  className="chat-thread-row__host-pill"
                  title={hostPillLabel}
                >
                  <Server size={10} aria-hidden="true" />
                  <span className="chat-thread-row__host-pill-label">{hostPillLabel}</span>
                </span>
                {hasPendingApproval ? (
                  <ShieldAlert
                    size={11}
                    aria-label={t('childAttentionApproval')}
                    className="chat-thread-row__trailing chat-thread-row__trailing--waiting"
                  />
                ) : null}
                {relativeTimestamp ? (
                  <span
                    aria-hidden="true"
                    className="chat-thread-row__trailing chat-thread-row__timestamp"
                  >
                    {relativeTimestamp}
                  </span>
                ) : null}
              </span>
              {statusMetaLabel ? (
                <span className="chat-thread-row__meta">
                  <span className={`chat-thread-row__status${trailingMod}`}>
                    {statusMetaLabel}
                  </span>
                </span>
              ) : null}
            </span>
          </button>
        </div>
      </div>
    );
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
    const currentId = focusedRowId ?? selectedThreadId;
    const nextId = resolveNextTriageThreadId(visibleTriageThreadIds, currentId, dir);
    if (!nextId) return;
    event.preventDefault();
    onSelectThread?.(nextId);
    triageRowButtonRefs.current.get(nextId)?.focus();
  };

  const renderTriageRow = (thread: RosterThread, sectionId: TriageSectionId) => {
    const isSelected = thread.id === selectedThreadId;
    const wsName = thread.workspaceId ? workspaceNameById.get(thread.workspaceId) : undefined;
    const gitSummary = thread.workspaceId ? workspaceGitSummaries?.[thread.workspaceId] : undefined;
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
    const snoozePresets: ReadonlyArray<{ id: SnoozePreset; label: string }> = [
      { id: '1h', label: t('snooze1h') },
      { id: 'tonight', label: t('snoozeTonight') },
      { id: 'tomorrow', label: t('snoozeTomorrow') },
    ];

    return (
      <div
        key={thread.id}
        className={`triage-inbox__row${isSelected ? ' triage-inbox__row--selected triage-inbox__row--active' : ''}`}
        data-thread-id={thread.id}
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
            aria-label={`${thread.title}, ${trailingLabel}`}
            className="triage-inbox__row-select" {...getThreadPrefetchHandlers(thread.id)}
            onClick={() => onSelectThread?.(thread.id)}
            onContextMenu={(e) => handleOpenThreadMenu(thread, e)}
            title={wsName ? `${thread.title} · ${wsName}` : thread.title}
          >
            {thread.status === 'running' ? (
              <AgentStatusIndicator status="running" size={12} />
            ) : (
              <i
                aria-hidden="true"
                className={getStatusDotClass(thread.status, Boolean(thread.unread))}
                data-unread={thread.unread ? 'true' : undefined}
              />
            )}
            <BrandLogo engine={thread.provider || 'antigravity'} size={14} className="chat-thread-row__logo" />
            <span className="chat-thread-row__title">{thread.title}</span>
            {trailingLabel ? (
              <span aria-hidden="true" className={`chat-thread-row__trailing${getTrailingModifier(thread.status)}`}>
                {trailingLabel}
              </span>
            ) : null}
          </button>
        </div>

        <div className="triage-inbox__row-meta">
          <div className="triage-inbox__chips">
            {wsName ? <span className="triage-inbox__ws-pill">{wsName}</span> : null}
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
                    setSnoozePickerThreadId(null);
                    updateTriageState(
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
                    setSnoozePickerThreadId((curr) => (curr === thread.id ? null : thread.id));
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
                  updateTriageState((prev) => restoreTriageThread(prev, thread.id));
                }}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {isSnoozePickerOpen && (
          <div className="triage-inbox__snooze-bar" role="group" aria-label={t('snoozeUntilAria', { title: thread.title })}>
            {snoozePresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="triage-inbox__snooze-opt"
                onClick={(e) => {
                  e.stopPropagation();
                  setSnoozePickerThreadId(null);
                  updateTriageState(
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

  const renderToolbar = (includeStatusFilter: boolean) => (
    <div className="chat-rail__toolbar" data-testid="thread-sidebar-toolbar">
      <div className="chat-rail__search">
        <span aria-hidden="true" className="chat-rail__search-icon">
          <SearchIcon size={13} />
        </span>
        <input
          type="text"
          aria-label={t('searchThreads')}
          title={t('searchThreadsTitle')}
          className="chat-rail__search-input"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.currentTarget.value)}
          placeholder={
            includeStatusFilter ? t('searchThreadsPlaceholder') : t('searchInboxPlaceholder')
          }
        />
        {searchQuery ? (
          <button
            type="button"
            className="chat-rail__search-clear"
            aria-label={t('clearSearchAria')}
            onClick={() => setSearchQuery('')}
          >
            <CloseIcon size={11} />
          </button>
        ) : (
          <kbd aria-hidden="true" className="chat-rail__search-kbd">
            {searchShortcut}
          </kbd>
        )}
      </div>

      {runningThreadsCount > 0 ? (
        <span
          className="chat-rail__live-badge"
          data-testid="thread-sidebar-live-count"
          title={t('runningCountLabel', { count: runningThreadsCount })}
          aria-label={t('runningCountLabel', { count: runningThreadsCount })}
        >
          <span aria-hidden="true" className="chat-rail__live-dot" />
          <span>{liveBadgeLabel}</span>
        </span>
      ) : null}

      <div className="chat-rail__toolbar-actions">
        {includeStatusFilter ? (
          <div className="chat-rail__filter-wrap" ref={filterMenuRef}>
            <button
              type="button"
              className={`chat-rail__toolbar-btn${
                effectiveStatusFilter !== 'all' ? ' chat-rail__toolbar-btn--active' : ''
              }`}
              aria-label={t('filterThreads')}
              title={t('filterThreads')}
              aria-expanded={filterMenuOpen}
              aria-haspopup="menu"
              data-active={effectiveStatusFilter !== 'all' ? 'true' : undefined}
              onClick={() => setFilterMenuOpen((prev) => !prev)}
            >
              <ListFilter size={14} aria-hidden="true" />
            </button>
            {filterMenuOpen && (
              <div
                className="chat-rail__filter-menu"
                role="menu"
                aria-label={t('threadStatusFilterAria')}
              >
                {THREAD_STATUS_FILTERS.map((option) => {
                  const selected = effectiveStatusFilter === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={`chat-rail__filter-option${
                        selected ? ' chat-rail__filter-option--selected' : ''
                      }`}
                      onClick={() => selectStatusFilter(option.id)}
                    >
                      <span>{t(option.labelKey)}</span>
                      {selected ? <Check size={12} aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {onAddWorkspace ? (
          <button
            type="button"
            className="chat-rail__toolbar-btn"
            aria-label={t('addProject')}
            title={t('addProject')}
            onClick={onAddWorkspace}
          >
            <FolderPlus size={14} aria-hidden="true" />
          </button>
        ) : null}

        {onNewChat ? (
          <button
            type="button"
            className="chat-rail__toolbar-btn sidebar__add"
            aria-label={t('newThread')}
            title={t('newThread')}
            onClick={onNewChat}
          >
            <PlusIcon size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );

  const renderBottomDockActions = () => (
    <>
      {onOpenRoutines ? (
        <button
          type="button"
          aria-label={t('routines')}
          aria-pressed={routinesOpen}
          className={`chat-rail__more sidebar__routines-button${
            routinesOpen ? ' sidebar__routines-button--active' : ''
          }`}
          onClick={onOpenRoutines}
        >
          <Clock size={13} aria-hidden="true" />
          <span>{t('routines')}</span>
        </button>
      ) : null}

      <button
        type="button"
        aria-label={
          typeof archivedCount === 'number' && archivedCount > 0
            ? t('archivedThreadsWithCountAria', { count: archivedCount })
            : t('archivedThreads')
        }
        className="chat-rail__more"
        onClick={onOpenArchivedChats}
      >
        <ArchiveIcon size={13} />
        <span>{t('archivedThreads')}</span>
        {typeof archivedCount === 'number' && archivedCount > 0 && (
          <span className="chat-rail__badge" aria-hidden="true">
            {archivedCount}
          </span>
        )}
      </button>
    </>
  );

  if (isTriageInboxMode) {
    const totalTriageActive = triageSections.needsYou.length + triageSections.running.length;
    return (
      <nav
        aria-label={t('triageInbox')}
        className="chat-rail"
        data-sidebar-mode="triage-inbox"
        onKeyDown={handleTriageKeyDown}
      >
        {renderToolbar(false)}

        <div className="chat-rail__body triage-inbox">
          {renderAgentsBand?.({ searchQuery: query, statusFilter: effectiveStatusFilter })}

          {triageSections.needsYou.length > 0 && (
            <section className="triage-inbox__section" data-testid="triage-section-needsYou" aria-label={t('needsYou')}>
              <div className="triage-inbox__section-header">
                <span className="triage-inbox__section-title">{t('needsYou')}</span>
                <span className="triage-inbox__count triage-inbox__count--attention">
                  {triageSections.needsYou.length}
                </span>
              </div>
              {triageSections.needsYou.map((t) => renderTriageRow(t, 'needsYou'))}
            </section>
          )}

          {triageSections.running.length > 0 && (
            <section className="triage-inbox__section" data-testid="triage-section-running" aria-label={t('running')}>
              <div className="triage-inbox__section-header">
                <span className="triage-inbox__section-title">{t('running')}</span>
                <span className="triage-inbox__count">{triageSections.running.length}</span>
              </div>
              {triageSections.running.map((t) => renderTriageRow(t, 'running'))}
            </section>
          )}

          {totalTriageActive === 0 && (
            <div className="chat-rail__filter-empty" role="status">
              {query ? t('noMatchingThreadsInInbox') : t('inboxClearEmpty')}
            </div>
          )}

          {triageSections.snoozed.length > 0 && (
            <section className="triage-inbox__section" data-testid="triage-section-snoozed" aria-label={t('snoozed')}>
              <button
                type="button"
                className="triage-inbox__section-header"
                aria-expanded={isTriageSnoozedExpanded}
                onClick={() =>
                  updateTriageState((prev) => ({ ...prev, snoozedExpanded: !isTriageSnoozedExpanded }))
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
              {isTriageSnoozedExpanded && triageSections.snoozed.map((t) => renderTriageRow(t, 'snoozed'))}
            </section>
          )}

          {triageSections.settled.length > 0 && (
            <section className="triage-inbox__section" data-testid="triage-section-settled" aria-label={t('settled')}>
              <button
                type="button"
                className="triage-inbox__section-header"
                aria-expanded={isTriageSettledExpanded}
                onClick={() =>
                  updateTriageState((prev) => ({ ...prev, settledExpanded: !isTriageSettledExpanded }))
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
              {isTriageSettledExpanded && triageSections.settled.map((t) => renderTriageRow(t, 'settled'))}
            </section>
          )}
        </div>

        {triageUndo && (
          <div className="triage-inbox__undo-bar" data-testid="triage-undo-bar" role="status">
            <span className="triage-inbox__undo-label">{triageUndo.label}</span>
            <button
              type="button"
              className="triage-inbox__undo-btn"
              onClick={handleUndoTriage}
            >
              Undo
            </button>
          </div>
        )}

        <div className="chat-rail__bottom" data-testid="thread-rail-bottom">
          {renderBottomDockActions()}
        </div>
      </nav>
    );
  }

  return (
    <nav
      aria-label={t('threadsHeading')}
      className="chat-rail"
      data-workspace-dragging={dragState ? 'true' : undefined}
      data-thread-dragging={threadDragState ? 'true' : undefined}
    >
      {renderToolbar(true)}

      {remoteNodes.length > 0 && (
        <div
          className="chat-rail__host-filter"
          role="group"
          aria-label={t('hostFilterAria')}
          data-testid="thread-host-filter"
        >
          {(
            [
              { id: 'all', labelKey: 'hostFilterAll' },
              { id: 'local', labelKey: 'hostFilterLocal' },
              { id: 'remote', labelKey: 'hostFilterRemote' },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              className={`chat-rail__host-filter-btn${
                hostFilter === option.id ? ' chat-rail__host-filter-btn--active' : ''
              }`}
              aria-pressed={hostFilter === option.id}
              onClick={() => setHostFilter(option.id)}
            >
              {t(option.labelKey)}
            </button>
          ))}
        </div>
      )}

      <div className="chat-rail__body">
        {/* 0. Fixed Agents Team Band */}
        {renderAgentsBand?.({ searchQuery: query, statusFilter: effectiveStatusFilter })}

        {/* 1. Pinned threads */}
        {effectiveHostFilter !== 'remote' && pinnedThreads.length > 0 && (
          <section className="chat-rail__band chat-rail__band--pinned">
            <h3 className="chat-rail__band-title">{t('pinnedThreads')}</h3>
            <section aria-label={t('pinnedThreads')} className="chat-thread-list">
              {pinnedThreads.map((t) => renderRow(t, 'pinned', false))}
            </section>
          </section>
        )}

        {/* 2. Empty state when workspaces.length === 0 */}
        {workspaces.length === 0 && remoteOnlyProjects.length === 0 && (
          <div className="sidebar-empty sidebar-empty--chat">
            <p>{t('emptyThreadsDesc')}</p>
            <button
              type="button"
              className="sidebar-empty__primary"
              onClick={onAddWorkspace}
            >
              <PlusIcon size={12} strokeWidth={2.5} />
              {t('addAFolder')}
            </button>
          </div>
        )}

        {/* 3. Folder list with nested threads */}
        {orderedWorkspaces.map((ws) => {
          const wsWithSsh = ws as WorkspaceWithSsh;
          const sshInfo = wsWithSsh.ssh;
          const localWsThreads =
            effectiveHostFilter === 'remote' ? [] : (workspaceThreadsById.get(ws.id) ?? []);
          const remoteWsThreads =
            effectiveHostFilter === 'local'
              ? []
              : (remoteThreadsByLocalWorkspace.get(ws.id) ?? []);
          const mergedWsItems: Array<
            | { kind: 'local'; thread: RosterThread; sortTs: number }
            | { kind: 'remote'; item: RemoteRosterEntry; sortTs: number }
          > =
            remoteWsThreads.length === 0
              ? localWsThreads.map((thread) => ({
                  kind: 'local' as const,
                  thread,
                  sortTs: resolveThreadSortTimestamp(thread, (id) =>
                    workingAnchorRef.current.get(id),
                  ),
                }))
              : [
                  ...localWsThreads.map((thread) => ({
                    kind: 'local' as const,
                    thread,
                    sortTs: resolveThreadSortTimestamp(thread, (id) =>
                      workingAnchorRef.current.get(id),
                    ),
                  })),
                  ...remoteWsThreads.map((item) => ({
                    kind: 'remote' as const,
                    item,
                    sortTs: item.summary.updatedAtUnixMs ?? 0,
                  })),
                ].sort((a, b) => b.sortTs - a.sortTs);

          if (effectiveHostFilter === 'remote' && mergedWsItems.length === 0) {
            return null;
          }

          const isExpanded = expandedWorkspaces.has(ws.id);
          const effectiveExpanded = isExpanded || (Boolean(query) && mergedWsItems.length > 0);
          const isThreadListExpanded = expandedWorkspaceThreadLists.has(ws.id);
          const hasOverflow = !query && mergedWsItems.length > MAX_COLLAPSED_WORKSPACE_THREADS;
          const visibleWsItems =
            hasOverflow && !isThreadListExpanded
              ? mergedWsItems.slice(0, MAX_COLLAPSED_WORKSPACE_THREADS)
              : mergedWsItems;
          const hiddenCount = mergedWsItems.length - visibleWsItems.length;
          const hasSelectedLocal = selectedThreadId
            ? localWsThreads.some((t) => t.id === selectedThreadId)
            : false;
          const hasSelectedRemote = selectedRemoteThreadKey
            ? remoteWsThreads.some(
                (r) => buildRemoteThreadKey(r.node.id, r.summary.id) === selectedRemoteThreadKey,
              )
            : false;
          const hasSelected = hasSelectedLocal || hasSelectedRemote;
          const hasRunning =
            localWsThreads.some((t) => effectiveThreadForShelf(t).status === 'running') ||
            remoteWsThreads.some((r) => r.isRunning);
          const hasWaiting =
            !hasRunning &&
            (localWsThreads.some((t) => effectiveThreadForShelf(t).status === 'waiting') ||
              remoteWsThreads.some((r) => r.hasPendingApproval || r.summary.status === 'waiting'));
          const hasError =
            !hasRunning &&
            !hasWaiting &&
            (localWsThreads.some((t) => isFailedThread(effectiveThreadForShelf(t))) ||
              remoteWsThreads.some((r) => r.summary.status === 'error'));
          const isRenaming = renamingWorkspaceId === ws.id;
          const isWsMenuOpen = menuTargetId === ws.id;
          const isUnavailable = ws.available === false && !sshInfo;

          const isDraggingThis = dragState?.workspaceId === ws.id;
          const dropPosition =
            dragState?.targetWorkspaceId === ws.id ? (dragState.dropPosition ?? undefined) : undefined;
          const draggable = isWorkspaceDraggable(ws);

          return (
            <div
              key={ws.id}
              className="chat-rail__workspace-branch"
              data-workspace-id={ws.id}
              data-dragging={isDraggingThis ? 'true' : undefined}
              data-drop-position={dropPosition}
            >
              {isRenaming ? (
                <form
                  className="workspace-rename-form chat-rail-rename chat-rail-rename--row"
                  aria-label={t('renameEntityAria', { name: ws.displayName })}
                  onSubmit={(e) => {
                    e.preventDefault();
                    commitWorkspaceRename(ws.id);
                  }}
                >
                  <label className="sr-only" htmlFor={`rename-thread-ws-${ws.id}`}>
                    {t('projectNameLabel')}
                  </label>
                  <input
                    id={`rename-thread-ws-${ws.id}`}
                    ref={wsRenameInputRef}
                    autoFocus
                    maxLength={256}
                    value={renameWorkspaceValue}
                    onChange={(e) => setRenameWorkspaceValue(e.target.value)}
                    placeholder={t('projectNameLabel')}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setRenamingWorkspaceId(null);
                      }
                    }}
                    onBlur={(e) => {
                      if (!e.currentTarget.form?.contains(e.relatedTarget as Node)) {
                        setRenamingWorkspaceId(null);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    aria-label={t('saveProjectNameAria')}
                    title={t('save')}
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    <CheckIcon size={12} />
                  </button>
                  <button
                    type="button"
                    aria-label={t('cancelProjectRenameAria')}
                    title={t('cancel')}
                    onClick={() => setRenamingWorkspaceId(null)}
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    <CloseIcon size={12} />
                  </button>
                </form>
              ) : (
                <div
                  ref={(el) => registerHeaderRef(ws.id, el)}
                  onPointerDown={(e) => handleHeaderPointerDown(ws, e)}
                  className={`workspace-item chat-thread-workspace__header${
                    hasSelected ? ' workspace-item--dimmed' : ''
                  }${
                    effectiveExpanded ? ' chat-thread-workspace__header--expanded' : ''
                  }${
                    ws.pinned ? ' workspace-item--pinned' : ''
                  }${isWsMenuOpen ? ' workspace-item--menu-open' : ''}${
                    isUnavailable ? ' workspace-item--unavailable' : ''
                  }${draggable ? ' workspace-item--draggable' : ''}`}
                  onContextMenu={(e) => handleOpenWorkspaceMenu(wsWithSsh, e)}
                >
                  <button
                    type="button"
                    className="workspace-item__toggle"
                    onClick={() => toggleWorkspace(ws.id)}
                    aria-expanded={effectiveExpanded}
                    title={
                      sshInfo
                        ? `${sshInfo.host}:${sshInfo.folder}`
                        : isUnavailable
                        ? t('folderUnavailable')
                        : ws.displayName
                    }
                  >
                    {effectiveExpanded ? (
                      <FolderOpen size={14} aria-hidden="true" className="workspace-item__folder-icon" />
                    ) : (
                      <Folder size={14} aria-hidden="true" className="workspace-item__folder-icon" />
                    )}
                    <span className="workspace-item__label">{ws.displayName}</span>
                    <span className="workspace-item__meta" aria-hidden="true">
                      {ws.pinned && (
                        <PinIcon size={10} filled className="workspace-item__pin-icon" />
                      )}
                      {!effectiveExpanded && (hasRunning || hasWaiting || hasError) && (
                        <span
                          className={`workspace-item__status-dot${
                            hasRunning
                              ? ' workspace-item__status-dot--running'
                              : hasWaiting
                                ? ' workspace-item__status-dot--waiting'
                                : ' workspace-item__status-dot--error'
                          }`}
                        />
                      )}
                      {mergedWsItems.length > 0 && (
                        <span className="workspace-item__count chat-thread-workspace__count">
                          {mergedWsItems.length}
                        </span>
                      )}
                      <ChevronRightIcon
                        size={11}
                        className={`chat-chevron workspace-item__chevron${effectiveExpanded ? ' chat-chevron--expanded' : ''}`}
                      />
                    </span>
                  </button>
                  <RosterRowDecoratorBadges
                    slot="workspace-row.badge"
                    entityId={ws.id}
                    workspaceId={ws.id}
                    mode="chat"
                  />
                  <div className="workspace-item__actions">
                    <button
                      type="button"
                      className="workspace-item__action workspace-item__action--more"
                      aria-label={t('projectOptionsForAria', { name: ws.displayName })}
                      title={t('projectOptionsEllipsis')}
                      aria-haspopup="menu"
                      aria-expanded={isWsMenuOpen}
                      onPointerDown={() => {
                        closingWsMenuRef.current = isWsMenuOpen ? ws.id : null;
                      }}
                      onClick={(e) => {
                        if (closingWsMenuRef.current === ws.id) {
                          closingWsMenuRef.current = null;
                          e.stopPropagation();
                          return;
                        }
                        handleOpenWorkspaceMenu(
                          wsWithSsh,
                          e,
                          e.currentTarget.getBoundingClientRect(),
                        );
                      }}
                    >
                      <MoreHorizontal size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="workspace-item__action"
                      onClick={() => (onNewChatInWorkspace ? onNewChatInWorkspace(ws.id) : onNewChat?.())}
                      title={t('newThreadInWorkspace', { name: ws.displayName })}
                      aria-label={t('newThreadInWorkspace', { name: ws.displayName })}
                    >
                      <PlusIcon size={13} />
                    </button>
                  </div>
                </div>
              )}

              {effectiveExpanded && mergedWsItems.length > 0 && (
                <section
                  aria-label={t('workspaceThreadsAria', { name: ws.displayName })}
                  className="chat-thread-list chat-thread-list--nested"
                >
                  {visibleWsItems.map((entry) =>
                    entry.kind === 'local'
                      ? renderRow(entry.thread, `ws:${ws.id}`, true, ws.displayName)
                      : renderRemoteRow(entry.item, true, ws.displayName),
                  )}
                  {hasOverflow && (
                    <button
                      type="button"
                      className="chat-thread-workspace__more"
                      aria-expanded={isThreadListExpanded}
                      onClick={() => toggleWorkspaceThreadList(ws.id)}
                    >
                      {isThreadListExpanded ? t('showLess') : t('moreCount', { count: hiddenCount })}
                    </button>
                  )}
                </section>
              )}
            </div>
          );
        })}

        {/* 3b. VPS-only unmatched projects */}
        {effectiveHostFilter !== 'local' &&
          remoteOnlyProjects.map((project) => {
            const isExpanded = !collapsedRemoteProjects.has(project.key) || Boolean(query);
            const hasRunning = project.threads.some((r) => r.isRunning);
            const hasWaiting =
              !hasRunning &&
              project.threads.some((r) => r.hasPendingApproval || r.summary.status === 'waiting');
            const hasError =
              !hasRunning && !hasWaiting && project.threads.some((r) => r.summary.status === 'error');
            const hasSelected = selectedRemoteThreadKey
              ? project.threads.some(
                  (r) => buildRemoteThreadKey(r.node.id, r.summary.id) === selectedRemoteThreadKey,
                )
              : false;

            return (
              <div
                key={project.key}
                className="chat-rail__workspace-branch"
                data-remote-project-key={project.key}
              >
                <div
                  className={`workspace-item chat-thread-workspace__header${
                    hasSelected ? ' workspace-item--dimmed' : ''
                  }${isExpanded ? ' chat-thread-workspace__header--expanded' : ''}`}
                >
                  <button
                    type="button"
                    className="workspace-item__toggle"
                    aria-expanded={isExpanded}
                    title={
                      project.hostOs
                        ? `${project.displayName} · ${project.node.name} · ${project.hostOs}`
                        : `${project.displayName} · ${project.node.name}`
                    }
                    onClick={() => {
                      setCollapsedRemoteProjects((prev) => {
                        const next = new Set(prev);
                        if (next.has(project.key)) next.delete(project.key);
                        else next.add(project.key);
                        return next;
                      });
                    }}
                  >
                    {isExpanded ? (
                      <FolderOpen size={14} aria-hidden="true" className="workspace-item__folder-icon" />
                    ) : (
                      <Folder size={14} aria-hidden="true" className="workspace-item__folder-icon" />
                    )}
                    <span className="workspace-item__label">{project.displayName}</span>
                    <span className="workspace-item__host-badge">{t('vpsHostBadge')}</span>
                    <span className="workspace-item__meta" aria-hidden="true">
                      {!isExpanded && (hasRunning || hasWaiting || hasError) && (
                        <span
                          className={`workspace-item__status-dot${
                            hasRunning
                              ? ' workspace-item__status-dot--running'
                              : hasWaiting
                                ? ' workspace-item__status-dot--waiting'
                                : ' workspace-item__status-dot--error'
                          }`}
                        />
                      )}
                      {project.threads.length > 0 && (
                        <span className="workspace-item__count chat-thread-workspace__count">
                          {project.threads.length}
                        </span>
                      )}
                      <ChevronRightIcon
                        size={11}
                        className={`chat-chevron workspace-item__chevron${
                          isExpanded ? ' chat-chevron--expanded' : ''
                        }`}
                      />
                    </span>
                  </button>
                  <div className="workspace-item__actions">
                    <button
                      type="button"
                      className="workspace-item__action"
                      aria-label={t('newRemoteThreadInWorkspace', { name: project.displayName })}
                      title={t('newRemoteThreadInWorkspace', { name: project.displayName })}
                      onClick={() =>
                        openRemoteWorkspace({
                          nodeId: project.node.id,
                          ...(project.remoteWorkspace?.id
                            ? { workspaceId: project.remoteWorkspace.id }
                            : {}),
                          tab: 'thread',
                          mode: 'inline-thread',
                        })
                      }
                    >
                      <PlusIcon size={13} />
                    </button>
                  </div>
                </div>

                {isExpanded && project.threads.length > 0 && (
                  <section
                    aria-label={t('remoteWorkspaceThreadsAria', { name: project.displayName })}
                    className="chat-thread-list chat-thread-list--nested"
                  >
                    {project.threads.map((item) => renderRemoteRow(item, true, project.displayName))}
                  </section>
                )}
              </div>
            );
          })}

        {/* 4. Other threads */}
        {effectiveHostFilter !== 'remote' && activeOtherThreads.length > 0 && (
          <section className="chat-rail__band">
            <h3 className="chat-rail__band-title">{t('otherThreads')}</h3>
            <section aria-label={t('otherThreads')} className="chat-thread-list">
              {activeOtherThreads.map((t) => renderRow(t, 'other', false))}
            </section>
          </section>
        )}

        {effectiveStatusFilter !== 'all' &&
          totalVisibleCount === 0 &&
          remoteThreadsByLocalWorkspace.size === 0 &&
          remoteOnlyProjects.length === 0 && (
          <div className="chat-rail__filter-empty" role="status">
            {effectiveStatusFilter === 'needsYou' ? t('noThreadsNeedAttention') : t('noActiveThreads')}
          </div>
        )}
      </div>

      {/* 5 & 6. Bottom-anchored lower dock */}
      <div className="chat-rail__bottom" data-testid="thread-rail-bottom">
        {effectiveHostFilter !== 'remote' && snoozedThreads.length > 0 && (
          <section className="chat-rail__band" aria-label={t('snoozed')}>
            <h3 className="chat-rail__band-title">{t('snoozed')}</h3>
            <section aria-label={t('snoozedThreadsAria')} className="chat-thread-list">
              {snoozedThreads.map((thread) => renderRow(thread, 'snoozed', false))}
            </section>
          </section>
        )}

        {effectiveHostFilter !== 'remote' && settledOtherThreads.length > 0 && (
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
                {settledOtherThreads.map((t) => renderRow(t, 'settled', false))}
              </section>
            )}
          </section>
        )}

        {shelfUndo ? (
          <div className="chat-rail__undo rounded-card" role="status">
            <span>{formatUndoAction(shelfUndo.action)}</span>
            <button type="button" className="chrome-button" onClick={runUndo}>
              {t('undo')}
            </button>
          </div>
        ) : null}

        {renderBottomDockActions()}
      </div>
      <WorkspaceDragGhost dragState={dragState} />
      <ThreadDragGhost dragState={threadDragState} />
    </nav>
  );
};

export const ThreadRoster = React.memo(ThreadRosterInner);
