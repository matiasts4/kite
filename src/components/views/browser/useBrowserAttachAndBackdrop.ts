import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserSurfaceView } from '../../../types';
import { captureBrowserSurfaceScreenshot, isTauriEnvironment } from '../../../lib/ipc';
import {
  ATTACH_BROWSER_SURFACE_EVENT,
  consumePendingAttachSurface,
  type AttachBrowserSurfaceRequest,
} from './browserSurfaceRegistry';
import type { BrowserPhase, BrowserSurfaceSession } from './browserSurfaceSession';

export interface UseBrowserAttachAndBackdropOptions {
  session: BrowserSurfaceSession;
  view: BrowserSurfaceView | null;
  phase: BrowserPhase;
  surfaces: BrowserSurfaceView[];
  workspaceId: string | null;
  effectiveOccluded: boolean;
}

export interface UseBrowserAttachAndBackdropResult {
  freezeFrameSrc: string | null;
  onMouseLeavePane: () => void;
  invalidateFreezeFrame: (surfaceId: string) => void;
}

function surfaceMatchesWorkspace(surface: BrowserSurfaceView, workspaceId: string | null): boolean {
  if (!workspaceId || !surface.workspaceId || surface.ownerKind === 'agent') return true;
  return surface.workspaceId === workspaceId;
}

