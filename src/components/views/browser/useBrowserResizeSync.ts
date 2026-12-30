import { useEffect, useRef, type RefObject } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauriEnvironment } from '../../../lib/ipc';
import {
  BROWSER_DRAG_BOUNDS_EVENT,
  BROWSER_DRAG_STATE_EVENT,
  invalidateBrowserChromeRectCache,
} from './browserGeometry';
import type { BrowserSurfaceSession } from './browserSurfaceSession';

export interface UseBrowserResizeSyncOptions {
  anchorRef: RefObject<HTMLDivElement | null>;
  session: BrowserSurfaceSession;
  isDeviceMode: boolean;
  onAnchorBoxChange: (next: { width: number; height: number } | null) => void;
  canFreezeDuringDrag?: () => boolean;
}

/**
 * Synchronizes native WebView2 child bounds with DOM anchor geometry across
 * splitter drag, ResizeObserver mutations, OS window resize, and monitor DPI changes.
 *
 * - Deduplicates `BROWSER_DRAG_BOUNDS_EVENT` and same-frame `ResizeObserver` callbacks
 *   during live drag so each animation frame performs at most one layout read + IPC push.
 * - Uses a ref for `isDeviceMode` so switching viewport presets never tears down observers.
 * - Subscribes to `kite:window-state` so monitor DPI changes and window restores re-clamp
 *   and re-present native bounds immediately.
 */
