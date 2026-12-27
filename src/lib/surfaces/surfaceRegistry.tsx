import React, { Suspense } from 'react';
import { Terminal } from 'lucide-react';
import type { AgentProfile, Workspace } from '../../types';
import type { ChatThreadSummary } from '../../components/sidebar/types';
import type { WorkMode } from '../../components/Sidebar';
import type { DockScopeKey } from '../../components/dock/dockScopeStore';
import type { ModRuntimeDataContext, ModWidgetAction } from '../mods/modTypes';
import type { SurfacePropValue } from '../templates/surfaceTreeTypes';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';
import { RegionModHost } from '../../components/mods/RegionModHost';
import { BrowserView } from '../../components/views/BrowserView';
import { TicketsView } from '../../components/views/TicketsView';
import { AgentBoardBand } from '../../components/layout-composer/AgentBoardBand';
import { CalmInboxBand } from '../../components/layout-composer/CalmInboxBand';
import { CodeStudioHeader } from '../../components/layout-composer/CodeStudioHeader';
import { IdeStatusBand } from '../../components/layout-composer/IdeStatusBand';
import { MissionArrayBand } from '../../components/layout-composer/MissionArrayBand';
import { MissionHeaderBand } from '../../components/layout-composer/MissionHeaderBand';
import { OrchestratorDeckBand } from '../../components/layout-composer/OrchestratorDeckBand';
import { PlanDagSurface } from '../../components/layout-composer/PlanDagSurface';
import { PlansStripBand } from '../../components/layout-composer/PlansStripBand';
import { ThreadsHeaderBand } from '../../components/layout-composer/ThreadsHeaderBand';
import { ZenBarBand } from '../../components/layout-composer/ZenBarBand';
import { ZenDotRail } from '../../components/layout-composer/ZenDotRail';
import { ZenDotsBand } from '../../components/layout-composer/ZenDotsBand';
import type { LayoutBandBaseProps } from '../../components/layout-composer/layoutComposerTypes';

const FilesView = React.lazy(() =>
  import('../../components/views/FilesView').then((m) => ({ default: m.FilesView }))
);
const DiffsView = React.lazy(() =>
  import('../../components/views/diffs/DiffsView').then((m) => ({ default: m.DiffsView }))
);
const ShowPanel = React.lazy(() =>
  import('../../components/mods/show/ShowPanel').then((m) => ({ default: m.ShowPanel }))
);
const SubagentInspectorView = React.lazy(() =>
  import('../../components/views/subagents/SubagentInspectorView').then((m) => ({
    default: m.SubagentInspectorView,
  }))
);
const QuotasTelemetryPanel = React.lazy(() =>
  import('../../components/views/panels/QuotasTelemetryPanel').then((m) => ({
    default: m.QuotasTelemetryPanel,
  }))
);
const SkillsLauncherPanel = React.lazy(() =>
  import('../../components/views/panels/SkillsLauncherPanel').then((m) => ({
    default: m.SkillsLauncherPanel,
  }))
);
const OddTrackerPanel = React.lazy(() =>
  import('../../components/views/panels/OddTrackerPanel').then((m) => ({
    default: m.OddTrackerPanel,
  }))
);
const ProjectRoadmapPanel = React.lazy(() =>
  import('../../components/views/panels/ProjectRoadmapPanel').then((m) => ({
    default: m.ProjectRoadmapPanel,
  }))
);
const DockTerminalView = React.lazy(() =>
  import('../../components/views/DockTerminalView').then((m) => ({
    default: m.DockTerminalView,
  }))
);
const SidecarPanelView = React.lazy(() =>
  import('../../components/views/SidecarPanelView').then((m) => ({
    default: m.SidecarPanelView,
  }))
);
const McpAppFrame = React.lazy(() =>
  import('../../components/views/plugins/McpAppFrame').then((m) => ({
    default: m.McpAppFrame,
  }))
);

