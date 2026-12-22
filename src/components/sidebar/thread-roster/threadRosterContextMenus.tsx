import React from 'react';
import { Columns2, FolderPlus, Rows2 } from 'lucide-react';
import type { Workspace } from '../../../types';
import type { AppLocale } from '../../../lib/i18n/core';
import type { ChatThreadSummary, ContextMenuState, MenuItem } from '../types';
import { requestThreadSplit } from '../../../lib/threadSplitNav';
import { addWorkspaceByPath } from '../../../lib/ipc/core';
import { unregisteredWorkingDirectoryOf } from '../../../lib/workspacePathLabel';
import {
  ArchiveIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from '../sidebarIcons';
import {
  applyWorkspaceOptimisticOrder,
  buildWorkspaceContextMenuState,
  copyWorkspacePathAction,
  moveWorkspaceAction,
  removeWorkspaceAction,
  renameWorkspaceAction,
  resolveWorkspaceMoveTargetIndex,
  revealWorkspaceAction,
  togglePinWorkspaceAction,
  type WorkspaceWithSsh,
} from '../workspaceMenuHelpers';
import type { RosterThread, SidebarMessageKey } from './threadRosterHelpers';

export function openWorkspaceRosterContextMenu(params: {
  ws: WorkspaceWithSsh;
  event: React.MouseEvent;
  anchorRect?: DOMRect;
  openMenu?: (menu: ContextMenuState) => void;
  workspaces: Workspace[];
  effectiveWorkspaces: Workspace[];
  pinnedWorkspaces: Workspace[];
  unpinnedWorkspaces: Workspace[];
  readOnly: boolean;
  locale: AppLocale;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  onNewChatInWorkspace?: (workspaceId: string) => void;
  onNewChat?: () => void;
  onTogglePinWorkspace?: (id: string, pinned: boolean) => void;
  onMoveWorkspace?: (workspaceId: string, toIndex: number) => void;
  onRevealWorkspace?: (workspaceId: string) => void;
  onCopyWorkspacePath?: (id: string) => void;
  onRemoveWorkspaceFromList?: (id: string) => void;
  setWorkspaceOrder: (order: string[] | null) => void;
  setRenamingWorkspaceId: (id: string | null) => void;
  setRenameWorkspaceValue: (value: string) => void;
}): void {
  const {
    ws,
    event,
    anchorRect,
    openMenu,
    workspaces,
    effectiveWorkspaces,
    pinnedWorkspaces,
    unpinnedWorkspaces,
    readOnly,
    locale,
    t,
    onNewChatInWorkspace,
    onNewChat,
    onTogglePinWorkspace,
    onMoveWorkspace,
    onRevealWorkspace,
    onCopyWorkspacePath,
    onRemoveWorkspaceFromList,
    setWorkspaceOrder,
    setRenamingWorkspaceId,
    setRenameWorkspaceValue,
  } = params;
  event.preventDefault();
  event.stopPropagation();
  if (!openMenu) return;

  const group = ws.pinned ? pinnedWorkspaces : unpinnedWorkspaces;
  const groupIndex = group.findIndex((item) => item.id === ws.id);
  const hasRect = Boolean(anchorRect && (anchorRect.width > 0 || anchorRect.height > 0));
  openMenu(
    buildWorkspaceContextMenuState({
      workspace: ws,
      x: hasRect ? anchorRect!.left : event.clientX,
      y: hasRect ? anchorRect!.bottom + 4 : event.clientY,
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
          if (next) setWorkspaceOrder(next);
        }
        const toIndex = resolveWorkspaceMoveTargetIndex(workspaces, group, ws.id, delta);
        if (toIndex !== null) void moveWorkspaceAction(ws.id, toIndex, onMoveWorkspace);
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
}

export function openThreadRosterContextMenu(params: {
  thread: ChatThreadSummary;
  event: React.MouseEvent;
  openMenu?: (menu: ContextMenuState) => void;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  setRenamingThreadId: (id: string | null) => void;
  setRenameTitle: (title: string) => void;
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingThreadIds?: ReadonlySet<string>;
  titlePending: boolean;
  onTogglePinThread?: (id: string, pinned: boolean) => void;
  onChangePin: (thread: RosterThread, pinned: boolean) => void;
  onArchiveThread?: (id: string) => void;
  onDeleteThread?: (id: string) => void;
  onArchive: (thread: RosterThread) => void;
}): void {
  const {
    thread,
    event,
    openMenu,
    t,
    setRenamingThreadId,
    setRenameTitle,
    onRegenerateTitle,
    regeneratingThreadIds,
    titlePending,
    onTogglePinThread,
    onChangePin,
    onArchiveThread,
    onDeleteThread,
    onArchive,
  } = params;
  event.preventDefault();
  event.stopPropagation();
  if (!openMenu) return;

  const isPinned = thread.isPinned ?? thread.pinned ?? false;
  const unregisteredDir = unregisteredWorkingDirectoryOf(thread);
  const sections: MenuItem[][] = [
    [
      {
        id: 'open-split-right',
        title: t('openInSplitRight'),
        icon: <Columns2 size={12} />,
        action: () =>
          requestThreadSplit({ action: 'open-in-split', threadId: thread.id, axis: 'vertical' }),
      },
      {
        id: 'open-split-down',
        title: t('openInSplitDown'),
        icon: <Rows2 size={12} />,
        action: () =>
          requestThreadSplit({ action: 'open-in-split', threadId: thread.id, axis: 'horizontal' }),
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
              icon: (
                <RefreshIcon size={12} className={isRowRegenerating ? 'animate-spin' : undefined} />
              ),
              disabled: isRowRegenerating,
              action: () => {
                if (!isRowRegenerating) onRegenerateTitle(thread.id);
              },
            };
          })()
        : null,
      onTogglePinThread
        ? {
            id: 'pin',
            title: isPinned ? t('unpin') : t('pinToTop'),
            icon: <PinIcon size={12} filled={isPinned} />,
            action: () => onChangePin(thread, !isPinned),
          }
        : null,
    ].filter(Boolean) as MenuItem[],
    [
      onArchiveThread || onDeleteThread
        ? {
            id: 'archive',
            title: t('archive'),
            icon: <ArchiveIcon size={12} />,
            action: () => onArchive(thread),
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
    x: event.clientX,
    y: event.clientY,
    header: {
      title: thread.title,
      subtitle: thread.provider?.toUpperCase() || t('chatSubtitle'),
    },
    sections,
    targetId: thread.id,
  });
}

export { renameWorkspaceAction };
