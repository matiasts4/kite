import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserSurfaceView } from '../../types';
import * as ipc from '../../lib/ipc';
import type {
  BrowserControlAction,
  DiscoveredBrowserServer,
  RemotePreviewServer,
} from '../../lib/ipc';
import {
  captureBrowserSurfaceScreenshot, clearBrowserSessionData, closeBrowserSurface,
  discoverBrowserServers, isTauriEnvironment, listBrowserSurfaces,
  resumeBrowserSurface, takeoverBrowserSurface,
} from '../../lib/ipc';
import { openExternalLink } from '../../lib/terminalLinkNav';
import { WifiOffIcon } from './browser/browserIcons';
import {
  BROWSER_DRAG_BOUNDS_EVENT, BROWSER_DRAG_STATE_EVENT, fitDeviceBounds,
  getDeviceDimensions, invalidateBrowserChromeRectCache,
} from './browser/browserGeometry';
import {
  getBrowserSurfaceSession, getCachedScopeSurfaces,
  setCachedScopeSurfaces, surfaceMatchesBrowserScope,
} from './browser/browserSurfaceRegistry';
import { threadIdFromDockScopeKey, type DockScopeKey } from '../dock/dockScopeStore';
import { upsertSurfaceList } from './browser/browserSurfaceSession';
import { useBrowserAttachAndBackdrop } from './browser/useBrowserAttachAndBackdrop';
import { useBrowserRequestedUrl } from './browser/useBrowserRequestedUrl';
import { useBrowserContextActions } from './browser/useBrowserContextActions';
import { BrowserTabBar } from './browser/BrowserTabBar';
import { BrowserApprovalBanner } from './browser/BrowserApprovalBanner';
import { BrowserCostStrip } from './browser/BrowserCostStrip';
import { BrowserNavigationError } from './browser/BrowserNavigationError';
import { BrowserServersPopover } from './browser/BrowserServersPopover';
import { BrowserStartScreen } from './browser/BrowserStartScreen';
import { BrowserFindBar } from './browser/BrowserFindBar';
import { BrowserToolbar } from './browser/BrowserToolbar';
import { BrowserInspectorDrawer } from './browser/BrowserInspectorDrawer';
import { useBrowserProFeatures } from './browser/useBrowserProFeatures';
import { useBrowserStageSync } from './browser/useBrowserStageSync';
import { isBrowserBookmarked, recordBrowserVisit, toggleBrowserBookmark } from './browser/browserHistoryStore';
import { useBrowserApprovalsAndCost } from './browser/useBrowserApprovalsAndCost';
import { useIsBrowserOccluded } from '../../lib/browserOcclusion';
import {
  resolveActiveProfileSummary,
  resolveSmartNavigation,
  setActiveBrowserDesignTarget,
} from '../../lib/browserWorkbench/useBrowserDesignBridge';
import { useMessages } from '../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../lib/i18n/messages/browserMarketplacePanels';
import './browser.css';
import './browser/browser-v2.css';
import './browser/browser-pro.css';

export const ATTACH_BROWSER_SCREENSHOT_EVENT = 'kite:attach-browser-screenshot';

export interface BrowserScreenshotEventDetail {
  dataBase64: string;
  mimeType: string;
  fileName: string;
  url: string;
  sha256?: string;
}

export interface BrowserViewProps {
  workspaceId: string | null;
  scopeKey?: DockScopeKey | null;
  isOccluded?: boolean;
  requestedUrl?: string | null;
  navigationNonce?: number;
}

function transportOf(displayUrl: string): 'secure' | 'local' | 'insecure' {
  try {
    const url = new URL(displayUrl);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (loopback) return 'local';
    return url.protocol === 'https:' ? 'secure' : 'insecure';
  } catch {
    return 'insecure';
  }
}

async function callListRemoteNodePreviews(): Promise<{ servers: RemotePreviewServer[] }> {
  try {
    const fn = (ipc as Record<string, unknown>).listRemoteNodePreviews;
    if (typeof fn === 'function') return await (fn as () => Promise<{ servers: RemotePreviewServer[] }>)();
  } catch { /* Partial mocks of `../../lib/ipc` may omit `listRemoteNodePreviews`. */ }
  return { servers: [] };
}

