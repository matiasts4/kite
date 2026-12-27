import { useEffect, useId, useSyncExternalStore, type RefObject } from 'react';
import {
  setBrowserGlobalOcclusion,
  type BrowserOcclusionCutoutRect,
} from './ipc/browser';

export interface BrowserOverlayOcclusionOptions {
  /** Floating popover element ref for live Win32 SetWindowRgn cutout instead of full-pane freeze. */
  elementRef?: RefObject<HTMLElement | null>;
  /** Direct floating element reference (e.g. stateful portal node) for live cutout measurement. */
  element?: HTMLElement | null;
  /** Border radius in logical px for rounded Win32 cutout matching the popover card. */
  radius?: number;
}

const activeTokens = new Set<string>();
const activeCutouts = new Map<string, BrowserOcclusionCutoutRect>();
const listeners = new Set<() => void>();
let lastPushedKey = 'false:';
let lastHadCutouts = false;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function normalizeCutoutRect(rect: BrowserOcclusionCutoutRect): BrowserOcclusionCutoutRect | null {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width < 1 ||
    rect.height < 1
  ) {
    return null;
  }
  const radius =
    typeof rect.radius === 'number' && Number.isFinite(rect.radius)
      ? Math.max(0, Math.min(32, Math.round(rect.radius)))
      : 0;
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    radius,
  };
}

function syncNativeOcclusion(): void {
  const fullOccluded = activeTokens.size > 0;
  const cutouts = fullOccluded ? [] : Array.from(activeCutouts.values());
  const nextKey = `${fullOccluded}:${cutouts
    .map((c) => `${c.x},${c.y},${c.width},${c.height},${c.radius ?? 0}`)
    .join(';')}`;
  if (nextKey === lastPushedKey) return;
  const shouldSendCutouts = cutouts.length > 0 || lastHadCutouts;
  lastPushedKey = nextKey;
  lastHadCutouts = cutouts.length > 0;
  if (typeof setBrowserGlobalOcclusion === 'function') {
    const call = shouldSendCutouts
      ? setBrowserGlobalOcclusion(fullOccluded, cutouts)
      : setBrowserGlobalOcclusion(fullOccluded);
    Promise.resolve(call).catch((err) => {
      console.warn('[browserOcclusion] Failed to sync global occlusion:', err);
    });
  }
}

/** Acquires a full-screen browser occlusion lease (modals, sheets, full-viewport dialogs). */
export function acquireBrowserOcclusion(token: string): () => void {
  if (!token) return () => {};
  const hadAny = activeTokens.size > 0;
  activeTokens.add(token);
  syncNativeOcclusion();
  if (!hadAny && activeTokens.size > 0) {
    emit();
  }
  return () => releaseBrowserOcclusion(token);
}

/** Releases a full-screen browser occlusion lease and restores native WebView2 bounds when none remain. */
export function releaseBrowserOcclusion(token: string): void {
  if (!token || !activeTokens.delete(token)) return;
  syncNativeOcclusion();
  if (activeTokens.size === 0) {
    emit();
  }
}

/** Registers or updates a floating popover cutout rectangle for live Win32 SetWindowRgn clipping. */
export function upsertBrowserCutout(token: string, rect: BrowserOcclusionCutoutRect): () => void {
  if (!token) return () => {};
  const normalized = normalizeCutoutRect(rect);
  if (!normalized) {
    releaseBrowserCutout(token);
    return () => {};
  }
  activeCutouts.set(token, normalized);
  syncNativeOcclusion();
  return () => releaseBrowserCutout(token);
}

/** Releases a floating popover cutout rectangle and restores full unclipped Win32 rendering when none remain. */
export function releaseBrowserCutout(token: string): void {
  if (!token || !activeCutouts.delete(token)) return;
  syncNativeOcclusion();
}

export function getActiveBrowserCutouts(): BrowserOcclusionCutoutRect[] {
  return Array.from(activeCutouts.values());
}

export function isBrowserGloballyOccluded(): boolean {
  return activeTokens.size > 0;
}

