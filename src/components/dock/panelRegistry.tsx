import React from 'react';
import type { Workspace } from '../../types';
import type { DockHostTarget } from '../../lib/remote/dockHostTarget';
import {
  builtInPanelRegistry,
  type BuiltInPanelId,
} from '../../lib/panels/builtInPanels';
import type { ModWidgetAction } from '../../lib/mods/modTypes';
import type { OpenRightDockSubagentDetail } from '../../lib/subagentNav';
import type { ModRuntimeDataContext } from '../mods/DeclarativeModRenderer';
import { RegionModHost } from '../mods/RegionModHost';
import { BrowserView } from '../views/BrowserView';
import { TicketsView } from '../views/TicketsView';
import { PromptDeckMod } from '../mods/widgets/PromptDeckMod';
import { OFFICIAL_PROMPTS_MOD } from '../../lib/mods/modRegistry';
import { SidecarPanelView } from '../views/SidecarPanelView';
import { VoiceTranscriptPane } from '../views/voice/VoiceTranscriptPane';
import { McpAppFrame } from '../views/plugins/McpAppFrame';
import type { DockTabItem } from './dockConfig';
import type { DockScopeKey } from './dockScopeStore';

const FilesExplorerPanel = React.lazy(() =>
  import('../views/files/FilesExplorerPanel').then((m) => ({
    default: m.FilesExplorerPanel,
  }))
);
const DiffsView = React.lazy(() =>
  import('../views/diffs/DiffsView').then((m) => ({ default: m.DiffsView }))
);
const DockTerminalView = React.lazy(() =>
  import('../views/DockTerminalView').then((m) => ({
    default: m.DockTerminalView,
  }))
);
const QuotasTelemetryPanel = React.lazy(() =>
  import('../views/panels/QuotasTelemetryPanel').then((m) => ({
    default: m.QuotasTelemetryPanel,
  }))
);
const SkillsLauncherPanel = React.lazy(() =>
  import('../views/panels/SkillsLauncherPanel').then((m) => ({
    default: m.SkillsLauncherPanel,
  }))
);
const OddTrackerPanel = React.lazy(() =>
  import('../views/panels/OddTrackerPanel').then((m) => ({
    default: m.OddTrackerPanel,
  }))
);
const ProjectRoadmapPanel = React.lazy(() =>
  import('../views/panels/ProjectRoadmapPanel').then((m) => ({
    default: m.ProjectRoadmapPanel,
  }))
);
const ShowPanel = React.lazy(() =>
  import('../mods/show/ShowPanel').then((m) => ({
    default: m.ShowPanel,
  }))
);
const MobileEmulatorView = React.lazy(() =>
  import('../views/mobile/MobileEmulatorView').then((m) => ({
    default: m.MobileEmulatorView,
  }))
);

let subagentInspectorModulePromise: Promise<{
  default: typeof import('../views/subagents/SubagentInspectorView').SubagentInspectorView;
}> | null = null;

export const loadSubagentInspectorView = () => {
  if (!subagentInspectorModulePromise) {
    subagentInspectorModulePromise = import('../views/subagents/SubagentInspectorView')
      .then((m) => ({
        default: m.SubagentInspectorView,
      }))
      .catch((err) => {
        subagentInspectorModulePromise = null;
        throw err;
      });
  }
  return subagentInspectorModulePromise;
};
const SubagentInspectorView = React.lazy(loadSubagentInspectorView);

export interface RightDockPanelRenderContext {
  tab: DockTabItem;
  effectiveScopeKey: DockScopeKey;
  scopeKey?: DockScopeKey;
  effectiveWorkspaceId: string | null;
  selectedThreadId: string | null;
  hostTarget?: DockHostTarget;
  isOccluded: boolean;
  dragging: boolean;
  isResizingOrGliding: boolean;
  isClosing?: boolean;
  isFocusedOverride?: boolean;
  workspaces: Workspace[];
  onSelectWorkspace?: (id: string) => void;
  onStartAgent?: () => void;
  requestedSubagentTarget: OpenRightDockSubagentDetail | null;
  onClearSubagentTarget: () => void;
  requestedVoiceCallId: string | null;
  requestedVoiceThreadId: string | null;
  onOpenFileInEditor: (filePath: string) => void;
  onOpenBrowserUrl: (url: string) => void;
  onRenameTerminalTab: (tabId: string, nextTitle: string) => void;
  onChangeTerminalEngine: (tabId: string, currentSessionId: string, nextEngine: string) => void;
  onNewTerminalTab: () => void;
  modRuntimeData: ModRuntimeDataContext;
  onModAction: (action: ModWidgetAction) => void;
  mcpAppNotConfiguredText: string;
}

