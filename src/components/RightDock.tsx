import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { PendingBrowserApproval } from '../types';
import { listBrowserApprovals, setBrowserDragPassthrough } from '../lib/ipc/browser';
import {
  BROWSER_DRAG_BOUNDS_EVENT,
  BROWSER_DRAG_STATE_EVENT,
  invalidateBrowserChromeRectCache,
  setBrowserDragChromeCacheActive,
} from './views/browser/browserGeometry';
import { isViewportCollapsedOrHidden, readStableViewportWidth } from '../lib/viewportGuard';
import {
  getAndroidQaState,
  isAndroidDeviceHubSidecar,
  type AndroidQaStateResponse,
} from '../lib/ipc/androidQa';
import { BrowserView } from './views/BrowserView';
import {
  closeBrowserScopeSurfaces,
  closeInactiveBrowserSurfaces,
  getBrowserSurfaceSession,
  hideInactiveBrowserSurfaces,
  requestAttachBrowserSurface,
} from './views/browser/browserSurfaceRegistry';
import {
  OPEN_RIGHT_DOCK_BROWSER_EVENT,
  consumePendingBrowserRequest,
  type OpenBrowserInDockRequest,
} from '../lib/terminalLinkNav';
import {
  OPEN_DIFFS_EVENT,
  OPEN_RIGHT_DOCK_DIFFS_EVENT,
  peekPendingDiffPreview,
} from '../lib/diffPreviewNav';
import {
  OPEN_RIGHT_DOCK_FILE_EVENT,
  openFileInRightDock,
  peekPendingFilePreview,
} from '../lib/filePreviewNav';
import {
  builtInPanelRegistry,
  type BuiltInPanelId,
} from '../lib/panels/builtInPanels';
import {
  dispatchPanelCommand,
  isLegacyShimEventActive,
  subscribePanelCommands,
  type ResolvedPanelCommand,
} from '../lib/panels/panelCommands';
const FilesView = React.lazy(() =>
  import('./views/FilesView').then((m) => ({ default: m.FilesView }))
);
const DiffsView = React.lazy(() =>
  import('./views/diffs/DiffsView').then((m) => ({ default: m.DiffsView }))
);
const DockTerminalView = React.lazy(() =>
  import('./views/DockTerminalView').then((m) => ({
    default: m.DockTerminalView,
  }))
);
const QuotasTelemetryPanel = React.lazy(() =>
  import('./views/panels/QuotasTelemetryPanel').then((m) => ({
    default: m.QuotasTelemetryPanel,
  }))
);
const SkillsLauncherPanel = React.lazy(() =>
  import('./views/panels/SkillsLauncherPanel').then((m) => ({
    default: m.SkillsLauncherPanel,
  }))
);
const OddTrackerPanel = React.lazy(() =>
  import('./views/panels/OddTrackerPanel').then((m) => ({
    default: m.OddTrackerPanel,
  }))
);
const ProjectRoadmapPanel = React.lazy(() =>
  import('./views/panels/ProjectRoadmapPanel').then((m) => ({
    default: m.ProjectRoadmapPanel,
  }))
);
const ShowPanel = React.lazy(() =>
  import('./mods/show/ShowPanel').then((m) => ({
    default: m.ShowPanel,
  }))
);
import { useDockAvailableMods } from '../lib/mods/useRegionMods';
import { dispatchModIntent } from '../lib/mods/modIntentDispatcher';
import {
  MOD_REGISTRY_CHANGED_EVENT,
  getRegisteredModById,
} from '../lib/mods/modRegistry';
import type { ActiveRegionMod, ModWidgetAction } from '../lib/mods/modTypes';
import type { ModRuntimeDataContext } from './mods/DeclarativeModRenderer';
import { OPEN_MOD_TAB_EVENT, RegionModHost } from './mods/RegionModHost';
import { OPEN_SHOW_PANE_EVENT, subscribeShowUpdated } from '../lib/ipc/showCanvas';
import { TicketsView } from './views/TicketsView';
import { PromptsView } from './views/PromptsView';
import { SidecarPanelView } from './views/SidecarPanelView';
let subagentInspectorModulePromise: Promise<{
  default: typeof import('./views/subagents/SubagentInspectorView').SubagentInspectorView;
}> | null = null;

