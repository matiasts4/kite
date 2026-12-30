import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { Workspace } from '../../types';
import type { DockHostTarget } from '../../lib/remote/dockHostTarget';
import { builtInPanelRegistry, type BuiltInPanelId } from '../../lib/panels/builtInPanels';
import {
  dispatchPanelCommand, openPanelInRegion, subscribePanelCommands, type ResolvedPanelCommand,
} from '../../lib/panels/panelCommands';
import { openFileInCenterWorkbench } from '../../lib/filePreviewNav';
import { hasOpenWorkbenchBrowserTab, openBrowserInRightDock } from '../../lib/terminalLinkNav';
import { closeBrowserScopeSurfaces } from '../views/browser/browserSurfaceRegistry';
import {
  getActiveTemplateState, resetLayoutResizeOverrides, setLayoutResizeOverride,
} from '../../lib/templates/templateRuntime';
import type { ModWidgetAction } from '../../lib/mods/modTypes';
import type { ModRuntimeDataContext } from '../mods/DeclarativeModRenderer';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { Icon } from '../ui/Icon';
import { CloseGlyph, PlusGlyph } from '../dockIcons';
import { releaseTerminal } from '../views/terminal/terminalSessionRegistry';
import { setTerminalDividerDragging } from '../../lib/terminalViewport';
import {
  createTerminalDockTab,
  resolveLocalizedTabDef,
  resolvePanelMenuLabel,
  type DockTabItem,
} from './dockConfig';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import {
  DEFAULT_BOTTOM_DRAWER_HEIGHT_PX, MAX_BOTTOM_DRAWER_HEIGHT_PX, MIN_BOTTOM_DRAWER_HEIGHT_PX,
  closeBottomDrawerTab, getDockScopeState, openBottomDrawerTab, setBottomDrawerActiveTab,
  setBottomDrawerHeight, setBottomDrawerVisibility, toggleBottomDrawerPeek, updateDockScopeFiles,
  useDockScopeState, type DockScopeKey,
} from './dockScopeStore';
import './bottom-drawer.css';

const FilesView = React.lazy(() => import('../views/FilesView').then((m) => ({ default: m.FilesView })));
const DiffsView = React.lazy(() => import('../views/diffs/DiffsView').then((m) => ({ default: m.DiffsView })));
const DockTerminalView = React.lazy(() => import('../views/DockTerminalView').then((m) => ({ default: m.DockTerminalView })));
const SubagentInspectorView = React.lazy(() => import('../views/subagents/SubagentInspectorView').then((m) => ({ default: m.SubagentInspectorView })));
const QuotasTelemetryPanel = React.lazy(() => import('../views/panels/QuotasTelemetryPanel').then((m) => ({ default: m.QuotasTelemetryPanel })));
const OddTrackerPanel = React.lazy(() => import('../views/panels/OddTrackerPanel').then((m) => ({ default: m.OddTrackerPanel })));
const ProjectRoadmapPanel = React.lazy(() => import('../views/panels/ProjectRoadmapPanel').then((m) => ({ default: m.ProjectRoadmapPanel })));
const ShowPanel = React.lazy(() => import('../mods/show/ShowPanel').then((m) => ({ default: m.ShowPanel })));
const TicketsView = React.lazy(() => import('../views/TicketsView').then((m) => ({ default: m.TicketsView })));
const BrowserView = React.lazy(() => import('../views/BrowserView').then((m) => ({ default: m.BrowserView })));
const MobileEmulatorView = React.lazy(() => import('../views/mobile/MobileEmulatorView').then((m) => ({ default: m.MobileEmulatorView })));
const SidecarPanelView = React.lazy(() => import('../views/SidecarPanelView').then((m) => ({ default: m.SidecarPanelView })));
const McpAppFrame = React.lazy(() => import('../views/plugins/McpAppFrame').then((m) => ({ default: m.McpAppFrame })));
const RegionModHost = React.lazy(() => import('../mods/RegionModHost').then((m) => ({ default: m.RegionModHost })));

const COMPACT_VIEWPORT_HEIGHT_PX = 720;
const RESIZE_STEP_PX = 16;

