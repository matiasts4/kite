import React, { useState } from 'react';
import {
  ArrowLeftRight,
  ChevronRight,
  FolderOpen,
  RefreshCw,
  Server,
  ShieldAlert,
} from 'lucide-react';
import { useRemoteNodes } from '../../hooks/useRemoteNodes';
import type {
  RemoteThreadSummary,
  RemoteWorkspaceInfo,
} from '../../lib/ipc/remote';
import { remoteNodeStore, useAllRemoteThreads } from '../../lib/remote/remoteNodeStore';
import { openRemoteThread, openRemoteWorkspace } from '../../lib/remoteNodeNav';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';

interface WorkspaceThreadGroup {
  key: string;
  workspaceId: string | undefined;
  name: string;
  threads: RemoteThreadSummary[];
}

function buildWorkspaceGroups(
  workspaces: RemoteWorkspaceInfo[],
  summaries: RemoteThreadSummary[],
  generalLabel: string
): WorkspaceThreadGroup[] {
  const byWs = new Map<string, RemoteThreadSummary[]>();
  for (const summary of summaries) {
    const key = summary.workspaceId?.trim() || '';
    const list = byWs.get(key) ?? [];
    list.push(summary);
    byWs.set(key, list);
  }

  const sortThreads = (list: RemoteThreadSummary[]) =>
    list.slice().sort((a, b) => (b.updatedAtUnixMs ?? 0) - (a.updatedAtUnixMs ?? 0));

  const groups: WorkspaceThreadGroup[] = [];
  const consumedKeys = new Set<string>();

  for (const ws of workspaces) {
    const wsId = ws.id.trim();
    if (!wsId) continue;
    consumedKeys.add(wsId);
    const name = (ws.displayName || ws.name || wsId).trim();
    groups.push({
      key: wsId,
      workspaceId: wsId,
      name,
      threads: sortThreads(byWs.get(wsId) ?? []),
    });
  }

  for (const [key, threads] of byWs.entries()) {
    if (consumedKeys.has(key)) continue;
    groups.push({
      key: key || '__general__',
      workspaceId: key || undefined,
      name: key || generalLabel,
      threads: sortThreads(threads),
    });
  }

  return groups;
}

function formatPortOriginTooltip(
  summary: RemoteThreadSummary,
  t: (
    key: keyof typeof sidebarNavigationMessages.en,
    params?: Record<string, string | number>
  ) => string
): string {
  const transfer = summary.remoteTransfer;
  if (!transfer) return t('remoteSidebarPortedThread');
  const originParts = [transfer.originHostName?.trim(), transfer.originOs?.trim()].filter(
    (part): part is string => Boolean(part)
  );
  if (originParts.length === 0) {
    return t('remoteSidebarPortedThread');
  }
  return t('remoteSidebarPortedFrom', { origin: originParts.join(' · ') });
}

/**
 * Collapsible sidebar section rendering workspaces and threads from connected Remote Nodes.
 * Reads reactive state from `RemoteNodeStore` and renders nothing when no remote nodes are connected.
 */
