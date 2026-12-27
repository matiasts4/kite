import React, { useState } from 'react';
import { Folder, FolderOpen, GitBranch, MoreHorizontal } from 'lucide-react';
import { buildRemoteThreadKey } from '../../../lib/remote/workspaceMatcher';
import type { Workspace } from '../../../types';
import type { WorkspaceWithSsh } from '../workspaceMenuHelpers';
import { isFailedThread, type RosterChildCandidate } from '../../views/chat/threadInteraction';
import { RosterRowDecoratorBadges } from '../../mods/RosterRowDecoratorBadges';
import { formatRelativeTime } from '../types';
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  PinIcon,
  PlusIcon,
} from '../sidebarIcons';
import {
  MAX_COLLAPSED_WORKSPACE_THREADS,
  withActiveChildrenStatus,
  type RemoteRosterEntry,
  type RosterThread,
  type SidebarMessageKey,
} from './threadRosterHelpers';
import {
  groupWorkspaceItemsByBranch,
  slugifyBranchKey,
  type WorkspaceMergedItem,
} from './workspaceBranchGroups';
import './thread-roster-branch.css';

export type { WorkspaceMergedItem };

export interface WorkspaceSpaceBranchProps {
  workspace: Workspace;
  spaceBranch?: string | null;
  localWsThreads: RosterThread[];
  remoteWsThreads: RemoteRosterEntry[];
  mergedWsItems: WorkspaceMergedItem[];
  activeChildrenByParent: Map<string, RosterChildCandidate[]>;
  isExpanded: boolean;
  isThreadListExpanded: boolean;
  query: string;
  selectedThreadId?: string | null;
  selectedRemoteThreadKey?: string | null;
  isRenaming: boolean;
  renameWorkspaceValue: string;
  wsRenameInputRef: React.RefObject<HTMLInputElement>;
  menuTargetId?: string | null;
  isDraggingThis: boolean;
  dropPosition?: string;
  draggable: boolean;
  closingWsMenuRef: React.MutableRefObject<string | null>;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  registerHeaderRef: (id: string, el: HTMLDivElement | null) => void;
  handleHeaderPointerDown: (ws: Workspace, e: React.PointerEvent<HTMLDivElement>) => void;
  onToggleWorkspace: (wsId: string) => void;
  onToggleWorkspaceThreadList: (wsId: string) => void;
  onOpenWorkspaceMenu: (
    ws: WorkspaceWithSsh,
    e: React.MouseEvent,
    anchorRect?: DOMRect,
  ) => void;
  onNewChatInWorkspace?: (workspaceId: string) => void;
  onNewChat?: () => void;
  onRenameValueChange: (value: string) => void;
  onCommitWorkspaceRename: (wsId: string) => void;
  onCancelWorkspaceRename: () => void;
  renderLocalRow: (
    thread: RosterThread,
    scopeKey: string,
    nested: boolean,
    folderName: string,
    spaceBranch?: string | null,
    isSelected?: boolean,
  ) => React.ReactNode;
  renderRemoteRow: (
    item: RemoteRosterEntry,
    nested: boolean,
    folderName: string,
    isSelected?: boolean,
  ) => React.ReactNode;
}