export interface BottomDrawerHostProps {
  scopeKey: DockScopeKey;
  workspaceId: string | null;
  selectedThreadId?: string | null;
  hostTarget?: DockHostTarget;
  workspaces?: Workspace[];
  onSelectWorkspace?: (id: string) => void;
  onStartAgent?: () => void;
  activeLayoutId?: string;
  seededHeightPx?: number;
  layoutResizeHeightPx?: number;
  isOccluded?: boolean;
  modRuntimeData?: ModRuntimeDataContext;
  onModAction?: (action: ModWidgetAction) => void;
}

function clampHeightForViewport(heightPx: number, viewportHeight: number): number {
  const maxForViewport =
    Number.isFinite(viewportHeight) && viewportHeight > 0
      ? Math.max(MIN_BOTTOM_DRAWER_HEIGHT_PX, Math.min(MAX_BOTTOM_DRAWER_HEIGHT_PX, Math.floor(viewportHeight * 0.55)))
      : MAX_BOTTOM_DRAWER_HEIGHT_PX;
  const safe = Number.isFinite(heightPx) ? Math.round(heightPx) : DEFAULT_BOTTOM_DRAWER_HEIGHT_PX;
  return Math.max(MIN_BOTTOM_DRAWER_HEIGHT_PX, Math.min(maxForViewport, safe));
}

function resolveCurrentLayoutId(propLayoutId?: string): string {
  if (propLayoutId && propLayoutId.trim()) return propLayoutId.trim();
  const state = getActiveTemplateState();
  return state.previewTemplateManifest?.id ?? state.activeTemplate.id;
}

function closeBottomTabWithCleanup(
  targetScope: DockScopeKey,
  tabId: string,
  workspaceId: string | null = null
): void {
  const closing = getDockScopeState(targetScope).bottomDrawerTabs.find((t) => t.id === tabId);
  if (closing?.kind === 'terminal' && closing.terminalSessionId) {
    releaseTerminal(closing.terminalSessionId);
  }
  closeBottomDrawerTab(targetScope, tabId);
  if (closing?.kind === 'browser') {
    const nextDockState = getDockScopeState(targetScope);
    const keptOpenElsewhere =
      nextDockState.tabs.some((t) => t.kind === 'browser') ||
      nextDockState.bottomDrawerTabs.some((t) => t.kind === 'browser') ||
      hasOpenWorkbenchBrowserTab();
    if (!keptOpenElsewhere) {
      void closeBrowserScopeSurfaces(workspaceId, targetScope, { preserveActiveAgents: true });
    }
  }
}

