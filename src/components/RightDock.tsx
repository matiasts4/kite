import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  closeInactiveBrowserSurfaces,
  hideInactiveBrowserSurfaces,
} from './views/browser/browserSurfaceRegistry';
import { openFileInCenterWorkbench } from '../lib/filePreviewNav';
import { dispatchPanelCommand } from '../lib/panels/panelCommands';
import { useDockAvailableMods } from '../lib/mods/useRegionMods';
import type { ModWidgetAction } from '../lib/mods/modTypes';
import type { ModRuntimeDataContext } from './mods/DeclarativeModRenderer';
import '../lib/sessionThreadActivity';
import type { Workspace } from '../types';
import {
  type RightDockTabKind,
  type DockTabItem,
  computeResponsiveDockWidth,
} from './dock/dockConfig';
import {
  endSnapDrag,
  getSnapDragState,
  updateSnapDragPointer,
} from '../lib/workbench/tabSnapDragStore';
import {
  detachDockTabWithoutKill,
  emitCrossSurfaceTransfer,
} from './app/workbenchTabTransfer';
import { useMessages } from '../lib/i18n';
import { rightDockChromeMessages } from '../lib/i18n/messages/rightDockChrome';
import {
  type DockScopeKey,
  setSideDockSplit,
  updateDockScopeTabs,
  useDockScopeState,
} from './dock/dockScopeStore';
import type { DockHostTarget } from '../lib/remote/dockHostTarget';
import type { RightDockPanelRenderContext } from './dock/panelRegistry';
import { useDockSidecars } from './dock/useDockSidecars';
import { useDockCommands } from './dock/useDockCommands';
import { useDockResize } from './dock/useDockResize';
import { DockTabBar } from './dock/DockTabBar';
import { DockSplitContent } from './dock/DockSplitContent';

export type { RightDockTabKind, DockTabItem };
export type RightDockTab = RightDockTabKind;

export interface RightDockProps {
  visible: boolean;
  onClose: () => void;
  workspaceId: string | null;
  selectedThreadId?: string | null;
  hostTarget?: DockHostTarget;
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
  dockToggleTestId?: string;
}

