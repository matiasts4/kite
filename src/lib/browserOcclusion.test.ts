// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import {
  acquireBrowserOcclusion,
  getActiveBrowserCutouts,
  isBrowserGloballyOccluded,
  releaseBrowserCutout,
  releaseBrowserOcclusion,
  resetBrowserOcclusionForTests,
  upsertBrowserCutout,
  useBrowserOverlayOcclusion,
} from './browserOcclusion';

const { mockSetBrowserGlobalOcclusion } = vi.hoisted(() => ({
  mockSetBrowserGlobalOcclusion: vi.fn(async () => ({
    ok: true,
    occluded: false,
    affected: 0,
  })),
}));

vi.mock('./ipc/browser', () => ({
  setBrowserGlobalOcclusion: mockSetBrowserGlobalOcclusion,
}));

describe('browserOcclusion ref-counted store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBrowserOcclusionForTests();
  });

  it('transitions native occlusion on 0->1 and 1->0 without redundant IPC calls', () => {
    expect(isBrowserGloballyOccluded()).toBe(false);

    const releaseFirst = acquireBrowserOcclusion('popover-1');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(true);

    acquireBrowserOcclusion('popover-2');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    releaseFirst();
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    releaseBrowserOcclusion('popover-2');
    expect(isBrowserGloballyOccluded()).toBe(false);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(2);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false);
  });

  it('syncs rect-aware cutouts without toggling global freeze and dedups identical rects', () => {
    const releaseA = upsertBrowserCutout('menu-a', {
      x: 720.4,
      y: 44.6,
      width: 240.2,
      height: 180.4,
      radius: 12,
    });
    expect(isBrowserGloballyOccluded()).toBe(false);
    expect(getActiveBrowserCutouts()).toEqual([
      { x: 720, y: 45, width: 240, height: 180, radius: 12 },
    ]);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, [
      { x: 720, y: 45, width: 240, height: 180, radius: 12 },
    ]);

    // Identical rounded rect does not re-emit IPC.
    upsertBrowserCutout('menu-a', {
      x: 720.1,
      y: 44.9,
      width: 240.4,
      height: 180.1,
      radius: 12,
    });
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(1);

    // Zero-sized rect releases the cutout cleanly.
    upsertBrowserCutout('menu-a', { x: 0, y: 0, width: 0, height: 0, radius: 12 });
    expect(getActiveBrowserCutouts()).toEqual([]);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(2);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, []);

    releaseA();
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenCalledTimes(2);
  });

  it('gives full-screen occlusion precedence over active cutouts and restores cutouts afterward', () => {
    upsertBrowserCutout('resource-popover', {
      x: 900,
      y: 44,
      width: 320,
      height: 260,
      radius: 14,
    });
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, [
      { x: 900, y: 44, width: 320, height: 260, radius: 14 },
    ]);

    const releaseModal = acquireBrowserOcclusion('settings-modal');
    expect(isBrowserGloballyOccluded()).toBe(true);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(true, []);

    releaseModal();
    expect(isBrowserGloballyOccluded()).toBe(false);
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, [
      { x: 900, y: 44, width: 320, height: 260, radius: 14 },
    ]);

    releaseBrowserCutout('resource-popover');
    expect(mockSetBrowserGlobalOcclusion).toHaveBeenLastCalledWith(false, []);
  });

  describe('useBrowserOverlayOcclusion rAF coalescing and target filtering', () => {
    let rafQueue: FrameRequestCallback[];
    let nextRafId: number;
    let origRaf: typeof window.requestAnimationFrame;
    let origCancelRaf: typeof window.cancelAnimationFrame;

    beforeEach(() => {
      rafQueue = [];
      nextRafId = 1;
      origRaf = window.requestAnimationFrame;
      origCancelRaf = window.cancelAnimationFrame;
      window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return nextRafId++;
      });
      window.cancelAnimationFrame = vi.fn();
    });

    afterEach(() => {
      cleanup();
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    });

    it('ignores unrelated scroll/transitionend events and coalesces relevant events to one rAF', () => {
      const popoverRef = { current: null as HTMLElement | null };
      const unrelatedEl = document.createElement('div');
      document.body.appendChild(unrelatedEl);

      const Harness = () => {
        const ref = React.useRef<HTMLDivElement | null>(null);
        React.useEffect(() => {
          popoverRef.current = ref.current;
        }, []);
        useBrowserOverlayOcclusion(true, 'test-popover', { elementRef: ref, radius: 8 });
        return React.createElement(
          'div',
          { 'data-testid': 'popover-wrapper' },
          React.createElement('div', { ref, 'data-testid': 'popover-el' }),
        );
      };

      const { getByTestId } = render(React.createElement(Harness));
      const popoverEl = getByTestId('popover-el');
      const rectSpy = vi.spyOn(popoverEl, 'getBoundingClientRect').mockReturnValue({
        left: 10,
        top: 20,
        width: 200,
        height: 120,
        right: 210,
        bottom: 140,
        x: 10,
        y: 20,
        toJSON: () => ({}),
      } as DOMRect);

      // Drain initial mount rAF1/rAF2
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift()!;
        cb(16);
      }
      rectSpy.mockClear();
      mockSetBrowserGlobalOcclusion.mockClear();

      // Unrelated scroll and transitionend events must NOT schedule a rAF or measure
      unrelatedEl.dispatchEvent(new Event('scroll', { bubbles: false }));
      unrelatedEl.dispatchEvent(new Event('transitionend', { bubbles: false }));
      expect(rafQueue).toHaveLength(0);
      expect(rectSpy).not.toHaveBeenCalled();

      // Multiple relevant events in the same frame coalesce to a single rAF callback
      popoverEl.dispatchEvent(new Event('scroll', { bubbles: false }));
      popoverEl.dispatchEvent(new Event('transitionend', { bubbles: false }));
      document.body.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(rafQueue).toHaveLength(1);
      expect(rectSpy).not.toHaveBeenCalled();

      // Flushing the single coalesced rAF executes exactly one measurement
      const pending = rafQueue.shift()!;
      pending(32);
      expect(rectSpy).toHaveBeenCalledTimes(1);

      rectSpy.mockRestore();
      unrelatedEl.remove();
    });
  });
});
