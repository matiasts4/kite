import { useEffect } from 'react';
import {
  acquireBrowserOcclusion,
  releaseBrowserCutout,
  releaseBrowserOcclusion,
  upsertBrowserCutout,
} from './browserOcclusion';

/**
 * Selectors for floating UI surfaces (popovers, menus, dropdowns, tooltips, toasts,
 * dialogs, approval cards, find bar) that must always appear above the native Win32
 * WebView2 browser surface without requiring manual per-component wiring.
 */
export const BROWSER_AUTO_OVERLAY_SELECTOR = [
  '[data-browser-overlay="true"]',
  '[data-slot="island-toast"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[data-radix-popper-content-wrapper]',
  '.ui-popover',
  '.ui-dropdown',
  '.ui-tooltip',
  '.ui-context-menu',
  '.toast-stack',
  '.kite-toast',
  '.kite-popover',
  '.kite-floating-card',
  '.kite-statusbar-mod-popover',
  '.kite-hosts-popover',
  '.kite-ctx-ring-popover',
  '.notification-center--popover',
  '.browser-popover-menu',
  '.browser-omnibox-suggestions',
  '.browser-servers-popover',
  '.browser-approval-banner',
  '.browser-find-bar',
  '.global-browser-approval',
  '.global-browser-approval-host',
  '.command-palette',
  '.qt-modal-scrim',
].join(', ');

const STAGE_SELECTOR = '[data-browser-native-stage="true"]';
const CUTOUT_SHADOW_MARGIN_PX = 2;

interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function rectsIntersect(a: SimpleRect, b: SimpleRect, margin = 0): boolean {
  return (
    a.right + margin > b.left &&
    a.left - margin < b.right &&
    a.bottom + margin > b.top &&
    a.top - margin < b.bottom
  );
}

function isElementVisibleForOverlay(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[hidden], .mode-layer--hidden, [data-retained-active="false"]')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const opacity = Number.parseFloat(style.opacity || '1');
  if (Number.isFinite(opacity) && opacity <= 0.01) return false;
  return true;
}

function isFullModalBackdrop(el: HTMLElement, rect: DOMRect): boolean {
  if (el.matches('.ui-modal-backdrop, .qt-modal-scrim, [data-browser-full-occlusion="true"]')) {
    return true;
  }
  const ariaModal = el.getAttribute('aria-modal') === 'true';
  if (!ariaModal) return false;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  return rect.width >= vw * 0.55 && rect.height >= vh * 0.55;
}

function parseElementRadius(el: HTMLElement): number {
  const raw = window.getComputedStyle(el).borderTopLeftRadius;
  const parsed = Number.parseFloat(raw || '0');
  if (!Number.isFinite(parsed) || parsed <= 0) return 8;
  return Math.max(0, Math.min(24, Math.round(parsed)));
}

function collectVisibleBrowserStages(): SimpleRect[] {
  const stages: SimpleRect[] = [];
  const nodes = document.querySelectorAll<HTMLElement>(STAGE_SELECTOR);
  for (const node of nodes) {
    if (!isElementVisibleForOverlay(node)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width >= 4 && rect.height >= 4) {
      stages.push({
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      });
    }
  }
  return stages;
}

export interface AutoOverlayCoordinator {
  syncNow: () => void;
  dispose: () => void;
}

/**
 * Creates a self-contained global coordinator that automatically tracks floating DOM
 * overlays intersecting any visible native browser stage and registers rounded Win32
 * `SetWindowRgn` cutouts (or full occlusion for large modal dialogs).
 */
