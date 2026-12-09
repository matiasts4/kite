import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { BrowserSurfaceView } from '../../../types';
import {
  closeBrowserSurfaceSession,
  closeInactiveBrowserSurfaces,
  getBrowserSurfaceSession,
  hideInactiveBrowserSurfaces,
  resetBrowserSurfaceRegistryForTest,
  resolveBrowserSessionKey,
  surfaceMatchesBrowserScope,
} from './browserSurfaceRegistry';

function makeSurface(overrides: Partial<BrowserSurfaceView> = {}): BrowserSurfaceView {
  return {
    schemaVersion: 1,
    surfaceId: 'surf-1',
    descriptorId: 'desc-1',
    workspaceId: 'ws-1',
    revision: 1,
    displayUrl: 'http://localhost:5173/',
    transportSecurity: 'local',
    title: 'Local App',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    visible: true,
    designMode: false,
    ownerKind: 'user',
    ownerThreadId: null,
    agentActive: false,
    statusPill: null,
    pausedForAuth: false,
    pauseReason: null,
    takeoverRequested: false,
    isolated: false,
    ...overrides,
  };
}

describe('browserSurfaceRegistry per-thread isolation', () => {
  beforeEach(() => {
    resetBrowserSurfaceRegistryForTest();
  });

  it('keys thread sessions by thread scope and code sessions by workspace', () => {
    expect(resolveBrowserSessionKey('ws-1', 'thread:t-a')).toBe('thread:t-a');
    expect(resolveBrowserSessionKey('ws-2', 'thread:t-a')).toBe('thread:t-a');
    expect(resolveBrowserSessionKey('ws-1', 'code')).toBe('code:ws-1');
    expect(resolveBrowserSessionKey('ws-1')).toBe('code:ws-1');

    const sessionA = getBrowserSurfaceSession('ws-1', 'thread:t-a');
    const sessionB = getBrowserSurfaceSession('ws-1', 'thread:t-b');
    const sessionCode = getBrowserSurfaceSession('ws-1', 'code');

    expect(sessionA).not.toBe(sessionB);
    expect(sessionA).not.toBe(sessionCode);
    expect(sessionB).not.toBe(sessionCode);
  });

  it('matches browser surfaces strictly to their owning thread or code scope', () => {
    const threadASurface = makeSurface({ surfaceId: 's-a', ownerThreadId: 't-a' });
    const threadBSurface = makeSurface({ surfaceId: 's-b', ownerThreadId: 't-b' });
    const codeSurface = makeSurface({ surfaceId: 's-c', workspaceId: 'ws-1', ownerThreadId: null });

    expect(surfaceMatchesBrowserScope(threadASurface, 'ws-1', 'thread:t-a')).toBe(true);
    expect(surfaceMatchesBrowserScope(threadBSurface, 'ws-1', 'thread:t-a')).toBe(false);
    expect(surfaceMatchesBrowserScope(codeSurface, 'ws-1', 'thread:t-a')).toBe(false);

    expect(surfaceMatchesBrowserScope(codeSurface, 'ws-1', 'code')).toBe(true);
    expect(surfaceMatchesBrowserScope(threadASurface, 'ws-1', 'code')).toBe(false);
    expect(surfaceMatchesBrowserScope(threadASurface, 'ws-1', 'thread:none')).toBe(false);
  });

  it('hides inactive thread sessions without closing them and protects thread sessions from Code workspace eviction', async () => {
    const sessionA = getBrowserSurfaceSession('ws-1', 'thread:t-a');
    const sessionB = getBrowserSurfaceSession('ws-1', 'thread:t-b');
    const sessionCodeWs1 = getBrowserSurfaceSession('ws-1', 'code');
    const sessionCodeWs2 = getBrowserSurfaceSession('ws-2', 'code');

    const anchorSpyA = vi.spyOn(sessionA, 'setAnchor');
    const closeSpyA = vi.spyOn(sessionA, 'close');
    const anchorSpyB = vi.spyOn(sessionB, 'setAnchor');
    const closeSpyB = vi.spyOn(sessionB, 'close');
    const closeSpyCodeWs1 = vi.spyOn(sessionCodeWs1, 'close');
    const closeSpyCodeWs2 = vi.spyOn(sessionCodeWs2, 'close');

    // Switching from thread A to thread B hides A without closing it.
    hideInactiveBrowserSurfaces('ws-1', 'thread:t-b');
    expect(anchorSpyA).toHaveBeenCalledWith(null, false);
    expect(anchorSpyB).not.toHaveBeenCalled();
    expect(closeSpyA).not.toHaveBeenCalled();

    // Code-mode workspace eviction closes dormant Code ws-2 but NEVER closes thread sessions.
    await closeInactiveBrowserSurfaces('ws-1');
    expect(closeSpyCodeWs2).toHaveBeenCalledTimes(1);
    expect(closeSpyCodeWs1).not.toHaveBeenCalled();
    expect(closeSpyA).not.toHaveBeenCalled();
    expect(closeSpyB).not.toHaveBeenCalled();

    // Closing thread A's session explicitly closes ONLY thread A.
    await closeBrowserSurfaceSession('ws-1', 'thread:t-a');
    expect(closeSpyA).toHaveBeenCalledTimes(1);
    expect(closeSpyB).not.toHaveBeenCalled();
  });
});

