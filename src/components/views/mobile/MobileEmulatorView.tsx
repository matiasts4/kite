import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import {
  runMobileEmulatorAction,
  type MobileOrientation,
} from '../../../lib/ipc/mobileEmulator';
import {
  getAndroidCostMetrics,
  getAndroidQaState,
  resumeAndroidQa,
  takeoverAndroidQa,
  type AndroidQaSessionSnapshot,
  type AndroidQaStateResponse,
} from '../../../lib/ipc/androidQa';
import { openSettingsTab } from '../../../lib/settingsNav';
import type { BrowserCostSummaryView } from '../../../types';
import { BrowserCostStrip } from '../browser/BrowserCostStrip';
import { MobileDeviceFrame } from './MobileDeviceFrame';
import { MobileToolbar } from './MobileToolbar';
import {
  connectMobileDevice,
  disconnectMobileStream,
  markMobileStreamLost,
  powerOffMobileDevice,
  refreshMobileEnvironment,
  setSelectedMobileDevice,
  showMobileNotice,
  toggleMobileFrameMode,
  useMobileSessionStore,
} from './mobileSessionStore';
import { useMobileVideoStream } from './useMobileVideoStream';
import './mobile-emulator.css';

export const ATTACH_MOBILE_SCREENSHOT_EVENT = 'kite:attach-browser-screenshot';

export interface MobileEmulatorViewProps {
  workspaceId?: string | null;
  surfaceRole?: 'right-dock' | 'workbench' | 'bottom-drawer';
  isActive?: boolean;
  isOccluded?: boolean;
  requestedDevice?: string | null;
}

const ORIENTATION_CYCLE: readonly MobileOrientation[] = [
  'portrait',
  'landscape_left',
  'portrait_upside_down',
  'landscape_right',
];

