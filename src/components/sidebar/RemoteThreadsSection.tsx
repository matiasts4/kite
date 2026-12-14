import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronRight,
  FolderOpen,
  RefreshCw,
  Server,
  ShieldAlert,
} from 'lucide-react';
import { useRemoteNodes } from '../../hooks/useRemoteNodes';
import {
  onRemoteNodeEvent,
  remoteNodeBootstrap,
  remoteNodeListThreads,
  type HostProfile,
  type RemoteNodeEventEnvelope,
  type RemoteNodeInfo,
  type RemoteThreadSummary,
  type RemoteWorkspaceInfo,
} from '../../lib/ipc/remote';
import { openRemoteWorkspace } from '../../lib/remoteNodeNav';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';

interface RemoteNodeSidebarState {
  loading: boolean;
  error: string | null;
  workspaces: RemoteWorkspaceInfo[];
  summaries: RemoteThreadSummary[];
  liveRunIds: Set<string>;
  pendingApprovalThreadIds: Set<string>;
  hostProfile: HostProfile | null;
}

interface WorkspaceThreadGroup {
  key: string;
  workspaceId: string | undefined;
  name: string;
  threads: RemoteThreadSummary[];
}

function extractEventThreadId(
  payload: Record<string, unknown>,
  fallbackId?: string
): string | null {
  if (typeof payload.threadId === 'string' && payload.threadId.trim()) {
    return payload.threadId.trim();
  }
  if (typeof payload.id === 'string' && payload.id.trim()) {
    return payload.id.trim();
  }
  if (fallbackId && fallbackId.trim()) {
    return fallbackId.trim();
  }
  return null;
}

function extractSummaryPatch(
  payload: Record<string, unknown>,
  evTs?: number | null
): { threadId: string; patch: Partial<RemoteThreadSummary> } | null {
  const raw =
    payload.summary && typeof payload.summary === 'object' && !Array.isArray(payload.summary)
      ? (payload.summary as Record<string, unknown>)
      : payload;
  const threadId = extractEventThreadId(
    raw,
    typeof payload.threadId === 'string' ? payload.threadId : undefined
  );
  if (!threadId) return null;

  const patch: Partial<RemoteThreadSummary> = {};
  if (typeof raw.title === 'string') patch.title = raw.title;
  if (typeof raw.workspaceId === 'string') patch.workspaceId = raw.workspaceId;
  if (raw.profileId === null || typeof raw.profileId === 'string') patch.profileId = raw.profileId;
  if (typeof raw.provider === 'string') patch.provider = raw.provider;
  if (typeof raw.model === 'string') patch.model = raw.model;
  if (typeof raw.status === 'string') patch.status = raw.status;
  if (typeof raw.updatedAtUnixMs === 'number') {
    patch.updatedAtUnixMs = raw.updatedAtUnixMs;
  } else if (typeof evTs === 'number') {
    patch.updatedAtUnixMs = evTs;
  }
  if (typeof raw.unread === 'boolean') patch.unread = raw.unread;
  if (typeof raw.itemCount === 'number') patch.itemCount = raw.itemCount;
  if (
    raw.pendingApproval === null ||
    (raw.pendingApproval && typeof raw.pendingApproval === 'object' && !Array.isArray(raw.pendingApproval))
  ) {
    patch.pendingApproval = raw.pendingApproval as Record<string, unknown> | null;
  }
  if (
    raw.changedFilesSummary === null ||
    (raw.changedFilesSummary && typeof raw.changedFilesSummary === 'object')
  ) {
    patch.changedFilesSummary = raw.changedFilesSummary as Record<string, unknown> | null;
  }
  if (
    raw.remoteTransfer === null ||
    (raw.remoteTransfer && typeof raw.remoteTransfer === 'object' && !Array.isArray(raw.remoteTransfer))
  ) {
    patch.remoteTransfer = raw.remoteTransfer as RemoteThreadSummary['remoteTransfer'];
  }

  return { threadId, patch };
}

