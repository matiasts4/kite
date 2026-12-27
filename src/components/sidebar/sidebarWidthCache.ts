/**
 * Lightweight module cache of the currently visible Left Sidebar width.
 *
 * Keeps RightDock width computation O(1) during render without calling
 * `document.querySelector('.sidebar')`, `getComputedStyle`, or
 * `getBoundingClientRect()` on every React render.
 */

let cachedVisibleLeftSidebarWidthPx: number | undefined;

export function publishVisibleLeftSidebarWidth(widthPx: number | undefined): void {
  if (typeof widthPx !== 'number' || !Number.isFinite(widthPx)) {
    cachedVisibleLeftSidebarWidthPx = undefined;
    return;
  }
  cachedVisibleLeftSidebarWidthPx = Math.max(0, Math.round(widthPx));
}

export function getCachedVisibleLeftSidebarWidth(): number | undefined {
  return cachedVisibleLeftSidebarWidthPx;
}

export function resetSidebarWidthCacheForTest(): void {
  cachedVisibleLeftSidebarWidthPx = undefined;
}
