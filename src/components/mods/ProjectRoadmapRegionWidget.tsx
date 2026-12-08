import React, { useCallback, useMemo } from 'react';
import { Database, FileText, Map as MapIcon } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import { openPanelInRegion } from '../../lib/panels/panelCommands';
import {
  requestProjectRoadmapTab,
  sortRoadmapModules,
  useProjectRoadmapData,
} from '../../lib/panels/projectRoadmapData';
import type { RoadmapModuleDto } from '../../lib/ipc/projectRoadmap';
import { Icon } from '../ui/Icon';
import '../views/panels/project-roadmap-panel.css';

export interface ProjectRoadmapWidgetProps {
  workspaceId?: string | null;
  onOpenPanel?: () => void;
  onOpenFullPanel?: () => void;
  onOpenFile?: (relativePath: string) => void;
}

export interface ProjectRoadmapRegionWidgetProps extends ProjectRoadmapWidgetProps {
  region: 'sidebar' | 'status-bar' | 'right-dock';
}

function isFocusOrActiveModule(mod: RoadmapModuleDto): boolean {
  const status = mod.status.toLowerCase();
  return mod.inActiveFocus || status === 'active' || status === 'in-progress';
}

function pickTopOpenOdd(mod: RoadmapModuleDto) {
  return (
    mod.linkedOdds.find(
      (odd) =>
        odd.status !== 'completed' &&
        odd.lifecycleStatus !== 'superseded' &&
        odd.lifecycleStatus !== 'parked'
    ) ?? null
  );
}

/**
 * Dispatches opening the `project-roadmap` panel in RightDock via the panel command bus.
 */
export function dispatchOpenRightDockPanel(panelId = 'project-roadmap'): void {
  openPanelInRegion(panelId, 'right-dock', { source: 'project-roadmap-widget' });
}

