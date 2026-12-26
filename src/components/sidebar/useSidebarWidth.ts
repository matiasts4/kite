import React, { useEffect, useMemo, useRef, useState } from 'react';
import { setBrowserDragPassthrough } from '../../lib/ipc';
import type { EffectiveLayoutStructure } from '../../lib/templates/surfaceSlotTypes';
import {
  TEMPLATE_CHANGED_EVENT,
  getActiveTemplateState,
  resetLayoutResizeOverrides,
  setLayoutResizeOverride,
} from '../../lib/templates/templateRuntime';
import { isViewportCollapsedOrHidden, readStableViewportWidth } from '../../lib/viewportGuard';
import {
  BROWSER_DRAG_BOUNDS_EVENT,
  BROWSER_DRAG_STATE_EVENT,
  invalidateBrowserChromeRectCache,
} from '../views/browser/browserGeometry';

export const SIDEBAR_WIDTH_STORAGE_KEY = 'kite:sidebar-width';
export const SIDEBAR_DEFAULT_WIDTH = 252;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 360;
export const SIDEBAR_ICON_RAIL_WIDTH = 52;
const SIDEBAR_STEP_PX = 12;

export function useActiveLayoutId(): string {
  const readId = () => {
    const state = getActiveTemplateState();
    return (state.previewTemplateManifest ?? state.activeTemplate)?.id ?? 'default';
  };
  const [layoutId, setLayoutId] = useState<string>(readId);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setLayoutId(readId());
    sync();
    window.addEventListener(TEMPLATE_CHANGED_EVENT, sync);
    return () => window.removeEventListener(TEMPLATE_CHANGED_EVENT, sync);
  }, []);
  return layoutId;
}

export function clampSidebarWidth(width: number, viewportWidth: number): number {
  const safe = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH;
  const bounded = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(safe)));
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return bounded;
  }
  if (viewportWidth <= 860) {
    return Math.min(bounded, 184);
  }
  if (viewportWidth <= 960) {
    return Math.min(bounded, 216);
  }
  return bounded;
}

function loadInitialSidebarWidth(): number {
  if (typeof window === 'undefined') return SIDEBAR_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return SIDEBAR_DEFAULT_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return SIDEBAR_DEFAULT_WIDTH;
    return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(parsed)));
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

function persistSidebarWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // ignore storage errors in restricted environments
  }
}

export interface UseSidebarWidthOptions {
  activeLayoutId: string;
  layoutStructure: EffectiveLayoutStructure;
  sidebarPosition: 'left' | 'right';
  isIconRail: boolean;
}