export const DockPanelLoadingFallback: React.FC = () => (
  <div className="app-browser-sidebar__loading" data-testid="right-dock-panel-loading">
    <div className="loading-spinner app-browser-sidebar__loading-spinner" />
  </div>
);

export const PANEL_VIEW_RENDERERS: Record<
  BuiltInPanelId,
  (ctx: RightDockPanelRenderContext) => React.ReactNode
> = {
  agents: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <SubagentInspectorView
        workspaceId={ctx.effectiveWorkspaceId}
        workspaces={ctx.workspaces}
        selectedThreadId={ctx.selectedThreadId}
        requestedTarget={ctx.requestedSubagentTarget}
        enabled={!ctx.isClosing}
        deferRefresh={ctx.isResizingOrGliding}
        onClearTarget={ctx.onClearSubagentTarget}
        onStartAgent={ctx.onStartAgent}
      />
    </React.Suspense>
  ),
  browser: (ctx) => (
    <BrowserView
      workspaceId={ctx.effectiveWorkspaceId}
      scopeKey={ctx.scopeKey ?? null}
      isOccluded={ctx.isOccluded}
      hostKind="right-dock"
    />
  ),
  mobile: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <MobileEmulatorView
        workspaceId={ctx.effectiveWorkspaceId}
        surfaceRole="right-dock"
        isActive={ctx.isFocusedOverride ?? true}
        isOccluded={ctx.isOccluded}
      />
    </React.Suspense>
  ),
  files: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <FilesExplorerPanel
        key={ctx.effectiveScopeKey}
        workspaceId={ctx.effectiveWorkspaceId}
        workspaces={ctx.workspaces}
        onSelectWorkspace={ctx.onSelectWorkspace}
      />
    </React.Suspense>
  ),
  diffs: (ctx) => {
    const diffsKey =
      ctx.hostTarget?.kind === 'remote'
        ? `${ctx.effectiveScopeKey}:remote:${ctx.hostTarget.nodeId}:${ctx.hostTarget.remoteWorkspaceId ?? ''}`
        : ctx.effectiveScopeKey;
    return (
      <React.Suspense fallback={<DockPanelLoadingFallback />}>
        <DiffsView
          key={diffsKey}
          scopeKey={ctx.effectiveScopeKey}
          surfaceRole="right-dock"
          isOccluded={ctx.isOccluded}
          workspaceId={ctx.effectiveWorkspaceId}
          hostTarget={ctx.hostTarget}
          workspaces={ctx.workspaces}
          onSelectWorkspace={ctx.onSelectWorkspace}
          onOpenFileInEditor={ctx.onOpenFileInEditor}
        />
      </React.Suspense>
    );
  },
  terminal: (ctx) => {
    const sessionId = ctx.tab.terminalSessionId?.trim();
    if (!sessionId) return null;
    const activeWorkspace = ctx.workspaces.find((w) => w.id === ctx.effectiveWorkspaceId);
    const termKey =
      ctx.hostTarget?.kind === 'remote'
        ? `${sessionId}:remote:${ctx.hostTarget.nodeId}:${ctx.hostTarget.remoteWorkspaceId ?? ''}`
        : sessionId;
    return (
      <React.Suspense fallback={<DockPanelLoadingFallback />}>
        <DockTerminalView
          key={termKey}
          tabId={ctx.tab.id}
          sessionId={sessionId}
          title={ctx.tab.title?.trim() || 'Terminal'}
          engine={ctx.tab.terminalEngine?.trim() || 'powershell'}
          workspaceId={ctx.effectiveWorkspaceId}
          workspaceName={activeWorkspace?.displayName ?? null}
          hostTarget={ctx.hostTarget}
          isFocused={
            ctx.isFocusedOverride !== undefined
              ? ctx.isFocusedOverride && !ctx.isOccluded && !ctx.dragging
              : !ctx.isOccluded && !ctx.dragging
          }
          isResizingOrGliding={ctx.isResizingOrGliding}
          onRenameTab={(nextTitle) => ctx.onRenameTerminalTab(ctx.tab.id, nextTitle)}
          onChangeEngine={(nextEngine) =>
            ctx.onChangeTerminalEngine(ctx.tab.id, sessionId, nextEngine)
          }
          onNewTerminalTab={ctx.onNewTerminalTab}
        />
      </React.Suspense>
    );
  },
  tasks: (ctx) => (
    <div className="app-browser-sidebar__tasks">
      <TicketsView
        workspaces={ctx.workspaces}
        selectedWorkspaceId={ctx.effectiveWorkspaceId}
      />
    </div>
  ),
  prompts: (ctx) => (
    <div className="app-browser-sidebar__prompts">
      <PromptDeckMod
        data={ctx.modRuntimeData}
        manifest={OFFICIAL_PROMPTS_MOD}
        onAction={ctx.onModAction}
        region="right-dock"
        slot="right-dock"
        workspaceId={ctx.effectiveWorkspaceId}
      />
    </div>
  ),
  'voice-transcript': (ctx) => (
    <VoiceTranscriptPane
      callId={ctx.requestedVoiceCallId}
      threadId={ctx.requestedVoiceThreadId ?? ctx.selectedThreadId}
    />
  ),
  quotas: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <QuotasTelemetryPanel workspaceId={ctx.effectiveWorkspaceId} />
    </React.Suspense>
  ),
  skills: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <SkillsLauncherPanel
        workspaceId={ctx.effectiveWorkspaceId}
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
    </React.Suspense>
  ),
  'odd-tracker': (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <OddTrackerPanel
        workspaceId={ctx.effectiveWorkspaceId}
        onOpenFile={ctx.onOpenFileInEditor}
      />
    </React.Suspense>
  ),
  'project-roadmap': (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <ProjectRoadmapPanel
        workspaceId={ctx.effectiveWorkspaceId}
        onOpenFile={ctx.onOpenFileInEditor}
      />
    </React.Suspense>
  ),
  show: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <ShowPanel
        threadId={ctx.selectedThreadId}
        onOpenBrowserUrl={(url) => ctx.onOpenBrowserUrl(url)}
      />
    </React.Suspense>
  ),
  sidecar: (ctx) =>
    ctx.tab.sidecarId ? (
      <SidecarPanelView
        key={`${ctx.effectiveScopeKey}:${ctx.tab.id}`}
        sidecarId={ctx.tab.sidecarId}
        viewPath={ctx.tab.viewPath ?? undefined}
        title={ctx.tab.title ?? undefined}
        workspaceId={ctx.effectiveWorkspaceId}
        isResizing={ctx.dragging}
        selectedThreadId={ctx.selectedThreadId}
        onOpenFileInEditor={ctx.onOpenFileInEditor}
      />
    ) : null,
  'mcp-app': (ctx) =>
    ctx.tab.mcpAppSpec ? (
      <McpAppFrame
        key={`${ctx.effectiveScopeKey}:${ctx.tab.id}`}
        serverName={ctx.tab.mcpAppSpec.serverName}
        resourceUri={ctx.tab.mcpAppSpec.resourceUri}
        toolName={ctx.tab.mcpAppSpec.toolName}
        title={
          ctx.tab.title ||
          ctx.tab.mcpAppSpec.title ||
          ctx.tab.mcpAppSpec.toolName
        }
        mode="dock"
        workspaceId={ctx.effectiveWorkspaceId}
        isResizing={ctx.dragging}
      />
    ) : (
      <div className="ui-status-notice">
        <div className="ui-status-notice__copy">
          <p className="ui-status-notice__title">
            {ctx.tab.title || 'MCP App'}
          </p>
          <p className="ui-status-notice__message">
            {ctx.mcpAppNotConfiguredText}
          </p>
        </div>
      </div>
    ),
  mod: (ctx) =>
    ctx.tab.modId ? (
      <RegionModHost
        region="right-dock"
        modId={ctx.tab.modId}
        data={ctx.modRuntimeData}
        onAction={ctx.onModAction}
        workspaceId={ctx.effectiveWorkspaceId}
        threadId={ctx.selectedThreadId}
        onOpenFile={ctx.onOpenFileInEditor}
      />
    ) : null,
};

export function renderRegisteredPanelBody(
  tab: DockTabItem,
  ctx: RightDockPanelRenderContext
): React.ReactNode {
  const def = builtInPanelRegistry.resolveForTab(tab);
  if (!def) return null;
  const renderer = PANEL_VIEW_RENDERERS[def.id as BuiltInPanelId];
  return renderer ? renderer(ctx) : null;
}