const WorkspaceSpaceBranchInner: React.FC<WorkspaceSpaceBranchProps> = ({
  workspace: ws,
  spaceBranch,
  localWsThreads,
  remoteWsThreads,
  mergedWsItems,
  activeChildrenByParent,
  isExpanded,
  isThreadListExpanded,
  query,
  selectedThreadId,
  selectedRemoteThreadKey,
  isRenaming,
  renameWorkspaceValue,
  wsRenameInputRef,
  menuTargetId,
  isDraggingThis,
  dropPosition,
  draggable,
  closingWsMenuRef,
  t,
  registerHeaderRef,
  handleHeaderPointerDown,
  onToggleWorkspace,
  onToggleWorkspaceThreadList,
  onOpenWorkspaceMenu,
  onNewChatInWorkspace,
  onNewChat,
  onRenameValueChange,
  onCommitWorkspaceRename,
  onCancelWorkspaceRename,
  renderLocalRow,
  renderRemoteRow,
}) => {
  const wsWithSsh = ws as WorkspaceWithSsh;
  const sshInfo = wsWithSsh.ssh;
  const effectiveExpanded = isExpanded || (Boolean(query) && mergedWsItems.length > 0);
  const hasOverflow = !query && mergedWsItems.length > MAX_COLLAPSED_WORKSPACE_THREADS;
  const visibleWsItems =
    hasOverflow && !isThreadListExpanded
      ? mergedWsItems.slice(0, MAX_COLLAPSED_WORKSPACE_THREADS)
      : mergedWsItems;
  const hiddenCount = mergedWsItems.length - visibleWsItems.length;

  const hasSelectedLocal = selectedThreadId
    ? localWsThreads.some((item) => item.id === selectedThreadId)
    : false;
  const hasSelectedRemote = selectedRemoteThreadKey
    ? remoteWsThreads.some(
        (r) => buildRemoteThreadKey(r.node.id, r.summary.id) === selectedRemoteThreadKey,
      )
    : false;
  const hasSelected = hasSelectedLocal || hasSelectedRemote;

  const effectiveStatusOf = (item: RosterThread) =>
    withActiveChildrenStatus(item, activeChildrenByParent);
  const hasRunning =
    localWsThreads.some((item) => effectiveStatusOf(item).status === 'running') ||
    remoteWsThreads.some((r) => r.isRunning);
  const hasWaiting =
    !hasRunning &&
    (localWsThreads.some((item) => effectiveStatusOf(item).status === 'waiting') ||
      remoteWsThreads.some((r) => r.hasPendingApproval || r.summary.status === 'waiting'));
  const hasError =
    !hasRunning &&
    !hasWaiting &&
    (localWsThreads.some((item) => isFailedThread(effectiveStatusOf(item))) ||
      remoteWsThreads.some((r) => r.summary.status === 'error'));

  const isWsMenuOpen = menuTargetId === ws.id;
  const isUnavailable = ws.available === false && !sshInfo;
  const normalizedBranch = spaceBranch?.trim() || null;
  const [collapsedBranches, setCollapsedBranches] = useState<Set<string>>(() => new Set());
  const branchGroups = React.useMemo(
    () =>
      groupWorkspaceItemsByBranch(
        visibleWsItems,
        normalizedBranch,
        selectedThreadId,
        selectedRemoteThreadKey,
      ),
    [visibleWsItems, normalizedBranch, selectedThreadId, selectedRemoteThreadKey],
  );
  const hasAnyBranchLabel = branchGroups.some((group) => group.label !== null);
  const toggleBranch = (key: string) => {
    setCollapsedBranches((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div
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
            onCommitWorkspaceRename(ws.id);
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
            onChange={(e) => onRenameValueChange(e.target.value)}
            placeholder={t('projectNameLabel')}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onCancelWorkspaceRename();
              }
            }}
            onBlur={(e) => {
              if (!e.currentTarget.form?.contains(e.relatedTarget as Node)) {
                onCancelWorkspaceRename();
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
            onClick={onCancelWorkspaceRename}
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
          }${effectiveExpanded ? ' chat-thread-workspace__header--expanded' : ''}${
            ws.pinned ? ' workspace-item--pinned' : ''
          }${isWsMenuOpen ? ' workspace-item--menu-open' : ''}${
            isUnavailable ? ' workspace-item--unavailable' : ''
          }${draggable ? ' workspace-item--draggable' : ''}`}
          onContextMenu={(e) => onOpenWorkspaceMenu(wsWithSsh, e)}
        >
          <button
            type="button"
            className="workspace-item__toggle"
            onClick={() => onToggleWorkspace(ws.id)}
            aria-expanded={effectiveExpanded}
            title={
              sshInfo
                ? `${sshInfo.host}:${sshInfo.folder}`
                : isUnavailable
                  ? t('folderUnavailable')
                  : normalizedBranch
                    ? `${ws.displayName} (${normalizedBranch})`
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
              {ws.pinned && <PinIcon size={10} filled className="workspace-item__pin-icon" />}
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
                className={`chat-chevron workspace-item__chevron${
                  effectiveExpanded ? ' chat-chevron--expanded' : ''
                }`}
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
                onOpenWorkspaceMenu(wsWithSsh, e, e.currentTarget.getBoundingClientRect());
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
          className={`chat-thread-list chat-thread-list--nested${
            hasAnyBranchLabel ? ' workspace-item__branch-card-list' : ''
          }`}
        >
          {hasAnyBranchLabel
            ? branchGroups.map((group) => {
                const isGroupExpanded =
                  Boolean(query) || group.hasSelected || !collapsedBranches.has(group.key);
                const slug = slugifyBranchKey(group.label ?? 'default');
                const ageLabel =
                  group.latestSortTs > 0 ? formatRelativeTime(group.latestSortTs) : '';
                if (group.label === null) {
                  return (
                    <React.Fragment key={group.key}>
                      {group.items.map((entry) =>
                        entry.kind === 'local'
                          ? renderLocalRow(
                              entry.thread,
                              `ws:${ws.id}`,
                              true,
                              ws.displayName,
                              null,
                              entry.thread.id === selectedThreadId,
                            )
                          : renderRemoteRow(
                              entry.item,
                              true,
                              ws.displayName,
                              buildRemoteThreadKey(entry.item.node.id, entry.item.summary.id) ===
                                selectedRemoteThreadKey,
                            ),
                      )}
                    </React.Fragment>
                  );
                }
                const branchTitle = group.worktreePath
                  ? `${group.label} · ${group.worktreePath}`
                  : group.label;
                return (
                  <div
                    key={group.key}
                    className={`ws-branch-card${group.hasSelected ? ' ws-branch-card--active' : ''}`}
                    data-testid={`workspace-branch-group-${ws.id}-${slug}`}
                    data-active={group.hasSelected ? 'true' : undefined}
                  >
                    <div className="ws-branch-card__header-row">
                      <button
                        type="button"
                        className="ws-branch-card__header"
                        aria-expanded={isGroupExpanded}
                        title={branchTitle}
                        onClick={() => toggleBranch(group.key)}
                      >
                        <GitBranch
                          size={12}
                          aria-hidden="true"
                          className="ws-branch-card__icon"
                        />
                        <span
                          className="ws-branch-card__name"
                          data-testid={
                            group.isPrimary
                              ? `workspace-branch-${ws.id}`
                              : `workspace-branch-${ws.id}-${slug}`
                          }
                          title={branchTitle}
                        >
                          {group.label}
                        </span>
                        {ageLabel ? (
                          <span className="ws-branch-card__meta" aria-hidden="true">
                            {ageLabel}
                          </span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="ws-branch-card__add"
                        onClick={() =>
                          onNewChatInWorkspace ? onNewChatInWorkspace(ws.id) : onNewChat?.()
                        }
                        title={`New thread in ${group.label}`}
                        aria-label={`New thread in ${group.label}`}
                      >
                        <PlusIcon size={11} />
                      </button>
                    </div>
                    {isGroupExpanded && (
                      <div className="ws-branch-card__threads">
                        {group.items.map((entry) =>
                          entry.kind === 'local'
                            ? renderLocalRow(
                                entry.thread,
                                `ws:${ws.id}`,
                                true,
                                ws.displayName,
                                group.label,
                                entry.thread.id === selectedThreadId,
                              )
                            : renderRemoteRow(
                                entry.item,
                                true,
                                ws.displayName,
                                buildRemoteThreadKey(entry.item.node.id, entry.item.summary.id) ===
                                  selectedRemoteThreadKey,
                              ),
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            : visibleWsItems.map((entry) =>
                entry.kind === 'local'
                  ? renderLocalRow(
                      entry.thread,
                      `ws:${ws.id}`,
                      true,
                      ws.displayName,
                      normalizedBranch,
                      entry.thread.id === selectedThreadId,
                    )
                  : renderRemoteRow(
                      entry.item,
                      true,
                      ws.displayName,
                      buildRemoteThreadKey(entry.item.node.id, entry.item.summary.id) ===
                        selectedRemoteThreadKey,
                    ),
              )}
          {hasOverflow && (
            <button
              type="button"
              className="chat-thread-workspace__more"
              aria-expanded={isThreadListExpanded}
              onClick={() => onToggleWorkspaceThreadList(ws.id)}
            >
              {isThreadListExpanded ? t('showLess') : t('moreCount', { count: hiddenCount })}
            </button>
          )}
        </section>
      )}
    </div>
  );
};

export const WorkspaceSpaceBranch = React.memo(WorkspaceSpaceBranchInner);
WorkspaceSpaceBranch.displayName = 'WorkspaceSpaceBranch';
