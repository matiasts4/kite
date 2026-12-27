import React from 'react';
import { Folder, FolderOpen, Server, ShieldAlert } from 'lucide-react';
import { remoteNodeStore } from '../../../lib/remote/remoteNodeStore';
import { buildRemoteThreadKey } from '../../../lib/remote/workspaceMatcher';
import { openRemoteThread, openRemoteWorkspace } from '../../../lib/remoteNodeNav';
import type { AppLocale } from '../../../lib/i18n/core';
import type { ContextMenuState } from '../types';
import { formatRelativeTime } from '../types';
import { BrandLogo } from '../../ui/BrandLogo';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { ChevronRightIcon, PlusIcon } from '../sidebarIcons';
import {
  formatRemoteHostTooltip,
  getStatusDotClass,
  getTrailingModifier,
  type RemoteOnlyProjectBucket,
  type RemoteRosterEntry,
  type SidebarMessageKey,
} from './threadRosterHelpers';

export function openRemoteThreadContextMenu(params: {
  item: RemoteRosterEntry;
  event: React.MouseEvent;
  openMenu?: (menu: ContextMenuState) => void;
  onSelectRemoteThread?: (detail: { nodeId: string; workspaceId?: string; threadId: string }) => void;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
}): void {
  const { item, event, openMenu, onSelectRemoteThread, t } = params;
  event.preventDefault();
  event.stopPropagation();
  if (!openMenu) return;

  const { node, summary } = item;
  const threadTitle = summary.title?.trim() || t('remoteSidebarUntitledThread');
  const threadKey = buildRemoteThreadKey(node.id, summary.id);

  openMenu({
    x: event.clientX,
    y: event.clientY,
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
}

export interface RemoteThreadRosterRowProps {
  item: RemoteRosterEntry;
  nested?: boolean;
  folderName?: string;
  selectedRemoteThreadKey?: string | null;
  menuTargetId?: string | null;
  locale: AppLocale;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  onSelectRemoteThread?: (detail: { nodeId: string; workspaceId?: string; threadId: string }) => void;
  onContextMenu: (item: RemoteRosterEntry, e: React.MouseEvent) => void;
}

export const RemoteThreadRosterRow: React.FC<RemoteThreadRosterRowProps> = React.memo(({
  item,
  nested = false,
  folderName,
  selectedRemoteThreadKey,
  menuTargetId,
  locale,
  t,
  onSelectRemoteThread,
  onContextMenu,
}) => {
  const { node, entry, summary, isRunning, hasPendingApproval } = item;
  const remoteKey = buildRemoteThreadKey(node.id, summary.id);
  const isSelected = selectedRemoteThreadKey === remoteKey;
  const threadTitle = summary.title?.trim() || t('remoteSidebarUntitledThread');
  const osLabel = entry.hostProfile?.os || node.hostProfile?.os || null;
  const hostTooltipLabel = formatRemoteHostTooltip(node.name, osLabel);
  const hostChipLabel = node.name.trim();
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
  const isSettled =
    !isRunning && !hasPendingApproval && effectiveStatus !== 'error' && !summary.unread;
  const isMenuOpen = menuTargetId === remoteKey;

  const rowClassName = `chat-thread-row chat-thread-row--remote${
    isSelected ? ' chat-thread-row--selected chat-thread-row--active' : ''
  }${nested ? ' chat-thread-row--nested' : ''}${
    isMenuOpen ? ' chat-thread-row--menu-open' : ''
  }${isSettled ? ' chat-thread-row--settled' : ''}${
    statusMetaLabel ? ' chat-thread-row--two-line' : ''
  }`;

  return (
    <div className="chat-thread-item" data-remote-thread-key={remoteKey}>
      <div
        className={rowClassName}
        data-thread-id={remoteKey}
        data-active={isSelected ? 'true' : undefined}
        data-unread={summary.unread ? 'true' : undefined}
      >
        <button
          type="button"
          aria-current={isSelected ? 'page' : undefined}
          aria-label={`${threadTitle}, ${hostTooltipLabel}`}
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
          onContextMenu={(e) => onContextMenu(item, e)}
          title={
            folderName
              ? `${threadTitle} · ${folderName} · ${hostTooltipLabel}`
              : `${threadTitle} · ${hostTooltipLabel}`
          }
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
              <span className="chat-thread-row__host-pill" title={hostTooltipLabel}>
                <Server size={10} aria-hidden="true" />
                <span className="chat-thread-row__host-pill-label">{hostChipLabel}</span>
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
                <span className={`chat-thread-row__status${trailingMod}`}>{statusMetaLabel}</span>
              </span>
            ) : null}
          </span>
        </button>
      </div>
    </div>
  );
});
RemoteThreadRosterRow.displayName = 'RemoteThreadRosterRow';

export interface RemoteOnlyProjectGroupProps {
  project: RemoteOnlyProjectBucket;
  isExpanded: boolean;
  selectedRemoteThreadKey?: string | null;
  menuTargetId?: string | null;
  locale: AppLocale;
  t: (key: SidebarMessageKey, params?: Record<string, string | number>) => string;
  onToggleExpand: (projectKey: string) => void;
  onSelectRemoteThread?: (detail: { nodeId: string; workspaceId?: string; threadId: string }) => void;
  onRemoteThreadContextMenu: (item: RemoteRosterEntry, e: React.MouseEvent) => void;
}

export const RemoteOnlyProjectGroup: React.FC<RemoteOnlyProjectGroupProps> = React.memo(({
  project,
  isExpanded,
  selectedRemoteThreadKey,
  menuTargetId,
  locale,
  t,
  onToggleExpand,
  onSelectRemoteThread,
  onRemoteThreadContextMenu,
}) => {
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
    <div className="chat-rail__workspace-branch" data-remote-project-key={project.key}>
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
          onClick={() => onToggleExpand(project.key)}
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
          {project.threads.map((item) => (
            <RemoteThreadRosterRow
              key={buildRemoteThreadKey(item.node.id, item.summary.id)}
              item={item}
              nested
              folderName={project.displayName}
              selectedRemoteThreadKey={selectedRemoteThreadKey}
              menuTargetId={menuTargetId}
              locale={locale}
              t={t}
              onSelectRemoteThread={onSelectRemoteThread}
              onContextMenu={onRemoteThreadContextMenu}
            />
          ))}
        </section>
      )}
    </div>
  );
});
RemoteOnlyProjectGroup.displayName = 'RemoteOnlyProjectGroup';
