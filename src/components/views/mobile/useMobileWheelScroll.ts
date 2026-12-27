/**
 * Translates mouse wheel / trackpad scroll bursts into smooth binary touch drag gestures.
 */

import { useCallback, useEffect, useRef } from 'react';
import type { MobileTouchAction } from './mobileStreamProtocol';
import type { NormalizedPoint } from './mobileFrameLayout';

const WHEEL_GESTURE_IDLE_MS = 140;
const WHEEL_SENSITIVITY = 1.15;

export function useMobileWheelScroll(
  sendTouch: (action: MobileTouchAction, x: number, y: number) => boolean
): {
  onWheelDelta: (
    anchor: NormalizedPoint,
    deltaX: number,
    deltaY: number,
    rectWidth: number,
    rectHeight: number
  ) => void;
  cancel: () => void;
} {
  const activePointRef = useRef<NormalizedPoint | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finishGesture = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    const pt = activePointRef.current;
    if (pt) {
      sendTouch('up', pt.x, pt.y);
      activePointRef.current = null;
    }
  }, [sendTouch]);

  useEffect(() => finishGesture, [finishGesture]);

  const onWheelDelta = useCallback(
    (
      anchor: NormalizedPoint,
      deltaX: number,
      deltaY: number,
      rectWidth: number,
      rectHeight: number
    ) => {
      if (rectWidth <= 0 || rectHeight <= 0) return;
      const nx = (-deltaX / rectWidth) * WHEEL_SENSITIVITY;
      const ny = (-deltaY / rectHeight) * WHEEL_SENSITIVITY;
      if (Math.hypot(nx, ny) < 1e-4) return;

      let current = activePointRef.current;
      if (!current) {
        current = {
          x: Math.max(0.12, Math.min(0.88, anchor.x)),
          y: Math.max(0.12, Math.min(0.88, anchor.y)),
        };
        if (!sendTouch('down', current.x, current.y)) {
          return;
        }
        activePointRef.current = current;
      }

      const next: NormalizedPoint = {
        x: Math.max(0.06, Math.min(0.94, current.x + nx)),
        y: Math.max(0.06, Math.min(0.94, current.y + ny)),
      };
      activePointRef.current = next;
      sendTouch('move', next.x, next.y);

      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
      }
      idleTimerRef.current = setTimeout(finishGesture, WHEEL_GESTURE_IDLE_MS);
    },
    [finishGesture, sendTouch]
  );

  return { onWheelDelta, cancel: finishGesture };
}