function applyRemoteNodeEvent(
  prevState: RemoteNodeSidebarState | undefined,
  ev: RemoteNodeEventEnvelope
): RemoteNodeSidebarState | undefined {
  if (!prevState) return prevState;
  const payload = ev.payload ?? {};

  if (ev.event === 'thread.summary_updated') {
    const extracted = extractSummaryPatch(payload, ev.ts);
    if (!extracted) return prevState;
    const { threadId, patch } = extracted;

    const existingIdx = prevState.summaries.findIndex((item) => item.id === threadId);
    let nextSummaries: RemoteThreadSummary[];
    if (existingIdx !== -1) {
      nextSummaries = prevState.summaries.slice();
      nextSummaries[existingIdx] = { ...nextSummaries[existingIdx], ...patch, id: threadId };
    } else if (typeof patch.title === 'string') {
      nextSummaries = [{ id: threadId, title: patch.title, ...patch }, ...prevState.summaries];
    } else {
      nextSummaries = prevState.summaries;
    }

    const nextLiveRunIds = new Set(prevState.liveRunIds);
    if (patch.status === 'running') {
      nextLiveRunIds.add(threadId);
    } else if (patch.status !== undefined) {
      nextLiveRunIds.delete(threadId);
    }

    const nextPendingApprovals = new Set(prevState.pendingApprovalThreadIds);
    if (patch.pendingApproval) {
      nextPendingApprovals.add(threadId);
    } else if (patch.pendingApproval === null) {
      nextPendingApprovals.delete(threadId);
    }

    return {
      ...prevState,
      summaries: nextSummaries,
      liveRunIds: nextLiveRunIds,
      pendingApprovalThreadIds: nextPendingApprovals,
    };
  }

  if (ev.event === 'thread.finished') {
    const threadId = extractEventThreadId(payload);
    if (!threadId) return prevState;

    const nextLiveRunIds = new Set(prevState.liveRunIds);
    nextLiveRunIds.delete(threadId);

    const explicitStatus = typeof payload.status === 'string' ? payload.status : undefined;
    const nextSummaries = prevState.summaries.map((item) => {
      if (item.id !== threadId) return item;
      const nextStatus = explicitStatus ?? (item.status === 'running' ? 'completed' : item.status);
      return nextStatus !== item.status ? { ...item, status: nextStatus } : item;
    });

    return {
      ...prevState,
      summaries: nextSummaries,
      liveRunIds: nextLiveRunIds,
    };
  }

  if (ev.event === 'approval.requested' || ev.event === 'thread.approval_required') {
    const threadId = extractEventThreadId(payload);
    if (!threadId) return prevState;

    const approvalObj = (
      payload.approval && typeof payload.approval === 'object' && !Array.isArray(payload.approval)
        ? payload.approval
        : payload
    ) as Record<string, unknown>;

    const nextPendingApprovals = new Set(prevState.pendingApprovalThreadIds);
    nextPendingApprovals.add(threadId);

    const existingIdx = prevState.summaries.findIndex((item) => item.id === threadId);
    let nextSummaries: RemoteThreadSummary[];
    if (existingIdx !== -1) {
      nextSummaries = prevState.summaries.map((item) =>
        item.id === threadId ? { ...item, pendingApproval: approvalObj, status: 'waiting' } : item
      );
    } else if (typeof payload.title === 'string') {
      nextSummaries = [
        {
          id: threadId,
          title: payload.title,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : undefined,
          status: 'waiting',
          pendingApproval: approvalObj,
        },
        ...prevState.summaries,
      ];
    } else {
      nextSummaries = prevState.summaries;
    }

    return {
      ...prevState,
      summaries: nextSummaries,
      pendingApprovalThreadIds: nextPendingApprovals,
    };
  }

  if (ev.event === 'approval.resolved') {
    const threadId = extractEventThreadId(payload);
    if (!threadId) return prevState;

    const nextPendingApprovals = new Set(prevState.pendingApprovalThreadIds);
    nextPendingApprovals.delete(threadId);

    const nextSummaries = prevState.summaries.map((item) =>
      item.id === threadId
        ? {
            ...item,
            pendingApproval: null,
            ...(typeof payload.status === 'string' ? { status: payload.status } : {}),
          }
        : item
    );

    return {
      ...prevState,
      summaries: nextSummaries,
      pendingApprovalThreadIds: nextPendingApprovals,
    };
  }

  return prevState;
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
 * Renders nothing and performs zero network calls when no remote nodes are connected.
 */
export const RemoteThreadsSection: React.FC = () => {
  const { connectedNodes } = useRemoteNodes();
  const { t } = useMessages(sidebarNavigationMessages);

  const [bandCollapsed, setBandCollapsed] = useState(false);
  const [nodeStates, setNodeStates] = useState<Record<string, RemoteNodeSidebarState>>({});

  const mountedRef = useRef(true);
  const loadedNodeIdsRef = useRef<Set<string>>(new Set());
  const connectedIdsRef = useRef<Set<string>>(new Set());

  const connectedNodeIds = useMemo(
    () => connectedNodes.map((node) => node.id),
    [connectedNodes]
  );
  connectedIdsRef.current = useMemo(() => new Set(connectedNodeIds), [connectedNodeIds]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadNodeData = useCallback(async (nodeId: string) => {
    setNodeStates((prev) => ({
      ...prev,
      [nodeId]: {
        loading: true,
        error: null,
        workspaces: prev[nodeId]?.workspaces ?? [],
        summaries: prev[nodeId]?.summaries ?? [],
        liveRunIds: prev[nodeId]?.liveRunIds ?? new Set<string>(),
        pendingApprovalThreadIds: prev[nodeId]?.pendingApprovalThreadIds ?? new Set<string>(),
        hostProfile: prev[nodeId]?.hostProfile ?? null,
      },
    }));

    const [bootstrapRes, threadsRes] = await Promise.allSettled([
      remoteNodeBootstrap(nodeId),
      remoteNodeListThreads(nodeId),
    ]);

    if (!mountedRef.current || !connectedIdsRef.current.has(nodeId)) return;

    const bootstrap = bootstrapRes.status === 'fulfilled' ? bootstrapRes.value : null;
    const threads = threadsRes.status === 'fulfilled' ? threadsRes.value : null;

    const liveRunIds = new Set<string>();
    for (const run of bootstrap?.liveRuns ?? []) {
      if (run?.threadId && (run.status === undefined || run.status === 'running')) {
        liveRunIds.add(run.threadId);
      }
    }
    for (const run of threads?.liveRuns ?? []) {
      if (run?.threadId && (run.status === undefined || run.status === 'running')) {
        liveRunIds.add(run.threadId);
      }
    }

    const summaries = Array.isArray(threads?.summaries) ? threads.summaries : [];
    for (const summary of summaries) {
      if (summary.status === 'running') {
        liveRunIds.add(summary.id);
      }
    }

    const pendingApprovalThreadIds = new Set<string>();
    for (const pending of bootstrap?.pendingApprovals ?? []) {
      if (pending?.threadId) {
        pendingApprovalThreadIds.add(pending.threadId);
      }
    }
    for (const summary of summaries) {
      if (summary.pendingApproval) {
        pendingApprovalThreadIds.add(summary.id);
      }
    }

    const loadFailed = bootstrapRes.status === 'rejected' && threadsRes.status === 'rejected';

    setNodeStates((prev) => ({
      ...prev,
      [nodeId]: {
        loading: false,
        error: loadFailed ? 'load_failed' : null,
        workspaces: Array.isArray(bootstrap?.workspaces)
          ? bootstrap.workspaces
          : prev[nodeId]?.workspaces ?? [],
        summaries: threads ? summaries : prev[nodeId]?.summaries ?? [],
        liveRunIds,
        pendingApprovalThreadIds,
        hostProfile: bootstrap?.hostProfile ?? prev[nodeId]?.hostProfile ?? null,
      },
    }));
  }, []);

  useEffect(() => {
    const activeIds = new Set(connectedNodeIds);

    for (const loadedId of Array.from(loadedNodeIdsRef.current)) {
      if (!activeIds.has(loadedId)) {
        loadedNodeIdsRef.current.delete(loadedId);
      }
    }

    setNodeStates((prev) => {
      const nextKeys = Object.keys(prev).filter((id) => activeIds.has(id));
      if (nextKeys.length === Object.keys(prev).length) return prev;
      const trimmed: Record<string, RemoteNodeSidebarState> = {};
      for (const id of nextKeys) {
        trimmed[id] = prev[id];
      }
      return trimmed;
    });

    for (const nodeId of connectedNodeIds) {
      if (!loadedNodeIdsRef.current.has(nodeId)) {
        loadedNodeIdsRef.current.add(nodeId);
        void loadNodeData(nodeId);
      }
    }
  }, [connectedNodeIds, loadNodeData]);

  const hasConnectedNodes = connectedNodes.length > 0;

  useEffect(() => {
    if (!hasConnectedNodes) return;

    let cancelled = false;
    let unlisten: (() => void) | null = null;

    void onRemoteNodeEvent((ev) => {
      if (cancelled || !connectedIdsRef.current.has(ev.nodeId)) return;
      setNodeStates((prev) => {
        const current = prev[ev.nodeId];
        const next = applyRemoteNodeEvent(current, ev);
        if (!next || next === current) return prev;
        return { ...prev, [ev.nodeId]: next };
      });
    })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch((err) => {
        console.warn('[RemoteThreadsSection] Failed to subscribe to remote:node-event:', err);
      });

    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [hasConnectedNodes]);

  if (!hasConnectedNodes) {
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
          {connectedNodes.map((node: RemoteNodeInfo) => {
            const state = nodeStates[node.id];
            const osLabel = state?.hostProfile?.os || node.hostProfile?.os || null;
            const groups = buildWorkspaceGroups(
              state?.workspaces ?? [],
              state?.summaries ?? [],
              t('remoteSidebarGeneralGroup')
            );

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
                    onClick={() => openRemoteWorkspace({ nodeId: node.id, tab: 'overview' })}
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
                    disabled={Boolean(state?.loading)}
                    onClick={(e) => {
                      e.stopPropagation();
                      void loadNodeData(node.id);
                    }}
                  >
                    <RefreshCw
                      size={11}
                      aria-hidden="true"
                      className={state?.loading ? 'remote-sidebar-spin' : undefined}
                    />
                  </button>
                </div>

                {state?.error && groups.length === 0 ? (
                  <p className="remote-sidebar-group__error">{t('remoteSidebarLoadFailed')}</p>
                ) : state?.loading && groups.length === 0 ? (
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
                                state?.liveRunIds.has(thread.id) || thread.status === 'running'
                              );
                              const hasPendingApproval = Boolean(
                                thread.pendingApproval ||
                                  state?.pendingApprovalThreadIds.has(thread.id)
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
                                  onClick={() =>
                                    openRemoteWorkspace({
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
