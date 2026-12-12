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

  it('pushes live drag bounds fire-and-forget without stalling behind in-flight IPC and honors forceFullPresent settle flush', async () => {
    const { BrowserSurfaceSession } = await import('./browserSurfaceSession');

    const initialView = makeSurface({ surfaceId: 'surf-drag', descriptorId: 'desc-drag', revision: 1 });
    let width = 600;
    const present = vi.fn(async () => ({ ...initialView, revision: 2 }));
    // Keep resizeBounds promises unresolved to prove live drag never stalls behind awaiting prior IPCs.
    const resizeResolvers: Array<() => void> = [];
    const resizeBounds = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resizeResolvers.push(() => resolve({ ok: true }));
        })
    );

    const session = new BrowserSurfaceSession(
      { workspaceId: 'ws-1', paneId: 'pane-1', descriptorId: 'desc-drag', ownerThreadId: null },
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
    present.mockClear();

    // Enter live dragging mode and fire 3 distinct widths back-to-back with all resizeBounds promises pending.
    session.setLiveDragging(true);
    width = 650;
    session.refreshPresentation();
    width = 700;
    session.refreshPresentation();
    width = 740;
    session.refreshPresentation();
    // Duplicate identical bounds must be skipped.
    session.refreshPresentation();

    expect(resizeBounds).toHaveBeenCalledTimes(3);
    expect(
      resizeBounds.mock.calls.map(
        (call) => (call as unknown as [{ bounds: { width: number } }])[0]?.bounds.width
      )
    ).toEqual([650, 700, 740]);
    expect(present).not.toHaveBeenCalled();

    // End live drag and run authoritative settle flush even though bounds match lastAppliedPresentation (740).
    session.setLiveDragging(false);
    session.refreshPresentation(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(present).toHaveBeenCalledTimes(1);
    expect(present).toHaveBeenCalledWith(
      expect.objectContaining({
        visible: true,
        bounds: expect.objectContaining({ width: 740 }),
      })
    );

    // Resolve lingering fire-and-forget promises cleanly.
    for (const resolve of resizeResolvers) resolve();
  });

  it('clamps bounds right of a visible sidebar but allows x=0 when RightDock is fullscreen or sidebar is hidden', async () => {
    const { clampToSafeWindowBounds, invalidateBrowserChromeRectCache } = await import('./browserGeometry');

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevDocument = (globalThis as { document?: unknown }).document;

    let dockFullscreen = false;
    let sidebarVisibility = 'visible';
    const fakeSidebar = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 40,
        right: 252,
        bottom: 840,
        width: 252,
        height: 800,
      }),
    };
    const fakeTitlebar = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 1366,
        bottom: 40,
        width: 1366,
        height: 40,
      }),
    };

    (globalThis as { window?: unknown }).window = {
      innerWidth: 1366,
      innerHeight: 840,
      getComputedStyle: () => ({
        display: 'flex',
        visibility: sidebarVisibility,
        opacity: '1',
      }),
    };
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => {
        if (selector === '.titlebar') return fakeTitlebar;
        if (selector === '.sidebar') return fakeSidebar;
        if (selector === '.app-browser-sidebar--fullscreen') return dockFullscreen ? {} : null;
        return null;
      },
    };

    try {
      invalidateBrowserChromeRectCache();
      const clampedNormal = clampToSafeWindowBounds({ x: 0, y: 140, width: 1366, height: 700 });
      expect(clampedNormal).toEqual(expect.objectContaining({ x: 252, width: 1114 }));

      // RightDock fullscreen hides the sidebar visually without display:none; native bounds must fill x=0..1366.
      dockFullscreen = true;
      invalidateBrowserChromeRectCache();
      const clampedFullscreen = clampToSafeWindowBounds({ x: 0, y: 140, width: 1366, height: 700 });
      expect(clampedFullscreen).toEqual(expect.objectContaining({ x: 0, width: 1366 }));

      // Hidden sidebar (visibility: hidden) must also not clip bounds.
      dockFullscreen = false;
      sidebarVisibility = 'hidden';
      invalidateBrowserChromeRectCache();
      const clampedHiddenSidebar = clampToSafeWindowBounds({ x: 0, y: 140, width: 1366, height: 700 });
      expect(clampedHiddenSidebar).toEqual(expect.objectContaining({ x: 0, width: 1366 }));
    } finally {
      invalidateBrowserChromeRectCache();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDocument;
      }
    }
  });
});