export function applyBottomDrawerPanelCommand(
  cmd: ResolvedPanelCommand,
  targetScope: DockScopeKey,
  effectiveWorkspaceId: string | null,
  onSelectWorkspace?: (id: string) => void,
  onUserExpand?: () => void
): void {
  if (cmd.region !== 'bottom-drawer') return;

  if (cmd.type === 'dock.toggle') {
    if (cmd.visible === true) { onUserExpand?.(); setBottomDrawerVisibility(targetScope, 'open'); }
    else if (cmd.visible === false) { setBottomDrawerVisibility(targetScope, 'closed'); }
    else if (getDockScopeState(targetScope).bottomDrawerVisibility === 'closed') {
      onUserExpand?.();
      setBottomDrawerVisibility(targetScope, 'open');
    } else if (toggleBottomDrawerPeek(targetScope) === 'open') {
      onUserExpand?.();
    }
    return;
  }

  const currentState = getDockScopeState(targetScope);
  const targetTabId = cmd.tabId ?? cmd.definition.id;
  if (cmd.type === 'panel.close') { closeBottomTabWithCleanup(targetScope, targetTabId, effectiveWorkspaceId); return; }
  if (
    cmd.type === 'panel.toggle' &&
    currentState.bottomDrawerVisibility === 'open' &&
    currentState.bottomDrawerActiveTabId === targetTabId
  ) {
    closeBottomTabWithCleanup(targetScope, targetTabId, effectiveWorkspaceId);
    return;
  }

  const payload = cmd.payload;
  const payloadWs = typeof payload?.workspaceId === 'string' ? payload.workspaceId.trim() : '';
  if (payloadWs) onSelectWorkspace?.(payloadWs);
  onUserExpand?.();

  if (cmd.definition.id === 'files') {
    const rawPath =
      (typeof payload?.candidate === 'string' && payload.candidate.trim()) ||
      (typeof payload?.filePath === 'string' && payload.filePath.trim()) || '';
    if (rawPath) {
      const prev = currentState.files;
      const openPaths = prev?.openPaths ?? [];
      updateDockScopeFiles(targetScope, {
        workspaceId: payloadWs || prev?.workspaceId || effectiveWorkspaceId,
        mode: prev?.mode ?? 'files',
        openPaths: openPaths.includes(rawPath) ? openPaths : [...openPaths, rawPath],
        activePath: rawPath,
        showTree: prev?.showTree ?? false,
        treeWidth: prev?.treeWidth ?? 210,
      });
    }
    openBottomDrawerTab(targetScope, 'files', { activate: true, openDrawer: true });
    return;
  }

  if (cmd.definition.id === 'sidecar' && typeof payload?.sidecarId === 'string' && payload.sidecarId.trim()) {
    const sidecarId = payload.sidecarId.trim();
    openBottomDrawerTab(targetScope, {
      id: cmd.tabId ?? `sidecar:${sidecarId}`, kind: 'sidecar', sidecarId,
      viewPath: typeof payload.viewPath === 'string' ? payload.viewPath : '/',
      title: typeof payload.title === 'string' ? payload.title : sidecarId,
    }, { activate: true, openDrawer: true });
    return;
  }

  if (cmd.definition.id === 'mcp-app' && payload?.mcpAppSpec && typeof payload.mcpAppSpec === 'object') {
    const spec = payload.mcpAppSpec as DockTabItem['mcpAppSpec'];
    if (spec?.serverName && spec?.toolName && spec?.resourceUri) {
      openBottomDrawerTab(targetScope, {
        id: cmd.tabId ?? `mcp-app:${spec.serverName}:${spec.toolName}`, kind: 'mcp-app',
        title: typeof payload.title === 'string' ? payload.title : spec.title ?? spec.toolName, mcpAppSpec: spec,
      }, { activate: true, openDrawer: true });
    }
    return;
  }

  if (cmd.definition.id === 'mod' && typeof payload?.modId === 'string' && payload.modId.trim()) {
    const modId = payload.modId.trim();
    openBottomDrawerTab(targetScope, {
      id: cmd.tabId ?? `mod:${modId}`, kind: 'mod', modId,
      title: typeof payload.title === 'string' ? payload.title : null,
    }, { activate: true, openDrawer: true });
    return;
  }

  if (cmd.definition.id === 'terminal' && cmd.tabId && currentState.bottomDrawerTabs.some((t) => t.id === cmd.tabId)) {
    setBottomDrawerActiveTab(targetScope, cmd.tabId, { openDrawer: true });
    return;
  }

  openBottomDrawerTab(targetScope, cmd.definition.id, { activate: true, openDrawer: true });
}