export interface SurfaceRenderContext {
  workspaceNode: React.ReactNode;
  workspaces: Workspace[];
  threads: ChatThreadSummary[];
  agents: AgentProfile[];
  selectedWorkspaceId: string | null;
  selectedThreadId: string | null;
  workMode: WorkMode;
  scopeKey?: DockScopeKey;
  isOccluded?: boolean;
  rightDockOpen?: boolean;
  onToggleRightDock?: () => void;
  onSelectThread: (threadId: string) => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onNewChat?: () => void;
  onStartAgent?: () => void;
  onOpenFile?: (filePath: string) => void;
  onOpenBrowserUrl?: (url: string) => void;
  modRuntimeData: ModRuntimeDataContext;
  onModAction: (action: ModWidgetAction) => void;
  isResizing?: boolean;
}

const SurfaceLoadingFallback: React.FC = () => (
  <div className="st-surface-loading" data-testid="surface-loading-fallback">
    <div className="loading-spinner" />
  </div>
);

const SurfaceUnsupportedNotice: React.FC<{ surfaceId: string }> = ({ surfaceId }) => (
  <div className="st-surface-fallback" data-testid={`surface-unknown-${surfaceId}`}>
    <span>Unknown surface: {surfaceId}</span>
  </div>
);

function resolveOrientationProp(
  raw: SurfacePropValue | undefined,
  fallback: 'top' | 'bottom' | 'side'
): 'top' | 'bottom' | 'side' {
  if (raw === 'top' || raw === 'bottom' || raw === 'side') {
    return raw;
  }
  return fallback;
}

function renderBandSurface(
  slug: string,
  ctx: SurfaceRenderContext,
  nodeProps?: Record<string, SurfacePropValue>
): React.ReactNode {
  const bandProps: LayoutBandBaseProps = {
    workspaces: ctx.workspaces,
    threads: ctx.threads,
    agents: ctx.agents,
    selectedWorkspaceId: ctx.selectedWorkspaceId,
    selectedThreadId: ctx.selectedThreadId,
    workMode: ctx.workMode,
    onSelectThread: ctx.onSelectThread,
    onSelectWorkspace: ctx.onSelectWorkspace,
    onNewChat: ctx.onNewChat,
  };

  switch (slug) {
    case 'agent-board':
      return (
        <AgentBoardBand
          {...bandProps}
          orientation={resolveOrientationProp(nodeProps?.orientation, 'top') === 'side' ? 'side' : 'top'}
        />
      );
    case 'calm-inbox':
      return <CalmInboxBand {...bandProps} />;
    case 'code-studio-header':
      return <CodeStudioHeader {...bandProps} onOpenBrowserUrl={ctx.onOpenBrowserUrl} />;
    case 'ide-status-strip':
      return <IdeStatusBand {...bandProps} />;
    case 'orchestrator-deck':
      return (
        <OrchestratorDeckBand
          {...bandProps}
          orientation={resolveOrientationProp(nodeProps?.orientation, 'top') === 'side' ? 'side' : 'top'}
        />
      );
    case 'plan-dag-surface':
      return <PlanDagSurface {...bandProps} />;
    case 'mission-array':
      return (
        <MissionArrayBand
          {...bandProps}
          orientation={resolveOrientationProp(nodeProps?.orientation, 'bottom') === 'side' ? 'side' : 'bottom'}
        />
      );
    case 'mission-header':
      return <MissionHeaderBand {...bandProps} />;
    case 'plans-strip':
      return (
        <PlansStripBand
          {...bandProps}
          orientation={resolveOrientationProp(nodeProps?.orientation, 'top') === 'side' ? 'side' : 'top'}
        />
      );
    case 'threads-header':
      return (
        <ThreadsHeaderBand
          {...bandProps}
          onToggleRightDock={ctx.onToggleRightDock}
          rightDockOpen={ctx.rightDockOpen}
        />
      );
    case 'zen-bar':
      return <ZenBarBand {...bandProps} />;
    case 'zen-dot-rail':
      return <ZenDotRail {...bandProps} />;
    case 'zen-dots':
      return <ZenDotsBand {...bandProps} />;
    default:
      return <SurfaceUnsupportedNotice surfaceId={`band:${slug}`} />;
  }
}

