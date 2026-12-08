import React from 'react';
import { ChevronRight, FolderGit2, LayoutGrid, Sparkles, Terminal } from 'lucide-react';
import type { Workspace } from '../../types';
import type { AgentEngineDescriptor } from './types';
import { BrandLogo, getEngineVendor } from '../views/agents/engineMetadata';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import { useMessages } from '../../lib/i18n';
import { codeTerminalMessages } from '../../lib/i18n/messages/codeTerminal';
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
  const { t } = useMessages(codeTerminalMessages);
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
            <span>{t('launcherEyebrow')}</span>
          </span>
        </div>

        <ThemeHeroFigure variant="hero" />

        <div className="empty-surface__copy">
          <h1>{t('launcherHeading', { workspaceName: workspace.displayName })}</h1>
          <p>{t('launcherSubtitle')}</p>
        </div>

        <div className="workspace-empty__launcher">
          <div className="workspace-empty__agents" data-probed="true">
            {availableEngines.map((agent) => {
              const isInstalled = agent.installed !== false;
              const vendor = agent.vendor || getEngineVendor(agent.wireId) || t('agentLabel');
              return (
                <button
                  key={agent.wireId}
                  className={`workspace-empty__agent${!isInstalled ? ' workspace-empty__agent--missing' : ''}`}
                  disabled={readOnly || !isInstalled}
                  onClick={() => onLaunchAgent(agent.wireId, agent.displayName)}
                  title={
                    isInstalled
                      ? t('launcherAgentReadyTitle', {
                          name: agent.displayName,
                          workspaceName: workspace.displayName,
                        })
                      : t('launcherAgentMissingTitle', { name: agent.displayName })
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
                    <span>{isInstalled ? t('launcherStatusReady') : t('launcherStatusMissing')}</span>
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
              title={t('launcherTerminalTitle')}
              type="button"
            >
              <Terminal size={16} aria-hidden="true" />
              <span>
                <strong>{t('terminalLabel')}</strong>
                <small>{t('launcherTerminalSubtitle', { workspaceName: workspace.displayName })}</small>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>

            <button
              className="workspace-empty__utility-card workspace-empty__launch-more"
              disabled={readOnly}
              onClick={onLaunchMore}
              title={t('launcherMultiSeatTitle')}
              type="button"
            >
              <LayoutGrid size={16} aria-hidden="true" />
              <span>
                <strong>{t('launcherMultiSeatHeading')}</strong>
                <small>{t('launcherMultiSeatSubtitle')}</small>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
