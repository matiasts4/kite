import { useRef } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { useBrowserResizeSync } from './useBrowserResizeSync';
import type { BrowserSurfaceSession } from './browserSurfaceSession';

vi.mock('../../../lib/ipc', () => ({
  isTauriEnvironment: () => false,
}));

function TestHost({
  session,
  resourceKey = 'browser:thread-1',
}: {
  session: BrowserSurfaceSession;
  resourceKey?: string;
}) {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  useBrowserResizeSync({
    anchorRef,
    session,
    isDeviceMode: false,
    onAnchorBoxChange: () => undefined,
  });
  return (
    <div className="workbench-retained-surface" data-resource-key={resourceKey}>
      <div ref={anchorRef} data-testid="browser-anchor" />
    </div>
  );
}

describe('useBrowserResizeSync retained-surface-attached recovery', () => {
  const OriginalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = OriginalResizeObserver;
  });

  it('forces full presentation sync when matching kite:retained-surface-attached fires and ignores unrelated resources', () => {
    const refreshPresentation = vi.fn();
    const setLiveDragging = vi.fn();
    const session = {
      refreshPresentation,
      setLiveDragging,
    } as unknown as BrowserSurfaceSession;

    render(<TestHost session={session} resourceKey="browser:thread-42" />);
    refreshPresentation.mockClear();

    // Unrelated resource key must be ignored.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:retained-surface-attached', {
          detail: { resourceKey: 'terminal:other-term' },
        }),
      );
    });
    expect(refreshPresentation).not.toHaveBeenCalled();

    // Matching retained browser surface must force a full native bounds re-sync.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:retained-surface-attached', {
          detail: { resourceKey: 'browser:thread-42' },
        }),
      );
    });
    expect(refreshPresentation).toHaveBeenCalledTimes(1);
    expect(refreshPresentation).toHaveBeenCalledWith(true);
  });

  it('keeps native WebView2 live during splitter drag and settles with a double-rAF forceFullPresent on release', () => {
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancelRaf = globalThis.cancelAnimationFrame;
    let nextRafId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const flushFrame = () => {
      const batch = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of batch) cb(16.7);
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
      const refreshPresentation = vi.fn();
      const setLiveDragging = vi.fn();
      const session = {
        refreshPresentation,
        setLiveDragging,
      } as unknown as BrowserSurfaceSession;

      render(<TestHost session={session} />);
      refreshPresentation.mockClear();
      setLiveDragging.mockClear();

      act(() => {
        window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: true } }));
      });
      expect(setLiveDragging).toHaveBeenCalledWith(true);

      // Live drag bounds events must push non-forced live resize updates (never hide HWND).
      act(() => {
        window.dispatchEvent(new CustomEvent('kite:browser-drag-bounds', { detail: {} }));
      });
      expect(refreshPresentation).toHaveBeenCalledWith(false);
      refreshPresentation.mockClear();

      // Releasing drag pushes a live sync first and waits 2 paint frames before forcing full present.
      act(() => {
        window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: false } }));
      });
      expect(setLiveDragging).toHaveBeenCalledWith(false);
      expect(refreshPresentation).toHaveBeenCalledWith(false);
      expect(refreshPresentation).not.toHaveBeenCalledWith(true);

      act(() => {
        flushFrame();
      });
      expect(refreshPresentation).not.toHaveBeenCalledWith(true);

      act(() => {
        flushFrame();
      });
      expect(refreshPresentation).toHaveBeenCalledWith(true);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    }
  });
});