export function subscribeBrowserOcclusion(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Hooks a modal or floating popover into the native WebView2 occlusion coordinator.
 * - Without `options`: full-screen occlusion (parks native WebView2 offscreen behind freeze backdrop).
 * - With `options.elementRef` / `options.element`: rect-aware live Win32 `SetWindowRgn` cutout so
 *   non-overlapping and partially overlapping popovers keep the browser page/video running live.
 */
export function useBrowserOverlayOcclusion(
  active: boolean,
  prefix = 'overlay',
  options?: BrowserOverlayOcclusionOptions,
): void {
  const id = useId();
  const token = `${prefix}:${id}`;
  const hasCutoutTarget = Boolean(options && (options.elementRef !== undefined || options.element !== undefined));
  const elementRef = options?.elementRef;
  const directElement = options?.element ?? null;
  const radius = options?.radius ?? 12;

  useEffect(() => {
    if (!active) return undefined;
    if (!hasCutoutTarget) {
      acquireBrowserOcclusion(token);
      return () => {
        releaseBrowserOcclusion(token);
      };
    }

    let disposed = false;
    let raf1: number | null = null;
    let raf2: number | null = null;
    let scheduledRaf: number | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let observedEl: HTMLElement | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;

    const resolveElement = (): HTMLElement | null => directElement ?? elementRef?.current ?? null;

    const scheduleMeasureAndSync = () => {
      if (disposed || scheduledRaf !== null) return;
      if (typeof requestAnimationFrame !== 'function') {
        measureAndSync();
        return;
      }
      scheduledRaf = requestAnimationFrame(() => {
        scheduledRaf = null;
        measureAndSync();
      });
    };

    const isRelevantEventTarget = (event: Event): boolean => {
      const el = resolveElement();
      if (!el) return false;
      const target = event.target;
      if (!(target instanceof Node)) return false;
      return target === el || target.contains(el) || el.contains(target);
    };

    const attachObservers = (el: HTMLElement) => {
      if (observedEl === el) return;
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      observedEl = el;
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(scheduleMeasureAndSync);
        resizeObserver.observe(el);
      }
      if (typeof MutationObserver !== 'undefined') {
        mutationObserver = new MutationObserver(scheduleMeasureAndSync);
        mutationObserver.observe(el, {
          attributes: true,
          attributeFilter: ['style', 'class'],
        });
      }
    };

    const measureAndSync = () => {
      if (disposed) return;
      const el = resolveElement();
      if (!el) return;
      attachObservers(el);
      const rect = el.getBoundingClientRect();
      if (rect.width >= 1 && rect.height >= 1) {
        upsertBrowserCutout(token, {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
          radius,
        });
      }
    };

    measureAndSync();
    // Follow-up frames and settle timer catch React portal commits and entry animations.
    if (typeof requestAnimationFrame === 'function') {
      raf1 = requestAnimationFrame(() => {
        raf1 = null;
        measureAndSync();
        raf2 = requestAnimationFrame(() => {
          raf2 = null;
          measureAndSync();
        });
      });
    }
    settleTimer = setTimeout(() => {
      settleTimer = null;
      measureAndSync();
    }, 220);

    const onScroll = (event: Event) => {
      if (!isRelevantEventTarget(event)) return;
      scheduleMeasureAndSync();
    };
    const onTransitionEnd = (event: Event) => {
      if (!isRelevantEventTarget(event)) return;
      scheduleMeasureAndSync();
    };
    window.addEventListener('resize', scheduleMeasureAndSync);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('transitionend', onTransitionEnd, true);

    return () => {
      disposed = true;
      if (raf1 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      if (scheduledRaf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(scheduledRaf);
      if (settleTimer !== null) clearTimeout(settleTimer);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', scheduleMeasureAndSync);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('transitionend', onTransitionEnd, true);
      releaseBrowserCutout(token);
    };
  }, [active, token, hasCutoutTarget, elementRef, directElement, radius]);
}

export function useIsBrowserOccluded(): boolean {
  return useSyncExternalStore(
    subscribeBrowserOcclusion,
    isBrowserGloballyOccluded,
    () => false,
  );
}

export function resetBrowserOcclusionForTests(): void {
  activeTokens.clear();
  activeCutouts.clear();
  lastPushedKey = 'false:';
  lastHadCutouts = false;
  emit();
}
