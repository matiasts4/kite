import React, { useMemo } from 'react';
import {
  Activity,
  AlertTriangle,
  Code2,
  FileDiff,
  Folder,
  GitBranch,
  GitFork,
  LayoutGrid,
  Radio,
} from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import {
  buildLiveAgentCards,
  openLayoutsSettings,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';

export const CODE_STUDIO_ACTIVE_SURFACE_KEY = 'code-studio.active-surface';
export type CodeStudioSurfaceId = 'code-studio-files' | 'code-studio-diffs';

export const IdeStatusBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
}) => {
  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');
  const portsSlice = useModHostSlice('ports');

  const [activeSurface, setActiveSurface] = useExtensionSharedState<CodeStudioSurfaceId>(
    CODE_STUDIO_ACTIVE_SURFACE_KEY,
    'code-studio-files'
  );

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, selectedWorkspaceId]
  );

  const worktreeCount = gitSlice.worktrees?.length ?? 0;

  const activePorts = useMemo(() => {
    if (!portsSlice || portsSlice.length === 0) return [];
    if (!selectedWorkspaceId) return portsSlice;
    const scoped = portsSlice.filter(
      (p) => !p.workspaceId || p.workspaceId === selectedWorkspaceId
    );
    return scoped.length > 0 ? scoped : portsSlice;
  }, [portsSlice, selectedWorkspaceId]);

  const portsLabel = useMemo(() => {
    if (activePorts.length === 0) return null;
    if (activePorts.length === 1) return `:${activePorts[0].port}`;
    return `:${activePorts[0].port} +${activePorts.length - 1}`;
  }, [activePorts]);

  const counts = useMemo(() => {
    const cards = buildLiveAgentCards({
      workspaces,
      threads,
      agents,
      selectedWorkspaceId,
      liveAsks,
      liveAgents,
      liveThreads,
      gitWorkspaceId: gitSlice.workspaceId,
      gitChangedCount: gitSlice.changedCount,
    });
    let running = 0;
    let needsYou = 0;
    for (const c of cards) {
      if (c.lane === 'needs-you') needsYou += 1;
      else if (c.lane === 'working') running += 1;
    }
    return { running, needsYou };
  }, [
    workspaces,
    threads,
    agents,
    selectedWorkspaceId,
    liveAsks,
    liveAgents,
    liveThreads,
    gitSlice.workspaceId,
    gitSlice.changedCount,
  ]);

  const isReviewActive = activeSurface === 'code-studio-diffs';

  return (
    <footer
      aria-label="Code Studio status bar"
      className="lsc-ide-status"
      data-testid="layout-band-ide-status"
    >
      <div className="lsc-ide-status__left">
        <span className="lsc-ide-status__item lsc-ide-status__item--brand" title="Active Git branch">
          <GitBranch size={11} aria-hidden="true" />
          <span>{gitSlice.branch || 'main'}</span>
        </span>

        {worktreeCount > 1 && (
          <span
            className="lsc-ide-status__item"
            title={`${worktreeCount} Git worktrees`}
            data-testid="ide-status-worktrees"
          >
            <GitFork size={11} aria-hidden="true" />
            <span>{worktreeCount} worktrees</span>
          </span>
        )}

        <button
          className="lsc-ide-status__btn"
          onClick={() => setActiveSurface('code-studio-diffs')}
          title="Switch to Review diffs"
          type="button"
        >
          <FileDiff size={11} aria-hidden="true" />
          <span>{gitSlice.changedCount} changed</span>
        </button>

        {portsLabel && (
          <span
            className="lsc-ide-status__item"
            title={activePorts.map((p) => p.url || `:${p.port}`).join(', ')}
            data-testid="ide-status-ports"
          >
            <Radio size={11} aria-hidden="true" />
            <span>{portsLabel}</span>
          </span>
        )}

        <span className="lsc-ide-status__item">
          <Activity size={11} aria-hidden="true" />
          <span>{counts.running} working</span>
        </span>

        {counts.needsYou > 0 && (
          <span className="lsc-ide-status__item lsc-ide-status__item--warn">
            <AlertTriangle size={11} aria-hidden="true" />
            <span>{counts.needsYou} needs you</span>
          </span>
        )}
      </div>

      <div className="lsc-ide-status__right">
        <div
          role="group"
          aria-label="Code Studio surface switch"
          data-testid="code-studio-surface-toggle"
          className="lsc-ide-status__left"
        >
          <button
            type="button"
            className={`lsc-ide-status__btn${!isReviewActive ? ' lsc-ide-status__item--brand' : ''}`}
            aria-pressed={!isReviewActive}
            data-testid="code-studio-toggle-code"
            onClick={() => setActiveSurface('code-studio-files')}
          >
            <Code2 size={11} aria-hidden="true" />
            <span>Code</span>
          </button>
          <button
            type="button"
            className={`lsc-ide-status__btn${isReviewActive ? ' lsc-ide-status__item--brand' : ''}`}
            aria-pressed={isReviewActive}
            data-testid="code-studio-toggle-review"
            onClick={() => setActiveSurface('code-studio-diffs')}
          >
            <FileDiff size={11} aria-hidden="true" />
            <span>Review</span>
          </button>
        </div>

        <span className="lsc-ide-status__item">
          <Folder size={11} aria-hidden="true" />
          <span>{activeWorkspace?.displayName || 'Workspace'}</span>
        </span>

        <button
          className="lsc-ide-status__btn"
          data-testid="layout-open-settings-btn"
          onClick={openLayoutsSettings}
          title="Switch layout or open Layouts & Mods"
          type="button"
        >
          <LayoutGrid size={11} aria-hidden="true" />
          <span>Code Studio</span>
        </button>
      </div>
    </footer>
  );
};
