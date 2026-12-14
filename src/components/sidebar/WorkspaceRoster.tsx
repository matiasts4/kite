import React, { useState, useEffect, useRef } from 'react';
import { Check, FolderPlus, GitBranch, Network, Search, X } from 'lucide-react';
import type { Workspace } from '../../types';
import type { WorkspaceSessionTab, ContextMenuState, MenuItem } from './types';
import { SidebarContextMenu } from './SidebarFooter';
import { RosterRowDecoratorBadges } from '../mods/RosterRowDecoratorBadges';
import {
  PlusIcon,
  PinIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderOpenIcon,
  PencilIcon,
  ArrowUpIcon,
  ArrowDownIcon,
} from './sidebarIcons';
import { BrandLogo } from '../ui/BrandLogo';
import { AGENT_CODENAMES, cleanAgentTitle } from '../../lib/agentNames';
import { getAppLocale, translate, type AppLocale } from '../../lib/i18n/core';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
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
} from './workspaceMenuHelpers';
import {
  useWorkspaceReorderDrag,
  WorkspaceDragGhost,
} from './useWorkspaceReorderDrag';
import { RemoteThreadsSection } from './RemoteThreadsSection';
import './sidebar-pro.css';

export function getTabDisplayName(
  tab: WorkspaceSessionTab,
  tabIndex: number,
  locale: AppLocale = getAppLocale()
): string {
  const fallback = translate(sidebarNavigationMessages, 'windowTitle', { number: tabIndex + 1 }, locale);
  const rawTitle = (tab.title || '').trim();
  const cleaned = cleanAgentTitle(rawTitle);

  if (
    !cleaned ||
    cleaned === 'Untitled' ||
    cleaned === 'Terminal' ||
    cleaned === 'Multi-seat Session'
  ) {
    return fallback;
  }

  const isAgentCodename = AGENT_CODENAMES.some((name) => {
    if (cleaned.toLowerCase() === name.toLowerCase()) return true;
    return new RegExp(`^${name}(\\s+\\d+)?$`, 'i').test(cleaned);
  });

  const matchesPaneAgent = tab.panes?.some((p) => {
    if (p.agentName && cleaned.toLowerCase() === p.agentName.toLowerCase()) return true;
    if (p.label && cleaned.toLowerCase() === p.label.toLowerCase()) return true;
    return false;
  });

  if (isAgentCodename || matchesPaneAgent) {
    return fallback;
  }

  return rawTitle;
}

export interface WorkspaceRosterProps {
  workspaces: Workspace[];
  selectedWorkspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onCopyWorkspacePath?: (id: string) => void;
  onTogglePinWorkspace?: (id: string, pinned: boolean) => void;
  onRenameWorkspace?: (id: string, newName: string) => void;
  onRemoveWorkspaceFromList?: (id: string) => void;
  onNewWorkspaceSession?: (workspaceId: string) => void;
  onSelectWorkspaceTab?: (workspaceId: string, tabId: string) => void;
  onCloseWorkspaceTab?: (workspaceId: string, tabId: string) => void;
  onRenameWorkspaceTab?: (workspaceId: string, tabId: string, newTitle: string) => void;
  onMoveWorkspaceTab?: (workspaceId: string, fromIndex: number, toIndex: number) => void;
  onMoveWorkspace?: (workspaceId: string, toIndex: number) => void;
  onRevealWorkspace?: (workspaceId: string) => void;
  workspaceSessions?: Record<string, WorkspaceSessionTab[]>;
  gitSummaries?: Record<string, { branch: string | null; changedCount: number }>;
  onAddWorkspace?: () => void;
  onConnectSsh?: () => void;
  readOnly?: boolean;
  className?: string;
}

