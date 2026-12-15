/* Viewport and native-bounds math for the browser surface. */

export type BrowserViewportMode = 'desktop' | 'phone' | 'tablet' | 'custom';

export interface BrowserViewport {
  mode: BrowserViewportMode;
  landscape: boolean;
  customWidth?: number;
  customHeight?: number;
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  zoom?: number;
}

export const DEFAULT_BROWSER_VIEWPORT: BrowserViewport = { mode: 'desktop', landscape: false };

const DEVICE_OUTER_PADDING = 24;
const DEVICE_CAPTION_SPACE = 22;
const MIN_DEVICE_ZOOM = 0.25;
/** Height of the chrome band (TitleBar); native bounds never start above it. */
const TITLEBAR_MIN_TOP = 40;

const BOUNDS_EDGE_EPSILON = 0.05;
const TENTH_EPSILON = 1e-6;

function roundToTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function ceilToTenth(value: number): number {
  return Math.ceil(value * 10 - TENTH_EPSILON) / 10;
}

function floorToTenth(value: number): number {
  return Math.floor(value * 10 + TENTH_EPSILON) / 10;
}

/** Returns true when any edge of `next` extends outward beyond `prev`. */
export function boundsExpandOutward(prev: BrowserBounds, next: BrowserBounds): boolean {
  const prevRight = prev.x + prev.width;
  const prevBottom = prev.y + prev.height;
  const nextRight = next.x + next.width;
  const nextBottom = next.y + next.height;
  return (
    next.x < prev.x - BOUNDS_EDGE_EPSILON ||
    next.y < prev.y - BOUNDS_EDGE_EPSILON ||
    nextRight > prevRight + BOUNDS_EDGE_EPSILON ||
    nextBottom > prevBottom + BOUNDS_EDGE_EPSILON
  );
}

/**
 * Computes the inward intersection of `prev` and `next` (preserving `next.zoom`),
 * or null if the rectangles no longer overlap. Applying this immediately while deferring
 * outward expansion lets shrinking edges retreat at 0-frame lag without letting expanding
 * edges protrude past an unpainted parent WebView2 divider line.
 */
export function intersectBoundsInward(
  prev: BrowserBounds,
  next: BrowserBounds
): BrowserBounds | null {
  const left = Math.max(prev.x, next.x);
  const top = Math.max(prev.y, next.y);
  const right = Math.min(prev.x + prev.width, next.x + next.width);
  const bottom = Math.min(prev.y + prev.height, next.y + next.height);
  const width = roundToTenth(right - left);
  const height = roundToTenth(bottom - top);
  if (width < 1 || height < 1) return null;
  return {
    x: roundToTenth(left),
    y: roundToTenth(top),
    width,
    height,
    zoom: next.zoom,
  };
}

export function getDeviceDimensions(viewport: BrowserViewport): { width: number; height: number } | null {
  if (viewport.mode === 'desktop') return null;
  if (viewport.mode === 'custom') {
    const rawW = viewport.customWidth ?? 393;
    const rawH = viewport.customHeight ?? 852;
    const width = Math.max(240, Math.min(3840, Math.round(Number.isFinite(rawW) ? rawW : 393)));
    const height = Math.max(240, Math.min(2160, Math.round(Number.isFinite(rawH) ? rawH : 852)));
    return viewport.landscape ? { width: height, height: width } : { width, height };
  }
  const base = viewport.mode === 'phone' ? { width: 393, height: 852 } : { width: 820, height: 1180 };
  return viewport.landscape ? { width: base.height, height: base.width } : base;
}

/** Fits a device frame inside a container. Desktop returns the container unchanged. */
export function fitDeviceBounds(container: BrowserBounds, viewport: BrowserViewport): BrowserBounds | null {
  const device = getDeviceDimensions(viewport);
  if (device === null) return container;

  const availableWidth = container.width - DEVICE_OUTER_PADDING;
  const availableHeight = container.height - DEVICE_OUTER_PADDING - DEVICE_CAPTION_SPACE;
  const fittedWidth = Math.floor(
    Math.min(device.width, availableWidth, (availableHeight * device.width) / device.height)
  );
  const zoom = fittedWidth / device.width;
  if (!Number.isFinite(zoom) || zoom < MIN_DEVICE_ZOOM) return null;

  const fittedHeight = device.height * zoom;
  return {
    x: container.x + (container.width - fittedWidth) / 2,
    y: container.y + (container.height - DEVICE_CAPTION_SPACE - fittedHeight) / 2,
    width: fittedWidth,
    height: fittedHeight,
    zoom,
  };
}

