import { useEffect } from 'react';
import type React from 'react';

interface GazeTarget {
  el: HTMLElement;
  radius: number;
  maxTiltDeg: number;
}

const activeTargets = new Set<GazeTarget>();
let listenersAttached = false;
let rafId: number | null = null;
let lastPointer: { x: number; y: number } | null = null;

function isMotionPaused(): boolean {
  if (typeof document === 'undefined') return true;
  if (
    document.hidden ||
    document.documentElement.getAttribute('data-window-state') === 'minimized' ||
    document.documentElement.getAttribute('data-motion') === 'reduce'
  ) {
    return true;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return true;
  }
  return false;
}

function resetTargetGaze(el: HTMLElement): void {
  el.style.setProperty('--gaze-x', '0');
  el.style.setProperty('--gaze-y', '0');
  el.style.setProperty('--tilt-deg', '0deg');
  el.style.setProperty('--gaze-prox', '0');
}

export function applyElementGaze(
  el: HTMLElement,
  clientX: number,
  clientY: number,
  radius = 150,
  maxTiltDeg = 11
): void {
  if (isMotionPaused()) {
    resetTargetGaze(el);
    return;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const dx = clientX - cx;
  const dy = clientY - cy;

  const nx = Math.tanh(dx / radius);
  const ny = Math.tanh(dy / radius);
  const dist = Math.hypot(dx, dy);
  const prox = Math.max(0, Math.min(1, 1 - dist / (radius * 2.4)));
  const tilt = nx * maxTiltDeg;

  el.style.setProperty('--gaze-x', nx.toFixed(3));
  el.style.setProperty('--gaze-y', ny.toFixed(3));
  el.style.setProperty('--tilt-deg', `${tilt.toFixed(2)}deg`);
  el.style.setProperty('--gaze-prox', prox.toFixed(3));
}

function flushPointerUpdate(): void {
  rafId = null;
  if (!lastPointer) return;
  const { x, y } = lastPointer;
  for (const target of activeTargets) {
    applyElementGaze(target.el, x, y, target.radius, target.maxTiltDeg);
  }
}

function handleWindowPointerMove(e: PointerEvent): void {
  lastPointer = { x: e.clientX, y: e.clientY };
  if (rafId !== null) return;
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    rafId = window.requestAnimationFrame(flushPointerUpdate);
  } else {
    flushPointerUpdate();
  }
}

function handleWindowPointerLeave(): void {
  lastPointer = null;
  if (rafId !== null && typeof window !== 'undefined') {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  for (const target of activeTargets) {
    resetTargetGaze(target.el);
  }
}

function ensureGlobalListeners(): void {
  if (listenersAttached || typeof window === 'undefined') return;
  window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
  document.addEventListener('mouseleave', handleWindowPointerLeave, { passive: true });
  window.addEventListener('blur', handleWindowPointerLeave, { passive: true });
  listenersAttached = true;
}

function maybeCleanupGlobalListeners(): void {
  if (!listenersAttached || activeTargets.size > 0 || typeof window === 'undefined') return;
  window.removeEventListener('pointermove', handleWindowPointerMove);
  document.removeEventListener('mouseleave', handleWindowPointerLeave);
  window.removeEventListener('blur', handleWindowPointerLeave);
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  listenersAttached = false;
  lastPointer = null;
}

/**
 * Tracks viewport-wide pointer position with a single shared passive listener
 * and writes `--gaze-x`, `--gaze-y`, `--tilt-deg`, and `--gaze-prox` directly
 * to the element style (zero React re-renders, zero idle rAF loops).
 */
export function useViewportGaze(
  ref: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  options?: { radius?: number; maxTiltDeg?: number }
): void {
  const radius = options?.radius ?? 220;
  const maxTiltDeg = options?.maxTiltDeg ?? 9;

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;

    const target: GazeTarget = { el, radius, maxTiltDeg };
    activeTargets.add(target);
    ensureGlobalListeners();

    if (lastPointer) {
      applyElementGaze(el, lastPointer.x, lastPointer.y, radius, maxTiltDeg);
    }

    return () => {
      activeTargets.delete(target);
      resetTargetGaze(el);
      maybeCleanupGlobalListeners();
    };
  }, [ref, enabled, radius, maxTiltDeg]);
}
