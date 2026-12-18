import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { isAndroidDeviceHubSidecar } from '../../lib/ipc/androidQa';
import type { McpAppEntrypointDto, SidecarStatusSnapshot } from '../../lib/ipc/pluginRuntime';
import { builtInPanelRegistry } from '../../lib/panels/builtInPanels';
import type { ActiveRegionMod } from '../../lib/mods/modTypes';
import { AgentStatusIndicator } from '../ui/AgentStatusIndicator';
import {
  CloseGlyph,
  PlusGlyph,
  Maximize2Glyph,
  Minimize2Glyph,
  RowsGlyph,
} from '../dockIcons';
import {
  type DockTabItem,
  type StandardMenuTabKind,
  type TabResolvedDef,
  resolveLocalizedTabDef,
} from './dockConfig';
import {
  type DockScopeKey,
  toggleSideDockSplit,
} from './dockScopeStore';
import {
  type TabBox,
  TAB_GAP,
  calculateSlot,
  calculateTabShifts,
  clampDragOffset,
  calculateSlotLeft,
  getKeyboardNextIndex,
  usePointerDrag,
} from './dockTabPhysics';
import { DockNewTabMenu } from './DockNewTabMenu';

export interface DockTabBarProps {
  visible: boolean;
  tabs: DockTabItem[];
  renderedTabs: DockTabItem[];
  activeTab: DockTabItem | undefined;
  activeTabId: string;
  setActiveTabId: (nextTabId: string, targetScope?: DockScopeKey) => void;
  setTabs: (updater: React.SetStateAction<DockTabItem[]>, targetScope?: DockScopeKey) => void;
  handleCloseTab: (tabId: string) => void;
  effectiveScopeKeyRef: React.MutableRefObject<DockScopeKey>;
  viewportWidth: number;
  isResizing?: boolean;
  isFullScreen: boolean;
  setIsFullScreen: (next: boolean | ((prev: boolean) => boolean)) => void;
  canSplitDock: boolean;
  isSplitActive: boolean;
  isNewTabMenuOpen: boolean;
  setIsNewTabMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  uiSidecars: SidecarStatusSnapshot[];
  panelMcpAppEntrypoints: McpAppEntrypointDto[];
  menuDockMods: ActiveRegionMod[];
  handleOpenStandardTab: (kind: StandardMenuTabKind) => void;
  handleOpenSidecarTab: (sidecar: SidecarStatusSnapshot) => void;
  handleOpenMcpAppTab: (entry: McpAppEntrypointDto) => void;
  handleOpenModTab: (entry: ActiveRegionMod) => void;
  handleExploreMods: () => void;
  browserAttention: { pendingCount: number; pausedCount: number; activeCount: number };
  androidAttention: { pausedCount: number; activeCount: number };
  activeSubagentsCount?: number;
  liveSubagentsCount: number;
  agentsDockSummary: { runningCount: number; waitingCount: number; unreadCount: number };
  locale: 'en' | 'es';
  t: (key: any, vars?: Record<string, string | number>) => string;
}

export const DockTabBar: React.FC<DockTabBarProps> = ({
  visible,
  tabs,
  renderedTabs,
  activeTab,
  activeTabId,
  setActiveTabId,
  setTabs,
  handleCloseTab,
  effectiveScopeKeyRef,
  viewportWidth,
  isResizing = false,
  isFullScreen,
  setIsFullScreen,
  canSplitDock,
  isSplitActive,
  isNewTabMenuOpen,
  setIsNewTabMenuOpen,
  uiSidecars,
  panelMcpAppEntrypoints,
  menuDockMods,
  handleOpenStandardTab,
  handleOpenSidecarTab,
  handleOpenMcpAppTab,
  handleOpenModTab,
  handleExploreMods,
  browserAttention,
  androidAttention,
  activeSubagentsCount,
  liveSubagentsCount,
  agentsDockSummary,
  locale,
  t,
}) => {
  const [highlightedMenuId, setHighlightedMenuId] = useState<string | null>(null);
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
  }, [setTabs]);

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

  useEffect(() => {
    const pendingId = focusPendingTabIdRef.current;
    if (pendingId !== null) {
      focusPendingTabIdRef.current = null;
      tabButtonRefs.current.get(pendingId)?.focus();
    }
  });

  const isResizingRef = useRef(isResizing);
  isResizingRef.current = isResizing;

  useEffect(() => {
    if (!visible || !activeTabId) return;
    const container = tabsContainerRef.current;
    const scrollActiveIntoView = () => {
      if (isResizingRef.current) return;
      if (!container || container.scrollWidth <= container.clientWidth + 1) return;
      const activeEl = tabElementsRef.current.get(activeTabId);
      if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      }
    };
    scrollActiveIntoView();
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      scrollActiveIntoView();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [visible, activeTabId, tabs.length, viewportWidth, isFullScreen, isResizing]);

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
    handleOpenStandardTab,
    handleOpenMcpAppTab,
    handleOpenModTab,
    handleExploreMods,
    handleOpenSidecarTab,
    setIsNewTabMenuOpen,
  ]);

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

  return (
    <div
      className={`side-panel-header${activeDrag !== null ? ' side-panel-header--dragging' : ''}`}
      data-tooltip-placement="above"
    >
      <span aria-live="polite" className="sr-only">
        {announcement || activeTab?.kind}
      </span>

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
  );
};
