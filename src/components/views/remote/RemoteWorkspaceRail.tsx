import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  FolderOpen,
  Layers,
  MessageSquare,
  Plus,
  X,
} from 'lucide-react';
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
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import {
  extractProviderModelOptions,
  getThreadChangedFilesCount,
  isThreadSummaryLive,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export interface RemoteWorkspaceRailProps {
  workspaces: RemoteWorkspaceInfo[];
  agents: RemoteAgentInfo[];
  providerIds: string[];
  providerModels?: Record<string, unknown[]>;
  selectedWorkspaceId: string;
  threadFilter: RemoteThreadFilter;
  threads: RemoteThreadSummary[];
  selectedThreadId: string | null;
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  creatorOpen: boolean;
  initialCreatorWorkspaceId?: string;
  onSetCreatorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onSelectWorkspace: (id: string) => Promise<void>;
  onSetThreadFilter: (filter: RemoteThreadFilter) => Promise<void>;
  onSelectThread: (threadId: string) => Promise<void>;
  onCreateThread: (input: CreateRemoteThreadInput) => Promise<RemoteThreadDetail | null>;
  onCloneWorkspace?: (params: {
    gitUrl: string;
    directoryName?: string;
    branch?: string;
  }) => Promise<Record<string, unknown> | null>;
  onThreadOpened: () => void;
  t: TranslateFn;
}

export const RemoteWorkspaceRail: React.FC<RemoteWorkspaceRailProps> = ({
  workspaces,
  agents,
  providerIds,
  providerModels,
  selectedWorkspaceId,
  threadFilter,
  threads,
  selectedThreadId,
  liveRuns,
  pendingApprovals,
  creatorOpen,
  initialCreatorWorkspaceId,
  onSetCreatorOpen,
  onSelectWorkspace,
  onSetThreadFilter,
  onSelectThread,
  onCreateThread,
  onCloneWorkspace,
  onThreadOpened,
  t,
}) => {
  const [creatorKind, setCreatorKind] = useState<'general' | 'agent'>('general');
  const [creatorWorkspaceId, setCreatorWorkspaceId] = useState<string>('');
  const [creatorAgentId, setCreatorAgentId] = useState<string>('');
  const [creatorProvider, setCreatorProvider] = useState<string>('');
  const [creatorModel, setCreatorModel] = useState<string>('');
  const [creatingThread, setCreatingThread] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneGitUrl, setCloneGitUrl] = useState('');
  const [cloneBranch, setCloneBranch] = useState('');
  const [cloningRepo, setCloningRepo] = useState(false);
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(() => new Set());

  const creatorModelOptions = useMemo(
    () => extractProviderModelOptions(providerModels, creatorProvider),
    [creatorProvider, providerModels]
  );

  useEffect(() => {
    if (!creatorOpen) return;
    setCreatorWorkspaceId((prev) => {
      if (initialCreatorWorkspaceId && workspaces.some((w) => w.id === initialCreatorWorkspaceId)) {
        return initialCreatorWorkspaceId;
      }
      if (prev && workspaces.some((w) => w.id === prev)) return prev;
      if (selectedWorkspaceId !== 'all') return selectedWorkspaceId;
      return workspaces[0]?.id ?? '';
    });
    setCreatorAgentId((prev) => {
      if (prev && agents.some((a) => a.id === prev)) return prev;
      return agents[0]?.id ?? '';
    });
  }, [agents, creatorOpen, initialCreatorWorkspaceId, selectedWorkspaceId, workspaces]);

  useEffect(() => {
    if (!creatorModel) return;
    if (!creatorModelOptions.some((m) => m.id === creatorModel)) {
      setCreatorModel('');
    }
  }, [creatorModel, creatorModelOptions]);

  const threadsByWorkspace = useMemo(() => {
    const map = new Map<string, RemoteThreadSummary[]>();
    const knownIds = new Set(workspaces.map((w) => w.id));
    const unassigned: RemoteThreadSummary[] = [];

    for (const thread of threads) {
      const wsId = thread.workspaceId?.trim();
      if (wsId && knownIds.has(wsId)) {
        const list = map.get(wsId) ?? [];
        list.push(thread);
        map.set(wsId, list);
      } else {
        unassigned.push(thread);
      }
    }
    return { map, unassigned };
  }, [threads, workspaces]);

  const toggleWorkspaceExpanded = (workspaceId: string) => {
    setCollapsedWorkspaces((prev) => {
      const next = new Set(prev);
      if (next.has(workspaceId)) {
        next.delete(workspaceId);
      } else {
        next.add(workspaceId);
      }
      return next;
    });
  };

  const handleOpenCreatorForWorkspace = (workspaceId: string) => {
    setCreatorWorkspaceId(workspaceId);
    onSetCreatorOpen(true);
  };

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
        ...(creatorModel ? { model: creatorModel } : {}),
      });
      if (created) {
        onSetCreatorOpen(false);
        onThreadOpened();
      }
    } finally {
      setCreatingThread(false);
    }
  };

  const handleCloneSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!onCloneWorkspace || cloningRepo) return;
    const trimmedUrl = cloneGitUrl.trim();
    if (!trimmedUrl) return;
    const trimmedBranch = cloneBranch.trim();
    setCloningRepo(true);
    try {
      const res = await onCloneWorkspace({
        gitUrl: trimmedUrl,
        ...(trimmedBranch ? { branch: trimmedBranch } : {}),
      });
      if (res) {
        setCloneGitUrl('');
        setCloneBranch('');
        setCloneOpen(false);
      }
    } finally {
      setCloningRepo(false);
    }
  };

  const renderThreadRow = (thread: RemoteThreadSummary, indented: boolean) => {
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
        className={`remote-ws__thread-row${indented ? ' remote-ws__thread-row--nested' : ''}${
          selected ? ' is-active' : ''
        }`}
      >
        <span className="remote-ws__thread-row-lead">
          <span className="remote-ws__thread-row-icon" aria-hidden="true">
            {live ? (
              <AgentStatusIndicator status="running" size={12} />
            ) : thread.provider ? (
              <BrandLogo engine={thread.provider} size={13} />
            ) : (
              <MessageSquare size={13} strokeWidth={1.6} />
            )}
          </span>
          <span className="remote-ws__thread-row-title">
            {thread.title || thread.id}
          </span>
        </span>

        <span className="remote-ws__thread-row-trail">
          {filesCount > 0 && (
            <span className="remote-ws__files-count">
              {t('threadChangedFilesBadge', { count: filesCount })}
            </span>
          )}
          {hasApproval && (
            <span
              title={t('threadApprovalDotTitle')}
              aria-label={t('threadApprovalDotTitle')}
              data-testid={`thread-approval-badge-${thread.id}`}
              className="remote-ws__approval-dot"
            />
          )}
        </span>
      </button>
    );
  };

  return (
    <aside
      data-testid="remote-left-rail"
      className="remote-ws__rail"
    >
      <div className="remote-ws__rail-head">
        <div
          role="group"
          aria-label={t('threadsListTitle')}
          className="ui-segmented remote-ws__rail-segmented"
        >
          <button
            type="button"
            onClick={() => void onSetThreadFilter('all')}
            data-testid="thread-filter-all"
            aria-pressed={threadFilter === 'all'}
            className={
              threadFilter === 'all'
                ? 'ui-segmented__item remote-ws__rail-seg-btn is-active'
                : 'ui-segmented__item remote-ws__rail-seg-btn'
            }
          >
            {threadFilter === 'all' && <SegmentedIndicator group="remote-rail-filter" />}
            <span className="remote-ws__seg-content">{t('threadFilterAll')}</span>
          </button>
          <button
            type="button"
            onClick={() => void onSetThreadFilter('agents')}
            data-testid="thread-filter-agents"
            aria-pressed={threadFilter === 'agents'}
            className={
              threadFilter === 'agents'
                ? 'ui-segmented__item remote-ws__rail-seg-btn is-active'
                : 'ui-segmented__item remote-ws__rail-seg-btn'
            }
          >
            {threadFilter === 'agents' && <SegmentedIndicator group="remote-rail-filter" />}
            <span className="remote-ws__seg-content">
              <Bot size={12} strokeWidth={1.6} aria-hidden="true" />
              <span>{t('threadFilterAgents')}</span>
            </span>
          </button>
        </div>

        <div className="remote-ws__rail-head-actions">
          {onCloneWorkspace && (
            <button
              type="button"
              onClick={() => setCloneOpen((prev) => !prev)}
              data-testid="remote-clone-toggle-btn"
              aria-expanded={cloneOpen}
              aria-label={t('cloneOnNodeButton')}
              title={t('cloneOnNodeButton')}
              className={
                cloneOpen
                  ? 'remote-ws__chrome-btn remote-ws__chrome-btn--icon is-active'
                  : 'remote-ws__chrome-btn remote-ws__chrome-btn--icon'
              }
            >
              <FolderGit2 size={14} strokeWidth={1.6} aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={() => onSetCreatorOpen((prev) => !prev)}
            data-testid="remote-new-thread-btn"
            aria-expanded={creatorOpen}
            aria-label={t('newThreadButton')}
            title={t('newThreadButton')}
            className="remote-ws__rail-new-btn"
          >
            <Plus size={14} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      </div>

      {cloneOpen && onCloneWorkspace && (
        <form
          onSubmit={(e) => void handleCloneSubmit(e)}
          data-testid="remote-clone-panel"
          className="remote-ws__creator"
        >
          <div className="remote-ws__creator-head">
            <span className="remote-ws__creator-title">{t('cloneOnNodeTitle')}</span>
            <button
              type="button"
              onClick={() => setCloneOpen(false)}
              className="remote-ws__chrome-btn remote-ws__chrome-btn--icon"
              aria-label={t('newThreadCancel')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          <p className="remote-ws__clone-hint">{t('cloneOnNodeHint')}</p>

          <label className="remote-ws__creator-field">
            <span className="remote-ws__creator-label">{t('cloneGitUrlLabel')}</span>
            <input
              type="text"
              value={cloneGitUrl}
              disabled={cloningRepo}
              onChange={(e) => setCloneGitUrl(e.target.value)}
              placeholder={t('cloneGitUrlPlaceholder')}
              data-testid="remote-clone-url-input"
              className="remote-ws__rail-input"
            />
          </label>

          <label className="remote-ws__creator-field">
            <span className="remote-ws__creator-label">{t('cloneBranchLabel')}</span>
            <input
              type="text"
              value={cloneBranch}
              disabled={cloningRepo}
              onChange={(e) => setCloneBranch(e.target.value)}
              placeholder={t('cloneBranchPlaceholder')}
              data-testid="remote-clone-branch-input"
              className="remote-ws__rail-input"
            />
          </label>

          <div className="remote-ws__creator-actions">
            <button
              type="button"
              disabled={cloningRepo}
              onClick={() => setCloneOpen(false)}
              className="remote-ws__chrome-btn"
            >
              {t('newThreadCancel')}
            </button>
            <button
              type="submit"
              disabled={cloningRepo || !cloneGitUrl.trim()}
              data-testid="remote-clone-submit-btn"
              className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--primary"
            >
              {cloningRepo ? t('cloneSubmitting') : t('cloneSubmit')}
            </button>
          </div>
        </form>
      )}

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
              className="remote-ws__chrome-btn remote-ws__chrome-btn--icon"
              aria-label={t('newThreadCancel')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          {workspaces.length > 0 && (
            <div className="remote-ws__creator-field">
              <span className="remote-ws__creator-label">
                {t('newThreadWorkspaceLabel')}
              </span>
              <div className="remote-ws__option-row">
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => setCreatorWorkspaceId(ws.id)}
                    data-testid={`creator-workspace-${ws.id}`}
                    aria-pressed={creatorWorkspaceId === ws.id}
                    className={
                      creatorWorkspaceId === ws.id
                        ? 'remote-ws__option-btn is-active'
                        : 'remote-ws__option-btn'
                    }
                  >
                    <span className="remote-ws__truncate">{ws.displayName || ws.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="remote-ws__option-row">
            <button
              type="button"
              onClick={() => setCreatorKind('general')}
              data-testid="creator-kind-general"
              aria-pressed={creatorKind === 'general'}
              className={
                creatorKind === 'general'
                  ? 'remote-ws__option-btn is-active'
                  : 'remote-ws__option-btn'
              }
            >
              {t('newThreadKindGeneral')}
            </button>
            <button
              type="button"
              onClick={() => setCreatorKind('agent')}
              data-testid="creator-kind-agent"
              aria-pressed={creatorKind === 'agent'}
              className={
                creatorKind === 'agent'
                  ? 'remote-ws__option-btn is-active'
                  : 'remote-ws__option-btn'
              }
            >
              {t('newThreadKindAgent')}
            </button>
          </div>

          {creatorKind === 'agent' && agents.length > 0 && (
            <div className="remote-ws__creator-field">
              <span className="remote-ws__creator-label">
                {t('newThreadAgentLabel')}
              </span>
              <div className="remote-ws__option-row">
                {agents.map((ag) => (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => setCreatorAgentId(ag.id)}
                    data-testid={`creator-agent-${ag.id}`}
                    aria-pressed={creatorAgentId === ag.id}
                    className={
                      creatorAgentId === ag.id
                        ? 'remote-ws__option-btn is-active'
                        : 'remote-ws__option-btn'
                    }
                  >
                    <span className="remote-ws__truncate">{ag.name}</span>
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
              <div className="remote-ws__option-row">
                {providerIds.map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => {
                      setCreatorProvider((prev) => (prev === pid ? '' : pid));
                      setCreatorModel('');
                    }}
                    data-testid={`creator-provider-${pid}`}
                    aria-pressed={creatorProvider === pid}
                    className={
                      creatorProvider === pid
                        ? 'remote-ws__option-btn is-active'
                        : 'remote-ws__option-btn'
                    }
                  >
                    <BrandLogo engine={pid} size={12} />
                    <span>{pid}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {creatorProvider && creatorModelOptions.length > 0 && (
            <div className="remote-ws__creator-field">
              <span className="remote-ws__creator-label">
                {t('newThreadModelLabel')}
              </span>
              <div className="remote-ws__option-row">
                {creatorModelOptions.map((model) => (
                  <button
                    key={model.id}
                    type="button"
                    onClick={() =>
                      setCreatorModel((prev) => (prev === model.id ? '' : model.id))
                    }
                    data-testid={`creator-model-${model.id}`}
                    aria-pressed={creatorModel === model.id}
                    className={
                      creatorModel === model.id
                        ? 'remote-ws__option-btn is-active'
                        : 'remote-ws__option-btn'
                    }
                  >
                    <span className="remote-ws__truncate">{model.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="remote-ws__creator-actions">
            <button
              type="button"
              onClick={() => onSetCreatorOpen(false)}
              className="remote-ws__chrome-btn"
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
        className="remote-ws__rail-tree scroll-quiet"
      >
        {workspaces.length > 1 && (
          <button
            type="button"
            onClick={() => void onSelectWorkspace('all')}
            data-testid="workspace-filter-all"
            aria-pressed={selectedWorkspaceId === 'all'}
            className={
              selectedWorkspaceId === 'all'
                ? 'remote-ws__ws-all-row is-active'
                : 'remote-ws__ws-all-row'
            }
          >
            <Layers size={13} strokeWidth={1.6} aria-hidden="true" />
            <span className="remote-ws__truncate">{t('allWorkspacesLabel')}</span>
            {selectedWorkspaceId === 'all' && (
              <span className="remote-ws__rail-count">{threads.length}</span>
            )}
          </button>
        )}

        {workspaces.length === 0 ? (
          <div className="remote-ws__rail-flat-group">
            <div className="remote-ws__section-label">{t('threadsListTitle')}</div>
            {threads.length === 0 ? (
              <div className="remote-ws__threads-empty">{t('threadsEmpty')}</div>
            ) : (
              threads.map((thread) => renderThreadRow(thread, false))
            )}
          </div>
        ) : (
          <div className="remote-ws__ws-groups">
            {workspaces.map((ws) => {
              const isSelectedWs = selectedWorkspaceId === ws.id;
              const isAllMode = selectedWorkspaceId === 'all';
              const wsThreads = threadsByWorkspace.map.get(ws.id) ?? [];
              const showChildren = (isSelectedWs || isAllMode) && !collapsedWorkspaces.has(ws.id);
              const label = ws.displayName || ws.name;

              return (
                <div key={ws.id} className="remote-ws__ws-group">
                  <div
                    className={
                      isSelectedWs
                        ? 'remote-ws__ws-row is-active'
                        : 'remote-ws__ws-row'
                    }
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (!isSelectedWs && !isAllMode) {
                          setCollapsedWorkspaces((prev) => {
                            if (!prev.has(ws.id)) return prev;
                            const next = new Set(prev);
                            next.delete(ws.id);
                            return next;
                          });
                          void onSelectWorkspace(ws.id);
                          return;
                        }
                        toggleWorkspaceExpanded(ws.id);
                      }}
                      aria-expanded={showChildren}
                      aria-label={label}
                      data-testid={`workspace-chevron-${ws.id}`}
                      className="remote-ws__ws-chevron-btn"
                    >
                      {showChildren ? (
                        <ChevronDown size={12} strokeWidth={1.6} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={12} strokeWidth={1.6} aria-hidden="true" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (collapsedWorkspaces.has(ws.id)) {
                          toggleWorkspaceExpanded(ws.id);
                        }
                        void onSelectWorkspace(ws.id);
                      }}
                      data-testid={`workspace-filter-${ws.id}`}
                      aria-pressed={isSelectedWs}
                      className="remote-ws__ws-select-btn"
                    >
                      {showChildren ? (
                        <FolderOpen size={13} strokeWidth={1.6} aria-hidden="true" className="remote-ws__ws-folder-icon" />
                      ) : (
                        <Folder size={13} strokeWidth={1.6} aria-hidden="true" className="remote-ws__ws-folder-icon" />
                      )}
                      <span className="remote-ws__truncate">{label}</span>
                      {(isSelectedWs || isAllMode) && wsThreads.length > 0 && (
                        <span className="remote-ws__rail-count">{wsThreads.length}</span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleOpenCreatorForWorkspace(ws.id)}
                      title={t('newThreadInWorkspace', { name: label })}
                      aria-label={t('newThreadInWorkspace', { name: label })}
                      data-testid={`workspace-new-thread-${ws.id}`}
                      className="remote-ws__ws-add-btn"
                    >
                      <Plus size={12} strokeWidth={1.8} aria-hidden="true" />
                    </button>
                  </div>

                  {showChildren && (
                    <div className="remote-ws__ws-children">
                      {wsThreads.length === 0 ? (
                        isSelectedWs ? (
                          <div className="remote-ws__threads-empty remote-ws__threads-empty--nested">
                            {t('threadsEmpty')}
                          </div>
                        ) : null
                      ) : (
                        wsThreads.map((thread) => renderThreadRow(thread, true))
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {threadsByWorkspace.unassigned.length > 0 && (
              <div className="remote-ws__rail-flat-group">
                <div className="remote-ws__section-label">{t('threadsListTitle')}</div>
                {threadsByWorkspace.unassigned.map((thread) => renderThreadRow(thread, false))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