describe('BrowserSurfaceSession fast-path resizeBounds & custom viewport geometry', () => {
  it('routes live visible bounds changes through resizeBounds without notifying React listeners', async () => {
    const { BrowserSurfaceSession } = await import('./browserSurfaceSession');
    const { getDeviceDimensions } = await import('./browserGeometry');

    expect(getDeviceDimensions({ mode: 'custom', landscape: false, customWidth: 512, customHeight: 768 })).toEqual({
      width: 512,
      height: 768,
    });
    expect(getDeviceDimensions({ mode: 'custom', landscape: true, customWidth: 512, customHeight: 768 })).toEqual({
      width: 768,
      height: 512,
    });

    const initialView = makeSurface({ surfaceId: 'surf-fast', descriptorId: 'desc-fast', revision: 1 });
    let width = 600;
    const present = vi.fn(async () => ({ ...initialView, revision: 2 }));
    const resizeBounds = vi.fn(async () => ({ ok: true }));
    const session = new BrowserSurfaceSession(
      { workspaceId: 'ws-1', paneId: 'pane-1', descriptorId: 'desc-fast', ownerThreadId: null },
      {
        create: vi.fn(async () => initialView),
        navigate: vi.fn(async () => initialView),
        control: vi.fn(async () => initialView),
        read: vi.fn(async () => initialView),
        present,
        resizeBounds,
        close: vi.fn(async () => ({ closed: true })),
      },
      () => ({ x: 400, y: 80, width, height: 700 }),
      () => true
    );

    const el = {} as Element;
    session.setAnchor(el, true);
    await session.attachSurface(initialView);
    await Promise.resolve();
    await Promise.resolve();

    expect(present).toHaveBeenCalledTimes(1);
    expect(resizeBounds).not.toHaveBeenCalled();

    const listener = vi.fn();
    session.subscribe(listener);

    width = 720;
    session.refreshPresentation();
    await Promise.resolve();
    await Promise.resolve();

    expect(resizeBounds).toHaveBeenCalledTimes(1);
    expect(resizeBounds).toHaveBeenCalledWith(
      expect.objectContaining({
        bounds: expect.objectContaining({ width: 720 }),
      })
    );
    expect(present).toHaveBeenCalledTimes(1);
    // Zero listener notifications -> zero React re-renders during drag resize.
    expect(listener).not.toHaveBeenCalled();

    // Hiding surface still falls back to present(visible: false).
    await session.setOccluded(true);
    expect(present).toHaveBeenCalledTimes(2);
  });
});
