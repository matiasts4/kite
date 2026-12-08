import React from 'react';
import { getAppLocale, translate, type AppLocale } from '../../lib/i18n/core';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import { invokeCommand } from '../../lib/ipc';
import type { Workspace } from '../../types';
import type { ContextMenuState, MenuItem } from './types';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  FolderOpenIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  TrashIcon,
} from './sidebarIcons';

export interface WorkspaceWithSsh extends Workspace {
  ssh?: { host: string; folder: string };
}

export function getRevealWorkspaceTitle(locale: AppLocale = getAppLocale()): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Windows/i.test(ua)) {
    return translate(sidebarNavigationMessages, 'revealInFileExplorer', undefined, locale);
  }
  if (/Mac OS X|Macintosh/i.test(ua)) {
    return translate(sidebarNavigationMessages, 'revealInFinder', undefined, locale);
  }
  return translate(sidebarNavigationMessages, 'openInFileManager', undefined, locale);
}

export function splitWorkspacesByPin<T extends Workspace>(workspaces: readonly T[]): {
  pinnedWorkspaces: T[];
  unpinnedWorkspaces: T[];
  orderedWorkspaces: T[];
} {
  const pinnedWorkspaces = workspaces.filter((w) => w.pinned);
  const unpinnedWorkspaces = workspaces.filter((w) => !w.pinned);
  return {
    pinnedWorkspaces,
    unpinnedWorkspaces,
    orderedWorkspaces: [...pinnedWorkspaces, ...unpinnedWorkspaces],
  };
}

export function resolveWorkspaceDropTargetIndex(
  rawWorkspaces: readonly Workspace[],
  group: readonly Workspace[],
  draggedId: string,
  targetGroupIndex: number,
): number | null {
  const fromGroupIndex = group.findIndex((item) => item.id === draggedId);
  if (fromGroupIndex < 0) return null;
  if (targetGroupIndex < 0 || targetGroupIndex >= group.length) return null;
  if (targetGroupIndex === fromGroupIndex) return null;
  const target = group[targetGroupIndex];
  if (!target) return null;
  const rawIndex = rawWorkspaces.findIndex((item) => item.id === target.id);
  return rawIndex >= 0 ? rawIndex : null;
}

export function resolveWorkspaceMoveTargetIndex(
  rawWorkspaces: readonly Workspace[],
  group: readonly Workspace[],
  wsId: string,
  delta: -1 | 1,
): number | null {
  const groupIndex = group.findIndex((item) => item.id === wsId);
  if (groupIndex < 0) return null;
  return resolveWorkspaceDropTargetIndex(rawWorkspaces, group, wsId, groupIndex + delta);
}

export function applyWorkspaceOptimisticOrder(
  orderedIds: readonly string[],
  draggedId: string,
  targetId: string,
): string[] | null {
  const fromIndex = orderedIds.indexOf(draggedId);
  const toIndex = orderedIds.indexOf(targetId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return null;
  const next = orderedIds.slice();
  const [item] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, item);
  return next;
}

export function calculateWorkspaceDropSlot(
  groupIds: readonly string[],
  headerMidsById: ReadonlyMap<string, number>,
  draggedId: string,
  clientY: number,
): number | null {
  const fromIndex = groupIds.indexOf(draggedId);
  if (fromIndex < 0 || groupIds.length < 2) return null;
  let slot = 0;
  for (const id of groupIds) {
    if (id === draggedId) continue;
    const midY = headerMidsById.get(id);
    if (midY !== undefined && clientY > midY) {
      slot += 1;
    }
  }
  return Math.max(0, Math.min(groupIds.length - 1, slot));
}

export async function togglePinWorkspaceAction(
  wsId: string,
  pinned: boolean,
  onTogglePinWorkspace?: (id: string, pinned: boolean) => void,
): Promise<void> {
  if (onTogglePinWorkspace) {
    onTogglePinWorkspace(wsId, pinned);
    return;
  }
  try {
    await invokeCommand('set_workspace_pinned', {
      supportedSchemaVersion: 1,
      workspaceId: wsId,
      pinned,
    });
  } catch (err) {
    console.error('Failed to toggle pin workspace:', err);
  }
}

export async function renameWorkspaceAction(
  wsId: string,
  name: string,
  onRenameWorkspace?: (id: string, newName: string) => void,
): Promise<void> {
  if (onRenameWorkspace) {
    onRenameWorkspace(wsId, name);
    return;
  }
  try {
    await invokeCommand('rename_workspace', {
      supportedSchemaVersion: 1,
      workspaceId: wsId,
      name,
    });
  } catch (err) {
    console.error('Failed to rename workspace:', err);
  }
}

export async function removeWorkspaceAction(
  wsId: string,
  onRemoveWorkspaceFromList?: (id: string) => void,
): Promise<void> {
  if (onRemoveWorkspaceFromList) {
    onRemoveWorkspaceFromList(wsId);
    return;
  }
  try {
    await invokeCommand('remove_workspace_from_list', {
      supportedSchemaVersion: 1,
      workspaceId: wsId,
    });
  } catch (err) {
    console.error('Failed to remove workspace:', err);
  }
}

export async function moveWorkspaceAction(
  wsId: string,
  toIndex: number,
  onMoveWorkspace?: (workspaceId: string, toIndex: number) => void,
): Promise<void> {
  if (onMoveWorkspace) {
    onMoveWorkspace(wsId, toIndex);
    return;
  }
  try {
    await invokeCommand('move_workspace', {
      supportedSchemaVersion: 1,
      workspaceId: wsId,
      toIndex,
    });
  } catch (err) {
    console.error('Failed to move workspace:', err);
  }
}