export const MobileEmulatorView: React.FC<MobileEmulatorViewProps> = ({
  surfaceRole = 'right-dock',
  isActive = true,
  isOccluded = false,
  requestedDevice = null,
}) => {
  const store = useMobileSessionStore();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const autoAttachedRef = useRef(false);
  const orientationIdxRef = useRef(0);

  const [urlBarOpen, setUrlBarOpen] = useState(false);
  const [urlInput, setUrlInput] = useState('https://');
  const [dragActive, setDragActive] = useState(false);
  const [qaSessions, setQaSessions] = useState<AndroidQaSessionSnapshot[]>([]);
  const [qaBusy, setQaBusy] = useState(false);
  const [costSummary, setCostSummary] = useState<BrowserCostSummaryView | null>(null);
  const [costOpen, setCostOpen] = useState(false);

  const streamActive = Boolean(isActive && !isOccluded && store.activeSession);

  const handleStreamClosed = useCallback((reason: string) => {
    markMobileStreamLost(reason);
  }, []);

  const handleDeviceClipboard = useCallback((text: string) => {
    const preview = text.length > 36 ? `${text.slice(0, 36)}…` : text;
    showMobileNotice(`Copied from device: "${preview}"`, 2200);
  }, []);

  const initialStreamSize = useMemo(
    () =>
      store.activeSession && store.activeSession.width > 0 && store.activeSession.height > 0
        ? { width: store.activeSession.width, height: store.activeSession.height }
        : null,
    [store.activeSession?.width, store.activeSession?.height]
  );

  const video = useMobileVideoStream({
    wsUrl: store.activeSession?.wsUrl ?? null,
    streamKey: store.activeSession?.streamKey ?? null,
    enabled: streamActive,
    initialSize: initialStreamSize,
    onStreamClosed: handleStreamClosed,
    onDeviceClipboard: handleDeviceClipboard,
  });

  // Load Android SDK availability + device list on mount.
  useEffect(() => {
    let cancelled = false;
    void refreshMobileEnvironment().then((next) => {
      if (cancelled || autoAttachedRef.current || !isActive || isOccluded) return;
      if (next.activeSession || next.connecting) return;
      if (requestedDevice) {
        autoAttachedRef.current = true;
        void connectMobileDevice(requestedDevice);
        return;
      }
      if (next.settings.openingMode === 'ask') return;
      const online = next.devices.find((d) => d.state === 'online');
      if (online) {
        autoAttachedRef.current = true;
        void connectMobileDevice(online.id);
      } else if (
        next.settings.openingMode === 'specific' &&
        next.settings.defaultDeviceId &&
        next.devices.some((d) => d.id === next.settings.defaultDeviceId && d.isAvailable)
      ) {
        autoAttachedRef.current = true;
        void connectMobileDevice(next.settings.defaultDeviceId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isActive, isOccluded, requestedDevice]);

  // Subscribe to Kite's agentic Android QA session state & cost telemetry.
  useEffect(() => {
    if (!isTauriEnvironment()) return undefined;
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    const applyQa = (payload: Partial<AndroidQaStateResponse> | null | undefined) => {
      if (cancelled || !payload) return;
      const list = Array.isArray(payload.sessions) ? payload.sessions : [];
      setQaSessions(list);
      const pausedCount =
        typeof payload.pausedCount === 'number'
          ? payload.pausedCount
          : list.filter((s) => s.pausedForAuth).length;
      const activeCount =
        typeof payload.activeCount === 'number'
          ? payload.activeCount
          : list.filter((s) => s.agentActive && !s.takeoverRequested && !s.pausedForAuth).length;
      window.dispatchEvent(
        new CustomEvent('kite:android-attention-count', {
          detail: { activeCount, pausedCount },
        })
      );
    };

    void getAndroidQaState()
      .then(applyQa)
      .catch(() => {});
    void getAndroidCostMetrics({ limit: 10 })
      .then((m) => {
        if (!cancelled && m && m.ok !== false && m.lifetime) setCostSummary(m);
      })
      .catch(() => {});

    void listen<AndroidQaStateResponse>('android:session-updated', (ev) => {
      applyQa(ev.payload);
      void getAndroidCostMetrics({ limit: 10 })
        .then((m) => {
          if (!cancelled && m && m.ok !== false && m.lifetime) setCostSummary(m);
        })
        .catch(() => {});
    })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Native Tauri drag-and-drop for `.apk` installation and media pushing.
  useEffect(() => {
    if (!isTauriEnvironment()) return undefined;
    let cancelled = false;
    let unlistenDrop: (() => void) | null = null;
    let unlistenEnter: (() => void) | null = null;
    let unlistenLeave: (() => void) | null = null;

    const pointInsidePanel = (pos?: { x: number; y: number }): boolean => {
      const el = rootRef.current;
      if (!el || !isActive || isOccluded) return false;
      if (!pos) return true;
      const rect = el.getBoundingClientRect();
      return (
        pos.x >= rect.left &&
        pos.x <= rect.right &&
        pos.y >= rect.top &&
        pos.y <= rect.bottom
      );
    };

    void listen<{ paths?: string[]; position?: { x: number; y: number } }>(
      'tauri://drag-enter',
      (ev) => {
        if (!cancelled && store.activeSession && pointInsidePanel(ev.payload?.position)) {
          setDragActive(true);
        }
      }
    ).then((stop) => {
      if (cancelled) stop();
      else unlistenEnter = stop;
    });

    void listen('tauri://drag-leave', () => {
      if (!cancelled) setDragActive(false);
    }).then((stop) => {
      if (cancelled) stop();
      else unlistenLeave = stop;
    });

    void listen<{ paths?: string[]; position?: { x: number; y: number } }>(
      'tauri://drag-drop',
      (ev) => {
        if (cancelled) return;
        setDragActive(false);
        const serial = store.activeSession?.serial;
        const paths = ev.payload?.paths;
        if (!serial || !Array.isArray(paths) || paths.length === 0) return;
        if (!pointInsidePanel(ev.payload?.position)) return;
        void (async () => {
          for (const filePath of paths) {
            showMobileNotice(`Transferring ${filePath.split(/[\\/]/).pop() ?? 'file'}…`, 10_000);
            try {
              const res = await runMobileEmulatorAction(serial, 'install_apk', {
                path: filePath,
                reinstall: true,
              });
              showMobileNotice(res.message || 'Transfer completed');
            } catch (err) {
              showMobileNotice(
                err instanceof Error ? err.message : `Failed transferring ${filePath}`,
                5000
              );
            }
          }
        })();
      }
    ).then((stop) => {
      if (cancelled) stop();
      else unlistenDrop = stop;
    });

    return () => {
      cancelled = true;
      unlistenDrop?.();
      unlistenEnter?.();
      unlistenLeave?.();
    };
  }, [isActive, isOccluded, store.activeSession]);

  const activeSerial = store.activeSession?.serial ?? null;

  const handleSelectDevice = useCallback((deviceId: string) => {
    setSelectedMobileDevice(deviceId);
    if (deviceId) {
      void connectMobileDevice(deviceId);
    }
  }, []);

  const handleButton = useCallback(
    (name: string) => {
      if (!activeSerial) return;
      void runMobileEmulatorAction(activeSerial, 'button', { name }).catch((err) => {
        showMobileNotice(err instanceof Error ? err.message : String(err), 4000);
      });
    },
    [activeSerial]
  );

  const handleRotate = useCallback(() => {
    if (!activeSerial) return;
    orientationIdxRef.current = (orientationIdxRef.current + 1) % ORIENTATION_CYCLE.length;
    const orientation = ORIENTATION_CYCLE[orientationIdxRef.current];
    void runMobileEmulatorAction(activeSerial, 'rotate', { orientation })
      .then(() => showMobileNotice(`Rotated (${orientation.replace(/_/g, ' ')})`, 1800))
      .catch((err) => showMobileNotice(err instanceof Error ? err.message : String(err), 4000));
  }, [activeSerial]);

  const handleScreenshot = useCallback(() => {
    if (!activeSerial) return;
    showMobileNotice('Capturing screenshot…', 4000);
    void runMobileEmulatorAction(activeSerial, 'screenshot')
      .then((res) => {
        if (res.dataBase64) {
          window.dispatchEvent(
            new CustomEvent(ATTACH_MOBILE_SCREENSHOT_EVENT, {
              detail: {
                dataBase64: res.dataBase64,
                mimeType: 'image/png',
                fileName: `mobile-${activeSerial}.png`,
                url: `android://${activeSerial}`,
              },
            })
          );
          showMobileNotice('Screenshot attached to composer');
        } else {
          showMobileNotice(res.message || 'Screenshot saved');
        }
      })
      .catch((err) => showMobileNotice(err instanceof Error ? err.message : String(err), 4000));
  }, [activeSerial]);

  const handleOpenUrlSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      if (!activeSerial || !urlInput.trim()) return;
      void runMobileEmulatorAction(activeSerial, 'open_url', { url: urlInput.trim() })
        .then((res) => {
          setUrlBarOpen(false);
          showMobileNotice(res.message || 'Opened URL on device');
        })
        .catch((err) => showMobileNotice(err instanceof Error ? err.message : String(err), 4000));
    },
    [activeSerial, urlInput]
  );

  const handleShake = useCallback(() => {
    if (!activeSerial) return;
    void runMobileEmulatorAction(activeSerial, 'shake')
      .then((res) => showMobileNotice(res.message || 'Shake sent', 1800))
      .catch((err) => showMobileNotice(err instanceof Error ? err.message : String(err), 4000));
  }, [activeSerial]);

  const handleToggleSoftKeyboard = useCallback(() => {
    if (!activeSerial) return;
    void runMobileEmulatorAction(activeSerial, 'toggle_soft_keyboard')
      .then((res) => showMobileNotice(res.message || 'Toggled soft keyboard', 2200))
      .catch((err) => showMobileNotice(err instanceof Error ? err.message : String(err), 4000));
  }, [activeSerial]);

  const activeQa = useMemo(() => {
    if (qaSessions.length === 0) return null;
    if (activeSerial) {
      return qaSessions.find((s) => s.deviceSerial === activeSerial) ?? qaSessions[0];
    }
    return qaSessions[0];
  }, [activeSerial, qaSessions]);

  const handleTakeover = useCallback(async () => {
    if (qaBusy) return;
    setQaBusy(true);
    try {
      const res = await takeoverAndroidQa(activeQa?.deviceSerial ?? activeSerial);
      if (Array.isArray(res?.sessions)) setQaSessions(res.sessions);
    } finally {
      setQaBusy(false);
    }
  }, [activeQa?.deviceSerial, activeSerial, qaBusy]);

  const handleResume = useCallback(async () => {
    if (qaBusy) return;
    setQaBusy(true);
    try {
      const res = await resumeAndroidQa(activeQa?.deviceSerial ?? activeSerial);
      if (Array.isArray(res?.sessions)) setQaSessions(res.sessions);
    } finally {
      setQaBusy(false);
    }
  }, [activeQa?.deviceSerial, activeSerial, qaBusy]);

  const visibleError = store.error ?? store.streamLostReason ?? video.error;
  const displayName = store.activeSession?.displayName ?? store.selectedDeviceId ?? 'Android';

  return (
    <div
      ref={rootRef}
      className="mobile-emulator"
      data-testid="mobile-emulator-view"
      data-surface-role={surfaceRole}
    >
      <MobileToolbar
        devices={store.devices}
        selectedDeviceId={store.selectedDeviceId}
        activeSerial={activeSerial}
        isLive={Boolean(store.activeSession)}
        connecting={store.connecting}
        refreshing={store.refreshing}
        fps={video.stats.fps}
        frameMode={store.settings.frameMode}
        onSelectDevice={handleSelectDevice}
        onRefreshDevices={() => void refreshMobileEnvironment()}
        onConnect={() => void connectMobileDevice()}
        onDisconnect={() => void disconnectMobileStream()}
        onPowerOff={() => void powerOffMobileDevice()}
        onButton={handleButton}
        onRotate={handleRotate}
        onToggleFrameMode={() => void toggleMobileFrameMode()}
        onScreenshot={handleScreenshot}
        onOpenUrlToggle={() => setUrlBarOpen((prev) => !prev)}
        onShake={handleShake}
        onToggleSoftKeyboard={handleToggleSoftKeyboard}
        onOpenSettings={() => openSettingsTab('mobile-emulator')}
      />

      {urlBarOpen ? (
        <form
          className="mobile-emulator__url-bar"
          onSubmit={handleOpenUrlSubmit}
          data-testid="mobile-emulator-url-form"
        >
          <input
            type="text"
            className="mobile-emulator__url-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://example.com or myapp://route"
            aria-label="URL or deep link to open on device"
            autoFocus
          />
          <button type="submit" className="mobile-emulator__connect-btn">
            Open
          </button>
          <button
            type="button"
            className="mobile-emulator__icon-btn"
            onClick={() => setUrlBarOpen(false)}
          >
            Cancel
          </button>
        </form>
      ) : null}

      {store.availability && !store.availability.adbFound ? (
        <div className="mobile-emulator__banner mobile-emulator__banner--warn" role="status">
          <span className="mobile-emulator__banner-text">
            {store.availability.message ||
              'Android SDK not detected. Install Android Studio / platform-tools and set ANDROID_HOME.'}
          </span>
        </div>
      ) : null}

      {activeQa && (activeQa.pausedForAuth || activeQa.agentActive || activeQa.takeoverRequested) ? (
        <div
          className={`mobile-emulator__banner ${
            activeQa.pausedForAuth
              ? 'mobile-emulator__banner--warn'
              : 'mobile-emulator__banner--info'
          }`}
          data-testid="mobile-emulator-qa-banner"
        >
          <span className="mobile-emulator__banner-text">
            {activeQa.pausedForAuth
              ? `Agent paused on sensitive screen (${activeQa.sensitiveKind || 'auth'}). Complete manually, then resume.`
              : activeQa.takeoverRequested
                ? 'Manual control active — agent paused.'
                : `Agent controlling ${activeQa.package || activeQa.deviceSerial}${
                    activeQa.activeAction ? ` (${activeQa.activeAction})` : ''
                  }`}
          </span>
          <div className="mobile-emulator__actions">
            {costSummary ? (
              <button
                type="button"
                className="mobile-emulator__icon-btn"
                onClick={() => setCostOpen((v) => !v)}
              >
                QA Cost
              </button>
            ) : null}
            {activeQa.pausedForAuth || activeQa.takeoverRequested ? (
              <button
                type="button"
                className="mobile-emulator__connect-btn"
                disabled={qaBusy}
                onClick={() => void handleResume()}
              >
                Resume Agent
              </button>
            ) : (
              <button
                type="button"
                className="mobile-emulator__icon-btn mobile-emulator__icon-btn--active"
                disabled={qaBusy}
                onClick={() => void handleTakeover()}
              >
                Take Over
              </button>
            )}
          </div>
        </div>
      ) : null}

      {costOpen && costSummary ? (
        <BrowserCostStrip summary={costSummary} visible={costOpen} />
      ) : null}

      {visibleError ? (
        <div
          className="mobile-emulator__banner mobile-emulator__banner--error"
          role="alert"
          data-testid="mobile-emulator-error"
        >
          <span className="mobile-emulator__banner-text">{visibleError}</span>
          <button
            type="button"
            className="mobile-emulator__icon-btn mobile-emulator__icon-btn--active"
            onClick={() => void connectMobileDevice()}
          >
            Reconnect
          </button>
        </div>
      ) : null}

      {store.lastActionNotice && !visibleError ? (
        <div
          className="mobile-emulator__banner mobile-emulator__banner--info"
          role="status"
          data-testid="mobile-emulator-notice"
        >
          <span className="mobile-emulator__banner-text">{store.lastActionNotice}</span>
        </div>
      ) : null}

      <MobileDeviceFrame
        canvasRef={video.canvasRef}
        deviceName={displayName}
        frameMode={store.settings.frameMode}
        streamSize={video.streamSize}
        isLive={Boolean(store.activeSession)}
        loading={store.connecting}
        framesDecoded={video.stats.framesDecoded}
        fps={video.stats.fps}
        streamError={store.streamLostReason ?? video.error}
        dragActive={dragActive}
        onSendTouch={video.sendTouch}
        onSendKeycode={video.sendKeycode}
        onSendText={video.sendText}
        onRetryConnect={() => void connectMobileDevice()}
      />
    </div>
  );
};