const loadSubagentInspectorView = () => {
  if (!subagentInspectorModulePromise) {
    subagentInspectorModulePromise = import('./views/subagents/SubagentInspectorView')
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
import { VoiceTranscriptPane } from './views/voice/VoiceTranscriptPane';
import {
  consumePendingVoiceTranscriptRequest,
  type PendingVoiceTranscriptRequest,
} from './views/chat/VoiceTranscriptCard';
import { AgentStatusIndicator } from './ui/AgentStatusIndicator';
import { ErrorBoundary } from './ui/ErrorBoundary';
import {
  OPEN_RIGHT_DOCK_SUBAGENT_EVENT,
  consumePendingSubagentRequest,
  type OpenRightDockSubagentDetail,
} from '../lib/subagentNav';
import '../lib/sessionThreadActivity';
import {
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  consumePendingSidecarRequest,
  openSidecarInRightDock,
  registerKnownSidecars,
  type OpenRightDockSidecarDetail,
} from '../lib/sidecarNav';
import { NATIVE_SWARM_SIDECAR_ID } from '../lib/ipc/nativeSwarm';
import {
  listUiSidecars,
  pluginMcpAppListEntrypoints,
  runSidecarAction,
  type McpAppEntrypointDto,
  type SidecarStatusSnapshot,
} from '../lib/ipc/pluginRuntime';
import { McpAppFrame } from './views/plugins/McpAppFrame';
import { loadChatThread } from '../lib/ipc/chat';
import { countRunningSubagents } from './views/chat/hooks/useSubagentEvents';
import { prefersReducedMotion } from '../motion/contract';
import type { Workspace } from '../types';
import {
  CloseGlyph,
  PlusGlyph,
  Maximize2Glyph,
  Minimize2Glyph,
  RowsGlyph,
} from './dockIcons';
import {
  getActiveTemplateState,
  resetLayoutResizeOverrides,
  setLayoutResizeOverride,
} from '../lib/templates/templateRuntime';
import { useEffectiveLayoutStructure } from '../lib/templates/useSurfaceSlot';
import {
  type RightDockTabKind,
  type StandardMenuTabKind,
  type DockTabItem,
  type TabResolvedDef,
  computeResponsiveDockWidth,
  resolveLocalizedTabDef,
} from './dock/dockConfig';
import { useMessages } from '../lib/i18n';
import { rightDockChromeMessages } from '../lib/i18n/messages/rightDockChrome';
import {
  DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT,
  MAX_SIDE_DOCK_SPLIT_RATIO_PCT,
  MIN_SIDE_DOCK_SPLIT_RATIO_PCT,
  type DockScopeKey,
  ensureDockScopeTab,
  openOrCreateDockTerminalTab,
  resolveDockScopeKey,
  resolveScopedDockWidth,
  setDockScopeFullScreen,
  setDockScopeWidth,
  setSideDockSecondaryTab,
  setSideDockSplit,
  setSideDockSplitRatio,
  toggleSideDockSplit,
  updateDockScopeTabs,
  updateDockTerminalTab,
  useDockScopeState,
} from './dock/dockScopeStore';
import { releaseTerminal } from './views/terminal/terminalSessionRegistry';
import { setTerminalDividerDragging } from '../lib/terminalViewport';
import {
  type TabBox,
  TAB_GAP,
  calculateSlot,
  calculateTabShifts,
  clampDragOffset,
  calculateSlotLeft,
  getKeyboardNextIndex,
  usePointerDrag,
} from './dock/dockTabPhysics';
import { DockNewTabMenu, filterPanelMcpAppEntrypoints } from './dock/DockNewTabMenu';

export type { RightDockTabKind, DockTabItem };
export type RightDockTab = RightDockTabKind;

const DOCK_OPEN_TRANSITION_MS = 180;
const DOCK_CLOSE_TRANSITION_MS = 150;
const DOCK_WIDTH_TRANSITION_MS = 180;
const SUBAGENT_COUNT_FALLBACK_DELAY_MS = 240;

type DockMotionPhase = 'closed' | 'entering' | 'open' | 'closing';

export interface RightDockProps {
  visible: boolean;
  onClose: () => void;
  workspaceId: string | null;
  selectedThreadId?: string | null;
  scopeKey?: DockScopeKey;
  activeSubagentsCount?: number;
  isOccluded?: boolean;
  workspaces?: Workspace[];
  onSelectWorkspace?: (id: string) => void;
  onStartAgent?: () => void;
  activeLayoutId?: string;
  seededDockRatioPct?: number;
  layoutResizeWidthPx?: number;
  modRuntimeData?: ModRuntimeDataContext;
  onModAction?: (action: ModWidgetAction) => void;
}

interface RightDockPanelRenderContext {
  tab: DockTabItem;
  effectiveScopeKey: DockScopeKey;
  scopeKey?: DockScopeKey;
  effectiveWorkspaceId: string | null;
  selectedThreadId: string | null;
  isOccluded: boolean;
  dragging: boolean;
  isResizingOrGliding: boolean;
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

const DockPanelLoadingFallback: React.FC = () => (
  <div className="app-browser-sidebar__loading" data-testid="right-dock-panel-loading">
    <div className="loading-spinner app-browser-sidebar__loading-spinner" />
  </div>
);

const PANEL_VIEW_RENDERERS: Record<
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
    />
  ),
  files: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <FilesView
        key={ctx.effectiveScopeKey}
        scopeKey={ctx.effectiveScopeKey}
        workspaceId={ctx.effectiveWorkspaceId}
        workspaces={ctx.workspaces}
        onSelectWorkspace={ctx.onSelectWorkspace}
      />
    </React.Suspense>
  ),
  diffs: (ctx) => (
    <React.Suspense fallback={<DockPanelLoadingFallback />}>
      <DiffsView
        key={ctx.effectiveScopeKey}
        scopeKey={ctx.effectiveScopeKey}
        workspaceId={ctx.effectiveWorkspaceId}
        workspaces={ctx.workspaces}
        onSelectWorkspace={ctx.onSelectWorkspace}
        onOpenFileInEditor={ctx.onOpenFileInEditor}
      />
    </React.Suspense>
  ),
  terminal: (ctx) => {
    const sessionId = ctx.tab.terminalSessionId?.trim();
    if (!sessionId) return null;
    const activeWorkspace = ctx.workspaces.find((w) => w.id === ctx.effectiveWorkspaceId);
    return (
      <React.Suspense fallback={<DockPanelLoadingFallback />}>
        <DockTerminalView
          key={sessionId}
          tabId={ctx.tab.id}
          sessionId={sessionId}
          title={ctx.tab.title?.trim() || 'Terminal'}
          engine={ctx.tab.terminalEngine?.trim() || 'powershell'}
          workspaceId={ctx.effectiveWorkspaceId}
          workspaceName={activeWorkspace?.displayName ?? null}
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
  prompts: () => (
    <div className="app-browser-sidebar__prompts">
      <PromptsView />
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

function renderRegisteredPanelBody(
  tab: DockTabItem,
  ctx: RightDockPanelRenderContext
): React.ReactNode {
  const def = builtInPanelRegistry.resolveForTab(tab);
  if (!def) return null;
  const renderer = PANEL_VIEW_RENDERERS[def.id as BuiltInPanelId];
  return renderer ? renderer(ctx) : null;
}

const RightDockInner: React.FC<RightDockProps> = ({
  visible,
  onClose,
  workspaceId,
  selectedThreadId = null,
  scopeKey,
  activeSubagentsCount,
  isOccluded = false,
  workspaces = [],
  onSelectWorkspace,
  onStartAgent,
  activeLayoutId,
  seededDockRatioPct,
  layoutResizeWidthPx,
  modRuntimeData,
  onModAction,
}) => {
  const { locale, t } = useMessages(rightDockChromeMessages);
  const enabledDockMods = useDockAvailableMods();
  const menuDockMods = useMemo(
    () =>
      enabledDockMods.filter(
        (entry) => !entry.manifest.hasBuiltInPanel && !entry.entry.builtInPanelId
      ),
    [enabledDockMods]
  );
  const fallbackModData = useMemo<ModRuntimeDataContext>(
    () => ({
      workspaceName: 'Workspace',
      workspaceChangedCount: 0,
      agentsTotalCount: 0,
      agentsRunningCount: 0,
      agentsNeedsYouCount: 0,
      threadsTotalCount: 0,
      threadsActiveTitle: t('noActiveThread'),
      quotasSummaryPct: null,
      quotasStatusTone: 'neutral',
      quotasActiveLabel: t('noData'),
      tasksPendingCount: 0,
      tasksInProgressCount: 0,
      tasksCompletedCount: 0,
      sessionElapsedLabel: '0m',
      skillsTotalCount: 0,
    }),
    [t]
  );
  const resolvedModData = modRuntimeData ?? fallbackModData;
  const resolvedModAction = useCallback(
    (action: ModWidgetAction) => {
      if (onModAction) {
        onModAction(action);
        return;
      }
      if (action.startsWith('panel.open:')) {
        const panelId = action.slice('panel.open:'.length);
        dispatchPanelCommand({
          type: 'panel.open',
          panelId,
          region: 'right-dock',
          source: 'mod-widget',
        });
      }
    },
    [onModAction]
  );
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const effectiveScopeKey: DockScopeKey = scopeKey ?? 'code';
  const effectiveScopeKeyRef = useRef<DockScopeKey>(effectiveScopeKey);
  effectiveScopeKeyRef.current = effectiveScopeKey;

  const scopeState = useDockScopeState(effectiveScopeKey);
  const tabs = scopeState.tabs;
  const activeTabId = scopeState.activeTabId;
  const isFullScreen = scopeState.isFullScreen;

  const setTabs = useCallback(
    (updater: React.SetStateAction<DockTabItem[]>, targetScope?: DockScopeKey) => {
      const target = targetScope ?? effectiveScopeKeyRef.current;
      updateDockScopeTabs(target, (prevTabs, prevActiveId) => {
        const nextTabs = typeof updater === 'function' ? updater(prevTabs) : updater;
        return { tabs: nextTabs, activeTabId: prevActiveId };
      });
    },
    []
  );

  const setActiveTabId = useCallback(
    (nextTabId: string, targetScope?: DockScopeKey) => {
      const target = targetScope ?? effectiveScopeKeyRef.current;
      updateDockScopeTabs(target, (prevTabs) => ({
        tabs: prevTabs,
        activeTabId: nextTabId,
      }));
    },
    []
  );

  const setIsFullScreen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setDockScopeFullScreen(effectiveScopeKeyRef.current, next);
    },
    []
  );

  const [requestedSubagentTarget, setRequestedSubagentTarget] =
    useState<OpenRightDockSubagentDetail | null>(null);
  const [liveSubagentsCount, setLiveSubagentsCount] = useState<number>(0);
  const [browserAttention, setBrowserAttention] = useState<{
    pendingCount: number;
    pausedCount: number;
    activeCount: number;
  }>({ pendingCount: 0, pausedCount: 0, activeCount: 0 });
  const [androidAttention, setAndroidAttention] = useState<{
    pausedCount: number;
    activeCount: number;
  }>({ pausedCount: 0, activeCount: 0 });
  const trackedSubagentThreadId = requestedSubagentTarget?.threadId ?? selectedThreadId;
  const trackedSubagentThreadIdRef = useRef<string | null>(trackedSubagentThreadId);
  trackedSubagentThreadIdRef.current = trackedSubagentThreadId;
  const prevSelectedThreadIdRef = useRef<string | null>(selectedThreadId);
  const selectedThreadIdRef = useRef<string | null>(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;
  const autoOpenedNativeSwarmsRef = useRef<Set<string>>(new Set());
  const materializedScopePairsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (prevSelectedThreadIdRef.current === selectedThreadId) return;
    prevSelectedThreadIdRef.current = selectedThreadId;
    setRequestedSubagentTarget((prev) => {
      if (!prev) return null;
      return prev.threadId === selectedThreadId ? prev : null;
    });
  }, [selectedThreadId]);

  useEffect(() => {
    const onThreadMaterialized = (e: Event) => {
      const detail = (e as CustomEvent<{ draftId?: string; realId?: string } | undefined>).detail;
      const draftId = detail?.draftId;
      const realId = detail?.realId;
      if (!draftId || !realId) return;
      const pairKey = `${resolveDockScopeKey('chat', draftId)}->${resolveDockScopeKey('chat', realId)}`;
      materializedScopePairsRef.current.add(pairKey);
      if (materializedScopePairsRef.current.size > 32) {
        const oldest = materializedScopePairsRef.current.values().next().value;
        if (oldest) materializedScopePairsRef.current.delete(oldest);
      }
      setRequestedSubagentTarget((prev) =>
        prev && prev.threadId === draftId ? { ...prev, threadId: realId } : prev
      );
      if (lastReportedSubagentThreadRef.current === draftId) {
        lastReportedSubagentThreadRef.current = realId;
      }
    };
    window.addEventListener('kite:thread-materialized', onThreadMaterialized);
    return () => window.removeEventListener('kite:thread-materialized', onThreadMaterialized);
  }, []);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    readStableViewportWidth(1366)
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      if (isViewportCollapsedOrHidden()) return;
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleResize);
    document.addEventListener('visibilitychange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleResize);
    };
  }, []);
  const layoutStructure = useEffectiveLayoutStructure();
  const effectiveLayoutId = (() => {
    if (activeLayoutId && activeLayoutId.trim()) return activeLayoutId.trim();
    const state = getActiveTemplateState();
    return state.previewTemplateManifest?.id ?? state.activeTemplate.id;
  })();
  const effectiveLayoutIdRef = useRef(effectiveLayoutId);
  effectiveLayoutIdRef.current = effectiveLayoutId;

  const effectiveSeedRatioPct = seededDockRatioPct ?? layoutStructure.proportions.dockRatioPct;
  const effectiveResizeWidthPx = layoutResizeWidthPx ?? layoutStructure.resizeOverrides.sideDockWidthPx;
  const storedPanelWidth = (() => {
    if (effectiveLayoutId !== 'default') {
      if (typeof effectiveResizeWidthPx === 'number' && Number.isFinite(effectiveResizeWidthPx)) {
        return computeResponsiveDockWidth(effectiveResizeWidthPx, viewportWidth);
      }
      if (typeof effectiveSeedRatioPct === 'number' && Number.isFinite(effectiveSeedRatioPct)) {
        return computeResponsiveDockWidth(
          Math.round((effectiveSeedRatioPct / 100) * viewportWidth),
          viewportWidth
        );
      }
    }
    return resolveScopedDockWidth(scopeState, viewportWidth);
  })();
  const effectivePanelWidth = storedPanelWidth;
  const [dragging, setDragging] = useState(false);
  const widthRef = useRef(effectivePanelWidth);
  if (!dragging) {
    widthRef.current = effectivePanelWidth;
  }
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const splitPrimaryRef = useRef<HTMLDivElement | null>(null);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const splitRatioRef = useRef(scopeState.sideDockSplit.ratioPct);
  if (!draggingSplit) {
    splitRatioRef.current = scopeState.sideDockSplit.ratioPct;
  }

  const [isNewTabMenuOpen, setIsNewTabMenuOpen] = useState(false);
  const [highlightedMenuId, setHighlightedMenuId] = useState<string | null>(null);

  useEffect(() => {
    setDragging(false);
    setIsNewTabMenuOpen(false);
  }, [effectiveScopeKey]);
  const [uiSidecars, setUiSidecars] = useState<SidecarStatusSnapshot[]>([]);
  const [mcpAppEntrypoints, setMcpAppEntrypoints] = useState<McpAppEntrypointDto[]>([]);
  const uiSidecarsRef = useRef<SidecarStatusSnapshot[]>(uiSidecars);
  uiSidecarsRef.current = uiSidecars;
  const asideRef = useRef<HTMLElement | null>(null);

  const [savedWorkspaceId, setSavedWorkspaceId] = useState<string | null>(() => {
    if (!visible || workspaceId || typeof window === 'undefined') return null;
    try {
      return window.localStorage.getItem('kite.selectedWorkspaceId');
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (!visible || workspaceId || typeof window === 'undefined') return;
    try {
      const next = window.localStorage.getItem('kite.selectedWorkspaceId');
      setSavedWorkspaceId((prev) => (prev === next ? prev : next));
    } catch {
      setSavedWorkspaceId(null);
    }
  }, [visible, workspaceId]);

  const effectiveWorkspaceId = useMemo(() => {
    if (workspaceId) return workspaceId;
    if (savedWorkspaceId && workspaces?.some((w) => w.id === savedWorkspaceId)) {
      return savedWorkspaceId;
    }
    return workspaces?.[0]?.id ?? null;
  }, [workspaceId, savedWorkspaceId, workspaces]);
  const effectiveWorkspaceIdRef = useRef<string | null>(effectiveWorkspaceId);
  effectiveWorkspaceIdRef.current = effectiveWorkspaceId;

  useEffect(() => {
    if (visible && !workspaceId && effectiveWorkspaceId && onSelectWorkspace) {
      onSelectWorkspace(effectiveWorkspaceId);
    }
  }, [visible, workspaceId, effectiveWorkspaceId, onSelectWorkspace]);

  // Park inactive thread browsers offscreen (keeping processes alive with trimmed memory),
  // and close dormant Code-mode browser surfaces belonging to inactive workspaces.
  useEffect(() => {
    if (!visible && !workspaceId && effectiveScopeKey === 'code') return;
    hideInactiveBrowserSurfaces(effectiveWorkspaceId, effectiveScopeKey);
    if (effectiveScopeKey === 'code') {
      void closeInactiveBrowserSurfaces(effectiveWorkspaceId);
    }
  }, [visible, workspaceId, effectiveWorkspaceId, effectiveScopeKey]);

  const refreshUiSidecars = useCallback(async () => {
    try {
      const sidecars = await listUiSidecars(effectiveWorkspaceId);
      setUiSidecars(sidecars);
      registerKnownSidecars(sidecars);
    } catch (err) {
      console.warn('[RightDock] Failed to load UI sidecars:', err);
    }
  }, [effectiveWorkspaceId]);

  const refreshMcpAppEntrypoints = useCallback(async () => {
    try {
      const entrypoints = await pluginMcpAppListEntrypoints(effectiveWorkspaceId);
      setMcpAppEntrypoints(entrypoints);
    } catch (err) {
      console.warn('[RightDock] Failed to load MCP App entrypoints:', err);
    }
  }, [effectiveWorkspaceId]);

  const lastSidecarsWorkspaceRef = useRef<string | null | undefined>(undefined);
  const lastReportedSubagentThreadRef = useRef<string | null>(null);

  useEffect(() => {
    void loadSubagentInspectorView().catch(() => {});
  }, []);

  useEffect(() => {
    if (!visible) return;
    if (lastSidecarsWorkspaceRef.current !== effectiveWorkspaceId || isNewTabMenuOpen) {
      lastSidecarsWorkspaceRef.current = effectiveWorkspaceId;
      void refreshUiSidecars();
    }
    const handlePluginsUpdated = () => {
      lastSidecarsWorkspaceRef.current = effectiveWorkspaceId;
      void refreshUiSidecars();
    };
    window.addEventListener('kite:plugins-updated', handlePluginsUpdated);
    return () => {
      window.removeEventListener('kite:plugins-updated', handlePluginsUpdated);
    };
  }, [visible, isNewTabMenuOpen, effectiveWorkspaceId, refreshUiSidecars]);

  useEffect(() => {
    if (!visible || !isNewTabMenuOpen) return;
    void refreshMcpAppEntrypoints();
    const handlePluginsUpdated = () => {
      void refreshMcpAppEntrypoints();
    };
    window.addEventListener('kite:plugins-updated', handlePluginsUpdated);
    return () => {
      window.removeEventListener('kite:plugins-updated', handlePluginsUpdated);
    };
  }, [visible, isNewTabMenuOpen, refreshMcpAppEntrypoints]);

  const panelMcpAppEntrypoints = useMemo(
    () => filterPanelMcpAppEntrypoints(mcpAppEntrypoints),
    [mcpAppEntrypoints]
  );

  const allMenuItems = useMemo(
    () => [
      ...builtInPanelRegistry.getStandardMenuPanels().map((def) => ({
        id: `std-${def.kind}`,
        kind: def.kind as StandardMenuTabKind,
        type: 'standard' as const,
      })),
      ...uiSidecars.map((s) => ({
        id: `sidecar-${s.namespacedId}`,
        sidecar: s,
        type: 'sidecar' as const,
      })),
      ...panelMcpAppEntrypoints.map((entry) => ({
        id: `mcp-app-${entry.id}`,
        entry,
        type: 'mcp-app' as const,
      })),
      ...menuDockMods.map((entry) => ({
        id: `mod-${entry.manifest.id}`,
        entry,
        type: 'mod' as const,
      })),
      {
        id: 'mod-explore',
        type: 'explore-mods' as const,
      },
    ],
    [uiSidecars, panelMcpAppEntrypoints, menuDockMods]
  );

  // Set inert on background siblings while maximized/fullscreen
  useLayoutEffect(() => {
    const el = asideRef.current;
    const parent = el?.parentElement;
    if (!isFullScreen || !el || !parent) return;

    const siblings = Array.from(parent.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        child !== el &&
        !child.classList.contains('app-browser-sidebar__spacer')
    );

    for (const s of siblings) {
      s.setAttribute('inert', '');
    }

    return () => {
      for (const s of siblings) {
        s.removeAttribute('inert');
      }
    };
  }, [isFullScreen]);

  // Sync native WebView2 bounds immediately on fullscreen layout commit (zero 1-frame lag).
  const prevFullScreenRef = useRef(isFullScreen);
  useLayoutEffect(() => {
    if (prevFullScreenRef.current === isFullScreen) return;
    prevFullScreenRef.current = isFullScreen;
    invalidateBrowserChromeRectCache();
    window.dispatchEvent(
      new CustomEvent(BROWSER_DRAG_BOUNDS_EVENT, { detail: { forceFullPresent: true } })
    );
  }, [isFullScreen]);

  // Handle Escape key to exit fullscreen
  useEffect(() => {
    if (!isFullScreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullScreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullScreen]);

  // Live running / waiting / unread summary emitted by the unified Agents view
  const [agentsDockSummary, setAgentsDockSummary] = useState<{
    runningCount: number;
    waitingCount: number;
    unreadCount: number;
  }>({ runningCount: 0, waitingCount: 0, unreadCount: 0 });

  useEffect(() => {
    const onAgentsSummary = (e: Event) => {
      const custom = e as CustomEvent<{
        runningCount?: number;
        waitingCount?: number;
        unreadCount?: number;
      }>;
      const d = custom.detail;
      if (!d) return;
      setAgentsDockSummary((prev) => {
        const nextRunning =
          typeof d.runningCount === 'number' ? Math.max(0, d.runningCount) : prev.runningCount;
        const nextWaiting =
          typeof d.waitingCount === 'number' ? Math.max(0, d.waitingCount) : prev.waitingCount;
        const nextUnread =
          typeof d.unreadCount === 'number' ? Math.max(0, d.unreadCount) : prev.unreadCount;
        if (
          prev.runningCount === nextRunning &&
          prev.waitingCount === nextWaiting &&
          prev.unreadCount === nextUnread
        ) {
          return prev;
        }
        return {
          runningCount: nextRunning,
          waitingCount: nextWaiting,
          unreadCount: nextUnread,
        };
      });
    };
    window.addEventListener('kite:agents-dock-summary', onAgentsSummary);
    return () => {
      window.removeEventListener('kite:agents-dock-summary', onAgentsSummary);
    };
  }, []);

  const [requestedVoiceCallId, setRequestedVoiceCallId] = useState<string | null>(null);
  const [requestedVoiceThreadId, setRequestedVoiceThreadId] = useState<string | null>(null);

  useEffect(() => {
    const applyVoiceTranscriptRequest = (detail?: PendingVoiceTranscriptRequest | null) => {
      if (detail?.callId !== undefined) {
        setRequestedVoiceCallId(detail.callId ?? null);
      }
      if (detail?.threadId !== undefined) {
        setRequestedVoiceThreadId(detail.threadId ?? null);
      }
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'voice-transcript')) {
          return [...prev, { id: 'voice-transcript', kind: 'voice-transcript' }];
        }
        return prev;
      });
      setActiveTabId('voice-transcript');
    };

    const handleOpenVoiceTranscript = (e: Event) => {
      const custom = e as CustomEvent<PendingVoiceTranscriptRequest>;
      consumePendingVoiceTranscriptRequest();
      applyVoiceTranscriptRequest(custom.detail);
    };

    const pending = consumePendingVoiceTranscriptRequest();
    if (pending) {
      applyVoiceTranscriptRequest(pending);
    }
    window.addEventListener('kite:open-voice-transcript', handleOpenVoiceTranscript);
    return () => window.removeEventListener('kite:open-voice-transcript', handleOpenVoiceTranscript);
  }, []);

  const handleOpenFile = useCallback(() => {
    setTabs((prev) => {
      if (!prev.some((t) => t.id === 'files')) {
        return [...prev, { id: 'files', kind: 'files' }];
      }
      return prev;
    });
    setActiveTabId('files');
  }, [setTabs, setActiveTabId]);

  // Listen for open-right-dock-file to switch to the files tab
  useEffect(() => {
    const onLegacyOpenFile = () => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_FILE_EVENT)) return;
      handleOpenFile();
    };
    if (peekPendingFilePreview()) {
      handleOpenFile();
    }
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacyOpenFile);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacyOpenFile);
  }, [handleOpenFile]);

  // Listen for open-right-dock-tasks to switch to or open the tasks tab
  useEffect(() => {
    const handleOpenTasks = () => {
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'tasks')) {
          return [...prev, { id: 'tasks', kind: 'tasks' }];
        }
        return prev;
      });
      setActiveTabId('tasks');
    };
    window.addEventListener('kite:open-right-dock-tasks', handleOpenTasks);
    return () => window.removeEventListener('kite:open-right-dock-tasks', handleOpenTasks);
  }, [setTabs, setActiveTabId]);

  const applyBrowserRequest = useCallback(
    (detail?: OpenBrowserInDockRequest) => {
      const targetThreadId = detail?.threadId ?? detail?.surface?.ownerThreadId ?? null;
      const isCodeActive = effectiveScopeKeyRef.current === 'code';
      const isAgentSurfaceReveal = Boolean(detail?.surface || detail?.surfaceId);
      const targetScope: DockScopeKey =
        targetThreadId && !(isCodeActive && isAgentSurfaceReveal)
          ? resolveDockScopeKey('chat', targetThreadId)
          : effectiveScopeKeyRef.current;

      ensureDockScopeTab(targetScope, { id: 'browser', kind: 'browser' }, { activate: true });

      if (detail?.surface || detail?.surfaceId) {
        if (targetScope === effectiveScopeKeyRef.current) {
          requestAttachBrowserSurface({
            surfaceId: detail.surfaceId,
            surface: detail.surface,
            ownerThreadId: isCodeActive ? null : targetThreadId,
            scopeKey: targetScope,
          });
        } else if (detail.surface) {
          const targetWorkspaceId = detail.workspaceId ?? effectiveWorkspaceId;
          const session = getBrowserSurfaceSession(targetWorkspaceId, targetScope);
          void session.attachSurface(detail.surface);
        }
      } else if (detail?.url) {
        const targetWorkspaceId = detail?.workspaceId ?? effectiveWorkspaceId;
        const session = getBrowserSurfaceSession(targetWorkspaceId, targetScope);
        void session.openAddress(detail.url);
      }
    },
    [effectiveWorkspaceId]
  );

  // Listen for open-right-dock-browser event to switch to or open the browser tab and load URL or attach agent surface
  useEffect(() => {
    const handleOpenBrowser = (e: Event) => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_BROWSER_EVENT)) return;
      const custom = e as CustomEvent<OpenBrowserInDockRequest>;
      consumePendingBrowserRequest();
      applyBrowserRequest(custom.detail);
    };

    const pendingBrowser = consumePendingBrowserRequest();
    if (pendingBrowser) {
      applyBrowserRequest(pendingBrowser);
    }

    window.addEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, handleOpenBrowser);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, handleOpenBrowser);
  }, [applyBrowserRequest]);

  const tabsRef = useRef<DockTabItem[]>(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef<string>(activeTabId);
  activeTabIdRef.current = activeTabId;

  const openOrFocusSidecarTab = useCallback((detail: OpenRightDockSidecarDetail) => {
    const rawId = detail.sidecarId?.trim();
    if (!rawId) return;

    const known = uiSidecarsRef.current;
    let matched = known.find(
      (s) =>
        s.namespacedId.toLowerCase() === rawId.toLowerCase() ||
        s.sidecarId.toLowerCase() === rawId.toLowerCase()
    );
    let resolvedViewPath = detail.viewPath;

    if (!matched && rawId.includes('/')) {
      const [head, ...rest] = rawId.split('/');
      const shortMatch = known.find((s) => s.sidecarId.toLowerCase() === head.toLowerCase());
      if (shortMatch) {
        matched = shortMatch;
        const prefix = `/${rest.join('/')}`;
        if (!resolvedViewPath || resolvedViewPath === '/') {
          resolvedViewPath = prefix;
        }
      }
    }

    const resolvedSidecarId = matched?.namespacedId ?? rawId;
    const defaultTabId = `sidecar:${resolvedSidecarId}`;
    const resolvedTitle =
      detail.title?.trim() ||
      matched?.views[0]?.title?.trim() ||
      matched?.displayName?.trim() ||
      null;
    const nextViewPath = resolvedViewPath ?? matched?.views[0]?.path ?? '/';

    const existingCurrent = tabsRef.current.find(
      (t) =>
        t.id === defaultTabId ||
        (t.kind === 'sidecar' &&
          matched &&
          (t.sidecarId?.toLowerCase() === matched.namespacedId.toLowerCase() ||
            t.sidecarId?.toLowerCase() === matched.sidecarId.toLowerCase()))
    );
    const targetTabId = existingCurrent?.id ?? defaultTabId;

    setTabs((prev) => {
      const existing = prev.find((t) => t.id === targetTabId);
      if (existing) {
        const updatedViewPath = resolvedViewPath ?? existing.viewPath ?? nextViewPath;
        const updatedTitle = detail.title?.trim() || existing.title || resolvedTitle;
        if (updatedViewPath === existing.viewPath && updatedTitle === existing.title) {
          return prev;
        }
        return prev.map((t) =>
          t.id === existing.id
            ? { ...t, viewPath: updatedViewPath, title: updatedTitle }
            : t
        );
      }
      return [
        ...prev,
        {
          id: defaultTabId,
          kind: 'sidecar',
          sidecarId: resolvedSidecarId,
          viewPath: nextViewPath,
          title: resolvedTitle,
        },
      ];
    });
    setActiveTabId(targetTabId);
  }, []);

  // Listen for open-right-dock-sidecar event and consume any queued mount request
  useEffect(() => {
    const handleOpenSidecar = (e: Event) => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_SIDECAR_EVENT)) return;
      const custom = e as CustomEvent<OpenRightDockSidecarDetail>;
      consumePendingSidecarRequest();
      if (custom.detail?.sidecarId) {
        openOrFocusSidecarTab(custom.detail);
      }
    };

    const pendingSidecar = consumePendingSidecarRequest();
    if (pendingSidecar?.sidecarId) {
      openOrFocusSidecarTab(pendingSidecar);
    }

    window.addEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handleOpenSidecar);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handleOpenSidecar);
  }, [openOrFocusSidecarTab]);

  // Listen for open-right-dock-diffs event to switch to or open diffs tab
  useEffect(() => {
    const handleOpenDiffs = () => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_DIFFS_EVENT)) return;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'diffs')) {
          return [...prev, { id: 'diffs', kind: 'diffs' }];
        }
        return prev;
      });
      setActiveTabId('diffs');
    };
    if (peekPendingDiffPreview()) {
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'diffs')) {
          return [...prev, { id: 'diffs', kind: 'diffs' }];
        }
        return prev;
      });
      setActiveTabId('diffs');
    }
    window.addEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, handleOpenDiffs);
    window.addEventListener(OPEN_DIFFS_EVENT, handleOpenDiffs);
    return () => {
      window.removeEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, handleOpenDiffs);
      window.removeEventListener(OPEN_DIFFS_EVENT, handleOpenDiffs);
    };
  }, [setTabs, setActiveTabId]);

  // Shortcut Ctrl+Alt+D to open or focus diffs tab, Ctrl+Alt+S for pinned Agents tab
  useEffect(() => {
    const handleOpenAgents = (e?: Event) => {
      const custom = e as CustomEvent<OpenRightDockSubagentDetail> | undefined;
      const pending = consumePendingSubagentRequest();
      const target = custom?.detail ?? pending ?? null;
      if (target) {
        setRequestedSubagentTarget(target);
      }
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'agents')) {
          return [{ id: 'agents', kind: 'agents' }, ...prev];
        }
        return prev;
      });
      setActiveTabId('agents');
    };

    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault();
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'diffs',
          region: 'right-dock',
          source: 'shortcut',
        });
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'agents',
          region: 'right-dock',
          source: 'shortcut',
        });
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 't' || e.key === 'T')) {
        const isLinux =
          typeof navigator !== 'undefined' &&
          /linux/i.test(navigator.platform || navigator.userAgent || '');
        if (isLinux) return;
        e.preventDefault();
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'terminal',
          region: 'right-dock',
          source: 'shortcut',
        });
      }
    };
    const handleSubagentCount = (e: Event) => {
      const custom = e as CustomEvent<{ threadId?: string; count?: number }>;
      const incomingThreadId = custom.detail?.threadId;
      if (incomingThreadId && incomingThreadId !== trackedSubagentThreadIdRef.current) {
        return;
      }
      if (typeof custom.detail?.count === 'number') {
        lastReportedSubagentThreadRef.current =
          incomingThreadId ?? trackedSubagentThreadIdRef.current;
        setLiveSubagentsCount(Math.max(0, custom.detail.count));
      }
    };

    const pendingOnMount = consumePendingSubagentRequest();
    if (pendingOnMount) {
      setRequestedSubagentTarget(pendingOnMount);
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'agents')) {
          return [{ id: 'agents', kind: 'agents' }, ...prev];
        }
        return prev;
      });
      setActiveTabId('agents');
    }

    window.addEventListener('keydown', handleGlobalShortcuts);
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, handleOpenSubagent);
    window.addEventListener('kite:subagent-activity-count', handleSubagentCount);
    return () => {
      window.removeEventListener('keydown', handleGlobalShortcuts);
      window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, handleOpenSubagent);
      window.removeEventListener('kite:subagent-activity-count', handleSubagentCount);
    };

    function handleOpenSubagent(e: Event) {
      handleOpenAgents(e);
    }
  }, []);

  // Track browser approval requests, auth pauses, and active agent tabs for tab badge.
  useEffect(() => {
    const onBrowserAttention = (e: Event) => {
      const custom = e as CustomEvent<{
        pendingCount?: number;
        pausedCount?: number;
        activeCount?: number;
      }>;
      const d = custom.detail;
      if (!d) return;
      setBrowserAttention((prev) => ({
        pendingCount: typeof d.pendingCount === 'number' ? Math.max(0, d.pendingCount) : prev.pendingCount,
        pausedCount: typeof d.pausedCount === 'number' ? Math.max(0, d.pausedCount) : prev.pausedCount,
        activeCount: typeof d.activeCount === 'number' ? Math.max(0, d.activeCount) : prev.activeCount,
      }));
    };
    window.addEventListener('kite:browser-attention-count', onBrowserAttention);

    let active = true;
    const unlisteners: Array<() => void> = [];
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      const refreshPending = async () => {
        try {
          if (typeof listBrowserApprovals === 'function') {
            const res = await listBrowserApprovals();
            if (active) {
              setBrowserAttention((prev) => ({
                ...prev,
                pendingCount: Array.isArray(res?.pending) ? res.pending.length : 0,
              }));
            }
          }
        } catch (err) {
          console.warn('[RightDock] Failed to query pending browser approvals:', err);
        }
      };
      void refreshPending();
      void listen<PendingBrowserApproval>('browser:approval-requested', () => {
        if (active) void refreshPending();
      })
        .then((stop) => {
          if (active) unlisteners.push(stop);
          else stop();
        })
        .catch((err) => {
          console.warn('[RightDock] Failed to listen browser:approval-requested:', err);
        });
      void listen<unknown>('browser:approval-resolved', () => {
        if (active) void refreshPending();
      })
        .then((stop) => {
          if (active) unlisteners.push(stop);
          else stop();
        })
        .catch((err) => {
          console.warn('[RightDock] Failed to listen browser:approval-resolved:', err);
        });
    }

    return () => {
      active = false;
      window.removeEventListener('kite:browser-attention-count', onBrowserAttention);
      for (const stop of unlisteners) stop();
    };
  }, []);

  // Track Android QA live agent activity and auth pauses for the Device Hub sidecar tab badge.
  useEffect(() => {
    const onAndroidAttention = (e: Event) => {
      const custom = e as CustomEvent<{ activeCount?: number; pausedCount?: number }>;
      const d = custom.detail;
      if (!d) return;
      setAndroidAttention((prev) => ({
        pausedCount: typeof d.pausedCount === 'number' ? Math.max(0, d.pausedCount) : prev.pausedCount,
        activeCount: typeof d.activeCount === 'number' ? Math.max(0, d.activeCount) : prev.activeCount,
      }));
    };
    window.addEventListener('kite:android-attention-count', onAndroidAttention);

    let active = true;
    let unlistenAndroid: (() => void) | null = null;
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      const applyPayload = (payload?: Partial<AndroidQaStateResponse> | null) => {
        if (!active || !payload) return;
        const list = Array.isArray(payload.sessions) ? payload.sessions : [];
        const pausedCount =
          typeof payload.pausedCount === 'number'
            ? Math.max(0, payload.pausedCount)
            : list.filter((s) => s.pausedForAuth).length;
        const activeCount =
          typeof payload.activeCount === 'number'
            ? Math.max(0, payload.activeCount)
            : list.filter((s) => s.agentActive && !s.takeoverRequested && !s.pausedForAuth).length;
        setAndroidAttention({ pausedCount, activeCount });
      };
      if (typeof getAndroidQaState === 'function') {
        void getAndroidQaState()
          .then((res) => applyPayload(res))
          .catch((err) => {
            console.warn('[RightDock] Failed to query Android QA state:', err);
          });
      }
      void listen<AndroidQaStateResponse>('android:session-updated', (ev) => {
        applyPayload(ev.payload);
      })
        .then((stop) => {
          if (active) unlistenAndroid = stop;
          else stop();
        })
        .catch((err) => {
          console.warn('[RightDock] Failed to listen android:session-updated:', err);
        });
    }

    return () => {
      active = false;
      window.removeEventListener('kite:android-attention-count', onAndroidAttention);
      unlistenAndroid?.();
    };
  }, []);

  // Auto-reveal the native Swarm sidecar pane once per swarmId when a native swarm starts on the active thread.
  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return;
    }
    let active = true;
    let unlistenSwarm: (() => void) | null = null;
    void listen<{
      kind?: string;
      threadId?: string;
      swarmState?: { swarmId?: string; engine?: 'native' | 'kite' | null };
    }>('chat-swarm-event', (ev) => {
      if (!active) return;
      const payload = ev.payload;
      if (!payload || payload.kind !== 'swarmStateUpdated') return;
      if (!payload.threadId || payload.threadId !== selectedThreadIdRef.current) return;
      if (payload.swarmState?.engine !== 'native') return;
      const swarmId = payload.swarmState.swarmId?.trim();
      if (!swarmId || autoOpenedNativeSwarmsRef.current.has(swarmId)) return;
      autoOpenedNativeSwarmsRef.current.add(swarmId);
      openSidecarInRightDock({
        sidecarId: NATIVE_SWARM_SIDECAR_ID,
        title: 'Swarm',
        workspaceId: effectiveWorkspaceIdRef.current,
      });
    })
      .then((stop) => {
        if (active) unlistenSwarm = stop;
        else stop();
      })
      .catch((err) => {
        console.warn('[RightDock] Failed to listen chat-swarm-event:', err);
      });
    return () => {
      active = false;
      unlistenSwarm?.();
    };
  }, []);

  // Sync live subagents running count for the active thread in Tauri sessions.
  // Deferred slightly and skipped when hidden or already reported via live events
  // so thread switches never trigger duplicate full-thread IPC downloads.
  useEffect(() => {
    if (activeSubagentsCount !== undefined) return;
    setLiveSubagentsCount(0);
    if (!visible || !trackedSubagentThreadId) {
      return;
    }
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return;
    }
    let cancelled = false;
    const targetThreadId = trackedSubagentThreadId;
    const timer = window.setTimeout(() => {
      if (cancelled || lastReportedSubagentThreadRef.current === targetThreadId) {
        return;
      }
      void loadChatThread(targetThreadId)
        .then((thread) => {
          if (!cancelled && trackedSubagentThreadIdRef.current === targetThreadId) {
            setLiveSubagentsCount(countRunningSubagents(thread));
          }
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn('[RightDock] Failed to load chat thread for subagent count:', err);
          }
        });
    }, SUBAGENT_COUNT_FALLBACK_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [visible, trackedSubagentThreadId, activeSubagentsCount]);

  // Scoped dock persistence is owned synchronously by dockScopeStore.

  // Tab Drag & Drop state
  const tabElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const tabsContainerRef = useRef<HTMLDivElement>(null);
  const tabButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pointerDownTargetRef = useRef<{ id: string; x: number } | null>(null);

  const [settling, setSettling] = useState<{ id: string; offset: number; phase: 'from' | 'to' } | null>(null);
  const dragRef = useRef<{ id: string; from: number; boxes: TabBox[]; originX: number; startX: number; dx: number; scale: number; slot: number } | null>(null);
  const [activeDrag, setActiveDrag] = useState<{ id: string; from: number; boxes: TabBox[]; originX: number; startX: number; dx: number; scale: number; slot: number } | null>(null);

  const didDragRef = useRef(false);
  const focusPendingTabIdRef = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const canReorder = tabs.length > 1;

  const cancelDrag = useCallback(() => {
    dragRef.current = null;
    setActiveDrag(null);
  }, []);

  const moveTab = useCallback((id: string, targetSlot: number) => {
    setTabs((prev) => {
      const fromIndex = prev.findIndex((t) => t.id === id);
      if (fromIndex === -1 || targetSlot < 0 || targetSlot >= prev.length || fromIndex === targetSlot) return prev;
      const next = [...prev];
      const [removed] = next.splice(fromIndex, 1);
      next.splice(targetSlot, 0, removed);
      return next;
    });
  }, []);

  const dragHook = usePointerDrag({
    enabled: canReorder,
    ignoreSelector: '.side-panel-tab__close',
    onStart: (pos) => {
      const target = pointerDownTargetRef.current;
      const from = tabs.findIndex((t) => t.id === target?.id);
      if (!target || from < 0) return;

      const container = tabsContainerRef.current;
      const containerRect = container?.getBoundingClientRect();
      const scaleRaw = containerRect && container ? containerRect.width / container.offsetWidth : 1;
      const scale = Number.isFinite(scaleRaw) && scaleRaw > 0 ? scaleRaw : 1;

      const boxes: TabBox[] = tabs.map((t) => {
        const rect = tabElementsRef.current.get(t.id)?.getBoundingClientRect();
        return { left: (rect?.left ?? 0) / scale, width: (rect?.width ?? 0) / scale };
      });

      const originX = (containerRect?.left ?? 0) / scale - (container?.scrollLeft ?? 0);
      const dragInfo = { id: target.id, from, boxes, originX, startX: target.x, dx: (pos.clientX - target.x) / scale, scale, slot: from };

      setSettling(null);
      dragRef.current = dragInfo;
      setActiveDrag(dragInfo);
    },
    onMove: (pos) => {
      const current = dragRef.current;
      if (!current) return;
      const dx = (pos.clientX - current.startX) / current.scale;
      const currentBox = current.boxes[current.from];
      const slot = calculateSlot(current.boxes, current.from, currentBox.left + currentBox.width / 2 + dx);
      const next = { ...current, dx, slot };
      dragRef.current = next;
      setActiveDrag(next);
    },
    onEnd: () => {
      const current = dragRef.current;
      cancelDrag();
      if (!current) return;

      didDragRef.current = true;
      window.setTimeout(() => { didDragRef.current = false; }, 0);
      if (current.slot === current.from) return;

      const startOffset = current.boxes[current.from].left + clampDragOffset(current.boxes, current.from, current.dx);
      const targetOffset = calculateSlotLeft(current.boxes, current.from, current.slot);
      setSettling({ id: current.id, offset: startOffset - targetOffset, phase: 'from' });
      moveTab(current.id, current.slot);
    },
    onCancel: cancelDrag,
  });

  // Settling animation effect
  useEffect(() => {
    if (settling === null) return;
    if (settling.phase === 'from') {
      const frame = window.requestAnimationFrame(() => {
        setSettling((prev) => (prev === null ? null : { ...prev, phase: 'to' }));
      });
      return () => window.cancelAnimationFrame(frame);
    }
    const timer = window.setTimeout(() => setSettling(null), 400);
    return () => window.clearTimeout(timer);
  }, [settling]);

  // Focus pending tab on keyboard move
  useEffect(() => {
    const pendingId = focusPendingTabIdRef.current;
    if (pendingId !== null) {
      focusPendingTabIdRef.current = null;
      tabButtonRefs.current.get(pendingId)?.focus();
    }
  });

  // Keep the active tab scrolled into view inside the horizontal tab strip (including on resize)
  useEffect(() => {
    if (!visible || !activeTabId) return;
    const scrollActiveIntoView = () => {
      const activeEl = tabElementsRef.current.get(activeTabId);
      if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      }
    };
    scrollActiveIntoView();
    const container = tabsContainerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      scrollActiveIntoView();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [visible, activeTabId, tabs.length, viewportWidth, isFullScreen]);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      const currentTabs = tabsRef.current;
      const closingTab = currentTabs.find((t) => t.id === tabId);
      const targetSidecarId =
        closingTab?.kind === 'sidecar' && closingTab.sidecarId
          ? closingTab.sidecarId
          : null;
      const shouldStopSidecar =
        targetSidecarId !== null &&
        !currentTabs.some(
          (t) =>
            t.id !== tabId &&
            t.kind === 'sidecar' &&
            t.sidecarId === targetSidecarId
        );

      updateDockScopeTabs(effectiveScopeKeyRef.current, (prev, prevActiveId) => {
        const tabIndex = prev.findIndex((t) => t.id === tabId);
        if (tabIndex === -1) return { tabs: prev, activeTabId: prevActiveId };
        const next = prev.filter((t) => t.id !== tabId);
        let nextActiveId = prevActiveId;
        if (prevActiveId === tabId) {
          const fallbackIdx = Math.max(0, tabIndex - 1);
          const fallbackTab = next[fallbackIdx] || next[0];
          if (fallbackTab) nextActiveId = fallbackTab.id;
        }
        return { tabs: next, activeTabId: nextActiveId };
      });
      // Closing a terminal tab deterministically releases its ConPTY session.
      if (closingTab?.kind === 'terminal' && closingTab.terminalSessionId) {
        releaseTerminal(closingTab.terminalSessionId);
      }
      // Closing the browser tab tears down only this scope's native WebView2 surface(s).
      if (tabId === 'browser') {
        const closingScope = effectiveScopeKeyRef.current;
        void closeBrowserScopeSurfaces(effectiveWorkspaceId, closingScope);
        if (closingScope === 'code') {
          void closeInactiveBrowserSurfaces(effectiveWorkspaceId);
        }
      }
      // Closing the last tab for a UI sidecar stops it to free memory and loopback ports.
      if (shouldStopSidecar && targetSidecarId) {
        void runSidecarAction(targetSidecarId, 'stop', {
          workspaceId: effectiveWorkspaceId,
        })
          .then(() => {
            void refreshUiSidecars();
          })
          .catch((err) => {
            console.warn(`[RightDock] Failed to stop closed sidecar ${targetSidecarId}:`, err);
          });
      }
    },
    [effectiveWorkspaceId, refreshUiSidecars]
  );

  // Unified Panel Command Bus subscription
  useEffect(() => {
    const resolveTargetTabId = (cmd: Exclude<ResolvedPanelCommand, { type: 'dock.toggle' }>) => {
      if (cmd.tabId) return cmd.tabId;
      return cmd.definition.id;
    };

    const openOrFocusFromCommand = (
      cmd: Exclude<ResolvedPanelCommand, { type: 'dock.toggle' | 'panel.close' }>
    ) => {
      const def = cmd.definition;
      const payload = cmd.payload;

      if (def.id === 'browser') {
        const pending = consumePendingBrowserRequest();
        const detail = (pending ?? payload) as OpenBrowserInDockRequest | undefined;
        applyBrowserRequest(detail);
        return;
      }

      if (def.id === 'sidecar') {
        const pending = consumePendingSidecarRequest();
        const detail = (pending ?? payload) as OpenRightDockSidecarDetail | undefined;
        if (detail?.sidecarId) {
          openOrFocusSidecarTab(detail);
          return;
        }
        if (cmd.tabId && tabsRef.current.some((t) => t.id === cmd.tabId)) {
          setActiveTabId(cmd.tabId);
        }
        return;
      }

      if (def.id === 'agents') {
        if (payload && typeof payload.threadId === 'string') {
          setRequestedSubagentTarget(payload as unknown as OpenRightDockSubagentDetail);
        }
        setTabs((prev) => {
          if (!prev.some((t) => t.id === 'agents')) {
            return [{ id: 'agents', kind: 'agents' }, ...prev];
          }
          return prev;
        });
        setActiveTabId('agents');
        return;
      }

      if (def.id === 'voice-transcript') {
        if (payload) {
          if (payload.callId !== undefined) {
            setRequestedVoiceCallId((payload.callId as string | null) ?? null);
          }
          if (payload.threadId !== undefined) {
            setRequestedVoiceThreadId((payload.threadId as string | null) ?? null);
          }
        }
      }

      if (def.id === 'mcp-app') {
        if (cmd.tabId && tabsRef.current.some((t) => t.id === cmd.tabId)) {
          setActiveTabId(cmd.tabId);
        }
        return;
      }

      if (def.id === 'terminal') {
        if (cmd.tabId && tabsRef.current.some((t) => t.id === cmd.tabId)) {
          setActiveTabId(cmd.tabId);
          return;
        }
        const alwaysCreate =
          cmd.type === 'panel.open' &&
          cmd.source !== 'shortcut' &&
          payload?.alwaysCreate !== false;
        openOrCreateDockTerminalTab(effectiveScopeKeyRef.current, {
          alwaysCreate,
          engine: typeof payload?.engine === 'string' ? payload.engine : undefined,
          title: typeof payload?.title === 'string' ? payload.title : undefined,
        });
        return;
      }

      const tabId = def.id;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) {
          return [...prev, { id: tabId, kind: def.kind }];
        }
        return prev;
      });
      setActiveTabId(tabId);
    };

    return subscribePanelCommands((cmd) => {
      if (cmd.region !== 'right-dock') return;

      if (cmd.type === 'dock.toggle') {
        if (cmd.visible === false || (cmd.visible === undefined && visibleRef.current)) {
          onCloseRef.current?.();
        }
        return;
      }

      const targetTabId = resolveTargetTabId(cmd);

      if (cmd.type === 'panel.close') {
        if (!cmd.definition.pinned && cmd.definition.closable !== false) {
          handleCloseTab(targetTabId);
        }
        return;
      }

      if (cmd.type === 'panel.toggle') {
        if (cmd.definition.id === 'terminal' && !cmd.tabId) {
          const active = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
          if (active?.kind === 'terminal') {
            handleCloseTab(active.id);
            return;
          }
          openOrCreateDockTerminalTab(effectiveScopeKeyRef.current, { alwaysCreate: false });
          return;
        }
        const isOpenAndActive =
          tabsRef.current.some((t) => t.id === targetTabId) &&
          activeTabIdRef.current === targetTabId;
        if (isOpenAndActive && !cmd.definition.pinned && cmd.definition.closable !== false) {
          handleCloseTab(targetTabId);
          return;
        }
        openOrFocusFromCommand(cmd);
        return;
      }

      if (cmd.type === 'panel.focus') {
        if (tabsRef.current.some((t) => t.id === targetTabId)) {
          setActiveTabId(targetTabId);
          return;
        }
        openOrFocusFromCommand(cmd);
        return;
      }

      openOrFocusFromCommand(cmd);
    });
  }, [applyBrowserRequest, handleCloseTab, openOrFocusSidecarTab, setTabs, setActiveTabId]);

  const handleRenameTerminalTab = useCallback((tabId: string, nextTitle: string) => {
    updateDockTerminalTab(effectiveScopeKeyRef.current, tabId, { title: nextTitle });
  }, []);

  const handleChangeTerminalEngine = useCallback(
    (tabId: string, currentSessionId: string, nextEngine: string) => {
      const trimmed = nextEngine.trim();
      if (!trimmed) return;
      releaseTerminal(currentSessionId);
      const nextSessionId = `dock-term-${
        typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      }`;
      updateDockTerminalTab(effectiveScopeKeyRef.current, tabId, {
        terminalEngine: trimmed,
        terminalSessionId: nextSessionId,
      });
    },
    []
  );

  const handleNewTerminalTab = useCallback(() => {
    openOrCreateDockTerminalTab(effectiveScopeKeyRef.current, { alwaysCreate: true });
  }, []);

  const handleOpenStandardTab = (kind: StandardMenuTabKind) => {
    dispatchPanelCommand({
      type: 'panel.open',
      panelId: kind,
      region: 'right-dock',
      source: 'new-tab-menu',
    });
    setIsNewTabMenuOpen(false);
  };

  const handleOpenSidecarTab = useCallback(
    (sidecar: SidecarStatusSnapshot) => {
      openOrFocusSidecarTab({
        sidecarId: sidecar.namespacedId || sidecar.sidecarId,
        viewPath: sidecar.views[0]?.path ?? '/',
        title: sidecar.views[0]?.title?.trim() || sidecar.displayName || sidecar.sidecarId,
        workspaceId: effectiveWorkspaceId,
      });
      setIsNewTabMenuOpen(false);
    },
    [effectiveWorkspaceId, openOrFocusSidecarTab]
  );

  const handleOpenMcpAppTab = useCallback(
    (entry: McpAppEntrypointDto) => {
      const tabId = `mcp-app:${entry.serverName}:${entry.toolName}`;
      const tabTitle = entry.title?.trim() || entry.toolName;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) {
          return [
            ...prev,
            {
              id: tabId,
              kind: 'mcp-app',
              title: tabTitle,
              mcpAppSpec: {
                serverName: entry.serverName,
                toolName: entry.toolName,
                resourceUri: entry.resourceUri,
                title: tabTitle,
              },
            },
          ];
        }
        return prev;
      });
      setActiveTabId(tabId);
      setIsNewTabMenuOpen(false);
    },
    []
  );

  const handleOpenModTab = useCallback((entry: ActiveRegionMod) => {
    const tabId = `mod:${entry.manifest.id}`;
    setTabs((prev) => {
      if (!prev.some((t) => t.id === tabId)) {
        return [
          ...prev,
          {
            id: tabId,
            kind: 'mod',
            modId: entry.manifest.id,
            title: entry.manifest.name,
          },
        ];
      }
      return prev;
    });
    setActiveTabId(tabId);
    setIsNewTabMenuOpen(false);
  }, []);

  const handleExploreMods = useCallback(() => {
    setIsNewTabMenuOpen(false);
    try {
      localStorage.setItem('kite.settingsTab', 'layouts-mods');
      localStorage.setItem('kite.gallery.initialPillar', 'mods');
      localStorage.setItem('kite.gallery.initialSubTab', 'gallery');
    } catch {
      // localStorage may be unavailable; the dispatched settings intent still routes cleanly.
    }
    dispatchModIntent('settings.open:customizations', {
      explicitUserGesture: true,
      sourceModId: 'dock-new-tab-menu',
      onLegacyAction: resolvedModAction,
    });
  }, [resolvedModAction]);

  // Open an installed Mod tab when requested from a sidebar or status-bar projection
  useEffect(() => {
    const onOpenModRequest = (event: Event) => {
      const modId = (event as CustomEvent<{ modId?: string } | undefined>).detail?.modId?.trim();
      if (!modId) return;
      const entry = getRegisteredModById(modId);
      if (!entry) return;
      const tabId = `mod:${entry.manifest.id}`;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) {
          return [
            ...prev,
            {
              id: tabId,
              kind: 'mod',
              modId: entry.manifest.id,
              title: entry.manifest.name,
            },
          ];
        }
        return prev;
      });
      setActiveTabId(tabId);
    };

    const onModRegistryChanged = () => {
      updateDockScopeTabs(effectiveScopeKeyRef.current, (prev, prevActiveId) => {
        const next = prev.filter(
          (tab) => tab.kind !== 'mod' || (Boolean(tab.modId) && Boolean(getRegisteredModById(tab.modId!)))
        );
        if (next.length === prev.length) return { tabs: prev, activeTabId: prevActiveId };
        const nextActive = next.some((tab) => tab.id === prevActiveId)
          ? prevActiveId
          : (next[0]?.id ?? 'agents');
        return { tabs: next, activeTabId: nextActive };
      });
    };

    window.addEventListener(OPEN_MOD_TAB_EVENT, onOpenModRequest);
    window.addEventListener(MOD_REGISTRY_CHANGED_EVENT, onModRegistryChanged);
    return () => {
      window.removeEventListener(OPEN_MOD_TAB_EVENT, onOpenModRequest);
      window.removeEventListener(MOD_REGISTRY_CHANGED_EVENT, onModRegistryChanged);
    };
  }, [setTabs, setActiveTabId]);

  // Auto-open/focus per-thread Show tab when agents draw visuals or user clicks a Show card
  useEffect(() => {
    const openShowTabForScope = (targetThreadId?: string | null, zoomed?: boolean) => {
      const targetScope: DockScopeKey =
        targetThreadId && targetThreadId !== 'default'
          ? resolveDockScopeKey('chat', targetThreadId)
          : effectiveScopeKeyRef.current;
      ensureDockScopeTab(targetScope, { id: 'show', kind: 'show' }, { activate: true });
      if (targetScope === effectiveScopeKeyRef.current) {
        if (zoomed) {
          setIsFullScreen(true);
        }
        dispatchPanelCommand({
          type: 'dock.toggle',
          visible: true,
          region: 'right-dock',
          source: 'show-canvas',
        });
      }
    };

    const onOpenShowPane = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string; pane?: string } | undefined>).detail;
      openShowTabForScope(detail?.threadId ?? null, false);
    };

    window.addEventListener(OPEN_SHOW_PANE_EVENT, onOpenShowPane);
    const unlisten = subscribeShowUpdated((payload) => {
      const isUpsert =
        payload.action === 'upsert' ||
        payload.action === 'created' ||
        payload.action === 'updated';
      if (!isUpsert) return;
      if (payload.placement === 'browser' && payload.browserUrl) {
        applyBrowserRequest({
          threadId: payload.threadId,
          url: payload.browserUrl,
        });
        dispatchPanelCommand({
          type: 'dock.toggle',
          visible: true,
          region: 'right-dock',
          source: 'show-canvas',
        });
        return;
      }
      openShowTabForScope(payload.threadId, payload.placement === 'zoomed');
    });

    return () => {
      window.removeEventListener(OPEN_SHOW_PANE_EVENT, onOpenShowPane);
      unlisten();
    };
  }, [applyBrowserRequest]);

  // Keyboard navigation & Escape for New Tab menu
  useEffect(() => {
    if (!isNewTabMenuOpen) {
      setHighlightedMenuId(null);
      return;
    }
    const handleMenuKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsNewTabMenuOpen(false);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedMenuId((prev) => {
          if (!prev) return allMenuItems[0]?.id ?? null;
          const idx = allMenuItems.findIndex((item) => item.id === prev);
          return allMenuItems[(idx + 1) % allMenuItems.length]?.id ?? null;
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedMenuId((prev) => {
          if (!prev) return allMenuItems[allMenuItems.length - 1]?.id ?? null;
          const idx = allMenuItems.findIndex((item) => item.id === prev);
          return allMenuItems[(idx - 1 + allMenuItems.length) % allMenuItems.length]?.id ?? null;
        });
      } else if (e.key === 'Enter') {
        if (!highlightedMenuId) return;
        e.preventDefault();
        const found = allMenuItems.find((item) => item.id === highlightedMenuId);
        if (found) {
          if (found.type === 'standard') handleOpenStandardTab(found.kind);
          else if (found.type === 'mcp-app') handleOpenMcpAppTab(found.entry);
          else if (found.type === 'mod') handleOpenModTab(found.entry);
          else if (found.type === 'explore-mods') handleExploreMods();
          else handleOpenSidecarTab(found.sidecar);
        }
      }
    };
    window.addEventListener('keydown', handleMenuKeyDown);
    return () => window.removeEventListener('keydown', handleMenuKeyDown);
  }, [
    isNewTabMenuOpen,
    allMenuItems,
    highlightedMenuId,
    handleOpenMcpAppTab,
    handleOpenModTab,
    handleExploreMods,
    handleOpenSidecarTab,
  ]);

  // When panel becomes hidden, close the new tab menu if open
  useEffect(() => {
    if (!visible) {
      setIsNewTabMenuOpen(false);
    }
  }, [visible]);

  const handleTabKeyDown = (
    e: React.KeyboardEvent,
    index: number,
    tab: DockTabItem,
    tabDef: TabResolvedDef
  ) => {
    if (e.key === 'Delete' && tabDef.closable && !e.altKey) {
      e.preventDefault();
      handleCloseTab(tab.id);
      return;
    }

    if (!e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const targetIdx = getKeyboardNextIndex(e.key, index, tabs.length);
      if (targetIdx === null) return;
      e.preventDefault();
      const targetTab = tabs[targetIdx];
      if (targetTab) tabButtonRefs.current.get(targetTab.id)?.focus();
      return;
    }

    if (!canReorder || !e.altKey || !e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) {
      return;
    }

    e.preventDefault();
    const delta = e.key === 'ArrowLeft' ? -1 : 1;
    const nextSlot = index + delta;
    if (nextSlot < 0 || nextSlot >= tabs.length) return;

    focusPendingTabIdRef.current = tab.id;
    moveTab(tab.id, nextSlot);
    setAnnouncement(
      t('tabMovedAnnouncement', {
        label: tabDef.label,
        position: nextSlot + 1,
        total: tabs.length,
      })
    );
  };

  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextWidthGlideRef = useRef<boolean>(false);

  const onGripDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || isFullScreen) return;
    event.preventDefault();
    event.stopPropagation();
    activeDragCleanupRef.current?.();
    const gripEl = event.currentTarget;
    if (typeof gripEl.setPointerCapture === 'function') {
      try {
        gripEl.setPointerCapture(event.pointerId);
      } catch (err) {
        console.warn('[RightDock] setPointerCapture failed:', err);
      }
    }
    const startX = event.clientX;
    const startWidth = widthRef.current;
    const dragScopeKey = effectiveScopeKeyRef.current;
    let dragRafId: number | null = null;
    let finished = false;

    const applyDomWidth = (px: number) => {
      const asideEl = asideRef.current;
      if (asideEl) {
        asideEl.style.setProperty('--app-browser-width', `${px}px`);
        asideEl.style.width = `${px}px`;
        asideEl.style.minWidth = `${px}px`;
      }
      gripEl.setAttribute('aria-valuenow', String(px));
      // Push live WebView2 bounds in the exact same animation frame (zero double-rAF lag).
      window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
    };

    asideRef.current?.classList.add('app-browser-sidebar--resizing');
    setBrowserDragChromeCacheActive(true);
    setTerminalDividerDragging(true);
    window.dispatchEvent(
      new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: true } })
    );
    void setBrowserDragPassthrough(true).catch((err) => {
      console.warn('[RightDock] Failed to enable browser drag passthrough:', err);
    });
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      const next = computeResponsiveDockWidth(startWidth - (ev.clientX - startX), window.innerWidth);
      if (next === widthRef.current) return;
      widthRef.current = next;
      if (typeof requestAnimationFrame === 'function') {
        if (dragRafId === null) {
          dragRafId = requestAnimationFrame(() => {
            dragRafId = null;
            applyDomWidth(widthRef.current);
          });
        }
      } else {
        applyDomWidth(next);
      }
    };
    const onUp = () => {
      if (finished) return;
      finished = true;
      if (activeDragCleanupRef.current === onUp) {
        activeDragCleanupRef.current = null;
      }
      if (dragRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafId);
        dragRafId = null;
      }
      applyDomWidth(widthRef.current);
      suppressNextWidthGlideRef.current = true;
      asideRef.current?.classList.remove('app-browser-sidebar--resizing');
      setDragging(false);
      setBrowserDragChromeCacheActive(false);
      setTerminalDividerDragging(false);
      prevSettledWidthRef.current = widthRef.current;
      setDockScopeWidth(dragScopeKey, widthRef.current, window.innerWidth);
      if (effectiveLayoutIdRef.current !== 'default') {
        setLayoutResizeOverride(effectiveLayoutIdRef.current, {
          sideDockWidthPx: widthRef.current,
        });
      }
      window.dispatchEvent(
        new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: false } })
      );
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
        });
      }
      void setBrowserDragPassthrough(false).catch((err) => {
        console.warn('[RightDock] Failed to disable browser drag passthrough:', err);
      });
      if (typeof gripEl.hasPointerCapture === 'function' && gripEl.hasPointerCapture(event.pointerId)) {
        try {
          gripEl.releasePointerCapture(event.pointerId);
        } catch (err) {
          console.warn('[RightDock] releasePointerCapture failed:', err);
        }
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  };

  const onGripDoubleClick = () => {
    if (isFullScreen) return;
    if (effectiveLayoutIdRef.current !== 'default') {
      resetLayoutResizeOverrides(effectiveLayoutIdRef.current, 'sideDockWidthPx');
      return;
    }
    setDockScopeWidth(effectiveScopeKeyRef.current, 440, window.innerWidth);
  };

  const onSplitDividerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    activeDragCleanupRef.current?.();
    const dividerEl = event.currentTarget;
    if (typeof dividerEl.setPointerCapture === 'function') {
      try {
        dividerEl.setPointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic capture failures in test environments.
      }
    }
    const container = pageContainerRef.current;
    const rect = container?.getBoundingClientRect();
    const startY = event.clientY;
    const startRatio = splitRatioRef.current;
    const dragScopeKey = effectiveScopeKeyRef.current;
    let splitDragRafId: number | null = null;
    let finished = false;

    const applyDomSplitRatio = (pct: number) => {
      const primaryEl = splitPrimaryRef.current;
      if (primaryEl) {
        primaryEl.style.flexBasis = `${pct}%`;
      }
      dividerEl.setAttribute('aria-valuenow', String(pct));
      // Push live WebView2 bounds in the exact same animation frame (zero React re-renders).
      window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
    };

    setBrowserDragChromeCacheActive(true);
    setTerminalDividerDragging(true);
    window.dispatchEvent(
      new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: true } })
    );
    void setBrowserDragPassthrough(true).catch((err) => {
      console.warn('[RightDock] Failed to enable split drag passthrough:', err);
    });
    setDraggingSplit(true);

    const onMove = (ev: PointerEvent) => {
      const height = rect && rect.height > 0 ? rect.height : 500;
      const deltaPct = ((ev.clientY - startY) / height) * 100;
      const next = Math.max(
        MIN_SIDE_DOCK_SPLIT_RATIO_PCT,
        Math.min(MAX_SIDE_DOCK_SPLIT_RATIO_PCT, Math.round(startRatio + deltaPct))
      );
      if (next === splitRatioRef.current) return;
      splitRatioRef.current = next;
      if (typeof requestAnimationFrame === 'function') {
        if (splitDragRafId === null) {
          splitDragRafId = requestAnimationFrame(() => {
            splitDragRafId = null;
            applyDomSplitRatio(splitRatioRef.current);
          });
        }
      } else {
        applyDomSplitRatio(next);
      }
    };
    const onUp = () => {
      if (finished) return;
      finished = true;
      if (activeDragCleanupRef.current === onUp) {
        activeDragCleanupRef.current = null;
      }
      if (splitDragRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(splitDragRafId);
        splitDragRafId = null;
      }
      applyDomSplitRatio(splitRatioRef.current);
      setDraggingSplit(false);
      setBrowserDragChromeCacheActive(false);
      setTerminalDividerDragging(false);
      setSideDockSplitRatio(dragScopeKey, splitRatioRef.current);
      window.dispatchEvent(
        new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: false } })
      );
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
        });
      }
      void setBrowserDragPassthrough(false).catch((err) => {
        console.warn('[RightDock] Failed to disable split drag passthrough:', err);
      });
      if (
        typeof dividerEl.hasPointerCapture === 'function' &&
        dividerEl.hasPointerCapture(event.pointerId)
      ) {
        try {
          dividerEl.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore synthetic release failures.
        }
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
    activeDragCleanupRef.current = onUp;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
  };

  const onSplitDividerDoubleClick = () => {
    setSideDockSplitRatio(effectiveScopeKeyRef.current, DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT);
  };

  const onSplitDividerKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSideDockSplitRatio(effectiveScopeKeyRef.current, splitRatioRef.current - 5);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSideDockSplitRatio(effectiveScopeKeyRef.current, splitRatioRef.current + 5);
    }
  };

  const [dockPhase, setDockPhase] = useState<DockMotionPhase>(() =>
    visible ? 'open' : 'closed'
  );
  const [isWidthGliding, setIsWidthGliding] = useState(false);
  const dockPhaseRef = useRef<DockMotionPhase>(dockPhase);
  dockPhaseRef.current = dockPhase;
  const openRafRef = useRef<number | null>(null);
  const openFallbackTimerRef = useRef<number | null>(null);
  const openSettlingTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const widthGlideTimerRef = useRef<number | null>(null);
  const prevSettledWidthRef = useRef<number>(effectivePanelWidth);
  const prevGlideViewportWidthRef = useRef<number>(viewportWidth);
  const prevPhaseScopeKeyRef = useRef<DockScopeKey>(effectiveScopeKey);
  const prevGlideScopeKeyRef = useRef<DockScopeKey>(effectiveScopeKey);
  const lastVisibleWidthRef = useRef<number>(effectivePanelWidth);
  const lastVisibleTabsRef = useRef<DockTabItem[]>(tabs);
  const lastVisibleActiveTabRef = useRef<DockTabItem | undefined>(
    tabs.find((t) => t.id === activeTabId) || tabs[0]
  );

  const cancelOpenSchedule = useCallback(() => {
    if (openRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(openRafRef.current);
    }
    openRafRef.current = null;
    if (openFallbackTimerRef.current !== null) {
      window.clearTimeout(openFallbackTimerRef.current);
      openFallbackTimerRef.current = null;
    }
    if (openSettlingTimerRef.current !== null) {
      window.clearTimeout(openSettlingTimerRef.current);
      openSettlingTimerRef.current = null;
    }
  }, []);

  const cancelCloseSchedule = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const cancelWidthGlide = useCallback(() => {
    if (widthGlideTimerRef.current !== null) {
      window.clearTimeout(widthGlideTimerRef.current);
      widthGlideTimerRef.current = null;
    }
  }, []);

  if (visible) {
    lastVisibleWidthRef.current = effectivePanelWidth;
    lastVisibleTabsRef.current = tabs;
    lastVisibleActiveTabRef.current = tabs.find((t) => t.id === activeTabId) || tabs[0];
  }

  useLayoutEffect(() => {
    const prevScope = prevPhaseScopeKeyRef.current;
    prevPhaseScopeKeyRef.current = effectiveScopeKey;
    const isMaterializedPair =
      prevScope !== effectiveScopeKey &&
      materializedScopePairsRef.current.has(`${prevScope}->${effectiveScopeKey}`);
    const scopeSwitched = prevScope !== effectiveScopeKey && !isMaterializedPair;

    if (scopeSwitched) {
      cancelOpenSchedule();
      cancelCloseSchedule();
      cancelWidthGlide();
      const immediatePhase: DockMotionPhase = visible ? 'open' : 'closed';
      dockPhaseRef.current = immediatePhase;
      setDockPhase(immediatePhase);
      setIsWidthGliding(false);
      return;
    }

    const reduced = prefersReducedMotion();

    if (visible) {
      cancelCloseSchedule();
      const phase = dockPhaseRef.current;
      if (phase === 'closed') {
        if (reduced || typeof requestAnimationFrame !== 'function') {
          dockPhaseRef.current = 'open';
          setDockPhase('open');
        } else {
          dockPhaseRef.current = 'entering';
          setDockPhase('entering');
          setIsWidthGliding(true);
          const commitOpen = () => {
            if (openRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(openRafRef.current);
              openRafRef.current = null;
            }
            if (openFallbackTimerRef.current !== null) {
              window.clearTimeout(openFallbackTimerRef.current);
              openFallbackTimerRef.current = null;
            }
            if (dockPhaseRef.current !== 'entering') return;
            // Force a layout commit at width: 0 so the browser interpolates cleanly to effectivePanelWidth.
            void asideRef.current?.offsetWidth;
            dockPhaseRef.current = 'open';
            setDockPhase('open');
            openSettlingTimerRef.current = window.setTimeout(() => {
              openSettlingTimerRef.current = null;
              setIsWidthGliding(false);
            }, DOCK_OPEN_TRANSITION_MS + 30);
          };
          openRafRef.current = requestAnimationFrame(commitOpen);
          // Fallback when backgrounded/occluded WebView2 throttles requestAnimationFrame
          openFallbackTimerRef.current = window.setTimeout(commitOpen, 60);
        }
      } else if (phase === 'closing') {
        cancelOpenSchedule();
        dockPhaseRef.current = 'open';
        setDockPhase('open');
        if (!reduced) {
          setIsWidthGliding(true);
          openSettlingTimerRef.current = window.setTimeout(() => {
            openSettlingTimerRef.current = null;
            setIsWidthGliding(false);
          }, DOCK_OPEN_TRANSITION_MS + 30);
        }
      }
    } else {
      cancelOpenSchedule();
      const phase = dockPhaseRef.current;
      if (phase !== 'closed' && phase !== 'closing') {
        if (reduced) {
          dockPhaseRef.current = 'closed';
          setDockPhase('closed');
          setIsWidthGliding(false);
        } else {
          dockPhaseRef.current = 'closing';
          setDockPhase('closing');
          closeTimerRef.current = window.setTimeout(() => {
            closeTimerRef.current = null;
            dockPhaseRef.current = 'closed';
            setDockPhase('closed');
            setIsWidthGliding(false);
          }, DOCK_CLOSE_TRANSITION_MS + 20);
        }
      }
    }
  }, [visible, effectiveScopeKey, cancelOpenSchedule, cancelCloseSchedule, cancelWidthGlide]);

  useLayoutEffect(() => {
    const prevScope = prevGlideScopeKeyRef.current;
    prevGlideScopeKeyRef.current = effectiveScopeKey;
    const prevWidth = prevSettledWidthRef.current;
    const prevViewport = prevGlideViewportWidthRef.current;
    prevSettledWidthRef.current = effectivePanelWidth;
    prevGlideViewportWidthRef.current = viewportWidth;
    const isMaterializedPair =
      prevScope !== effectiveScopeKey &&
      materializedScopePairsRef.current.has(`${prevScope}->${effectiveScopeKey}`);
    if (prevScope !== effectiveScopeKey && !isMaterializedPair) {
      cancelWidthGlide();
      setIsWidthGliding(false);
      return;
    }
    if (suppressNextWidthGlideRef.current) {
      suppressNextWidthGlideRef.current = false;
      cancelWidthGlide();
      setIsWidthGliding(false);
      return;
    }
    if (
      !visible ||
      dragging ||
      isFullScreen ||
      prevViewport !== viewportWidth ||
      dockPhaseRef.current !== 'open' ||
      prefersReducedMotion() ||
      Math.abs(prevWidth - effectivePanelWidth) < 1
    ) {
      return;
    }
    setIsWidthGliding(true);
    cancelWidthGlide();
    widthGlideTimerRef.current = window.setTimeout(() => {
      widthGlideTimerRef.current = null;
      setIsWidthGliding(false);
    }, DOCK_WIDTH_TRANSITION_MS + 30);
  }, [
    effectivePanelWidth,
    viewportWidth,
    visible,
    dragging,
    isFullScreen,
    effectiveScopeKey,
    cancelWidthGlide,
  ]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      cancelOpenSchedule();
      cancelCloseSchedule();
      cancelWidthGlide();
    };
  }, [cancelOpenSchedule, cancelCloseSchedule, cancelWidthGlide]);

  const dockMounted = dockPhase !== 'closed';
  const isClosing = dockPhase === 'closing';
  const isEntering = dockPhase === 'entering';
  const dockMotionActive = isEntering || isClosing || isWidthGliding;
  const renderedPanelWidth = isClosing ? lastVisibleWidthRef.current : effectivePanelWidth;
  const renderedTabs = isClosing ? lastVisibleTabsRef.current : tabs;
  const activeTab = isClosing
    ? lastVisibleActiveTabRef.current
    : tabs.find((t) => t.id === activeTabId) || tabs[0];
  const secondaryCandidates = renderedTabs.filter((t) => t.id !== activeTab?.id);
  const secondaryTab =
    secondaryCandidates.find((t) => t.id === scopeState.sideDockSplit.secondaryTabId) ??
    secondaryCandidates[0] ??
    null;
  const canSplitDock = viewportWidth > 960 && secondaryCandidates.length > 0;
  const isSplitActive =
    canSplitDock && scopeState.sideDockSplit.enabled && secondaryTab !== null;
  const effectiveSplitRatioPct = scopeState.sideDockSplit.ratioPct;

  const [visitedTerminalState, setVisitedTerminalState] = useState<{
    scopeKey: DockScopeKey;
    sessionIds: string[];
  }>(() => ({ scopeKey: effectiveScopeKey, sessionIds: [] }));

  const activeTerminalSessionId =
    !isSplitActive && activeTab?.kind === 'terminal'
      ? activeTab.terminalSessionId?.trim() || null
      : null;

  useEffect(() => {
    const validSessionIds = new Set(
      renderedTabs
        .filter((t) => t.kind === 'terminal' && Boolean(t.terminalSessionId?.trim()))
        .map((t) => t.terminalSessionId!.trim())
    );
    setVisitedTerminalState((prev) => {
      const base = prev.scopeKey === effectiveScopeKey ? prev.sessionIds : [];
      const next = base.filter((sid) => validSessionIds.has(sid));
      if (activeTerminalSessionId && !next.includes(activeTerminalSessionId)) {
        next.push(activeTerminalSessionId);
      }
      if (
        prev.scopeKey === effectiveScopeKey &&
        next.length === prev.sessionIds.length &&
        next.every((sid, i) => sid === prev.sessionIds[i])
      ) {
        return prev;
      }
      return { scopeKey: effectiveScopeKey, sessionIds: next };
    });
  }, [effectiveScopeKey, activeTerminalSessionId, renderedTabs]);

  const currentScopeVisitedTerminals =
    visitedTerminalState.scopeKey === effectiveScopeKey ? visitedTerminalState.sessionIds : [];
  const keepAliveTerminalTabs = !isSplitActive
    ? renderedTabs.filter((tab) => {
        if (tab.kind !== 'terminal') return false;
        const sid = tab.terminalSessionId?.trim();
        if (!sid) return false;
        return tab.id === activeTab?.id || currentScopeVisitedTerminals.includes(sid);
      })
    : [];

  const buildPanelRenderContext = (
    tab: DockTabItem,
    overrides?: { isFocusedOverride?: boolean }
  ): RightDockPanelRenderContext => ({
    tab,
    effectiveScopeKey,
    scopeKey,
    effectiveWorkspaceId,
    selectedThreadId,
    isOccluded: isOccluded || dockMotionActive,
    dragging: dragging || draggingSplit,
    isResizingOrGliding: dragging || draggingSplit || dockMotionActive,
    isFocusedOverride: overrides?.isFocusedOverride,
    workspaces,
    onSelectWorkspace,
    onStartAgent,
    requestedSubagentTarget,
    onClearSubagentTarget: () => setRequestedSubagentTarget(null),
    requestedVoiceCallId,
    requestedVoiceThreadId,
    onOpenFileInEditor: (filePath) => {
      openFileInRightDock({
        candidate: filePath,
        workspaceId: effectiveWorkspaceId,
      });
    },
    onOpenBrowserUrl: (url) => {
      applyBrowserRequest({
        threadId: selectedThreadId,
        url,
      });
    },
    onRenameTerminalTab: handleRenameTerminalTab,
    onChangeTerminalEngine: handleChangeTerminalEngine,
    onNewTerminalTab: handleNewTerminalTab,
    modRuntimeData: resolvedModData,
    onModAction: resolvedModAction,
    mcpAppNotConfiguredText: t('mcpAppNotConfigured'),
  });

  useLayoutEffect(() => {
    if (dragging || isFullScreen || isEntering || isClosing) return;
    const asideEl = asideRef.current;
    if (!asideEl) return;
    asideEl.style.setProperty('--app-browser-width', `${renderedPanelWidth}px`);
    asideEl.style.width = `${renderedPanelWidth}px`;
    asideEl.style.minWidth = `${renderedPanelWidth}px`;
  }, [dragging, isFullScreen, isEntering, isClosing, dockMounted, renderedPanelWidth]);

  useLayoutEffect(() => {
    if (draggingSplit || !isSplitActive) return;
    const primaryEl = splitPrimaryRef.current;
    if (!primaryEl) return;
    primaryEl.style.flexBasis = `${effectiveSplitRatioPct}%`;
  }, [draggingSplit, isSplitActive, effectiveSplitRatioPct]);

  const asideInlineStyle: React.CSSProperties | undefined = isFullScreen
    ? undefined
    : isEntering || isClosing
      ? ({
          '--app-browser-width': `${renderedPanelWidth}px`,
          width: 0,
          minWidth: 0,
          opacity: 0,
          flex: 'none',
        } as React.CSSProperties)
      : ({
          '--app-browser-width': `${renderedPanelWidth}px`,
          width: renderedPanelWidth,
          minWidth: renderedPanelWidth,
          opacity: 1,
          flex: 'none',
        } as React.CSSProperties);

  return (
    <>
      {dragging && dockMounted && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            cursor: 'col-resize',
            userSelect: 'none',
            background: 'transparent',
          }}
        />
      )}
      {draggingSplit && dockMounted && (
        <div aria-hidden="true" className="side-dock-split__drag-overlay" />
      )}
      {isFullScreen && dockMounted && (
        <div
          aria-hidden="true"
          className="app-browser-sidebar__spacer"
          style={{ '--app-browser-width': `${renderedPanelWidth}px`, width: renderedPanelWidth, minWidth: renderedPanelWidth, flex: 'none' } as React.CSSProperties}
        />
      )}
      {dockMounted && (
        <aside
          ref={asideRef}
          aria-hidden={isClosing || undefined}
          data-dock-motion={dockPhase}
          data-split-active={isSplitActive ? 'true' : undefined}
          className={`app-browser-sidebar${isFullScreen ? ' app-browser-sidebar--fullscreen' : ''}${dragging ? ' app-browser-sidebar--resizing' : ''}${isEntering || isClosing ? ' app-browser-sidebar--transitioning' : ''}${isClosing ? ' app-browser-sidebar--closing' : ''}${isWidthGliding ? ' app-browser-sidebar--width-gliding' : ''}`}
          data-testid="app-browser-sidebar"
          style={asideInlineStyle}
        >
          {!isFullScreen && (
            <hr
              className="app-browser-sidebar__grip"
              aria-label={t('resizeSidePanel')}
              aria-orientation="vertical"
              aria-valuemin={viewportWidth < 900 ? 260 : 320}
              aria-valuemax={computeResponsiveDockWidth(viewportWidth, viewportWidth)}
              aria-valuenow={renderedPanelWidth}
              data-dragging={dragging ? 'true' : undefined}
              onPointerDown={onGripDown}
              onDoubleClick={onGripDoubleClick}
              tabIndex={0}
            />
          )}

          <div className="app-browser-sidebar__inner">
            {/* Side Panel Header with Tab Navigation */}
            <div
              className={`side-panel-header${activeDrag !== null ? ' side-panel-header--dragging' : ''}`}
              data-tooltip-placement="above"
            >
              <span aria-live="polite" className="sr-only">
                {announcement || activeTab?.kind}
              </span>

              {/* Tab list */}
              <div
                aria-label={t('sidebarTabs')}
                className="side-panel-header__tabs"
                ref={tabsContainerRef}
                role="tablist"
              >
                {activeDrag !== null && (
                  <span
                    aria-hidden="true"
                    className="side-panel-tab-slot"
                    style={{
                      left: `${calculateSlotLeft(activeDrag.boxes, activeDrag.from, activeDrag.slot) - activeDrag.originX}px`,
                      width: `${activeDrag.boxes[activeDrag.from]?.width ?? 0}px`,
                    }}
                  />
                )}

                {renderedTabs.map((tab, index) => {
                  const def = resolveLocalizedTabDef(tab, locale);
                  const isSelected = tab.id === activeTab?.id;
                  const isCarried = activeDrag?.id === tab.id;
                  const isSettling = settling?.id === tab.id;

                  const shifts = activeDrag === null ? null : calculateTabShifts(activeDrag.boxes, activeDrag.from, activeDrag.slot, TAB_GAP);
                  const translateX = isCarried
                    ? clampDragOffset(activeDrag?.boxes ?? [], activeDrag?.from ?? 0, activeDrag?.dx ?? 0)
                    : isSettling && settling?.phase === 'from'
                    ? settling.offset
                    : shifts?.[index] ?? 0;

                  const shortcuts = [
                    canReorder && index > 0 ? 'Alt+Shift+ArrowLeft' : null,
                    canReorder && index < tabs.length - 1 ? 'Alt+Shift+ArrowRight' : null,
                    def.closable ? 'Delete' : null,
                  ].filter(Boolean);

                  return (
                    <div
                      key={tab.id}
                      className={`side-panel-tab${isSelected ? ' side-panel-tab--selected' : ''}${isCarried ? ' side-panel-tab--carried' : ''}${isSettling ? ` side-panel-tab--settling-${settling?.phase}` : ''}`}
                      data-kind={tab.kind}
                      onPointerDown={(e) => {
                        pointerDownTargetRef.current = { id: tab.id, x: e.clientX };
                        dragHook.onPointerDown(e);
                      }}
                      ref={(el) => {
                        if (el === null) tabElementsRef.current.delete(tab.id);
                        else tabElementsRef.current.set(tab.id, el);
                      }}
                      style={translateX === 0 ? undefined : { transform: `translateX(${translateX}px)` }}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        aria-keyshortcuts={shortcuts.length > 0 ? shortcuts.join(' ') : undefined}
                        tabIndex={isSelected ? 0 : -1}
                        className="side-panel-tab__select"
                        onClick={() => {
                          if (didDragRef.current) return;
                          setActiveTabId(tab.id);
                        }}
                        onKeyDown={(e) => handleTabKeyDown(e, index, tab, def)}
                        ref={(el) => {
                          if (el === null) tabButtonRefs.current.delete(tab.id);
                          else tabButtonRefs.current.set(tab.id, el);
                        }}
                        title={canReorder ? t('dragToReorder', { tooltip: def.tooltip }) : def.tooltip}
                      >
                        {def.renderIcon()}
                        <span className="side-panel-tab__label">{def.label}</span>
                        {tab.kind === 'browser' &&
                          (browserAttention.pendingCount > 0 ||
                            browserAttention.pausedCount > 0 ||
                            browserAttention.activeCount > 0) && (
                            <span
                              className="side-panel-tab__activity"
                              data-testid="right-dock-browser-badge"
                            >
                              <AgentStatusIndicator
                                status={
                                  browserAttention.pendingCount > 0 || browserAttention.pausedCount > 0
                                    ? 'waiting'
                                    : 'running'
                                }
                                toolName={
                                  browserAttention.pendingCount > 0
                                    ? 'approval'
                                    : browserAttention.pausedCount > 0
                                      ? 'auth'
                                      : undefined
                                }
                                size={11}
                              />
                              <span className="side-panel-tab__count">
                                {browserAttention.pendingCount + browserAttention.pausedCount > 0
                                  ? browserAttention.pendingCount + browserAttention.pausedCount
                                  : browserAttention.activeCount}
                              </span>
                            </span>
                          )}
                        {tab.kind === 'sidecar' &&
                          isAndroidDeviceHubSidecar(tab.sidecarId) &&
                          (androidAttention.pausedCount > 0 || androidAttention.activeCount > 0) && (
                            <span
                              className="side-panel-tab__activity"
                              data-testid="right-dock-sidecar-badge"
                            >
                              <AgentStatusIndicator
                                status={androidAttention.pausedCount > 0 ? 'waiting' : 'running'}
                                toolName={androidAttention.pausedCount > 0 ? 'auth' : undefined}
                                size={11}
                              />
                              <span className="side-panel-tab__count">
                                {androidAttention.pausedCount > 0
                                  ? androidAttention.pausedCount
                                  : androidAttention.activeCount}
                              </span>
                            </span>
                          )}
                        {tab.kind === 'agents' && (() => {
                          const runningBadgeCount =
                            activeSubagentsCount !== undefined
                              ? activeSubagentsCount
                              : Math.max(liveSubagentsCount, agentsDockSummary.runningCount);
                          if (runningBadgeCount > 0) {
                            return (
                              <span className="side-panel-tab__activity">
                                <AgentStatusIndicator status="running" size={11} />
                                <span className="side-panel-tab__count">{runningBadgeCount}</span>
                              </span>
                            );
                          }
                          if (agentsDockSummary.waitingCount > 0) {
                            return (
                              <span className="side-panel-tab__activity">
                                <AgentStatusIndicator status="waiting" size={11} />
                                <span className="side-panel-tab__count side-panel-tab__count--attention">
                                  {agentsDockSummary.waitingCount}
                                </span>
                              </span>
                            );
                          }
                          if (agentsDockSummary.unreadCount > 0) {
                            return (
                              <span className="side-panel-tab__activity">
                                <span
                                  className="side-panel-tab__unread-dot"
                                  aria-hidden="true"
                                />
                                <span className="side-panel-tab__count">
                                  {agentsDockSummary.unreadCount}
                                </span>
                              </span>
                            );
                          }
                          return null;
                        })()}
                      </button>

                      {def.closable && activeDrag === null && (
                        <button
                          type="button"
                          className="side-panel-tab__close"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCloseTab(tab.id);
                          }}
                          tabIndex={-1}
                          title={t('closeTab')}
                          aria-label={t('closeNamedTab', { label: def.label })}
                        >
                          <CloseGlyph />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* New Tab Action with Dropdown Menu */}
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  aria-expanded={isNewTabMenuOpen}
                  aria-haspopup="menu"
                  aria-label={t('newTab')}
                  className={`side-panel-header__action${isNewTabMenuOpen ? ' side-panel-header__action--on' : ''}`}
                  onClick={() => setIsNewTabMenuOpen((v) => !v)}
                  title={t('newTab')}
                >
                  <PlusGlyph />
                </button>

                <DockNewTabMenu
                  isOpen={isNewTabMenuOpen}
                  onClose={() => setIsNewTabMenuOpen(false)}
                  highlightedMenuId={highlightedMenuId}
                  setHighlightedMenuId={setHighlightedMenuId}
                  onOpenStandardTab={handleOpenStandardTab}
                  sidecars={uiSidecars}
                  onOpenSidecarTab={handleOpenSidecarTab}
                  mcpAppEntrypoints={panelMcpAppEntrypoints}
                  onOpenMcpAppTab={handleOpenMcpAppTab}
                  regionMods={menuDockMods}
                  onOpenModTab={handleOpenModTab}
                  onExploreMods={handleExploreMods}
                />
              </div>

              {/* Vertical 2-Pane Split Toggle Action */}
              <button
                type="button"
                aria-label={isSplitActive ? t('exitSplitDock') : t('splitDockVertically')}
                aria-pressed={isSplitActive}
                data-testid="side-dock-split-toggle"
                disabled={!canSplitDock}
                className={`side-panel-header__action${isSplitActive ? ' side-panel-header__action--on' : ''}`}
                onClick={() => toggleSideDockSplit(effectiveScopeKeyRef.current)}
                title={
                  !canSplitDock
                    ? viewportWidth <= 960
                      ? t('splitDockNarrow')
                      : t('splitDockNeedSecondTab')
                    : isSplitActive
                      ? t('exitSplitDock')
                      : t('splitDockVertically')
                }
              >
                <RowsGlyph />
              </button>

              {/* Fullscreen Action */}
              <button
                type="button"
                aria-label={isFullScreen ? t('exitFullScreen') : t('fullScreen')}
                aria-pressed={isFullScreen}
                className={`side-panel-header__action${isFullScreen ? ' side-panel-header__action--on' : ''}`}
                onClick={() => setIsFullScreen((v) => !v)}
                title={isFullScreen ? t('exitFullScreen') : t('fullScreen')}
              >
                {isFullScreen ? <Minimize2Glyph /> : <Maximize2Glyph />}
              </button>
            </div>

            {/* Side Panel Content Page (Tabbed or 2-Pane Vertical Split) */}
            <div
              ref={pageContainerRef}
              className={`app-browser-sidebar__page${isSplitActive ? ' app-browser-sidebar__page--split' : ''}`}
              data-side-dock-split={isSplitActive ? 'true' : undefined}
            >
              {isSplitActive && activeTab && secondaryTab ? (
                <>
                  <div
                    ref={splitPrimaryRef}
                    className="side-dock-split__primary"
                    data-testid="side-dock-split-primary"
                    style={{ flexBasis: `${effectiveSplitRatioPct}%` }}
                  >
                    <ErrorBoundary name={`RightDockView:${activeTab.kind}`}>
                      {renderRegisteredPanelBody(activeTab, buildPanelRenderContext(activeTab))}
                    </ErrorBoundary>
                  </div>

                  <div
                    role="separator"
                    className="side-dock-split__divider"
                    data-testid="side-dock-split-divider"
                    aria-label={t('resizeSplitDockPanes')}
                    aria-orientation="horizontal"
                    aria-valuemin={MIN_SIDE_DOCK_SPLIT_RATIO_PCT}
                    aria-valuemax={MAX_SIDE_DOCK_SPLIT_RATIO_PCT}
                    aria-valuenow={effectiveSplitRatioPct}
                    data-dragging={draggingSplit ? 'true' : undefined}
                    onPointerDown={onSplitDividerDown}
                    onDoubleClick={onSplitDividerDoubleClick}
                    onKeyDown={onSplitDividerKeyDown}
                    tabIndex={0}
                  />

                  <div
                    className="side-dock-split__secondary"
                    data-testid="side-dock-split-secondary"
                  >
                    <div className="side-dock-split__secondary-header">
                      <div
                        role="tablist"
                        aria-label={t('secondarySplitPaneTabs')}
                        className="side-dock-split__picker"
                      >
                        {secondaryCandidates.map((cand) => {
                          const candDef = resolveLocalizedTabDef(cand, locale);
                          const isSecSelected = cand.id === secondaryTab.id;
                          return (
                            <button
                              key={cand.id}
                              type="button"
                              role="tab"
                              aria-selected={isSecSelected}
                              className={`side-dock-split__pill${isSecSelected ? ' side-dock-split__pill--selected' : ''}`}
                              onClick={() =>
                                setSideDockSecondaryTab(effectiveScopeKeyRef.current, cand.id, {
                                  enableSplit: true,
                                })
                              }
                              title={candDef.tooltip}
                            >
                              {candDef.renderIcon()}
                              <span>{candDef.label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        className="side-dock-split__close"
                        aria-label={t('closeSplitPane')}
                        title={t('closeSplitPane')}
                        onClick={() =>
                          setSideDockSplit(effectiveScopeKeyRef.current, { enabled: false })
                        }
                      >
                        <CloseGlyph />
                      </button>
                    </div>
                    <div className="side-dock-split__secondary-body">
                      <ErrorBoundary name={`RightDockSecondaryView:${secondaryTab.kind}`}>
                        {renderRegisteredPanelBody(
                          secondaryTab,
                          buildPanelRenderContext(secondaryTab)
                        )}
                      </ErrorBoundary>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  {activeTab && activeTab.kind !== 'terminal' && (
                    <ErrorBoundary name={`RightDockView:${activeTab.kind}`}>
                      {renderRegisteredPanelBody(activeTab, buildPanelRenderContext(activeTab))}
                    </ErrorBoundary>
                  )}
                  {keepAliveTerminalTabs.map((termTab) => {
                    const sid = termTab.terminalSessionId!.trim();
                    const isTabActive = activeTab?.id === termTab.id;
                    return (
                      <div
                        key={sid}
                        className="right-dock-terminal-keepalive"
                        data-terminal-active={isTabActive ? 'true' : 'false'}
                        aria-hidden={!isTabActive || undefined}
                        style={
                          isTabActive
                            ? {
                                display: 'flex',
                                flexDirection: 'column',
                                flex: '1 1 auto',
                                minWidth: 0,
                                minHeight: 0,
                                width: '100%',
                                height: '100%',
                              }
                            : { display: 'none' }
                        }
                      >
                        <ErrorBoundary name="RightDockView:terminal">
                          {renderRegisteredPanelBody(
                            termTab,
                            buildPanelRenderContext(termTab, { isFocusedOverride: isTabActive })
                          )}
                        </ErrorBoundary>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </aside>
      )}
    </>
  );
};

export const RightDock = React.memo(RightDockInner);
