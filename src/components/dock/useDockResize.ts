import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, type MutableRefObject } from 'react';
import { setBrowserDragPassthrough } from '../../lib/ipc/browser';
import {
  BROWSER_DRAG_BOUNDS_EVENT,
  BROWSER_DRAG_STATE_EVENT,
  setBrowserDragChromeCacheActive,
} from '../views/browser/browserGeometry';
import { isViewportCollapsedOrHidden, readStableViewportWidth } from '../../lib/viewportGuard';
import {
  getActiveTemplateState,
  resetLayoutResizeOverrides,
  setLayoutResizeOverride,
} from '../../lib/templates/templateRuntime';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import { setTerminalDividerDragging } from '../../lib/terminalViewport';
import { prefersReducedMotion } from '../../motion/contract';
import {
  computeResponsiveDockWidth,
  readVisibleLeftSidebarWidth,
  type DockTabItem,
} from './dockConfig';
import {
  DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT,
  MAX_SIDE_DOCK_SPLIT_RATIO_PCT,
  MIN_SIDE_DOCK_SPLIT_RATIO_PCT,
  type DockScopeKey,
  resolveScopedDockWidth,
  setDockScopeWidth,
  setSideDockSplitRatio,
  type DockScopeState,
} from './dockScopeStore';

const DOCK_OPEN_TRANSITION_MS = 160;
const DOCK_CLOSE_TRANSITION_MS = 130;
const DOCK_WIDTH_TRANSITION_MS = 160;
const DOCK_SLIDE_OFFSET_PX = 24;

export type DockMotionPhase = 'closed' | 'entering' | 'open' | 'closing';

export interface UseDockResizeParams {
  visible: boolean;
  effectiveScopeKey: DockScopeKey;
  effectiveScopeKeyRef: MutableRefObject<DockScopeKey>;
  scopeState: DockScopeState;
  tabs: DockTabItem[];
  activeTabId: string;
  activeLayoutId?: string;
  seededDockRatioPct?: number;
  layoutResizeWidthPx?: number;
  materializedScopePairsRef: MutableRefObject<Set<string>>;
}

