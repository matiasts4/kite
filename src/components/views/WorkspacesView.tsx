import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  FolderGitIcon as FolderGit2,
  FolderPlusIcon as FolderPlus,
  CopyIcon as Copy,
  PinIcon as Pin,
  TrashIcon as Trash2,
  CheckIcon as Check,
  SearchIcon as Search,
  GitBranchIcon as GitBranch,
  EditIcon as Edit2,
  CloseIcon as X,
  RefreshIcon as RefreshCw,
  FolderIcon as Folder,
} from '../code/codeIcons';
import type { Workspace } from '../../types';
import { invokeCommand } from '../../lib/ipc';
import { translate, useMessages } from '../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../lib/i18n/messages/ticketsPromptsWorkspaces';
import './workspaces.css';

export interface WorktreeLane {
  id: string;
  slug: string;
  branch: string;
  workspaceId: string | null;
  status: 'ready' | 'recoveryRequired' | 'missing' | 'locked' | 'changed';
}

export interface WorktreeResponse {
  schemaVersion: number;
  lanes: WorktreeLane[];
  externalCount: number;
}

export interface WorktreeManagerProps {
  workspaceId: string;
  workspaceName?: string;
  onClose: () => void;
  onChanged?: () => Promise<void> | void;
}

export const WorktreeManager: React.FC<WorktreeManagerProps> = ({
  workspaceId,
  workspaceName,
  onClose,
  onChanged,
}) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [data, setData] = useState<WorktreeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [laneName, setLaneName] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadLanes = useCallback(async () => {
    setError(null);
    try {
      const res = await invokeCommand<WorktreeResponse>('list_manual_worktrees', {
        schemaVersion: 1,
        workspaceId,
      });
      setData(res);
    } catch {
      setError(translate(ticketsPromptsWorkspacesMessages, 'workspacesWorktreesLoadError'));
      setData({
        schemaVersion: 1,
        lanes: [
          {
            id: `${workspaceId}-main`,
            slug: 'main',
            branch: 'main',
            workspaceId,
            status: 'ready',
          },
        ],
        externalCount: 0,
      });
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadLanes();
  }, [loadLanes]);

  const handleCreateLane = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = laneName.trim();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(slug)) return;

    setBusy(true);
    setError(null);
    try {
      const res = await invokeCommand<WorktreeResponse>('create_manual_worktree', {
        schemaVersion: 1,
        workspaceId,
        slug,
      });
      setData(res);
      setLaneName('');
      if (onChanged) await onChanged();
    } catch (err: unknown) {
      const message = typeof err === 'string' && err.length <= 240
        ? err
        : translate(ticketsPromptsWorkspacesMessages, 'workspacesWorktreeUpdateError');
      setError(message);
      await loadLanes();
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async (laneId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await invokeCommand<WorktreeResponse>('recover_manual_worktree', {
        schemaVersion: 1,
        workspaceId,
        laneId,
      });
      setData(res);
      if (onChanged) await onChanged();
    } catch (err: unknown) {
      const message = typeof err === 'string' && err.length <= 240
        ? err
        : translate(ticketsPromptsWorkspacesMessages, 'workspacesWorktreeRecoverError');
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (laneId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await invokeCommand<WorktreeResponse>('remove_manual_worktree', {
        schemaVersion: 1,
        workspaceId,
        laneId,
      });
      setData(res);
      setConfirmRemoveId(null);
      if (onChanged) await onChanged();
    } catch (err: unknown) {
      const message = typeof err === 'string' && err.length <= 240
        ? err
        : translate(ticketsPromptsWorkspacesMessages, 'workspacesWorktreeRemoveError');
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const isSlugValid = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(laneName);

  return (
    <div className="ui-sheet-backdrop" onClick={onClose}>
      <div
        className="ui-sheet"
        style={{ '--sheet-width': '640px' } as React.CSSProperties}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-labelledby="worktree-sheet-title"
      >
        <div className="ui-sheet__form">
          <header className="ui-sheet__heading">
            <h2 className="ui-sheet__title" id="worktree-sheet-title">
              {t('workspacesWorktreeLanesTitle')} {workspaceName ? `· ${workspaceName}` : ''}
            </h2>
          </header>

          <div className="ui-sheet__body">
            <section className="worktree-manager" aria-busy={busy}>
              <p>
                {t('workspacesWorktreeIntroBefore')} <code>one/{laneName || t('workspacesWorktreeLaneSlugDefault')}</code>.
              </p>

              <form onSubmit={handleCreateLane}>
                <label htmlFor="lane-name-input" style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)', fontWeight: 'var(--weight-medium)' }}>
                  {t('workspacesWorktreeLaneNameLabel')}
                </label>
                <div className="worktree-manager__create" style={{ marginTop: 'var(--space-1)' }}>
                  <input
                    id="lane-name-input"
                    ref={inputRef}
                    className="ui-field"
                    value={laneName}
                    maxLength={48}
                    disabled={busy || !data}
                    onChange={(e) => setLaneName(e.target.value)}
                    placeholder="my-feature"
                  />
                  <button
                    type="submit"
                    className="primary-button"
                    disabled={busy || !data || !isSlugValid}
                  >
                    {t('workspacesWorktreeCreateLane')}
                  </button>
                </div>
              </form>

              <p className="worktree-manager__note">
                {t('workspacesWorktreeNote')}
              </p>

              {error && (
                <div role="alert" style={{ padding: 'var(--space-3)', background: 'var(--danger-fill)', border: '1px solid var(--danger-fill-hover)', borderRadius: 'var(--radius-chip)', color: 'var(--danger-ink)', fontSize: 'var(--text-caption)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>{error}</span>
                  <button
                    disabled={busy}
                    onClick={() => void loadLanes()}
                    className="secondary-button"
                    style={{ marginLeft: 'var(--space-2)' }}
                  >
                    {t('commonRetry')}
                  </button>
                </div>
              )}

              {!data && !error && <p role="status">{t('workspacesWorktreeLoading')}</p>}

              {data?.lanes.length === 0 && <p>{t('workspacesWorktreeEmpty')}</p>}

              {data?.lanes.map((lane) => (
                <article className="worktree-manager__lane" key={lane.id}>
                  <div>
                    <strong>{lane.slug}</strong>
                    <code>{lane.branch}</code>
                    <span>
                      {lane.status === 'ready'
                        ? t('workspacesLaneStatusReady')
                        : lane.status === 'recoveryRequired'
                        ? t('workspacesLaneStatusRecovery')
                        : lane.status === 'missing'
                        ? t('workspacesLaneStatusMissing')
                        : lane.status === 'locked'
                        ? t('workspacesLaneStatusLocked')
                        : t('workspacesLaneStatusChanged')}
                    </span>
                  </div>
                  <div className="worktree-manager__actions">
                    {lane.status === 'recoveryRequired' && (
                      <button
                        disabled={busy}
                        onClick={() => void handleRecover(lane.id)}
                        className="secondary-button"
                      >
                        {t('workspacesWorktreeRecoverBtn')}
                      </button>
                    )}
                    {confirmRemoveId === lane.id ? (
                      <>
                        <span style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>{t('workspacesWorktreeRemoveConfirmPrompt')}</span>
                        <button
                          disabled={busy}
                          onClick={() => void handleRemove(lane.id)}
                          className="danger-button"
                        >
                          {t('workspacesWorktreeRemoveConfirmBtn')}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => setConfirmRemoveId(null)}
                          className="secondary-button"
                        >
                          {t('commonCancel')}
                        </button>
                      </>
                    ) : (
                      <button
                        disabled={busy || lane.status === 'locked' || lane.status === 'changed'}
                        onClick={() => setConfirmRemoveId(lane.id)}
                        className="secondary-button"
                      >
                        {t('workspacesWorktreeRemoveBtn')}
                      </button>
                    )}
                  </div>
                </article>
              ))}

              {data && data.externalCount > 0 && (
                <p>
                  {data.externalCount === 1
                    ? t('workspacesWorktreeExternalOne')
                    : t('workspacesWorktreeExternalMany', { count: data.externalCount })}
                </p>
              )}

              {busy && <p role="status" style={{ fontSize: 'var(--text-caption)', color: 'var(--accent)' }}>{t('workspacesWorktreeUpdating')}</p>}
            </section>
          </div>

          <footer className="ui-sheet__footer">
            <button className="secondary-button" onClick={onClose}>
              {t('commonDone')}
            </button>
          </footer>
        </div>
      </div>
    </div>
  );
};

export interface WorkspacePaneProps {
  workspace: Workspace;
  onCopyPath: (id: string) => Promise<void>;
  onTogglePin: (id: string, currentPinned: boolean) => Promise<void>;
  onStartRename: (w: Workspace) => void;
  onRemove: (id: string) => Promise<void>;
  onOpenWorktrees: (id: string) => void;
  onReveal: (id: string) => Promise<void>;
  onMove: (id: string, toIndex: number) => Promise<void>;
  index: number;
  count: number;
  copiedId: string | null;
}

export const WorkspacePane: React.FC<WorkspacePaneProps> = ({
  workspace,
  onCopyPath,
  onTogglePin,
  onStartRename,
  onRemove,
  onOpenWorktrees,
  onReveal,
  onMove,
  index,
  count,
  copiedId,
}) => {
  const { locale, t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [lanes, setLanes] = useState<WorktreeLane[]>([]);
  const [loadingLanes, setLoadingLanes] = useState<boolean>(false);

  const loadPreviewLanes = useCallback(async () => {
    setLoadingLanes(true);
    try {
      const res = await invokeCommand<WorktreeResponse>('list_manual_worktrees', {
        schemaVersion: 1,
        workspaceId: workspace.id,
      });
      setLanes(res.lanes || []);
    } catch {
      setLanes([
        {
          id: `${workspace.id}-main`,
          slug: 'main',
          branch: 'main',
          workspaceId: workspace.id,
          status: 'ready',
        },
      ]);
    } finally {
      setLoadingLanes(false);
    }
  }, [workspace.id]);

  useEffect(() => {
    void loadPreviewLanes();
  }, [loadPreviewLanes]);

  return (
    <section aria-label={t('workspacesPaneAria', { name: workspace.displayName })} className="workspace-pane-canvas">
      <div className="code-pane-panel">
        <header className="code-pane-header">
          <div className="code-pane-identity">
            <FolderGit2 size={14} style={{ color: 'var(--accent)' }} />
            <span className="code-pane-identity__name" title={workspace.displayName}>
              {workspace.displayName}
            </span>
            <span
              className="code-pane-identity__dot"
              data-status={workspace.available ? 'ready' : 'idle'}
              title={workspace.available ? t('workspacesAvailable') : t('workspacesUnavailable')}
            />
          </div>

          <div className="code-pane-meta" data-kind="context">
            ID: {workspace.id.slice(0, 8)}…
          </div>

          <div className="code-pane-actions">
            <button
              onClick={() => void onTogglePin(workspace.id, workspace.pinned)}
              title={workspace.pinned ? t('workspacesUnpin') : t('workspacesPin')}
              style={workspace.pinned ? { color: 'var(--brand-amber)' } : undefined}
            >
              <Pin size={12} className={workspace.pinned ? 'fill-current' : ''} />
            </button>
            <button
              onClick={() => onStartRename(workspace)}
              title={t('workspacesRenameWorkspaceTitle')}
            >
              <Edit2 size={12} />
            </button>
            <button
              onClick={() => void onCopyPath(workspace.id)}
              title={t('workspacesCopyPathTitle')}
            >
              {copiedId === workspace.id ? <Check size={12} style={{ color: 'var(--status-running)' }} /> : <Copy size={12} />}
            </button>
            <button
              onClick={() => onOpenWorktrees(workspace.id)}
              title={t('workspacesManageWorktreesTitle')}
            >
              <GitBranch size={12} />
            </button>
            <button
              onClick={() => void onRemove(workspace.id)}
              title={t('workspacesRemoveFromListTitle')}
              className="action-icon-btn action-icon-btn--danger"
            >
              <Trash2 size={12} />
            </button>
          </div>
        </header>

        <div className="code-pane-body">
          <div className="workspace-launcher">
            <div className="workspace-launcher__header">
              <span className="workspace-pill">
                <Folder size={12} />
                <span>{workspace.displayName}</span>
              </span>
              <span className="workspace-launcher__path">
                {workspace.available ? t('workspacesConnectedToEngine') : t('workspacesUnavailableOnDisk')}
              </span>
            </div>

            <div className="workspace-launcher__scroll">
              <div className="workspace-launcher__form">
                <div className="workspace-launcher__section">
                  <div className="workspace-launcher__section-head">
                    <h2>{t('workspacesOverviewHeading')}</h2>
                    <span style={{ fontSize: 'var(--text-meta)', color: 'var(--text-secondary)' }}>
                      {workspace.pinned ? t('workspacesPinnedBadge') : t('workspacesStandardBadge')}
                    </span>
                  </div>
                  <strong>{workspace.displayName}</strong>
                  <small>
                    ID: {workspace.id}
                  </small>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-caption)', color: 'var(--text-secondary)', marginTop: 'var(--space-2)', paddingTop: 'var(--space-2)', borderTop: '1px solid var(--block-stroke)' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: workspace.available ? 'var(--status-running)' : 'var(--status-failed)' }} />
                      <span>{workspace.available ? t('workspacesAvailable') : t('workspacesUnavailable')}</span>
                    </span>
                    <span>
                      {t('workspacesLastOpened', {
                        date: new Date(workspace.lastOpenedAtUnixMs).toLocaleDateString(
                          locale === 'es' ? 'es' : 'en-US'
                        ),
                      })}
                    </span>
                  </div>
                </div>

                <div className="workspace-launcher__section">
                  <div className="workspace-launcher__section-head">
                    <h2>{t('workspacesWorktreeLanesHeading')}</h2>
                    <button
                      onClick={() => onOpenWorktrees(workspace.id)}
                      style={{ fontSize: 'var(--text-caption)', color: 'var(--accent)', display: 'inline-flex', alignItems: 'center', gap: '4px', background: 'none', border: 'none', cursor: 'pointer' }}
                    >
                      <GitBranch size={12} />
                      <span>{t('workspacesManageLanes')}</span>
                    </button>
                  </div>
                  <small>
                    {t('workspacesWorktreeLanesDesc')}
                  </small>
                  <div style={{ marginTop: 'var(--space-2)', display: 'grid', gap: 'var(--space-2)' }}>
                    {loadingLanes ? (
                      <div style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>{t('workspacesLoadingLanes')}</div>
                    ) : lanes.length === 0 ? (
                      <div style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>{t('workspacesNoLanesYet')}</div>
                    ) : (
                      lanes.map((lane) => (
                        <div
                          key={lane.id}
                          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: 'var(--space-2)', borderRadius: 'var(--radius-chip)', background: 'var(--chip-fill)', border: '1px solid var(--block-stroke)', fontSize: 'var(--text-caption)' }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                            <GitBranch size={13} style={{ color: 'var(--accent)' }} />
                            <strong style={{ color: 'var(--text-primary)' }}>{lane.slug}</strong>
                            <code style={{ fontSize: 'var(--text-badge)', color: 'var(--text-secondary)', padding: '2px 4px', borderRadius: 'var(--radius-chip)', background: 'var(--block-fill)' }}>
                              {lane.branch}
                            </code>
                          </div>
                          <span style={{ fontSize: 'var(--text-meta)', color: 'var(--text-secondary)' }}>
                            {lane.status === 'ready' ? t('workspacesLaneEnrolled') : lane.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="workspace-launcher__section">
                  <div className="workspace-launcher__section-head">
                    <h2>{t('workspacesActionsHeading')}</h2>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', marginTop: 'var(--space-1)' }}>
                    <button
                      onClick={() => void onCopyPath(workspace.id)}
                      className="secondary-button"
                    >
                      <Copy size={12} />
                      <span>{t('workspacesCopyFullPath')}</span>
                    </button>
                    <button
                      onClick={() => onOpenWorktrees(workspace.id)}
                      className="secondary-button"
                    >
                      <GitBranch size={12} />
                      <span>{t('workspacesWorktreeManager')}</span>
                    </button>
                    <button
                      onClick={() => onStartRename(workspace)}
                      className="secondary-button"
                    >
                      <Edit2 size={12} />
                      <span>{t('workspacesRename')}</span>
                    </button>
                    <button
                      onClick={() => void onReveal(workspace.id)}
                      className="secondary-button"
                      disabled={workspace.available === false}
                      title={t('workspacesRevealTitle')}
                    >
                      <Folder size={12} />
                      <span>{t('workspacesReveal')}</span>
                    </button>
                    <button
                      onClick={() => void onMove(workspace.id, index - 1)}
                      className="secondary-button"
                      disabled={index <= 0}
                      title={t('workspacesMoveUp')}
                    >
                      <span>{t('workspacesMoveUp')}</span>
                    </button>
                    <button
                      onClick={() => void onMove(workspace.id, index + 1)}
                      className="secondary-button"
                      disabled={index < 0 || index >= count - 1}
                      title={t('workspacesMoveDown')}
                    >
                      <span>{t('workspacesMoveDown')}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="workspace-launcher__footer">
              <span style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>
                {t('workspacesEnrolledAt', {
                  date: new Date(workspace.createdAtUnixMs).toLocaleDateString(
                    locale === 'es' ? 'es' : 'en-US'
                  ),
                })}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export interface WorkspacesViewProps {
  workspaces: Workspace[];
  selectedWorkspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onRefresh: () => Promise<void> | void;
}

export const WorkspacesView: React.FC<WorkspacesViewProps> = ({
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onRefresh,
}) => {
  const { locale, t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterPinned, setFilterPinned] = useState(false);
  const [activeWorktreeWorkspaceId, setActiveWorktreeWorkspaceId] = useState<string | null>(null);
  const [activeWorktreeWorkspaceName, setActiveWorktreeWorkspaceName] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  const selectedWorkspace = workspaces.find((w) => w.id === selectedWorkspaceId) || workspaces[0] || null;

  const handleAddWorkspace = async () => {
    try {
      setIsAdding(true);
      const created = await invokeCommand<Workspace | null>('add_workspace', {
        supportedSchemaVersion: 1,
      });
      if (created && created.id) {
        onSelectWorkspace(created.id);
      }
      await onRefresh();
    } catch (e) {
      console.error('Failed to add workspace:', e);
    } finally {
      setIsAdding(false);
    }
  };

  const handleCopyPath = async (id: string) => {
    try {
      const path = await invokeCommand<string>('copy_workspace_path', {
        supportedSchemaVersion: 1,
        workspaceId: id,
      });
      if (path) {
        await navigator.clipboard.writeText(path);
        setCopiedId(id);
        setCopiedPath(path);
        setTimeout(() => {
          setCopiedId(null);
          setCopiedPath(null);
        }, 2000);
      }
    } catch (e) {
      console.error('Failed to copy workspace path:', e);
    }
  };

  const handleTogglePin = async (id: string, currentPinned: boolean) => {
    try {
      await invokeCommand<Workspace[]>('set_workspace_pinned', {
        supportedSchemaVersion: 1,
        workspaceId: id,
        pinned: !currentPinned,
      });
      await onRefresh();
    } catch (e) {
      console.error('Failed to toggle pin:', e);
    }
  };

  const handleStartRename = (w: Workspace) => {
    setEditingId(w.id);
    setEditName(w.displayName);
  };

  const handleSaveRename = async (id: string) => {
    const trimmed = editName.trim();
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    try {
      await invokeCommand<Workspace[]>('rename_workspace', {
        supportedSchemaVersion: 1,
        workspaceId: id,
        name: trimmed,
      });
      setEditingId(null);
      await onRefresh();
    } catch (e) {
      console.error('Failed to rename workspace:', e);
    }
  };

  const handleRemove = async (id: string) => {
    try {
      await invokeCommand<Workspace[]>('remove_workspace_from_list', {
        supportedSchemaVersion: 1,
        workspaceId: id,
      });
      if (selectedWorkspaceId === id) {
        const remaining = workspaces.filter((w) => w.id !== id);
        if (remaining.length > 0) {
          onSelectWorkspace(remaining[0].id);
        }
      }
      await onRefresh();
    } catch (e) {
      console.error('Failed to remove workspace:', e);
    }
  };

  const handleReveal = async (id: string) => {
    try {
      await invokeCommand('reveal_workspace', {
        supportedSchemaVersion: 1,
        workspaceId: id,
      });
    } catch (e) {
      console.error('Failed to reveal workspace:', e);
    }
  };

  const handleMove = async (id: string, toIndex: number) => {
    try {
      await invokeCommand<Workspace[]>('move_workspace', {
        supportedSchemaVersion: 1,
        workspaceId: id,
        toIndex,
      });
      await onRefresh();
    } catch (e) {
      console.error('Failed to move workspace:', e);
    }
  };

  const handleOpenWorktrees = (id: string) => {
    const target = workspaces.find((w) => w.id === id);
    setActiveWorktreeWorkspaceId(id);
    setActiveWorktreeWorkspaceName(target?.displayName || t('workspacesDefaultName'));
  };

  const filteredWorkspaces = workspaces.filter((w) => {
    if (filterPinned && !w.pinned) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return w.displayName.toLowerCase().includes(q) || w.id.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div
      className="workspaces-container"
    >
      <div className="workspaces-list-panel">
        <div className="workspaces-top-bar">
          <div className="workspaces-top-bar__titles">
            <h1>{t('workspacesModuleTitle')}</h1>
            <p>{t('workspacesModuleSubtitle')}</p>
          </div>
          <button
            onClick={handleAddWorkspace}
            disabled={isAdding}
            className="primary-button"
            title={t('workspacesAddTitle')}
          >
            <FolderPlus size={14} />
            <span>{isAdding ? t('workspacesEnrolling') : t('workspacesAddWorkspace')}</span>
          </button>
        </div>

        <div className="workspaces-controls">
          <div className="workspaces-search-wrapper">
            <Search size={13} className="workspaces-search-icon" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('workspacesFilterPlaceholder')}
              className="workspaces-search-input"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                aria-label={t('workspacesClearFilterAria')}
                style={{ position: 'absolute', right: '8px', color: 'var(--text-secondary)', background: 'none', border: 'none', cursor: 'pointer' }}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div className="workspaces-filter-tabs">
            <button
              onClick={() => setFilterPinned(false)}
              className={`workspaces-filter-btn ${!filterPinned ? 'workspaces-filter-btn--active' : ''}`}
            >
              {t('workspacesFilterAll', { count: workspaces.length })}
            </button>
            <button
              onClick={() => setFilterPinned(true)}
              className={`workspaces-filter-btn ${filterPinned ? 'workspaces-filter-btn--active' : ''}`}
            >
              {t('workspacesFilterPinned', { count: workspaces.filter((w) => w.pinned).length })}
            </button>
          </div>

          <button
            onClick={() => void onRefresh()}
            className="action-icon-btn"
            title={t('workspacesRefreshTitle')}
          >
            <RefreshCw size={13} />
          </button>
        </div>

        <div className="workspaces-scroll">
          {copiedPath && (
            <div className="copied-banner">
              <Check size={14} />
              <span>{t('workspacesCopiedBanner')} <code>{copiedPath}</code></span>
            </div>
          )}

          {filteredWorkspaces.length === 0 ? (
            <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--text-secondary)' }}>
              <FolderGit2 size={32} style={{ margin: '0 auto var(--space-2)', opacity: 0.4 }} />
              <p style={{ fontSize: 'var(--text-row)', fontWeight: 'var(--weight-medium)', color: 'var(--text-primary)' }}>{t('workspacesEmptyTitle')}</p>
              <p style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {searchQuery ? t('workspacesEmptySearchHint') : t('workspacesEmptyEnrollHint')}
              </p>
            </div>
          ) : (
            <div className="workspaces-grid">
              {filteredWorkspaces.map((w) => {
                const isSelected = selectedWorkspace?.id === w.id;
                const isEditing = editingId === w.id;

                return (
                  <div
                    key={w.id}
                    onClick={() => onSelectWorkspace(w.id)}
                    className={`workspace-card ${isSelected ? 'workspace-card--selected' : ''}`}
                  >
                    <div className="workspace-card__header">
                      <div className="workspace-card__icon-box">
                        <FolderGit2 size={18} />
                      </div>

                      <div className="workspace-card__info">
                        {isEditing ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} onClick={(e) => e.stopPropagation()}>
                            <input
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleSaveRename(w.id);
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                              className="workspace-card__rename-input"
                              autoFocus
                            />
                            <button
                              onClick={() => void handleSaveRename(w.id)}
                              className="action-icon-btn"
                              style={{ color: 'var(--status-running)' }}
                              title={t('workspacesSaveNameTitle')}
                            >
                              <Check size={13} />
                            </button>
                            <button
                              onClick={() => setEditingId(null)}
                              className="action-icon-btn action-icon-btn--danger"
                              title={t('commonCancel')}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ) : (
                          <h3
                            className="workspace-card__title"
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              handleStartRename(w);
                            }}
                            title={t('workspacesDoubleClickRename')}
                          >
                            {w.displayName}
                          </h3>
                        )}
                        <div className="workspace-card__id">
                          ID: {w.id.substring(0, 10)}…
                        </div>
                      </div>

                      <div className="workspace-card__actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => void handleTogglePin(w.id, w.pinned)}
                          title={w.pinned ? t('workspacesUnpin') : t('workspacesPin')}
                          className={`action-icon-btn ${w.pinned ? 'action-icon-btn--pinned' : ''}`}
                        >
                          <Pin size={13} className={w.pinned ? 'fill-current' : ''} />
                        </button>
                        <button
                          onClick={() => handleStartRename(w)}
                          title={t('workspacesRename')}
                          className="action-icon-btn"
                        >
                          <Edit2 size={13} />
                        </button>
                        <button
                          onClick={() => void handleRemove(w.id)}
                          title={t('workspacesRemoveWorkspaceTitle')}
                          className="action-icon-btn action-icon-btn--danger"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="workspace-card__meta">
                      <span style={{ display: 'flex', alignItems: 'center' }}>
                        <span
                          className={`workspace-status-dot ${
                            w.available ? 'workspace-status-dot--available' : 'workspace-status-dot--unavailable'
                          }`}
                        />
                        <span>{w.available ? t('workspacesAvailable') : t('workspacesUnavailable')}</span>
                      </span>
                      <span>
                        {t('workspacesLastOpened', {
                          date: new Date(w.lastOpenedAtUnixMs).toLocaleDateString(
                            locale === 'es' ? 'es' : 'en-US'
                          ),
                        })}
                      </span>
                    </div>

                    <div className="workspace-card__footer" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => handleOpenWorktrees(w.id)}
                        className="worktrees-chip"
                        title={t('workspacesManageLanesTitle')}
                      >
                        <GitBranch size={11} />
                        <span>{t('workspacesWorktreesBtn')}</span>
                      </button>

                      <button
                        onClick={() => void handleCopyPath(w.id)}
                        className="secondary-button"
                        title={t('workspacesCopyPathClipboardTitle')}
                      >
                        {copiedId === w.id ? (
                          <>
                            <Check size={11} style={{ color: 'var(--status-running)' }} />
                            <span>{t('commonCopied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy size={11} />
                            <span>{t('workspacesCopyPath')}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {selectedWorkspace && (
        <div className="workspaces-preview-panel">
          <WorkspacePane
            workspace={selectedWorkspace}
            onCopyPath={handleCopyPath}
            onTogglePin={handleTogglePin}
            onStartRename={handleStartRename}
            onRemove={handleRemove}
            onOpenWorktrees={handleOpenWorktrees}
            onReveal={handleReveal}
            onMove={handleMove}
            index={workspaces.findIndex((item) => item.id === selectedWorkspace.id)}
            count={workspaces.length}
            copiedId={copiedId}
          />
        </div>
      )}

      {activeWorktreeWorkspaceId && (
        <WorktreeManager
          workspaceId={activeWorktreeWorkspaceId}
          workspaceName={activeWorktreeWorkspaceName || undefined}
          onClose={() => {
            setActiveWorktreeWorkspaceId(null);
            setActiveWorktreeWorkspaceName(null);
          }}
          onChanged={onRefresh}
        />
      )}
    </div>
  );
};

export default WorkspacesView;
