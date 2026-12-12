import React, { useEffect, useState } from 'react';
import { Bot, Plus, X } from 'lucide-react';
import type {
  CreateRemoteThreadInput,
  RemoteThreadFilter,
} from '../../../hooks/useRemoteNodeSession';
import type {
  RemoteAgentInfo,
  RemoteLiveRunInfo,
  RemotePendingApprovalInfo,
  RemoteThreadDetail,
  RemoteThreadSummary,
  RemoteWorkspaceInfo,
} from '../../../lib/ipc/remote';
import {
  getThreadChangedFilesCount,
  isThreadSummaryLive,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export interface RemoteWorkspaceRailProps {
  workspaces: RemoteWorkspaceInfo[];
  agents: RemoteAgentInfo[];
  providerIds: string[];
  selectedWorkspaceId: string;
  threadFilter: RemoteThreadFilter;
  threads: RemoteThreadSummary[];
  selectedThreadId: string | null;
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  creatorOpen: boolean;
  onSetCreatorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onSelectWorkspace: (id: string) => Promise<void>;
  onSetThreadFilter: (filter: RemoteThreadFilter) => Promise<void>;
  onSelectThread: (threadId: string) => Promise<void>;
  onCreateThread: (input: CreateRemoteThreadInput) => Promise<RemoteThreadDetail | null>;
  onThreadOpened: () => void;
  t: TranslateFn;
}

export const RemoteWorkspaceRail: React.FC<RemoteWorkspaceRailProps> = ({
  workspaces,
  agents,
  providerIds,
  selectedWorkspaceId,
  threadFilter,
  threads,
  selectedThreadId,
  liveRuns,
  pendingApprovals,
  creatorOpen,
  onSetCreatorOpen,
  onSelectWorkspace,
  onSetThreadFilter,
  onSelectThread,
  onCreateThread,
  onThreadOpened,
  t,
}) => {
  const [creatorKind, setCreatorKind] = useState<'general' | 'agent'>('general');
  const [creatorWorkspaceId, setCreatorWorkspaceId] = useState<string>('');
  const [creatorAgentId, setCreatorAgentId] = useState<string>('');
  const [creatorProvider, setCreatorProvider] = useState<string>('');
  const [creatingThread, setCreatingThread] = useState(false);

  useEffect(() => {
    if (!creatorOpen) return;
    setCreatorWorkspaceId((prev) => {
      if (prev && workspaces.some((w) => w.id === prev)) return prev;
      if (selectedWorkspaceId !== 'all') return selectedWorkspaceId;
      return workspaces[0]?.id ?? '';
    });
    setCreatorAgentId((prev) => {
      if (prev && agents.some((a) => a.id === prev)) return prev;
      return agents[0]?.id ?? '';
    });
  }, [agents, creatorOpen, selectedWorkspaceId, workspaces]);

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creatingThread) return;
    setCreatingThread(true);
    try {
      const created = await onCreateThread({
        kind: creatorKind,
        ...(creatorWorkspaceId ? { workspaceId: creatorWorkspaceId } : {}),
        ...(creatorKind === 'agent' && creatorAgentId ? { agentId: creatorAgentId } : {}),
        ...(creatorProvider ? { provider: creatorProvider } : {}),
      });
      if (created) {
        onSetCreatorOpen(false);
        onThreadOpened();
      }
    } finally {
      setCreatingThread(false);
    }
  };

  return (
    <aside
      data-testid="remote-left-rail"
      className="remote-ws__rail"
    >
      <div className="remote-ws__rail-head">
        <div className="remote-ws__rail-title-row">
          <span className="remote-ws__eyebrow">
            {t('workspacesRailTitle')}
          </span>
          <button
            type="button"
            onClick={() => onSetCreatorOpen((prev) => !prev)}
            data-testid="remote-new-thread-btn"
            className="remote-ws__btn remote-ws__btn--primary"
          >
            <Plus size={13} aria-hidden="true" />
            <span>{t('newThreadButton')}</span>
          </button>
        </div>

        <div className="remote-ws__chip-row">
          <button
            type="button"
            onClick={() => void onSelectWorkspace('all')}
            data-testid="workspace-filter-all"
            aria-pressed={selectedWorkspaceId === 'all'}
            className={selectedWorkspaceId === 'all' ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
          >
            {t('workspaceFilterAll')}
          </button>
          {workspaces.map((ws) => {
            const selected = selectedWorkspaceId === ws.id;
            return (
              <button
                key={ws.id}
                type="button"
                onClick={() => void onSelectWorkspace(ws.id)}
                data-testid={`workspace-filter-${ws.id}`}
                aria-pressed={selected}
                className={selected ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
              >
                <span className="remote-ws__chip-label">{ws.displayName || ws.name}</span>
              </button>
            );
          })}
        </div>

        <div className="remote-ws__chip-row">
          <button
            type="button"
            onClick={() => void onSetThreadFilter('all')}
            data-testid="thread-filter-all"
            aria-pressed={threadFilter === 'all'}
            className={threadFilter === 'all' ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
          >
            {t('threadFilterAll')}
          </button>
          <button
            type="button"
            onClick={() => void onSetThreadFilter('agents')}
            data-testid="thread-filter-agents"
            aria-pressed={threadFilter === 'agents'}
            className={threadFilter === 'agents' ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
          >
            <Bot size={11} aria-hidden="true" />
            <span>{t('threadFilterAgents')}</span>
          </button>
        </div>
      </div>

      {creatorOpen && (
        <form
          onSubmit={(e) => void handleCreateSubmit(e)}
          data-testid="remote-new-thread-creator"
          className="remote-ws__creator"
        >
          <div className="remote-ws__creator-head">
            <span className="remote-ws__creator-title">
              {t('newThreadTitle')}
            </span>
            <button
              type="button"
              onClick={() => onSetCreatorOpen(false)}
              className="remote-ws__btn remote-ws__btn--icon"
              aria-label={t('newThreadCancel')}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>

          {workspaces.length > 0 && (
            <div className="remote-ws__creator-field">
              <span className="remote-ws__creator-label">
                {t('newThreadWorkspaceLabel')}
              </span>
              <div className="remote-ws__chip-row">
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => setCreatorWorkspaceId(ws.id)}
                    data-testid={`creator-workspace-${ws.id}`}
                    className={creatorWorkspaceId === ws.id ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
                  >
                    <span className="remote-ws__chip-label">{ws.displayName || ws.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="remote-ws__chip-row">
            <button
              type="button"
              onClick={() => setCreatorKind('general')}
              data-testid="creator-kind-general"
              className={creatorKind === 'general' ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
            >
              {t('newThreadKindGeneral')}
            </button>
            <button
              type="button"
              onClick={() => setCreatorKind('agent')}
              data-testid="creator-kind-agent"
              className={creatorKind === 'agent' ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
            >
              {t('newThreadKindAgent')}
            </button>
          </div>

          {creatorKind === 'agent' && agents.length > 0 && (
            <div className="remote-ws__creator-field">
              <span className="remote-ws__creator-label">
                {t('newThreadAgentLabel')}
              </span>
              <div className="remote-ws__chip-row">
                {agents.map((ag) => (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => setCreatorAgentId(ag.id)}
                    data-testid={`creator-agent-${ag.id}`}
                    className={creatorAgentId === ag.id ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
                  >
                    <span className="remote-ws__chip-label">{ag.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {providerIds.length > 0 && (
            <div className="remote-ws__creator-field">
              <span className="remote-ws__creator-label">
                {t('newThreadProviderLabel')}
              </span>
              <div className="remote-ws__chip-row">
                {providerIds.map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => setCreatorProvider((prev) => (prev === pid ? '' : pid))}
                    data-testid={`creator-provider-${pid}`}
                    className={creatorProvider === pid ? 'remote-ws__chip-btn is-active' : 'remote-ws__chip-btn'}
                  >
                    {pid}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="remote-ws__creator-actions">
            <button
              type="button"
              onClick={() => onSetCreatorOpen(false)}
              className="remote-ws__btn remote-ws__btn--sm"
            >
              {t('newThreadCancel')}
            </button>
            <button
              type="submit"
              disabled={creatingThread || (creatorKind === 'agent' && !creatorAgentId)}
              data-testid="creator-submit-btn"
              className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--primary"
            >
              {t('newThreadCreateSubmit')}
            </button>
          </div>
        </form>
      )}

      <div
        data-testid="remote-threads-list"
        className="remote-ws__threads scroll-quiet"
      >
        <div className="remote-ws__eyebrow remote-ws__threads-label">
          {t('threadsListTitle')}
        </div>

        {threads.length === 0 ? (
          <div className="remote-ws__threads-empty">
            {t('threadsEmpty')}
          </div>
        ) : (
          threads.map((thread) => {
            const selected = selectedThreadId === thread.id;
            const live = isThreadSummaryLive(thread, liveRuns);
            const hasApproval =
              Boolean(thread.pendingApproval) ||
              pendingApprovals.some((entry) => entry.threadId === thread.id);
            const filesCount = getThreadChangedFilesCount(thread);

            return (
              <button
                key={thread.id}
                type="button"
                onClick={() => {
                  onThreadOpened();
                  void onSelectThread(thread.id);
                }}
                data-testid={`remote-thread-row-${thread.id}`}
                aria-current={selected ? 'true' : undefined}
                className={selected ? 'remote-ws__thread-row is-active' : 'remote-ws__thread-row'}
              >
                <div className="remote-ws__thread-row-top">
                  <span className="remote-ws__thread-row-title">
                    {thread.title || thread.id}
                  </span>
                  {hasApproval && (
                    <span
                      title={t('threadApprovalDotTitle')}
                      aria-label={t('threadApprovalDotTitle')}
                      data-testid={`thread-approval-badge-${thread.id}`}
                      className="remote-ws__approval-dot"
                    />
                  )}
                </div>
                <div className="remote-ws__thread-row-meta">
                  {live && (
                    <span className="remote-ws__live-badge remote-ws__live-badge--compact">
                      <span
                        aria-hidden="true"
                        data-status="connected"
                        className="remote-ws__status-dot remote-ws__status-dot--sm"
                      />
                      {t('threadLiveBadge')}
                    </span>
                  )}
                  {thread.provider && <span className="remote-ws__truncate">{thread.provider}</span>}
                  {filesCount > 0 && (
                    <span className="remote-ws__files-badge">
                      {t('threadChangedFilesBadge', { count: filesCount })}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