export function useBrowserAttachAndBackdrop({
  session,
  view,
  phase,
  surfaces,
  workspaceId,
  effectiveOccluded,
}: UseBrowserAttachAndBackdropOptions): UseBrowserAttachAndBackdropResult {
  const surfacesRef = useRef<BrowserSurfaceView[]>(surfaces);
  surfacesRef.current = surfaces;

  const pendingAttachIdRef = useRef<string | null>(null);
  const frameCacheRef = useRef<Map<string, string>>(new Map());
  const frameTimestampRef = useRef<Map<string, number>>(new Map());
  const inFlightCaptureRef = useRef<Set<string>>(new Set());
  const lastLeaveCaptureMsRef = useRef<number>(0);
  const lastAgentCaptureMsRef = useRef<number>(0);
  const [cacheVersion, setCacheVersion] = useState<number>(0);

  const attachByRequest = useCallback(
    (req: AttachBrowserSurfaceRequest | null | undefined) => {
      if (!req) return;
      if (req.surface && surfaceMatchesWorkspace(req.surface, workspaceId)) {
        pendingAttachIdRef.current = null;
        void session.attachSurface(req.surface);
        return;
      }
      if (!req.surfaceId) return;
      const found = surfacesRef.current.find((s) => s.surfaceId === req.surfaceId);
      if (found) {
        pendingAttachIdRef.current = null;
        void session.attachSurface(found);
      } else {
        pendingAttachIdRef.current = req.surfaceId;
      }
    },
    [session, workspaceId]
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

  // Auto-attach pending reveal targets or active/paused agent tabs when the pane is blank.
  useEffect(() => {
    const pendingId = pendingAttachIdRef.current;
    if (pendingId) {
      const target = surfaces.find((s) => s.surfaceId === pendingId);
      if (target) {
        pendingAttachIdRef.current = null;
        void session.attachSurface(target);
        return;
      }
    }

    if (phase !== 'blank' || surfaces.length === 0) return;
    const activeAgentTab = surfaces.find(
      (s) => s.ownerKind === 'agent' && (s.agentActive || s.pausedForAuth)
    );
    if (activeAgentTab) {
      void session.attachSurface(activeAgentTab);
    }
  }, [phase, surfaces, session]);

  const captureFreezeFrame = useCallback(async (surfaceId: string) => {
    if (!isTauriEnvironment()) return;
    if (typeof captureBrowserSurfaceScreenshot !== 'function') return;
    if (inFlightCaptureRef.current.has(surfaceId)) return;
    inFlightCaptureRef.current.add(surfaceId);
    try {
      const res = await captureBrowserSurfaceScreenshot(surfaceId, 'jpeg', 68, {
        recordCost: false,
        maxEdge: 1024,
      });
      if (res?.ok && res.dataBase64) {
        const mime = res.mimeType || 'image/jpeg';
        frameCacheRef.current.set(surfaceId, `data:${mime};base64,${res.dataBase64}`);
        frameTimestampRef.current.set(surfaceId, Date.now());
        setCacheVersion((prev) => prev + 1);
      }
    } catch {
      // Best-effort backdrop cache; never disrupt active browser navigation.
    } finally {
      inFlightCaptureRef.current.delete(surfaceId);
    }
  }, []);

  const viewSurfaceId = view?.surfaceId ?? null;
  const viewDisplayUrl = view?.displayUrl ?? null;
  const viewLoading = view?.loading ?? false;
  const viewStatusPill = view?.statusPill ?? null;
  const viewAgentActive = view?.agentActive ?? false;

  // Warm the freeze-frame underlay after navigation settles while visibly unoccluded.
  useEffect(() => {
    if (
      !isTauriEnvironment() ||
      effectiveOccluded ||
      phase !== 'ready' ||
      !viewSurfaceId ||
      viewLoading
    ) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void captureFreezeFrame(viewSurfaceId);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [captureFreezeFrame, effectiveOccluded, phase, viewSurfaceId, viewDisplayUrl, viewLoading]);

  // Keep the decoded underlay current during active agent actions (throttled to 1500ms).
  useEffect(() => {
    if (
      !isTauriEnvironment() ||
      effectiveOccluded ||
      phase !== 'ready' ||
      !viewSurfaceId ||
      viewLoading ||
      !viewAgentActive
    ) {
      return undefined;
    }
    const now = Date.now();
    const elapsed = now - lastAgentCaptureMsRef.current;
    if (elapsed >= 1500) {
      lastAgentCaptureMsRef.current = now;
      void captureFreezeFrame(viewSurfaceId);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      lastAgentCaptureMsRef.current = Date.now();
      void captureFreezeFrame(viewSurfaceId);
    }, 1500 - elapsed);
    return () => window.clearTimeout(timer);
  }, [
    captureFreezeFrame,
    effectiveOccluded,
    phase,
    viewSurfaceId,
    viewLoading,
    viewStatusPill,
    viewAgentActive,
  ]);

  // Refresh backdrop on occlusion if missing or stale (> 2500ms) without clearing the cached image.
  useEffect(() => {
    if (!isTauriEnvironment() || !effectiveOccluded || phase !== 'ready' || !viewSurfaceId) {
      return;
    }
    const lastTs = frameTimestampRef.current.get(viewSurfaceId) ?? 0;
    if (!frameCacheRef.current.has(viewSurfaceId) || Date.now() - lastTs > 2500) {
      void captureFreezeFrame(viewSurfaceId);
    }
  }, [captureFreezeFrame, effectiveOccluded, phase, viewSurfaceId]);

  const onMouseLeavePane = useCallback(() => {
    if (!isTauriEnvironment() || effectiveOccluded || phase !== 'ready' || !viewSurfaceId || viewLoading) {
      return;
    }
    const now = Date.now();
    if (now - lastLeaveCaptureMsRef.current < 750) return;
    lastLeaveCaptureMsRef.current = now;
    void captureFreezeFrame(viewSurfaceId);
  }, [captureFreezeFrame, effectiveOccluded, phase, viewSurfaceId, viewLoading]);

  const invalidateFreezeFrame = useCallback((surfaceId: string) => {
    frameTimestampRef.current.delete(surfaceId);
    if (frameCacheRef.current.delete(surfaceId)) {
      setCacheVersion((prev) => prev + 1);
    }
  }, []);

  const freezeFrameSrc =
    phase === 'ready' && viewSurfaceId && cacheVersion >= 0
      ? frameCacheRef.current.get(viewSurfaceId) ?? null
      : null;

  return {
    freezeFrameSrc,
    onMouseLeavePane,
    invalidateFreezeFrame,
  };
}
