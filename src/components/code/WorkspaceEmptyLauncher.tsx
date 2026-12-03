import React from 'react';
import { ChevronRight, FolderGit2, LayoutGrid, Sparkles, Terminal } from 'lucide-react';
import type { Workspace } from '../../types';
import type { AgentEngineDescriptor } from './types';
import { BrandLogo, getEngineVendor } from '../views/agents/engineMetadata';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import './code-workbench.css';

export interface WorkspaceEmptyLauncherProps {
  workspace: Workspace;
  availableEngines: AgentEngineDescriptor[];
  onLaunchAgent: (engineId: string, engineName: string) => void;
  onLaunchTerminal: () => void;
  onLaunchMore: () => void;
  readOnly?: boolean;
}

export const WorkspaceEmptyLauncher: React.FC<WorkspaceEmptyLauncherProps> = ({
  workspace,
  availableEngines,
  onLaunchAgent,
  onLaunchTerminal,
  onLaunchMore,
  readOnly = false,
}) => {
  return (
    <section className="empty-surface empty-surface--embedded workspace-empty">
      <div className="workspace-empty__card">
        <div className="workspace-empty__context">
          <span className="workspace-pill" title={workspace.displayName}>
            <FolderGit2 size={13} aria-hidden="true" />
            <span>{workspace.displayName}</span>
          </span>
          <span className="workspace-empty__eyebrow">
            <Sparkles size={12} aria-hidden="true" />
            <span>Workbench Launcher</span>
          </span>
        </div>

        <ThemeHeroFigure variant="hero" />

        <div className="empty-surface__copy">
          <h1>Start coding in {workspace.displayName}</h1>
          <p>Launch a coding agent or shell — each session opens in a real terminal pane.</p>
        </div>

        <div className="workspace-empty__launcher">
          <div className="workspace-empty__agents" data-probed="true">
            {availableEngines.map((agent) => {
              const isInstalled = agent.installed !== false;
              const vendor = agent.vendor || getEngineVendor(agent.wireId) || 'Agent';
              return (
                <button
                  key={agent.wireId}
                  className={`workspace-empty__agent${!isInstalled ? ' workspace-empty__agent--missing' : ''}`}
                  disabled={readOnly || !isInstalled}
                  onClick={() => onLaunchAgent(agent.wireId, agent.displayName)}
                  title={
                    isInstalled
                      ? `Launch ${agent.displayName} in ${workspace.displayName}`
                      : `${agent.displayName} is not installed`
                  }
                  type="button"
                >
                  <span className="workspace-empty__agent-icon" aria-hidden="true">
                    <BrandLogo engine={agent.wireId} size={18} />
                  </span>
                  <span className="workspace-empty__agent-info">
                    <span className="workspace-empty__agent-name">{agent.displayName}</span>
                    <span className="workspace-empty__agent-vendor">{vendor}</span>
                  </span>
                  <span
                    className={`workspace-empty__status${isInstalled ? ' workspace-empty__status--ready' : ' workspace-empty__status--missing'}`}
                  >
                    <span className="workspace-empty__status-dot" aria-hidden="true" />
                    <span>{isInstalled ? 'Ready' : 'Missing'}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="workspace-empty__quick-row">
            <button
              className="workspace-empty__utility-card"
              disabled={readOnly}
              onClick={onLaunchTerminal}
              title="Open a plain shell in this workspace"
              type="button"
            >
              <Terminal size={16} aria-hidden="true" />
              <span>
                <strong>Terminal</strong>
                <small>Open a plain shell in {workspace.displayName}</small>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>

            <button
              className="workspace-empty__utility-card workspace-empty__launch-more"
              disabled={readOnly}
              onClick={onLaunchMore}
              title="Open the multi-seat launch wizard"
              type="button"
            >
              <LayoutGrid size={16} aria-hidden="true" />
              <span>
                <strong>Launch multi-seat session…</strong>
                <small>Configure parallel agents, splits, and saved presets</small>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
