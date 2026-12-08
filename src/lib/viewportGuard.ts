export const COLLAPSED_VIEWPORT_MAX_WIDTH = 200;
export const COLLAPSED_VIEWPORT_MAX_HEIGHT = 100;

/**
 * Returns true when the browser/WebView2 viewport dimensions represent a
 * hidden, minimized, or Win32 iconic (e.g. 0x0 or 160x28) transient window
 * state rather than an intentional user window resize.
 */
export function isViewportCollapsedOrHidden(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof document !== 'undefined') {
    if (document.hidden || document.visibilityState === 'hidden') {
      return true;
    }
    if (document.documentElement?.getAttribute('data-window-state') === 'minimized') {
      return true;
    }
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (!Number.isFinite(width) || width <= 0) return true;
  if (!Number.isFinite(height) || height <= 0) return true;
  if (width <= COLLAPSED_VIEWPORT_MAX_WIDTH && height <= COLLAPSED_VIEWPORT_MAX_HEIGHT) {
    return true;
  }
  return false;
}

/**
 * Reads `window.innerWidth` only when the viewport is visible and non-collapsed,
 * returning `fallback` otherwise so shell sidebar widths remain stable across
 * app switches, occlusion, and minimize/restore transitions.
 */
export function readStableViewportWidth(fallback = 1366): number {
  if (typeof window === 'undefined') return fallback;
  if (isViewportCollapsedOrHidden()) return fallback;
  return window.innerWidth;
}