function mergeDiscoveredServers(
  localServers: DiscoveredBrowserServer[],
  remoteServers: RemotePreviewServer[],
): DiscoveredBrowserServer[] {
  const merged: DiscoveredBrowserServer[] = [];
  const seenLocalUrls = new Set<string>();
  const seenRemoteKeys = new Set<string>();

  const pushServer = (srv: DiscoveredBrowserServer) => {
    const nodeId = srv.nodeId?.trim() || '';
    if (nodeId) {
      const routeKey = srv.routeName?.trim() || '';
      const key = `${nodeId}:${srv.port}:${routeKey}`;
      if (seenRemoteKeys.has(key)) return;
      seenRemoteKeys.add(key);
      merged.push(srv);
      return;
    }
    if (seenLocalUrls.has(srv.url)) return;
    seenLocalUrls.add(srv.url);
    merged.push(srv);
  };

  for (const srv of localServers) {
    pushServer(srv);
  }
  for (const srv of remoteServers) {
    pushServer({
      url: srv.url,
      host: srv.host,
      port: srv.port,
      source: srv.source,
      frameworkHint: srv.frameworkHint ?? null,
      titleHint: srv.titleHint ?? null,
      reachable: srv.reachable,
      nodeId: srv.nodeId ?? undefined,
      nodeName: srv.nodeName ?? undefined,
      proxyUrl: srv.proxyUrl ?? undefined,
      branch: srv.branch ?? undefined,
      routeName: srv.routeName ?? undefined,
    });
  }
  return merged;
}

