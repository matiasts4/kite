import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Smartphone, Upload } from 'lucide-react';
import type { MobileFrameMode } from '../../../lib/ipc/mobileEmulator';
import {
  computeMobileFrameLayout,
  mapClientPointToDevice,
  type MobileSize,
} from './mobileFrameLayout';
import { resolveMobileKeyboardEvent } from './mobileKeyboardMap';
import type { MobileKeyAction, MobileTouchAction } from './mobileStreamProtocol';
import { useMobileWheelScroll } from './useMobileWheelScroll';

export interface MobileDeviceFrameProps {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  deviceName: string;
  frameMode: MobileFrameMode;
  streamSize: MobileSize | null;
  isLive: boolean;
  loading: boolean;
  framesDecoded?: number;
  fps?: number;
  streamError: string | null;
  dragActive: boolean;
  onSendTouch: (action: MobileTouchAction, normX: number, normY: number) => boolean;
  onSendKeycode: (action: MobileKeyAction, keycode: number, metaState?: number) => boolean;
  onSendText: (text: string, forcePaste?: boolean) => boolean;
  onRetryConnect?: () => void;
}

function useContainerSize(ref: React.RefObject<HTMLDivElement | null>): MobileSize | null {
  const [size, setSize] = useState<MobileSize | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.floor(rect.width);
      const nextH = Math.floor(rect.height);
      if (nextW > 0 && nextH > 0) {
        setSize((prev) =>
          prev && prev.width === nextW && prev.height === nextH
            ? prev
            : { width: nextW, height: nextH }
        );
      }
    };

    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  return size;
}