export function sameBounds(left: BrowserBounds, right: BrowserBounds): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height &&
    (left.zoom ?? 1) === (right.zoom ?? 1)
  );
}

export const BROWSER_DRAG_STATE_EVENT = 'kite:browser-drag-state';
export const BROWSER_DRAG_BOUNDS_EVENT = 'kite:browser-drag-bounds';

let dragChromeCacheActive = false;
let cachedSafeChromeInsets: { safeTop: number; safeLeft: number } | null = null;

export function setBrowserDragChromeCacheActive(active: boolean): void {
  dragChromeCacheActive = active;
  if (!active) {
    cachedSafeChromeInsets = null;
  }
}

export function invalidateBrowserChromeRectCache(): void {
  cachedSafeChromeInsets = null;
}

function readSafeChromeInsets(): { safeTop: number; safeLeft: number } {
  if (dragChromeCacheActive && cachedSafeChromeInsets !== null) {
    return cachedSafeChromeInsets;
  }
  const titlebar = document.querySelector<HTMLElement>('.titlebar');
  const safeTop = Math.max(
    TITLEBAR_MIN_TOP,
    titlebar ? Math.ceil(titlebar.getBoundingClientRect().bottom) : TITLEBAR_MIN_TOP
  );

  const isDockFullscreen = document.querySelector('.app-browser-sidebar--fullscreen') !== null;
  const sidebar = isDockFullscreen ? null : document.querySelector<HTMLElement>('.sidebar');
  let sidebarVisible = false;
  if (sidebar) {
    const style = window.getComputedStyle(sidebar);
    sidebarVisible =
      style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }
  const sidebarRect = sidebarVisible && sidebar ? sidebar.getBoundingClientRect() : null;
  const sidebarIsLeftDocked =
    sidebarRect !== null &&
    sidebarRect.width > 0 &&
    sidebarRect.right > 0 &&
    sidebarRect.left < window.innerWidth / 2;
  const safeLeft = sidebarIsLeftDocked ? Math.ceil(sidebarRect.right) : 0;

  const insets = { safeTop, safeLeft };
  if (dragChromeCacheActive) {
    cachedSafeChromeInsets = insets;
  }
  return insets;
}

/**
 * Keeps native bounds inside the window: below the TitleBar, right of the Sidebar,
 * and within the viewport. Returns null when nothing visible is left.
 */
export function clampToSafeWindowBounds(bounds: BrowserBounds): BrowserBounds | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return bounds;

  const { safeTop, safeLeft } = readSafeChromeInsets();

  let { x, y, width, height } = bounds;
  if (x < safeLeft) {
    width -= safeLeft - x;
    x = safeLeft;
  }
  if (x + width > window.innerWidth) {
    width = window.innerWidth - x;
  }
  if (y < safeTop) {
    height -= safeTop - y;
    y = safeTop;
  }
  if (y + height > window.innerHeight) {
    height = window.innerHeight - y;
  }
  if (width < 1 || height < 1) return null;

  return {
    x: roundToTenth(x),
    y: roundToTenth(y),
    width: roundToTenth(width),
    height: roundToTenth(height),
    zoom: bounds.zoom,
  };
}

/** Native bounds for an element's box, or null when the element cannot host the surface. */
export function measureBrowserAnchor(element: Element, viewport: BrowserViewport): BrowserBounds | null {
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  const left = Math.max(0, ceilToTenth(rect.left));
  const top = Math.max(0, ceilToTenth(rect.top));
  const right = floorToTenth(rect.left + rect.width);
  const bottom = floorToTenth(rect.top + rect.height);
  const width = roundToTenth(right - left);
  const height = roundToTenth(bottom - top);
  if (width < 1 || height < 1) return null;
  const container: BrowserBounds = {
    x: left,
    y: top,
    width,
    height,
  };
  const fitted = fitDeviceBounds(container, viewport);
  return fitted === null ? null : clampToSafeWindowBounds(fitted);
}
