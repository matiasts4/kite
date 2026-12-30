import type { BrowserSurfaceView } from '../../../types';
import type { BrowserOwnerRef, BrowserTargetRef } from '../../../lib/ipc';

export function targetOf(
  owner: BrowserOwnerRef,
  surfaceId: string,
  descriptorId?: string
): BrowserTargetRef {
  return { ...owner, descriptorId: descriptorId || owner.descriptorId, surfaceId };
}

export function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === 'string') {
    const trimmed = error.trim();
    if (
      trimmed.length > 0 &&
      trimmed !== 'browser_unavailable' &&
      trimmed !== 'browser_invalid'
    ) {
      return trimmed;
    }
  }
  return fallback;
}

export function isBrowserNotFound(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes('browser_not_found');
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
    (a.engine ?? 'webview2') === (b.engine ?? 'webview2') &&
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
    (left.engine ?? 'webview2') === (right.engine ?? 'webview2') &&
    sameNavigationError(left.navigationError, right.navigationError) &&
    sameEmulatedViewport(left.emulatedViewport, right.emulatedViewport)
  );
}
