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

  it('hides the native HWND during splitter drag when a freeze-frame is ready and restores on release', () => {
    const refreshPresentation = vi.fn();
    const setLiveDragging = vi.fn();
    const setDragHidden = vi.fn();
    const session = {
      refreshPresentation,
      setLiveDragging,
      setDragHidden,
    } as unknown as BrowserSurfaceSession;

    function FreezeHost() {
      const anchorRef = useRef<HTMLDivElement | null>(null);
      useBrowserResizeSync({
        anchorRef,
        session,
        isDeviceMode: false,
        onAnchorBoxChange: () => undefined,
        canFreezeDuringDrag: () => true,
      });
      return <div ref={anchorRef} />;
    }

    render(<FreezeHost />);
    refreshPresentation.mockClear();

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: true } }));
    });
    expect(setDragHidden).toHaveBeenCalledWith(true);

    // Per-frame drag bounds events must not push SetWindowPos updates while frozen.
    act(() => {
      window.dispatchEvent(new CustomEvent('kite:browser-drag-bounds', { detail: {} }));
    });
    expect(refreshPresentation).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:browser-drag-state', { detail: { dragging: false } }));
    });
    expect(setDragHidden).toHaveBeenCalledWith(false);
  });
});
