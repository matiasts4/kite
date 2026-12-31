import type { CSSProperties } from 'react';

export interface PopoverCoords {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight?: number;
  origin: 'top' | 'bottom';
}

export function popoverCoordsEqual(a: PopoverCoords | null, b: PopoverCoords | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.maxHeight === b.maxHeight &&
    a.origin === b.origin
  );
}

/**
 * Coalesces capture-phase scroll and window resize events onto a single animation frame
 * so portaled popovers stay anchored without per-scroll layout thrashing.
 */
export function bindAnchoredPopoverScroll(
  getTriggerEl: () => HTMLElement | null,
  getPopoverEl: () => HTMLElement | null,
  onReposition: () => void,
  onExitViewport: () => void
): () => void {
  let rafId: number | null = null;
  const scheduleReposition = () => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      const trigger = getTriggerEl();
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        onExitViewport();
        return;
      }
      onReposition();
    });
  };
  const handleScroll = (event: Event) => {
    const popover = getPopoverEl();
    if (popover && event.target instanceof Node && popover.contains(event.target)) {
      return;
    }
    scheduleReposition();
  };
  window.addEventListener('resize', scheduleReposition);
  window.addEventListener('scroll', handleScroll, true);
  return () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    window.removeEventListener('resize', scheduleReposition);
    window.removeEventListener('scroll', handleScroll, true);
  };
}

export function anchoredPopoverPositionStyle(
  coords: PopoverCoords,
  width?: number
): CSSProperties {
  return {
    position: 'fixed',
    zIndex: 1000,
    left: `${coords.left}px`,
    ...(coords.bottom !== undefined
      ? { bottom: `${coords.bottom}px` }
      : { top: `${coords.top ?? 0}px` }),
    ...(coords.maxHeight !== undefined ? { maxHeight: `${coords.maxHeight}px` } : {}),
    ...(width !== undefined ? { width: `${width}px` } : {}),
  };
}

export function getAnchoredPopoverCoords(
  triggerEl: HTMLElement,
  panelWidth: number,
  panelHeight: number,
  gap: number = 8,
  prefer: 'top' | 'bottom' = 'top',
  align: 'left' | 'center' = 'left'
): PopoverCoords {
  const scaledHost = triggerEl.closest('.app-frame--scaled') as HTMLElement | null;
  const hostRect = scaledHost?.getBoundingClientRect();
  const rawScale = Number(
    scaledHost ? window.getComputedStyle(scaledHost).getPropertyValue('--ui-scale') : 1
  );
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  const originY = hostRect?.top ?? 0;
  const rect = triggerEl.getBoundingClientRect();

  // Portals mount in document.body (`position: fixed`), outside any CSS-scaled frame,
  // so fixed viewport edges map 1:1 to `window.innerWidth` / `window.innerHeight`.
  const targetLeft =
    align === 'center'
      ? rect.left + rect.width / 2 - panelWidth / 2
      : rect.left;

  const left = Math.max(
    12,
    Math.min(targetLeft, window.innerWidth - panelWidth - 12)
  );

  const TITLEBAR_CLEARANCE = 48;
  const spaceAbove = rect.top - gap - TITLEBAR_CLEARANCE;
  const spaceBelow = window.innerHeight - rect.bottom - gap;

  const placeAbove =
    prefer === 'top'
      ? spaceAbove >= panelHeight || spaceAbove >= spaceBelow
      : spaceBelow < panelHeight && spaceAbove > spaceBelow;

  if (placeAbove) {
    const bottom = Math.max(8, window.innerHeight - rect.top + gap);
    const maxHeight = Math.max(120, rect.top - gap - TITLEBAR_CLEARANCE);
    return {
      left,
      bottom,
      maxHeight,
      origin: 'bottom',
    };
  }

  const boundsBottom = (rect.bottom - originY) / scale;
  const viewportBottom = (window.innerHeight - originY) / scale;
  const clampedTop = Math.max(
    8,
    Math.min(rect.bottom + gap, Math.max(8, window.innerHeight - Math.min(panelHeight, 120) - 8))
  );
  const maxHeight = Math.max(120, Math.min(window.innerHeight - clampedTop - 8, viewportBottom - boundsBottom - gap));

  return {
    left,
    top: clampedTop,
    maxHeight,
    origin: 'top',
  };
}