export const WorkspaceRoster: React.FC<WorkspaceRosterProps> = ({
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onCopyWorkspacePath,
  onTogglePinWorkspace,
  onRenameWorkspace,
  onRemoveWorkspaceFromList,
  onNewWorkspaceSession,
  onSelectWorkspaceTab,
  onCloseWorkspaceTab,
  onRenameWorkspaceTab,
  onMoveWorkspaceTab,
  onMoveWorkspace,
  onRevealWorkspace,
  workspaceSessions,
  gitSummaries,
  onAddWorkspace,
  onConnectSsh,
  readOnly = false,
  className = '',
}) => {
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(() => new Set());
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renamingWorkspaceId, setRenamingWorkspaceId] = useState<string | null>(null);
  const [renameWorkspaceValue, setRenameWorkspaceValue] = useState('');
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameTabValue, setRenameTabValue] = useState('');
  const [workspaceOrder, setWorkspaceOrder] = useState<string[] | null>(null);
  const [expandedTabs, setExpandedTabs] = useState<Set<string>>(() => new Set());
  const [filterQuery, setFilterQuery] = useState('');
  const { t, locale } = useMessages(sidebarNavigationMessages);

  const toggleTabExpand = (tabId: string) => {
    setExpandedTabs((prev) => {
      const next = new Set(prev);
      if (next.has(tabId)) {
        next.delete(tabId);
      } else {
        next.add(tabId);
      }
      return next;
    });
  };

  // Auto-expand multi-pane active tabs in selected workspace
  useEffect(() => {
    if (selectedWorkspaceId && workspaceSessions?.[selectedWorkspaceId]) {
      const activeTab = workspaceSessions[selectedWorkspaceId]?.find((t) => t.isActive);
      if (activeTab && (activeTab.paneCount ?? 1) > 1) {
        setExpandedTabs((prev) => {
          if (prev.has(activeTab.id)) return prev;
          const next = new Set(prev);
          next.add(activeTab.id);
          return next;
        });
      }
    }
  }, [selectedWorkspaceId, workspaceSessions]);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameTabInputRef = useRef<HTMLInputElement | null>(null);

  // Auto-expand selected workspace
  useEffect(() => {
    if (selectedWorkspaceId) {
      setExpandedWorkspaces((prev) => {
        if (prev.has(selectedWorkspaceId)) return prev;
        const next = new Set(prev);
        next.add(selectedWorkspaceId);
        return next;
      });
    }
  }, [selectedWorkspaceId]);

  // Reset custom order when workspaces array structure changes
  useEffect(() => {
    setWorkspaceOrder(null);
  }, [workspaces]);

  // Global listener to close context menu and cancel rename on Escape
  useEffect(() => {
    if (!contextMenu && !renamingWorkspaceId && !renamingTabId) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ui-menu')) return;
      setContextMenu(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setRenamingWorkspaceId(null);
        setRenamingTabId(null);
      }
    };

    const handleResize = () => {
      setContextMenu(null);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [contextMenu, renamingWorkspaceId, renamingTabId]);

  // Focus and select input on rename
  useEffect(() => {
    if (renamingWorkspaceId && renameInputRef.current) {
      renameInputRef.current.focus({ preventScroll: true });
      renameInputRef.current.select();
    }
  }, [renamingWorkspaceId]);

  useEffect(() => {
    if (renamingTabId && renameTabInputRef.current) {
      renameTabInputRef.current.focus({ preventScroll: true });
      renameTabInputRef.current.select();
    }
  }, [renamingTabId]);

  const toggleExpand = (wsId: string) => {
    setExpandedWorkspaces((prev) => {
      const next = new Set(prev);
      if (next.has(wsId)) {
        next.delete(wsId);
      } else {
        next.add(wsId);
      }
      return next;
    });
  };

  const orderedWorkspaces = (() => {
    if (!workspaceOrder) return workspaces;
    const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
    const ordered = workspaceOrder.flatMap((id) => {
      const ws = byId.get(id);
      return ws ? [ws] : [];
    });
    return ordered.length === workspaces.length ? ordered : workspaces;
  })();

  const normalizedFilter = workspaces.length >= 4 ? filterQuery.trim().toLowerCase() : '';
  const filteredWorkspaces = normalizedFilter
    ? orderedWorkspaces.filter((w) => w.displayName.toLowerCase().includes(normalizedFilter))
    : orderedWorkspaces;

  const pinnedWorkspaces = filteredWorkspaces.filter((w) => w.pinned);
  const unpinnedWorkspaces = filteredWorkspaces.filter((w) => !w.pinned);

  const {
    dragState,
    registerHeaderRef,
    isWorkspaceDraggable,
    handleHeaderPointerDown,
  } = useWorkspaceReorderDrag({
    enabled: !readOnly && !normalizedFilter && !renamingWorkspaceId,
    rawWorkspaces: workspaces,
    pinnedWorkspaces,
    unpinnedWorkspaces,
    ignoreSelector: '.workspace-row__disclosure, .rail-trailing, .kite-row-decorator-badges, input, textarea',
    onReorder: (draggedId, targetId, toRawIndex) => {
      const next = applyWorkspaceOptimisticOrder(
        orderedWorkspaces.map((item) => item.id),
        draggedId,
        targetId,
      );
      if (next) {
        setWorkspaceOrder(next);
      }
      void moveWorkspaceAction(draggedId, toRawIndex, onMoveWorkspace);
    },
  });

  const handleTogglePin = (wsId: string, pinned: boolean) => {
    void togglePinWorkspaceAction(wsId, pinned, onTogglePinWorkspace);
  };

  const handleMoveRow = (wsId: string, delta: -1 | 1, group: Workspace[]) => {
    const groupIndex = group.findIndex((item) => item.id === wsId);
    const target = group[groupIndex + delta];
    if (!target) return;

    const next = applyWorkspaceOptimisticOrder(
      orderedWorkspaces.map((item) => item.id),
      wsId,
      target.id,
    );
    if (next) {
      setWorkspaceOrder(next);
    }

    const toIndex = resolveWorkspaceMoveTargetIndex(workspaces, group, wsId, delta);
    if (toIndex !== null) {
      void moveWorkspaceAction(wsId, toIndex, onMoveWorkspace);
    }
  };

  const handleOpenWorkspaceMenu = (ws: Workspace, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const group = ws.pinned ? pinnedWorkspaces : unpinnedWorkspaces;
    const groupIndex = group.findIndex((item) => item.id === ws.id);

    setContextMenu(
      buildWorkspaceContextMenuState({
        workspace: ws,
        x: e.clientX,
        y: e.clientY,
        groupIndex,
        groupLength: group.length,
        primaryActionTitle: t('newSessionEllipsis'),
        pinNoun: 'Workspace',
        removeDetail: t('keepsProjectFilesAndSessions'),
        readOnly,
        locale,
        onPrimaryAction: () => {
          if (onNewWorkspaceSession) {
            onNewWorkspaceSession(ws.id);
          } else {
            onSelectWorkspace(ws.id);
          }
        },
        onTogglePin: () => handleTogglePin(ws.id, !ws.pinned),
        onMove: (delta) => handleMoveRow(ws.id, delta, group),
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

  const handleOpenTabMenu = (
    ws: Workspace,
    tab: WorkspaceSessionTab,
    tabIndex: number,
    sessionsCount: number,
    e: React.MouseEvent
  ) => {
    e.preventDefault();
    e.stopPropagation();

    const sections: MenuItem[][] = [
      [
        {
          id: 'up',
          title: t('moveUp'),
          icon: <ArrowUpIcon size={12} />,
          disabled: tabIndex <= 0 || readOnly,
          action: () => onMoveWorkspaceTab?.(ws.id, tabIndex, tabIndex - 1),
        },
        {
          id: 'down',
          title: t('moveDown'),
          icon: <ArrowDownIcon size={12} />,
          disabled: tabIndex >= sessionsCount - 1 || readOnly,
          action: () => onMoveWorkspaceTab?.(ws.id, tabIndex, tabIndex + 1),
        },
      ],
      [
        {
          id: 'rename',
          title: t('renameSessionEllipsis'),
          icon: <PencilIcon size={12} />,
          disabled: readOnly,
          action: () => {
            setRenamingTabId(tab.id);
            setRenameTabValue(getTabDisplayName(tab, tabIndex, locale));
          },
        },
        {
          id: 'close',
          title:
            (tab.paneCount ?? 1) > 1
              ? t('closeSessionMultiPane', { count: tab.paneCount ?? 1 })
              : t('closeSession'),
          role: 'destructive',
          icon: <CloseIcon size={10} />,
          disabled: readOnly,
          action: () => onCloseWorkspaceTab?.(ws.id, tab.id),
        },
      ],
    ];

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      targetId: tab.id,
      header: { title: getTabDisplayName(tab, tabIndex, locale) },
      sections,
    });
  };

  const commitWorkspaceRename = (wsId: string) => {
    const trimmed = renameWorkspaceValue.trim();
    if (trimmed) {
      void renameWorkspaceAction(wsId, trimmed, onRenameWorkspace);
    }
    setRenamingWorkspaceId(null);
  };

  const commitTabRename = (wsId: string, tabId: string) => {
    const trimmed = renameTabValue.trim();
    if (trimmed && onRenameWorkspaceTab) {
      onRenameWorkspaceTab(wsId, tabId, trimmed);
    }
    setRenamingTabId(null);
  };

  const renderWorkspaceBranch = (ws: Workspace) => {
    const isSelected = selectedWorkspaceId === ws.id;
    const isExpanded = expandedWorkspaces.has(ws.id);
    const sessions = workspaceSessions?.[ws.id] ?? [];
    const sessionCount = sessions.length;
    const hasExplicitActive = sessions.some((t) => t.isActive === true);
    const isRenaming = renamingWorkspaceId === ws.id;
    const sshInfo = (ws as Workspace & { ssh?: { host: string; folder: string } }).ssh;
    const gitSummary = gitSummaries?.[ws.id];
    const hasGitMeta = Boolean(gitSummary && (gitSummary.branch || gitSummary.changedCount > 0));

    if (isRenaming) {
      return (
        <div key={ws.id} className="workspace-branch" data-workspace-id={ws.id}>
          <form
            className="workspace-rename-form chat-rail-rename chat-rail-rename--row"
            aria-label={t('renameEntityAria', { name: ws.displayName })}
            onSubmit={(e) => {
              e.preventDefault();
              commitWorkspaceRename(ws.id);
            }}
          >
            <label className="sr-only" htmlFor={`rename-ws-${ws.id}`}>
              {t('workspaceNameLabel')}
            </label>
            <input
              id={`rename-ws-${ws.id}`}
              ref={renameInputRef}
              autoFocus
              maxLength={256}
              value={renameWorkspaceValue}
              onChange={(e) => setRenameWorkspaceValue(e.target.value)}
              placeholder={t('workspaceNamePlaceholder')}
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
              aria-label={t('saveWorkspaceNameAria')}
              title={t('save')}
              onMouseDown={(e) => e.preventDefault()}
            >
              <Check size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={t('cancelWorkspaceRenameAria')}
              title={t('cancel')}
              onClick={() => setRenamingWorkspaceId(null)}
              onMouseDown={(e) => e.preventDefault()}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </form>
        </div>
      );
    }

    const isDraggingThis = dragState?.workspaceId === ws.id;
    const dropPosition =
      dragState?.targetWorkspaceId === ws.id ? (dragState.dropPosition ?? undefined) : undefined;
    const draggable = isWorkspaceDraggable(ws);

    return (
      <div
        key={ws.id}
        className="workspace-branch"
        data-workspace-id={ws.id}
        data-dragging={isDraggingThis ? 'true' : undefined}
        data-drop-position={dropPosition}
      >
        <div className="workspace-pane-drop-branch">
          <div
            ref={(el) => registerHeaderRef(ws.id, el)}
            onPointerDown={(e) => handleHeaderPointerDown(ws, e)}
            className={`workspace-row${isSelected ? ' workspace-row--selected' : ''}${
              contextMenu?.targetId === ws.id ? ' workspace-row--menu-open' : ''
            }${ws.available === false && !sshInfo ? ' workspace-row--unavailable' : ''}${
              draggable ? ' workspace-row--draggable' : ''
            }`}
          >
            {sessionCount > 0 ? (
              <button
                aria-expanded={isExpanded}
                aria-label={
                  isExpanded
                    ? t('collapseItemAria', { name: ws.displayName })
                    : t('expandItemAria', { name: ws.displayName })
                }
                className={`workspace-row__disclosure${
                  isExpanded ? ' workspace-row__disclosure--expanded' : ''
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(ws.id);
                }}
                title={isExpanded ? t('hideSessions') : t('showSessions')}
                type="button"
              >
                <ChevronRightIcon size={10} />
              </button>
            ) : (
              <span aria-hidden="true" className="workspace-row__disclosure-space" />
            )}

            <button
              aria-current={isSelected ? 'page' : undefined}
              aria-label={ws.displayName}
              className="workspace-row__select"
              onClick={() => onSelectWorkspace(ws.id)}
              onContextMenu={(e) => handleOpenWorkspaceMenu(ws, e)}
              onDoubleClick={() => {
                if (!readOnly) {
                  setRenamingWorkspaceId(ws.id);
                  setRenameWorkspaceValue(ws.displayName);
                }
              }}
              title={
                sshInfo
                  ? `${sshInfo.host}:${sshInfo.folder}`
                  : ws.available === false
                  ? t('folderUnavailable')
                  : ws.displayName
              }
              type="button"
            >
              <span className="workspace-row__copy">
                <span className="workspace-row__headline">
                  <FolderOpenIcon size={14} className="workspace-row__icon" />
                  <span className="workspace-row__name">{ws.displayName}</span>
                </span>
                {hasGitMeta && gitSummary && (
                  <span className="workspace-row__git" data-testid={`workspace-git-${ws.id}`}>
                    {gitSummary.branch && (
                      <span className="workspace-row__git-branch" title={gitSummary.branch}>
                        <GitBranch size={11} aria-hidden="true" />
                        <span>{gitSummary.branch}</span>
                      </span>
                    )}
                    {gitSummary.changedCount > 0 && (
                      <span
                        className="workspace-row__git-dirty"
                        title={
                          gitSummary.changedCount === 1
                            ? t('uncommittedChangeSingular', { count: gitSummary.changedCount })
                            : t('uncommittedChangePlural', { count: gitSummary.changedCount })
                        }
                      >
                        +{gitSummary.changedCount}
                      </span>
                    )}
                  </span>
                )}
              </span>
            </button>

            <RosterRowDecoratorBadges
              slot="workspace-row.badge"
              entityId={ws.id}
              workspaceId={ws.id}
              mode="code"
            />

            <span className="rail-trailing rail-trailing--pair">
              {sessionCount > 0 && (
                <span className="rail-count-badge">
                  {sessionCount}
                  <span className="sr-only">{t('sessionsSrOnly')}</span>
                </span>
              )}
              <span className="rail-trailing__actions">
                {onTogglePinWorkspace && (
                  <button
                    aria-label={
                      ws.pinned
                        ? t('unpinNamed', { name: ws.displayName })
                        : t('pinNamedToTop', { name: ws.displayName })
                    }
                    className="workspace-row__pin"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleTogglePin(ws.id, !ws.pinned);
                    }}
                    title={
                      ws.pinned
                        ? t('unpinNamed', { name: ws.displayName })
                        : t('pinNamedToTop', { name: ws.displayName })
                    }
                    type="button"
                  >
                    <PinIcon size={11} filled={ws.pinned} />
                  </button>
                )}
                <button
                  aria-label={t('newSessionInWorkspace', { name: ws.displayName })}
                  className="workspace-row__new-session"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onNewWorkspaceSession) {
                      onNewWorkspaceSession(ws.id);
                    } else {
                      onSelectWorkspace(ws.id);
                    }
                  }}
                  title={t('newSessionInWorkspace', { name: ws.displayName })}
                  type="button"
                >
                  <PlusIcon size={11} strokeWidth={2.4} />
                </button>
              </span>
            </span>
          </div>

          {/* Active sessions tree */}
          {isExpanded && sessions.length > 0 && (
            <fieldset aria-label={t('workspaceTabsAria', { name: ws.displayName })} className="workspace-tabs">
              {sessions.map((tab, tabIndex) => {
                const isTabActive =
                  isSelected &&
                  (hasExplicitActive ? tab.isActive === true : tabIndex === 0);
                const isTabRenaming = renamingTabId === tab.id;
                const tabDisplayName = getTabDisplayName(tab, tabIndex, locale);

                if (isTabRenaming) {
                  return (
                    <form
                      key={tab.id}
                      className="workspace-rename-form chat-rail-rename chat-rail-rename--row chat-rail-rename--session"
                      aria-label={t('renameEntityAria', { name: tabDisplayName })}
                      onSubmit={(e) => {
                        e.preventDefault();
                        commitTabRename(ws.id, tab.id);
                      }}
                    >
                      <label className="sr-only" htmlFor={`rename-tab-${tab.id}`}>
                        {t('sessionNameLabel')}
                      </label>
                      <input
                        id={`rename-tab-${tab.id}`}
                        ref={renameTabInputRef}
                        autoFocus
                        maxLength={256}
                        value={renameTabValue}
                        onChange={(e) => setRenameTabValue(e.target.value)}
                        placeholder={t('windowTitle', { number: tabIndex + 1 })}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setRenamingTabId(null);
                          }
                        }}
                        onBlur={(e) => {
                          if (!e.currentTarget.form?.contains(e.relatedTarget as Node)) {
                            setRenamingTabId(null);
                          }
                        }}
                      />
                      <button
                        type="submit"
                        aria-label={t('saveSessionNameAria')}
                        title={t('save')}
                        onMouseDown={(e) => e.preventDefault()}
                      >
                        <Check size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={t('cancelSessionRenameAria')}
                        title={t('cancel')}
                        onClick={() => setRenamingTabId(null)}
                        onMouseDown={(e) => e.preventDefault()}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </form>
                  );
                }

                const hasMultiplePanes = (tab.paneCount ?? 1) > 1;
                const isTabExpanded = expandedTabs.has(tab.id);
                const panes = tab.panes ?? [];
                const panesTooltip = panes.length > 0
                  ? panes.map((p) => `${p.label || 'Terminal'} (${p.engine || 'shell'})`).join(' · ')
                  : undefined;

                return (
                  <div key={tab.id} className="workspace-tab-group">
                    <div
                      className={`workspace-tab-row${isTabActive ? ' workspace-tab-row--selected' : ''}${
                        contextMenu?.targetId === tab.id ? ' workspace-tab-row--menu-open' : ''
                      }`}
                    >
                      {hasMultiplePanes ? (
                        <button
                          aria-expanded={isTabExpanded}
                          aria-label={
                            isTabExpanded
                              ? t('collapseTabTerminalsAria', { name: tabDisplayName })
                              : t('expandTabTerminalsAria', { name: tabDisplayName })
                          }
                          className={`workspace-tab-row__disclosure${
                            isTabExpanded ? ' workspace-tab-row__disclosure--expanded' : ''
                          }`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleTabExpand(tab.id);
                          }}
                          title={isTabExpanded ? t('hideTerminals') : t('showTerminals')}
                          type="button"
                        >
                          <ChevronRightIcon size={9} />
                        </button>
                      ) : (
                        <span aria-hidden="true" className="workspace-tab-row__disclosure-space" />
                      )}

                      <button
                        aria-current={isTabActive ? 'page' : undefined}
                        className="workspace-tab-row__select"
                        onClick={() =>
                          onSelectWorkspaceTab
                            ? onSelectWorkspaceTab(ws.id, tab.id)
                            : onSelectWorkspace(ws.id)
                        }
                        onContextMenu={(e) =>
                          handleOpenTabMenu(ws, tab, tabIndex, sessions.length, e)
                        }
                        onDoubleClick={() => {
                          if (!readOnly) {
                            setRenamingTabId(tab.id);
                            setRenameTabValue(tab.title || '');
                          }
                        }}
                        type="button"
                      >
                        <i
                          aria-hidden="true"
                          className="workspace-tab-row__status-dot"
                          data-status={tab.status !== 'idle' ? tab.status : undefined}
                        />

                        {/* Agent / Engine Brand Logos */}
                        {panes.length > 1 ? (
                          <span className="workspace-tab-row__logo-stack" title={panesTooltip}>
                            {panes.slice(0, 3).map((p, pIdx) => (
                              <BrandLogo
                                key={p.id || pIdx}
                                engine={p.engine || 'terminal'}
                                size={13}
                                className="workspace-tab-row__logo-stacked"
                              />
                            ))}
                            {panes.length > 3 && (
                              <span className="workspace-tab-row__logo-more">+{panes.length - 3}</span>
                            )}
                          </span>
                        ) : (
                          <BrandLogo
                            engine={panes[0]?.engine || 'terminal'}
                            size={13}
                            className="workspace-tab-row__logo"
                          />
                        )}

                        <span className="workspace-tab-row__name">{tabDisplayName}</span>
                        {hasMultiplePanes && (
                          <small>
                            {tab.paneCount}
                            <span className="sr-only">{t('panesSrOnly')}</span>
                          </small>
                        )}
                      </button>
                      {onCloseWorkspaceTab && (
                        <button
                          aria-label={t('closeTabAria', { name: tabDisplayName })}
                          className="workspace-tab-row__close"
                          disabled={readOnly}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCloseWorkspaceTab(ws.id, tab.id);
                          }}
                          title={t('closeTabShortcutTitle')}
                          type="button"
                        >
                          <CloseIcon size={10} />
                        </button>
                      )}
                    </div>

                    {/* Sub-tree of individual terminal panes */}
                    {hasMultiplePanes && isTabExpanded && panes.length > 0 && (
                      <div className="workspace-subpanes" role="group" aria-label={t('tabTerminalsAria', { name: tabDisplayName })}>
                        {panes.map((pane, paneIdx) => {
                          const isPaneFocused = isTabActive && pane.isFocused;
                          return (
                            <div
                              key={pane.id || paneIdx}
                              className={`workspace-pane-item${isPaneFocused ? ' workspace-pane-item--focused' : ''}`}
                            >
                              <button
                                type="button"
                                className="workspace-pane-item__select"
                                onClick={() => {
                                  if (onSelectWorkspaceTab) {
                                    onSelectWorkspaceTab(ws.id, tab.id);
                                  } else {
                                    onSelectWorkspace(ws.id);
                                  }
                                  window.dispatchEvent(
                                    new CustomEvent('kite:operator-pane-layout', {
                                      detail: { operation: 'focus', target: pane.id, workspaceId: ws.id },
                                    })
                                  );
                                }}
                                title={t('focusPaneTitle', {
                                  label: pane.label || 'Terminal',
                                  engine: pane.engine || 'shell',
                                })}
                              >
                                <i
                                  aria-hidden="true"
                                  className="workspace-pane-item__dot"
                                  data-status={pane.status || 'idle'}
                                />
                                <BrandLogo
                                  engine={pane.engine || 'terminal'}
                                  size={12}
                                  className="workspace-pane-item__logo"
                                />
                                <span className="workspace-pane-item__name">
                                  {pane.label || pane.agentName || t('terminalNumber', { number: paneIdx + 1 })}
                                </span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </fieldset>
          )}
        </div>
      </div>
    );
  };

  if (workspaces.length === 0) {
    return (
      <>
        <div className={`sidebar-empty sidebar-empty--card ${className}`.trim()}>
          <span aria-hidden="true" className="sidebar-empty__icon">
            <FolderPlus size={15} />
          </span>
          <h3 className="sidebar-empty__title">{t('noFoldersAdded')}</h3>
          <p>{t('emptyWorkspaceDesc')}</p>
          <div className="sidebar-empty__actions">
            <button
              type="button"
              className="sidebar-empty__primary"
              onClick={() => onAddWorkspace?.()}
            >
              <FolderPlus size={12} aria-hidden="true" />
              <span>{t('addLocalFolder')}</span>
            </button>
            {onConnectSsh ? (
              <button
                type="button"
                className="sidebar-empty__secondary"
                onClick={onConnectSsh}
              >
                <Network size={12} aria-hidden="true" />
                <span>{t('connectSsh')}</span>
              </button>
            ) : null}
          </div>
        </div>
        <RemoteThreadsSection />
      </>
    );
  }

  return (
    <>
      <div className={`workspace-rail ${className}`.trim()}>
        {workspaces.length >= 4 && (
          <div className="workspace-roster__filter">
            <Search size={12} aria-hidden="true" className="workspace-roster__filter-icon" />
            <input
              type="text"
              aria-label={t('filterWorkspacesAria')}
              placeholder={t('filterWorkspacesPlaceholder')}
              className="workspace-roster__filter-input"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.currentTarget.value)}
            />
            {filterQuery ? (
              <button
                type="button"
                className="workspace-roster__filter-clear"
                aria-label={t('clearWorkspaceFilterAria')}
                onClick={() => setFilterQuery('')}
              >
                <X size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        )}

        {filteredWorkspaces.length === 0 && normalizedFilter ? (
          <div className="workspace-roster__filter-empty">
            <p>{t('noMatchingWorkspaces')}</p>
            <button
              type="button"
              className="workspace-roster__filter-reset"
              onClick={() => setFilterQuery('')}
            >
              {t('clearFilter')}
            </button>
          </div>
        ) : (
          <>
            {pinnedWorkspaces.length > 0 && (
              <div className="workspace-roster__pinned">
                <h3 className="chat-rail__band-title">{t('pinned')}</h3>
                <fieldset
                  aria-label={t('pinnedFoldersAria')}
                  className={`workspace-roster__group${
                    dragState?.pinned ? ' workspace-roster__group--dragging' : ''
                  }`}
                >
                  {pinnedWorkspaces.map((ws) => renderWorkspaceBranch(ws))}
                </fieldset>
                {unpinnedWorkspaces.length > 0 && (
                  <>
                    <div aria-hidden="true" className="sidebar__rule workspace-roster__rule" />
                    <h3 className="chat-rail__band-title">{t('folders')}</h3>
                  </>
                )}
              </div>
            )}

            {unpinnedWorkspaces.length > 0 && (
              <fieldset
                aria-label={t('folders')}
                className={`workspace-roster__group${
                  dragState && !dragState.pinned ? ' workspace-roster__group--dragging' : ''
                }`}
              >
                {unpinnedWorkspaces.map((ws) => renderWorkspaceBranch(ws))}
              </fieldset>
            )}
          </>
        )}

        <RemoteThreadsSection />

        {(onAddWorkspace || onConnectSsh) && (
          <div className="workspace-roster__bottom" data-testid="workspace-rail-bottom">
            {onAddWorkspace && (
              <button
                type="button"
                className="workspace-roster__bottom-action"
                onClick={onAddWorkspace}
              >
                <FolderPlus size={14} aria-hidden="true" />
                <span>{t('addFolder')}</span>
              </button>
            )}
            {onConnectSsh && (
              <button
                type="button"
                className="workspace-roster__bottom-action"
                onClick={onConnectSsh}
              >
                <Network size={14} aria-hidden="true" />
                <span>{t('connectSsh')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      <SidebarContextMenu
        contextMenu={contextMenu}
        onClose={() => setContextMenu(null)}
      />
      <WorkspaceDragGhost dragState={dragState} />
    </>
  );
};