export function createAutoBrowserOverlayCoordinator(): AutoOverlayCoordinator {
  let disposed = false;
  let rafId: number | null = null;
  let nextElId = 1;
  const elementIds = new WeakMap<HTMLElement, number>();
  const activeCutoutTokens = new Set<string>();
  const activeModalTokens = new Set<string>();
  const observedOverlayEls = new Set<HTMLElement>();

  const getElementTokenId = (el: HTMLElement): number => {
    const existing = elementIds.get(el);
    if (existing !== undefined) return existing;
    const id = nextElId++;
    elementIds.set(el, id);
    return id;
  };

  let resizeObserver: ResizeObserver | null = null;

  const clearAll = () => {
    for (const token of activeCutoutTokens) {
      releaseBrowserCutout(token);
    }
    activeCutoutTokens.clear();
    for (const token of activeModalTokens) {
      releaseBrowserOcclusion(token);
    }
    activeModalTokens.clear();
    if (resizeObserver && observedOverlayEls.size > 0) {
      resizeObserver.disconnect();
      observedOverlayEls.clear();
    }
  };

  const syncNow = () => {
    if (disposed || typeof document === 'undefined' || typeof window === 'undefined') return;
    const stages = collectVisibleBrowserStages();
    if (stages.length === 0) {
      if (activeCutoutTokens.size > 0 || activeModalTokens.size > 0) {
        clearAll();
      }
      return;
    }

    const nextCutouts = new Set<string>();
    const nextModals = new Set<string>();
    const nextObserved = new Set<HTMLElement>();

    const candidates = document.querySelectorAll<HTMLElement>(BROWSER_AUTO_OVERLAY_SELECTOR);
    for (const el of candidates) {
      if (!isElementVisibleForOverlay(el)) continue;
      // Skip container wrappers that already contain a matched nested dialog/popover child
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;

      const id = getElementTokenId(el);
      if (isFullModalBackdrop(el, rect)) {
        const modalToken = `auto-modal:${id}`;
        nextModals.add(modalToken);
        if (!activeModalTokens.has(modalToken)) {
          acquireBrowserOcclusion(modalToken);
          activeModalTokens.add(modalToken);
        }
        continue;
      }

      const intersectsStage = stages.some((stage) =>
        rectsIntersect(rect, stage, CUTOUT_SHADOW_MARGIN_PX)
      );
      if (!intersectsStage) continue;

      const cutoutToken = `auto-overlay:${id}`;
      nextCutouts.add(cutoutToken);
      activeCutoutTokens.add(cutoutToken);
      nextObserved.add(el);
      upsertBrowserCutout(cutoutToken, {
        x: Math.max(0, rect.left - CUTOUT_SHADOW_MARGIN_PX),
        y: Math.max(0, rect.top - CUTOUT_SHADOW_MARGIN_PX),
        width: rect.width + CUTOUT_SHADOW_MARGIN_PX * 2,
        height: rect.height + CUTOUT_SHADOW_MARGIN_PX * 2,
        radius: parseElementRadius(el),
      });
    }

    for (const oldToken of Array.from(activeCutoutTokens)) {
      if (!nextCutouts.has(oldToken)) {
        releaseBrowserCutout(oldToken);
        activeCutoutTokens.delete(oldToken);
      }
    }
    for (const oldModal of Array.from(activeModalTokens)) {
      if (!nextModals.has(oldModal)) {
        releaseBrowserOcclusion(oldModal);
        activeModalTokens.delete(oldModal);
      }
    }

    if (resizeObserver) {
      for (const prevEl of Array.from(observedOverlayEls)) {
        if (!nextObserved.has(prevEl)) {
          resizeObserver.unobserve(prevEl);
          observedOverlayEls.delete(prevEl);
        }
      }
      for (const el of nextObserved) {
        if (!observedOverlayEls.has(el)) {
          resizeObserver.observe(el);
          observedOverlayEls.add(el);
        }
      }
    }
  };

  const scheduleSync = () => {
    if (disposed || rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      syncNow();
      return;
    }
    rafId = requestAnimationFrame(() => {
      rafId = null;
      syncNow();
    });
  };

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(scheduleSync);
  }

  let mutationObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
    mutationObserver = new MutationObserver(() => {
      // Fast O(1) skip when no native browser stage exists and no tokens are active.
      if (
        activeCutoutTokens.size === 0 &&
        activeModalTokens.size === 0 &&
        !document.querySelector(STAGE_SELECTOR)
      ) {
        return;
      }
      scheduleSync();
    });
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'data-browser-native-stage', 'data-browser-overlay'],
    });
  }

  const onWindowEvent = () => {
    if (
      activeCutoutTokens.size === 0 &&
      activeModalTokens.size === 0 &&
      !document.querySelector(STAGE_SELECTOR)
    ) {
      return;
    }
    scheduleSync();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onWindowEvent);
    window.addEventListener('transitionend', onWindowEvent, true);
    window.addEventListener('animationend', onWindowEvent, true);
  }

  syncNow();

  return {
    syncNow,
    dispose: () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      observedOverlayEls.clear();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onWindowEvent);
        window.removeEventListener('transitionend', onWindowEvent, true);
        window.removeEventListener('animationend', onWindowEvent, true);
      }
      clearAll();
    },
  };
}

/**
 * Mounts the global automatic browser overlay cutout coordinator once at the app shell.
 * Zero idle overhead when no native browser surface is open.
 */
export function useAutoBrowserOverlayCutouts(): void {
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
    const coordinator = createAutoBrowserOverlayCoordinator();
    return () => {
      coordinator.dispose();
    };
  }, []);
}