const BottomDrawerHostInner: React.FC<BottomDrawerHostProps> = ({
  scopeKey, workspaceId, selectedThreadId = null, hostTarget, workspaces = [],
  onSelectWorkspace, onStartAgent, activeLayoutId, seededHeightPx,
  layoutResizeHeightPx, isOccluded = false, modRuntimeData, onModAction,
}) => {
  const { locale, t } = useMessages(rightDockChromeMessages);
  const scopeState = useDockScopeState(scopeKey);
  const { bottomDrawerVisibility, bottomDrawerHeightPx, bottomDrawerTabs, bottomDrawerActiveTabId } = scopeState;
  const effectiveLayoutId = resolveCurrentLayoutId(activeLayoutId);
  const effectiveWorkspaceId = useMemo(() => workspaceId ?? workspaces[0]?.id ?? null, [workspaceId, workspaces]);

  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerHeight : 840
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportHeight(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isCompactHeight = viewportHeight <= COMPACT_VIEWPORT_HEIGHT_PX;
  const [userExpandedCompact, setUserExpandedCompact] = useState(false);
  useEffect(() => { setUserExpandedCompact(false); }, [effectiveLayoutId, scopeKey, bottomDrawerVisibility]);

  const [draggingHeight, setDraggingHeight] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
  const [terminalTitleOverrides, setTerminalTitleOverrides] = useState<Record<string, string>>({});
  const addMenuRef = useRef<HTMLDivElement | null>(null);

  const seedHeightPx = useMemo(
    () => clampHeightForViewport(seededHeightPx ?? DEFAULT_BOTTOM_DRAWER_HEIGHT_PX, viewportHeight),
    [seededHeightPx, viewportHeight]
  );
  const resolvedStoredHeightPx = useMemo(() => {
    const raw =
      effectiveLayoutId !== 'default' && typeof layoutResizeHeightPx === 'number'
        ? layoutResizeHeightPx
        : bottomDrawerHeightPx;
    return clampHeightForViewport(raw, viewportHeight);
  }, [effectiveLayoutId, layoutResizeHeightPx, bottomDrawerHeightPx, viewportHeight]);

  const effectiveHeightPx = draggingHeight ?? resolvedStoredHeightPx;
  const heightRef = useRef(effectiveHeightPx);
  heightRef.current = effectiveHeightPx;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const layoutIdRef = useRef(effectiveLayoutId);
  layoutIdRef.current = effectiveLayoutId;
  const workspaceIdRef = useRef(effectiveWorkspaceId);
  workspaceIdRef.current = effectiveWorkspaceId;
  const onSelectWorkspaceRef = useRef(onSelectWorkspace);
  onSelectWorkspaceRef.current = onSelectWorkspace;

  useEffect(() => subscribePanelCommands((cmd) => {
    applyBottomDrawerPanelCommand(
      cmd, scopeKeyRef.current, workspaceIdRef.current, onSelectWorkspaceRef.current,
      () => setUserExpandedCompact(true)
    );
  }), []);

  useEffect(() => {
    if (!isAddMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) setIsAddMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsAddMenuOpen(false); };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isAddMenuOpen]);

  const addablePanels = useMemo(
    () => builtInPanelRegistry.getPanelsForRegion('bottom-drawer').filter((def) => def.category !== 'extension'),
    []
  );

  const commitHeight = useCallback((nextHeight: number) => {
    const clamped = clampHeightForViewport(nextHeight, window.innerHeight);
    setBottomDrawerHeight(scopeKeyRef.current, clamped);
    if (layoutIdRef.current !== 'default') {
      setLayoutResizeOverride(layoutIdRef.current, { bottomDrawerHeightPx: clamped });
    }
  }, []);

  const handleResetHeight = useCallback(() => {
    if (layoutIdRef.current !== 'default') {
      resetLayoutResizeOverrides(layoutIdRef.current, 'bottomDrawerHeightPx');
    }
    setBottomDrawerHeight(scopeKeyRef.current, seedHeightPx);
  }, [seedHeightPx]);

  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
    };
  }, []);

  const onGripDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    activeDragCleanupRef.current?.();
    const gripEl = event.currentTarget;
    try { gripEl.setPointerCapture?.(event.pointerId); } catch { /* synthetic */ }
    const startY = event.clientY;
    const startHeight = heightRef.current;
    let finished = false;
    setTerminalDividerDragging(true);
    setDragging(true);
    setDraggingHeight(startHeight);
    const onMove = (ev: PointerEvent) => {
      const next = clampHeightForViewport(startHeight - (ev.clientY - startY), window.innerHeight);
      setDraggingHeight(next);
      heightRef.current = next;
    };
    const onUp = () => {
      if (finished) return;
      finished = true;
      if (activeDragCleanupRef.current === onUp) {
        activeDragCleanupRef.current = null;
      }
      setDragging(false);
      setDraggingHeight(null);
      setTerminalDividerDragging(false);
      try { if (gripEl.hasPointerCapture?.(event.pointerId)) gripEl.releasePointerCapture(event.pointerId); } catch { /* synthetic */ }
      commitHeight(heightRef.current);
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
  }, [commitHeight]);

  const onGripKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowUp') { event.preventDefault(); commitHeight(heightRef.current + RESIZE_STEP_PX); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); commitHeight(heightRef.current - RESIZE_STEP_PX); }
  }, [commitHeight]);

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
  const resolvedModAction = useCallback((action: ModWidgetAction) => {
    if (onModAction) { onModAction(action); return; }
    if (action.startsWith('panel.open:')) {
      dispatchPanelCommand({
        type: 'panel.open', panelId: action.slice('panel.open:'.length),
        region: 'bottom-drawer', source: 'bottom-mod-widget',
      });
    }
  }, [onModAction]);

  const renderPanelBody = (tab: DockTabItem): React.ReactNode => {
    const def = builtInPanelRegistry.resolveForTab(tab);
    if (!def) return null;
    const openFile = (filePath: string) =>
      openFileInCenterWorkbench({
        path: filePath,
        workspaceId: effectiveWorkspaceId,
        preview: true,
      });

    switch (def.id as BuiltInPanelId) {
      case 'terminal': {
        const sessionId = tab.terminalSessionId?.trim();
        if (!sessionId) return null;
        const activeWs = workspaces.find((w) => w.id === effectiveWorkspaceId);
        const termKey =
          hostTarget?.kind === 'remote'
            ? `${sessionId}:remote:${hostTarget.nodeId}:${hostTarget.remoteWorkspaceId ?? ''}`
            : sessionId;
        return (
          <DockTerminalView
            key={termKey} tabId={tab.id} sessionId={sessionId}
            title={terminalTitleOverrides[tab.id] || tab.title?.trim() || 'Terminal'}
            engine={tab.terminalEngine?.trim() || 'powershell'}
            workspaceId={effectiveWorkspaceId} workspaceName={activeWs?.displayName ?? null}
            hostTarget={hostTarget}
            isFocused={!isOccluded && !dragging} isResizingOrGliding={dragging}
            onRenameTab={(nextTitle) => setTerminalTitleOverrides((prev) => ({ ...prev, [tab.id]: nextTitle }))}
            onChangeEngine={(nextEngine) => {
              releaseTerminal(sessionId);
              closeBottomDrawerTab(scopeKeyRef.current, tab.id);
              const fresh = createTerminalDockTab(bottomDrawerTabs, {
                engine: nextEngine, title: terminalTitleOverrides[tab.id] || tab.title || 'Terminal',
              });
              openBottomDrawerTab(scopeKeyRef.current, fresh, { activate: true, openDrawer: true });
            }}
            onNewTerminalTab={() => openBottomDrawerTab(scopeKeyRef.current, createTerminalDockTab(bottomDrawerTabs), { activate: true, openDrawer: true })}
          />
        );
      }
      case 'diffs': {
        const diffsKey =
          hostTarget?.kind === 'remote'
            ? `bottom-diffs:${scopeKey}:remote:${hostTarget.nodeId}:${hostTarget.remoteWorkspaceId ?? ''}`
            : `bottom-diffs:${scopeKey}`;
        return <DiffsView key={diffsKey} scopeKey={scopeKey} surfaceRole="bottom-drawer" workspaceId={effectiveWorkspaceId} hostTarget={hostTarget} workspaces={workspaces} onSelectWorkspace={onSelectWorkspace} onOpenFileInEditor={openFile} />;
      }
      case 'files':
        return <FilesView key={`bottom-files:${scopeKey}`} scopeKey={scopeKey} workspaceId={effectiveWorkspaceId} workspaces={workspaces} onSelectWorkspace={onSelectWorkspace} />;
      case 'tasks':
        return <TicketsView workspaces={workspaces} selectedWorkspaceId={effectiveWorkspaceId} />;
      case 'odd-tracker':
        return <OddTrackerPanel workspaceId={effectiveWorkspaceId} onOpenFile={(filePath) => openPanelInRegion('files', 'bottom-drawer', { source: 'odd-tracker-bottom', payload: { candidate: filePath, workspaceId: effectiveWorkspaceId } })} />;
      case 'project-roadmap':
        return <ProjectRoadmapPanel workspaceId={effectiveWorkspaceId} onOpenFile={(filePath) => openPanelInRegion('files', 'bottom-drawer', { source: 'project-roadmap-bottom', payload: { candidate: filePath, workspaceId: effectiveWorkspaceId } })} />;
      case 'agents':
        return <SubagentInspectorView workspaceId={effectiveWorkspaceId} workspaces={workspaces} selectedThreadId={selectedThreadId} onStartAgent={onStartAgent} />;
      case 'quotas':
        return <QuotasTelemetryPanel workspaceId={effectiveWorkspaceId} />;
      case 'show':
        return <ShowPanel threadId={selectedThreadId} onOpenBrowserUrl={(url) => openBrowserInRightDock({ threadId: selectedThreadId, url })} />;
      case 'browser':
        return <BrowserView workspaceId={effectiveWorkspaceId} scopeKey={scopeKey} isOccluded={isOccluded} />;
      case 'mobile':
        return <MobileEmulatorView workspaceId={effectiveWorkspaceId} surfaceRole="bottom-drawer" isActive={!isOccluded} isOccluded={isOccluded} />;
      case 'sidecar':
        return tab.sidecarId ? <SidecarPanelView key={`bottom-sidecar:${scopeKey}:${tab.id}`} sidecarId={tab.sidecarId} viewPath={tab.viewPath ?? undefined} title={tab.title ?? undefined} workspaceId={effectiveWorkspaceId} isResizing={dragging} selectedThreadId={selectedThreadId} onOpenFileInEditor={openFile} /> : null;
      case 'mcp-app':
        return tab.mcpAppSpec ? <McpAppFrame key={`bottom-mcp:${scopeKey}:${tab.id}`} serverName={tab.mcpAppSpec.serverName} resourceUri={tab.mcpAppSpec.resourceUri} toolName={tab.mcpAppSpec.toolName} title={tab.title || tab.mcpAppSpec.title || tab.mcpAppSpec.toolName} mode="dock" workspaceId={effectiveWorkspaceId} isResizing={dragging} /> : null;
      case 'mod':
        return tab.modId ? <RegionModHost region="right-dock" modId={tab.modId} data={resolvedModData} onAction={resolvedModAction} workspaceId={effectiveWorkspaceId} threadId={selectedThreadId} onOpenFile={openFile} /> : null;
      default:
        return null;
    }
  };

  if (bottomDrawerVisibility === 'closed') return null;

  const effectiveVisibility =
    bottomDrawerVisibility === 'open' && isCompactHeight && !userExpandedCompact ? 'peek-strip' : bottomDrawerVisibility;
  const isOpen = effectiveVisibility === 'open';
  const activeTab = bottomDrawerTabs.find((t) => t.id === bottomDrawerActiveTabId) ?? bottomDrawerTabs[0] ?? null;

  return (
    <section
      aria-label={t('bottomDrawer')}
      className={`bottom-drawer-host${isOpen ? ' bottom-drawer-host--open' : ' bottom-drawer-host--peek'}${dragging ? ' bottom-drawer-host--resizing' : ''}`}
      data-testid="bottom-drawer-host"
      data-bottom-drawer-state={effectiveVisibility}
      data-user-expanded={userExpandedCompact ? 'true' : undefined}
      style={isOpen ? { height: `${effectiveHeightPx}px` } : undefined}
    >
      {dragging && <div aria-hidden="true" className="bottom-drawer__drag-overlay" />}
      {isOpen && (
        <hr className="bottom-drawer__grip" data-testid="bottom-drawer-grip" aria-label={t('resizeBottomDrawer')}
          aria-orientation="horizontal" aria-valuemin={MIN_BOTTOM_DRAWER_HEIGHT_PX} aria-valuemax={MAX_BOTTOM_DRAWER_HEIGHT_PX}
          aria-valuenow={effectiveHeightPx} data-dragging={dragging ? 'true' : undefined}
          onPointerDown={onGripDown} onDoubleClick={handleResetHeight} onKeyDown={onGripKeyDown} tabIndex={0} />
      )}
      <div className="bottom-drawer__bar">
        <div role="tablist" aria-label={t('bottomDrawerTabs')} className="bottom-drawer__tabs">
          {bottomDrawerTabs.length === 0 ? (
            <span className="bottom-drawer__empty-label">{t('bottomDrawer')}</span>
          ) : (
            bottomDrawerTabs.map((tab) => {
              const def = resolveLocalizedTabDef(tab, locale);
              const isSelected = isOpen && activeTab?.id === tab.id;
              return (
                <div key={tab.id} className={`bottom-drawer__tab${isSelected ? ' bottom-drawer__tab--selected' : ''}`} data-kind={tab.kind}>
                  <button type="button" role="tab" aria-selected={isSelected} className="bottom-drawer__tab-select" title={def.tooltip}
                    onClick={() => { setUserExpandedCompact(true); setBottomDrawerActiveTab(scopeKeyRef.current, tab.id, { openDrawer: true }); }}>
                    {def.renderIcon()}
                    <span>{terminalTitleOverrides[tab.id] || def.label}</span>
                  </button>
                  {isOpen && (
                    <button type="button" className="bottom-drawer__tab-close" aria-label={t('closeBottomTab', { label: def.label })} title={t('closeNamedTab', { label: def.label })}
                      onClick={(e) => { e.stopPropagation(); closeBottomTabWithCleanup(scopeKeyRef.current, tab.id, workspaceId); }}>
                      <CloseGlyph />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
        <div className="bottom-drawer__actions" ref={addMenuRef}>
          <button type="button" aria-label={t('addBottomPanel')} aria-expanded={isAddMenuOpen} aria-haspopup="menu"
            className={`bottom-drawer__action-btn${isAddMenuOpen ? ' bottom-drawer__action-btn--on' : ''}`}
            onClick={() => setIsAddMenuOpen((v) => !v)} title={t('addPanelToBottomDrawer')}>
            <PlusGlyph />
          </button>
          {isAddMenuOpen && (
            <div role="menu" aria-label={t('addBottomPanel')} className="bottom-drawer__menu">
              {addablePanels.map((def) => {
                const resolved = builtInPanelRegistry.resolveTabDef({ id: def.id, kind: def.kind });
                return (
                  <button key={def.id} type="button" role="menuitem" className="bottom-drawer__menu-row"
                    onClick={() => { setIsAddMenuOpen(false); setUserExpandedCompact(true); openPanelInRegion(def.id, 'bottom-drawer', { source: 'bottom-drawer-menu' }); }}>
                    {resolved.renderIcon()}
                    <span>{resolvePanelMenuLabel(def.id, def.menuLabel ?? def.title, locale)}</span>
                  </button>
                );
              })}
            </div>
          )}

          {isOpen ? (
            <button type="button" className="bottom-drawer__action-btn" aria-label={t('collapseToPeekStrip')} title={t('collapseToPeekStrip')}
              onClick={() => { setUserExpandedCompact(false); setBottomDrawerVisibility(scopeKeyRef.current, 'peek-strip'); }}>
              <Icon icon={ChevronDown} size={14} strokeWidth={1.75} />
            </button>
          ) : (
            <button type="button" className="bottom-drawer__action-btn" aria-label={t('expandBottomDrawer')} title={t('expandBottomDrawer')}
              onClick={() => { setUserExpandedCompact(true); setBottomDrawerVisibility(scopeKeyRef.current, 'open'); }}>
              <Icon icon={ChevronUp} size={14} strokeWidth={1.75} />
            </button>
          )}
          <button type="button" className="bottom-drawer__action-btn" aria-label={t('closeBottomDrawer')} title={t('closeBottomDrawer')}
            onClick={() => { setUserExpandedCompact(false); setBottomDrawerVisibility(scopeKeyRef.current, 'closed'); }}>
            <CloseGlyph />
          </button>
        </div>
      </div>

      {isOpen && (
        <div className="bottom-drawer__body" data-testid="bottom-drawer-body">
          {activeTab ? (
            <ErrorBoundary name={`BottomDrawerView:${activeTab.kind}`}>
              <React.Suspense fallback={<div className="bottom-drawer__fallback">{t('loadingPanel')}</div>}>
                {renderPanelBody(activeTab)}
              </React.Suspense>
            </ErrorBoundary>
          ) : (
            <div className="bottom-drawer__fallback">{t('selectOrAddPanel')}</div>
          )}
        </div>
      )}
    </section>
  );
};

export const BottomDrawerHost = React.memo(BottomDrawerHostInner);