export const MobileDeviceFrame: React.FC<MobileDeviceFrameProps> = ({
  canvasRef,
  deviceName,
  frameMode,
  streamSize,
  isLive,
  loading,
  framesDecoded = 0,
  fps = 0,
  streamError,
  dragActive,
  onSendTouch,
  onSendKeycode,
  onSendText,
  onRetryConnect,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imeProxyRef = useRef<HTMLTextAreaElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const lastTouchRef = useRef<{ x: number; y: number } | null>(null);
  const composingRef = useRef(false);

  const stageSize = useContainerSize(stageRef);
  const innerPaneSize = useMemo<MobileSize | null>(() => {
    if (!stageSize) return null;
    const pad = frameMode === 'frameless' ? 8 : 24;
    return {
      width: Math.max(40, stageSize.width - pad),
      height: Math.max(60, stageSize.height - pad),
    };
  }, [frameMode, stageSize]);

  const layout = useMemo(
    () => computeMobileFrameLayout(innerPaneSize, streamSize, frameMode, deviceName),
    [deviceName, frameMode, innerPaneSize, streamSize]
  );

  const canInteract = isLive && !loading && !streamError;
  const { onWheelDelta, cancel: cancelWheel } = useMobileWheelScroll(onSendTouch);

  useEffect(() => {
    if (!canInteract) {
      cancelWheel();
    }
  }, [canInteract, cancelWheel]);

  useEffect(
    () => () => {
      if (lastTouchRef.current) {
        onSendTouch('up', lastTouchRef.current.x, lastTouchRef.current.y);
        lastTouchRef.current = null;
      }
    },
    [onSendTouch]
  );

  const focusKeyboardProxy = useCallback(() => {
    imeProxyRef.current?.focus({ preventScroll: true });
  }, []);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!canInteract || event.button !== 0) return;
      cancelWheel();
      event.preventDefault();
      focusKeyboardProxy();
      const pt = mapClientPointToDevice(
        event.clientX,
        event.clientY,
        event.currentTarget.getBoundingClientRect(),
        streamSize
      );
      if (!pt) return;
      activePointerIdRef.current = event.pointerId;
      lastTouchRef.current = pt;
      onSendTouch('down', pt.x, pt.y);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in unit tests may not support capture.
      }
    },
    [canInteract, cancelWheel, focusKeyboardProxy, onSendTouch, streamSize]
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!canInteract || activePointerIdRef.current !== event.pointerId) return;
      event.preventDefault();
      const pt = mapClientPointToDevice(
        event.clientX,
        event.clientY,
        event.currentTarget.getBoundingClientRect(),
        streamSize
      );
      if (!pt) return;
      lastTouchRef.current = pt;
      onSendTouch('move', pt.x, pt.y);
    },
    [canInteract, onSendTouch, streamSize]
  );

  const finishPointer = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current !== event.pointerId) return;
      event.preventDefault();
      activePointerIdRef.current = null;
      const pt =
        mapClientPointToDevice(
          event.clientX,
          event.clientY,
          event.currentTarget.getBoundingClientRect(),
          streamSize
        ) ?? lastTouchRef.current;
      lastTouchRef.current = null;
      if (pt) {
        onSendTouch('up', pt.x, pt.y);
      }
    },
    [onSendTouch, streamSize]
  );

  const handleWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      if (!canInteract) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const pt = mapClientPointToDevice(event.clientX, event.clientY, rect, streamSize);
      if (!pt) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      onWheelDelta(pt, event.deltaX * scale, event.deltaY * scale, rect.width, rect.height);
    },
    [canInteract, onWheelDelta, streamSize]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (!canInteract || composingRef.current) return;
      const cmd = resolveMobileKeyboardEvent(event);
      if (cmd.kind === 'ignore') return;
      event.preventDefault();
      event.stopPropagation();
      if (cmd.kind === 'keycode') {
        onSendKeycode('down', cmd.keycode, cmd.metaState);
        onSendKeycode('up', cmd.keycode, cmd.metaState);
      } else {
        onSendText(cmd.text, false);
      }
    },
    [canInteract, onSendKeycode, onSendText]
  );

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLElement>) => {
      if (!canInteract) return;
      const text = event.clipboardData?.getData('text/plain');
      if (!text) return;
      event.preventDefault();
      onSendText(text, true);
    },
    [canInteract, onSendText]
  );

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback(
    (event: React.CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = false;
      const text = event.data || event.currentTarget.value;
      event.currentTarget.value = '';
      if (canInteract && text) {
        onSendText(text, true);
      }
    },
    [canInteract, onSendText]
  );

  return (
    <div
      ref={stageRef}
      className={`mobile-emulator__stage${
        frameMode === 'frameless' ? ' mobile-emulator__stage--frameless' : ''
      }`}
      data-testid="mobile-emulator-stage"
      data-frame-mode={frameMode}
    >
      <div
        className="mobile-emulator__device-outer"
        style={
          layout
            ? { width: `${layout.outerWidth}px`, height: `${layout.outerHeight}px` }
            : { width: '280px', height: '560px' }
        }
      >
        {layout && layout.frameMode === 'bezel' && layout.formFactor === 'phone' ? (
          <>
            <span
              aria-hidden="true"
              className="mobile-emulator__hw-btn"
              style={{
                right: 0,
                top: `${Math.round(layout.shellHeight * 0.22)}px`,
                width: `${layout.sideButtonThickness}px`,
                height: `${Math.round(layout.shellHeight * 0.11)}px`,
              }}
            />
            <span
              aria-hidden="true"
              className="mobile-emulator__hw-btn"
              style={{
                right: 0,
                top: `${Math.round(layout.shellHeight * 0.37)}px`,
                width: `${layout.sideButtonThickness}px`,
                height: `${Math.round(layout.shellHeight * 0.08)}px`,
              }}
            />
          </>
        ) : null}

        <div
          className={`mobile-emulator__chassis${
            frameMode === 'frameless' ? ' mobile-emulator__chassis--frameless' : ''
          }`}
          data-testid="mobile-emulator-chassis"
          style={
            layout
              ? {
                  width: `${layout.shellWidth}px`,
                  height: `${layout.shellHeight}px`,
                  borderRadius: `${layout.outerRadius}px`,
                }
              : { width: '100%', height: '100%', borderRadius: '28px' }
          }
        >
          <div
            className="mobile-emulator__screen"
            data-testid="mobile-emulator-screen"
            role={isLive ? 'application' : undefined}
            tabIndex={isLive ? 0 : -1}
            aria-label={isLive ? `${deviceName} interactive screen` : `${deviceName} screen`}
            style={
              layout
                ? {
                    inset: `${layout.bezel}px`,
                    borderRadius: `${layout.innerRadius}px`,
                  }
                : { inset: '8px', borderRadius: '20px' }
            }
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
            onWheel={handleWheel}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onFocus={(event) => {
              if (isLive && event.target === event.currentTarget) {
                focusKeyboardProxy();
              }
            }}
          >
            {isLive ? (
              <textarea
                ref={imeProxyRef}
                className="mobile-emulator__ime-proxy"
                data-testid="mobile-emulator-ime-proxy"
                aria-label={`Keyboard input for ${deviceName}`}
                autoCapitalize="off"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onCompositionStart={handleCompositionStart}
                onCompositionEnd={handleCompositionEnd}
                onInput={(e) => {
                  if (!composingRef.current) {
                    e.currentTarget.value = '';
                  }
                }}
              />
            ) : null}

            <canvas
              ref={canvasRef}
              className="mobile-emulator__canvas"
              data-testid="mobile-emulator-canvas"
              data-stream-live={isLive && !streamError ? 'true' : 'false'}
              data-frames-decoded={String(framesDecoded)}
              data-fps={String(fps)}
              style={{ visibility: isLive && !streamError ? 'visible' : 'hidden' }}
            />

            {!isLive || streamError ? (
              <div
                className="mobile-emulator__empty"
                style={{ position: 'absolute', inset: 0, maxWidth: 'none' }}
              >
                <Smartphone size={26} strokeWidth={1.5} />
                <p className="mobile-emulator__empty-title">
                  {loading
                    ? 'Starting device stream…'
                    : streamError
                      ? 'Stream interrupted'
                      : 'No device connected'}
                </p>
                <p className="mobile-emulator__empty-desc">
                  {loading
                    ? 'Booting headless Android emulator and initializing H.264 stream.'
                    : streamError
                      ? streamError
                      : 'Select an AVD or USB device and click Connect to mirror natively.'}
                </p>
                {streamError && onRetryConnect ? (
                  <button
                    type="button"
                    className="mobile-emulator__connect-btn"
                    onClick={onRetryConnect}
                  >
                    Reconnect
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {dragActive ? (
        <div className="mobile-emulator__drop-overlay" data-testid="mobile-emulator-drop-overlay">
          <Upload size={22} />
          <span>Drop .apk to install or media to push to Downloads</span>
        </div>
      ) : null}
    </div>
  );
};