export const RemoteThreadsSection: React.FC = () => {
  const { connectedNodes } = useRemoteNodes();
  const nodeEntries = useAllRemoteThreads(connectedNodes);
  const { t } = useMessages(sidebarNavigationMessages);

  const [bandCollapsed, setBandCollapsed] = useState(false);

  if (connectedNodes.length === 0) {
    return null;
  }

  return (
    <section
      className="remote-sidebar-section"
      aria-label={t('remoteNodesTitle')}
      data-testid="remote-threads-section"
    >
      <div className="remote-sidebar-section__header">
        <button
          type="button"
          className="remote-sidebar-section__toggle"
          aria-expanded={!bandCollapsed}
          aria-label={t('remoteSidebarToggleSectionAria')}
          onClick={() => setBandCollapsed((prev) => !prev)}
        >
          <ChevronRight
            size={11}
            aria-hidden="true"
            className="remote-sidebar-section__chevron"
          />
          <span className="chat-rail__band-title">{t('remoteNodesTitle')}</span>
          <span className="remote-sidebar-section__count">{connectedNodes.length}</span>
        </button>
      </div>

      {!bandCollapsed && (
        <div className="remote-sidebar-section__list">
          {nodeEntries.map(({ node, entry }) => {
            const osLabel = entry.hostProfile?.os || node.hostProfile?.os || null;
            const isLoading = entry.syncState === 'syncing' || entry.syncState === 'replaying';
            const groups = buildWorkspaceGroups(
              entry.workspaces,
              entry.threads,
              t('remoteSidebarGeneralGroup')
            );

            const liveRunIds = new Set<string>();
            for (const run of entry.liveRuns) {
              if (run?.threadId && (run.status === undefined || run.status === 'running')) {
                liveRunIds.add(run.threadId);
              }
            }
            for (const summary of entry.threads) {
              if (summary.status === 'running') {
                liveRunIds.add(summary.id);
              }
            }

            const pendingApprovalThreadIds = new Set<string>();
            for (const pending of entry.pendingApprovals) {
              if (pending?.threadId) {
                pendingApprovalThreadIds.add(pending.threadId);
              }
            }
            for (const summary of entry.threads) {
              if (summary.pendingApproval) {
                pendingApprovalThreadIds.add(summary.id);
              }
            }

            return (
              <div
                key={node.id}
                className="remote-sidebar-group"
                data-testid={`remote-sidebar-node-${node.id}`}
              >
                <div className="remote-sidebar-node-header">
                  <button
                    type="button"
                    className="remote-sidebar-node-header__btn"
                    aria-label={t('remoteNodesOpenOverviewAria', { name: node.name })}
                    title={t('remoteNodesOpenOverviewAria', { name: node.name })}
                    onClick={() =>
                      openRemoteWorkspace({
                        nodeId: node.id,
                        tab: 'overview',
                        mode: 'node-ops',
                      })
                    }
                  >
                    <Server
                      size={12}
                      aria-hidden="true"
                      className="remote-sidebar-node-header__icon"
                    />
                    <span className="remote-sidebar-node-header__name">{node.name}</span>
                    {osLabel && <span className="remote-sidebar-os-pill">{osLabel}</span>}
                  </button>
                  <button
                    type="button"
                    className="remote-sidebar-node-header__refresh"
                    aria-label={t('remoteNodesRefreshAria', { name: node.name })}
                    title={t('remoteNodesRefreshBtn')}
                    disabled={isLoading}
                    onClick={(e) => {
                      e.stopPropagation();
                      void remoteNodeStore.bootstrapNode(node.id, { force: true });
                    }}
                  >
                    <RefreshCw
                      size={11}
                      aria-hidden="true"
                      className={isLoading ? 'remote-sidebar-spin' : undefined}
                    />
                  </button>
                </div>

                {entry.error && groups.length === 0 ? (
                  <p className="remote-sidebar-group__error">{t('remoteSidebarLoadFailed')}</p>
                ) : isLoading && groups.length === 0 ? (
                  <p className="remote-sidebar-group__hint">{t('remoteSidebarLoading')}</p>
                ) : groups.length === 0 ? (
                  <p className="remote-sidebar-group__hint">{t('noThreadsYet')}</p>
                ) : (
                  groups.map((group) => {
                    const badgeLabel = [node.name, osLabel, group.name]
                      .filter(Boolean)
                      .join(' · ');

                    return (
                      <div key={group.key} className="remote-sidebar-workspace">
                        <button
                          type="button"
                          className="remote-sidebar-workspace__header"
                          aria-label={t('remoteSidebarOpenWorkspaceAria', {
                            name: group.name,
                            node: node.name,
                          })}
                          title={badgeLabel}
                          onClick={() =>
                            openRemoteWorkspace({
                              nodeId: node.id,
                              ...(group.workspaceId ? { workspaceId: group.workspaceId } : {}),
                              tab: 'overview',
                              mode: 'node-ops',
                            })
                          }
                        >
                          <FolderOpen
                            size={11}
                            aria-hidden="true"
                            className="remote-sidebar-workspace__icon"
                          />
                          <span className="remote-sidebar-badge">{badgeLabel}</span>
                          {group.threads.length > 0 && (
                            <span className="remote-sidebar-workspace__count">
                              {group.threads.length}
                            </span>
                          )}
                        </button>

                        {group.threads.length > 0 && (
                          <div className="remote-sidebar-threads">
                            {group.threads.map((thread) => {
                              const isRunning = Boolean(
                                liveRunIds.has(thread.id) || thread.status === 'running'
                              );
                              const hasPendingApproval = Boolean(
                                thread.pendingApproval ||
                                  pendingApprovalThreadIds.has(thread.id)
                              );
                              const hasOriginPort = Boolean(thread.remoteTransfer);
                              const threadTitle =
                                thread.title?.trim() || t('remoteSidebarUntitledThread');
                              const portTooltip = hasOriginPort
                                ? formatPortOriginTooltip(thread, t)
                                : undefined;

                              return (
                                <button
                                  key={thread.id}
                                  type="button"
                                  className="remote-sidebar-thread-row"
                                  title={threadTitle}
                                  onPointerEnter={() => {
                                    void remoteNodeStore.prefetchThread(node.id, thread.id);
                                  }}
                                  onClick={() =>
                                    openRemoteThread({
                                      nodeId: node.id,
                                      ...(group.workspaceId
                                        ? { workspaceId: group.workspaceId }
                                        : {}),
                                      threadId: thread.id,
                                      tab: 'thread',
                                    })
                                  }
                                >
                                  <span
                                    className={`remote-sidebar-thread-row__dot${
                                      isRunning
                                        ? ' remote-sidebar-thread-row__dot--running'
                                        : hasPendingApproval
                                          ? ' remote-sidebar-thread-row__dot--approval'
                                          : ''
                                    }`}
                                    aria-label={isRunning ? t('running') : undefined}
                                    aria-hidden={isRunning ? undefined : true}
                                    data-status={isRunning ? 'running' : thread.status || 'idle'}
                                  />
                                  <span className="remote-sidebar-thread-row__title">
                                    {threadTitle}
                                  </span>
                                  {hasOriginPort && (
                                    <span
                                      className="remote-sidebar-thread-row__port"
                                      title={portTooltip}
                                      aria-label={portTooltip}
                                    >
                                      <ArrowLeftRight size={11} aria-hidden="true" />
                                    </span>
                                  )}
                                  {hasPendingApproval && (
                                    <span
                                      className="remote-sidebar-thread-row__approval"
                                      title={t('childAttentionApproval')}
                                      aria-label={t('childAttentionApproval')}
                                    >
                                      <ShieldAlert size={11} aria-hidden="true" />
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
