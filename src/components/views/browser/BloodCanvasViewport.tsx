import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import * as ipc from '../../../lib/ipc';
import type { BloodBrowserFrameDto, BloodBrowserInputPayload } from '../../../lib/ipc';
import './blood-viewport.css';

export interface BloodCanvasViewportProps {
  surfaceId: string;
  url: string;
  onOpenInWebView2?: (url: string) => void;
}

const HOVER_THROTTLE_MS = 33;
const RESIZE_DEBOUNCE_MS = 60;

function readClampedDpr(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.round(Math.min(2, Math.max(1, raw)) * 100) / 100;
}

function modifierMask(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

function buttonName(button: number): 'left' | 'middle' | 'right' {
  if (button === 2) return 'right';
  if (button === 1) return 'middle';
  return 'left';
}

function readOptionalFn<T>(name: string): T | null {
  try {
    const fn = (ipc as Record<string, unknown>)[name];
    return typeof fn === 'function' ? (fn as T) : null;
  } catch {
    return null;
  }
}

function base64ToBlob(b64: string, mimeType: string): Blob {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

interface PendingWheelState {
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  modifiers: number;
}

/**
 * Interactive HiDPI viewport for Blood Browser tabs.
 * Consumes push-driven `Page.startScreencast` JPEG frames onto an atomic `<canvas>`
 * (with `<img>` fallback in jsdom), coalesces wheel bursts per animation frame,
 * forwards throttled hover moves, and syncs host `devicePixelRatio` cleanly.
 */
export const BloodCanvasViewport: React.FC<BloodCanvasViewportProps> = ({
  surfaceId,
  url,
  onOpenInWebView2,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [frame, setFrame] = useState<BloodBrowserFrameDto | null>(null);
  const [hasCanvasFrame, setHasCanvasFrame] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number; dpr: number } | null>(null);
  const frameLogicalSizeRef = useRef<{ width: number; height: number } | null>(null);
  const decodeSeqRef = useRef(0);
  const wheelAccumRef = useRef<PendingWheelState | null>(null);
  const wheelRafRef = useRef<number | null>(null);
  const lastHoverAtRef = useRef(0);

  const supportsBitmapCanvas =
    typeof createImageBitmap === 'function' && typeof atob === 'function';

  const applyIncomingFrame = useCallback(
    (next: BloodBrowserFrameDto) => {
      if (!next?.dataBase64) return;
      if (next.width && next.height) {
        frameLogicalSizeRef.current = { width: next.width, height: next.height };
      }
      if (next.streamed) setStreaming(true);
      setError(null);

      if (!supportsBitmapCanvas) {
        setFrame(next);
        return;
      }

      const seq = ++decodeSeqRef.current;
      const blob = base64ToBlob(next.dataBase64, next.mimeType || 'image/jpeg');
      void createImageBitmap(blob)
        .then((bitmap) => {
          if (seq !== decodeSeqRef.current) {
            bitmap.close();
            return;
          }
          const canvas = canvasRef.current;
          if (!canvas) {
            bitmap.close();
            return;
          }
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
          }
          const ctx = canvas.getContext('2d', { alpha: false });
          if (ctx) {
            ctx.drawImage(bitmap, 0, 0);
            setHasCanvasFrame(true);
          }
          bitmap.close();
        })
        .catch(() => {
          if (seq === decodeSeqRef.current) {
            setFrame(next);
          }
        });
    },
    [supportsBitmapCanvas]
  );

  const sendInput = useCallback(
    (payload: BloodBrowserInputPayload) => {
      const dispatchFn = readOptionalFn<
        (sid: string, input: BloodBrowserInputPayload) => Promise<BloodBrowserFrameDto>
      >('dispatchBloodBrowserInput');
      if (!dispatchFn) return Promise.resolve();
      return dispatchFn(surfaceId, payload)
        .then((next) => {
          if (next?.dataBase64) {
            applyIncomingFrame(next);
          }
        })
        .catch((err) => {
          setError(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
        });
    },
    [surfaceId, applyIncomingFrame]
  );

  // Start on-demand screencast + crisp lossless PNG on watch, and stop screencast on unmount.
  useEffect(() => {
    let active = true;
    const rect = containerRef.current?.getBoundingClientRect();
    const watchWidth = rect && rect.width >= 80 ? Math.max(320, Math.round(rect.width)) : undefined;
    const watchHeight = rect && rect.height >= 80 ? Math.max(240, Math.round(rect.height)) : undefined;
    const watchDpr = readClampedDpr();
    if (watchWidth && watchHeight) {
      lastSizeRef.current = { width: watchWidth, height: watchHeight, dpr: watchDpr };
    }
    const dispatchFn = readOptionalFn<
      (sid: string, input: BloodBrowserInputPayload) => Promise<BloodBrowserFrameDto>
    >('dispatchBloodBrowserInput');
    if (dispatchFn) {
      void dispatchFn(surfaceId, {
        kind: 'watch',
        ...(watchWidth && watchHeight ? { width: watchWidth, height: watchHeight } : {}),
        deviceScaleFactor: watchDpr,
      })
        .then((res) => {
          if (active && res?.dataBase64) {
            applyIncomingFrame(res);
          }
        })
        .catch(() => {
          const captureFn = readOptionalFn<
            (sid: string, fmt?: 'png' | 'jpeg', quality?: number) => Promise<BloodBrowserFrameDto>
          >('captureBloodBrowserFrame');
          if (captureFn) {
            void captureFn(surfaceId, 'png', 100)
              .then((res) => {
                if (active && res?.dataBase64) applyIncomingFrame(res);
              })
              .catch(() => undefined);
          }
        });
    } else {
      const captureFn = readOptionalFn<
        (sid: string, fmt?: 'png' | 'jpeg', quality?: number) => Promise<BloodBrowserFrameDto>
      >('captureBloodBrowserFrame');
      if (captureFn) {
        void captureFn(surfaceId, 'png', 100)
          .then((res) => {
            if (active && res?.dataBase64) applyIncomingFrame(res);
          })
          .catch(() => undefined);
      }
    }

    let unlisten: (() => void) | null = null;
    void Promise.resolve()
      .then(() =>
        listen<BloodBrowserFrameDto>('browser:blood-frame', (event) => {
          if (active && event.payload?.surfaceId === surfaceId && event.payload.dataBase64) {
            applyIncomingFrame(event.payload);
          }
        })
      )
      .then((fn) => {
        if (!active) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* Non-Tauri jsdom test environments */
      });

    return () => {
      active = false;
      unlisten?.();
      if (dispatchFn) {
        void dispatchFn(surfaceId, { kind: 'unwatch' }).catch(() => undefined);
      }
    };
  }, [surfaceId, url, applyIncomingFrame]);

  // Cleanup any pending coalesced wheel rAF on unmount.
  useEffect(() => {
    return () => {
      if (wheelRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(wheelRafRef.current);
        wheelRafRef.current = null;
      }
      wheelAccumRef.current = null;
    };
  }, []);

  // Fluid CSS-driven ResizeObserver -> HiDPI Blood CDP viewport & screencast sync.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const scheduleResize = (rawW: number, rawH: number) => {
      const width = Math.max(320, Math.round(rawW));
      const height = Math.max(240, Math.round(rawH));
      const dpr = readClampedDpr();
      const prev = lastSizeRef.current;
      if (
        prev &&
        prev.dpr === dpr &&
        Math.abs(prev.width - width) < 4 &&
        Math.abs(prev.height - height) < 4
      ) {
        return;
      }
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
      const delayMs = prev === null ? 0 : RESIZE_DEBOUNCE_MS;
      resizeTimerRef.current = setTimeout(() => {
        lastSizeRef.current = { width, height, dpr };
        void sendInput({ kind: 'resize', width, height, deviceScaleFactor: dpr });
      }, delayMs);
    };

    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width >= 80 && rect.height >= 80) {
        scheduleResize(rect.width, rect.height);
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    };
  }, [sendInput]);

  const toLogicalCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const known = frameLogicalSizeRef.current;
    const logicalW = known?.width ?? frame?.width ?? Math.max(1, Math.round(rect.width));
    const logicalH = known?.height ?? frame?.height ?? Math.max(1, Math.round(rect.height));
    const scaleX = rect.width > 0 ? logicalW / rect.width : 1;
    const scaleY = rect.height > 0 ? logicalH / rect.height : 1;
    return {
      x: Math.max(0, Math.round((clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.round((clientY - rect.top) * scaleY)),
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const now = performance.now();
    if (now - lastHoverAtRef.current < HOVER_THROTTLE_MS) return;
    lastHoverAtRef.current = now;
    const { x, y } = toLogicalCoords(e.clientX, e.clientY);
    void sendInput({
      kind: 'mouse',
      eventType: 'mouseMoved',
      x,
      y,
      button: 'none',
      modifiers: modifierMask(e),
      skipCapture: true,
    });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    containerRef.current?.focus();
    const { x, y } = toLogicalCoords(e.clientX, e.clientY);
    void sendInput({
      kind: 'mouse',
      eventType: 'mousePressed',
      x,
      y,
      button: buttonName(e.button),
      clickCount: Math.max(1, e.detail),
      modifiers: modifierMask(e),
      skipCapture: true,
    });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    const { x, y } = toLogicalCoords(e.clientX, e.clientY);
    void sendInput({
      kind: 'mouse',
      eventType: 'mouseReleased',
      x,
      y,
      button: buttonName(e.button),
      clickCount: Math.max(1, e.detail),
      modifiers: modifierMask(e),
      skipCapture: true,
    });
  };

  const flushWheel = useCallback(() => {
    wheelRafRef.current = null;
    const pending = wheelAccumRef.current;
    if (!pending) return;
    wheelAccumRef.current = null;
    void sendInput({
      kind: 'mouse',
      eventType: 'mouseWheel',
      x: pending.x,
      y: pending.y,
      button: 'none',
      deltaX: pending.deltaX,
      deltaY: pending.deltaY,
      modifiers: pending.modifiers,
      skipCapture: true,
    });
  }, [sendInput]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const { x, y } = toLogicalCoords(e.clientX, e.clientY);
    const modifiers = modifierMask(e);
    if (wheelAccumRef.current) {
      wheelAccumRef.current.x = x;
      wheelAccumRef.current.y = y;
      wheelAccumRef.current.deltaX += e.deltaX;
      wheelAccumRef.current.deltaY += e.deltaY;
      wheelAccumRef.current.modifiers = modifiers;
    } else {
      wheelAccumRef.current = { x, y, deltaX: e.deltaX, deltaY: e.deltaY, modifiers };
    }
    if (typeof requestAnimationFrame === 'function') {
      if (wheelRafRef.current === null) {
        wheelRafRef.current = requestAnimationFrame(flushWheel);
      }
    } else {
      flushWheel();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') e.preventDefault();
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (printable) {
      void sendInput({ kind: 'text', text: e.key, skipCapture: true });
      return;
    }
    void sendInput({
      kind: 'key',
      eventType: 'keyDown',
      key: e.key,
      code: e.code,
      modifiers: modifierMask(e),
      skipCapture: true,
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const text = e.clipboardData.getData('text');
    if (text) {
      e.preventDefault();
      void sendInput({ kind: 'text', text, skipCapture: true });
    }
  };

  const showPlaceholder = supportsBitmapCanvas ? !hasCanvasFrame && !frame?.dataBase64 : !frame?.dataBase64;

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="application"
      aria-label="Blood Browser interactive viewport"
      className="blood-canvas-viewport"
      data-testid="blood-canvas-viewport"
      onMouseMove={handleMouseMove}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="blood-canvas-viewport__badge" data-testid="blood-viewport-badge">
        <span
          className={`blood-canvas-viewport__dot${streaming ? ' blood-canvas-viewport__dot--live' : ''}`}
          aria-hidden="true"
        />
        <span>Agent · Blood</span>
        {onOpenInWebView2 && url && url !== 'about:blank' && (
          <button
            type="button"
            className="blood-canvas-viewport__open-wv"
            data-testid="blood-open-in-webview2"
            title="Open this page in a native 60 FPS WebView2 tab"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpenInWebView2(url);
            }}
          >
            WebView2 ↗
          </button>
        )}
        <button
          type="button"
          className="blood-canvas-viewport__refresh"
          title="Refresh Blood viewport frame"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void sendInput({ kind: 'refresh' });
          }}
        >
          ↻
        </button>
      </div>

      {supportsBitmapCanvas ? (
        <canvas
          ref={canvasRef}
          className="blood-canvas-viewport__surface"
          data-testid="blood-viewport-frame"
          aria-label={url || 'Blood Browser viewport'}
        />
      ) : frame?.dataBase64 ? (
        <img
          src={`data:${frame.mimeType || 'image/jpeg'};base64,${frame.dataBase64}`}
          alt={url || 'Blood Browser viewport'}
          className="blood-canvas-viewport__surface"
          data-testid="blood-viewport-frame"
          draggable={false}
        />
      ) : null}

      {showPlaceholder && (
        <div className="blood-canvas-viewport__placeholder" role="status">
          <span className="loading-spinner" />
          <span>{error ? `Blood viewport error: ${error}` : 'Rendering page with Blood Browser...'}</span>
        </div>
      )}
    </div>
  );
};