export async function revealWorkspaceAction(
  wsId: string,
  onRevealWorkspace?: (workspaceId: string) => void,
): Promise<void> {
  if (onRevealWorkspace) {
    onRevealWorkspace(wsId);
    return;
  }
  try {
    await invokeCommand('reveal_workspace', {
      supportedSchemaVersion: 1,
      workspaceId: wsId,
    });
  } catch (err) {
    console.error('Failed to reveal workspace:', err);
  }
}

export async function copyWorkspacePathAction(
  ws: Workspace,
  onCopyWorkspacePath?: (id: string) => void,
): Promise<void> {
  if (onCopyWorkspacePath) {
    onCopyWorkspacePath(ws.id);
    return;
  }
  const extra = ws as WorkspaceWithSsh & { folderUri?: string; folder?: string; path?: string };
  let path = extra.folderUri || extra.folder || extra.path || extra.ssh?.folder || '';
  if (!path) {
    try {
      path = await invokeCommand<string>('copy_workspace_path', {
        supportedSchemaVersion: 1,
        workspaceId: ws.id,
      });
    } catch (err) {
      console.error('Failed to copy workspace path:', err);
      return;
    }
  }
  if (path && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(path);
    } catch (err) {
      console.error('Failed to write workspace path to clipboard:', err);
    }
  }
}

export interface BuildWorkspaceContextMenuOptions {
  workspace: WorkspaceWithSsh;
  x: number;
  y: number;
  groupIndex: number;
  groupLength: number;
  primaryActionTitle: string;
  primaryActionIcon?: React.ReactNode;
  pinNoun?: 'Workspace' | 'Project';
  removeDetail?: string;
  readOnly?: boolean;
  onPrimaryAction: () => void;
  onTogglePin: () => void;
  onMove: (delta: -1 | 1) => void;
  onReveal: () => void;
  onCopyPath: () => void;
  onStartRename: () => void;
  onRemoveFromList: () => void;
  locale?: AppLocale;
}

export function buildWorkspaceContextMenuState({
  workspace,
  x,
  y,
  groupIndex,
  groupLength,
  primaryActionTitle,
  primaryActionIcon,
  pinNoun = 'Workspace',
  removeDetail,
  readOnly = false,
  onPrimaryAction,
  onTogglePin,
  onMove,
  onReveal,
  onCopyPath,
  onStartRename,
  onRemoveFromList,
  locale = getAppLocale(),
}: BuildWorkspaceContextMenuOptions): ContextMenuState {
  const t = (key: keyof typeof sidebarNavigationMessages.en) =>
    translate(sidebarNavigationMessages, key, undefined, locale);
  const sshInfo = workspace.ssh;
  const resolvedRemoveDetail = removeDetail ?? t('keepsProjectFilesAndSessions');
  const pinTitle =
    pinNoun === 'Project'
      ? workspace.pinned
        ? t('unpinProject')
        : t('pinProject')
      : workspace.pinned
        ? t('unpinWorkspace')
        : t('pinWorkspace');

  const sections: MenuItem[][] = [
    [
      {
        id: 'new-session',
        title: primaryActionTitle,
        icon: primaryActionIcon ?? React.createElement(PlusIcon, { size: 13, strokeWidth: 2 }),
        action: onPrimaryAction,
      },
    ],
    [
      {
        id: 'pin',
        title: pinTitle,
        icon: React.createElement(PinIcon, { size: 12, filled: workspace.pinned }),
        disabled: readOnly,
        action: onTogglePin,
      },
      {
        id: 'move-up',
        title: t('moveUp'),
        icon: React.createElement(ArrowUpIcon, { size: 12 }),
        disabled: readOnly || groupIndex <= 0,
        action: () => onMove(-1),
      },
      {
        id: 'move-down',
        title: t('moveDown'),
        icon: React.createElement(ArrowDownIcon, { size: 12 }),
        disabled: readOnly || groupIndex < 0 || groupIndex >= groupLength - 1,
        action: () => onMove(1),
      },
    ],
    [
      !sshInfo && workspace.available !== false
        ? {
            id: 'reveal',
            title: getRevealWorkspaceTitle(locale),
            icon: React.createElement(FolderOpenIcon, { size: 12 }),
            action: onReveal,
          }
        : null,
      {
        id: 'copy-path',
        title: t('copyPath'),
        icon: React.createElement(CopyIcon, { size: 12 }),
        action: onCopyPath,
      },
    ].filter(Boolean) as MenuItem[],
    [
      {
        id: 'rename',
        title: t('renameEllipsis'),
        icon: React.createElement(PencilIcon, { size: 12 }),
        disabled: readOnly,
        action: onStartRename,
      },
      {
        id: 'remove',
        title: t('removeFromListEllipsis'),
        detail: resolvedRemoveDetail,
        role: 'destructive',
        icon: React.createElement(TrashIcon, { size: 13 }),
        disabled: readOnly,
        action: onRemoveFromList,
      },
    ],
  ];

  return {
    x,
    y,
    targetId: workspace.id,
    header: {
      title: workspace.displayName,
      subtitle: sshInfo
        ? `${sshInfo.host}:${sshInfo.folder}`
        : workspace.available === false
        ? t('folderUnavailable')
        : undefined,
    },
    sections,
  };
}
