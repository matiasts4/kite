import type { BrowserSurfaceView } from '../../../types';
import {
  closeBrowserSurface,
  isTauriEnvironment,
  listBrowserSurfaces,
  randomUuid,
} from '../../../lib/ipc';
import {
  threadIdFromDockScopeKey,
  type DockScopeKey,
} from '../../dock/dockScopeStore';
import { browserSurfaceApi } from './browserSurfaceIpc';
import { measureBrowserAnchor } from './browserGeometry';
import { BrowserSurfaceSession } from './browserSurfaceSession';

export const ATTACH_BROWSER_SURFACE_EVENT = 'kite:browser-attach-surface';

export interface AttachBrowserSurfaceRequest {
  surfaceId?: string;
  surface?: BrowserSurfaceView;
  ownerThreadId?: string | null;
  scopeKey?: DockScopeKey | null;
}

let pendingAttachSurface: AttachBrowserSurfaceRequest | null = null;

export function requestAttachBrowserSurface(req: AttachBrowserSurfaceRequest): void {
  if (typeof window === 'undefined') return;
  pendingAttachSurface = req;
  window.dispatchEvent(
    new CustomEvent<AttachBrowserSurfaceRequest>(ATTACH_BROWSER_SURFACE_EVENT, {
      detail: req,
    })
  );
}

export function consumePendingAttachSurface(): AttachBrowserSurfaceRequest | null {
  const next = pendingAttachSurface;
  pendingAttachSurface = null;
  return next;
}

const NO_WORKSPACE_KEY = '__no-workspace__';
/** Owner placeholder used only without a selected workspace; the native side does not read it. */
const NO_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';

export function resolveBrowserSessionKey(
  workspaceId: string | null,
  scopeKey?: DockScopeKey | null
): string {
  if (scopeKey && scopeKey.startsWith('thread:')) {
    return scopeKey;
  }
  return `code:${workspaceId ?? NO_WORKSPACE_KEY}`;
}

export function surfaceMatchesBrowserScope(
  surface: BrowserSurfaceView,
  workspaceId: string | null,
  scopeKey?: DockScopeKey | null
): boolean {
  if (scopeKey && scopeKey.startsWith('thread:')) {
    const ownerThreadId = threadIdFromDockScopeKey(scopeKey);
    if (!ownerThreadId) {
      return surface.ownerKind === 'agent' || surface.takeoverRequested || !surface.ownerThreadId;
    }
    return surface.ownerThreadId === ownerThreadId;
  }
  if (scopeKey === 'code') {
    if (surface.ownerThreadId && surface.ownerKind !== 'agent') return false;
  }
  if (!workspaceId || !surface.workspaceId || surface.ownerKind === 'agent') return true;
  return surface.workspaceId === workspaceId;
}

/*
 * One session per scope (`thread:<id>` in Thread mode, `code:<workspaceId>` in Code mode)
 * survives remounts (switching dock tabs or threads), so pages stay live until closed.
 */
export interface BrowserFreezeFrameEntry {
  src: string;
  width: number | null;
  height: number | null;
  ts: number;
}

const sessions = new Map<string, BrowserSurfaceSession>();
const scopeSurfacesCache = new Map<string, BrowserSurfaceView[]>();
const freezeFrameCache = new Map<string, BrowserFreezeFrameEntry>();
const MAX_FROZEN_BACKDROPS = 24;

export function getCachedScopeSurfaces(
  workspaceId: string | null,
  scopeKey?: DockScopeKey | null
): BrowserSurfaceView[] {
  const key = resolveBrowserSessionKey(workspaceId, scopeKey);
  return scopeSurfacesCache.get(key) ?? [];
}

export function setCachedScopeSurfaces(
  workspaceId: string | null,
  scopeKey: DockScopeKey | null | undefined,
  surfaces: BrowserSurfaceView[]
): void {
  const key = resolveBrowserSessionKey(workspaceId, scopeKey);
  scopeSurfacesCache.set(key, surfaces);
}

export function getCachedBrowserFreezeFrameEntry(
  surfaceId: string
): BrowserFreezeFrameEntry | null {
  const entry = freezeFrameCache.get(surfaceId);
  if (!entry) return null;
  // Refresh LRU recency.
  freezeFrameCache.delete(surfaceId);
  freezeFrameCache.set(surfaceId, entry);
  return entry;
}

export function getCachedBrowserFreezeFrame(surfaceId: string): string | null {
  return getCachedBrowserFreezeFrameEntry(surfaceId)?.src ?? null;
}

export function getCachedBrowserFreezeFrameTs(surfaceId: string): number {
  return freezeFrameCache.get(surfaceId)?.ts ?? 0;
}