export function useBrowserResizeSync({
  anchorRef,
  session,
  isDeviceMode,
  onAnchorBoxChange,
  canFreezeDuringDrag,
}: UseBrowserResizeSyncOptions): void {
  const isDeviceModeRef = useRef<boolean>(isDeviceMode);
  isDeviceModeRef.current = isDeviceMode;
  const onAnchorBoxChangeRef = useRef(onAnchorBoxChange);
  onAnchorBoxChangeRef.current = onAnchorBoxChange;
  const canFreezeDuringDragRef = useRef(canFreezeDuringDrag);
  canFreezeDuringDragRef.current = canFreezeDuringDrag;

  useEffect(() => {
    if (!isDeviceMode) {
      onAnchorBoxChangeRef.current(null);
      return;
    }
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    onAnchorBoxChangeRef.current({ width: rect.width, height: rect.height });
  }, [anchorRef, isDeviceMode]);

  useEffect(() => {
    const element = anchorRef.current;
    if (!element) return;

    let frameFlushId: number | null = null;
    let dragDedupRafId: number | null = null;
    let postDragSettleRafId: number | null = null;
    let windowResizeSettleTimer: ReturnType<typeof setTimeout> | null = null;
    let syncedThisFrame = false;
    let dragSyncedThisFrame = false;
    let trailingNeeded = false;
    let draggingNow = false;
    let frozenDuringDrag = false;
    let lastWindowScaleFactor: number | null = null;
    let wasMinimized = false;
    let active = true;

    const syncAnchorBox = () => {
      if (!isDeviceModeRef.current) return;
      const rect = element.getBoundingClientRect();
      onAnchorBoxChangeRef.current({ width: rect.width, height: rect.height });
    };

    const syncNow = (forceFullPresent = false) => {
      session.refreshPresentation(forceFullPresent);
      syncAnchorBox();
    };

    const armDragFrameDedup = () => {
      dragSyncedThisFrame = true;
      if (dragDedupRafId !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        dragDedupRafId = requestAnimationFrame(() => {
          dragDedupRafId = null;
          dragSyncedThisFrame = false;
        });
      } else {
        dragSyncedThisFrame = false;
      }
    };

    const onObservedResize = () => {
      if (draggingNow) {
        if (frozenDuringDrag) {
          syncAnchorBox();
          return;
        }
        // RightDock/Sidebar drag already dispatches BROWSER_DRAG_BOUNDS_EVENT in the same rAF.
        // Skip duplicate same-frame layout read + IPC push while preserving fallback syncs.
        if (dragSyncedThisFrame) return;
        armDragFrameDedup();
        syncNow(false);
        return;
      }
      if (!syncedThisFrame) {
        syncedThisFrame = true;
        syncNow(false);
        if (typeof requestAnimationFrame === 'function') {
          frameFlushId = requestAnimationFrame(() => {
            frameFlushId = null;
            syncedThisFrame = false;
            if (trailingNeeded) {
              trailingNeeded = false;
              syncNow(false);
            }
          });
        } else {
          syncedThisFrame = false;
        }
      } else {
        trailingNeeded = true;
      }
    };

    const onWindowResize = () => {
      invalidateBrowserChromeRectCache();
      syncNow(false);
      if (windowResizeSettleTimer !== null) {
        window.clearTimeout(windowResizeSettleTimer);
      }
      windowResizeSettleTimer = window.setTimeout(() => {
        windowResizeSettleTimer = null;
        invalidateBrowserChromeRectCache();
        syncNow(true);
      }, 120);
    };

    const onDragState = (event: Event) => {
      const detail = (event as CustomEvent<{ dragging?: boolean }>).detail;
      draggingNow = Boolean(detail?.dragging);
      dragSyncedThisFrame = false;
      session.setLiveDragging(draggingNow);
      if (postDragSettleRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(postDragSettleRafId);
        postDragSettleRafId = null;
      }
      if (draggingNow) {
        if (
          typeof session.setDragHidden === 'function' &&
          Boolean(canFreezeDuringDragRef.current?.())
        ) {
          frozenDuringDrag = true;
          session.setDragHidden(true);
        }
      } else {
        const wasFrozen = frozenDuringDrag;
        frozenDuringDrag = false;
        if (wasFrozen && typeof session.setDragHidden === 'function') {
          session.setDragHidden(false);
        } else {
          syncNow(false);
        }
        if (typeof requestAnimationFrame === 'function') {
          postDragSettleRafId = requestAnimationFrame(() => {
            postDragSettleRafId = null;
            if (!draggingNow) {
              syncNow(true);
            }
          });
        } else {
          syncNow(true);
        }
      }
    };

    const onDragBounds = (event: Event) => {
      const detail = (event as CustomEvent<{ forceFullPresent?: boolean }> | undefined)?.detail;
      const force = Boolean(detail?.forceFullPresent);
      if (draggingNow && frozenDuringDrag && !force) {
        syncAnchorBox();
        return;
      }
      if (draggingNow && !force) {
        armDragFrameDedup();
      }
      syncNow(force);
    };

    const onRetainedSurfaceAttached = (event: Event) => {
      if (!element.isConnected) return;
      const detail = (event as CustomEvent<{ resourceKey?: string }> | undefined)?.detail;
      const retainedHost = element.closest('.workbench-retained-surface');
      const hostResourceKey = retainedHost?.getAttribute('data-resource-key');
      if (detail?.resourceKey && hostResourceKey && detail.resourceKey !== hostResourceKey) {
        return;
      }
      invalidateBrowserChromeRectCache();
      syncNow(true);
    };

    syncAnchorBox();

    const observer = new ResizeObserver(onObservedResize);
    observer.observe(element);
    window.addEventListener('resize', onWindowResize);
    window.addEventListener(BROWSER_DRAG_STATE_EVENT, onDragState);
    window.addEventListener(BROWSER_DRAG_BOUNDS_EVENT, onDragBounds);
    window.addEventListener('kite:retained-surface-attached', onRetainedSurfaceAttached);

    let unlistenWindowState: (() => void) | null = null;
    if (isTauriEnvironment()) {
      void listen<{ minimized?: boolean; scaleFactor?: number | null }>(
        'kite:window-state',
        (event) => {
          if (!active || !event.payload) return;
          const { minimized, scaleFactor } = event.payload;
          const nextMin = Boolean(minimized);
          const restoredFromMinimized = wasMinimized && !nextMin;
          wasMinimized = nextMin;
          const nextScale =
            typeof scaleFactor === 'number' && Number.isFinite(scaleFactor) && scaleFactor > 0
              ? scaleFactor
              : null;
          const scaleChanged =
            nextScale !== null &&
            lastWindowScaleFactor !== null &&
            Math.abs(nextScale - lastWindowScaleFactor) > 1e-4;
          if (nextScale !== null) {
            lastWindowScaleFactor = nextScale;
          }
          if (scaleChanged || restoredFromMinimized) {
            invalidateBrowserChromeRectCache();
            syncNow(true);
          }
        },
      )
        .then((fn) => {
          if (active) unlistenWindowState = fn;
          else fn();
        })
        .catch((err) => {
          console.warn('[useBrowserResizeSync] Failed to subscribe to kite:window-state:', err);
        });
    }

    return () => {
      active = false;
      unlistenWindowState?.();
      if (frameFlushId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frameFlushId);
      }
      if (dragDedupRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragDedupRafId);
      }
      if (postDragSettleRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(postDragSettleRafId);
      }
      if (windowResizeSettleTimer !== null) {
        window.clearTimeout(windowResizeSettleTimer);
      }
      if (draggingNow) {
        if (frozenDuringDrag && typeof session.setDragHidden === 'function') {
          session.setDragHidden(false);
        }
        session.setLiveDragging(false);
      }
      observer.disconnect();
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener(BROWSER_DRAG_STATE_EVENT, onDragState);
      window.removeEventListener(BROWSER_DRAG_BOUNDS_EVENT, onDragBounds);
      window.removeEventListener('kite:retained-surface-attached', onRetainedSurfaceAttached);
    };
  }, [anchorRef, session]);
}
