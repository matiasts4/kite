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
    const agentSurface = makeSurface({
      surfaceId: 's-agent',
      ownerKind: 'agent',
      ownerThreadId: 't-a',
    });
    const takenOverSurface = makeSurface({
      surfaceId: 's-takeover',
      ownerKind: 'user',
      takeoverRequested: true,
      ownerThreadId: 't-a',
    });

    expect(surfaceMatchesBrowserScope(threadASurface, 'ws-1', 'thread:t-a')).toBe(true);
    expect(surfaceMatchesBrowserScope(threadBSurface, 'ws-1', 'thread:t-a')).toBe(false);
    expect(surfaceMatchesBrowserScope(codeSurface, 'ws-1', 'thread:t-a')).toBe(false);

    expect(surfaceMatchesBrowserScope(codeSurface, 'ws-1', 'code')).toBe(true);
    expect(surfaceMatchesBrowserScope(threadASurface, 'ws-1', 'code')).toBe(false);
    expect(surfaceMatchesBrowserScope(threadASurface, 'ws-1', 'thread:none')).toBe(false);
    expect(surfaceMatchesBrowserScope(codeSurface, 'ws-1', 'thread:none')).toBe(true);
    expect(surfaceMatchesBrowserScope(agentSurface, 'ws-1', 'thread:none')).toBe(true);
    expect(surfaceMatchesBrowserScope(takenOverSurface, 'ws-1', 'thread:none')).toBe(true);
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

  it('clamps bounds right of a visible sidebar but allows x=0 when sidebar is hidden or right-docked', async () => {
    const { clampToSafeWindowBounds, invalidateBrowserChromeRectCache } = await import('./browserGeometry');

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevDocument = (globalThis as { document?: unknown }).document;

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
        return null;
      },
    };

    try {
      invalidateBrowserChromeRectCache();
      const clampedNormal = clampToSafeWindowBounds({ x: 0, y: 140, width: 1366, height: 700 });
      expect(clampedNormal).toEqual(expect.objectContaining({ x: 252, width: 1114 }));

      // Hidden sidebar (visibility: hidden) must also not clip bounds.
      sidebarVisibility = 'hidden';
      invalidateBrowserChromeRectCache();
      const clampedHiddenSidebar = clampToSafeWindowBounds({ x: 0, y: 140, width: 1366, height: 700 });
      expect(clampedHiddenSidebar).toEqual(expect.objectContaining({ x: 0, width: 1366 }));

      // Right-docked sidebar (left >= viewport/2) must never clip safeLeft on the left side.
      sidebarVisibility = 'visible';
      fakeSidebar.getBoundingClientRect = () => ({
        left: 1114,
        top: 40,
        right: 1366,
        bottom: 840,
        width: 252,
        height: 800,
      });
      invalidateBrowserChromeRectCache();
      const clampedRightSidebar = clampToSafeWindowBounds({ x: 200, y: 140, width: 900, height: 700 });
      expect(clampedRightSidebar).toEqual(expect.objectContaining({ x: 200, width: 900 }));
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

  it('defers outward expansion by 2 paint-commit frames (>=18ms), streams continuously on drag, shrinks immediately, and clamps reversals', async () => {
    const { BrowserSurfaceSession } = await import('./browserSurfaceSession');
    const { boundsExpandOutward, intersectBoundsInward, measureBrowserAnchor, DEFAULT_BROWSER_VIEWPORT } =
      await import('./browserGeometry');

    expect(
      boundsExpandOutward(
        { x: 800, y: 100, width: 566, height: 700 },
        { x: 750, y: 100, width: 616, height: 700 }
      )
    ).toBe(true);
    expect(
      boundsExpandOutward(
        { x: 750, y: 100, width: 616, height: 700 },
        { x: 800, y: 100, width: 566, height: 700 }
      )
    ).toBe(false);
    expect(
      intersectBoundsInward(
        { x: 800, y: 100, width: 566, height: 700 },
        { x: 750, y: 120, width: 616, height: 680 }
      )
    ).toEqual({ x: 800, y: 120, width: 566, height: 680, zoom: undefined });

    // Fractional anchor edges round inward so native HWND never bleeds past a 1px CSS border.
    const fractionalAnchor = {
      getBoundingClientRect: () => ({
        left: 800.3333,
        top: 100.3333,
        width: 565.3334,
        height: 699.3334,
      }),
    } as unknown as Element;
    expect(measureBrowserAnchor(fractionalAnchor, DEFAULT_BROWSER_VIEWPORT)).toEqual({
      x: 800.4,
      y: 100.4,
      width: 565.2,
      height: 699.2,
      zoom: undefined,
    });

    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    let nextRafId = 1;
    let clockMs = 1000;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const flushNextFrame = (stepMs = 16.7) => {
      clockMs += stepMs;
      const frameTime = clockMs;
      const batch = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of batch) {
        cb(frameTime);
      }
    };
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafCallbacks.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      const initialView = makeSurface({ surfaceId: 'surf-paint-gate', descriptorId: 'desc-pg', revision: 1 });
      let currentBounds = { x: 800, y: 100, width: 566, height: 700 };
      const present = vi.fn(async () => ({ ...initialView, revision: 2 }));
      const resizeBounds = vi.fn(async () => ({ ok: true }));

      const session = new BrowserSurfaceSession(
        { workspaceId: 'ws-1', paneId: 'pane-1', descriptorId: 'desc-pg', ownerThreadId: null },
        {
          create: vi.fn(async () => initialView),
          navigate: vi.fn(async () => initialView),
          control: vi.fn(async () => initialView),
          read: vi.fn(async () => initialView),
          present,
          resizeBounds,
          close: vi.fn(async () => ({ closed: true })),
        },
        () => ({ ...currentBounds }),
        () => true,
        () => clockMs
      );

      const el = {} as Element;
      session.setAnchor(el, true);
      await session.attachSurface(initialView);
      await Promise.resolve();
      await Promise.resolve();
      expect(present).toHaveBeenCalledTimes(1);

      session.setLiveDragging(true);

      // 1. Expanding left waits 2 paint frames (>=18ms) before moving child HWND outward so parent divider paints first.
      currentBounds = { x: 760, y: 100, width: 606, height: 700 };
      session.refreshPresentation();
      // Same-frame ResizeObserver duplicate coalesces without accelerating or duplicating.
      session.refreshPresentation();
      expect(resizeBounds).not.toHaveBeenCalled();

      // Frame 1: x=760 still waiting for 2nd frame; user keeps dragging to x=720.
      flushNextFrame();
      expect(resizeBounds).not.toHaveBeenCalled();
      currentBounds = { x: 720, y: 100, width: 646, height: 700 };
      session.refreshPresentation();
      expect(resizeBounds).not.toHaveBeenCalled();

      // Frame 2: x=760 matures cleanly (2 frames / 33.4ms >= 18ms) and pushes with dragging: true.
      flushNextFrame();
      expect(resizeBounds).toHaveBeenCalledTimes(1);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({
          bounds: expect.objectContaining({ x: 760, width: 606 }),
          dragging: true,
        })
      );

      // Frame 3: x=720 matures and flushes smoothly without ever freezing during continuous drag.
      flushNextFrame();
      expect(resizeBounds).toHaveBeenCalledTimes(2);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({
          bounds: expect.objectContaining({ x: 720, width: 646 }),
          dragging: true,
        })
      );

      // 2. Shrinking right applies synchronously (0-frame lag).
      resizeBounds.mockClear();
      currentBounds = { x: 790, y: 100, width: 576, height: 700 };
      session.refreshPresentation();
      expect(resizeBounds).toHaveBeenCalledTimes(1);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({
          bounds: expect.objectContaining({ x: 790, width: 576 }),
          dragging: true,
        })
      );

      // 3. Reversing direction mid-expand clamps/cancels stale wider bounds so they never overshoot.
      resizeBounds.mockClear();
      currentBounds = { x: 700, y: 100, width: 666, height: 700 };
      session.refreshPresentation();
      expect(resizeBounds).not.toHaveBeenCalled();

      // User reverses and shrinks back past x=790 to x=820 before Frame 2 fires.
      currentBounds = { x: 820, y: 100, width: 546, height: 700 };
      session.refreshPresentation();
      expect(resizeBounds).toHaveBeenCalledTimes(1);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ bounds: expect.objectContaining({ x: 820, width: 546 }) })
      );
      flushNextFrame();
      flushNextFrame();
      // Stale x=700 must never fire after reversal.
      expect(resizeBounds).toHaveBeenCalledTimes(1);

      // 4. Simultaneous vertical shrink + horizontal expand shrinks vertically immediately and defers horizontal expand by 2 frames.
      resizeBounds.mockClear();
      currentBounds = { x: 760, y: 120, width: 606, height: 680 };
      session.refreshPresentation();
      expect(resizeBounds).toHaveBeenCalledTimes(1);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ bounds: expect.objectContaining({ x: 820, y: 120, width: 546, height: 680 }) })
      );
      flushNextFrame();
      expect(resizeBounds).toHaveBeenCalledTimes(1);
      flushNextFrame();
      expect(resizeBounds).toHaveBeenCalledTimes(2);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ bounds: expect.objectContaining({ x: 760, y: 120, width: 606, height: 680 }) })
      );

      // 5. Occluding mid-expand cancels pending rAF cleanly.
      resizeBounds.mockClear();
      currentBounds = { x: 700, y: 120, width: 666, height: 680 };
      session.refreshPresentation();
      await session.setOccluded(true);
      flushNextFrame();
      flushNextFrame();
      expect(resizeBounds).not.toHaveBeenCalled();
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    }
  });

  it('prevents same-frame rAF clobbering/decrement and respects 2-frame + 18ms paint floor on 60Hz and 120Hz displays', async () => {
    const { BrowserSurfaceSession } = await import('./browserSurfaceSession');
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    let nextRafId = 1;
    let clockMs = 1000;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const runRafAt = (frameTime: number) => {
      const batch = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of batch) {
        cb(frameTime);
      }
    };
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafCallbacks.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      const initialView = makeSurface({ surfaceId: 'surf-hz-gate', descriptorId: 'desc-hz', revision: 1 });
      let currentBounds = { x: 800, y: 100, width: 566, height: 700 };
      const present = vi.fn(async () => ({ ...initialView, revision: 2 }));
      const resizeBounds = vi.fn(async () => ({ ok: true }));

      const session = new BrowserSurfaceSession(
        { workspaceId: 'ws-1', paneId: 'pane-1', descriptorId: 'desc-hz', ownerThreadId: null },
        {
          create: vi.fn(async () => initialView),
          navigate: vi.fn(async () => initialView),
          control: vi.fn(async () => initialView),
          read: vi.fn(async () => initialView),
          present,
          resizeBounds,
          close: vi.fn(async () => ({ closed: true })),
        },
        () => ({ ...currentBounds }),
        () => true,
        () => clockMs
      );

      session.setAnchor({} as Element, true);
      await session.attachSurface(initialView);
      await Promise.resolve();
      await Promise.resolve();
      session.setLiveDragging(true);

      // Case A: dragRafId runs BEFORE expandRafId in Frame 1 (60Hz).
      // Frame 0 (vsync 1000, callback runs at 1001ms): expand left to x=760.
      clockMs = 1001;
      currentBounds = { x: 760, y: 100, width: 606, height: 700 };
      session.refreshPresentation();
      expect(resizeBounds).not.toHaveBeenCalled();

      // Frame 1 (vsync 1016.7): dragRafId runs first at 1017.2ms with x=720 BEFORE expandRafId runs for 1016.7.
      clockMs = 1017.2;
      currentBounds = { x: 720, y: 100, width: 646, height: 700 };
      session.refreshPresentation();
      // Now expandRafId runs in Frame 1 with rafTime=1016.7:
      // - x=760 (enqueued at 1001ms) decrements 2 -> 1 (not yet ready);
      // - x=720 (enqueued at 1017.2ms >= 1016.7) is protected by the same-frame guard and stays at 2.
      runRafAt(1016.7);
      expect(resizeBounds).not.toHaveBeenCalled();

      // Frame 2 (vsync 1033.4): x=760 matures cleanly after 2 full frames (32.4ms >= 18ms).
      clockMs = 1033.6;
      runRafAt(1033.4);
      expect(resizeBounds).toHaveBeenCalledTimes(1);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ bounds: expect.objectContaining({ x: 760, width: 606 }) })
      );

      // Frame 3 (vsync 1050.1): x=720 matures cleanly after 2 full future frames without being clobbered.
      clockMs = 1050.3;
      runRafAt(1050.1);
      expect(resizeBounds).toHaveBeenCalledTimes(2);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ bounds: expect.objectContaining({ x: 720, width: 646 }) })
      );

      // Case B: High-refresh-rate 120Hz monitor (8.33ms per frame).
      // 2 frames = 16.66ms (< 18ms floor) -> waits for Frame 3 (~25ms >= 18ms) so parent DWM paints first.
      resizeBounds.mockClear();
      clockMs = 2000.5;
      currentBounds = { x: 680, y: 100, width: 686, height: 700 };
      session.refreshPresentation();
      expect(resizeBounds).not.toHaveBeenCalled();

      clockMs = 2008.5;
      runRafAt(2008.33);
      expect(resizeBounds).not.toHaveBeenCalled();

      clockMs = 2016.8;
      runRafAt(2016.66);
      expect(resizeBounds).not.toHaveBeenCalled();

      clockMs = 2025.2;
      runRafAt(2025.0);
      expect(resizeBounds).toHaveBeenCalledTimes(1);
      expect(resizeBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ bounds: expect.objectContaining({ x: 680, width: 686 }) })
      );
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    }
  });

  it('surfaces descriptive plain-string Tauri rejection messages instead of swallowing them', async () => {
    const { BrowserSurfaceSession } = await import('./browserSurfaceSession');
    const session = new BrowserSurfaceSession(
      { workspaceId: 'ws-1', paneId: 'pane-1', descriptorId: 'desc-err', ownerThreadId: null },
      {
        create: vi.fn(async () => Promise.reject('browser_unavailable: Failed to attach native WebView2 child surface.')),
        navigate: vi.fn(),
        control: vi.fn(),
        read: vi.fn(),
        present: vi.fn(),
        close: vi.fn(async () => ({ closed: true })),
      },
      () => ({ x: 0, y: 40, width: 800, height: 600 }),
      () => true
    );

    const ok = await session.openAddress('https://example.com');
    expect(ok).toBe(false);
    expect(session.getSnapshot().phase).toBe('error');
    expect(session.getSnapshot().error).toBe('browser_unavailable: Failed to attach native WebView2 child surface.');
  });

  it('plumbs proportional device zoom through resizeBounds/present and recovers when live resizeBounds fails', async () => {
    const { BrowserSurfaceSession } = await import('./browserSurfaceSession');
    const { measureBrowserAnchor } = await import('./browserGeometry');
    const { computeResponsiveDockWidth } = await import('../../dock/dockConfig');

    // Collapsed left sidebar frees real workspace width for widening the browser while 2-arg defaults stay intact.
    expect(computeResponsiveDockWidth(900, 1280)).toBe(700);
    expect(computeResponsiveDockWidth(900, 1280, 0)).toBe(900);

    let anchorWidth = 664;
    const anchor = {
      getBoundingClientRect: () => ({
        left: 700,
        top: 80,
        width: anchorWidth,
        height: 700,
      }),
    } as unknown as Element;

    const initialView = makeSurface({ surfaceId: 'surf-zoom', descriptorId: 'desc-zoom', revision: 1 });
    const present = vi.fn(async () => ({ ...initialView, revision: 2 }));
    let failNextResize = false;
    const resizeBounds = vi.fn(
      async (_input: { target: unknown; bounds: { width: number; height: number; zoom?: number } }) => ({
        ok: !failNextResize,
      })
    );

    const session = new BrowserSurfaceSession(
      { workspaceId: 'ws-1', paneId: 'pane-1', descriptorId: 'desc-zoom', ownerThreadId: null },
      {
        create: vi.fn(async () => initialView),
        navigate: vi.fn(async () => initialView),
        control: vi.fn(async () => initialView),
        read: vi.fn(async () => initialView),
        present,
        resizeBounds,
        close: vi.fn(async () => ({ closed: true })),
      },
      (el, vp) => measureBrowserAnchor(el, vp),
      () => true
    );

    session.setAnchor(anchor, true);
    await session.attachSurface(initialView);
    await Promise.resolve();
    await Promise.resolve();

    // Selecting Laptop 1280x800 inside 664x700 fits at exact proportional zoom (640/1280 = 0.5).
    session.setViewport({ mode: 'custom', landscape: false, customWidth: 1280, customHeight: 800 });
    await Promise.resolve();
    await Promise.resolve();
    const lastDeviceCall = resizeBounds.mock.calls[resizeBounds.mock.calls.length - 1]?.[0];
    expect(lastDeviceCall?.bounds.width).toBe(640);
    expect(lastDeviceCall?.bounds.height).toBe(400);
    expect(lastDeviceCall?.bounds.zoom).toBeCloseTo(0.5, 4);

    // Returning to Desktop omits zoom (restores native user zoom).
    resizeBounds.mockClear();
    session.setViewport({ mode: 'desktop', landscape: false });
    await Promise.resolve();
    await Promise.resolve();
    const lastDesktopCall = resizeBounds.mock.calls[resizeBounds.mock.calls.length - 1]?.[0];
    expect(lastDesktopCall?.bounds.width).toBe(664);
    expect(lastDesktopCall?.bounds.zoom).toBeUndefined();

    // Failed live resizeBounds invalidates lastAppliedPresentation so the next sync recovers via full present().
    resizeBounds.mockClear();
    present.mockClear();
    session.setLiveDragging(true);
    failNextResize = true;
    anchorWidth = 600;
    session.refreshPresentation();
    await Promise.resolve();
    await Promise.resolve();
    expect(resizeBounds).toHaveBeenCalledTimes(1);

    failNextResize = false;
    session.refreshPresentation();
    await Promise.resolve();
    await Promise.resolve();
    expect(present).toHaveBeenCalledTimes(1);
    expect(present).toHaveBeenCalledWith(
      expect.objectContaining({
        visible: true,
        bounds: expect.objectContaining({ width: 600 }),
      })
    );
    session.setLiveDragging(false);
  });

  it('re-presents on attachSurface(sameSurfaceId) after a transient 0x0 anchor drop or hide, and protects newer anchors on releaseAnchor', async () => {
    const { BrowserSurfaceSession } = await import('./browserSurfaceSession');
    const view = makeSurface({ surfaceId: 'surf-reattach', descriptorId: 'desc-reattach', revision: 1 });
    let measured: { x: number; y: number; width: number; height: number } | null = null;
    const present = vi.fn(async () => ({ ...view, revision: 2 }));

    const session = new BrowserSurfaceSession(
      { workspaceId: 'ws-1', paneId: 'pane-1', descriptorId: 'desc-reattach', ownerThreadId: 't-1' },
      {
        create: vi.fn(async () => view),
        navigate: vi.fn(async () => view),
        control: vi.fn(async () => view),
        read: vi.fn(async () => view),
        present,
        resizeBounds: vi.fn(async () => ({ ok: true })),
        close: vi.fn(async () => ({ closed: true })),
      },
      () => measured,
      () => true
    );

    const oldAnchor = { id: 'old' } as unknown as Element;
    const newAnchor = { id: 'new' } as unknown as Element;

    // Initial mount sees transient 0x0 measurement (null) -> present is skipped.
    session.setAnchor(oldAnchor, true);
    await session.attachSurface(view);
    await Promise.resolve();
    expect(present).not.toHaveBeenCalled();

    // Once the pane settles to 620x740, re-attaching the same surfaceId must force presentation.
    measured = { x: 640, y: 80, width: 620, height: 740 };
    await session.attachSurface(view);
    await Promise.resolve();
    await Promise.resolve();
    expect(present).toHaveBeenCalledTimes(1);
    expect(present).toHaveBeenLastCalledWith(
      expect.objectContaining({
        visible: true,
        bounds: expect.objectContaining({ width: 620, height: 740 }),
      })
    );

    // Moving anchor to newAnchor then cleaning up oldAnchor must NOT wipe newAnchor.
    present.mockClear();
    session.setAnchor(newAnchor, true);
    session.releaseAnchor(oldAnchor);
    await Promise.resolve();
    expect(present).not.toHaveBeenCalledWith(expect.objectContaining({ visible: false }));
  });
});