const RightDockInner: React.FC<RightDockProps> = ({
  visible,
  onClose,
  workspaceId,
  selectedThreadId = null,
  hostTarget,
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
  dockToggleTestId,
}) => {
  const { locale, t } = useMessages(rightDockChromeMessages);
  const enabledDockMods = useDockAvailableMods();
  const menuDockMods = enabledDockMods;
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
  const selectedThreadIdRef = useRef<string | null>(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;

  const scopeState = useDockScopeState(effectiveScopeKey);
  const tabs = scopeState.tabs;
  const activeTabId = scopeState.activeTabId;
  const tabsRef = useRef<DockTabItem[]>(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef<string>(activeTabId);
  activeTabIdRef.current = activeTabId;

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

  const [isNewTabMenuOpen, setIsNewTabMenuOpen] = useState(false);

  useEffect(() => {
    setIsNewTabMenuOpen(false);
  }, [effectiveScopeKey]);

  useEffect(() => {
    if (!visible) {
      setIsNewTabMenuOpen(false);
    }
  }, [visible]);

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
    const hasWorkspaceCatalog = Boolean(workspaces && workspaces.length > 0);
    if (workspaceId && (!hasWorkspaceCatalog || workspaces.some((w) => w.id === workspaceId))) {
      return workspaceId;
    }
    if (savedWorkspaceId && workspaces?.some((w) => w.id === savedWorkspaceId)) {
      return savedWorkspaceId;
    }
    return workspaces?.[0]?.id ?? workspaceId ?? null;
  }, [workspaceId, savedWorkspaceId, workspaces]);
  const effectiveWorkspaceIdRef = useRef<string | null>(effectiveWorkspaceId);
  effectiveWorkspaceIdRef.current = effectiveWorkspaceId;

  useEffect(() => {
    if (visible && !workspaceId && effectiveWorkspaceId && onSelectWorkspace) {
      onSelectWorkspace(effectiveWorkspaceId);
    }
  }, [visible, workspaceId, effectiveWorkspaceId, onSelectWorkspace]);

  useEffect(() => {
    if (!visible && !workspaceId && effectiveScopeKey === 'code') return;
    hideInactiveBrowserSurfaces(effectiveWorkspaceId, effectiveScopeKey, 'right-dock');
    if (effectiveScopeKey === 'code') {
      void closeInactiveBrowserSurfaces(effectiveWorkspaceId);
    }
  }, [visible, workspaceId, effectiveWorkspaceId, effectiveScopeKey]);

  const materializedScopePairsRef = useRef<Set<string>>(new Set());

  const {
    viewportWidth,
    dragging,
    draggingSplit,
    asideRef,
    pageContainerRef,
    splitPrimaryRef,
    dockPhase,
    isWidthGliding,
    dockMounted,
    isClosing,
    isEntering,
    dockTransitioning,
    dockMotionActive,
    renderedPanelWidth,
    renderedTabs,
    activeTab,
    secondaryCandidates,
    secondaryTab,
    canSplitDock,
    isSplitActive,
    effectiveSplitRatioPct,
    asideInlineStyle,
    onGripDown,
    onGripDoubleClick,
    onSplitDividerDown,
    onSplitDividerDoubleClick,
    onSplitDividerKeyDown,
  } = useDockResize({
    visible,
    effectiveScopeKey,
    effectiveScopeKeyRef,
    scopeState,
    tabs,
    activeTabId,
    activeLayoutId,
    seededDockRatioPct,
    layoutResizeWidthPx,
    materializedScopePairsRef,
  });

  const {
    requestedSubagentTarget,
    setRequestedSubagentTarget,
    liveSubagentsCount,
    setLiveSubagentsCount,
    browserAttention,
    androidAttention,
    agentsDockSummary,
    requestedVoiceCallId,
    setRequestedVoiceCallId,
    requestedVoiceThreadId,
    setRequestedVoiceThreadId,
    uiSidecars,
    uiSidecarsRef,
    panelMcpAppEntrypoints,
    refreshUiSidecars,
    trackedSubagentThreadIdRef,
    lastReportedSubagentThreadRef,
  } = useDockSidecars({
    visible,
    deferFetch: dockMotionActive,
    isNewTabMenuOpen,
    effectiveWorkspaceId,
    effectiveWorkspaceIdRef,
    selectedThreadId,
    selectedThreadIdRef,
    activeSubagentsCount,
    materializedScopePairsRef,
  });

  const {
    applyBrowserRequest,
    handleCloseTab,
    handleRenameTerminalTab,
    handleChangeTerminalEngine,
    handleNewTerminalTab,
    handleOpenStandardTab,
    handleOpenSidecarTab,
    handleOpenMcpAppTab,
    handleOpenModTab,
    handleExploreMods,
  } = useDockCommands({
    visibleRef,
    onCloseRef,
    effectiveScopeKeyRef,
    effectiveWorkspaceId,
    tabsRef,
    activeTabIdRef,
    setTabs,
    setActiveTabId,
    setIsNewTabMenuOpen,
    uiSidecarsRef,
    refreshUiSidecars,
    setRequestedSubagentTarget,
    setLiveSubagentsCount,
    trackedSubagentThreadIdRef,
    lastReportedSubagentThreadRef,
    setRequestedVoiceCallId,
    setRequestedVoiceThreadId,
    resolvedModAction,
  });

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

  const canMoveToCenter = Boolean(
    activeTab &&
      (activeTab.kind === 'terminal' || activeTab.kind === 'diffs' || activeTab.kind === 'mobile')
  );

  const handleMoveActiveTabToCenter = useCallback(() => {
    if (!activeTab || typeof window === 'undefined') return;
    if (activeTab.kind === 'terminal') {
      window.dispatchEvent(
        new CustomEvent('kite:workbench:open-terminal', {
          detail: {
            terminalId: activeTab.terminalSessionId || activeTab.id,
            title: activeTab.title?.trim() || 'Terminal',
            workspaceId: effectiveWorkspaceId,
          },
        })
      );
      detachDockTabWithoutKill(effectiveScopeKeyRef.current, activeTab.id);
    } else if (activeTab.kind === 'diffs') {
      window.dispatchEvent(
        new CustomEvent('kite:workbench:open-diff', {
          detail: {
            path: '',
            workspaceId: effectiveWorkspaceId,
          },
        })
      );
      detachDockTabWithoutKill(effectiveScopeKeyRef.current, activeTab.id);
    } else if (activeTab.kind === 'mobile') {
      window.dispatchEvent(
        new CustomEvent('kite:workbench:open-mobile', {
          detail: {
            workspaceId: effectiveWorkspaceId,
            split: 'horizontal',
          },
        })
      );
      detachDockTabWithoutKill(effectiveScopeKeyRef.current, activeTab.id);
    }
  }, [activeTab, effectiveWorkspaceId]);

  const buildPanelRenderContext = (
    tab: DockTabItem,
    overrides?: { isFocusedOverride?: boolean }
  ): RightDockPanelRenderContext => ({
    tab,
    effectiveScopeKey,
    scopeKey,
    effectiveWorkspaceId,
    selectedThreadId,
    hostTarget,
    isOccluded: isOccluded || isEntering || isClosing,
    dragging: dragging || draggingSplit,
    isResizingOrGliding: dragging || draggingSplit || dockMotionActive,
    isClosing,
    isFocusedOverride: overrides?.isFocusedOverride,
    workspaces,
    onSelectWorkspace,
    onStartAgent,
    requestedSubagentTarget,
    onClearSubagentTarget: () => setRequestedSubagentTarget(null),
    requestedVoiceCallId,
    requestedVoiceThreadId,
    onOpenFileInEditor: (filePath) => {
      openFileInCenterWorkbench({
        path: filePath,
        workspaceId: effectiveWorkspaceId,
        preview: true,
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
      {dockMounted && (
        <aside
          ref={asideRef}
          aria-hidden={isClosing || undefined}
          data-dock-motion={dockPhase}
          data-scope-key={effectiveScopeKey}
          data-dock-tab-count={tabs.length}
          data-split-active={isSplitActive ? 'true' : undefined}
          className={`app-browser-sidebar${dragging ? ' app-browser-sidebar--resizing' : ''}${dockTransitioning ? ' app-browser-sidebar--transitioning' : ''}${isClosing ? ' app-browser-sidebar--closing' : ''}${isWidthGliding ? ' app-browser-sidebar--width-gliding' : ''}`}
          data-testid="app-browser-sidebar"
          style={asideInlineStyle}
          onDragOver={(event) => {
            if (!getSnapDragState().active) return;
            const target = updateSnapDragPointer(event.clientX, event.clientY);
            if (target?.allowed && target.surface === 'right-dock') {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
            } else {
              event.dataTransfer.dropEffect = 'none';
            }
          }}
          onDrop={(event) => {
            if (!getSnapDragState().active) return;
            const { payload, target } = endSnapDrag();
            if (!payload || !target || !target.allowed || target.surface !== 'right-dock') return;
            if (payload.sourceSurface !== 'center') return;
            event.preventDefault();
            emitCrossSurfaceTransfer({
              direction: 'to-right-dock',
              payload,
              target: { ...target, scopeKey: effectiveScopeKeyRef.current },
            });
          }}
        >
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

          <div className="app-browser-sidebar__inner">
            <DockTabBar
              visible={visible}
              tabs={tabs}
              renderedTabs={renderedTabs}
              activeTab={activeTab}
              activeTabId={activeTabId}
              setActiveTabId={setActiveTabId}
              setTabs={setTabs}
              handleCloseTab={handleCloseTab}
              effectiveScopeKeyRef={effectiveScopeKeyRef}
              viewportWidth={viewportWidth}
              isResizing={dragging}
              canSplitDock={canSplitDock}
              isSplitActive={isSplitActive}
              canMoveToCenter={canMoveToCenter}
              onMoveActiveTabToCenter={handleMoveActiveTabToCenter}
              isNewTabMenuOpen={isNewTabMenuOpen}
              setIsNewTabMenuOpen={setIsNewTabMenuOpen}
              uiSidecars={uiSidecars}
              panelMcpAppEntrypoints={panelMcpAppEntrypoints}
              menuDockMods={menuDockMods}
              handleOpenStandardTab={handleOpenStandardTab}
              handleOpenSidecarTab={handleOpenSidecarTab}
              handleOpenMcpAppTab={handleOpenMcpAppTab}
              handleOpenModTab={handleOpenModTab}
              handleExploreMods={handleExploreMods}
              browserAttention={browserAttention}
              androidAttention={androidAttention}
              activeSubagentsCount={activeSubagentsCount}
              liveSubagentsCount={liveSubagentsCount}
              agentsDockSummary={agentsDockSummary}
              locale={locale}
              t={t}
              onClose={onClose}
              dockToggleTestId={dockToggleTestId}
            />

            <DockSplitContent
              pageContainerRef={pageContainerRef}
              splitPrimaryRef={splitPrimaryRef}
              isSplitActive={isSplitActive}
              activeTab={activeTab}
              secondaryTab={secondaryTab}
              secondaryCandidates={secondaryCandidates}
              keepAliveTerminalTabs={keepAliveTerminalTabs}
              effectiveSplitRatioPct={effectiveSplitRatioPct}
              draggingSplit={draggingSplit}
              onSplitDividerDown={onSplitDividerDown}
              onSplitDividerDoubleClick={onSplitDividerDoubleClick}
              onSplitDividerKeyDown={onSplitDividerKeyDown}
              onPromoteSecondaryTab={(tabId) => {
                setSideDockSplit(effectiveScopeKeyRef.current, { enabled: false });
                setActiveTabId(tabId);
              }}
              effectiveScopeKeyRef={effectiveScopeKeyRef}
              buildPanelRenderContext={buildPanelRenderContext}
              locale={locale}
              t={t}
            />
          </div>
        </aside>
      )}
    </>
  );
};

export const RightDock = React.memo(RightDockInner);
