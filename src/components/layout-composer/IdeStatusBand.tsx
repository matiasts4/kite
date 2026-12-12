import React, { useMemo } from 'react';
import { Activity, AlertTriangle, FileDiff, Folder, GitBranch, LayoutGrid } from 'lucide-react';
import { openPanelInRegion } from '../../lib/panels/panelCommands';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { buildLiveAgentCards, openLayoutsSettings, type LayoutBandBaseProps } from './layoutComposerTypes';

export const IdeStatusBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  workMode,
}) => {
  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, selectedWorkspaceId]
  );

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

  return (
    <footer
      aria-label="Workbench status bar"
      className="lsc-ide-status"
      data-testid="layout-band-ide-status"
    >
      <div className="lsc-ide-status__left">
        <span className="lsc-ide-status__item lsc-ide-status__item--brand">
          <GitBranch size={11} aria-hidden="true" />
          <span>{gitSlice.branch || 'main'}</span>
        </span>
        <button
          className="lsc-ide-status__btn"
          onClick={() => openPanelInRegion('diffs', 'right-dock', { source: 'ide-status' })}
          type="button"
        >
          <FileDiff size={11} aria-hidden="true" />
          <span>{gitSlice.changedCount} changed</span>
        </button>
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
        <span className="lsc-ide-status__item">
          <Folder size={11} aria-hidden="true" />
          <span>{activeWorkspace?.displayName || 'Workspace'}</span>
        </span>
        <span className="lsc-ide-status__item">
          {workMode === 'code' ? 'Code Mode' : 'Thread Mode'}
        </span>
        <button
          className="lsc-ide-status__btn"
          data-testid="layout-open-settings-btn"
          onClick={openLayoutsSettings}
          title="Switch layout or open Layouts & Mods"
          type="button"
        >
          <LayoutGrid size={11} aria-hidden="true" />
          <span>Code Workbench</span>
        </button>
      </div>
    </footer>
  );
};