describe('Host-scoped browser surface hiding (Workbench vs RightDock)', () => {
  beforeEach(() => {
    resetBrowserSurfaceRegistryForTest();
  });

  it('hides only right-dock sessions when rightDock closes and never wipes workbench anchors', async () => {
    const {
      hideAllBrowserSurfaces,
      registerBrowserSessionHost,
    } = await import('./browserSurfaceRegistry');
    const wbSession = getBrowserSurfaceSession('ws-1', 'thread:t-wb');
    const rdSession = getBrowserSurfaceSession('ws-1', 'thread:t-rd');
    const wbAnchor = { id: 'wb-anchor' } as unknown as Element;
    const rdAnchor = { id: 'rd-anchor' } as unknown as Element;

    registerBrowserSessionHost(wbSession, 'workbench', wbAnchor);
    registerBrowserSessionHost(rdSession, 'right-dock', rdAnchor);

    const wbSpy = vi.spyOn(wbSession, 'setAnchor');
    const rdSpy = vi.spyOn(rdSession, 'setAnchor');

    hideAllBrowserSurfaces('right-dock');
    expect(rdSpy).toHaveBeenCalledWith(null, false);
    expect(wbSpy).not.toHaveBeenCalled();

    rdSpy.mockClear();
    wbSpy.mockClear();
    hideInactiveBrowserSurfaces('ws-1', 'thread:t-other', 'right-dock');
    expect(rdSpy).toHaveBeenCalledWith(null, false);
    expect(wbSpy).not.toHaveBeenCalled();
  });

  it('rejects distorted freeze-frames whose captured aspect ratio diverges from the live pane box', async () => {
    const { isFreezeFrameAspectCompatible } = await import('./browserSurfaceRegistry');

    // Offscreen 1280x800 (1.60) capture inside a portrait 620x740 (0.84) split pane must be rejected.
    expect(
      isFreezeFrameAspectCompatible(
        { width: 620, height: 740, capturedWidth: 1280, capturedHeight: 800 },
        620,
        740,
      ),
    ).toBe(false);

    // Matching split-pane capture (620x740 -> 628x742) stays valid within 8% tolerance.
    expect(
      isFreezeFrameAspectCompatible(
        { width: 620, height: 740, capturedWidth: 620, capturedHeight: 740 },
        628,
        742,
      ),
    ).toBe(true);

    // Wide resize from portrait (620x740) to landscape (1200x740) rejects stale aspect ratio.
    expect(
      isFreezeFrameAspectCompatible(
        { width: 620, height: 740, capturedWidth: 620, capturedHeight: 740 },
        1200,
        740,
      ),
    ).toBe(false);
  });
});

