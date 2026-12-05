import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserSurfaceView } from '../../types';
import type { BrowserControlAction, DiscoveredBrowserServer } from '../../lib/ipc';
import {
  captureBrowserSurfaceScreenshot,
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
  EarthIcon,
  ExternalLinkIcon,
  HandIcon,
  LockKeyholeIcon,
  MonitorIcon,
  PlayIcon,
  QuoteIcon,
  RotateCcwIcon,
  RotateCwIcon,
  ServerIcon,
  ShieldAlertIcon,
  SmartphoneIcon,
  SquareMousePointerIcon,
  TabletIcon,
  TriangleAlertIcon,
  WifiOffIcon,
} from './browser/browserIcons';
import {
  BROWSER_ADDRESS_MAX_LENGTH,
  browserAddressLabel,
} from './browser/browserAddress';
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
import { useBrowserApprovalsAndCost } from './browser/useBrowserApprovalsAndCost';
import { useIsBrowserOccluded } from '../../lib/browserOcclusion';
import './browser.css';
import './browser/browser-v2.css';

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
  const anchorRef = useRef<HTMLDivElement>(null);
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
      flashNotice('Could not scan local dev servers.');
    } finally {
      setDiscoveringServers(false);
    }
  }, [flashNotice]);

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
  useEffect(() => {
    const element = anchorRef.current;
    if (!element) return;

    let rafId: number | null = null;
    const update = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        session.refreshPresentation();
      });
    };

    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [session]);

  // Mirror the live surface address into the bar, unless the user is editing it.
  useEffect(() => {
    if (!isEditingAddress) setAddressInput(view?.displayUrl ?? '');
  }, [view?.displayUrl, isEditingAddress]);

  // Autofocus the address input when entering edit mode.
  useEffect(() => {
    if (isEditingAddress) {
      const input = document.querySelector<HTMLInputElement>('#browser-toolbar-address-app-browser');
      input?.focus();
      input?.select();
    }
  }, [isEditingAddress]);

  const anchorRect = anchorRef.current ? anchorRef.current.getBoundingClientRect() : null;
  const deviceDim = getDeviceDimensions(viewport);
  const localFittedBounds =
    anchorRect && deviceDim
      ? fitDeviceBounds({ x: 0, y: 0, width: anchorRect.width, height: anchorRect.height }, viewport)
      : null;
  const showDevicePreview = deviceDim !== null && view !== null && phase === 'ready';

  const currentSecurity = view?.transportSecurity ?? (addressInput ? transportOf(addressInput) : null);
  const isAgentControlled = Boolean(
    view && view.ownerKind === 'agent' && !view.takeoverRequested && !view.pausedForAuth
  );
  const hasCostData = Boolean(costSummary && costSummary.session.actionCount > 0);
  const costToggleTitle = hasCostData
    ? `Browser telemetry: $${costSummary!.session.actualUsd.toFixed(4)} (${Math.round(costSummary!.session.costReductionPct)}% saved) — click to ${costStripVisible ? 'hide' : 'show'}`
    : 'Show browser token & USD savings';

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
      flashNotice('Agent paused — you have manual control.');
    } catch (err) {
      console.warn('[BrowserView] Failed to take over browser tab:', err);
      flashNotice('Could not take over browser tab.');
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
      flashNotice('Agent control resumed.');
    } catch (err) {
      console.warn('[BrowserView] Failed to resume agent control:', err);
      flashNotice('Could not resume agent control.');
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
        flashNotice(result.error || 'Screenshot capture returned no image.');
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
      flashNotice('Screenshot attached to active thread.');
    } catch (err) {
      console.warn('[BrowserView] Failed to capture browser screenshot:', err);
      flashNotice('Failed to capture browser screenshot.');
    } finally {
      setCapturingScreenshot(false);
    }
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
    onFlashNotice: flashNotice,
  });

  const zoomFactor = view?.zoomFactor ?? 1;
  const showZoomPill = Boolean(view && Math.abs(zoomFactor - 1) > 0.01);

  return (
    <div
      className="browser-pane-host"
      data-testid="app-browser-pane"
      onMouseLeave={onMouseLeavePane}
      onKeyDown={onPaneKeyDown}
    >
      {/* Multi-tab strip showing user tabs and parallel agent tabs */}
      <BrowserTabBar
        surfaces={surfaces}
        activeSurfaceId={view?.surfaceId ?? null}
        onSelectTab={handleSelectTab}
        onCloseTab={(surface) => void handleCloseTab(surface)}
        onNewTab={handleNewTab}
      />

      {/* Browser Controls Toolbar */}
      <div
        aria-label="Browser controls"
        className="app-browser-toolbar"
        data-tooltip-placement="above"
        role="toolbar"
      >
        {/* Navigation buttons: Back & Forward */}
        <span className="browser-pane-nav">
          <button
            aria-label="Back"
            disabled={!view?.canGoBack || busy}
            onClick={() => control('back')}
            title="Back"
            type="button"
          >
            <ArrowLeftIcon size={12} />
          </button>
          <button
            aria-label="Forward"
            disabled={!view?.canGoForward || busy}
            onClick={() => control('forward')}
            title="Forward"
            type="button"
          >
            <ArrowRightIcon size={12} />
          </button>
        </span>

        {/* URL Address Bar with SSL Lock badge and Reload button */}
        <div className={`browser-pane-address${isEditingAddress ? ' browser-pane-address--editing' : ''}`}>
          {currentSecurity === 'secure' ? (
            <span
              aria-label="Secure connection"
              className="browser-pane-security browser-pane-security--secure"
              role="img"
              title="Secure connection"
            >
              <LockKeyholeIcon size={11} />
            </span>
          ) : currentSecurity === 'local' ? (
            <span
              aria-label="Local connection"
              className="browser-pane-security browser-pane-security--local"
              role="img"
              title="Local connection"
            >
              <EarthIcon size={11} />
            </span>
          ) : currentSecurity === 'insecure' ? (
            <span
              aria-label="Not secure"
              className="browser-pane-security browser-pane-security--insecure"
              role="img"
              title="Not secure — HTTP outside loopback"
            >
              <TriangleAlertIcon size={11} />
              <span aria-hidden="true">Not secure</span>
            </span>
          ) : (
            <span className="browser-pane-security">
              <EarthIcon size={11} />
            </span>
          )}

          {isEditingAddress ? (
            <input
              aria-label="Address"
              id="browser-toolbar-address-app-browser"
              maxLength={BROWSER_ADDRESS_MAX_LENGTH}
              onChange={(e) => setAddressInput(e.target.value)}
              onBlur={() => {
                setIsEditingAddress(false);
                setAddressInput(view?.displayUrl || '');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  openAddress(addressInput);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setIsEditingAddress(false);
                  setAddressInput(view?.displayUrl || '');
                }
              }}
              placeholder="Address or search"
              spellCheck={false}
              value={addressInput}
            />
          ) : (
            <button
              aria-label="Address"
              className="browser-pane-address__label"
              onClick={() => {
                setIsEditingAddress(true);
                setAddressInput(view?.displayUrl || '');
              }}
              title={view?.displayUrl || 'Click to enter an address'}
              type="button"
            >
              {view ? browserAddressLabel(view.displayUrl) : 'Address or search'}
            </button>
          )}

          <button
            aria-label={view?.loading ? 'Page is loading' : 'Reload page'}
            disabled={!view || busy || view.loading}
            onClick={() => control('reload')}
            title={view?.loading ? 'Page is loading' : 'Reload'}
            type="button"
          >
            <RotateCcwIcon size={12} className={view?.loading ? 'browser-pane-address__loading' : ''} />
          </button>
          <span aria-live="polite" className="sr-only">
            {error ?? (view?.loading ? 'Page loading' : '')}
          </span>
        </div>

        {/* Local Dev Servers quick-picker */}
        <button
          aria-label="Local dev servers"
          aria-expanded={serversOpen}
          className="browser-toolbar-action"
          data-testid="browser-local-servers-btn"
          onClick={() => {
            const next = !serversOpen;
            setServersOpen(next);
            if (next) void refreshLocalServers();
          }}
          title="Local dev servers"
          type="button"
        >
          <ServerIcon size={12} />
        </button>

        {/* Capture Screenshot to Active Thread */}
        <button
          aria-label="Capture screenshot to thread"
          className="browser-toolbar-action"
          data-testid="browser-capture-screenshot-btn"
          disabled={!view || busy || capturingScreenshot}
          onClick={() => void handleCaptureScreenshot()}
          title="Capture screenshot to active thread"
          type="button"
        >
          <CameraIcon size={12} />
        </button>

        {/* Toggle Browser Cost Telemetry Strip */}
        <button
          aria-label="Toggle browser cost metrics"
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
            aria-label="Stop agent control"
            className="browser-toolbar-action browser-toolbar-action--stop"
            data-testid="browser-takeover-btn"
            disabled={actionBusy}
            onClick={() => void handleTakeover()}
            title="Stop agent control and take over manually"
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
            title={view.pauseReason || 'Resume agent control'}
          >
            {view.pausedForAuth ? <ShieldAlertIcon size={12} /> : <PlayIcon size={12} />}
            <span>{view.pausedForAuth ? 'Resume (Auth)' : 'Resume'}</span>
          </button>
        )}
        {view?.emulatedViewport && (
          <button
            type="button"
            className="browser-toolbar-pill"
            data-testid="browser-emulated-viewport-btn"
            disabled={busy}
            onClick={() => control('resetViewport')}
            title={`Agent emulated viewport (${view.emulatedViewport.width}×${view.emulatedViewport.height}) — click to fit pane`}
          >
            <span>
              {view.emulatedViewport.width}×{view.emulatedViewport.height}
            </span>
          </button>
        )}

        {/* Toggle Element Picker (Select Element -> Chat) */}
        <button
          aria-label="Select element"
          aria-pressed={designMode}
          className="browser-design-mode"
          data-testid="browser-element-picker-btn"
          data-variant="toolbar"
          disabled={!view || busy}
          onClick={() => void session.setDesignMode(!designMode)}
          title={designMode ? 'Stop selecting elements (Esc)' : 'Select element — attach to active chat'}
          type="button"
        >
          <SquareMousePointerIcon size={12} />
        </button>

        {/* Quote Selected Text to Active Thread */}
        <button
          aria-label="Quote selected text to chat"
          className="browser-toolbar-action"
          data-testid="browser-quote-selection-btn"
          disabled={!view || busy}
          onClick={() => control('quoteSelection')}
          title="Quote selected text to active chat (Ctrl+Shift+L)"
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
            title="Reset page zoom to 100% (Ctrl+0)"
          >
            <span>{Math.round(zoomFactor * 100)}%</span>
          </button>
        )}

        {/* Open Page DevTools */}
        <button
          aria-label="Open DevTools"
          className="browser-toolbar-action"
          data-testid="browser-devtools-btn"
          disabled={!view || busy}
          onClick={() => control('openDevTools')}
          title="Open DevTools (F12)"
          type="button"
        >
          <CodeIcon size={12} />
        </button>

        {/* Open in external browser */}
        <button
          aria-label="Open in external browser"
          className="browser-external-open"
          data-variant="toolbar"
          disabled={!view?.displayUrl && !addressInput}
          onClick={() => {
            const currentUrl = view?.displayUrl || addressInput;
            if (currentUrl) {
              openExternalLink(currentUrl);
            }
          }}
          title="Open in external browser"
          type="button"
        >
          <ExternalLinkIcon size={12} />
        </button>

        {/* Device Viewport Toolbar (Responsive preview: Desktop, Phone, Tablet, Rotate) */}
        <fieldset className="browser-device-toolbar" aria-label="Responsive preview">
          <button
            aria-label="Desktop preview"
            aria-pressed={viewport.mode === 'desktop'}
            onClick={() => {
              session.setViewport({ mode: 'desktop', landscape: false });
              if (view?.emulatedViewport) {
                control('resetViewport');
              }
            }}
            title="Desktop viewport"
            type="button"
          >
            <MonitorIcon size={12} />
            <span>Desktop</span>
          </button>
          <button
            aria-label="Phone preview"
            aria-pressed={viewport.mode === 'phone'}
            onClick={() => session.setViewport({ mode: 'phone', landscape: viewport.landscape })}
            title="Phone viewport"
            type="button"
          >
            <SmartphoneIcon size={12} />
            <span>Phone</span>
          </button>
          <button
            aria-label="Tablet preview"
            aria-pressed={viewport.mode === 'tablet'}
            onClick={() => session.setViewport({ mode: 'tablet', landscape: viewport.landscape })}
            title="Tablet viewport"
            type="button"
          >
            <TabletIcon size={12} />
            <span>Tablet</span>
          </button>
          <button
            aria-label="Rotate preview"
            disabled={viewport.mode === 'desktop'}
            onClick={() => session.setViewport({ mode: viewport.mode, landscape: !viewport.landscape })}
            title={viewport.landscape ? 'Rotate to portrait' : 'Rotate to landscape'}
            type="button"
          >
            <RotateCwIcon size={12} />
          </button>
        </fieldset>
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
                    {' '}— CSS viewport preview. Touch and device hardware are unchanged.
                  </span>
                </p>
              </>
            )}
            {showDevicePreview && localFittedBounds === null && (
              <p className="browser-device-space" role="status">
                Enlarge this pane to fit the preview.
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
              <strong>Preparing the browser…</strong>
              <p>The page is opening in an isolated browser surface.</p>
            </div>
          )}

          {/* Error Loading Screen */}
          {phase === 'error' && (
            <div className="browser-preview-state browser-preview-state--error" role="alert">
              <WifiOffIcon size={30} />
              <strong>
                {isTauriEnvironment() ? "Couldn't load this page" : 'Desktop Browser Surface'}
              </strong>
              <p>
                {error ||
                  (isTauriEnvironment()
                    ? 'The isolated browser surface is unavailable.'
                    : 'Native WebView2 child surfaces require running in the desktop Tauri window (npm run tauri dev).')}
              </p>
              <button
                type="button"
                className="secondary-button browser-preview-state__action"
                onClick={() => session.reset()}
              >
                Back to start
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