export function useSidebarWidth({
  activeLayoutId,
  layoutStructure,
  sidebarPosition,
  isIconRail,
}: UseSidebarWidthOptions) {
  const layoutSeedWidth = useMemo(() => {
    if (activeLayoutId === 'default') return SIDEBAR_DEFAULT_WIDTH;
    const rawSeed =
      layoutStructure.proportions.sidebarWidthPx ??
      (layoutStructure.sidebarVariant === 'compact-rail' ? 204 : SIDEBAR_DEFAULT_WIDTH);
    return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(rawSeed)));
  }, [activeLayoutId, layoutStructure.proportions.sidebarWidthPx, layoutStructure.sidebarVariant]);

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (activeLayoutId === 'default') {
      return loadInitialSidebarWidth();
    }
    const override = layoutStructure.resizeOverrides.sidebarWidthPx;
    if (typeof override === 'number' && Number.isFinite(override) && override >= SIDEBAR_MIN_WIDTH) {
      return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(override)));
    }
    return layoutSeedWidth;
  });
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    readStableViewportWidth(1366),
  );
  const [isResizing, setIsResizing] = useState(false);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (isResizing) return;
    if (activeLayoutId === 'default') {
      const nextDefault = loadInitialSidebarWidth();
      setSidebarWidth(nextDefault);
      sidebarWidthRef.current = nextDefault;
      return;
    }
    const override = layoutStructure.resizeOverrides.sidebarWidthPx;
    const next =
      typeof override === 'number' && Number.isFinite(override) && override >= SIDEBAR_MIN_WIDTH
        ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(override)))
        : layoutSeedWidth;
    setSidebarWidth(next);
    sidebarWidthRef.current = next;
  }, [activeLayoutId, layoutSeedWidth, layoutStructure.resizeOverrides.sidebarWidthPx, isResizing]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleViewportResize = () => {
      if (isViewportCollapsedOrHidden()) return;
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleViewportResize);
    document.addEventListener('visibilitychange', handleViewportResize);
    return () => {
      window.removeEventListener('resize', handleViewportResize);
      document.removeEventListener('visibilitychange', handleViewportResize);
    };
  }, []);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const effectiveWidth = isIconRail
    ? SIDEBAR_ICON_RAIL_WIDTH
    : clampSidebarWidth(sidebarWidth, viewportWidth);
  const resizeDeltaSign = sidebarPosition === 'right' ? -1 : 1;

  const commitSidebarWidth = (nextWidth: number) => {
    const clamped = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(nextWidth)));
    setSidebarWidth(clamped);
    sidebarWidthRef.current = clamped;
    setLayoutResizeOverride(activeLayoutId, { sidebarWidthPx: clamped });
    if (activeLayoutId === 'default') {
      persistSidebarWidth(clamped);
    }
  };

  const handleGripPointerDown = (e: React.PointerEvent<HTMLHRElement>) => {
    if (e.button !== 0 || isIconRail) return;
    e.preventDefault();
    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = effectiveWidth;
    const sign = resizeDeltaSign;
    const gripEl = e.currentTarget;
    const sidebarEl =
      gripEl.closest<HTMLElement>('.sidebar') ??
      document.querySelector<HTMLElement>('.sidebar');
    const prevMinWidth = sidebarEl?.style.minWidth ?? '';
    const prevFlexBasis = sidebarEl?.style.flexBasis ?? '';
    let dragRafId: number | null = null;
    let finished = false;
    let pendingWidth = startWidth;

    const applyDomWidth = (next: number) => {
      gripEl.setAttribute('aria-valuenow', String(next));
      if (sidebarEl) {
        sidebarEl.style.width = `${next}px`;
        sidebarEl.style.minWidth = `${next}px`;
        sidebarEl.style.flexBasis = `${next}px`;
      } else {
        setSidebarWidth(next);
      }
      // Sidebar moves safeLeft on every drag frame, so never freeze the chrome inset cache.
      invalidateBrowserChromeRectCache();
      window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
    };

    invalidateBrowserChromeRectCache();
    window.dispatchEvent(
      new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: true } }),
    );
    void setBrowserDragPassthrough(true).catch((err) => {
      console.warn('[useSidebarWidth] Failed to enable browser drag passthrough:', err);
    });
    setIsResizing(true);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const delta = (moveEvent.clientX - startX) * sign;
      const next = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, Math.round(startWidth + delta)),
      );
      if (next === sidebarWidthRef.current) return;
      sidebarWidthRef.current = next;
      pendingWidth = next;
      gripEl.setAttribute('aria-valuenow', String(next));
      if (typeof requestAnimationFrame === 'function') {
        if (dragRafId === null) {
          dragRafId = requestAnimationFrame(() => {
            dragRafId = null;
            applyDomWidth(pendingWidth);
          });
        }
      } else {
        applyDomWidth(next);
      }
    };

    const stopDragging = () => {
      if (finished) return;
      finished = true;
      if (dragRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafId);
        dragRafId = null;
      }
      applyDomWidth(sidebarWidthRef.current);
      if (sidebarEl) {
        sidebarEl.style.minWidth = prevMinWidth;
        sidebarEl.style.flexBasis = prevFlexBasis;
      }
      setSidebarWidth(sidebarWidthRef.current);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
      window.removeEventListener('blur', stopDragging);
      dragCleanupRef.current = null;
      setIsResizing(false);
      invalidateBrowserChromeRectCache();
      setLayoutResizeOverride(activeLayoutId, { sidebarWidthPx: sidebarWidthRef.current });
      if (activeLayoutId === 'default') {
        persistSidebarWidth(sidebarWidthRef.current);
      }
      window.dispatchEvent(
        new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: false } }),
      );
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          invalidateBrowserChromeRectCache();
          window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
        });
      }
      void setBrowserDragPassthrough(false).catch((err) => {
        console.warn('[useSidebarWidth] Failed to disable browser drag passthrough:', err);
      });
    };

    dragCleanupRef.current = stopDragging;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);
    window.addEventListener('blur', stopDragging);
  };

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLHRElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitSidebarWidth(sidebarWidth - SIDEBAR_STEP_PX * resizeDeltaSign);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitSidebarWidth(sidebarWidth + SIDEBAR_STEP_PX * resizeDeltaSign);
    } else if (e.key === 'Home') {
      e.preventDefault();
      commitSidebarWidth(SIDEBAR_MIN_WIDTH);
    } else if (e.key === 'End') {
      e.preventDefault();
      commitSidebarWidth(SIDEBAR_MAX_WIDTH);
    }
  };

  const handleGripDoubleClick = () => {
    resetLayoutResizeOverrides(activeLayoutId, 'sidebarWidthPx');
    setSidebarWidth(layoutSeedWidth);
    sidebarWidthRef.current = layoutSeedWidth;
    if (activeLayoutId === 'default') {
      persistSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    }
  };

  return {
    effectiveWidth,
    isResizing,
    handleGripPointerDown,
    handleGripKeyDown,
    handleGripDoubleClick,
  };
}
