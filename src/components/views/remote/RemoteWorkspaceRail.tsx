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
      className="w-full sm:w-64 lg:w-72 shrink-0 border-b sm:border-b-0 sm:border-r border-[var(--separator)] flex flex-col min-h-0 bg-[var(--pane)]"
    >
      <div className="p-3 border-b border-[var(--separator)] flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            {t('workspacesRailTitle')}
          </span>
          <button
            type="button"
            onClick={() => onSetCreatorOpen((prev) => !prev)}
            data-testid="remote-new-thread-btn"
            className="h-[var(--vl-control-md)] px-3 rounded-control bg-[var(--accent)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer flex-none"
          >
            <Plus size={13} aria-hidden="true" />
            <span>{t('newThreadButton')}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void onSelectWorkspace('all')}
            data-testid="workspace-filter-all"
            aria-pressed={selectedWorkspaceId === 'all'}
            className={`h-[var(--vl-control-sm)] px-2.5 rounded-control border text-[11px] font-medium cursor-pointer ${
              selectedWorkspaceId === 'all'
                ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
            }`}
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
                className={`h-[var(--vl-control-sm)] px-2.5 rounded-control border text-[11px] font-medium truncate max-w-[140px] cursor-pointer ${
                  selected
                    ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                    : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
                }`}
              >
                {ws.displayName || ws.name}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void onSetThreadFilter('all')}
            data-testid="thread-filter-all"
            aria-pressed={threadFilter === 'all'}
            className={`h-[var(--vl-control-sm)] px-2.5 rounded-control border text-[11px] font-medium cursor-pointer ${
              threadFilter === 'all'
                ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
            }`}
          >
            {t('threadFilterAll')}
          </button>
          <button
            type="button"
            onClick={() => void onSetThreadFilter('agents')}
            data-testid="thread-filter-agents"
            aria-pressed={threadFilter === 'agents'}
            className={`h-[var(--vl-control-sm)] px-2.5 rounded-control border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
              threadFilter === 'agents'
                ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
            }`}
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
          className="p-3 border-b border-[var(--separator)] bg-[var(--block-fill)] flex flex-col gap-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {t('newThreadTitle')}
            </span>
            <button
              type="button"
              onClick={() => onSetCreatorOpen(false)}
              className="h-[var(--vl-control-sm)] w-[var(--vl-control-sm)] rounded-control inline-flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--hover-fill)] cursor-pointer"
              aria-label={t('newThreadCancel')}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>

          {workspaces.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-secondary)]">
                {t('newThreadWorkspaceLabel')}
              </span>
              <div className="flex flex-wrap gap-1">
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => setCreatorWorkspaceId(ws.id)}
                    data-testid={`creator-workspace-${ws.id}`}
                    className={`h-[var(--vl-control-sm)] px-2 rounded-control border text-[11px] font-medium truncate max-w-[120px] cursor-pointer ${
                      creatorWorkspaceId === ws.id
                        ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                        : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
                    }`}
                  >
                    {ws.displayName || ws.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCreatorKind('general')}
              data-testid="creator-kind-general"
              className={`h-[var(--vl-control-sm)] px-2.5 rounded-control border text-[11px] font-medium cursor-pointer ${
                creatorKind === 'general'
                  ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                  : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
              }`}
            >
              {t('newThreadKindGeneral')}
            </button>
            <button
              type="button"
              onClick={() => setCreatorKind('agent')}
              data-testid="creator-kind-agent"
              className={`h-[var(--vl-control-sm)] px-2.5 rounded-control border text-[11px] font-medium cursor-pointer ${
                creatorKind === 'agent'
                  ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                  : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
              }`}
            >
              {t('newThreadKindAgent')}
            </button>
          </div>

          {creatorKind === 'agent' && agents.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-secondary)]">
                {t('newThreadAgentLabel')}
              </span>
              <div className="flex flex-wrap gap-1">
                {agents.map((ag) => (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => setCreatorAgentId(ag.id)}
                    data-testid={`creator-agent-${ag.id}`}
                    className={`h-[var(--vl-control-sm)] px-2 rounded-control border text-[11px] font-medium truncate max-w-[130px] cursor-pointer ${
                      creatorAgentId === ag.id
                        ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                        : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
                    }`}
                  >
                    {ag.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {providerIds.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-secondary)]">
                {t('newThreadProviderLabel')}
              </span>
              <div className="flex flex-wrap gap-1">
                {providerIds.map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => setCreatorProvider((prev) => (prev === pid ? '' : pid))}
                    data-testid={`creator-provider-${pid}`}
                    className={`h-[var(--vl-control-sm)] px-2 rounded-control border text-[11px] font-medium cursor-pointer ${
                      creatorProvider === pid
                        ? 'border-[var(--accent)]/50 bg-[var(--selected-fill)] text-[var(--text-primary)]'
                        : 'border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-secondary)] hover:bg-[var(--hover-fill)]'
                    }`}
                  >
                    {pid}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => onSetCreatorOpen(false)}
              className="h-[var(--vl-control-sm)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--hover-fill)] cursor-pointer"
            >
              {t('newThreadCancel')}
            </button>
            <button
              type="submit"
              disabled={creatingThread || (creatorKind === 'agent' && !creatorAgentId)}
              data-testid="creator-submit-btn"
              className="h-[var(--vl-control-sm)] px-3 rounded-control bg-[var(--accent)] text-white text-[11px] font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {t('newThreadCreateSubmit')}
            </button>
          </div>
        </form>
      )}

      <div
        data-testid="remote-threads-list"
        className="flex-1 min-h-0 overflow-y-auto scroll-quiet p-2 flex flex-col gap-1"
      >
        <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          {t('threadsListTitle')}
        </div>

        {threads.length === 0 ? (
          <div className="px-2 py-4 text-xs text-[var(--text-secondary)]">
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
                className={`w-full min-w-0 rounded-control px-2.5 py-2 text-left flex flex-col gap-1 border cursor-pointer ${
                  selected
                    ? 'border-[var(--accent)]/45 bg-[var(--selected-fill)]'
                    : 'border-transparent hover:bg-[var(--hover-fill)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5 min-w-0">
                  <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                    {thread.title || thread.id}
                  </span>
                  {hasApproval && (
                    <span
                      title={t('threadApprovalDotTitle')}
                      aria-label={t('threadApprovalDotTitle')}
                      data-testid={`thread-approval-badge-${thread.id}`}
                      className="w-2 h-2 rounded-full bg-amber-500 flex-none"
                    />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                  {live && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-emerald-500/15 text-emerald-400 font-semibold">
                      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      {t('threadLiveBadge')}
                    </span>
                  )}
                  {thread.provider && <span className="truncate">{thread.provider}</span>}
                  {filesCount > 0 && (
                    <span className="ml-auto px-1.5 py-0.5 rounded-xs bg-[var(--chip-fill)] tabular-nums">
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
