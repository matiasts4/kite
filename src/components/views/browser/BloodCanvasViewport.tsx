import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import * as ipc from '../../../lib/ipc';
import type { BloodBrowserFrameDto, BloodBrowserInputPayload } from '../../../lib/ipc';
import './blood-viewport.css';

export interface BloodCanvasViewportProps {
  surfaceId: string;
  url: string;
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

/**
 * Interactive DOM-native viewport for Blood Browser tabs.
 * Renders Blood Browser PNG/JPEG frames cleanly inside the layout box (zero Win32 child HWND
 * resize/clipping artifacts) and forwards pointer, wheel, keyboard, and resize events over CDP.
 */
export const BloodCanvasViewport: React.FC<BloodCanvasViewportProps> = ({ surfaceId, url }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<BloodBrowserFrameDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);
  const inputQueueRef = useRef<Promise<void>>(Promise.resolve());

  const sendInput = useCallback(
    (payload: BloodBrowserInputPayload) => {
      const dispatchFn = readOptionalFn<
        (sid: string, input: BloodBrowserInputPayload) => Promise<BloodBrowserFrameDto>
      >('dispatchBloodBrowserInput');
      if (!dispatchFn) return Promise.resolve();
      const task = inputQueueRef.current.then(async () => {
        try {
          const next = await dispatchFn(surfaceId, payload);
          if (next?.dataBase64) {
            setFrame(next);
            setError(null);
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
      inputQueueRef.current = task.catch(() => undefined);
      return task;
    },
    [surfaceId]
  );

  // Capture initial frame when switching to a Blood tab or navigating.
  useEffect(() => {
    let active = true;
    const captureFn = readOptionalFn<
      (sid: string, fmt?: 'png' | 'jpeg', quality?: number) => Promise<BloodBrowserFrameDto>
    >('captureBloodBrowserFrame');
    if (captureFn) {
      void captureFn(surfaceId, 'png', 85)
        .then((res) => {
          if (active && res?.dataBase64) {
            setFrame(res);
            setError(null);
          }
        })
        .catch(() => {
          /* First frame may arrive via browser:blood-frame once navigation settles */
        });
    }

    let unlisten: (() => void) | null = null;
    void Promise.resolve()
      .then(() =>
        listen<BloodBrowserFrameDto>('browser:blood-frame', (event) => {
          if (active && event.payload?.surfaceId === surfaceId && event.payload.dataBase64) {
            setFrame(event.payload);
            setError(null);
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
    };
  }, [surfaceId, url]);

  // Fluid CSS-driven ResizeObserver -> debounced Blood CDP viewport sync (zero HWND gutters).
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const scheduleResize = (rawW: number, rawH: number) => {
      const width = Math.max(320, Math.round(rawW));
      const height = Math.max(240, Math.round(rawH));
      const prev = lastSizeRef.current;
      if (prev && Math.abs(prev.width - width) < 4 && Math.abs(prev.height - height) < 4) {
        return;
      }
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
      const delayMs = prev === null ? 0 : 120;
      resizeTimerRef.current = setTimeout(() => {
        lastSizeRef.current = { width, height };
        void sendInput({ kind: 'resize', width, height });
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
    const logicalW = frame?.width ?? Math.max(1, Math.round(rect.width));
    const logicalH = frame?.height ?? Math.max(1, Math.round(rect.height));
    const scaleX = rect.width > 0 ? logicalW / rect.width : 1;
    const scaleY = rect.height > 0 ? logicalH / rect.height : 1;
    return {
      x: Math.max(0, Math.round((clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.round((clientY - rect.top) * scaleY)),
    };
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
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const { x, y } = toLogicalCoords(e.clientX, e.clientY);
    void sendInput({
      kind: 'mouse',
      eventType: 'mouseWheel',
      x,
      y,
      button: 'none',
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      modifiers: modifierMask(e),
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') e.preventDefault();
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (printable) {
      void sendInput({ kind: 'text', text: e.key });
      return;
    }
    void sendInput({
      kind: 'key',
      eventType: 'keyDown',
      key: e.key,
      code: e.code,
      modifiers: modifierMask(e),
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const text = e.clipboardData.getData('text');
    if (text) {
      e.preventDefault();
      void sendInput({ kind: 'text', text });
    }
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="application"
      aria-label="Blood Browser interactive viewport"
      className="blood-canvas-viewport"
      data-testid="blood-canvas-viewport"
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="blood-canvas-viewport__badge" data-testid="blood-viewport-badge">
        <span>Blood Engine</span>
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
      {frame?.dataBase64 ? (
        <img
          src={`data:${frame.mimeType || 'image/png'};base64,${frame.dataBase64}`}
          alt={url || 'Blood Browser viewport'}
          className="blood-canvas-viewport__surface"
          data-testid="blood-viewport-frame"
          draggable={false}
        />
      ) : (
        <div className="blood-canvas-viewport__placeholder" role="status">
          <span className="loading-spinner" />
          <span>{error ? `Blood viewport error: ${error}` : 'Rendering page with Blood Browser...'}</span>
        </div>
      )}
    </div>
  );
};