export const BrowserView: React.FC<BrowserViewProps> = ({
  workspaceId,
  scopeKey = null,
  isOccluded = false,
  requestedUrl = null,
  navigationNonce,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const session = useMemo(
    () => getBrowserSurfaceSession(workspaceId, scopeKey),
    [workspaceId, scopeKey]
  );
  const { viewport, phase, view, busy, error } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot
  );
  const [addressInput, setAddressInput] = useState<string>('');
  const [startInput, setStartInput] = useState<string>('');
  const [isEditingAddress, setIsEditingAddress] = useState<boolean>(false);
  const [surfaces, setSurfaces] = useState<BrowserSurfaceView[]>(() =>
    getCachedScopeSurfaces(workspaceId, scopeKey)
  );
  const [discoveredServers, setDiscoveredServers] = useState<DiscoveredBrowserServer[]>([]);
  const [serversOpen, setServersOpen] = useState<boolean>(false);
  const [discoveringServers, setDiscoveringServers] = useState<boolean>(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState<boolean>(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [bookmarkVersion, setBookmarkVersion] = useState<number>(0);
  const [customViewport, setCustomViewport] = useState<{ width: number; height: number } | null>(null);
  const [anchorBox, setAnchorBox] = useState<{ width: number; height: number } | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const lastRecordedVisitRef = useRef<string>('');
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    findOpen, setFindOpen, findQuery, setFindQuery, findMatch, setFindMatch,
    runFindInPage, handleCloseFind, handleToggleFind,
    inspectorOpen, setInspectorOpen, inspectorTab, setInspectorTab,
    consoleEntries, networkEntries, activeAgentSteps, fetchDiagnostics,
    clearInspectorTab, downloads, clearDownloads,
  } = useBrowserProFeatures(view?.surfaceId ?? null);

  const designMode = view?.designMode ?? false;

  const flashNotice = useCallback((message: string) => {
    setActionNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setActionNotice(null);
    }, 3000);
  }, []);

  const {
    approvals, approvalBusy, costSummary, costStripVisible,
    toggleCostStrip, refreshCostSummary, handleResolveApproval,
  } = useBrowserApprovalsAndCost(surfaces, flashNotice);

  const globalOccluded = useIsBrowserOccluded();
  const hasNavError = Boolean(view?.navigationError);
  const localOccluded = isOccluded || hasNavError;
  const effectiveOccluded = localOccluded || globalOccluded;
  const { freezeFrameSrc, freezeFrame, isDraggingResize, onMouseLeavePane, invalidateFreezeFrame } =
    useBrowserAttachAndBackdrop({
      session, view, phase, surfaces, workspaceId, scopeKey, effectiveOccluded,
      suppressAutoAttach: Boolean(requestedUrl?.trim()), anchorRef,
    });

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Keep active view synced into our multi-tab list without stealing focus from user tabs.
  useEffect(() => {
    if (!view) return;
    setSurfaces((prev) => {
      const next = upsertSurfaceList(prev, view);
      if (next === prev) return prev;
      setCachedScopeSurfaces(workspaceId, scopeKey, next);
      return next;
    });
  }, [view, workspaceId, scopeKey]);

  // Hydrate open user + parallel agent surfaces for this scope and listen for native live status updates.
  useEffect(() => {
    let active = true;
    setIsEditingAddress(false);
    setServersOpen(false);
    setActionNotice(null);
    setSurfaces(getCachedScopeSurfaces(workspaceId, scopeKey));
    const ownerThreadId = scopeKey ? threadIdFromDockScopeKey(scopeKey) : null;
    const browserScope: 'code' | 'thread' | undefined = scopeKey
      ? scopeKey === 'code'
        ? 'code'
        : 'thread'
      : undefined;

    const loadSurfaces = async () => {
      try {
        const res =
          scopeKey !== null
            ? await listBrowserSurfaces(workspaceId, {
                ownerThreadId,
                scope: browserScope,
              })
            : await listBrowserSurfaces(workspaceId);
        if (!active) return;
        const rawIncoming = Array.isArray(res?.surfaces) ? res.surfaces : [];
        const incoming =
          scopeKey !== null
            ? rawIncoming.filter((item) =>
                surfaceMatchesBrowserScope(item, workspaceId, scopeKey)
              )
            : rawIncoming;
        setCachedScopeSurfaces(workspaceId, scopeKey, incoming);
        setSurfaces(incoming);
        const currentView = session.getSnapshot().view;
        if (currentView) {
          const match = incoming.find((s) => s.surfaceId === currentView.surfaceId);
          if (match) session.syncView(match);
        }
      } catch (err) {
        console.warn('[BrowserView] Failed to list browser surfaces:', err);
      }
    };

    void loadSurfaces();

    let unlistenUpdated: (() => void) | null = null;
    let unlistenClosed: (() => void) | null = null;
    if (isTauriEnvironment()) {
      void listen<BrowserSurfaceView>('browser:surface-updated', (event) => {
        if (!active || !event.payload?.surfaceId) return;
        const updated = event.payload;
        if (!surfaceMatchesBrowserScope(updated, workspaceId, scopeKey)) {
          return;
        }
        setSurfaces((prev) => {
          const next = upsertSurfaceList(prev, updated);
          if (next === prev) return prev;
          setCachedScopeSurfaces(workspaceId, scopeKey, next);
          return next;
        });
        session.syncView(updated);
      })
        .then((fn) => {
          if (active) unlistenUpdated = fn;
          else fn();
        })
        .catch((err) => {
          console.warn('[BrowserView] Failed to subscribe to browser:surface-updated:', err);
        });

      void listen<{ surfaceId?: string }>('browser:surface-closed', (event) => {
        if (!active || !event.payload?.surfaceId) return;
        const closedId = event.payload.surfaceId;
        invalidateFreezeFrame(closedId);
        session.handleExternalClose(closedId);
        setSurfaces((prev) => {
          const next = prev.filter((item) => item.surfaceId !== closedId);
          setCachedScopeSurfaces(workspaceId, scopeKey, next);
          return next;
        });
      })
        .then((fn) => {
          if (active) unlistenClosed = fn;
          else fn();
        })
        .catch((err) => {
          console.warn('[BrowserView] Failed to subscribe to browser:surface-closed:', err);
        });
    }

    return () => {
      active = false;
      unlistenUpdated?.();
      unlistenClosed?.();
    };
  }, [workspaceId, scopeKey, session, invalidateFreezeFrame]);

  const refreshLocalServers = useCallback(async () => {
    setDiscoveringServers(true);
    try {
      const [localResult, remoteResult] = await Promise.allSettled([
        discoverBrowserServers(),
        callListRemoteNodePreviews(),
      ]);

      const localServers =
        localResult.status === 'fulfilled' && Array.isArray(localResult.value?.servers)
          ? localResult.value.servers
          : [];
      const remoteServers =
        remoteResult.status === 'fulfilled' && Array.isArray(remoteResult.value?.servers)
          ? remoteResult.value.servers
          : [];

      if (localResult.status === 'rejected') {
        console.warn('[BrowserView] Failed to discover local dev servers:', localResult.reason);
        if (remoteServers.length === 0) {
          flashNotice(t('browserNoticeScanError'));
        }
      }
      if (remoteResult.status === 'rejected') {
        console.warn('[BrowserView] Failed to discover remote node previews:', remoteResult.reason);
      }

      setDiscoveredServers(mergeDiscoveredServers(localServers, remoteServers));
    } catch (err) {
      console.warn('[BrowserView] Failed to discover dev servers:', err);
      flashNotice(t('browserNoticeScanError'));
    } finally {
      setDiscoveringServers(false);
    }
  }, [flashNotice, t]);

  // Auto-discover local dev servers when viewing the start screen or a localhost connection error.
  const navErrorIsLocalhost = Boolean(view?.navigationError?.isLocalhost);
  useEffect(() => {
    if (phase === 'blank' || navErrorIsLocalhost) {
      void refreshLocalServers();
    }
  }, [phase, navErrorIsLocalhost, refreshLocalServers]);

  // Apply local occlusion BEFORE mounting the anchor so animated RightDock entry
  // stays hidden during glide, then reveals immediately once localOccluded clears.
  useEffect(() => {
    void session.setOccluded(localOccluded);
  }, [session, localOccluded]);

  // Anchor visibility reflects DOM mount presence only; transient occlusion is owned by setOccluded.
  useEffect(() => {
    const element = anchorRef.current;
    session.setAnchor(element, element !== null);
    return () => session.setAnchor(null, false);
  }, [session]);

  useBrowserRequestedUrl({
    session,
    requestedUrl,
    navigationNonce,
    isOccluded: effectiveOccluded,
    busy,
    surfaces,
  });

  // Keep native WebView2 presentation strictly synchronized whenever the anchor element or window resizes.
  // Only measure anchorBox state when in responsive device preview mode; desktop mode triggers zero React state updates.
  const isDeviceMode = viewport.mode !== 'desktop' || customViewport !== null;
  useEffect(() => {
    if (!isDeviceMode) {
      setAnchorBox(null);
    }
  }, [isDeviceMode]);

  useEffect(() => {
    const element = anchorRef.current;
    if (!element) return;

    let frameFlushId: number | null = null;
    let postDragSettleRafId: number | null = null;
    let windowResizeSettleTimer: ReturnType<typeof setTimeout> | null = null;
    let syncedThisFrame = false;
    let trailingNeeded = false;
    let draggingNow = false;

    const syncAnchorBox = () => {
      if (!isDeviceMode) return;
      const rect = element.getBoundingClientRect();
      setAnchorBox((prev) =>
        prev && prev.width === rect.width && prev.height === rect.height
          ? prev
          : { width: rect.width, height: rect.height },
      );
    };
    const syncNow = (forceFullPresent = false) => {
      session.refreshPresentation(forceFullPresent);
      syncAnchorBox();
    };
    const onObservedResize = () => {
      if (draggingNow) {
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
        session.refreshPresentation(true);
      }, 120);
    };
    const onDragState = (event: Event) => {
      const detail = (event as CustomEvent<{ dragging?: boolean }>).detail;
      draggingNow = Boolean(detail?.dragging);
      session.setLiveDragging(draggingNow);
      if (postDragSettleRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(postDragSettleRafId);
        postDragSettleRafId = null;
      }
      if (!draggingNow) {
        syncNow(false);
        if (typeof requestAnimationFrame === 'function') {
          // Wait 1 animation frame so the final divider position commits before the settle flush.
          postDragSettleRafId = requestAnimationFrame(() => {
            postDragSettleRafId = null;
            if (!draggingNow) {
              session.refreshPresentation(true);
            }
          });
        } else {
          session.refreshPresentation(true);
        }
      }
    };
    const onDragBounds = (event: Event) => {
      const detail = (event as CustomEvent<{ forceFullPresent?: boolean }> | undefined)?.detail;
      syncNow(Boolean(detail?.forceFullPresent));
    };

    syncAnchorBox();

    const observer = new ResizeObserver(onObservedResize);
    observer.observe(element);
    window.addEventListener('resize', onWindowResize);
    window.addEventListener(BROWSER_DRAG_STATE_EVENT, onDragState);
    window.addEventListener(BROWSER_DRAG_BOUNDS_EVENT, onDragBounds);

    return () => {
      if (frameFlushId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frameFlushId);
      }
      if (postDragSettleRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(postDragSettleRafId);
      }
      if (windowResizeSettleTimer !== null) {
        window.clearTimeout(windowResizeSettleTimer);
      }
      if (draggingNow) {
        session.setLiveDragging(false);
      }
      observer.disconnect();
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener(BROWSER_DRAG_STATE_EVENT, onDragState);
      window.removeEventListener(BROWSER_DRAG_BOUNDS_EVENT, onDragBounds);
    };
  }, [session, isDeviceMode]);

  // Record visited URLs into persisted history once a page finishes loading.
  useEffect(() => {
    setActiveBrowserDesignTarget({ surfaceId: view?.surfaceId ?? null, url: view?.displayUrl ?? '' });
  }, [view?.surfaceId, view?.displayUrl]);
  useEffect(() => {
    if (!view || view.loading || !view.displayUrl || view.displayUrl === 'about:blank') return;
    const visitKey = `${view.surfaceId}|${view.displayUrl}|${view.title ?? ''}`;
    if (lastRecordedVisitRef.current === visitKey) return;
    lastRecordedVisitRef.current = visitKey;
    const faviconUrl = (view as BrowserSurfaceView & { faviconUrl?: string | null }).faviconUrl;
    recordBrowserVisit(view.displayUrl, view.title, faviconUrl ?? undefined);
  }, [view]);

  // Mirror the live surface address into the bar, unless the user is editing it.
  useEffect(() => {
    if (!isEditingAddress) setAddressInput(view?.displayUrl ?? '');
  }, [view?.displayUrl, isEditingAddress]);

  // Autofocus the address input when entering edit mode.
  useEffect(() => {
    if (isEditingAddress) {
      addressInputRef.current?.focus();
      addressInputRef.current?.select();
    }
  }, [isEditingAddress]);

  const deviceDim = getDeviceDimensions(viewport);
  const localFittedBounds =
    anchorBox && deviceDim
      ? fitDeviceBounds({ x: 0, y: 0, width: anchorBox.width, height: anchorBox.height }, viewport)
      : null;
  const showDevicePreview = deviceDim !== null && view !== null && phase === 'ready';

  const isBookmarked = useMemo(
    () => (view?.displayUrl ? isBrowserBookmarked(workspaceId, view.displayUrl) : false),
    [workspaceId, view?.displayUrl, bookmarkVersion],
  );

  const currentSecurity = view?.transportSecurity ?? (addressInput ? transportOf(addressInput) : null);
  const isAgentControlled = Boolean(
    view && view.ownerKind === 'agent' && !view.takeoverRequested && !view.pausedForAuth
  );
  const hasCostData = Boolean(costSummary && costSummary.session.actionCount > 0);
  const costToggleTitle = hasCostData
    ? t(
        costStripVisible ? 'browserCostTitleWithDataHide' : 'browserCostTitleWithDataShow',
        {
          amount: costSummary!.session.actualUsd.toFixed(4),
          pct: Math.round(costSummary!.session.costReductionPct),
        },
      )
    : t('browserCostTitleEmpty');

  const activeProfile = useMemo(() => resolveActiveProfileSummary(view), [view]);

  const openAddress = (raw: string, modifiers?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): void => {
    setServersOpen(false);
    const { decision, reusedSurface } = resolveSmartNavigation(raw, surfaces, {
      activeSurfaceId: view?.surfaceId ?? null,
      modifiers: modifiers ? { ...modifiers, platform: typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? 'mac' : 'win' } : undefined,
    });
    if (decision.action === 'reject' && /^(javascript|vbscript|data):/i.test(raw.trim())) {
      flashNotice(decision.reason);
      return;
    }
    if (decision.action === 'reuse' && reusedSurface && reusedSurface.surfaceId !== view?.surfaceId) {
      void session.attachSurface(reusedSurface);
      return;
    }
    void session.openAddress(raw);
  };

  const control = (action: BrowserControlAction): void => {
    void session.control(action);
  };

  const handleSelectTab = (surface: BrowserSurfaceView): void => {
    setServersOpen(false);
    void session.attachSurface(surface);
  };

  const handleCloseTab = async (surface: BrowserSurfaceView): Promise<void> => {
    invalidateFreezeFrame(surface.surfaceId);
    const remaining = surfaces.filter((item) => item.surfaceId !== surface.surfaceId);
    setCachedScopeSurfaces(workspaceId, scopeKey, remaining);
    setSurfaces(remaining);
    if (view?.surfaceId === surface.surfaceId) {
      if (remaining.length > 0) {
        await session.attachSurface(remaining[0]);
      } else {
        await session.detachToBlank();
      }
    }
    try {
      await closeBrowserSurface(surface.surfaceId, surface.descriptorId);
    } catch (err) {
      console.warn('[BrowserView] Failed to close browser surface:', surface.surfaceId, err);
    }
  };

  const handleNewTab = (): void => {
    setServersOpen(false);
    void session.detachToBlank();
  };

  const handleTakeover = async (): Promise<void> => {
    if (!view || actionBusy) return;
    setActionBusy(true);
    try {
      const updated = await takeoverBrowserSurface(view.surfaceId);
      setSurfaces((prev) => upsertSurfaceList(prev, updated));
      session.syncView(updated);
      flashNotice(t('browserNoticeAgentPaused'));
    } catch (err) {
      console.warn('[BrowserView] Failed to take over browser tab:', err);
      flashNotice(t('browserNoticeTakeoverError'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleResumeAgent = async (): Promise<void> => {
    if (!view || actionBusy) return;
    setActionBusy(true);
    try {
      const updated = await resumeBrowserSurface(view.surfaceId, view.ownerThreadId ?? null);
      setSurfaces((prev) => upsertSurfaceList(prev, updated));
      session.syncView(updated);
      flashNotice(t('browserNoticeAgentResumed'));
    } catch (err) {
      console.warn('[BrowserView] Failed to resume agent control:', err);
      flashNotice(t('browserNoticeResumeError'));
    } finally {
      setActionBusy(false);
    }
  };
  useBrowserStageSync({ view, isAgentControlled, activeAgentSteps, onTakeover: handleTakeover, onResume: handleResumeAgent });

  const handleCaptureScreenshot = async (): Promise<void> => {
    if (!view || capturingScreenshot) return;
    setCapturingScreenshot(true);
    try {
      const result = await captureBrowserSurfaceScreenshot(view.surfaceId, 'png', 90);
      if (!result.ok || !result.dataBase64) {
        flashNotice(result.error || t('browserNoticeScreenshotEmpty'));
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const detail: BrowserScreenshotEventDetail = {
        dataBase64: result.dataBase64,
        mimeType: result.mimeType || 'image/png',
        fileName: `browser-capture-${stamp}.png`,
        url: view.displayUrl,
        sha256: result.sha256,
      };
      window.dispatchEvent(new CustomEvent<BrowserScreenshotEventDetail>(ATTACH_BROWSER_SCREENSHOT_EVENT, { detail }));
      flashNotice(t('browserNoticeScreenshotAttached'));
    } catch (err) {
      console.warn('[BrowserView] Failed to capture browser screenshot:', err);
      flashNotice(t('browserNoticeScreenshotError'));
    } finally {
      setCapturingScreenshot(false);
    }
  };

  const handleToggleBookmark = useCallback(() => {
    if (!view?.displayUrl || view.displayUrl === 'about:blank') return;
    toggleBrowserBookmark(workspaceId, view.displayUrl, view.title);
    setBookmarkVersion((prev) => prev + 1);
  }, [workspaceId, view?.displayUrl, view?.title]);

  const handleClearSession = useCallback(async () => {
    try {
      const res = await clearBrowserSessionData();
      if (res?.ok === false) {
        flashNotice(res.error || 'Failed to clear browser session data.');
        return;
      }
      flashNotice('Cleared browser session data.');
    } catch (err) {
      console.warn('[BrowserView] Failed to clear browser session data:', err);
      flashNotice('Failed to clear browser session data.');
    }
  }, [flashNotice]);

  const handleReloadTab = (surface: BrowserSurfaceView): void => {
    if (view?.surfaceId === surface.surfaceId) {
      control('reload');
      return;
    }
    void session.attachSurface(surface).then(() => control('reload'));
  };

  const handleDuplicateTab = (surface: BrowserSurfaceView): void => {
    if (surface.displayUrl && surface.displayUrl !== 'about:blank') {
      void session.detachToBlank().then(() => session.openAddress(surface.displayUrl));
    } else {
      handleNewTab();
    }
  };

  const handleCloseOtherTabs = (surface: BrowserSurfaceView): void => {
    const others = surfaces.filter((item) => item.surfaceId !== surface.surfaceId);
    for (const other of others) {
      void handleCloseTab(other);
    }
  };

  const handleCopyTabUrl = (surface: BrowserSurfaceView): void => {
    if (!surface.displayUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(surface.displayUrl)
      .then(() => flashNotice('Copied URL to clipboard.'))
      .catch((err) => {
        console.warn('[BrowserView] Failed to copy tab URL:', err);
      });
  };

  const { onPaneKeyDown } = useBrowserContextActions({
    activeSurface: view, busy, onControl: control,
    onFocusAddress: () => setIsEditingAddress(true),
    onNewTab: handleNewTab,
    onCloseActiveTab: () => { if (view) void handleCloseTab(view); },
    onToggleFind: handleToggleFind, onFlashNotice: flashNotice,
  });

  const zoomFactor = view?.zoomFactor ?? 1;
  const showZoomPill = Boolean(view && Math.abs(zoomFactor - 1) > 0.01);

  return (
    <div
      className="browser-pane-host"
      data-testid="app-browser-pane"
      data-profile-id={activeProfile.profileId}
      data-profile-incognito={activeProfile.incognito ? 'true' : 'false'}
      onMouseLeave={(e) => onMouseLeavePane(e as never)}
      onKeyDown={onPaneKeyDown}
    >
      {/* Multi-tab strip showing user tabs and parallel agent tabs */}
      <BrowserTabBar
        surfaces={surfaces}
        activeSurfaceId={view?.surfaceId ?? null}
        onSelectTab={handleSelectTab}
        onCloseTab={(surface) => void handleCloseTab(surface)}
        onNewTab={handleNewTab}
        onReloadTab={handleReloadTab}
        onDuplicateTab={handleDuplicateTab}
        onCloseOtherTabs={handleCloseOtherTabs}
        onCopyTabUrl={handleCopyTabUrl}
      />

      {/* Browser Controls Toolbar */}
      <BrowserToolbar
        view={view}
        addressInput={addressInput}
        currentSecurity={currentSecurity}
        busy={busy}
        actionBusy={actionBusy}
        capturingScreenshot={capturingScreenshot}
        designMode={designMode}
        isBookmarked={isBookmarked}
        isAgentControlled={isAgentControlled}
        workspaceId={workspaceId}
        discoveredServers={discoveredServers}
        serversOpen={serversOpen}
        costStripVisible={costStripVisible}
        hasCostData={hasCostData}
        costToggleTitle={costToggleTitle}
        viewport={viewport}
        customViewport={customViewport}
        downloads={downloads}
        inspectorOpen={inspectorOpen}
        zoomFactor={zoomFactor}
        showZoomPill={showZoomPill}
        error={error}
        addressInputRef={addressInputRef}
        onChangeAddress={setAddressInput}
        onFocusAddress={() => {
          setIsEditingAddress(true);
          setAddressInput(view?.displayUrl || '');
        }}
        onBlurAddress={() => {
          setIsEditingAddress(false);
          setAddressInput(view?.displayUrl || '');
        }}
        onSubmitAddress={openAddress}
        onCancelEdit={() => {
          setIsEditingAddress(false);
          setAddressInput(view?.displayUrl || '');
        }}
        onToggleBookmark={handleToggleBookmark}
        onControl={control}
        onToggleServers={() => {
          const next = !serversOpen;
          setServersOpen(next);
          if (next) void refreshLocalServers();
        }}
        onCaptureScreenshot={() => void handleCaptureScreenshot()}
        onToggleCostStrip={toggleCostStrip}
        onTakeover={() => void handleTakeover()}
        onResumeAgent={() => void handleResumeAgent()}
        onToggleDesignMode={() => void session.setDesignMode(!designMode)}
        onSelectViewport={(next) => {
          if (next.mode !== 'custom') {
            setCustomViewport(null);
          } else if (next.customWidth && next.customHeight) {
            setCustomViewport(
              next.landscape
                ? { width: next.customHeight, height: next.customWidth }
                : { width: next.customWidth, height: next.customHeight },
            );
          }
          session.setViewport(next);
          if (next.mode === 'desktop' && view?.emulatedViewport) {
            control('resetViewport');
          }
        }}
        onSelectCustomSize={(width, height) => {
          setCustomViewport({ width, height });
          session.setViewport({
            mode: 'custom',
            landscape: false,
            customWidth: width,
            customHeight: height,
          });
        }}
        onResetEmulatedViewport={() => {
          setCustomViewport(null);
          if (view?.emulatedViewport) {
            control('resetViewport');
          }
        }}
        onClearDownloads={clearDownloads}
        onOpenFind={() => setFindOpen(true)}
        onToggleInspector={() => setInspectorOpen((prev) => !prev)}
        onClearSession={() => void handleClearSession()}
      />

      {/* Transient status feedback banner & non-default named profile indicator */}
      {(actionNotice || activeProfile.profileId !== 'default') && (
        <div className="browser-capture-feedback" role="status" data-testid={actionNotice ? 'browser-action-notice' : 'browser-active-profile-badge'}>
          {activeProfile.profileId !== 'default' && <span data-testid="browser-active-profile-label">{activeProfile.label}{activeProfile.incognito ? ' (ephemeral)' : ''}{actionNotice ? ' · ' : ''}</span>}
          {actionNotice}
        </div>
      )}

      {/* Interactive Domain / JS Eval Approval Banner */}
      <BrowserApprovalBanner
        approvals={approvals}
        busy={approvalBusy}
        onResolve={(id, decision) => void handleResolveApproval(id, decision)}
      />

      {/* Live Parameterized Browser Cost & Optimization Strip */}
      <BrowserCostStrip
        summary={costSummary}
        visible={costStripVisible}
        onRefresh={() => void refreshCostSummary()}
      />

      {/* Local Servers Quick-Picker Popover */}
      {serversOpen && (
        <BrowserServersPopover
          servers={discoveredServers}
          discovering={discoveringServers}
          onRescan={() => void refreshLocalServers()}
          onSelect={openAddress}
          onClose={() => setServersOpen(false)}
        />
      )}

      {/* Find-in-Page Bar */}
      <BrowserFindBar
        open={findOpen}
        query={findQuery}
        activeIndex={findMatch.activeIndex}
        totalMatches={findMatch.totalMatches}
        onChangeQuery={(nextQuery) => {
          setFindQuery(nextQuery);
          if (!nextQuery.trim()) {
            setFindMatch({ activeIndex: 0, totalMatches: 0 });
            void runFindInPage('', true, true);
          } else {
            void runFindInPage(nextQuery, true, false);
          }
        }}
        onNext={() => {
          if (findQuery.trim()) void runFindInPage(findQuery, true, false);
        }}
        onPrev={() => {
          if (findQuery.trim()) void runFindInPage(findQuery, false, false);
        }}
        onClose={handleCloseFind}
      />

      {/* Main Page Area */}
      <div
        className={`browser-pane-content${isAgentControlled ? ' browser-pane-content--agent-controlled' : ''}`}
      >
        <div className="browser-runtime">
          {/* Decoded underlay behind native WebView2 HWND to prevent flicker on popover occlusion */}
          {phase === 'ready' && !hasNavError && freezeFrameSrc && (effectiveOccluded || !isDraggingResize) && (
            <div
              className={`browser-freeze-backdrop${effectiveOccluded ? ' browser-freeze-backdrop--occluded' : ''}`}
              data-testid={effectiveOccluded ? 'browser-freeze-backdrop' : 'browser-freeze-underlay'}
              aria-hidden="true"
              style={
                showDevicePreview && localFittedBounds
                  ? {
                      left: localFittedBounds.x,
                      top: localFittedBounds.y,
                      width: localFittedBounds.width,
                      height: localFittedBounds.height,
                      right: 'auto',
                      bottom: 'auto',
                    }
                  : undefined
              }
            >
              <img
                src={freezeFrameSrc}
                alt=""
                decoding="sync"
                className={`browser-freeze-backdrop__img${
                  freezeFrame?.width && freezeFrame?.height && !showDevicePreview
                    ? ' browser-freeze-backdrop__img--sized'
                    : ''
                }`}
                style={
                  freezeFrame?.width && freezeFrame?.height && !showDevicePreview
                    ? { width: freezeFrame.width, height: freezeFrame.height }
                    : undefined
                }
              />
            </div>
          )}

          {/* Native Kite-themed error screen when page fails to reach host/server */}
          {phase === 'ready' && view?.navigationError && (
            <BrowserNavigationError
              error={view.navigationError}
              canGoBack={Boolean(view.canGoBack)}
              busy={busy}
              discoveredServers={discoveredServers}
              discoveringServers={discoveringServers}
              onRetry={() => control('reload')}
              onBack={() => control('back')}
              onOpenExternal={(url) => openExternalLink(url)}
              onRescanServers={() => void refreshLocalServers()}
              onOpenServer={(url) => openAddress(url)}
            />
          )}

          {/* Native WebView2 Mounting Anchor (Bounds Reference & Device Frame Overlay) */}
          <div className="browser-runtime__anchor" ref={anchorRef}>
            {showDevicePreview && localFittedBounds !== null && (
              <>
                <div
                  className="browser-device-frame"
                  style={{
                    left: localFittedBounds.x,
                    top: localFittedBounds.y,
                    width: localFittedBounds.width,
                    height: localFittedBounds.height,
                  }}
                />
                <p
                  className="browser-device-caption"
                  style={{
                    top: localFittedBounds.y + localFittedBounds.height,
                  }}
                >
                  {deviceDim.width} × {deviceDim.height} · {Math.round((localFittedBounds.zoom ?? 1) * 100)}%
                  <span className="sr-only">
                    {t('browserViewportSrNotice')}
                  </span>
                </p>
              </>
            )}
            {showDevicePreview && localFittedBounds === null && (
              <p className="browser-device-space" role="status">
                {t('browserEnlargePane')}
              </p>
            )}
          </div>

          {/* Initial Blank Start Screen */}
          {phase === 'blank' && (
            <BrowserStartScreen
              scopeKey={scopeKey}
              startInput={startInput}
              busy={busy}
              error={error}
              discoveredServers={discoveredServers}
              onChangeInput={setStartInput}
              onOpenAddress={openAddress}
            />
          )}

          {/* Preparing / Creating Loading Screen */}
          {phase === 'creating' && (
            <div className="browser-preview-state" role="status">
              <span className="loading-spinner" />
              <strong>{t('browserPreparingTitle')}</strong>
              <p>{t('browserPreparingDesc')}</p>
            </div>
          )}

          {/* Error Loading Screen */}
          {phase === 'error' && (
            <div className="browser-preview-state browser-preview-state--error" role="alert">
              <WifiOffIcon size={30} />
              <strong>
                {isTauriEnvironment() ? t('browserErrorLoadTitle') : t('browserErrorDesktopTitle')}
              </strong>
              <p>
                {error ||
                  (isTauriEnvironment()
                    ? t('browserErrorTauriFallback')
                    : t('browserErrorWebFallback'))}
              </p>
              <button
                type="button"
                className="secondary-button browser-preview-state__action"
                onClick={() => session.reset()}
              >
                {t('browserBackToStart')}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Pro Inspector Drawer (Console, Network, Live Agent Steps) */}
      <BrowserInspectorDrawer
        open={inspectorOpen}
        activeTab={inspectorTab}
        consoleEntries={consoleEntries}
        networkEntries={networkEntries}
        agentSteps={activeAgentSteps}
        onChangeTab={setInspectorTab}
        onRefresh={() => {
          if (view?.surfaceId) void fetchDiagnostics(view.surfaceId);
        }}
        onClear={clearInspectorTab}
        onClose={() => setInspectorOpen(false)}
      />
    </div>
  );
};
