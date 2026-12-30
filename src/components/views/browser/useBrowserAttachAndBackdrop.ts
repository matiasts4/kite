import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { BrowserSurfaceView } from '../../../types';
import { captureBrowserSurfaceScreenshot, isTauriEnvironment } from '../../../lib/ipc';
import { BROWSER_DRAG_STATE_EVENT } from './browserGeometry';
import {
  ATTACH_BROWSER_SURFACE_EVENT,
  consumePendingAttachSurface,
  getCachedBrowserFreezeFrame,
  getCachedBrowserFreezeFrameEntry,
  getCachedBrowserFreezeFrameTs,
  invalidateBrowserFreezeFrame,
  isFreezeFrameAspectCompatible,
  setCachedBrowserFreezeFrame,
  surfaceMatchesBrowserScope,
  type AttachBrowserSurfaceRequest,
  type BrowserFreezeFrameEntry,
} from './browserSurfaceRegistry';
import { threadIdFromDockScopeKey, type DockScopeKey } from '../../dock/dockScopeStore';
import type { BrowserPhase, BrowserSurfaceSession } from './browserSurfaceSession';

export interface UseBrowserAttachAndBackdropOptions {
  session: BrowserSurfaceSession;
  view: BrowserSurfaceView | null;
  phase: BrowserPhase;
  surfaces: BrowserSurfaceView[];
  workspaceId: string | null;
  scopeKey?: DockScopeKey | null;
  effectiveOccluded: boolean;
  globalOccluded?: boolean;
  suppressAutoAttach?: boolean;
  anchorRef?: RefObject<HTMLDivElement | null>;
}

export interface UseBrowserAttachAndBackdropResult {
  freezeFrameSrc: string | null;
  freezeFrame: BrowserFreezeFrameEntry | null;
  isDraggingResize: boolean;
  onMouseLeavePane: (event?: ReactMouseEvent<HTMLElement>) => void;
  invalidateFreezeFrame: (surfaceId: string) => void;
}

function requestMatchesScope(
  req: AttachBrowserSurfaceRequest,
  scopeKey?: DockScopeKey | null
): boolean {
  if (scopeKey === 'code' || scopeKey === 'thread:none') {
    if (req.surface?.ownerKind === 'agent' || !req.ownerThreadId) return true;
    return !req.scopeKey || req.scopeKey === scopeKey;
  }
  if (req.scopeKey && scopeKey && req.scopeKey !== scopeKey) {
    return false;
  }
  if (req.ownerThreadId && scopeKey) {
    const expectedThreadId = threadIdFromDockScopeKey(scopeKey);
    if (expectedThreadId !== req.ownerThreadId) {
      return false;
    }
  }
  return true;
}