export function useDockResize({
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
}: UseDockResizeParams) {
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
  const effectivePanelWidth = (() => {
    const sidebarWidthPx = readVisibleLeftSidebarWidth();
    if (effectiveLayoutId !== 'default') {
      if (typeof effectiveResizeWidthPx === 'number' && Number.isFinite(effectiveResizeWidthPx)) {
        return computeResponsiveDockWidth(effectiveResizeWidthPx, viewportWidth, sidebarWidthPx);
      }
      if (typeof effectiveSeedRatioPct === 'number' && Number.isFinite(effectiveSeedRatioPct)) {
        return computeResponsiveDockWidth(
          Math.round((effectiveSeedRatioPct / 100) * viewportWidth),
          viewportWidth,
          sidebarWidthPx
        );
      }
    }
    return resolveScopedDockWidth(scopeState, viewportWidth, sidebarWidthPx);
  })();

  const [dragging, setDragging] = useState(false);
  const widthRef = useRef(effectivePanelWidth);
  if (!dragging) {
    widthRef.current = effectivePanelWidth;
  }
  const asideRef = useRef<HTMLElement | null>(null);
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const splitPrimaryRef = useRef<HTMLDivElement | null>(null);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const splitRatioRef = useRef(scopeState.sideDockSplit.ratioPct);
  if (!draggingSplit) {
    splitRatioRef.current = scopeState.sideDockSplit.ratioPct;
  }

  useEffect(() => {
    setDragging(false);
  }, [effectiveScopeKey]);

  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextWidthGlideRef = useRef<boolean>(false);

  const [dockPhase, setDockPhase] = useState<DockMotionPhase>(() =>
    visible ? 'open' : 'closed'
  );
  const [isOpenSettling, setIsOpenSettling] = useState(false);
  const [isWidthGliding, setIsWidthGliding] = useState(false);
  const dockPhaseRef = useRef<DockMotionPhase>(dockPhase);
  dockPhaseRef.current = dockPhase;
  const openRafRef = useRef<number | null>(null);
  const openRaf2Ref = useRef<number | null>(null);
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
    if (openRaf2Ref.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(openRaf2Ref.current);
    }
    openRaf2Ref.current = null;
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
      setIsOpenSettling(false);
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
          setIsOpenSettling(false);
        } else {
          dockPhaseRef.current = 'entering';
          setDockPhase('entering');
          setIsOpenSettling(true);
          const commitOpen = () => {
            if (openRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(openRafRef.current);
              openRafRef.current = null;
            }
            if (openRaf2Ref.current !== null && typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(openRaf2Ref.current);
              openRaf2Ref.current = null;
            }
            if (openFallbackTimerRef.current !== null) {
              window.clearTimeout(openFallbackTimerRef.current);
              openFallbackTimerRef.current = null;
            }
            if (dockPhaseRef.current !== 'entering') return;
            dockPhaseRef.current = 'open';
            setDockPhase('open');
            openSettlingTimerRef.current = window.setTimeout(() => {
              openSettlingTimerRef.current = null;
              setIsOpenSettling(false);
            }, DOCK_OPEN_TRANSITION_MS + 20);
          };
          // Double-rAF guarantees initial translate3d/opacity paints before the GPU slide begins
          // with zero synchronous offsetWidth layout flush.
          openRafRef.current = requestAnimationFrame(() => {
            openRafRef.current = null;
            if (dockPhaseRef.current !== 'entering') return;
            openRaf2Ref.current = requestAnimationFrame(commitOpen);
          });
          openFallbackTimerRef.current = window.setTimeout(commitOpen, 60);
        }
      } else if (phase === 'closing') {
        cancelOpenSchedule();
        dockPhaseRef.current = 'open';
        setDockPhase('open');
        if (!reduced) {
          setIsOpenSettling(true);
          openSettlingTimerRef.current = window.setTimeout(() => {
            openSettlingTimerRef.current = null;
            setIsOpenSettling(false);
          }, DOCK_OPEN_TRANSITION_MS + 20);
        } else {
          setIsOpenSettling(false);
        }
      }
    } else {
      cancelOpenSchedule();
      setIsOpenSettling(false);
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
  }, [visible, effectiveScopeKey, cancelOpenSchedule, cancelCloseSchedule, cancelWidthGlide, materializedScopePairsRef]);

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
    effectiveScopeKey,
    cancelWidthGlide,
    materializedScopePairsRef,
  ]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      cancelOpenSchedule();
      cancelCloseSchedule();
      cancelWidthGlide();
    };
  }, [cancelOpenSchedule, cancelCloseSchedule, cancelWidthGlide]);

  const onGripDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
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
    const dragSidebarWidth = readVisibleLeftSidebarWidth();
    let dragRafId: number | null = null;
    let finished = false;

    const applyDomWidth = (px: number, commitCustomProp = false) => {
      const asideEl = asideRef.current;
      if (asideEl) {
        if (commitCustomProp) {
          asideEl.style.setProperty('--app-browser-width', `${px}px`);
        }
        asideEl.style.width = `${px}px`;
        asideEl.style.minWidth = `${px}px`;
      }
      gripEl.setAttribute('aria-valuenow', String(px));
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
      const next = computeResponsiveDockWidth(
        startWidth - (ev.clientX - startX),
        window.innerWidth,
        dragSidebarWidth
      );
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
      applyDomWidth(widthRef.current, true);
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
      void setBrowserDragPassthrough(false)
        .catch((err) => {
          console.warn('[RightDock] Failed to disable browser drag passthrough:', err);
        })
        .finally(() => {
          window.dispatchEvent(
            new CustomEvent(BROWSER_DRAG_BOUNDS_EVENT, { detail: { forceFullPresent: true } })
          );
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
      void setBrowserDragPassthrough(false)
        .catch((err) => {
          console.warn('[RightDock] Failed to disable split drag passthrough:', err);
        })
        .finally(() => {
          window.dispatchEvent(
            new CustomEvent(BROWSER_DRAG_BOUNDS_EVENT, { detail: { forceFullPresent: true } })
          );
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

  const dockMounted = dockPhase !== 'closed';
  const isClosing = dockPhase === 'closing';
  const isEntering = dockPhase === 'entering';
  const dockTransitioning = isEntering || isOpenSettling || isClosing;
  const dockMotionActive = dockTransitioning || isWidthGliding;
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

  useLayoutEffect(() => {
    if (dragging) return;
    const asideEl = asideRef.current;
    if (!asideEl) return;
    asideEl.style.setProperty('--app-browser-width', `${renderedPanelWidth}px`);
    asideEl.style.width = `${renderedPanelWidth}px`;
    asideEl.style.minWidth = `${renderedPanelWidth}px`;
  }, [dragging, dockMounted, renderedPanelWidth]);

  useLayoutEffect(() => {
    if (draggingSplit || !isSplitActive) return;
    const primaryEl = splitPrimaryRef.current;
    if (!primaryEl) return;
    primaryEl.style.flexBasis = `${effectiveSplitRatioPct}%`;
  }, [draggingSplit, isSplitActive, effectiveSplitRatioPct]);

  // Keep layout width fixed at renderedPanelWidth across open/close transitions so the center
  // chat pane reflows once instead of every animation frame; animate purely on GPU transform/opacity.
  // Clear transform once settled so fixed modals/popovers inside the dock remain viewport-anchored.
  const asideInlineStyle: React.CSSProperties = isEntering || isClosing
    ? ({
        '--app-browser-width': `${renderedPanelWidth}px`,
        width: renderedPanelWidth,
        minWidth: renderedPanelWidth,
        opacity: 0,
        transform: `translate3d(${DOCK_SLIDE_OFFSET_PX}px, 0, 0)`,
        flex: 'none',
      } as React.CSSProperties)
    : isOpenSettling
      ? ({
          '--app-browser-width': `${renderedPanelWidth}px`,
          width: renderedPanelWidth,
          minWidth: renderedPanelWidth,
          opacity: 1,
          transform: 'translate3d(0, 0, 0)',
          flex: 'none',
        } as React.CSSProperties)
      : ({
          '--app-browser-width': `${renderedPanelWidth}px`,
          width: renderedPanelWidth,
          minWidth: renderedPanelWidth,
          opacity: 1,
          flex: 'none',
        } as React.CSSProperties);

  return {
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
  };
}
