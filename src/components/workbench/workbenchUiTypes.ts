import type React from 'react';

export type WorkbenchTabKind =
  | 'thread'
  | 'terminal'
  | 'editor'
  | 'diff'
  | 'browser'
  | 'mobile'
  | 'subagent'
  | 'panel';

export type WorkbenchDropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

export type WorkbenchSplitDirection = 'horizontal' | 'vertical';

export type ShellId = 'powershell' | 'cmd' | 'wsl' | 'bash' | 'zsh';

export interface ShellOption {
  id: ShellId;
  label: string;
  description: string;
  command?: string;
  platformHint?: 'windows' | 'unix' | 'cross-platform';
}

export interface WorkbenchTabView {
  id: string;
  kind: WorkbenchTabKind;
  title: string;
  subtitle?: string;
  path?: string;
  url?: string;
  pinned?: boolean;
  preview?: boolean;
  dirty?: boolean;
  closable?: boolean;
  badge?: string;
  ariaLabel?: string;
}

export type CreateMenuCategory =
  | 'create'
  | 'shell'
  | 'command'
  | 'open-tab'
  | 'thread'
  | 'file'
  | 'url';

export interface CreateMenuAction {
  id: string;
  category: CreateMenuCategory;
  label: string;
  description?: string;
  shortcut?: string;
  kind?: WorkbenchTabKind;
  shell?: ShellId;
  tabId?: string;
  threadId?: string;
  path?: string;
  url?: string;
  keywords?: string[];
  hasSubmenu?: boolean;
}

export interface CreateMenuThreadOption {
  id: string;
  title: string;
  provider?: string;
  workspaceName?: string;
  status?: string;
}

/**
 * Compatible with the handlers returned by `useWindowDragHandlers()`.
 */
export interface WorkbenchWindowDragProps {
  onMouseDown?: (event: React.MouseEvent<HTMLElement>) => void;
  onDoubleClick?: (event: React.MouseEvent<HTMLElement>) => void;
}

export type WorkbenchLauncherKind =
  | 'thread'
  | 'terminal'
  | 'editor'
  | 'diff'
  | 'browser'
  | 'command';