describe('closeBrowserScopeSurfaces multi-tab & thread:none teardown', () => {
  beforeEach(() => {
    resetBrowserSurfaceRegistryForTest();
  });

  it('closes all unthreaded background surfaces in thread:none without touching other threads', async () => {
    const ipc = await import('../../../lib/ipc');
    const isTauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const listSpy = vi.spyOn(ipc, 'listBrowserSurfaces').mockResolvedValue({
      surfaces: [
        makeSurface({
          surfaceId: 'surf-yt-bg',
          descriptorId: 'desc-yt-bg',
          workspaceId: 'ws-1',
          ownerThreadId: null,
          ownerKind: 'user',
          displayUrl: 'https://www.youtube.com/watch?v=1',
        }),
        makeSurface({
          surfaceId: 'surf-other-thread',
          descriptorId: 'desc-other-thread',
          workspaceId: 'ws-1',
          ownerThreadId: 't-other',
          ownerKind: 'user',
        }),
      ],
    });
    const closeSpy = vi.spyOn(ipc, 'closeBrowserSurface').mockResolvedValue({ closed: true });

    try {
      const { closeBrowserScopeSurfaces } = await import('./browserSurfaceRegistry');
      await closeBrowserScopeSurfaces('ws-1', 'thread:none', { preserveActiveAgents: true });

      expect(closeSpy).toHaveBeenCalledWith('surf-yt-bg', 'desc-yt-bg');
      expect(closeSpy).not.toHaveBeenCalledWith('surf-other-thread', 'desc-other-thread');
    } finally {
      isTauriSpy.mockRestore();
      listSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });

  it('closes user and idle agent surfaces while optionally preserving active background agents', async () => {
    const ipc = await import('../../../lib/ipc');
    const isTauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const threadSurfaces = [
      makeSurface({
        surfaceId: 'surf-human-video',
        descriptorId: 'desc-human-video',
        ownerThreadId: 't-1',
        ownerKind: 'user',
        engine: 'webview2',
      }),
      makeSurface({
        surfaceId: 'surf-agent-idle',
        descriptorId: 'desc-agent-idle',
        ownerThreadId: 't-1',
        ownerKind: 'agent',
        agentActive: false,
        engine: 'webview2',
      }),
      makeSurface({
        surfaceId: 'surf-agent-running',
        descriptorId: 'desc-agent-running',
        ownerThreadId: 't-1',
        ownerKind: 'agent',
        agentActive: true,
        engine: 'webview2',
      }),
    ];
    const listSpy = vi.spyOn(ipc, 'listBrowserSurfaces').mockResolvedValue({
      surfaces: threadSurfaces,
    });
    const closeSpy = vi.spyOn(ipc, 'closeBrowserSurface').mockResolvedValue({ closed: true });

    try {
      const { closeBrowserScopeSurfaces } = await import('./browserSurfaceRegistry');
      await closeBrowserScopeSurfaces('ws-1', 'thread:t-1', { preserveActiveAgents: true });

      expect(closeSpy).toHaveBeenCalledWith('surf-human-video', 'desc-human-video');
      expect(closeSpy).toHaveBeenCalledWith('surf-agent-idle', 'desc-agent-idle');
      expect(closeSpy).not.toHaveBeenCalledWith('surf-agent-running', 'desc-agent-running');

      closeSpy.mockClear();
      await closeBrowserScopeSurfaces('ws-1', 'thread:t-1');
      expect(closeSpy).toHaveBeenCalledWith('surf-agent-running', 'desc-agent-running');
    } finally {
      isTauriSpy.mockRestore();
      listSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });
});
