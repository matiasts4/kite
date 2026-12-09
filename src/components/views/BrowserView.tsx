import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserSurfaceView } from '../../types';
import type { BrowserControlAction, DiscoveredBrowserServer } from '../../lib/ipc';
import * as ipc from '../../lib/ipc';
import {
  captureBrowserSurfaceScreenshot,
  clearBrowserSessionData,
  closeBrowserSurface,
  discoverBrowserServers,
  isTauriEnvironment,
  listBrowserSurfaces,
  resumeBrowserSurface,
  takeoverBrowserSurface,
} from '../../lib/ipc';
import { openExternalLink } from '../../lib/terminalLinkNav';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  CodeIcon,
  HandIcon,
  PlayIcon,
  QuoteIcon,
  ServerIcon,
  ShieldAlertIcon,
  SquareMousePointerIcon,
  WifiOffIcon,
} from './browser/browserIcons';
import { fitDeviceBounds, getDeviceDimensions } from './browser/browserGeometry';
import {
  getBrowserSurfaceSession,
  getCachedScopeSurfaces,
  setCachedScopeSurfaces,
  surfaceMatchesBrowserScope,
} from './browser/browserSurfaceRegistry';
import { threadIdFromDockScopeKey, type DockScopeKey } from '../dock/dockScopeStore';
import { useBrowserAttachAndBackdrop } from './browser/useBrowserAttachAndBackdrop';
import { useBrowserContextActions } from './browser/useBrowserContextActions';
import { BrowserTabBar } from './browser/BrowserTabBar';
import { BrowserApprovalBanner } from './browser/BrowserApprovalBanner';
import { BrowserCostStrip } from './browser/BrowserCostStrip';
import { BrowserNavigationError } from './browser/BrowserNavigationError';
import { BrowserServersPopover } from './browser/BrowserServersPopover';
import { BrowserStartScreen } from './browser/BrowserStartScreen';
import { BrowserOmnibox } from './browser/BrowserOmnibox';
import { BrowserFindBar } from './browser/BrowserFindBar';
import {
  BrowserInspectorDrawer,
  type BrowserAgentStepEntry,
  type BrowserConsoleEntry,
  type BrowserInspectorTab,
  type BrowserNetworkEntry,
} from './browser/BrowserInspectorDrawer';
import {
  BrowserDownloadsMenu,
  BrowserOverflowMenu,
  BrowserViewportMenu,
  type BrowserDownloadItem,
} from './browser/BrowserToolbarMenus';
import {
  isBrowserBookmarked,
  recordBrowserVisit,
  toggleBrowserBookmark,
} from './browser/browserHistoryStore';
import { useBrowserApprovalsAndCost } from './browser/useBrowserApprovalsAndCost';
import { useIsBrowserOccluded } from '../../lib/browserOcclusion';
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

const MAX_AGENT_STEPS_PER_SURFACE = 50;
const MAX_DOWNLOAD_ITEMS = 30;
const DIAGNOSTICS_POLL_INTERVAL_MS = 2000;

interface FindInPageResponse {
  ok?: boolean;
  activeIndex?: number;
  totalMatches?: number;
}

interface DiagnosticsResponse {
  ok?: boolean;
  console?: Array<Partial<BrowserConsoleEntry>>;
  network?: Array<Partial<BrowserNetworkEntry>>;
}

async function callFindInBrowserSurface(params: {
  surfaceId: string;
  query: string;
  forward?: boolean;
  clear?: boolean;
}): Promise<FindInPageResponse> {
  const fn = (ipc as Record<string, unknown>).findInBrowserSurface as
    | ((input: typeof params) => Promise<FindInPageResponse>)
    | undefined;
  if (typeof fn === 'function') {
    return fn(params);
  }
  return ipc.invokeCommand<FindInPageResponse>('browser_find_in_page', {
    supportedSchemaVersion: 1,
    ...params,
  });
}

