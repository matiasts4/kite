import type { BrowserSurfaceView } from '../../../types';

function sameEmulatedViewport(
  left: BrowserSurfaceView['emulatedViewport'],
  right: BrowserSurfaceView['emulatedViewport']
): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left.width === right.width && left.height === right.height && left.mobile === right.mobile;
}

function sameNavigationError(
  left: BrowserSurfaceView['navigationError'],
  right: BrowserSurfaceView['navigationError']
): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return (
    left.code === right.code &&
    left.url === right.url &&
    left.occurredAtMs === right.occurredAtMs
  );
}

export function sameSurfaceListEntry(a: BrowserSurfaceView, b: BrowserSurfaceView): boolean {
  return (
    a.surfaceId === b.surfaceId &&
    a.descriptorId === b.descriptorId &&
    a.displayUrl === b.displayUrl &&
    a.title === b.title &&
    a.loading === b.loading &&
    a.visible === b.visible &&
    a.ownerKind === b.ownerKind &&
    a.agentActive === b.agentActive &&
    a.statusPill === b.statusPill &&
    a.pausedForAuth === b.pausedForAuth &&
    a.takeoverRequested === b.takeoverRequested &&
    (a.faviconUrl ?? null) === (b.faviconUrl ?? null) &&
    (a.zoomFactor ?? 1) === (b.zoomFactor ?? 1) &&
    a.designMode === b.designMode &&
    a.canGoBack === b.canGoBack &&
    a.canGoForward === b.canGoForward &&
    sameNavigationError(a.navigationError, b.navigationError)
  );
}

export function upsertSurfaceList(
  prev: BrowserSurfaceView[],
  incoming: BrowserSurfaceView
): BrowserSurfaceView[] {
  const idx = prev.findIndex((item) => item.surfaceId === incoming.surfaceId);
  if (idx === -1) return [...prev, incoming];
  if (sameSurfaceListEntry(prev[idx], incoming)) return prev;
  const next = prev.slice();
  next[idx] = incoming;
  return next;
}

export function sameView(left: BrowserSurfaceView, right: BrowserSurfaceView): boolean {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.surfaceId === right.surfaceId &&
    left.descriptorId === right.descriptorId &&
    left.displayUrl === right.displayUrl &&
    left.transportSecurity === right.transportSecurity &&
    left.title === right.title &&
    left.loading === right.loading &&
    left.canGoBack === right.canGoBack &&
    left.canGoForward === right.canGoForward &&
    left.visible === right.visible &&
    left.designMode === right.designMode &&
    left.ownerKind === right.ownerKind &&
    left.ownerThreadId === right.ownerThreadId &&
    left.agentActive === right.agentActive &&
    left.statusPill === right.statusPill &&
    left.pausedForAuth === right.pausedForAuth &&
    left.pauseReason === right.pauseReason &&
    left.takeoverRequested === right.takeoverRequested &&
    left.isolated === right.isolated &&
    (left.zoomFactor ?? 1) === (right.zoomFactor ?? 1) &&
    (left.faviconUrl ?? null) === (right.faviconUrl ?? null) &&
    sameNavigationError(left.navigationError, right.navigationError) &&
    sameEmulatedViewport(left.emulatedViewport, right.emulatedViewport)
  );
}