export const ProjectRoadmapStatusBarWidget: React.FC<ProjectRoadmapWidgetProps> = ({
  workspaceId,
  onOpenPanel,
  onOpenFullPanel,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const { snapshot } = useProjectRoadmapData(workspaceId);
  const handleOpen = useCallback(() => {
    if (onOpenPanel) {
      onOpenPanel();
    } else if (onOpenFullPanel) {
      onOpenFullPanel();
    } else {
      dispatchOpenRightDockPanel('project-roadmap');
    }
  }, [onOpenFullPanel, onOpenPanel]);

  return (
    <button
      type="button"
      className="prm-widget prm-statusbar-pill"
      data-testid="project-roadmap-statusbar-pill"
      onClick={handleOpen}
      title={t('openProjectRoadmap')}
    >
      <Icon icon={MapIcon} size="xs" />
      <span>
        {t('roadmapStatusBarSummary', {
          completed: snapshot.completedModules,
          total: snapshot.totalModules,
          wip: snapshot.activeFocus.length,
          wipLimit: snapshot.wipLimit,
        })}
      </span>
    </button>
  );
};

export const ProjectRoadmapSidebarWidget: React.FC<ProjectRoadmapWidgetProps> = ({
  workspaceId,
  onOpenPanel,
  onOpenFullPanel,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const { snapshot, error } = useProjectRoadmapData(workspaceId);

  const handleOpen = useCallback(() => {
    if (onOpenPanel) {
      onOpenPanel();
    } else if (onOpenFullPanel) {
      onOpenFullPanel();
    } else {
      dispatchOpenRightDockPanel('project-roadmap');
    }
  }, [onOpenFullPanel, onOpenPanel]);

  const topModules = useMemo(() => {
    const sorted = sortRoadmapModules(snapshot.modules);
    const active = sorted.filter(isFocusOrActiveModule);
    return (active.length > 0 ? active : sorted).slice(0, 3);
  }, [snapshot.modules]);

  return (
    <section
      className="prm-widget prm-widget-sidebar"
      data-testid="project-roadmap-sidebar-widget"
      aria-label="Project Roadmap"
    >
      <button
        type="button"
        className="prm-widget-sidebar__header"
        onClick={handleOpen}
        title={t('openProjectRoadmap')}
      >
        <span className="prm-card__badges">
          <Icon icon={MapIcon} size="xs" />
          <span>Roadmap</span>
        </span>
        <span className="prm-ratio-badge">
          WIP {snapshot.activeFocus.length}/{snapshot.wipLimit}
        </span>
      </button>

      {error && (
        <div className="prm-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {topModules.length === 0 ? (
        <div className="prm-card__footer">
          <span className="prm-pill">{t('roadmapNoModules')}</span>
          <span className="prm-card__meta">
            {t('roadmapModuleRatio', {
              completed: snapshot.completedModules,
              total: snapshot.totalModules,
            })}
          </span>
        </div>
      ) : (
        topModules.map((mod) => {
          const rowStyle = { '--prm-progress-pct': `${mod.progressPct}%` } as React.CSSProperties;
          return (
            <button
              key={mod.slug}
              type="button"
              className="prm-widget-row"
              onClick={handleOpen}
              title={`${mod.title} (${mod.progressPct}%)`}
            >
              <div className="prm-widget-row__top">
                <span className="prm-widget-row__title">{mod.title}</span>
                <span className="prm-ratio-badge">{mod.progressPct}%</span>
              </div>
              <div className="prm-progress-track prm-progress-track--thin">
                <div className="prm-progress-fill" style={rowStyle} />
              </div>
            </button>
          );
        })
      )}
    </section>
  );
};

export const ProjectRoadmapRightDockWidget: React.FC<ProjectRoadmapWidgetProps> = ({
  workspaceId,
  onOpenPanel,
  onOpenFullPanel,
  onOpenFile,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const { snapshot, error } = useProjectRoadmapData(workspaceId);

  const openPanel = useCallback(
    (tab: 'roadmap' | 'memory') => {
      requestProjectRoadmapTab(tab);
      if (onOpenPanel) {
        onOpenPanel();
      } else if (onOpenFullPanel) {
        onOpenFullPanel();
      } else {
        dispatchOpenRightDockPanel('project-roadmap');
      }
    },
    [onOpenFullPanel, onOpenPanel]
  );

  const focusModules = useMemo(() => {
    const sorted = sortRoadmapModules(snapshot.modules);
    const active = sorted.filter(isFocusOrActiveModule);
    return (active.length > 0 ? active : sorted).slice(0, 3);
  }, [snapshot.modules]);

  return (
    <section
      className="prm-widget prm-widget-sidebar"
      data-testid="project-roadmap-rightdock-widget"
      aria-label="Project Roadmap"
    >
      <div className="prm-widget-row__top">
        <span className="prm-card__badges">
          <Icon icon={MapIcon} size="xs" />
          <span className="prm-widget-row__title">Project Roadmap</span>
        </span>
        <span className="prm-ratio-badge">
          WIP {snapshot.activeFocus.length}/{snapshot.wipLimit}
        </span>
      </div>

      {error && (
        <div className="prm-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {focusModules.length === 0 ? (
        <div className="prm-card__footer">
          <span className="prm-pill">{t('roadmapNoModules')}</span>
          <span className="prm-card__meta">
            {t('roadmapModuleRatio', {
              completed: snapshot.completedModules,
              total: snapshot.totalModules,
            })}
          </span>
        </div>
      ) : (
        focusModules.map((mod) => {
          const rowStyle = { '--prm-progress-pct': `${mod.progressPct}%` } as React.CSSProperties;
          const topOpenOdd = pickTopOpenOdd(mod);
          const oddTitle = topOpenOdd?.title.replace(/`/g, '') ?? '';
          return (
            <div key={mod.slug} className="prm-rightdock-card">
              <div className="prm-widget-row__top">
                <span className="prm-widget-row__title" title={mod.title}>
                  {mod.title}
                </span>
                <div className="prm-odd-row__actions">
                  <span className="prm-ratio-badge">{mod.progressPct}%</span>
                  {onOpenFile && topOpenOdd && (
                    <button
                      type="button"
                      className="prm-action-btn"
                      data-testid={`prm-rightdock-open-${mod.slug}`}
                      onClick={() => onOpenFile(topOpenOdd.relativePath)}
                      title={t('openNamedItem', { name: oddTitle || topOpenOdd.relativePath })}
                    >
                      <Icon icon={FileText} size="xs" />
                      <span>{t('roadmapOpenMd')}</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="prm-progress-track prm-progress-track--thin">
                <div className="prm-progress-fill" style={rowStyle} />
              </div>
            </div>
          );
        })
      )}

      <div className="prm-rightdock-actions">
        <button
          type="button"
          className="prm-action-btn prm-action-btn--primary"
          onClick={() => openPanel('roadmap')}
        >
          <Icon icon={MapIcon} size="xs" />
          <span>{t('roadmapOpenFull')}</span>
        </button>
        <button
          type="button"
          className="prm-action-btn"
          onClick={() => openPanel('memory')}
        >
          <Icon icon={Database} size="xs" />
          <span>{t('roadmapBaseMemory')}</span>
        </button>
      </div>
    </section>
  );
};

export const ProjectRoadmapRegionWidget: React.FC<ProjectRoadmapRegionWidgetProps> = ({
  region,
  workspaceId,
  onOpenPanel,
  onOpenFullPanel,
  onOpenFile,
}) => {
  if (region === 'status-bar') {
    return (
      <ProjectRoadmapStatusBarWidget
        workspaceId={workspaceId}
        onOpenPanel={onOpenPanel}
        onOpenFullPanel={onOpenFullPanel}
      />
    );
  }
  if (region === 'right-dock') {
    return (
      <ProjectRoadmapRightDockWidget
        workspaceId={workspaceId}
        onOpenPanel={onOpenPanel}
        onOpenFullPanel={onOpenFullPanel}
        onOpenFile={onOpenFile}
      />
    );
  }
  return (
    <ProjectRoadmapSidebarWidget
      workspaceId={workspaceId}
      onOpenPanel={onOpenPanel}
      onOpenFullPanel={onOpenFullPanel}
    />
  );
};

export default ProjectRoadmapRegionWidget;