export function setCachedBrowserFreezeFrame(
  surfaceId: string,
  src: string,
  ts = Date.now(),
  dimensions?: { width?: number | null; height?: number | null }
): void {
  freezeFrameCache.delete(surfaceId);
  const width =
    typeof dimensions?.width === 'number' && Number.isFinite(dimensions.width) && dimensions.width > 0
      ? Math.round(dimensions.width)
      : null;
  const height =
    typeof dimensions?.height === 'number' && Number.isFinite(dimensions.height) && dimensions.height > 0
      ? Math.round(dimensions.height)
      : null;
  freezeFrameCache.set(surfaceId, { src, width, height, ts });
  if (freezeFrameCache.size > MAX_FROZEN_BACKDROPS) {
    const oldest = freezeFrameCache.keys().next().value;
    if (oldest !== undefined) freezeFrameCache.delete(oldest);
  }
}

export function invalidateBrowserFreezeFrame(surfaceId: string): boolean {
  return freezeFrameCache.delete(surfaceId);
}

export function getBrowserSurfaceSession(
  workspaceId: string | null,
  scopeKey?: DockScopeKey | null
): BrowserSurfaceSession {
  const key = resolveBrowserSessionKey(workspaceId, scopeKey);
  const existing = sessions.get(key);
  if (existing !== undefined) return existing;
  const ownerThreadId = scopeKey ? threadIdFromDockScopeKey(scopeKey) : null;
  const session = new BrowserSurfaceSession(
    {
      workspaceId: workspaceId ?? NO_WORKSPACE_ID,
      paneId: randomUuid(),
      descriptorId: randomUuid(),
      ownerThreadId,
    },
    browserSurfaceApi,
    measureBrowserAnchor,
    isTauriEnvironment
  );
  sessions.set(key, session);
  return session;
}

export async function closeBrowserSurfaceSession(
  workspaceId: string | null,
  scopeKey?: DockScopeKey | null
): Promise<void> {
  const key = resolveBrowserSessionKey(workspaceId, scopeKey);
  const cached = scopeSurfacesCache.get(key);
  if (cached) {
    for (const item of cached) {
      freezeFrameCache.delete(item.surfaceId);
    }
    scopeSurfacesCache.delete(key);
  }
  const session = sessions.get(key);
  if (session === undefined) return;
  const activeSid = session.getSnapshot().view?.surfaceId;
  if (activeSid) freezeFrameCache.delete(activeSid);
  await session.close();
  if (sessions.get(key) === session) sessions.delete(key);
}

/**
 * Hides every other live browser session offscreen without tearing down its WebView2 process,
 * allowing background thread browsers to stay alive with trimmed memory.
 */
export function hideInactiveBrowserSurfaces(
  activeWorkspaceId: string | null,
  activeScopeKey?: DockScopeKey | null
): void {
  const activeKey = resolveBrowserSessionKey(activeWorkspaceId, activeScopeKey);
  for (const [key, session] of sessions.entries()) {
    if (key === activeKey) continue;
    session.setAnchor(null, false);
  }
}

/** Hides every live browser session offscreen without closing any WebView2 process. */
export function hideAllBrowserSurfaces(): void {
  for (const session of sessions.values()) {
    session.setAnchor(null, false);
  }
}

/**
 * Tears down the session and all native surfaces belonging strictly to a single scope
 * (used when explicitly closing the Browser dock tab or deleting a thread).
 */
export async function closeBrowserScopeSurfaces(
  workspaceId: string | null,
  scopeKey: DockScopeKey
): Promise<void> {
  await closeBrowserSurfaceSession(workspaceId, scopeKey);
  if (!isTauriEnvironment()) return;
  const ownerThreadId = threadIdFromDockScopeKey(scopeKey);
  const scope = scopeKey === 'code' ? 'code' : 'thread';
  if (scope === 'thread' && !ownerThreadId) return;
  try {
    const res = await listBrowserSurfaces(workspaceId, { ownerThreadId, scope });
    const list = Array.isArray(res?.surfaces) ? res.surfaces : [];
    await Promise.allSettled(
      list.map((surface) => closeBrowserSurface(surface.surfaceId, surface.descriptorId))
    );
  } catch (err) {
    console.warn('[browserSurfaceRegistry] Failed to close scoped browser surfaces:', scopeKey, err);
  }
}

/**
 * Closes dormant Code-mode browser surfaces belonging to inactive workspaces.
 * Thread-scoped sessions (`thread:*`) are never evicted here so background threads stay alive.
 */
export async function closeInactiveBrowserSurfaces(
  activeWorkspaceId: string | null
): Promise<void> {
  const activeKey = resolveBrowserSessionKey(activeWorkspaceId, 'code');
  const inactiveKeys = Array.from(sessions.keys()).filter(
    (key) => key.startsWith('code:') && key !== activeKey
  );
  if (inactiveKeys.length === 0) return;

  await Promise.allSettled(
    inactiveKeys.map(async (key) => {
      const session = sessions.get(key);
      if (session === undefined) return;
      try {
        await session.close();
        if (sessions.get(key) === session) sessions.delete(key);
      } catch (err) {
        console.warn('[browserSurfaceRegistry] Failed to close inactive browser surface:', key, err);
      }
    })
  );
}

export function resetBrowserSurfaceRegistryForTest(): void {
  sessions.clear();
  scopeSurfacesCache.clear();
  freezeFrameCache.clear();
  pendingAttachSurface = null;
}