export function useBrowserAttachAndBackdrop({
  session,
  view,
  phase,
  surfaces,
  workspaceId,
  scopeKey = null,
  effectiveOccluded,
  globalOccluded = false,
  suppressAutoAttach = false,
  anchorRef,
}: UseBrowserAttachAndBackdropOptions): UseBrowserAttachAndBackdropResult {
  const surfacesRef = useRef<BrowserSurfaceView[]>(surfaces);
  surfacesRef.current = surfaces;

  const pendingAttachIdRef = useRef<string | null>(null);
  const inFlightCaptureRef = useRef<Set<string>>(new Set());
  const lastLeaveCaptureMsRef = useRef<number>(0);
  const isDraggingResizeRef = useRef<boolean>(false);
  const [isDraggingResize, setIsDraggingResize] = useState<boolean>(false);
  const [cacheVersion, setCacheVersion] = useState<number>(0);
  const postDragCaptureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewSurfaceIdRef = useRef<string | null>(view?.surfaceId ?? null);
  viewSurfaceIdRef.current = view?.surfaceId ?? null;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onDragState = (event: Event) => {
      const detail = (event as CustomEvent<{ dragging?: boolean }>).detail;
      const nextDragging = Boolean(detail?.dragging);
      const wasDragging = isDraggingResizeRef.current;
      isDraggingResizeRef.current = nextDragging;
      setIsDraggingResize(nextDragging);
      if (nextDragging && postDragCaptureTimerRef.current) {
        clearTimeout(postDragCaptureTimerRef.current);
        postDragCaptureTimerRef.current = null;
      }
      if (wasDragging && !nextDragging) {
        const sid = viewSurfaceIdRef.current;
        if (sid) {
          invalidateBrowserFreezeFrame(sid);
          setCacheVersion((prev) => prev + 1);
          if (postDragCaptureTimerRef.current) {
            clearTimeout(postDragCaptureTimerRef.current);
          }
          postDragCaptureTimerRef.current = setTimeout(() => {
            postDragCaptureTimerRef.current = null;
            if (!isDraggingResizeRef.current && viewSurfaceIdRef.current === sid) {
              void captureFreezeFrameRef.current(sid);
            }
          }, 1200);
        }
      }
    };
    window.addEventListener(BROWSER_DRAG_STATE_EVENT, onDragState);
    return () => {
      window.removeEventListener(BROWSER_DRAG_STATE_EVENT, onDragState);
      if (postDragCaptureTimerRef.current) {
        clearTimeout(postDragCaptureTimerRef.current);
        postDragCaptureTimerRef.current = null;
      }
    };
  }, []);

  const attachByRequest = useCallback(
    (req: AttachBrowserSurfaceRequest | null | undefined) => {
      if (!req || !requestMatchesScope(req, scopeKey)) return;
      if (req.surface && surfaceMatchesBrowserScope(req.surface, workspaceId, scopeKey)) {
        pendingAttachIdRef.current = null;
        void session.attachSurface(req.surface);
        return;
      }
      if (!req.surfaceId) return;
      const found = surfacesRef.current.find(
        (s) => s.surfaceId === req.surfaceId && surfaceMatchesBrowserScope(s, workspaceId, scopeKey)
      );
      if (found) {
        pendingAttachIdRef.current = null;
        void session.attachSurface(found);
      } else {
        pendingAttachIdRef.current = req.surfaceId;
      }
    },
    [session, workspaceId, scopeKey]
  );

  // Consume any reveal-triggered attach request queued prior to mount and listen for live ones.
  useEffect(() => {
    attachByRequest(consumePendingAttachSurface());

    const handleAttachEvent = (event: Event) => {
      consumePendingAttachSurface();
      const custom = event as CustomEvent<AttachBrowserSurfaceRequest>;
      attachByRequest(custom.detail);
    };

    window.addEventListener(ATTACH_BROWSER_SURFACE_EVENT, handleAttachEvent);
    return () => window.removeEventListener(ATTACH_BROWSER_SURFACE_EVENT, handleAttachEvent);
  }, [attachByRequest]);

  // Auto-attach pending reveal targets or active/paused agent tabs pre-paint when the pane is blank
  // so entering a thread with an active agent browser never flashes the blank StartScreen.
  useLayoutEffect(() => {
    const pendingId = pendingAttachIdRef.current;
    if (pendingId) {
      const target = surfaces.find((s) => s.surfaceId === pendingId);
      if (target) {
        pendingAttachIdRef.current = null;
        void session.attachSurface(target);
        return;
      }
    }

    if (suppressAutoAttach || phase !== 'blank' || surfaces.length === 0) return;
    const activeAgentTab =
      surfaces.find(
        (s) => s.ownerKind === 'agent' && !s.takeoverRequested && (s.agentActive || s.pausedForAuth)
      ) ?? surfaces.find((s) => s.ownerKind === 'agent' && !s.takeoverRequested);
    if (activeAgentTab) {
      void session.attachSurface(activeAgentTab);
    }
  }, [phase, surfaces, session, suppressAutoAttach]);

  const viewSurfaceId = view?.surfaceId ?? null;
  const viewDisplayUrl = view?.displayUrl ?? null;
  const viewLoading = view?.loading ?? false;
  const viewAgentActive = view?.agentActive ?? false;
  const viewAgentActiveRef = useRef<boolean>(viewAgentActive);
  viewAgentActiveRef.current = viewAgentActive;
  const globalOccludedRef = useRef<boolean>(globalOccluded);
  globalOccludedRef.current = globalOccluded;

  const captureFreezeFrame = useCallback(async (surfaceId: string) => {
    if (!isTauriEnvironment()) return;
    if (isDraggingResizeRef.current) return;
    if (viewAgentActiveRef.current && !globalOccludedRef.current) return;
    if (typeof captureBrowserSurfaceScreenshot !== 'function') return;
    if (inFlightCaptureRef.current.has(surfaceId)) return;
    inFlightCaptureRef.current.add(surfaceId);
    try {
      const res = await captureBrowserSurfaceScreenshot(surfaceId, 'jpeg', 92, {
        recordCost: false,
        maxEdge: 1920,
      });
      if (res?.ok && res.dataBase64) {
        const mime = res.mimeType || 'image/jpeg';
        const rect = anchorRef?.current?.getBoundingClientRect();
        const rectW = rect && rect.width > 1 ? rect.width : null;
        const rectH = rect && rect.height > 1 ? rect.height : null;
        const capW =
          typeof res.viewportWidth === 'number' && res.viewportWidth > 1
            ? res.viewportWidth
            : rectW;
        const capH =
          typeof res.viewportHeight === 'number' && res.viewportHeight > 1
            ? res.viewportHeight
            : rectH;
        // Never cache a backdrop captured at mismatched viewport proportions (e.g., offscreen 16:10 vs portrait pane).
        if (
          rectW &&
          rectH &&
          capW &&
          capH &&
          !isFreezeFrameAspectCompatible(
            { width: rectW, height: rectH, capturedWidth: capW, capturedHeight: capH },
            rectW,
            rectH
          )
        ) {
          return;
        }
        setCachedBrowserFreezeFrame(
          surfaceId,
          `data:${mime};base64,${res.dataBase64}`,
          Date.now(),
          rectW && rectH
            ? { width: rectW, height: rectH, capturedWidth: capW, capturedHeight: capH }
            : capW && capH
              ? { width: capW, height: capH, capturedWidth: capW, capturedHeight: capH }
              : undefined
        );
        setCacheVersion((prev) => prev + 1);
      }
    } catch {
      // Best-effort backdrop cache; never disrupt active browser navigation.
    } finally {
      inFlightCaptureRef.current.delete(surfaceId);
    }
  }, [anchorRef]);

  const captureFreezeFrameRef = useRef(captureFreezeFrame);
  captureFreezeFrameRef.current = captureFreezeFrame;

  const viewAgentControlled = Boolean(
    view && view.ownerKind === 'agent' && !view.takeoverRequested && !view.pausedForAuth
  );
  const prevControlStateRef = useRef<{ surfaceId: string | null; agentControlled: boolean }>({
    surfaceId: viewSurfaceId,
    agentControlled: viewAgentControlled,
  });

  // Immediately evict cached freeze-frames when agent control toggles (takeover/resume/turn settle)
  // so manual control never reveals a stale "Agent is controlling this page" backdrop.
  useEffect(() => {
    const prev = prevControlStateRef.current;
    prevControlStateRef.current = {
      surfaceId: viewSurfaceId,
      agentControlled: viewAgentControlled,
    };
    if (
      viewSurfaceId &&
      prev.surfaceId === viewSurfaceId &&
      prev.agentControlled !== viewAgentControlled
    ) {
      if (invalidateBrowserFreezeFrame(viewSurfaceId)) {
        setCacheVersion((v) => v + 1);
      }
    }
  }, [viewSurfaceId, viewAgentControlled]);

  // Warm the freeze-frame underlay after navigation settles while visibly unoccluded and idle.
  useEffect(() => {
    if (
      !isTauriEnvironment() ||
      effectiveOccluded ||
      phase !== 'ready' ||
      !viewSurfaceId ||
      viewLoading ||
      viewAgentActive
    ) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void captureFreezeFrame(viewSurfaceId);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [
    captureFreezeFrame,
    effectiveOccluded,
    phase,
    viewSurfaceId,
    viewDisplayUrl,
    viewLoading,
    viewAgentActive,
  ]);

  // Refresh backdrop on occlusion if missing or stale (> 2500ms).
  // When an agent is actively driving the tab, skip thread/tab-switch (local occlusion) captures
  // so we never compete with live CDP traffic, while still allowing foreground modal occlusion.
  useEffect(() => {
    if (
      !isTauriEnvironment() ||
      !effectiveOccluded ||
      phase !== 'ready' ||
      !viewSurfaceId ||
      (viewAgentActive && !globalOccluded)
    ) {
      return;
    }
    const lastTs = getCachedBrowserFreezeFrameTs(viewSurfaceId);
    if (!getCachedBrowserFreezeFrame(viewSurfaceId) || Date.now() - lastTs > 2500) {
      void captureFreezeFrame(viewSurfaceId);
    }
  }, [captureFreezeFrame, effectiveOccluded, globalOccluded, phase, viewSurfaceId, viewAgentActive]);

  const onMouseLeavePane = useCallback(
    (event?: ReactMouseEvent<HTMLElement>) => {
      if (
        !isTauriEnvironment() ||
        isDraggingResizeRef.current ||
        effectiveOccluded ||
        phase !== 'ready' ||
        !viewSurfaceId ||
        viewLoading ||
        viewAgentActive
      ) {
        return;
      }
      // Skip screenshot capture when the pointer exits across either horizontal border toward a resize splitter.
      if (event && anchorRef?.current) {
        const rect = anchorRef.current.getBoundingClientRect();
        if (event.clientX <= rect.left + 16 || event.clientX >= rect.right - 16) {
          return;
        }
      }
      const now = Date.now();
      if (now - lastLeaveCaptureMsRef.current < 1500) return;
      lastLeaveCaptureMsRef.current = now;
      void captureFreezeFrame(viewSurfaceId);
    },
    [anchorRef, captureFreezeFrame, effectiveOccluded, phase, viewSurfaceId, viewLoading, viewAgentActive]
  );

  const invalidateFreezeFrame = useCallback((surfaceId: string) => {
    if (invalidateBrowserFreezeFrame(surfaceId)) {
      setCacheVersion((prev) => prev + 1);
    }
  }, []);

  const freezeFrame =
    phase === 'ready' && viewSurfaceId && cacheVersion >= 0
      ? getCachedBrowserFreezeFrameEntry(viewSurfaceId)
      : null;
  const freezeFrameSrc = freezeFrame?.src ?? null;

  return {
    freezeFrameSrc,
    freezeFrame,
    isDraggingResize,
    onMouseLeavePane,
    invalidateFreezeFrame,
  };
}
