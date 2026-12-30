import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BloodCanvasViewport } from './BloodCanvasViewport';

const ipcMocks = vi.hoisted(() => ({
  captureBloodBrowserFrame: vi.fn(),
  dispatchBloodBrowserInput: vi.fn(),
}));

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    captureBloodBrowserFrame: ipcMocks.captureBloodBrowserFrame,
    dispatchBloodBrowserInput: ipcMocks.dispatchBloodBrowserInput,
  };
});

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

describe('BloodCanvasViewport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.captureBloodBrowserFrame.mockResolvedValue({
      ok: true,
      surfaceId: 'surf-blood-1',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      mimeType: 'image/png',
      width: 1000,
      height: 600,
      deviceScaleFactor: 1.5,
      engine: 'blood',
    });
    ipcMocks.dispatchBloodBrowserInput.mockImplementation(async (_sid, input) => {
      if (input.kind === 'watch') {
        return {
          ok: true,
          surfaceId: 'surf-blood-1',
          dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
          mimeType: 'image/png',
          width: 1000,
          height: 600,
          deviceScaleFactor: 1.5,
          streamed: true,
          engine: 'blood',
        };
      }
      return {
        ok: true,
        surfaceId: 'surf-blood-1',
        skipped: true,
        streamed: true,
        engine: 'blood',
      };
    });
  });

  it('starts on-demand watch on mount, forwards input, opens in WebView2, and unwatches on unmount', async () => {
    const origRaf = globalThis.requestAnimationFrame;
    const rafQueue: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }) as typeof requestAnimationFrame;
    const onOpenInWebView2 = vi.fn();

    try {
      const { unmount } = render(
        <BloodCanvasViewport
          surfaceId="surf-blood-1"
          url="http://localhost:5173"
          onOpenInWebView2={onOpenInWebView2}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('blood-viewport-frame')).toBeInTheDocument();
      });
      expect(screen.getByTestId('blood-viewport-badge')).toHaveTextContent('Agent · Blood');
      expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith(
        'surf-blood-1',
        expect.objectContaining({ kind: 'watch' })
      );

      fireEvent.click(screen.getByTestId('blood-open-in-webview2'));
      expect(onOpenInWebView2).toHaveBeenCalledWith('http://localhost:5173');

      const viewport = screen.getByTestId('blood-canvas-viewport');
      fireEvent.mouseDown(viewport, { clientX: 50, clientY: 30, button: 0, detail: 1 });
      fireEvent.mouseUp(viewport, { clientX: 50, clientY: 30, button: 0, detail: 1 });
      await waitFor(() => {
        expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith(
          'surf-blood-1',
          expect.objectContaining({
            kind: 'mouse',
            eventType: 'mousePressed',
            button: 'left',
            skipCapture: true,
          })
        );
        expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith(
          'surf-blood-1',
          expect.objectContaining({
            kind: 'mouse',
            eventType: 'mouseReleased',
            button: 'left',
            skipCapture: true,
          })
        );
      });

      // Coalesce multiple rapid wheel ticks into a single non-blocking CDP mouseWheel dispatch
      fireEvent.wheel(viewport, { clientX: 40, clientY: 40, deltaX: 0, deltaY: 100 });
      fireEvent.wheel(viewport, { clientX: 40, clientY: 40, deltaX: 0, deltaY: 120 });
      expect(rafQueue.length).toBe(1);
      rafQueue.shift()?.(16);
      await waitFor(() => {
        expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith(
          'surf-blood-1',
          expect.objectContaining({
            kind: 'mouse',
            eventType: 'mouseWheel',
            deltaY: 220,
            skipCapture: true,
          })
        );
      });

      fireEvent.keyDown(viewport, { key: 'a', code: 'KeyA' });
      await waitFor(() => {
        expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith('surf-blood-1', {
          kind: 'text',
          text: 'a',
          skipCapture: true,
        });
      });

      fireEvent.keyDown(viewport, { key: 'Enter', code: 'Enter' });
      await waitFor(() => {
        expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith(
          'surf-blood-1',
          expect.objectContaining({
            kind: 'key',
            eventType: 'keyDown',
            key: 'Enter',
            skipCapture: true,
          })
        );
      });

      unmount();
      expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith('surf-blood-1', {
        kind: 'unwatch',
      });
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });
});