async function callGetBrowserDiagnostics(surfaceId: string): Promise<DiagnosticsResponse> {
  const fn = (ipc as Record<string, unknown>).getBrowserDiagnostics as
    | ((id: string) => Promise<DiagnosticsResponse>)
    | undefined;
  if (typeof fn === 'function') {
    return fn(surfaceId);
  }
  return ipc.invokeCommand<DiagnosticsResponse>('get_browser_diagnostics', {
    supportedSchemaVersion: 1,
    surfaceId,
  });
}

function upsertSurfaceList(
  prev: BrowserSurfaceView[],
  incoming: BrowserSurfaceView
): BrowserSurfaceView[] {
  const idx = prev.findIndex((item) => item.surfaceId === incoming.surfaceId);
  if (idx === -1) return [...prev, incoming];
  const next = prev.slice();
  next[idx] = incoming;
  return next;
}

export const BrowserView: React.FC<BrowserViewProps> = ({
  workspaceId,
  scopeKey = null,
  isOccluded = false,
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
  const [findOpen, setFindOpen] = useState<boolean>(false);
  const [findQuery, setFindQuery] = useState<string>('');
  const [findMatch, setFindMatch] = useState<{ activeIndex: number; totalMatches: number }>({
    activeIndex: 0,
    totalMatches: 0,
  });
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [inspectorTab, setInspectorTab] = useState<BrowserInspectorTab>('console');
  const [consoleEntries, setConsoleEntries] = useState<BrowserConsoleEntry[]>([]);
  const [networkEntries, setNetworkEntries] = useState<BrowserNetworkEntry[]>([]);
  const [agentStepsBySurface, setAgentStepsBySurface] = useState<
    Record<string, BrowserAgentStepEntry[]>
  >({});
  const [downloads, setDownloads] = useState<BrowserDownloadItem[]>([]);
  const anchorRef = useRef<HTMLDivElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const lastRecordedVisitRef = useRef<string>('');
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const designMode = view?.designMode ?? false;

  const flashNotice = useCallback((message: string) => {
    setActionNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setActionNotice(null);
    }, 3000);
  }, []);

  const {
    approvals,
    approvalBusy,
    costSummary,
    costStripVisible,
    toggleCostStrip,
    refreshCostSummary,
    handleResolveApproval,
  } = useBrowserApprovalsAndCost(surfaces, flashNotice);

  const globalOccluded = useIsBrowserOccluded();
  const hasNavError = Boolean(view?.navigationError);
  const localOccluded = isOccluded || serversOpen || hasNavError;
  const effectiveOccluded = localOccluded || globalOccluded;
  const { freezeFrameSrc, freezeFrame, onMouseLeavePane, invalidateFreezeFrame } =
    useBrowserAttachAndBackdrop({
      session,
      view,
      phase,
      surfaces,
      workspaceId,
      scopeKey,
      effectiveOccluded,
      anchorRef,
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
      const res = await discoverBrowserServers();
      setDiscoveredServers(Array.isArray(res?.servers) ? res.servers : []);
    } catch (err) {
      console.warn('[BrowserView] Failed to discover local dev servers:', err);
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

  // Keep anchor mounted permanently while attached; only local pane occlusion alters session visibility.
  const localOccludedRef = useRef<boolean>(localOccluded);
  localOccludedRef.current = localOccluded;

  useEffect(() => {
    const element = anchorRef.current;
    session.setAnchor(element, !localOccludedRef.current);
    return () => session.setAnchor(null, false);
  }, [session]);

  useEffect(() => {
    void session.setOccluded(localOccluded);
  }, [session, localOccluded]);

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

    let rafId: number | null = null;
    const update = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        session.refreshPresentation();
        if (isDeviceMode) {
          const rect = element.getBoundingClientRect();
          setAnchorBox((prev) =>
            prev && prev.width === rect.width && prev.height === rect.height
              ? prev
              : { width: rect.width, height: rect.height },
          );
        }
      });
    };

    if (isDeviceMode) {
      const rect = element.getBoundingClientRect();
      setAnchorBox((prev) =>
        prev && prev.width === rect.width && prev.height === rect.height
          ? prev
          : { width: rect.width, height: rect.height },
      );
    }

    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [session, isDeviceMode]);

  // Record visited URLs into persisted history once a page finishes loading.
  useEffect(() => {
    if (!view || view.loading || !view.displayUrl || view.displayUrl === 'about:blank') return;
    const visitKey = `${view.surfaceId}|${view.displayUrl}|${view.title ?? ''}`;
    if (lastRecordedVisitRef.current === visitKey) return;
    lastRecordedVisitRef.current = visitKey;
    const faviconUrl = (view as BrowserSurfaceView & { faviconUrl?: string | null }).faviconUrl;
    recordBrowserVisit(view.displayUrl, view.title, faviconUrl ?? undefined);
  }, [view]);

  // Subscribe to download events and live agent step telemetry.
  useEffect(() => {
    if (!isTauriEnvironment()) return undefined;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const register = (promise: Promise<() => void>, label: string) => {
      promise
        .then((unlisten) => {
          if (active) unlisteners.push(unlisten);
          else unlisten();
        })
        .catch((err) => {
          console.warn(`[BrowserView] Failed to subscribe to ${label}:`, err);
        });
    };

    register(
      listen<{
        status?: string;
        surfaceId?: string;
        url?: string;
        filename?: string;
        reason?: string;
      }>('browser:download-event', (event) => {
        if (!active || !event.payload) return;
        const payload = event.payload;
        const filename = payload.filename || 'download';
        const url = payload.url || '';
        const status = payload.status || 'started';
        const id = `${payload.surfaceId ?? 'global'}:${filename}:${url}`;
        setDownloads((prev) => {
          const filtered = prev.filter((item) => item.id !== id);
          return [
            { id, filename, url, status, reason: payload.reason },
            ...filtered,
          ].slice(0, MAX_DOWNLOAD_ITEMS);
        });
      }),
      'browser:download-event',
    );

    register(
      listen<{
        surfaceId?: string;
        stepIndex?: number;
        totalSteps?: number;
        action?: string;
        label?: string;
        status?: string;
        elapsedMs?: number;
      }>('browser:agent-step', (event) => {
        if (!active || !event.payload?.surfaceId) return;
        const p = event.payload;
        const sid = p.surfaceId!;
        const stepIndex = p.stepIndex ?? 0;
        const action = p.action ?? 'step';
        const entry: BrowserAgentStepEntry = {
          id: `${sid}:${stepIndex}:${action}`,
          stepIndex,
          totalSteps: p.totalSteps,
          action,
          label: p.label ?? action,
          status: p.status ?? 'running',
          elapsedMs: p.elapsedMs,
        };
        setAgentStepsBySurface((prev) => {
          const existing = prev[sid] ?? [];
          const idx = existing.findIndex((item) => item.id === entry.id);
          const next =
            idx >= 0
              ? [...existing.slice(0, idx), entry, ...existing.slice(idx + 1)]
              : [...existing, entry].slice(-MAX_AGENT_STEPS_PER_SURFACE);
          return { ...prev, [sid]: next };
        });
      }),
      'browser:agent-step',
    );

    return () => {
      active = false;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, []);

  const fetchDiagnostics = useCallback(async (surfaceId: string) => {
    try {
      const res = await callGetBrowserDiagnostics(surfaceId);
      if (Array.isArray(res?.console)) {
        setConsoleEntries(
          res.console.map((entry, idx) => ({
            id: entry.id ?? `console-${idx}-${entry.timestampMs ?? 0}`,
            level: entry.level ?? 'log',
            text: entry.text ?? '',
            source: entry.source,
            timestampMs: entry.timestampMs,
          })),
        );
      }
      if (Array.isArray(res?.network)) {
        setNetworkEntries(
          res.network.map((entry, idx) => ({
            id: entry.id ?? `net-${idx}-${entry.timestampMs ?? 0}`,
            method: entry.method ?? 'GET',
            url: entry.url ?? '',
            status: entry.status ?? null,
            durationMs: entry.durationMs ?? null,
            failed: entry.failed,
            errorText: entry.errorText,
            timestampMs: entry.timestampMs,
          })),
        );
      }
    } catch (err) {
      console.warn('[BrowserView] Failed to fetch browser diagnostics:', err);
    }
  }, []);

  // Poll diagnostics ONLY while the Inspector Drawer is open for an active surface.
  const activeSurfaceId = view?.surfaceId ?? null;
  useEffect(() => {
    if (!inspectorOpen || !activeSurfaceId) return undefined;
    void fetchDiagnostics(activeSurfaceId);
    const timer = setInterval(() => {
      void fetchDiagnostics(activeSurfaceId);
    }, DIAGNOSTICS_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [inspectorOpen, activeSurfaceId, fetchDiagnostics]);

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

  const openAddress = (raw: string): void => {
    setServersOpen(false);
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

  const runFindInPage = useCallback(
    async (query: string, forward: boolean, clear: boolean) => {
      if (!view?.surfaceId) return;
      try {
        const res = await callFindInBrowserSurface({
          surfaceId: view.surfaceId,
          query,
          forward,
          clear,
        });
        setFindMatch({
          activeIndex: res.activeIndex ?? 0,
          totalMatches: res.totalMatches ?? 0,
        });
      } catch (err) {
        console.warn('[BrowserView] Find in page failed:', err);
      }
    },
    [view?.surfaceId],
  );

  const handleCloseFind = useCallback(() => {
    setFindOpen(false);
    setFindMatch({ activeIndex: 0, totalMatches: 0 });
    if (view?.surfaceId) {
      void runFindInPage('', true, true);
    }
  }, [view?.surfaceId, runFindInPage]);

  const handleToggleFind = useCallback(() => {
    setFindOpen((prev) => {
      if (prev) {
        setFindMatch({ activeIndex: 0, totalMatches: 0 });
        if (view?.surfaceId) {
          void runFindInPage('', true, true);
        }
        return false;
      }
      return true;
    });
  }, [view?.surfaceId, runFindInPage]);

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
    activeSurface: view,
    busy,
    onControl: control,
    onFocusAddress: () => setIsEditingAddress(true),
    onNewTab: handleNewTab,
    onCloseActiveTab: () => {
      if (view) void handleCloseTab(view);
    },
    onToggleFind: handleToggleFind,
    onFlashNotice: flashNotice,
  });

  const zoomFactor = view?.zoomFactor ?? 1;
  const showZoomPill = Boolean(view && Math.abs(zoomFactor - 1) > 0.01);
  const activeAgentSteps = view?.surfaceId ? agentStepsBySurface[view.surfaceId] ?? [] : [];

  return (
    <div
      className="browser-pane-host"
      data-testid="app-browser-pane"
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
      <div
        aria-label={t('browserControlsAria')}
        className="app-browser-toolbar"
        data-tooltip-placement="above"
        role="toolbar"
      >
        {/* Navigation buttons: Back & Forward */}
        <span className="browser-pane-nav">
          <button
            aria-label={t('browserNavBack')}
            disabled={!view?.canGoBack || busy}
            onClick={() => control('back')}
            title={t('browserNavBack')}
            type="button"
          >
            <ArrowLeftIcon size={12} />
          </button>
          <button
            aria-label={t('browserNavForward')}
            disabled={!view?.canGoForward || busy}
            onClick={() => control('forward')}
            title={t('browserNavForward')}
            type="button"
          >
            <ArrowRightIcon size={12} />
          </button>
        </span>

        {/* Pro Omnibox with Security Badge, Autocomplete, Bookmark Star, Reload/Stop & Progress */}
        <BrowserOmnibox
          addressInput={addressInput}
          displayUrl={view?.displayUrl ?? ''}
          transportSecurity={currentSecurity ?? 'local'}
          loading={Boolean(view?.loading)}
          busy={busy}
          workspaceId={workspaceId}
          servers={discoveredServers}
          isBookmarked={isBookmarked}
          inputRef={addressInputRef}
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
          onReload={() => control('reload')}
          onStop={() => control('stop')}
        />
        <span aria-live="polite" className="sr-only">
          {error ?? (view?.loading ? t('browserPageLoadingSr') : '')}
        </span>

        {/* Local Dev Servers quick-picker */}
        <button
          aria-label={t('browserLocalServers')}
          aria-expanded={serversOpen}
          className="browser-toolbar-action"
          data-testid="browser-local-servers-btn"
          onClick={() => {
            const next = !serversOpen;
            setServersOpen(next);
            if (next) void refreshLocalServers();
          }}
          title={t('browserLocalServers')}
          type="button"
        >
          <ServerIcon size={12} />
        </button>

        {/* Capture Screenshot to Active Thread */}
        <button
          aria-label={t('browserCaptureScreenshotAria')}
          className="browser-toolbar-action"
          data-testid="browser-capture-screenshot-btn"
          disabled={!view || busy || capturingScreenshot}
          onClick={() => void handleCaptureScreenshot()}
          title={t('browserCaptureScreenshotTitle')}
          type="button"
        >
          <CameraIcon size={12} />
        </button>

        {/* Toggle Browser Cost Telemetry Strip */}
        <button
          aria-label={t('browserToggleCostAria')}
          aria-expanded={costStripVisible}
          aria-pressed={costStripVisible}
          className={`browser-toolbar-action${costStripVisible ? ' browser-toolbar-action--active' : ''}${hasCostData ? ' browser-toolbar-action--has-data' : ''}`}
          data-testid="browser-cost-toggle-btn"
          onClick={toggleCostStrip}
          title={costToggleTitle}
          type="button"
        >
          <span aria-hidden="true">$</span>
        </button>

        {/* Inline Agent Control Fallback / Auth Resume (zero extra vertical rows) */}
        {isAgentControlled && (
          <button
            type="button"
            aria-label={t('browserStopAgentAria')}
            className="browser-toolbar-action browser-toolbar-action--stop"
            data-testid="browser-takeover-btn"
            disabled={actionBusy}
            onClick={() => void handleTakeover()}
            title={t('browserStopAgentTitle')}
          >
            <HandIcon size={12} />
          </button>
        )}
        {view && (view.pausedForAuth || view.takeoverRequested) && (
          <button
            type="button"
            className={`browser-toolbar-pill browser-toolbar-pill--resume${view.pausedForAuth ? ' browser-toolbar-pill--paused' : ''}`}
            data-testid="browser-resume-btn"
            disabled={actionBusy}
            onClick={() => void handleResumeAgent()}
            title={view.pauseReason || t('browserResumeAgentTitle')}
          >
            {view.pausedForAuth ? <ShieldAlertIcon size={12} /> : <PlayIcon size={12} />}
            <span>{view.pausedForAuth ? t('browserResumeAuth') : t('browserResume')}</span>
          </button>
        )}
        {view?.emulatedViewport && (
          <button
            type="button"
            className="browser-toolbar-pill"
            data-testid="browser-emulated-viewport-btn"
            disabled={busy}
            onClick={() => control('resetViewport')}
            title={t('browserEmulatedViewportTitle', {
              width: view.emulatedViewport.width,
              height: view.emulatedViewport.height,
            })}
          >
            <span>
              {view.emulatedViewport.width}×{view.emulatedViewport.height}
            </span>
          </button>
        )}

        {/* Toggle Element Picker (Select Element -> Chat) */}
        <button
          aria-label={t('browserSelectElementAria')}
          aria-pressed={designMode}
          className="browser-design-mode"
          data-testid="browser-element-picker-btn"
          data-variant="toolbar"
          disabled={!view || busy}
          onClick={() => void session.setDesignMode(!designMode)}
          title={designMode ? t('browserSelectElementActiveTitle') : t('browserSelectElementIdleTitle')}
          type="button"
        >
          <SquareMousePointerIcon size={12} />
        </button>

        {/* Quote Selected Text to Active Thread */}
        <button
          aria-label={t('browserQuoteAria')}
          className="browser-toolbar-action"
          data-testid="browser-quote-selection-btn"
          disabled={!view || busy}
          onClick={() => control('quoteSelection')}
          title={t('browserQuoteTitle')}
          type="button"
        >
          <QuoteIcon size={12} />
        </button>

        {/* Zoom Indicator / Reset Pill (visible only when zoomed) */}
        {showZoomPill && (
          <button
            type="button"
            className="browser-toolbar-pill"
            data-testid="browser-zoom-reset-btn"
            disabled={busy}
            onClick={() => control('zoomReset')}
            title={t('browserZoomResetTitle')}
          >
            <span>{Math.round(zoomFactor * 100)}%</span>
          </button>
        )}

        {/* Open Page DevTools */}
        <button
          aria-label={t('browserDevtoolsAria')}
          className="browser-toolbar-action"
          data-testid="browser-devtools-btn"
          disabled={!view || busy}
          onClick={() => control('openDevTools')}
          title={t('browserDevtoolsTitle')}
          type="button"
        >
          <CodeIcon size={12} />
        </button>

        {/* Compact Responsive Viewport Popover */}
        <BrowserViewportMenu
          viewport={viewport}
          customDimensions={customViewport}
          onSelectViewport={(next) => {
            setCustomViewport(null);
            session.setViewport(next);
            if (next.mode === 'desktop' && view?.emulatedViewport) {
              control('resetViewport');
            }
          }}
          onSelectCustomSize={(width, height) => {
            setCustomViewport({ width, height });
            session.setViewport({
              mode: width < 768 ? 'phone' : 'tablet',
              landscape: width > height,
              customWidth: width,
              customHeight: height,
            } as never);
          }}
          onResetEmulatedViewport={() => {
            setCustomViewport(null);
            if (view?.emulatedViewport) {
              control('resetViewport');
            }
          }}
        />

        {/* Active Downloads Popover */}
        <BrowserDownloadsMenu
          downloads={downloads}
          onClearDownloads={() => setDownloads([])}
        />

        {/* Overflow Menu: Find in Page, Inspector Drawer, Zoom, Open External, Clear Session */}
        <BrowserOverflowMenu
          zoomPct={Math.round(zoomFactor * 100)}
          inspectorOpen={inspectorOpen}
          canOpenExternal={Boolean(view?.displayUrl || addressInput)}
          onOpenFind={() => setFindOpen(true)}
          onToggleInspector={() => setInspectorOpen((prev) => !prev)}
          onZoomIn={() => control('zoomIn')}
          onZoomOut={() => control('zoomOut')}
          onZoomReset={() => control('zoomReset')}
          onOpenExternal={() => {
            const currentUrl = view?.displayUrl || addressInput;
            if (currentUrl) {
              openExternalLink(currentUrl);
            }
          }}
          onClearSession={() => void handleClearSession()}
        />
      </div>

      {/* Transient status feedback banner */}
      {actionNotice && (
        <div className="browser-capture-feedback" role="status" data-testid="browser-action-notice">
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
          {phase === 'ready' && !hasNavError && freezeFrameSrc && (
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
        onClear={(tab) => {
          if (tab === 'console') setConsoleEntries([]);
          else if (tab === 'network') setNetworkEntries([]);
          else if (view?.surfaceId) {
            const sid = view.surfaceId;
            setAgentStepsBySurface((prev) => ({ ...prev, [sid]: [] }));
          }
        }}
        onClose={() => setInspectorOpen(false)}
      />
    </div>
  );
};