function renderNonWorkspaceSurface(
  surfaceId: string,
  ctx: SurfaceRenderContext,
  nodeProps?: Record<string, SurfacePropValue>
): React.ReactNode {
  if (surfaceId === 'files') {
    const hideTreeByDefault = nodeProps?.hideTreeByDefault === true;
    const hideToolbar = nodeProps?.hideToolbar === true;
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <FilesView
          scopeKey={ctx.scopeKey}
          workspaceId={ctx.selectedWorkspaceId}
          workspaces={ctx.workspaces}
          onSelectWorkspace={ctx.onSelectWorkspace}
          defaultHideTree={hideTreeByDefault}
          hideToolbar={hideToolbar}
        />
      </Suspense>
    );
  }

  if (surfaceId === 'diffs') {
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <DiffsView
          scopeKey={ctx.scopeKey}
          surfaceRole="standalone"
          workspaceId={ctx.selectedWorkspaceId}
          workspaces={ctx.workspaces}
          onSelectWorkspace={ctx.onSelectWorkspace}
          onOpenFileInEditor={ctx.onOpenFile}
        />
      </Suspense>
    );
  }

  if (surfaceId === 'browser') {
    return (
      <BrowserView
        workspaceId={ctx.selectedWorkspaceId}
        scopeKey={ctx.scopeKey ?? null}
        isOccluded={Boolean(ctx.isOccluded)}
      />
    );
  }

  if (surfaceId === 'show') {
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <ShowPanel
          threadId={ctx.selectedThreadId}
          onOpenBrowserUrl={ctx.onOpenBrowserUrl}
        />
      </Suspense>
    );
  }

  if (surfaceId === 'agents') {
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <SubagentInspectorView
          workspaceId={ctx.selectedWorkspaceId}
          workspaces={ctx.workspaces}
          selectedThreadId={ctx.selectedThreadId}
          requestedTarget={null}
          onClearTarget={() => {}}
          onStartAgent={ctx.onStartAgent}
        />
      </Suspense>
    );
  }

  if (surfaceId === 'tasks') {
    return (
      <TicketsView
        workspaces={ctx.workspaces}
        selectedWorkspaceId={ctx.selectedWorkspaceId}
      />
    );
  }

  if (surfaceId === 'quotas') {
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <QuotasTelemetryPanel workspaceId={ctx.selectedWorkspaceId} />
      </Suspense>
    );
  }

  if (surfaceId === 'skills') {
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <SkillsLauncherPanel
          workspaceId={ctx.selectedWorkspaceId}
          onInsertTrigger={(triggerText, skill) => {
            if (typeof window === 'undefined') return;
            window.dispatchEvent(
              new CustomEvent('kite:insert-prompt', {
                detail: {
                  text: triggerText,
                  source: 'skills-launcher',
                  skillId: skill.id,
                  title: skill.name,
                },
              })
            );
          }}
        />
      </Suspense>
    );
  }

  if (surfaceId === 'odd-tracker') {
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <OddTrackerPanel
          workspaceId={ctx.selectedWorkspaceId}
          onOpenFile={ctx.onOpenFile}
        />
      </Suspense>
    );
  }

  if (surfaceId === 'project-roadmap') {
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <ProjectRoadmapPanel
          workspaceId={ctx.selectedWorkspaceId}
          onOpenFile={ctx.onOpenFile}
        />
      </Suspense>
    );
  }

  if (surfaceId === 'terminal') {
    const sessionId = typeof nodeProps?.sessionId === 'string' ? nodeProps.sessionId.trim() : '';
    if (sessionId) {
      const activeWorkspace = ctx.workspaces.find((w) => w.id === ctx.selectedWorkspaceId);
      return (
        <Suspense fallback={<SurfaceLoadingFallback />}>
          <DockTerminalView
            key={sessionId}
            tabId={`surface-terminal-${sessionId}`}
            sessionId={sessionId}
            title={typeof nodeProps?.title === 'string' ? nodeProps.title : 'Terminal'}
            engine={typeof nodeProps?.engine === 'string' ? nodeProps.engine : 'powershell'}
            workspaceId={ctx.selectedWorkspaceId}
            workspaceName={activeWorkspace?.displayName ?? null}
            isFocused={!ctx.isOccluded && !ctx.isResizing}
            isResizingOrGliding={Boolean(ctx.isResizing)}
            onRenameTab={() => {}}
            onChangeEngine={() => {}}
            onNewTerminalTab={() => {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('kite:shortcut-pane-action', {
                    detail: { action: 'new-terminal' },
                  })
                );
              }
            }}
          />
        </Suspense>
      );
    }

    return (
      <div className="st-terminal-launcher" data-testid="surface-terminal-launcher">
        <button
          type="button"
          className="st-terminal-launcher__btn"
          onClick={() => {
            if (typeof window === 'undefined') return;
            window.dispatchEvent(
              new CustomEvent('kite:shortcut-pane-action', {
                detail: { action: 'new-terminal' },
              })
            );
          }}
        >
          <Terminal size={14} aria-hidden="true" />
          <span>Open Terminal</span>
        </button>
      </div>
    );
  }

  if (surfaceId.startsWith('mod:')) {
    const slug = surfaceId.slice('mod:'.length);
    return (
      <RegionModHost
        region="right-dock"
        modId={slug}
        data={ctx.modRuntimeData}
        onAction={ctx.onModAction}
        workspaceId={ctx.selectedWorkspaceId}
        threadId={ctx.selectedThreadId}
        onOpenFile={ctx.onOpenFile}
      />
    );
  }

  if (surfaceId.startsWith('plugin-sidecar:')) {
    const slug = surfaceId.slice('plugin-sidecar:'.length);
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <SidecarPanelView
          sidecarId={slug}
          viewPath={typeof nodeProps?.viewPath === 'string' ? nodeProps.viewPath : undefined}
          title={typeof nodeProps?.title === 'string' ? nodeProps.title : undefined}
          workspaceId={ctx.selectedWorkspaceId}
          selectedThreadId={ctx.selectedThreadId}
          isResizing={ctx.isResizing}
          onOpenFileInEditor={ctx.onOpenFile}
        />
      </Suspense>
    );
  }

  if (surfaceId.startsWith('plugin-mcp:')) {
    const slug = surfaceId.slice('plugin-mcp:'.length);
    return (
      <Suspense fallback={<SurfaceLoadingFallback />}>
        <McpAppFrame
          serverName={slug}
          resourceUri={
            typeof nodeProps?.resourceUri === 'string' ? nodeProps.resourceUri : `ui://${slug}`
          }
          toolName={typeof nodeProps?.toolName === 'string' ? nodeProps.toolName : undefined}
          title={typeof nodeProps?.title === 'string' ? nodeProps.title : slug}
          mode="dock"
          workspaceId={ctx.selectedWorkspaceId}
          isResizing={ctx.isResizing}
        />
      </Suspense>
    );
  }

  if (surfaceId.startsWith('band:')) {
    const slug = surfaceId.slice('band:'.length);
    return renderBandSurface(slug, ctx, nodeProps);
  }

  return <SurfaceUnsupportedNotice surfaceId={surfaceId} />;
}

/**
 * Resolves a declarative surface ID into Kite's real view/band/mod/plugin component.
 * Returns `ctx.workspaceNode` directly for `'workspace'` to preserve live mount stability,
 * and wraps every non-workspace surface in an isolated `<ErrorBoundary>`.
 */
export function resolveSurfaceNode(
  surfaceId: string,
  ctx: SurfaceRenderContext,
  nodeProps?: Record<string, SurfacePropValue>
): React.ReactNode {
  if (surfaceId === 'workspace') {
    return ctx.workspaceNode;
  }

  return (
    <ErrorBoundary name={`Surface:${surfaceId}`}>
      {renderNonWorkspaceSurface(surfaceId, ctx, nodeProps)}
    </ErrorBoundary>
  );
}
